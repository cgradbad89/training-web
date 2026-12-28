// @vitest-environment node
import { expect, it, vi } from "vitest";
import { decoded, fitStart, id, startMs, sourceDate, sourceTimeZone } from "@/lib/garmin/__tests__/publicationFixtures";
import { encodeCompactWorkout } from "@/lib/garmin/compactWorkoutEnvelope.server";
import { normalizeAddedKind, serializeNormalizedFitDetail } from "@/lib/garmin/fitNormalization";
import { encodeAddedDetail, encodeRunDetail, parseStoredDetail, workoutSummary } from "@/lib/garmin/d27Detail.server";
import { qualifyRunKind, type RouteEvidence, type RunKindWire } from "@/utils/garminWorkout";
import { GET } from "./route";

const h = vi.hoisted(() => ({ read: vi.fn(), getAll: vi.fn() }));
vi.mock("@/lib/hubOwnerAuth", () => ({ verifyHubOwner: async () => ({ ok: true, uid: "owner" }) }));
vi.mock("@/lib/garmin/ownerWebIdentity.server", () => ({ webIdentity: () => ({}) }));
vi.mock("@/services/workoutAuthority.server", () => ({
  workoutWebIdentity: {},
  workoutAuthority: () => ({
    uid: "owner", origin: "https://app.invalid",
    inventory: { db: { doc: () => ({ collection: () => ({ doc: vi.fn() }) }), getAll: h.getAll } },
  }),
}));
vi.mock("@/lib/garmin/d27Detail.server", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/garmin/d27Detail.server")>(),
  detailObjects: () => ({ read: h.read }),
}));

const candidate = { id, startMs };
const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b501", activeGeneration = "a".repeat(64);
const lap = { lapIndex: 0, startMs, distanceM: 1609.344, timerSeconds: 600, elapsedSeconds: 600, avgHeartRate: 130 };
const fit = decoded();
const detail = { ...fit.detail, laps: [lap], records: fit.detail.records.map(row => ({ ...row, altitudeM: 10 })) };
const wire: RunKindWire = {
  workoutId, startMs, activeGeneration, publicationRevision: 1, importedMs: startMs + 900000,
  timerSeconds: 600, elapsedSeconds: 600, distanceMeters: 3218.688, distanceSource: "corrected",
  kind: "trail_run", schema: 3, structured: true, route: "verified", sourceDate, sourceTime: "10:00:00", sourceTimeZone,
};

async function request(raw: string, summary: object, parentSummary = summary, suffix = "", status = 200) {
  const parent = { publicationStatus: "published", sourceProvider: "garmin", activeGeneration,
    publicationRevision: 1, d27Summary: parentSummary };
  const receipt = { ...candidate, outcome: "published", object: { sha256: activeGeneration }, summary };
  const updateTime = { isEqual: () => true };
  h.getAll.mockResolvedValue([{ get: (key: keyof typeof parent) => parent[key], updateTime }, { data: () => receipt, updateTime }]);
  h.read.mockResolvedValue(raw);
  const response = await GET(new Request("https://app.invalid/api/garmin/workouts/settled-detail?id=" + workoutId + suffix));
  expect(response.status).toBe(status);
  return response.json();
}

it("keeps v1 geometry without requiring v3 metadata", async () => {
  const compact = encodeCompactWorkout({ workoutId: id, startMs },
    { workoutId: id, environment: "outdoor", manual: false, structured: false }, fit);
  const raw = JSON.stringify({ v: 1, compact: compact.toString("base64"), normalized: serializeNormalizedFitDetail(detail) });
  const response = await request(raw, { publicationRevision: 1 });
  expect(response.projection.geometry.status).toBe("available");
  const start = await request(raw, { publicationRevision: 1 }, undefined, "&start=1");
  expect(start.projection).toEqual({ geometry: { status: "available", values: [
    { lat: response.projection.geometry.values[0].lat, lng: response.projection.geometry.values[0].lng },
  ] } });
  expect(start).not.toHaveProperty("laps");
});

it("reads v3 as a run without making it publishable by the current worker", () => {
  const raw = encodeRunDetail(wire, detail).toString();
  const parsed = parseStoredDetail(raw, candidate);
  expect(parsed).toMatchObject({ v: 3, kind: wire.kind, structured: true, route: "verified",
    distanceSource: "corrected", sourceDate, sourceTimeZone, detail: { laps: [lap] } });
  expect(() => workoutSummary(parsed, workoutId, activeGeneration, 1, wire.importedMs)).toThrow();
  for (const change of [{ kind: "strength" }, { v: 4 }, { normalized: "{}" }, { extra: true }]) {
    expect(() => parseStoredDetail(JSON.stringify({ ...JSON.parse(raw), ...change }), candidate)).toThrow();
  }
});

it.each(["treadmill_run", "indoor_run", "virtual_run"] as const)("refuses positions on %s", kind => {
  const metadata = { ...wire, kind, route: "none" as const };
  const raw = encodeRunDetail(metadata, detail).toString();
  expect(() => parseStoredDetail(raw, candidate)).toThrow();
  const withoutPositions = { ...detail, records: detail.records.map(({ ordinal, tMs, hrBpm }) => ({ ordinal, tMs, hrBpm })),
    coverage: { ...detail.coverage, gps: { availability: "missing" as const, validCount: 0, eligibleRecordCount: 3 } } };
  expect(parseStoredDetail(encodeRunDetail(metadata, withoutPositions).toString(), candidate).kind).toBe(kind);
});

it.each<RouteEvidence>(["verified", "unverified", "none"])("serves only approved coordinates for %s evidence", async route => {
  const row = { ...wire, route };
  const run = qualifyRunKind(row);
  expect(run).toMatchObject({ distanceMiles: 2, avgPaceSecPerMile: 300, hasRoute: route === "verified" });
  const { projection, laps } = await request(encodeRunDetail(row, detail).toString(), row);
  expect(laps).toEqual([{ lapIndex: 0, distanceM: 1609.344, timerSeconds: 600, elapsedSeconds: 600, avgHeartRate: 130 }]);
  expect(projection.hrStream.status).toBe("available");
  if (route === "verified") {
    expect(projection.geometry.values).toHaveLength(3);
    expect(projection.altitudeRoute.values).toHaveLength(3);
  } else {
    expect(projection.geometry).toEqual({ status: "unavailable" });
    expect(projection.altitudeRoute).toEqual({ status: "unavailable" });
    expect(JSON.stringify(projection)).not.toMatch(/"lat"|"lng"/);
  }
});

it("withholds both routes if the parent no longer agrees with the detail", async () => {
  const { projection } = await request(encodeRunDetail(wire, detail).toString(), wire, { ...wire, route: "unverified" });
  expect(projection.geometry).toEqual({ status: "unavailable" });
  expect(projection.altitudeRoute).toEqual({ status: "unavailable" });
});

it.each([["pilates", 10, 44], ["strength", 10, 20], ["hiit", 62, 0], ["cycling", 2, 0]] as const)(
  "settles v2 %s HR without positions or device laps", async (kind, sport, subSport) => {
    const result = normalizeAddedKind({
      manual: false, reportedSessions: 1, events: [], laps: [],
      sessions: [{ startTime: fitStart, sport, subSport, timerSeconds: 600, elapsedSeconds: 600 }],
      records: [115, 188, 120].map((heartRate, ordinal) => ({ timestamp: fitStart + ordinal, ordinal, heartRate })),
    }, kind);
    if (result.status !== "mapped") throw Error("Invalid added fixture");
    const raw = encodeAddedDetail(kind, result.detail).toString();
    const summary = workoutSummary(parseStoredDetail(raw, candidate), workoutId, activeGeneration, 1, wire.importedMs);
    const { projection, laps } = await request(raw, summary);
    expect(laps).toEqual([]);
    expect(projection.geometry.status).toBe("unavailable");
    expect(projection.hrStream).toEqual({ status: "available", values: [115, 188, 120].map((hr, i) => ({
      hr, timestamp: new Date(startMs + i * 1000).toISOString(),
    })) });
    expect(JSON.stringify(projection)).not.toMatch(/claim|sha256|objectKey|calories/i);
    await request(raw, summary, { ...summary, activeGeneration: "f".repeat(64) }, "", 409);
    const broken = structuredClone(result.detail);
    broken.coverage.hr.validCount++;
    await request(encodeAddedDetail(kind, broken).toString(), summary, summary, "", 409);
  });
