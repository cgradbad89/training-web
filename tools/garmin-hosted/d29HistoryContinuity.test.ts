// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { outdoorWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import { deriveTrainingWeek, readHubWorkout } from "@/lib/hubTrainingWeek";
import { HUB_TIME_ZONE } from "@/lib/hubWeek";
import { readTraining265Summary } from "@/lib/training265/summary";
import { memoryStore } from "@/services/__tests__/memoryStore";
import { docToHealthWorkout } from "@/services/healthWorkouts";
import { isRunningPlan } from "@/types/plan";
import type { RuleShoeAssignments, RunningShoe } from "@/types/shoe";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { computeWorkoutAggregationRevision } from "@/utils/aggregatedStats";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { normalizePlanDocument } from "@/utils/planDocument";
import { isPlanEntryCompleted, matchPlanToActual, statusForRunEntry } from "@/utils/planMatching";
import { annualWorkoutRecords, observedRunningStats } from "@/utils/reporting/annualActivity";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { planShoeAssignments, resolvePersistedShoeAssignments } from "@/utils/shoeAutoAssign";
import { totalShoeMileage } from "@/utils/shoeMileage";
import { workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import { readBackup } from "./d29Backup.mts";
import { replaceAppleRuns } from "./d29ReplaceWorkflow.mts";

vi.mock("@/lib/firebase", () => ({ db: {} }));

// Invented Tuesday. A hidden copy, the visible run, then a separate strength session.
const uid = "fixture", root = "users/" + uid + "/";
const visible = "A1111111-2222-4333-8444-555555555555";
const hidden = "B1111111-2222-4333-8444-555555555555";
const strength = "C1111111-2222-4333-8444-555555555555";
const target = outdoorWire.workoutId;
const day = "2026-12-01", startMs = Date.parse(day + "T14:00:00Z");
const now = new Date(startMs + 7200_000);
const stamp = firestore.Timestamp.fromMillis;
const summary = { ...outdoorWire, startMs, importedMs: +now };
const key = { shoeId: "trainer", ruleId: "road" };
const shoe: RunningShoe = {
  id: key.shoeId, name: "Trainer", brand: "Test", model: "A", isRetired: false,
  addedAt: "2026-10-01", startMileageOffset: 7,
  autoAssignRules: [{ id: key.ruleId, shoeId: key.shoeId, scope: "outdoor", isEnabled: true, minDistance: 2 }],
};
const manualPath = root + "shoeAssignments/manual", autoPath = root + "shoeAssignments/automatic";
const plan = { startDate: "2026-11-30", createdAt: "2026-11-01", isActive: true };
const slot = { weekIndex: 0, weekday: 2, dayOfWeek: 1 };
const run = { ...slot, id: "steady", runType: "outdoor", distanceMiles: 3, description: "Steady" };
const lift = { ...slot, id: "lift", type: "workout", category: "strength", exercises: [],
  completed: true, completedAt: stamp(+now), matchedWorkoutId: strength };

type Documents = ReturnType<typeof memoryStore>["docs"];

function snapshot(docs: Documents) {
  const collection = (name: string) => {
    const prefix = root + name + "/";
    return [...docs].filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
      .map(([path, data]) => ({ id: path.slice(prefix.length), data }));
  };
  const parents = collection("healthWorkouts");
  const plans = collection("plans");
  const overrides = Object.fromEntries(collection("workoutOverrides").map(({ id, data }) =>
    [id, data as unknown as WorkoutOverride]));
  const workouts = parents.map(({ id, data }) => data.sourceProvider === "garmin"
    ? garminParentWorkout(id, data) : docToHealthWorkout(id, data));
  return {
    parents, plans, overrides, workouts,
    effective: selectEffectiveWorkouts(workouts, overrides),
    manual: docs.get(manualPath) as Record<string, string | null>,
    automatic: docs.get(autoPath)!.assignments as RuleShoeAssignments,
  };
}

afterEach(() => vi.restoreAllMocks());

async function replaceFixture(storedLink = false) {
  const native = { source: "healthkit", sourceName: "Connect", syncedAt: stamp(+now) };
  const copies = [visible, hidden].map(id => ({ id, data: {
    ...native, workoutId: id, activityType: "running", displayType: "Run", isRunLike: true,
    startDate: stamp(startMs), endDate: stamp(startMs + 1860_000), durationSeconds: 1800,
    distanceMeters: summary.distanceMeters, distanceMiles: 3, calories: 215, trainingLoadV2: 42,
  } }));
  const { docs, inventory } = memoryStore(firestore, uid, [...copies, { id: strength, data: {
    ...native, workoutId: strength, activityType: "traditional_strength_training", displayType: "Workout",
    isRunLike: false, startDate: stamp(startMs + 1920_000), endDate: stamp(startMs + 2520_000), durationSeconds: 600,
  } }]);
  docs.set(root + "workoutOverrides/" + hidden, { userId: uid, workoutId: hidden, isExcluded: true });
  docs.set(root + "shoes/" + shoe.id, { ...shoe });
  docs.set(autoPath, { assignments: { [visible]: key } });
  docs.set(manualPath, { unrelated: null });
  const entry = storedLink ? { ...run, completed: true, completedAt: stamp(+now), matchedWorkoutId: hidden } : run;
  docs.set(root + "plans/running", { ...plan, weeks: [{ weekNumber: 1, entries: [entry] }] });
  docs.set(root + "plans/strength", { ...plan, planType: "workout", weeks: [{ weekNumber: 1, entries: [lift] }] });
  const before = snapshot(docs);
  const directory = mkdtempSync(join(tmpdir(), "history-fixture-"));
  const evidence = { ownerUid: uid, ownerAccount: "fixture@example.invalid", fromDate: day, throughDate: day, onlyDate: day };
  const control = async () => ({ firstSettled: true, active: null, waiting: 0, retryable: 0, nextDate: null });
  const ctx = { inventory, directory, evidence, control, log: vi.fn() };
  try {
    const recovery = (await replaceAppleRuns(ctx, "prepare"))!;
    const review = await replaceAppleRuns(ctx, "verify", recovery);
    const file = (await replaceAppleRuns(ctx, "remove", recovery, "--confirm-remove=" + review))!;
    expect(await inventory.publishGarmin({ claim: "a".repeat(64), id: "123", startMs, summary,
      object: { key: "fixture", generation: "1", sha256: summary.activeGeneration, bytes: 100 } }, () => true, true))
      .toBe("published");
    await replaceAppleRuns(ctx, "link", file);
    const linked = readBackup(file, evidence).runs.map(r => [r.workoutId, r.linkedTo]);
    expect(linked).toEqual([[hidden, target], [visible, target]]);
    return { before, after: snapshot(docs) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it("preserves automatic ownership, application rule selection and credited shoe miles", async () => {
  const { before, after } = await replaceFixture();
  for (const [state, id] of [[before, visible], [after, target]] as const) {
    const { effective, manual, automatic } = state;
    const runs = effective.filter(w => w.isRunLike);
    expect(manual).toEqual({ unrelated: null });
    expect(automatic).toEqual({ [id]: key });
    expect(planShoeAssignments(runs, [shoe], manual, {}).additions).toEqual(automatic);
    expect(planShoeAssignments(runs, [shoe], manual, automatic).additions).toEqual({});
    expect(totalShoeMileage(shoe, effective, resolvePersistedShoeAssignments(automatic, manual))).toBeCloseTo(10);
  }
});

it.each([false, true])("keeps one full match and the independent completion (stored link %s)", async stored => {
  const { before, after } = await replaceFixture(stored);
  for (const [state, id] of [[before, visible], [after, target]] as const) {
    const plans = state.plans.map(p => normalizePlanDocument(p.id, p.data));
    const running = plans.find(isRunningPlan)!;
    const entry = running.weeks[0].entries[0];
    const matches = matchPlanToActual(running, state.effective);
    expect([...matches.values()].filter(Boolean)).toHaveLength(1);
    expect(matches.get(run.id)).toMatchObject({ quality: "full", activity: { workoutId: id } });
    const status = statusForRunEntry(running, entry, matches, now);
    expect(status).toBe("met");
    expect(isPlanEntryCompleted(status)).toBe(true);
    expect(entry).toStrictEqual(stored ? {
      ...run, completed: true, completedAt: stamp(+now), matchedWorkoutId: state === before ? hidden : target,
    } : run);
    expect(plans.find(p => p.id === "strength")!.weeks[0].entries).toStrictEqual([lift]);
  }
  expect(after.parents.find(p => p.id === strength)).toStrictEqual(before.parents.find(p => p.id === strength));
});

it("replaces the source once in effective and annual totals without inheriting Apple metrics", async () => {
  const { before, after } = await replaceFixture();
  expect(before.parents).toHaveLength(3);
  expect(after.parents).toHaveLength(2);
  for (const [state, id] of [[before, visible], [after, target]] as const) {
    const { records, duplicates } = annualWorkoutRecords(state.workouts, state.overrides);
    expect(duplicates).toEqual([]);
    expect(records.map(w => w.workoutId)).toEqual([strength, id]);
    expect(state.effective.map(w => w.workoutId).sort()).toEqual([strength, id].sort());
    expect(records.filter(w => w.sourceName === "Connect")).toHaveLength(state === before ? 2 : 1);
    expect(records.filter(w => w.sourceProvider === "garmin")).toHaveLength(state === before ? 0 : 1);
    const stats = observedRunningStats(records.filter(w => w.isRunLike));
    expect(stats.count).toBe(1);
    expect(stats.miles).toBeCloseTo(3);
    expect(stats.pace).toBeCloseTo(600);
  }
  expect(computeWorkoutAggregationRevision(after.effective)).not.toBe(computeWorkoutAggregationRevision(before.effective));
  expect(before.effective.find(w => w.isRunLike)).toMatchObject({ calories: 215, trainingLoadV2: 42 });
  const direct = after.effective.find(w => w.isRunLike)!;
  expect(direct).toMatchObject({ avgHeartRate: 141, durationSeconds: 1800, elapsedSeconds: 1860, calories: null });
  expect(direct.trainingLoadV2).toBeUndefined();
  expect(direct.garminHrDrift).toBeUndefined();
});

it("distinguishes measured zero from stale energy on the replacement generation", async () => {
  const { after } = await replaceFixture();
  const parent = after.parents.find(p => p.id === target)!.data;
  const publication = workoutPublicationBasis(garminParentWorkout(target, parent));
  const metrics = { v: 1, publication, startMs, timerSeconds: 1800, elapsedSeconds: 1860,
    energy: { fitProfileVersion: 21222, fitSha256: "a".repeat(64), api: "matched",
      kind: "outdoor_run", policy: "fit-original-session-kcal/v1", totalKcal: 32, restingKcal: 32 } };
  for (const read of [garminParentWorkout, readHubWorkout]) {
    expect(read(target, { ...parent, d27Metrics: metrics })).toMatchObject({ calories: 0, availability: { calories: "measured" } });
    expect(read(target, { ...parent, d27Metrics: { ...metrics, publication: "stale" } })).toMatchObject({ calories: null });
  }
});

it("keeps the Eastern Hub week and Training 265 planned distances and completion stable", async () => {
  const { before, after } = await replaceFixture();
  async function reports({ parents, plans, overrides }: ReturnType<typeof snapshot>) {
    const workouts = parents.map(p => readHubWorkout(p.id, p.data));
    const hub = deriveTrainingWeek({ now, timeZone: HUB_TIME_ZONE, workouts, overrides,
      plans: plans.map(p => normalizePlanDocument(p.id, p.data)) }).data;
    const watch = await readTraining265Summary({
      readPlans: async () => plans, readRaces: async () => [],
      readMatchingInputs: async () => ({ workouts: workouts.filter(w => w.isRunLike), overrides }),
    }, uid, now, new AbortController().signal);
    expect(hub.totals).toMatchObject({ runs: 1, workouts: 1 });
    expect(hub.totals.miles).toBeCloseTo(3);
    expect(hub.days.find(d => d.date === day)!.completed).toHaveLength(2);
    expect(hub.planned).toEqual({ runs: 1, miles: 3, workouts: 1 });
    expect(watch.weeklyPlannedMeters).toBe(Math.round(hub.planned.miles * 1609.344));
    expect(watch.localDate).toBe(day);
    expect(watch.today).toEqual([
      { kind: "run", type: "outdoor", distanceMeters: 4828, status: "completed" },
      { kind: "cross_training", type: "strength", distanceMeters: null, status: "completed" },
    ]);
    return { hub, watch };
  }
  expect(await reports(after)).toEqual(await reports(before));
});
