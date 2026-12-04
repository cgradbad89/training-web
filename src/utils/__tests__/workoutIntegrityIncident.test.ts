import { expect, it } from "vitest";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type WorkoutOverride } from "@/types/workoutOverride";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { detectGarminMirrorGroups } from "@/utils/duplicateDetection";
import { selectRuns } from "@/utils/runSelection";
import { buildDailyLoadMap, buildLoadEwmaSeries } from "@/utils/trainingLoadSeries";
import {
  AGGREGATED_STATS_VERSION,
  type AggregatedStatsDoc,
  computeFreshnessFingerprint,
  computeWorkoutAggregationRevision,
  aggregateWorkoutInputRevision,
  isCtlAggregateCurrent,
} from "@/utils/aggregatedStats";

function run(workoutId: string, day: number, miles: number, pace: number, load: number, garmin = true): HealthWorkout {
  const startDate = new Date(Date.UTC(2026, 11, day, 13));
  const durationSeconds = Math.round(miles * pace);
  const endDate = new Date(startDate.getTime() + durationSeconds * 1000);
  return {
    workoutId, name: "Test run", activityType: "running", displayType: "Run",
    startDate, endDate, durationSeconds, sourceName: "Fixture",
    sourceBundle: garmin ? "com.garmin.connect.mobile" : "test.independent",
    isRunLike: true, hasRoute: false, syncedAt: endDate,
    calories: 200, avgHeartRate: load === 162 ? 151 : 150,
    distanceMiles: miles, distanceMeters: miles * 1609.344,
    avgPaceSecPerMile: pace, avgSpeedMPS: null, hrDriftPct: null,
    cadenceSPM: null, efficiencyRaw: null, efficiencyScore: null, elevationGainM: null,
    trainingLoadV2: load,
  };
}

function excluded(workoutId: string): WorkoutOverride {
  return {
    workoutId, userId: "fixture-user", isExcluded: true, excludedAt: "2026-12-04T15:00:00Z",
    excludedReason: null, distanceMilesOverride: null, durationSecondsOverride: null,
    runTypeOverride: null, updatedAt: "2026-12-04T15:00:00Z",
  };
}

const rows = [
  run("fri-a", 4, 5.64, 535, 160), run("fri-b", 4, 5.64, 535, 160),
  run("fri-c", 4, 5.64, 535, 162), run("wed-a", 2, 3.19, 618, 57),
  run("wed-b", 2, 3.19, 618, 57), run("tue", 1, 0.99, 563, 23, false),
  run("mon", 0, 4.07, 628, 67, false),
];

function totals(workouts: HealthWorkout[]) {
  const runs = selectRuns(workouts);
  return {
    count: runs.length,
    miles: Number(runs.reduce((total, row) => total + (row.distanceMiles ?? 0), 0).toFixed(2)),
    load: [...buildDailyLoadMap(runs).values()].reduce((total, day) => total + day.totalLoad, 0),
  };
}

it("retains seven warning-only records and four explicitly adjudicated runs", () => {
  const original = structuredClone(rows);
  expect(detectGarminMirrorGroups(rows).map(group => group.length)).toEqual([3, 2]);
  expect(totals(selectEffectiveWorkouts(rows, {}))).toEqual({count: 7, miles: 28.36, load: 686});
  const overrides = {"fri-b": excluded("fri-b"), "fri-c": excluded("fri-c"), "wed-b": excluded("wed-b")};
  expect(totals(selectEffectiveWorkouts(rows, overrides))).toEqual({count: 4, miles: 13.89, load: 307});
  const alternate = {"fri-a": excluded("fri-a"), "fri-b": excluded("fri-b"), "wed-b": excluded("wed-b")};
  expect(totals(selectEffectiveWorkouts(rows, alternate))).toEqual({count: 4, miles: 13.89, load: 309});
  const replacement = {...rows[4], syncedAt: new Date("2026-12-04T17:00:00Z")};
  const replay = rows.map(row => row.workoutId === replacement.workoutId ? replacement : row);
  expect(totals(selectEffectiveWorkouts(replay, overrides))).toEqual({count: 4, miles: 13.89, load: 307});
  const newMirror = {...replacement, workoutId: "wed-c"};
  expect(totals(selectEffectiveWorkouts([...replay, newMirror], overrides))).toEqual({count: 5, miles: 17.08, load: 364});
  const independent = {...rows[3], workoutId: "independent", sourceBundle: "test.independent"};
  expect(detectGarminMirrorGroups([...rows, independent])[1].map(row => row.workoutId)).toEqual(["wed-a", "wed-b"]);
  expect(selectEffectiveWorkouts([...rows, independent], overrides).at(-1)).toBe(independent);
  const restored = { ...overrides, "wed-b": {...overrides["wed-b"], isExcluded: false} };
  expect(totals(selectEffectiveWorkouts(rows, restored))).toEqual({count: 5, miles: 17.08, load: 364});
  expect(rows).toEqual(original);
});

it("updates CTL, ATL and TSB on exclusion and restores the original series on undo", () => {
  const start = new Date(2026, 10, 30);
  const end = new Date(2026, 11, 4);
  const series = (records: HealthWorkout[]) => buildLoadEwmaSeries(buildDailyLoadMap(records), start, end);
  const baseline = series(rows);
  const overridden = { "wed-b": excluded("wed-b") };
  const reduced = series(selectEffectiveWorkouts(rows, overridden));
  expect(reduced[2].load).toBe(57);
  expect(reduced.at(-1)!.ctl).toBeLessThan(baseline.at(-1)!.ctl);
  expect(reduced.at(-1)!.atl).toBeLessThan(baseline.at(-1)!.atl);
  expect(reduced.at(-1)!.tsb).toBeGreaterThan(baseline.at(-1)!.tsb);
  expect(series(selectEffectiveWorkouts(rows, {
    "wed-b": { ...overridden["wed-b"], isExcluded: false },
  }))).toEqual(baseline);
});

it("rejects an obsolete CTL cache after exclusion or correction with the same latest ID", () => {
  const latestWorkoutId = rows[0].workoutId;
  const before = computeWorkoutAggregationRevision(rows);
  const excludedMiddle = selectEffectiveWorkouts(rows, {"wed-b": excluded("wed-b")});
  const correctedMiddle = rows.map(row => row.workoutId === "wed-b" ? {...row, trainingLoadV2: 70} : row);
  expect(computeWorkoutAggregationRevision(excludedMiddle)).not.toBe(before);
  expect(computeWorkoutAggregationRevision(correctedMiddle)).not.toBe(before);
  const now = new Date();
  const baseline = aggregateWorkoutInputRevision(rows, {});
  const baseFingerprint = computeFreshnessFingerprint({
    latestWorkoutId, computationVersion: AGGREGATED_STATS_VERSION, maxHr: 175,
    restingHr: 65, activeRaceId: null, activeRaceDate: null, overrides: {},
  });
  const cached = {
    freshnessFingerprint: { ...baseFingerprint, overridesRevision: baseline },
    trainingLoad: { series: [{ date: baseFingerprint.localCalendarDate, ctl: 10, atl: 9, tsb: 1 }] },
  } as AggregatedStatsDoc;
  expect(excludedMiddle[0].workoutId).toBe(latestWorkoutId);
  expect(correctedMiddle[0].workoutId).toBe(latestWorkoutId);
  const anchors = { now, maxHr: 175, restingHr: 65 };
  expect(isCtlAggregateCurrent(cached, { ...anchors, revision: baseline })).toBe(true);
  expect(isCtlAggregateCurrent(cached, {
    ...anchors, revision: aggregateWorkoutInputRevision(excludedMiddle, { "wed-b": excluded("wed-b") }),
  })).toBe(false);
  expect(isCtlAggregateCurrent(cached, {
    ...anchors, revision: aggregateWorkoutInputRevision(correctedMiddle, {}),
  })).toBe(false);
});
