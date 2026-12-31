// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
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
  const summary = workoutSummary(parseStoredDetail(raw, candidate), workoutId, activeGeneration, 1, wire.importedMs);
  const response = await request(raw, summary);
  expect(response.projection.geometry.status).toBe("available");
  expect(response.projection.runningDynamics).toEqual({});
  const start = await request(raw, summary, undefined, "&start=1");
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

it.each(["workoutId", "activeGeneration", "startMs", "publicationRevision", "timerSeconds", "elapsedSeconds"] as const)(
  "rejects mismatched run %s before exposing positions, HR or laps", async key => {
    const value = wire[key];
    const changed = { ...wire, [key]: typeof value === "number" ? value + 1 : "other" };
    const raw = encodeRunDetail(wire, detail).toString();
    for (const suffix of ["", "&start=1"]) expect(await request(raw, wire, changed, suffix, 409)).toEqual({});
  });

it("retains a measured 30-second leg without treating absent altitude as flat", async () => {
  const partial = structuredClone(detail);
  partial.records[2].tMs += 29000;
  Reflect.deleteProperty(partial.records[1], "altitudeM");
  const { projection } = await request(encodeRunDetail(wire, partial).toString(), wire);
  expect(projection.geometry.values).toHaveLength(3);
  expect(projection.geometry.values[1]).not.toHaveProperty("altitude");
  expect(projection.altitudeRoute.status).toBe("unavailable");
});

it.each(["missing position", "clock gap", "distance reset"] as const)(
  "does not connect a %s in a single route or lose independent HR and laps", async problem => {
    const broken = structuredClone(detail);
    if (problem === "missing position") {
      delete broken.records[1].latDeg;
      delete broken.records[1].lonDeg;
      broken.coverage.gps.validCount--;
    } else if (problem === "clock gap") {
      broken.records[2].tMs += 30000;
    } else {
      broken.records.forEach((r, i) => { r.distanceM = [0, 10, 2][i]; });
    }
    const { projection, laps } = await request(encodeRunDetail(wire, broken).toString(), wire);
    expect(projection.geometry.status).toBe("unavailable");
    expect(projection.altitudeRoute.status).toBe("unavailable");
    expect(projection.hrStream.values).toHaveLength(3);
    expect(projection.mileHR.status).toBe("unavailable");
    expect(laps).toHaveLength(1);
  });

it.each(["outside", "overlap", "wrong end"])("drops %s device laps without discarding the recording", async problem => {
  const invalid = { ...lap, lapIndex: 1, startMs: startMs + (problem === "outside" ? 700000 : 120000),
    timerSeconds: 60, elapsedSeconds: 60 };
  const laps = problem === "wrong end" ? [{ ...lap, derivedEndMs: startMs + 300000 }] : [lap, invalid];
  const result = await request(encodeRunDetail(wire, { ...detail, laps }).toString(), wire);
  expect(result.laps).toEqual([]);
  expect(result.projection.hrStream.values).toHaveLength(3);
  expect(result.projection.geometry.values).toHaveLength(3);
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
    expect(projection).not.toHaveProperty("runningDynamics");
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

it.each([
  { avgPowerW: 0, maxPowerW: 350, stepLengthM: 1.135, groundContactMs: 233, verticalOscillationCm: 8.6, verticalRatioPct: 7.4 },
  { maxPowerW: 0 }, { verticalRatioPct: 0 }, {},
])("returns only the selected original session values in a single full settled read %j", async fields => {
  const input = structuredClone(detail);
  Object.assign(input.sessions[0], fields);
  Object.assign(input.laps[0], { avgPowerW: 450 });
  const raw = encodeRunDetail(wire, input).toString();
  h.read.mockClear();
  h.getAll.mockClear();
  const response = await request(raw, wire);
  expect(h.read).toHaveBeenCalledOnce();
  expect(h.getAll).toHaveBeenCalledTimes(2);
  expect(response.projection.runningDynamics).toEqual(fields);
  expect(JSON.stringify(response)).not.toMatch(/450|d27Metrics|claim|objectKey|fitSha256/);
  const start = await request(raw, wire, undefined, "&start=1");
  expect(start.projection).not.toHaveProperty("runningDynamics");
  expect(await request(raw, wire, { ...wire, publicationRevision: 2 }, "", 409)).toEqual({});
});

it("reads a v4 road recording without projecting energy or changing its base", async () => {
  const row = { ...wire, kind: "outdoor_run" as const, distanceSource: "file" as const, distanceMeters: 1609.344 };
  const input = structuredClone(detail);
  input.sessions[0].stepLengthM = 1.135;
  const raw = JSON.stringify({ v: 4, base: JSON.parse(encodeRunDetail(row, input).toString()), energy: {
    fitSha256: "b".repeat(64), fitProfileVersion: 21222, totalKcal: 496, restingKcal: 62,
    kind: row.kind, api: "absent", policy: "fit-original-session-kcal/v1",
  } });
  const result = await request(raw, row);
  expect(result.projection.runningDynamics).toEqual({ stepLengthM: 1.135 });
  expect(JSON.stringify(result)).not.toMatch(/energy|totalKcal|restingKcal|fitSha256/);
  expect(serializeNormalizedFitDetail(parseStoredDetail(raw, candidate).detail)).toEqual(serializeNormalizedFitDetail(input));
});

it("includes v2 treadmill session power without a route", async () => {
  const result = normalizeAddedKind({
    manual: false, reportedSessions: 1, events: [], laps: [],
    sessions: [{ startTime: fitStart, sport: 1, subSport: 1, timerSeconds: 600, elapsedSeconds: 600,
      distanceM: 1609.344, avgPowerW: 0 }],
    records: [{ ordinal: 0, timestamp: fitStart, heartRate: 140 }],
  }, "treadmill_run");
  if (result.status !== "mapped") throw Error("Invalid treadmill fixture");
  const raw = encodeAddedDetail("treadmill_run", result.detail).toString();
  const summary = workoutSummary(parseStoredDetail(raw, candidate), workoutId, activeGeneration, 1, wire.importedMs);
  const { projection } = await request(raw, summary);
  expect(projection.runningDynamics).toEqual({ avgPowerW: 0 });
  expect(projection.geometry.status).toBe("unavailable");
});

it("rejects malformed stored power before disclosure", async () => {
  const envelope = JSON.parse(encodeRunDetail(wire, detail).toString());
  const invalid = JSON.parse(envelope.normalized);
  Object.assign(invalid.sessions[0], { avgPowerW: 400, maxPowerW: 20 });
  envelope.normalized = JSON.stringify(invalid);
  expect(await request(JSON.stringify(envelope), wire, wire, "", 503)).toEqual({});
});
