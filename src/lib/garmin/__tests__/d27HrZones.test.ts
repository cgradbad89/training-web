// @vitest-environment node
import { createHash } from "node:crypto";
import * as firestore from "@google-cloud/firestore";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "@/services/__tests__/memoryStore";
import type { Basis } from "@/services/workoutDerived.server";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { UserSettings } from "@/types/userSettings";
import { exclusionOverride, fieldOverride } from "@/utils/__tests__/fixtures/currentImpactFixture";
import { annualIntensity } from "@/app/(app)/annual-insights/annualAnalysis";
import { storedWeek } from "@/app/(app)/plan-insights/Training";
import { zoneTime } from "@/components/insights/personalReport";
import { garminParentWorkout, qualifyGarminWorkout } from "@/utils/garminWorkout";
import { annualWorkoutRecords } from "@/utils/reporting/annualActivity";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { storedZones } from "@/utils/storedZones";
import { buildTrainingQuality } from "@/utils/trainingQuality";
import { buildQualityObservations } from "@/utils/trainingQualityObservations";
import { splitRecording } from "./splitRecording";
import { computeTrainingLoadV2, hasCurrentStoredLoad, resolveDisplayLoad } from "@/utils/trainingLoad";
import { computeZoneBreakdown } from "@/utils/zoneBreakdown";
import { previewGarminZones, previewNativeZones } from "../../../../tools/garmin-hosted/d27HrZonePreview.mts";
import { encodeRunDetail, parseStoredDetail, workoutSummary } from "../d27Detail.server";
import { deriveGarminZones } from "../d27HrZones.server";
import { normalizeRunKind } from "../fitNormalization";
import { digest } from "../routineContracts.server";
import { addedWires, outdoorWire, storedParent } from "./addedKindFixtures";

const anchors = { maxHr: 180, restingHr: 60 };
const prefs = { maxHeartRate: 180, restingHeartRate: 60 } as UserSettings;
const startMs = Date.parse("2026-12-27T15:00:00Z");
const startTime = (startMs - Date.UTC(1989, 11, 31)) / 1000;
const now = new Date(startMs + 7200000);
const { workoutId } = outdoorWire;
const summary = { ...outdoorWire, startMs, importedMs: +now, timerSeconds: 600, elapsedSeconds: 600, distanceMeters: 1600 };
const claim = "c".repeat(64), id = "9001";
const meta = { kind: "outdoor_run", route: "none", structured: false, distanceSource: "file",
  sourceDate: "2026-12-27", sourceTime: "10:00:00" } as const;

function recording(read = (i: number): number | undefined => [40, 132, 144, 156, 168, 220][i],
  times = [0, 120, 240, 360, 480, 600], events = [0, 600], timerSeconds = 600) {
  const result = normalizeRunKind({
    sessions: [{ sport: 1, startTime, timerSeconds, elapsedSeconds: 600, distanceM: 1600, avgHeartRate: 141 }],
    manual: false, reportedSessions: 1, laps: [],
    records: times.map((t, i) => ({ ordinal: i, timestamp: startTime + t, heartRate: read(i) })),
    events: events.map((t, i) => ({ ordinal: 5000 + i, timestamp: startTime + t, event: 0, eventType: i % 2 })),
  }, "outdoor_run");
  if (result.status !== "mapped") throw Error("invalid synthetic detail");
  return result.detail;
}

function retained(detail = recording()) {
  const raw = encodeRunDetail(meta, detail).toString();
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const object = { key: "r1/owner/d27/" + claim + ".json", generation: "1", bytes: Buffer.byteLength(raw), sha256 };
  const wire = workoutSummary(parseStoredDetail(raw, { id, startMs }), workoutId, sha256, 1, +now, true);
  const receipt = { id, claim, startMs, object, summary: wire, outcome: "published", fingerprint: digest([claim, id, startMs, object]) };
  return { receipt, raw, parent: storedParent(wire) };
}

const run = qualifyGarminWorkout(summary);
const calculated = (detail = recording(), settings = prefs) =>
  deriveGarminZones(qualifyGarminWorkout({ ...summary, timerSeconds: detail.sessions[0].timerSeconds }), detail, settings);
const read = (z: unknown, fields = {}) => garminParentWorkout(workoutId, { ...storedParent(summary), d27HrZones: z, ...fields });
const quality = (...workouts: HealthWorkout[]) => buildTrainingQuality(workouts, anchors, now);
const observations = (...workouts: HealthWorkout[]) =>
  buildQualityObservations({ workouts, anchors, complete: true, correctedIds: new Set(), now });

describe("verified record intervals", () => {
  it("uses reserve cuts inclusively, successive readings, and original milliseconds without a tail", () => {
    const d = recording();
    d.sessions[0].zones = { mode: "device", thresholds: [120], secondsByBin: [0, 600] };
    expect(calculated(d)).toMatchObject({ milliseconds: Array(5).fill(120000), coveredMs: 600000, intervals: 5 });
    d.records[0].tMs += 325;
    d.records[5].tMs -= 383;
    expect(calculated(d)).toMatchObject({ milliseconds: [119675, 120000, 120000, 120000, 119617], coveredMs: 599292 });
    expect(deriveGarminZones(run, d)).toMatchObject({ maxHr: 185, restingHr: 60 });
    expect(calculated(d, { ...prefs, maxHeartRate: 60 })).toMatchObject({ reason: "settings" });
  });

  it("checks the Settings input range and never falls back from corrupt saved anchors", () => {
    for (const fields of [{ maxHeartRate: 231 }, { restingHeartRate: 29 }, { restingHeartRate: 121 }]) {
      expect(calculated(recording(), { ...prefs, ...fields })).toMatchObject({ reason: "settings" });
    }
    expect(read({ ...calculated(), maxHr: 231 }).garminHrZones).toBeNull();
  });

  it("uses whole intervals only inside the verified timer edges", () => {
    const d = recording();
    d.events[0].tMs++;
    d.events[1].tMs--;
    expect(calculated(d)).toMatchObject({ milliseconds: [0, 120000, 120000, 120000, 0], coveredMs: 360000 });
  });

  it.each([undefined, 39, 221])("never bridges a missing or rejected record (%s)", value => {
    const d = recording(i => i === 1 ? value : 220, [0, 5, 10, 15]);
    expect(calculated(d)).toMatchObject({ milliseconds: [0, 0, 0, 0, 5000], intervals: 1 });
    expect(quality(read(calculated(d)))).toMatchObject({ measuredSeconds: 5, easyShare: 0, measuredRuns: 1 });
  });

  it("skips long gaps entirely and never supplies time from session average or native totals", () => {
    const d = recording(() => undefined);
    d.sessions[0].zones = { mode: "watch", thresholds: [130], secondsByBin: [550, 50] };
    expect(calculated(d)).toMatchObject({ reason: "missing" });
    expect(calculated(recording(() => 140, [0, 121, 600]))).toMatchObject({ reason: "gap" });
    const w = read(calculated(d));
    expect(resolveDisplayLoad(w, 180, 60)).toBeGreaterThan(0);
    expect(quality(w)).toMatchObject({ easyShare: null, measuredRuns: 0 });
    expect(observations(w)[0].zoneReason).toMatch(/Fewer than two/);
  });

  it("uses no session mean when it is absent and accepts a treadmill without GPS", () => {
    const d = recording();
    delete d.sessions[0].avgHeartRate;
    d.sessions[0].subtype = "treadmill";
    const w = qualifyGarminWorkout({ ...summary, kind: "treadmill_run", avgHeartRate: undefined });
    expect(deriveGarminZones(w, d)).toMatchObject({ coveredMs: 600000 });
    expect(deriveGarminZones(qualifyGarminWorkout(addedWires.strength), d)).toBeUndefined();
  });

  it("does not charge stops, in-pause HR or either straddling step", () => {
    const times = [0, 30, 45, 60, 90, 120];
    expect(calculated(recording(() => 140, times, [0, 30, 60, 600], 570))).toMatchObject({ coveredMs: 90000 });
    expect(calculated(recording(() => 140, times, [0, 32, 59, 600], 573))).toMatchObject({ coveredMs: 90000 });
    expect(calculated(recording(() => 140, [0, 60, 120], [0, 30, 35, 600], 595))).toMatchObject({ coveredMs: 60000 });
    expect(calculated(recording(() => 140, times, [], 570))).toMatchObject({ reason: "pause" });
    expect(calculated(recording(() => 140, times, [0]))).toMatchObject({ reason: "pause" });
  });

  it.each([1, 493, 1000])("holds even a +%i ms end violation allowed by intake", ms => {
    const d = recording();
    d.records.at(-1)!.tMs += ms;
    expect(calculated(d)).toMatchObject({ reason: "timing" });
    expect(quality(read(calculated(d))).measuredSeconds).toBe(0);
  });

  it("rejects duplicate, reversed, early or incoherent timestamps and bad coverage", () => {
    const d = recording();
    d.records[0].tMs--;
    expect(calculated(d)).toMatchObject({ reason: "timing" });
    d.records[0].tMs = d.records[1].tMs;
    expect(calculated(d)).toMatchObject({ reason: "timing" });
    d.records[0].tMs++;
    expect(calculated(d)).toBeUndefined();
    expect(calculated({ ...recording(), records: [] })).toBeUndefined();
    expect(deriveGarminZones({ ...run, durationSeconds: 590 }, recording())).toBeUndefined();
    const tooMuch = recording(() => 140, [0, 30, 60, 180, 300, 420, 540, 600], [0, 30, 60, 600], 569.8);
    expect(calculated(tooMuch)).toMatchObject({ reason: "timing" });
  });
});

describe("parent qualification across readers", () => {
  it("keeps eligible clocks, bands and true zero consistent without needing details", () => {
    const w = read(calculated());
    expect(quality(w)).toMatchObject({ measuredSeconds: 600, eligibleSeconds: 600, easyShare: 0.4 });
    expect(observations(w)[0]).toMatchObject({ measured: 600, easy: 240, screen: "Below 90% in Z1–2", zoneReason: null });
    expect(annualIntensity(annualWorkoutRecords([w], {}).records, anchors)).toEqual({
      measured: 1, eligible: 1, shares: Array(5).fill(0.2) });
    expect(storedWeek([w], anchors)).toMatchObject({ covered: 1, zones: Array(5).fill(120), seconds: 600 });
    expect(zoneTime([w], 180, 60)).toEqual({ covered: 1, seconds: Array(5).fill(120), total: 600 });
    expect(storedZones(w, { ...anchors, restingHr: 61 }).reason).toBe("HR settings changed");
    expect(zoneTime([w], 185, 60).total).toBe(0);
    expect(storedZones(run, anchors).reason).toBe("No published Garmin zones");
  });

  it("retains 90/90 screening, baseline and correction gates separately from measured time", () => {
    const d = recording(i => i === 9 ? 180 : 140, Array.from({ length: 11 }, (_, i) => i * 54));
    const w = read(calculated(d));
    expect(observations(w)[0]).toMatchObject({ measured: 540, easy: 486, efficiency: { candidate: true, reason: "Building baseline" } });
    const edited = buildQualityObservations({ workouts: [w], anchors, complete: true, correctedIds: new Set([workoutId]), now });
    expect(edited[0]).toMatchObject({ measured: 540, efficiency: { reason: "Corrected run" } });
    expect(quality(w).easyShare).toBe(0.9);
  });

  it("accepts exact 90% boundaries at millisecond precision and rejects one ms short", () => {
    const wire = { ...summary, timerSeconds: 600.04, elapsedSeconds: 600.04 };
    function screen(full: boolean, short: number) {
      const d = recording(i => i === 5 ? 180 : 140, full ? [0, 120, 240, 360, 480, 540, 600] : [0, 120, 240, 360, 480, 540]);
      d.sessions[0].timerSeconds = d.sessions[0].elapsedSeconds = wire.timerSeconds;
      d.events[1].tMs += 40;
      d.records[5].tMs += 36 - short;
      if (full) d.records[6].tMs += 40;
      const zones = deriveGarminZones(qualifyGarminWorkout(wire), d, prefs);
      return observations(garminParentWorkout(workoutId, { ...storedParent(wire), d27HrZones: zones }))[0].screen;
    }
    expect(screen(false, 0)).toBeNull();
    expect(screen(true, 0)).toBeNull();
    expect(screen(false, 1)).toBe("Below 90% coverage");
    expect(screen(true, 1)).toBe("Below 90% in Z1–2");
  });

  it("keeps verified zone time independent of provider distance corrections, structure and environment", () => {
    const d = recording(() => 140);
    for (const [delta, reason] of [
      [{ distanceSource: "corrected", distanceMeters: 1900 }, "Corrected run"],
      [{ structured: true }, "Structured effort"],
      [{ kind: "indoor_run" }, "Indoor run"],
    ] as const) {
      const wire = { ...summary, ...meta, schema: 3 as const, ...delta };
      const zones = deriveGarminZones(qualifyGarminWorkout(wire), d, prefs);
      const w = garminParentWorkout(workoutId, { ...storedParent(wire), d27HrZones: zones });
      expect(observations(w)[0]).toMatchObject({ measured: 600, easy: 600, efficiency: { reason, valuePct: null } });
    }
  });

  it("never accepts unbound native buckets, stale revisions, incorrect structural fields or changed clocks", () => {
    const valid = calculated()!;
    const w = read(valid);
    for (const change of [{ sourceName: "Watch" }, { avgHeartRate: 175 }, { elapsedSeconds: 605 }, { durationSeconds: 800 }, { distanceMeters: 1500 },
      { entrySource: "manual" }, { startDate: new Date(0) }, { displayType: "Treadmill Run" }])
      expect(quality(read(valid, change)).measuredRuns).toBe(0);
    for (const change of [{ activeGeneration: "d".repeat(64) }, { publicationRevision: 2 }, { elapsedSeconds: 605 },
      { sourceProvider: "apple" }, { distanceSource: "corrected" }, { garminRunKind: "track_run" }] as const)
      expect(quality({ ...w, ...change }).measuredRuns).toBe(0);
    for (const change of [{ durationSecondsOverride: 500 }, { distanceMilesOverride: 4 }, { runTypeOverride: "Indoor" }]) {
      const [effective] = selectEffectiveWorkouts([w], fieldOverride(workoutId, change));
      expect(quality(effective)).toMatchObject({ measuredRuns: 0, eligibleSeconds: change.durationSecondsOverride ?? 600 });
    }
    expect(selectEffectiveWorkouts([w], exclusionOverride(workoutId))).toEqual([]);
    expect(quality(w).measuredRuns).toBe(1);
  });

  it("does not choose a winner on duplicates or resurrect a withdrawal", () => {
    const w = read(calculated());
    for (const other of [w, { ...w, publicationRevision: 2 }, { ...w, publicationStatus: "withdrawn" as const }]) {
      expect(quality(w, other).eligibleRuns).toBe(0);
      expect(observations(other, w)).toEqual([]);
      expect(annualIntensity([w, other], anchors).eligible).toBe(0);
      expect(storedWeek([w, other], anchors).covered).toBe(0);
      expect(zoneTime([w, other], 180, 60).covered).toBe(0);
    }
  });

  it("isolates malformed or newer fields even if a native route cache exists", () => {
    const z = calculated()!;
    const cache = computeZoneBreakdown([], anchors, null);
    cache.hrZones = Array.from({ length: 5 }, (_, i) => ({ zone: i + 1, seconds: 100, pct: 20, label: "" }));
    for (const v of [undefined, null, {}, 1, { ...z, extra: true }, { ...z, basis: "old" }, { ...z, method: "new" },
      { ...z, intervals: 1 }, { ...z, coveredMs: 590000 }, { ...z, hrZoneModelVersion: 1 },
      { ...z, milliseconds: [1, 2] }, { ...z, milliseconds: [0, -1, 0, 0, 600001] },
      { ...z, milliseconds: [0, NaN, 0, 0, 600000] }, { ...z, reason: "timing" }])
      expect(quality({ ...read(v), zoneBreakdown: cache }).measuredRuns).toBe(0);
  });
});

describe("retained review, no writer", () => {
  it("returns one field, verifies exact bytes and binding and refuses conflicts or replay", () => {
    const { parent, receipt, raw } = retained();
    const before = JSON.stringify(parent);
    const result = previewGarminZones(parent, receipt, raw, prefs, null);
    if (result.status !== "eligible") throw Error("unexpected hold");
    expect(Object.keys(result.patch)).toEqual(["d27HrZones"]);
    expect(result.bytes).toBeLessThan(1024);
    expect(JSON.stringify(parent)).toBe(before);
    const projected = { ...parent, ...result.patch };
    expect(previewGarminZones(projected, receipt, raw, prefs, null).status).toBe("unchanged");
    expect(previewGarminZones(projected, receipt, raw, null, null).status).toBe("conflict");
    expect(previewGarminZones(parent, receipt, undefined, prefs, null).status).toBe("missing");
    expect(previewGarminZones(parent, receipt, raw + " ", prefs, null).status).toBe("conflict");
    expect(previewGarminZones(parent, { ...receipt, fingerprint: "wrong" }, raw, prefs, null).status).toBe("conflict");
    expect(previewGarminZones(parent, receipt, raw, prefs, exclusionOverride(workoutId)[workoutId]).status).toBe("excluded");
    for (const change of [{ d27HrZones: {} }, { publicationStatus: "withdrawn" }, { activeGeneration: "0".repeat(64) }])
      expect(previewGarminZones({ ...parent, ...change }, receipt, raw, prefs, null).status).toBe("conflict");
    const none = retained(recording(() => undefined));
    expect(previewGarminZones(none.parent, none.receipt, none.raw, prefs, null)).toMatchObject({ status: "unavailable", reason: "missing" });
  });

  it.each([325, 383, 13378])("keeps a native +%i ms discrepancy intact, out of efficiency and reviewable", ms => {
    const points = [0, 100000, 200000, 300000 + ms].map((offset, index) => ({
      timestamp: new Date(startMs + offset).toISOString(), index, lat: 40 + index * 0.001, lng: -74,
      hr: 130, speed: 1, altitude: 0,
    }));
    const row = { workoutId: "apple", isRunLike: true, hasRoute: true, durationSeconds: 300,
      distanceMiles: 0.2, routeComplete: true, routePointCount: points.length };
    const basis: Basis = { row, settings: prefs, points, samples: [], revision: "w", routeRevision: "r", settingsRevision: "s" };
    expect(previewNativeZones(basis, null)).toBe("review-route");
    const cache = computeZoneBreakdown(points, anchors, null);
    const w = { ...row, startDate: new Date(startMs), endDate: new Date(startMs + 300000 + ms),
      sourceName: "Watch", zoneBreakdown: cache } as HealthWorkout;
    expect(quality(w)).toMatchObject({ measuredSeconds: 300 + ms / 1000, eligibleSeconds: 300, easyShare: 1 });
    expect(observations(w)[0].screen).toBe("Zone time exceeds recorded time");
    expect(previewNativeZones({ ...basis, row: { ...row, zoneBreakdown: cache } }, null)).toBe("unchanged");
    expect(previewNativeZones({ ...basis, row: { ...row, zoneBreakdown: { ...cache, maxHr: 185 } } }, null)).toBe("review-settings");
    expect(previewNativeZones({ ...basis, row: { ...row, routeComplete: false } }, null)).toBe("excluded");
  });
});

// Exercise the actual HTTP dispatch and settlement; replace only transport,
// identity and storage. No listener, SDK login, emulator or remote resources.
const ports = vi.hoisted(() => ({
  listen: vi.fn(), handler: vi.fn(), database: vi.fn(), request: vi.fn(), reply: vi.fn(), read: vi.fn(),
}));
vi.mock("node:http", async importOriginal => ({
  ...await importOriginal<typeof import("node:http")>(),
  createServer: (handler: typeof ports.handler) => { ports.handler = handler; return { listen: ports.listen }; },
}));
vi.mock("../ownerDatabase.server", () => ({ database: ports.database }));
vi.mock("../d27Detail.server", async importOriginal => ({
  ...await importOriginal<typeof import("../d27Detail.server")>(), detailObjects: () => ({ read: ports.read }),
}));
vi.mock("../../../../tools/garmin-private-worker/d27Identity.mts", () => ({
  serviceIdentity: async () => ({ uid: "owner" }), account: () => "fixture", environment: () => "fixture",
  verifyCaller: () => async () => ({ expires: Date.now() + 60000 }), requestJson: ports.request, reply: ports.reply,
}));

function publisherStore() {
  const other = "manual_f4137838-6438-49da-84ba-90c7de96838a";
  return memoryStore(firestore, "owner", [{ id: other, data: {
    workoutId: other, source: "manual", sourceName: "Manual Entry", entrySource: "manual",
    activityType: "pilates", displayType: "Pilates", isRunLike: false, durationSeconds: 60,
    startDate: new Date(startMs - 180000), endDate: new Date(startMs - 120000),
  } }]);
}

it("publishes at /d27/publish with existing settings and no detail navigation, then replays without mutation", async () => {
  const { raw, receipt } = retained();
  const { docs, db } = publisherStore();
  vi.useFakeTimers({ now: +now + 60000, toFake: ["Date"] });
  docs.set("users/owner/settings/prefs", prefs as unknown as Record<string, unknown>);
  ports.database.mockReturnValue(db);
  ports.read.mockResolvedValue(raw);
  ports.request.mockReturnValue({ workoutId, claim, id, object: receipt.object, startMs, importedMs: +now, until: Date.now() + 60000 });
  vi.stubEnv("GARMIN_D27_ALL_RUNS", "on");
  try {
    await import("../../../../tools/garmin-hosted/d27Publisher.mts");
    const publish = () => ports.handler({ url: "/d27/publish" }, {});
    await publish();
    expect(ports.reply).toHaveBeenCalledWith({}, 200, { outcome: "published" });
    expect(ports.read).toHaveBeenCalledTimes(1);
    const parent = docs.get("users/owner/healthWorkouts/" + workoutId)!;
    expect(parent.d27HrZones).toMatchObject({ ...anchors, coveredMs: 600000, intervals: 5 });
    expect(quality(garminParentWorkout(workoutId, parent))).toMatchObject({ measuredRuns: 1, easyShare: 0.4 });
    expect(vi.mocked(db.doc).mock.calls.filter(([path]) => path.endsWith("settings/prefs"))).toHaveLength(1);
    expect(db.runTransaction).toHaveBeenCalledTimes(1);
    const before = JSON.stringify([...docs]);
    await publish();
    expect(ports.reply).toHaveBeenLastCalledWith({}, 200, { outcome: "published" });
    expect(JSON.stringify([...docs])).toBe(before);
    expect(ports.read).toHaveBeenCalledTimes(2);
    // An ordinary second run lacks usable zones but still settles in one
    // transaction with the same one object read and one settings lookup.
    const later = recording(() => undefined);
    const laterStart = startMs + 900000;
    later.sessions[0].startMs = laterStart;
    for (const row of [...later.records, ...later.events]) row.tMs += 900000;
    const bytes = encodeRunDetail({ ...meta, sourceTime: "10:15:00" }, later);
    const nextId = addedWires.treadmill_run.workoutId, nextClaim = "e".repeat(64);
    const object = { key: "r1/owner/d27/" + nextClaim + ".json", generation: "2", bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex") };
    ports.read.mockResolvedValue(bytes.toString());
    ports.request.mockReturnValue({ workoutId: nextId, claim: nextClaim, id: "9002", object, startMs: laterStart,
      importedMs: +now, until: Date.now() + 60000 });
    await publish();
    expect(ports.reply).toHaveBeenLastCalledWith({}, 200, { outcome: "published" });
    expect(ports.read).toHaveBeenCalledTimes(3);
    expect(db.runTransaction).toHaveBeenCalledTimes(3);
    expect(vi.mocked(db.doc).mock.calls.filter(([path]) => path.endsWith("settings/prefs"))).toHaveLength(2);
    const second = docs.get("users/owner/healthWorkouts/" + nextId)!;
    expect(second.d27HrZones).toMatchObject({ reason: "missing" });
    expect(quality(garminParentWorkout(nextId, second))).toMatchObject({ eligibleRuns: 1, measuredRuns: 0 });
    expect(ports.request).toHaveBeenCalledTimes(3);
    expect(ports.listen).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it.each([
  ["negative", 0, 126, -10], ["flat", 0, 140, 0], ["positive", 0, 154, 10],
  ["overrun", 493, 126, null], ["average", 0, null, null],
] as const)("settles %s evidence once and projects the parent without navigation", async (name, lastMs, bpm, drift) => {
  // The publisher captures its database at module initialization. Each
  // independent dispatch needs its own valid inventory and isolated store.
  vi.resetModules();
  vi.clearAllMocks();
  const { docs, db } = publisherStore();
  docs.set("users/owner/settings/prefs", prefs as unknown as Record<string, unknown>);
  const f = splitRecording({ workoutId, startMs, lastMs, seconds: 3600, miles: 6, stepMs: 5000,
    read: t => bpm === null ? undefined : t < 1800000 ? 140 : bpm });
  const raw = encodeRunDetail(f.summary, f.detail);
  const object = { key: "r1/owner/d27/" + claim + ".json", generation: "1", bytes: raw.length,
    sha256: createHash("sha256").update(raw).digest("hex") };
  vi.useFakeTimers({ now: +now + 60000, toFake: ["Date"] });
  ports.database.mockReturnValue(db);
  ports.read.mockResolvedValue(raw.toString());
  ports.request.mockReturnValue({ workoutId, claim, id, object, startMs, importedMs: +now, until: Date.now() + 60000 });
  vi.stubEnv("GARMIN_D27_ALL_RUNS", "on");
  try {
    await import("../../../../tools/garmin-hosted/d27Publisher.mts");
    await ports.handler({ url: "/d27/publish" }, {});
    expect(ports.reply).toHaveBeenCalledWith({}, 200, { outcome: "published" });
    expect(ports.read).toHaveBeenCalledOnce();
    expect(db.runTransaction).toHaveBeenCalledOnce();
    expect(vi.mocked(db.doc).mock.calls.filter(([path]) => path.endsWith("settings/prefs"))).toHaveLength(1);
    const parent = docs.get("users/owner/healthWorkouts/" + workoutId)!;
    const w = garminParentWorkout(workoutId, parent);
    expect(w.activeGeneration).toBe(object.sha256);
    expect(w.publicationRevision).toBe(1);
    expect(hasCurrentStoredLoad(w, 180, 60)).toBe(drift !== null);
    if (drift === null) {
      const reason = name === "overrun" ? "timing" : "missing";
      expect(w.garminHrZones).toMatchObject({ reason });
      expect(w.garminHrDrift).toMatchObject({ reason });
      expect(quality(w).measuredRuns).toBe(0);
      expect(w.trainingLoadMethod).not.toBe("streamed");
      expect(resolveDisplayLoad(w, 180, 60)).toBe(computeTrainingLoadV2(3600, 101, 180, 60, "running"));
    } else {
      expect(w.garminHrDrift).toMatchObject({ driftPct: drift });
      expect(w.trainingLoadMethod).toBe("streamed");
      expect(resolveDisplayLoad(w, 180, 60)).toBe(w.trainingLoadV2);
      expect(storedZones(w, { maxHr: 181, restingHr: 60 }).reason).toBe("HR settings changed");
      expect(quality(w)).toMatchObject({ measuredRuns: 1, measuredSeconds: 3600, easyShare: drift > 0 ? 0.5 : 1 });
      expect(observations(w)[0].efficiency.candidate).toBe(drift <= 0);
      expect(storedWeek([w], anchors).seconds).toBe(3600);
      expect(annualIntensity(annualWorkoutRecords([w], {}).records, anchors).measured).toBe(1);
    }
    expect(ports.read).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});
