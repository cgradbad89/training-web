// @vitest-environment node
import { makeZip, syntheticFit } from "@/lib/garmin/__tests__/fitFixtures";
import { reacquireMetric, verifiedArchive } from "../garmin-hosted/d27MetricEvidence.mts";
import { createHash, createHmac } from "node:crypto";
import * as firestore from "@google-cloud/firestore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAddedDetail, parseStoredDetail, workoutSummary } from "@/lib/garmin/d27Detail.server";
import type { GarminTransportRequest } from "@/lib/garmin/client";
import { decoded } from "@/lib/garmin/__tests__/publicationFixtures";
import { normalizeFitProjection, type FitActivityProjection } from "@/lib/garmin/fitNormalization";
import type { FitIntakeEvidence } from "@/lib/garmin/fitIntake";
import { assessAddedKind, type AddedObservation, type AddedOutcome } from "@/lib/garmin/outdoorPolicy";
import type { Candidate } from "@/lib/garmin/scheduledSync.server";
import { addedKinds, addedWires, kindStart, outdoorWire, typeKeys } from "@/lib/garmin/__tests__/addedKindFixtures";
import { memoryStore } from "@/services/__tests__/memoryStore";
import { classifyGarminActivity } from "@/lib/garmin/activityKinds";
import { claimAfterSkip, ineligible, initialSyncState } from "@/lib/garmin/scheduledSync.server";
import { isOtfOrHiit } from "@/utils/duplicateDetection";
import { selectRuns } from "@/utils/runSelection";
import { computeTrainingLoadV2, resolveDisplayLoad } from "@/utils/trainingLoad";
import { WORKOUT_CATEGORY_HK_TYPES } from "@/types/plan";
import { summarize } from "@/app/(app)/annual-insights/annualAnalysis";
import { qualifyGarminWorkout, garminParentWorkout } from "@/utils/garminWorkout";
import { acquireScheduled } from "./d27Provider.mts";
import { screenOrdinaryActivity } from "./ownerAssessment.mts";
import * as decoder from "./ordinaryFitDecode.mts";
import { trace } from "./d27Trace.mts";

// These fixtures use the decoder's projection of an invented file. The
// optional SDK suite separately exercises the bounded decoder thread.
type Kind = (typeof addedKinds)[number] | "hiit" | "cycling";
const codes = { treadmill_run: [1, 1], strength: [10, 20], pilates: [10, 44], hiit: [62, 0], cycling: [2, 0] } as const;
const manual = "manual_f4137838-6438-49da-84ba-90c7de96838a";
const activity = "9001", start = kindStart, elapsed = 1860, timer = 1800, meters = 4828.03;
const fitStart = (start - Date.UTC(1989, 11, 31)) / 1000;
type Projection = Omit<FitActivityProjection, "environment">;
function projection(kind: Kind, session: object = {}, change: Partial<Projection> = {}): Projection {
  const treadmill = kind === "treadmill_run";
  return {
    manual: false, reportedSessions: 1,
    sessions: [{ index: 0, sport: codes[kind][0], subSport: codes[kind][1], startTime: fitStart, timestamp: fitStart + elapsed,
      elapsedSeconds: elapsed, timerSeconds: timer, avgHeartRate: 121, maxHeartRate: 150,
      ...(treadmill ? { distanceM: meters, avgCadenceRpm: 85 } : {}), ...session }],
    records: Array.from({ length: 4 }, (_, i) => ({ ordinal: i + 10, timestamp: fitStart + i * 600, heartRate: 120 + i,
      ...(treadmill ? { distanceM: i * 1600 } : {}) })),
    laps: [], events: [], ...change,
  };
}
const intake = (input: Projection) => ({ counts: { sessions: input.sessions.length, records: input.records.length } }) as FitIntakeEvidence;
const observed = (kind: Kind): AddedObservation => ({ kind, start, elapsed, timer, ...(kind === "treadmill_run" ? { meters } : {}) });
const assess = (kind: Kind, input = projection(kind)) => assessAddedKind(input, observed(kind), intake(input));

function detailReply(typeKey: string, change: { summary?: object; metadata?: object } = {}) {
  const gmt = new Date(start).toISOString().slice(0, 19);
  return JSON.stringify({
    activityId: Number(activity), activityTypeDTO: { typeKey }, timeZoneUnitDTO: { timeZone: "America/New_York" },
    metadataDTO: { isOriginal: true, manualActivity: false, ...change.metadata },
    summaryDTO: { startTimeGMT: gmt + ".0", startTimeLocal: new Date(start - 5 * 3_600_000).toISOString().slice(0, 19) + ".0",
      elapsedDuration: elapsed, duration: timer, ...(typeKey === "treadmill_running" ? { distance: meters } : {}), ...change.summary },
  });
}
const now = start + 86_400_000, account = "invented-account", continuityKey = Buffer.alloc(32, 7);
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = [part({ alg: "RS256" }), part({ exp: now / 1000 + 3600, garmin_guid: account }), "c2ln"].join(".");
const policy = { accountLineage: "fixture", bindingRevision: "one",
  accountDigest: createHmac("sha256", continuityKey).update(JSON.stringify(account)).digest("hex") };
const row = (type: string): Candidate => ({ id: activity, startMs: start, type });

function fakeProvider(detail: string, file: string | Buffer = "invented file") {
  const paths: string[] = [];
  const reply = (contentType: string, text: string | Buffer) => ({ status: 200, close: vi.fn(),
    headers: { get: (name: string) => name === "content-type" ? contentType : null },
    body: (async function* () { yield Buffer.from(text); })() });
  const provider = {
    credential: () => ({ role: "import" as const, accountLineage: "fixture", version: "one", apiKey: "invented", continuityKey: Buffer.from(continuityKey) }),
    sendOnce: async (request: GarminTransportRequest) => {
      const { pathname } = new URL(request.url);
      paths.push(pathname);
      if (request.method === "POST") return reply("text/plain", token);
      if (pathname.endsWith("/workouts")) return reply("application/json", "[]");
      return pathname.startsWith("/download-service/") ? reply("application/x-zip-compressed", file) : reply("application/json", detail);
    },
  };
  return { provider, paths, context: { enabled: () => true, now: () => now, policy } };
}
async function acquire(type: string, detail = detailReply(type), addedFromMs: number | { allRuns: boolean } | undefined = start, energyKinds?: string[]) {
  const { provider, paths, context } = fakeProvider(detail);
  const result = await trace.run("garmin_token", () => acquireScheduled(context, provider, row(type), new AbortController().signal, async () => {}, addedFromMs, energyKinds));
  return { result, paths };
}
const decodes = (value: AddedOutcome) => vi.spyOn(decoder, "decodeAddedOriginal").mockResolvedValue(value);

const seedInventory = () => memoryStore(firestore, "owner", [{ id: manual, data: {
  workoutId: manual, source: "manual", entrySource: "manual", sourceName: "Manual Entry", activityType: "pilates",
  displayType: "Pilates", isRunLike: false, durationSeconds: 3600,
  startDate: new Date("2026-11-01T14:00:00Z"), endDate: new Date("2026-11-01T15:00:00Z"),
} }]);

beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => {}); trace.begin(); });
afterEach(() => vi.restoreAllMocks());

it.each([
  ["pilates", "pilates", 4, 44], ["strength", "strength_training", 10, 20],
  ["hiit", "hiit", 62, 0], ["cycling", "cycling", 2, 0], ["treadmill_run", "treadmill_running", 1, 1],
] as const)("imports %s with one declared lap and no lap messages", async (kind, type, sport, subSport) => {
  const outcome = assess(kind, projection(kind, { sport, subSport, firstLapIndex: 0, numLaps: 1 }));
  expect(outcome).toMatchObject({ state: "verified", detail: { laps: [] } });
  decodes(outcome);
  const { result } = await acquire(type);
  if (result.state !== "normalized") throw Error("missing normalized recording");
  const parsed = parseStoredDetail(result.bytes.toString(), row(type));
  expect(parsed).toMatchObject({ kind, detail: { laps: [] } });
  expect(workoutSummary(parsed, "w", result.sha256, 1, now)).toMatchObject({ kind, startMs: start, timerSeconds: timer });
});

const sdk = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.VERCEL;
it.runIf(sdk).each([
  ["pilates", "pilates", 4, 44], ["strength", "strength_training", 10, 20], ["cycling", "cycling", 2, 0],
  ["hiit", "hiit", 62, 0], ["treadmill_run", "treadmill_running", 1, 1], ["trail_run", "trail_running", 1, 3],
  ["outdoor_run", "running", 1, 0], ["track_run", "track_running", 1, 0], ["ultra_run", "ultra_run", 1, 0],
  ["indoor_run", "indoor_running", 1, 0], ["virtual_run", "virtual_run", 1, 0], ["other_run", "obstacle_run", 1, 0],
] as const)("checks %s through pinned FIT, API, immutable publication and both repair sources", async (kind, type, sport, subtype) => {
  const file = makeZip(syntheticFit({ start: fitStart, sport, subtype, kcal: [496, 62], missingLap: true }));
  const api = detailReply(type, { summary: { elapsedDuration: 10.25, duration: 8.25, distance: 22.21,
    calories: 496, bmrCalories: 62 } });
  const { provider, paths, context } = fakeProvider(api, file);
  const signal = new AbortController().signal;
  const result = await acquireScheduled(context, provider, row(type), signal, async () => {},
    { allRuns: true, addedFromMs: start }, [kind]);
  expect(paths).toHaveLength(3);
  if (result.state !== "normalized") throw Error("unexpected rejection " + result.reason);
  const raw = result.bytes.toString();
  const published = parseStoredDetail(raw, row(type));
  expect(JSON.parse(raw).v).toBe(4);
  expect(published).toMatchObject({ kind, energy: { totalKcal: 496, restingKcal: 62, api: "matched",
    policy: "fit-original-session-kcal/v1", fitProfileVersion: 21222, fitSha256: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  const workoutId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const object = { key: "k", generation: "1", sha256: result.sha256, bytes: result.bytes.length };
  const summary = workoutSummary(published, workoutId, result.sha256, 1, now, true);
  const record = { claim: "c".repeat(64), id: activity, startMs: start, object, summary };
  const { inventory, docs } = seedInventory();
  await inventory.publishGarmin(record, () => true, true, published);
  const parent = docs.get("users/owner/healthWorkouts/" + workoutId)!;
  expect(garminParentWorkout(workoutId, parent).calories).toBe(434);
  const stored = parseStoredDetail(JSON.stringify(JSON.parse(raw).base), row(type));
  const request = { operation: "a".repeat(64), stored, row: row(type),
    target: { workoutId, date: "2027-01-04", typeKey: type, energy: "acquire" as const, expectedActiveKcal: 434 },
    record: { ...record, outcome: "published", fingerprint: "fixture" } };
  const state = { ...initialSyncState(now), paused: false };
  const store = { metricActivation: async () => start, read: async () => state,
    reserveMetric: vi.fn(async (_key, _row, _op, lease) => { state.active = { id: lease, until: now + 120000 }; }),
    update: async (fn: (s: typeof state) => void) => fn(state) };
  const repaired = await reacquireMetric(request, store as never, context, provider, signal);
  expect(repaired).toEqual(published.energy);
  expect(store.reserveMetric).toHaveBeenCalledOnce();
  expect(paths).toHaveLength(6);
  expect(state.active).toBeNull();
  const archiveSha256 = createHash("sha256").update(file).digest("hex");
  const original = await verifiedArchive({ ...request, target: { ...request.target, energy: "original", archiveSha256 } },
    file, signal);
  expect(original).toEqual({ ...published.energy, api: "absent" });
  expect(paths).toHaveLength(6);
});

const sessionKcal = { totalKcal: 496, restingKcal: 62, fitProfileVersion: 21222, fitSha256: "e".repeat(64) };
it.each([
  ["pilates", "pilates"], ["strength", "strength_training"], ["hiit", "hiit"],
  ["cycling", "cycling"], ["treadmill_run", "treadmill_running"],
] as const)("publishes qualified %s energy once, bound to v4 bytes", async (kind, type) => {
  const value = assess(kind);
  if (value.state !== "verified") throw Error();
  decodes({ ...value, energy: sessionKcal });
  const detail = detailReply(type, { summary: { calories: 496, bmrCalories: 62 } });
  const off = await acquire(type, detail);
  const { result, paths } = await acquire(type, detail, start, [kind]);
  expect(paths).toEqual(off.paths);
  if (result.state !== "normalized" || off.result.state !== "normalized") throw Error();
  const raw = result.bytes.toString();
  expect(JSON.stringify(JSON.parse(raw).base)).toBe(off.result.bytes.toString());
  expect(createHash("sha256").update(raw).digest("hex")).toBe(result.sha256);
  const parsed = parseStoredDetail(raw, row(type));
  expect(parsed.energy).toMatchObject({ kind, api: "matched" });
  const claim = "c".repeat(64), workoutId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const summary = workoutSummary(parsed, workoutId, result.sha256, 1, now);
  const { docs, inventory } = seedInventory();
  const object = { key: "k", generation: "1", sha256: result.sha256, bytes: result.bytes.length };
  const record = { claim, id: activity, startMs: start, object, summary };
  await inventory.publishGarmin(record, () => true, false, parsed);
  const first = structuredClone([...docs]);
  expect(await inventory.publishGarmin(record, () => true)).toBe("published");
  expect(structuredClone([...docs])).toEqual(first);
  const parent = docs.get("users/owner/healthWorkouts/" + workoutId)!;
  expect(garminParentWorkout(workoutId, parent)).toMatchObject({ calories: 434, availability: { calories: "measured" } });
  expect(qualifyGarminWorkout(summary).calories).toBeNull();
  expect((await inventory.view()).rows).toHaveLength(2);
  const envelope = JSON.parse(raw);
  for (const corrupt of [{ ...envelope, extra: 1 }, { ...envelope, base: envelope },
    { ...envelope, energy: { ...envelope.energy, restingKcal: 600 } },
    { ...envelope, energy: { ...envelope.energy, kind: "wrong" } }])
    expect(() => parseStoredDetail(JSON.stringify(corrupt), row(type))).toThrow();
});

it.each([
  { calories: "496", bmrCalories: 62 }, { calories: -1, bmrCalories: 62 },
  { calories: 496, bmrCalories: 99 }, { calories: 496 }, { calories: 49, bmrCalories: 62 },
  { calories: null, bmrCalories: [] }, { calories: { activityId: null }, bmrCalories: false },
])("keeps the old eligible bytes when API energy is malformed or conflicts %#", async summary => {
  const value = assess("pilates");
  if (value.state !== "verified") throw Error();
  decodes({ ...value, energy: sessionKcal });
  const { result } = await acquire("pilates", detailReply("pilates", { summary }), start, ["pilates"]);
  if (result.state !== "normalized") throw Error();
  expect(result.bytes).toEqual(encodeAddedDetail("pilates", value.detail));
});

it("keeps measured zero and withholds edited energy", async () => {
  const value = assess("pilates");
  if (value.state !== "verified") throw Error();
  decodes({ ...value, energy: { ...sessionKcal, totalKcal: 62 } });
  for (const isEdited of [true, false]) {
    const { result } = await acquire("pilates", detailReply("pilates", { metadata: { isEdited } }), start, ["pilates"]);
    if (result.state !== "normalized") throw Error();
    expect(JSON.parse(result.bytes.toString()).v).toBe(isEdited ? 2 : 4);
  }
});

describe("treadmill, strength and Pilates import", () => {
  it.each(addedKinds)("takes %s from screen to stored record and back", async kind => {
    const outcome = assess(kind);
    expect(outcome.state).toBe("verified");
    const decode = decodes(outcome);
    const { result, paths } = await acquire(typeKeys[kind]);
    if (result.state !== "normalized") throw Error("not acquired");
    // A linked workout is not requested. It cannot disqualify these kinds.
    expect(paths.slice(1)).toEqual(["/activity-service/activity/" + activity, "/download-service/files/activity/" + activity]);
    expect(decode.mock.calls[0][3]).toMatchObject({ kind, start, elapsed, timer });

    const parsed = parseStoredDetail(result.bytes.toString(), { id: activity, startMs: start });
    const claim = "c".repeat(64), workoutId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const summary = workoutSummary(parsed, workoutId, result.sha256, 1, now);
    const { docs, inventory } = seedInventory();
    const object = { key: "k", generation: "1", sha256: result.sha256, bytes: result.bytes.length };
    expect(await inventory.publishGarmin({ claim, id: activity, startMs: start, object, summary }, () => true)).toBe("published");
    expect((await inventory.view()).rows).toHaveLength(2);
    const treadmill = kind === "treadmill_run";
    expect(garminParentWorkout(workoutId, docs.get("users/owner/healthWorkouts/" + workoutId)!)).toMatchObject({
      isRunLike: treadmill, avgHeartRate: 121, durationSeconds: timer, distanceMeters: treadmill ? meters : null, hasRoute: false,
    });
  });

  it.each([
    ["another sport", "strength", { sport: 1, subSport: 1, distanceM: 1 }, "conflict"],
    ["an outdoor run listed as a treadmill run", "treadmill_run", { subSport: 0 }, "conflict"],
    ["another start", "pilates", { startTime: fitStart + 1 }, "identity"],
    ["another timer", "strength", { timerSeconds: timer - 1 }, "clock"],
    ["a different treadmill distance", "treadmill_run", { distanceM: meters + 5 }, "clock"],
    ["a missing treadmill distance", "treadmill_run", { distanceM: undefined }, "clock"],
  ] as const)("refuses a file with %s", (_name, kind, session, reason) => {
    expect(assess(kind, projection(kind, session))).toEqual({ state: "unverified", reason });
  });

  it("refuses a manual file and more than one session", () => {
    const base = projection("strength");
    expect(assess("strength", { ...base, manual: true })).toEqual({ state: "unverified", reason: "manual" });
    expect(assess("strength", { ...base, reportedSessions: 2, sessions: [...base.sessions, ...base.sessions] }))
      .toEqual({ state: "unverified", reason: "original" });
  });

  it("drops positions, so no route can be stored", () => {
    const base = projection("treadmill_run");
    const outcome = assess("treadmill_run", { ...base, records: base.records.map(r => ({ ...r, positionLat: 1e8, positionLong: -1e8 })) });
    if (outcome.state !== "verified") throw Error("not verified");
    expect(outcome.detail.coverage.gps.availability).toBe("missing");
    expect(JSON.stringify(outcome.detail)).not.toMatch(/latDeg|lonDeg/);
  });

  it("carries a missing heart rate through as missing", () => {
    const outcome = assess("pilates", projection("pilates", { avgHeartRate: undefined, maxHeartRate: undefined }, { records: [] }));
    if (outcome.state !== "verified") throw Error("not verified");
    const parsed = parseStoredDetail(encodeAddedDetail("pilates", outcome.detail).toString(), { id: activity, startMs: start });
    expect(workoutSummary(parsed, "w", "a", 1, now)).not.toHaveProperty("avgHeartRate");
  });

  it.each([
    ["a treadmill run without a distance", "treadmill_running", { summary: { distance: undefined } }, "recording_unverified"],
    ["a manual entry", "strength_training", { metadata: { manualActivity: true } }, "manual_or_structured"],
    ["another time zone", "pilates", { summary: { startTimeLocal: "2027-01-04T09:00:00.0" } }, "identity_changed"],
  ])("skips %s before downloading the file", async (_name, type, change, reason) => {
    const { result, paths } = await acquire(type, detailReply(type, change));
    expect(result).toEqual({ state: "skipped", reason });
    expect(paths.some(path => path.startsWith("/download-service/"))).toBe(false);
  });

  it("skips a file that does not verify", async () => {
    decodes({ state: "unverified", reason: "clock" });
    expect((await acquire("pilates")).result).toEqual({ state: "skipped", reason: "recording_unverified" });
  });

  it.each([["the switch off", undefined, "other_activity_type"], ["a later first start", start + 1, "before_activation"]] as const)(
    "sends nothing to Garmin with %s", async (_name, from, reason) => {
      const sent: string[] = [];
      const result = await acquireScheduled({ enabled: () => true, now: () => now, policy }, {
        credential: () => { throw Error("unused"); }, sendOnce: async request => { sent.push(request.url); throw Error("unused"); },
      }, row("pilates"), new AbortController().signal, async () => {}, from);
      expect(result).toEqual({ state: "skipped", reason });
      expect(sent).toEqual([]);
    });

  it("screens a type against the kind it was listed as", () => {
    const data = (type: string) => ({ detail: Buffer.from(detailReply(type)), associated: Buffer.alloc(0) });
    expect(screenOrdinaryActivity(activity, start, data("strength_training"), "strength_training")).toBe("fit");
    expect(screenOrdinaryActivity(activity, start, data("strength_training"), "pilates")).toEqual({ state: "uncertain", reason: "conflict" });
    // The outdoor default is unchanged: it refuses other types and asks for linked workouts.
    expect(screenOrdinaryActivity(activity, start, data("treadmill_running"))).toEqual({ state: "uncertain", reason: "conflict" });
    expect(screenOrdinaryActivity(activity, start, data("running"))).toBe("associated");
  });
});

// SHA-256 of these synthetic envelopes on origin/main 4a532ed1, before introducing v3.
it("keeps the exact v1 outdoor bytes and reads the original summary", async () => {
  const normalized = normalizeFitProjection({
    environment: "outdoor", manual: false,
    sessions: [{ sport: 1, startTime: fitStart, elapsedSeconds: elapsed, timerSeconds: timer, distanceM: meters }],
    events: [], laps: [], records: [0, 1, 2].map(ordinal => ({
      ordinal, timestamp: fitStart + ordinal, heartRate: 130, positionLat: ordinal, positionLong: -ordinal,
    })),
  });
  if (normalized.status !== "normalized") throw Error("fixture normalization failed");
  const fixture = decoded();
  const fit = { ...normalized, evidence: { ...fixture.evidence, ...normalized.evidence } };
  vi.spyOn(decoder, "decodeOwnerOriginal").mockResolvedValue({ state: "eligible", fit });
  const { result } = await acquire("running", detailReply("running", { summary: { distance: meters } }));
  if (result.state !== "normalized") throw Error("not acquired");
  expect(createHash("sha256").update(result.bytes).digest("hex"))
    .toBe("0d68ca4983eaafef5b0f0cfab48908b9fdcdd1ce590236f59f2f167a89d8e3c6");
  const road = vi.spyOn(decoder, "decodeRunOriginal").mockResolvedValue({ state: "eligible", fit });
  const enabled = await acquire("running", detailReply("running", { summary: { distance: meters } }), { allRuns: true });
  expect(enabled.result).toEqual(result);
  expect(road.mock.calls[0][4]).toBe(true);
  expect(enabled.paths.some(path => path.endsWith("/workouts"))).toBe(false);
  const parsed = parseStoredDetail(result.bytes.toString(), { id: activity, startMs: start });
  expect(workoutSummary(parsed, "w", result.sha256, 1, now)).toMatchObject({ startMs: start, distanceMeters: meters });
});

it("keeps the exact v2 treadmill bytes", async () => {
  decodes(assess("treadmill_run"));
  const { result } = await acquire("treadmill_running");
  if (result.state !== "normalized") throw Error("not acquired");
  expect(createHash("sha256").update(result.bytes).digest("hex"))
    .toBe("c10d6947a168373415dac75cb751d53cc5104ebfaf85d029f200c4385609d037");
  expect(parseStoredDetail(result.bytes.toString(), { id: activity, startMs: start }).kind).toBe("treadmill_run");
});

describe("stored detail v2", () => {
  const encoded = (kind: Kind) => {
    const outcome = assess(kind);
    if (outcome.state !== "verified") throw Error("not verified");
    return JSON.parse(encodeAddedDetail(kind, outcome.detail).toString());
  };
  const candidate = { id: activity, startMs: start };
  it.each([
    ["an unknown kind", (e: Record<string, unknown>) => ({ ...e, kind: "yoga" })],
    ["another kind", (e: Record<string, unknown>) => ({ ...e, kind: "pilates" })],
    ["an extra field", (e: Record<string, unknown>) => ({ ...e, compact: "" })],
    ["an outdoor version", (e: Record<string, unknown>) => ({ ...e, v: 1 })],
    ["a changed detail", (e: Record<string, unknown>) => ({ ...e, normalized: String(e.normalized) + " " })],
  ])("rejects %s", (_name, change) => {
    expect(() => parseStoredDetail(JSON.stringify(change(encoded("strength"))), candidate)).toThrow();
  });
  it("rejects a detail stored for another start", () => {
    expect(() => parseStoredDetail(JSON.stringify(encoded("treadmill_run")), { ...candidate, startMs: start + 1000 })).toThrow();
  });
});

it.each(["running", "trail_running", "track_running", "ultra_run", "virtual_run", "treadmill_running",
  "indoor_running", "obstacle_run"])("publishes %s with the Connect distance exactly once", async type => {
  const { assessRun } = await import("@/lib/garmin/outdoorPolicy");
  const { classifyGarminRunKind } = await import("@/lib/garmin/activityKinds");
  const corrected = 5000;
  const input = projection("treadmill_run", { subSport: 99 });
  vi.spyOn(decoder, "decodeRunOriginal").mockImplementation(async (_bytes, _cutoff, _signal, observed) =>
    assessRun(input, true, observed, intake(input)));
  const { result, paths } = await acquire(type, detailReply(type, { summary: { distance: corrected } }), { allRuns: true });
  expect(paths.some(path => path.endsWith("/workouts"))).toBe(false);
  if (result.state !== "normalized") throw Error("missing envelope");
  const parsed = parseStoredDetail(result.bytes.toString(), row(type));
  expect(parsed.detail.sessions[0].recordedDistanceM).toBe(meters);
  const workoutId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  expect(() => workoutSummary(parsed, workoutId, result.sha256, 1, now)).toThrow();
  const summary = workoutSummary(parsed, workoutId, result.sha256, 1, now, true);
  expect(summary).toMatchObject({ schema: 3, kind: classifyGarminRunKind(type), structured: true,
    distanceMeters: corrected, distanceSource: "corrected" });
  const { inventory, docs } = memoryStore(firestore, "owner", [{ id: manual, data: {
      workoutId: manual, source: "manual", entrySource: "manual", sourceName: "Manual Entry", activityType: "pilates",
      displayType: "Pilates", isRunLike: false, durationSeconds: 3600,
      startDate: new Date("2026-11-01T14:00:00Z"), endDate: new Date("2026-11-01T15:00:00Z"),
    } }]);
  const object = { key: "k", generation: "1", sha256: result.sha256, bytes: result.bytes.length };
  const record = { claim: "c".repeat(64), id: activity, startMs: start, object, summary };
  for (let i = 0; i < 2; i++) expect(await inventory.publishGarmin(record, () => true, true)).toBe("published");
  expect((await inventory.view()).rows).toHaveLength(2);
  expect(garminParentWorkout(workoutId, docs.get("users/owner/healthWorkouts/" + workoutId)!))
    .toMatchObject({ isRunLike: true, distanceMiles: corrected / 1609.344, hasRoute: false });
});

it("refuses manual and nonoriginal runs before download", async () => {
  for (const [metadata, reason] of [[{ manualActivity: true }, "manual_entry"], [{ isOriginal: false }, "not_original"]] as const) {
    const { result, paths } = await acquire("trail_running", detailReply("trail_running", { metadata }), { allRuns: true });
    expect(result).toEqual({ state: "skipped", reason });
    expect(paths).toHaveLength(2);
  }
});

it("returns unavailable on a decoder timeout or cancellation", async () => {
  const observation = { ...observed("treadmill_run"), kind: "treadmill_run" as const, meters };
  const bytes = new Uint8Array([1]);
  expect(await decoder.decodeRunOriginal(bytes, Date.now() - 1, new AbortController().signal, observation))
    .toEqual({ state: "unavailable" });
  expect(await decoder.decodeRunOriginal(bytes, Date.now() + 5000, AbortSignal.abort(), observation))
    .toEqual({ state: "unavailable" });
});

describe("D27 HIIT and rides", () => {
  it.each(["hiit", "cycling", "road_biking", "mountain_biking", "gravel_cycling", "cyclocross",
    "downhill_biking", "track_cycling", "recumbent_cycling", "bmx", "indoor_cycling", "virtual_ride",
    "e_bike_fitness", "e_bike_mountain"])("admits only the exact %s key with added kinds enabled", type => {
    expect(classifyGarminActivity(type)).toBe(type === "hiit" ? type : "cycling");
    expect(ineligible(row(type), { allRuns: true })).toBe("other_activity_type");
    expect(ineligible(row(type), { allRuns: true, addedFromMs: start })).toBeUndefined();
  });
  it.each(["motorcycling", "walking", "hiking", "HIIT", "other_cycling", "cycling "])("rejects %s", type => {
    expect(classifyGarminActivity(type)).toBeNull();
    expect(ineligible(row(type), { allRuns: true, addedFromMs: start })).toBe("other_activity_type");
  });
  it.each([
    ["hiit", 62, 0], ["hiit", 4, 70], ["hiit", 10, 70],
    ["cycling", 2, 0], ["cycling", 21, 0], ["cycling", 4, 5], ["cycling", 10, 5],
    ["cycling", 4, 6], ["cycling", 10, 6],
  ] as const)("checks %s sport %i and sub-sport %i independently of the list", (kind, sport, subSport) => {
    const input = projection(kind, { sport, subSport });
    expect(assess(kind, input).state).toBe("verified");
    const other = kind === "hiit" ? "cycling" : "hiit";
    expect(assess(other, input)).toEqual({ state: "unverified", reason: "conflict" });
    expect(claimAfterSkip(row(other), "recording_unverified")).toEqual({ state: "retryable" });
  });

  it.each([
    ["hiit", "hiit", meters], ["cycling", "road_biking", meters], ["cycling", "indoor_cycling", undefined],
  ] as const)("publishes %s from %s with recorded distance %s", async (kind, type, distanceM) => {
    const base = projection(kind, { distanceM, totalAscentM: 20, totalDescentM: 12, avgCadenceRpm: 85 });
    const outcome = assess(kind, { ...base,
      laps: [{ ...base.sessions[0], index: 0 }],
      records: base.records.map(r => ({ ...r, positionLat: 100, positionLong: 200, altitudeM: 20,
        enhancedAltitudeM: 24, cadenceRpm: 91, distanceM })),
    });
    if (outcome.state !== "verified") throw Error("FIT not verified");
    const decode = decodes(outcome);
    const { result } = await acquire(type, detailReply(type, { summary: { distance: distanceM } }));
    expect(decode.mock.calls[0][3]).toMatchObject({ kind });
    if (result.state !== "normalized") throw Error("not acquired");
    const parsed = parseStoredDetail(result.bytes.toString(), row(type));
    const detail = JSON.stringify(parsed.detail);
    expect(detail).not.toMatch(/latDeg|lonDeg|altitudeM|elevationGainM|elevationLossM|calories|cadenceSPM/i);
    if (kind === "hiit") expect(detail).not.toMatch(/distanceM/i);
    const wire = workoutSummary(parsed, addedWires[kind].workoutId, result.sha256, 1, now);
    const { inventory, docs } = seedInventory();
    expect(await inventory.publishGarmin({ claim: "c".repeat(64), id: activity, startMs: start, summary: wire,
      object: { key: "k", generation: "1", sha256: result.sha256, bytes: result.bytes.length } }, () => true)).toBe("published");
    const parent = docs.get("users/owner/healthWorkouts/" + wire.workoutId)!;
    const read = garminParentWorkout(wire.workoutId, parent);
    expect(read).toMatchObject({ isRunLike: false, avgPaceSecPerMile: null, cadenceSPM: null,
      calories: null, elevationGainM: null, hasRoute: false, avgHeartRate: 121,
      displayType: kind === "cycling" ? "Cycling" : "HIIT" });
    expect(WORKOUT_CATEGORY_HK_TYPES[kind]).toContain(read.activityType);
    expect(isOtfOrHiit(read)).toBe(kind === "hiit");
    expect(resolveDisplayLoad(read, 190, 55)).toBe(computeTrainingLoadV2(timer, 121, 190, 55, read.activityType));
    if (kind === "cycling" && distanceM) {
      expect(read.distanceMiles).toBeCloseTo(distanceM / 1609.344);
      expect(read.avgSpeedMPS).toBeCloseTo(distanceM / timer);
    } else {
      expect(parent).not.toHaveProperty("distanceMiles");
      expect(read).toMatchObject({ distanceMilesRecorded: false, distanceMeters: null, avgSpeedMPS: null });
    }
    expect((await inventory.view()).rows).toHaveLength(2);
  });

  it("counts rides and classes only as workouts in weekly selection and Annual Insights", () => {
    const run = qualifyGarminWorkout(outdoorWire);
    const records = [run, qualifyGarminWorkout(addedWires.hiit),
      qualifyGarminWorkout({ ...addedWires.cycling, distanceMeters: 160934.4 })];
    expect(selectRuns(records)).toEqual([run]);
    const report = summarize({ records, duplicates: [] }, { start: "2027-01-01", end: "2027-01-31" });
    expect(report.metrics.miles.value).toBeCloseTo(3);
    expect(report.metrics.workouts.value).toBe(2);
  });

  it("rejects malformed v2 channels and unknown kinds", () => {
    expect(() => qualifyGarminWorkout({ ...addedWires.hiit, distanceMeters: 1 })).toThrow();
    expect(() => qualifyGarminWorkout({ ...addedWires.cycling, cadenceSPM: 80 })).toThrow();
    expect(() => qualifyGarminWorkout({ ...addedWires.cycling, distanceMeters: -1 })).toThrow();
    expect(() => qualifyGarminWorkout({ ...addedWires.cycling, kind: "motorcycling" as never })).toThrow();
  });
});

it("keeps v2 bytes stable when optional provider energy is missing, numeric or inconsistent", async () => {
  decodes(assess("pilates"));
  const digests = new Set<string>();
  for (const summary of [{}, { calories: 496 }, { calories: 496, bmrCalories: 62 },
    { calories: 0, bmrCalories: 0 }, { calories: 10, bmrCalories: 11 }, { calories: -1 }]) {
    const { result } = await acquire("pilates", detailReply("pilates", { summary }));
    if (result.state !== "normalized") throw Error("otherwise eligible workout was lost");
    digests.add(result.sha256);
    const raw = result.bytes.toString();
    expect(raw).not.toMatch(/calories|kcal/i);
    expect(() => parseStoredDetail(JSON.stringify({ ...JSON.parse(raw), activeKcal: 434 }), row("pilates"))).toThrow();
  }
  expect(digests.size).toBe(1);
});
