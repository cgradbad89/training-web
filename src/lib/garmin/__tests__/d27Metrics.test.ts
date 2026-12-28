// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "@/services/__tests__/memoryStore";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { resolveDisplayLoad, hasCurrentStoredLoad } from "@/utils/trainingLoad";
import { computeWorkoutAggregationRevision } from "@/utils/aggregatedStats";
import { storedWeek } from "@/app/(app)/plan-insights/Training";
import { loadObservation } from "@/components/insights/personalReport";
import { buildWeeklyLoadModel } from "@/utils/weeklyLoad";
import { buildDailyLoadMap } from "@/utils/trainingLoadSeries";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { repairMetric, type Ports, type Scope, type Target } from "../../../../tools/garmin-hosted/d27MetricsWorkflow.mts";
import { encodeAddedDetail, parseStoredDetail, workoutSummary } from "../d27Detail.server";
import { normalizeFitWorkoutCandidate } from "../fitNormalization";
import { deriveMetrics } from "../d27Metrics.server";
import { reserveMetricAttempt } from "../scheduledSyncStore.server";
import { initialSyncState, syncLimits } from "../scheduledSync.server";
import { addedWires, outdoorWire, storedParent } from "./addedKindFixtures";

const workoutId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", claim = "c".repeat(64), id = "9001";
const startMs = Date.parse("2026-12-27T15:00:00Z");
const startTime = (startMs - Date.UTC(1989, 11, 31)) / 1000;
const wire = { ...addedWires.hiit, workoutId, startMs, avgHeartRate: 130, elapsedSeconds: 1800 };
const prefs = { maxHeartRate: 190, restingHeartRate: 70 };
const energy = { fitProfileVersion: 21222, fitSha256: "a".repeat(64), api: "matched",
  kind: "hiit", policy: "fit-original-session-kcal/v1", totalKcal: 62, restingKcal: 62 } as const;
const hr = (i: number) => i % 120 < 60 ? 70 : 190;
function intervals(step = 1, pause = false, missing = false) {
  const elapsedSeconds = pause ? 1860 : 1800;
  const candidate = normalizeFitWorkoutCandidate({
    environment: "indoor", manual: false, reportedSessions: 1, structured: false,
    sessions: [{ sport: 62, subSport: 0, startTime, timerSeconds: 1800, elapsedSeconds, avgHeartRate: 130 }],
    events: (pause ? [0, 600, 660, 1860] : [0, 1800]).map((t, i) => ({
      ordinal: 2000 + i, timestamp: startTime + t, event: 0, eventType: i % 2,
    })),
    laps: [],
    records: Array.from({ length: elapsedSeconds / step + 1 }, (_, i) => ({
      ordinal: i, timestamp: startTime + i * step,
      heartRate: missing && i % 3 !== 0 ? undefined : hr(pause && i * step >= 660 ? i * step - 60 : i * step),
    })),
  });
  if (candidate.status !== "candidate") throw Error("invalid fixture");
  return candidate.detail;
}
const calculated = (detail = intervals()) => deriveMetrics({ ...wire, elapsedSeconds: detail.sessions[0].elapsedSeconds },
  { detail }, prefs as never);

describe("retained full resolution load", () => {
  it.each([1, 5, 10])("uses raw interval samples every %i seconds without GPS or laps", step => {
    expect(calculated(intervals(step))?.load).toMatchObject({ score: 37, method: "streamed", coveredMs: 1800000 });
  });
  it.each(["outdoor_run", "treadmill_run", "cycling", "strength", "pilates"] as const)(
    "integrates the same unfiltered interval series for %s using its own factor", kind => {
      const detail = intervals(5);
      const running = kind === "outdoor_run" || kind === "treadmill_run";
      detail.sessions[0].sport = running ? "running" : kind;
      if (kind === "treadmill_run") detail.sessions[0].subtype = "treadmill";
      const source = kind === "outdoor_run" ? outdoorWire : addedWires[kind];
      if ("distanceMeters" in source && source.distanceMeters) detail.sessions[0].recordedDistanceM = source.distanceMeters;
      const summary = { ...source, startMs, elapsedSeconds: 1800, avgHeartRate: 130 };
      const d27Metrics = deriveMetrics(summary, { detail }, prefs as never);
      const read = garminParentWorkout(source.workoutId, { ...storedParent(summary), d27Metrics });
      expect(read.isRunLike).toBe(running);
      expect(read.trainingLoadMethod).toBe("streamed");
      const score = kind === "pilates" ? 15 : kind === "strength" ? 19 : 75;
      expect(resolveDisplayLoad(read, 190, 70)).toBe(score);
      expect(loadObservation(read, 190, 70)).toEqual({ value: score, method: "HR stream · stored" });
      expect(storedWeek([read], { maxHr: 190, restingHr: 70 }).loads[0]).toEqual({ method: "streamed", value: score, count: 1 });
      expect(buildWeeklyLoadModel([read], 190, 70, read.startDate).weeks.at(-1)?.total).toBe(score);
      expect([...buildDailyLoadMap([read], 190, 70).values()]).toEqual([{
        runLoad: running ? score : 0, workoutLoad: running ? 0 : score, totalLoad: score,
      }]);
      const fallback = resolveDisplayLoad(read, 200, 70);
      expect(loadObservation(read, 200, 70)).toEqual({ value: fallback, method: "Average HR · calculated" });
      expect(storedWeek([read], { maxHr: 200, restingHr: 70 }).loads[1].value).toBe(fallback);
    });
  it("excludes timer stops, including apparently usable HR inside them", () => {
    expect(calculated(intervals(5, true))?.load).toMatchObject({ score: 37, coveredMs: 1800000 });
  });
  it("clamps an isolated smart-recording gap without dropping a supported session", () => {
    const detail = intervals(5);
    detail.records.splice(25, 5);
    for (const channel of Object.values(detail.coverage))
      if (typeof channel === "object") channel.eligibleRecordCount -= 5;
    detail.coverage.hr.validCount -= 5;
    expect(calculated(detail)?.load?.coveredMs).toBe(1780000);
  });
  it.each(["clock", "count", "order", "partial", "short", "missing", "collapse"])("withholds %s evidence", reason => {
    const detail = intervals(5, reason === "clock", reason === "missing");
    if (reason === "clock") detail.coverage.pauseState = "unresolved";
    if (reason === "count") detail.coverage.hr.validCount--;
    if (reason === "order") detail.records[1].tMs = detail.records[0].tMs;
    if (reason === "collapse") detail.records.forEach(row => row.hrBpm = 72);
    if (reason === "partial" || reason === "short") {
      const n = reason === "short" ? 1 : 15;
      detail.records.splice(n);
      for (const channel of Object.values(detail.coverage))
        if (typeof channel === "object") channel.eligibleRecordCount = n;
      detail.coverage.hr.validCount = n;
    }
    expect(calculated(detail)).toBeUndefined();
  });
  it("invalidates aggregates on basis-only changes and rejects wrong source or override", () => {
    const row = garminParentWorkout(workoutId, { ...storedParent(wire), d27Metrics: calculated() });
    expect(resolveDisplayLoad(row, 190, 70)).toBe(37);
    expect([...buildDailyLoadMap([row], 190, 70).values()]).toEqual([{ runLoad: 0, workoutLoad: 37, totalLoad: 37 }]);
    for (const change of [{ activeGeneration: "a".repeat(64) }, { durationSeconds: 1400 },
      { startDate: new Date() }, { activityType: "running" }, { publicationRevision: 2 }])
      expect(hasCurrentStoredLoad({ ...row, ...change }, 190, 70)).toBe(false);
    expect(hasCurrentStoredLoad(row, 190, 60)).toBe(false);
    expect(computeWorkoutAggregationRevision([row])).not.toEqual(computeWorkoutAggregationRevision([
      { ...row, trainingLoadPublicationBasis: "changed" }]));
    expect(selectEffectiveWorkouts([row], { [workoutId]: { isExcluded: true } as never })).toEqual([]);
  });
  it.each([NaN, Infinity, -1, 1.5, 65535])("rejects invalid FIT component %s independently of ordinary summary", totalKcal => {
    const d27Metrics = { ...calculated(), energy: { ...energy, totalKcal } };
    expect(garminParentWorkout(workoutId, { ...storedParent(wire), d27Metrics }).calories).toBeNull();
  });
});

const user = "users/owner/", path = user + "healthWorkouts/" + workoutId, control = user + "ownerWorkoutControl/";
async function setup(acquire = false, publish = false) {
  const { docs, inventory, db } = memoryStore(firestore, "owner", [{ id: "manual_f4137838-6438-49da-84ba-90c7de96838a",
    data: { source: "manual", sourceName: "Manual Entry", entrySource: "manual",
      workoutId: "manual_f4137838-6438-49da-84ba-90c7de96838a", activityType: "pilates", displayType: "Pilates",
      isRunLike: false, durationSeconds: 60, startDate: new Date(startMs - 180000), endDate: new Date(startMs - 120000) } }]);
  const bytes = encodeAddedDetail("hiit", intervals(5));
  const raw = bytes.toString();
  const stored = parseStoredDetail(raw, { startMs, id });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const summary = workoutSummary(stored, workoutId, sha256, 1, startMs + 3600000);
  const object = { key: "r1/owner/d27/" + claim + ".json", generation: "1", bytes: bytes.length, sha256 };
  docs.set(user + "settings/prefs", prefs);
  await inventory.publishGarmin({ object, claim, startMs, id, summary }, () => true, false, publish ? stored : undefined);
  const target: Target = { workoutId, date: "2026-12-27", typeKey: "hiit",
    ...(acquire ? { energy: "acquire", expectedActiveKcal: 0 } : { energy: "retained" }) };
  const scope: Scope = { ownerAccount: TRAINING_WEB_OWNER_EMAIL, ownerUid: "owner",
    expiresMs: Date.now() + 60000, targets: [target] };
  const ports: Ports = { db, current: () => true, uid: "owner", account: TRAINING_WEB_OWNER_EMAIL,
    read: async () => raw, imported: async () => ({ state: "imported", id, startMs, type: "hiit" }),
    energy: vi.fn(async () => energy) };
  const run = (mode?: Parameters<typeof repairMetric>[3], plan?: Parameters<typeof repairMetric>[4]) =>
    repairMetric(ports, scope, target, mode, plan);
  const read = () => garminParentWorkout(workoutId, docs.get(path)!);
  return { docs, ports, run, read, scope, target };
}

describe("metric-only repair", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: startMs + 86400000 }); });
  afterEach(() => { vi.useRealTimers(); });
  it("uses current preferences on initial publish and requalifies from the object with no acquisitions", async () => {
    const { docs, ports, run, read } = await setup(false, true);
    expect(resolveDisplayLoad(read(), 190, 70)).toBe(37);
    docs.set(user + "settings/prefs", { ...prefs, maxHeartRate: 200 });
    expect(hasCurrentStoredLoad(read(), 200, 70)).toBe(false);
    const { plan } = await run();
    await run("apply", plan);
    expect(hasCurrentStoredLoad(read(), 200, 70)).toBe(true);
    await run("undo", plan);
    expect(resolveDisplayLoad(read(), 190, 70)).toBe(37);
    expect(ports.energy).not.toHaveBeenCalled();
  });
  it("dry, apply, lost reply, repeat, verify, undo and repeat leave only the two audit entries", async () => {
    const { docs, ports, run, read } = await setup(true);
    docs.get(path)!.customTitle = "keep";
    const original = JSON.stringify([...docs]);
    const { plan, metrics } = await run();
    expect(metrics?.load?.score).toBe(37);
    expect(JSON.stringify([...docs])).toBe(original);
    expect(ports.energy).not.toHaveBeenCalled();
    expect(resolveDisplayLoad(read(), 190, 70)).toBe(14);
    await run("apply", plan);
    expect(read()).toMatchObject({ calories: 0, trainingLoadV2: 37, isRunLike: false });
    const committed = JSON.stringify([...docs]);
    expect((await run("apply", plan)).status).toBe("verified");
    expect((await run("verify", plan)).status).toBe("verified");
    expect(ports.energy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...docs])).toBe(committed);
    await run("undo", plan);
    expect((await run("undo", plan)).status).toBe("undone");
    expect(JSON.stringify([...docs].slice(0, -2))).toBe(original);
    await expect(run("apply", plan)).rejects.toThrow();
  });
  it.each(["owner", "uid", "date", "type", "expired", "authority", "withdrawn", "claim", "bytes",
    "receipt", "inventory", "prefs", "override", "title", "replacement", "digest", "review"])("holds %s drift", async which => {
    const { docs, run, ports, scope, target } = await setup(true);
    const { plan } = await run();
    if (which === "owner") ports.account = "other@example.org";
    if (which === "uid") ports.uid = "other";
    if (which === "date") target.date = "2026-11-29";
    if (which === "type") target.typeKey = "pilates";
    if (which === "expired") scope.expiresMs = 1;
    if (which === "authority") ports.current = () => false;
    if (which === "withdrawn") docs.get(path)!.publicationStatus = "withdrawn";
    if (which === "claim") ports.imported = async () => undefined;
    if (which === "bytes") ports.read = async () => "{}";
    if (which === "receipt") docs.get(control + "d27-pub-" + workoutId)!.fingerprint = "bad";
    if (which === "inventory") docs.get(control + "d27")!.checksum = "bad";
    if (which === "prefs") docs.set(user + "settings/prefs", { maxHeartRate: 178 });
    if (which === "override") docs.set(user + "workoutOverrides/" + workoutId, { runTypeOverride: "running" });
    if (which === "title") docs.get(path)!.customTitle = "concurrent";
    if (which === "replacement") docs.get(path)!.activeGeneration = "f".repeat(64);
    if (which === "digest") docs.get(path)!.d27Summary = { ...wire };
    if (which === "review") plan!.operation = "0".repeat(64);
    await expect(run("apply", plan)).rejects.toThrow();
    expect(ports.energy).not.toHaveBeenCalled();
    expect(docs.get(path)).not.toHaveProperty("d27Metrics");
  });
  it("rechecks authorization after a fake request and holds concurrent changes before undo", async () => {
    const { docs, run, ports } = await setup(true);
    const { plan } = await run();
    ports.energy = async () => { ports.current = () => false; return energy; };
    await expect(run("apply", plan)).rejects.toThrow();
    expect(docs.get(path)).not.toHaveProperty("d27Metrics");
    ports.current = () => true;
    ports.energy = async () => energy;
    await run("apply", plan);
    docs.get(path)!.notes = "new";
    await expect(run("undo", plan)).rejects.toThrow();
  });
});

it("charges the shared manual, time, storage, acquisition, budget and attempt limits", () => {
  const now = Date.now();
  const initial = { ...initialSyncState(now), paused: false, firstSettled: true };
  const state = { ...initial };
  reserveMetricAttempt(state, now, 1, "fixture");
  expect(state).toMatchObject({ manualChecks: 1, dayAcquisitions: 1, monthAcquisitions: 1,
    estimatedMicros: initial.estimatedMicros + syncLimits.acquisitionReserve });
  for (const change of [{ paused: true }, { active: state.active }, { firstSettled: false }, { manualChecks: 2 },
    { lastManual: now - 599999 }, { dayAcquisitions: 6 }, { monthAcquisitions: 100 },
    { storageBytes: syncLimits.storageCeiling }, { estimatedMicros: syncLimits.stop }])
    expect(() => reserveMetricAttempt({ ...initial, ...change }, now, 1, "fixture")).toThrow();
  expect(() => reserveMetricAttempt(initial, now, 3, "fixture")).toThrow();
});
