import { describe, expect, it } from "vitest";
import { periodRingProgress } from "@/lib/ringMath";
import { detectGarminMirrorGroups } from "@/utils/duplicateDetection";
import { buildPlanAdherence } from "@/utils/planAdherence";
import { matchPlanToActual } from "@/utils/planMatching";
import { computeRoutePerformance } from "@/utils/routePerformance";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { projectShoeReplacement } from "@/utils/shoeProjection";
import {
  MIN_RUN_MILES_FOR_AVG, MIN_WORKOUT_SECONDS_FOR_AVG, resolveDisplayLoad, shouldEnrichLoad,
} from "@/utils/trainingLoad";
import { rollingLoad, type DailyLoad } from "@/utils/trainingLoadSeries";
import {
  buildWeekScoreBreakdown, computeWeekScore, daysElapsedInWeek, isWeekEmpty, isWeekScoreReady,
} from "@/utils/weekScore";
import { matchWorkoutPlanSessions, resolveCalendarWorkoutAssociations } from "@/utils/workoutPlanMatching";
import { recomputeIsRequired } from "@/utils/settingsRecompute";
import type { PlannedRunEntry, PlannedWorkoutEntry, RunningPlan, WorkoutPlan } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { measuredSleepAttainment } from "../sleepAttainment";
import { activity } from "./fixtures";

describe("existing Week Score and settings behavior", () => {
  const input = { weekHasPlan: true, actualMiles: 10, plannedMiles: 10, thisWeekTotalLoad: 120, avgWeeklyLoad: 100,
    sessionsCompleted: 2, sessionsPlanned: 2, daysElapsed: 7 };

  it.each([[100, 35, 100], [140, 25, 90]])(
    "reconciles identical actuals against a %i baseline",
    (avgWeeklyLoad, effort, total) => {
      const values = { ...input, avgWeeklyLoad };
      expect(computeWeekScore(values)).toMatchObject({ runScore: 40, loadScore: effort, workoutScore: 25, total });
      expect(buildWeekScoreBreakdown(values).components.map(({ earnedPoints, maxPoints }) => [earnedPoints, maxPoints]))
        .toEqual([[40, 40], [effort, 35], [25, 25]]);
    },
  );

  it("prorates effort, independently rounds small component credits, and keeps empty separate", () => {
    const small = { weekHasPlan: true, actualMiles: 1, plannedMiles: 79, thisWeekTotalLoad: 0.052, avgWeeklyLoad: 21,
      sessionsCompleted: 1, sessionsPlanned: 49, daysElapsed: 1 };
    const breakdown = buildWeekScoreBreakdown(small);
    expect(breakdown.components.map(({ earnedPoints }) => earnedPoints)).toEqual([1, 1, 1]);
    expect(breakdown.components[1].target).toBe(3);
    expect(breakdown.total).toBe(3);
    const empty = { ...small, weekHasPlan: false, actualMiles: 0, plannedMiles: 0, thisWeekTotalLoad: 0, avgWeeklyLoad: 0,
      sessionsCompleted: 0, sessionsPlanned: 0 };
    expect(isWeekEmpty(empty)).toBe(true);
    expect(computeWeekScore(empty).total).toBe(100);
    expect(isWeekScoreReady({ workoutsLoaded: true, plansLoaded: false, settingsLoaded: true })).toBe(false);
  });

  it("characterizes a 29th date at local midnight but only 28 later that day", () => {
    const loads = new Map<string, DailyLoad>();
    for (let offset = 0; offset < 29; offset++) {
      const date = new Date(2026, 5, 29 - offset, 12);
      loads.set(`2026-06-${String(date.getDate()).padStart(2, "0")}`, { runLoad: 1, workoutLoad: 0, totalLoad: 1 });
    }
    expect(rollingLoad(loads, new Date(2026, 5, 29), 28)).toBe(29);
    expect(rollingLoad(loads, new Date(2026, 5, 29, 12), 28)).toBe(28);
  });

  it("pins local elapsed-day behavior through the spring clock change", () => {
    const monday = new Date(2026, 2, 2);
    const sunday = new Date(2026, 2, 8, 12);
    const followingMonday = new Date(2026, 2, 9);
    expect(daysElapsedInWeek(monday, sunday)).toBe(7);
    expect(daysElapsedInWeek(monday, followingMonday)).toBe(7);
    // Adjacent starts stay calendar aligned when the selected week rolls over.
    expect(daysElapsedInWeek(followingMonday, sunday)).toBe(0);
    expect(daysElapsedInWeek(followingMonday, followingMonday)).toBe(1);
    expect(rollingLoad(new Map([["2026-02-09", { runLoad: 2, workoutLoad: 0, totalLoad: 2 }]]),
      followingMonday, 28)).toBe(2);
  });

  it("pins effort cutoffs, stored zero, anchor-sensitive fallback and late enrichment", () => {
    const base = activity("old", new Date(2026, 4, 12, 8), { avgHeartRate: 151 });
    expect([MIN_RUN_MILES_FOR_AVG, MIN_WORKOUT_SECONDS_FOR_AVG]).toEqual([1, 900]);
    expect(resolveDisplayLoad({ ...base, trainingLoadV2: 0 }, 185, 60)).toBe(0);
    expect(resolveDisplayLoad({ ...base, trainingLoadV2: 42 }, 195, 65)).toBe(42);
    expect(resolveDisplayLoad(base, 195, 65)).toBeLessThan(resolveDisplayLoad(base, 185, 60)!);
    expect(resolveDisplayLoad({ ...base, avgHeartRate: null }, 185, 60)).toBeNull();
    expect(shouldEnrichLoad({ ...base, avgHeartRate: null })).toBe(false);
    expect(shouldEnrichLoad(base)).toBe(true);
    expect(recomputeIsRequired({ maxHeartRate: 185, restingHeartRate: 60 }, { maxHeartRate: 195, restingHeartRate: 60 }, { state: "idle" })).toBe(true);
  });
});

describe("canonical activity and adherence characterization", () => {
  const start = new Date(2026, 11, 7, 8);

  it("keeps unresolved copies provisional, applies confirmed suppression and preserves legitimate IDs through corrections", () => {
    const canonical = activity("canonical", start, { sourceBundle: "com.garmin.connect.mobile", avgHeartRate: 150, calories: 210 });
    const unresolved = { ...canonical, workoutId: "mirror" };
    const independent = { ...canonical, workoutId: "nearby", sourceBundle: "com.apple.workout" };
    const withdrawn = { ...canonical, workoutId: "withdrawn", publicationStatus: "withdrawn" } as const;
    const excluded = { ...canonical, workoutId: "excluded" };
    const override: WorkoutOverride = { workoutId: canonical.workoutId, userId: "fixture",
      isExcluded: false, excludedAt: null, excludedReason: null, distanceMilesOverride: 5,
      durationSecondsOverride: null, runTypeOverride: null, updatedAt: start.toISOString() };
    const rows = [canonical, unresolved, independent, excluded, withdrawn];
    const overrides = { canonical: override, excluded: { ...override, workoutId: excluded.workoutId, isExcluded: true } };
    expect(detectGarminMirrorGroups([canonical, unresolved, independent])).toEqual([[canonical, unresolved]]);
    expect(selectEffectiveWorkouts(rows, overrides).map((row) => row.workoutId)).toEqual(["canonical", "mirror", "nearby"]);
    const confirmed = new Set(["mirror"]);
    const effective = selectEffectiveWorkouts(rows, overrides, confirmed);
    expect(effective.map(({ workoutId }) => workoutId)).toEqual(["canonical", "nearby"]);
    expect(effective.reduce((miles, row) => miles + row.distanceMiles, 0)).toBe(9);
    expect(selectEffectiveWorkouts(rows, {}, confirmed).map(({ distanceMiles }) => distanceMiles)).toEqual([4, 4, 4]);
    expect(canonical.distanceMiles).toBe(4);
    const associations = new Map([["canonical", ["plan-entry", "race"]]]);
    expect(associations.get(effective[0].workoutId)).toEqual(["plan-entry", "race"]);
  });

  it("reproduces Sunday bonus mileage also credited to a following Monday match", () => {
    const entry: PlannedRunEntry = {
      id: "monday", weekIndex: 1, weekday: 1, dayOfWeek: 0, distanceMiles: 4, runType: "outdoor", workoutType: "easy",
    };
    const plan: RunningPlan = { id: "run-plan", name: "Fixture", startDate: "2026-12-07",
      status: "active", isActive: true, createdAt: "", updatedAt: "",
      weeks: [{ weekNumber: 1, entries: [] }, { weekNumber: 2, entries: [entry] }] };
    const sunday = activity("sunday", new Date(2026, 11, 13, 9));
    expect(matchPlanToActual(plan, [sunday]).get(entry.id)?.activity.workoutId).toBe("sunday");
    const actual = buildPlanAdherence(plan, [sunday], { maxHr: 185 });
    expect(actual.weeks.map(({ actualMiles, completedRuns }) => [actualMiles, completedRuns])).toEqual([[4, 0], [4, 1]]);
    expect(actual.totalActualMiles).toBe(8);
    expect(selectEffectiveWorkouts([sunday], {}).reduce((miles, row) => miles + row.distanceMiles, 0)).toBe(4);
  });

  it("reproduces reuse of a workout already assigned to a completed entry in another matching pass", () => {
    const pending: PlannedWorkoutEntry = { id: "pending", weekIndex: 0, weekday: 1, dayOfWeek: 0,
      type: "workout", category: "strength" };
    const done = { ...pending, id: "done", completed: true, matchedWorkoutId: "strength" };
    const plan: WorkoutPlan = { id: "strength-plan", name: "Fixture", startDate: "2026-12-07", planType: "workout",
      status: "active", isActive: true, createdAt: "", updatedAt: "",
      weeks: [{ weekNumber: 1, entries: [done, pending] }] };
    const workout = activity("strength", start, { activityType: "traditionalStrengthTraining", isRunLike: false });
    expect(resolveCalendarWorkoutAssociations([plan], [workout]).matchedByEntryId.get("done")?.workoutId).toBe("strength");
    expect(matchWorkoutPlanSessions([plan], [workout], new Date(2026, 11, 8))).toMatchObject([
      { entryId: "pending", workout: { workoutId: "strength" } },
    ]);
  });

  it("pins arithmetic route pace separately from the requested distance-weighted pace", () => {
    const longer = { runId: "longer", date: "2026-12-07", paceSeconds: 600, distanceMiles: 3, load: null };
    const shorter = { runId: "shorter", date: "2026-12-08", paceSeconds: 480, distanceMiles: 1, load: null };
    expect(computeRoutePerformance("longer", [longer, shorter])?.routeAvgPaceSeconds).toBe(540);
    expect((1800 + 480) / (3 + 1)).toBe(570);
  });

  it("characterizes the timestamp-based inclusive 29th date in replacement pace", () => {
    const now = new Date("2026-06-29T10:00:00Z");
    const runs = [
      { dateISO: "2026-06-01T10:00:00Z", miles: 4 },
      { dateISO: "2026-06-02T10:00:00Z", miles: 8 },
    ];
    expect(projectShoeReplacement({ currentMiles: 12, limit: 300 }, runs, now)?.recentMilesPerWeek).toBe(3);
  });
});

describe("dated sleep goals", () => {
  it("keeps 48/56 historical ring progress, 6/6 measured attainment and 6/7 coverage independent", () => {
    const range = { start: "2026-03-02", end: "2026-03-08" };
    const nights = Array.from({ length: 6 }, (_, i) => ({ date: `2026-03-0${i + 2}`, value: 8 }));
    expect(periodRingProgress(nights, [], "sleep_total_hours", range.start, range.end)).toBe(48 / 56);
    expect(measuredSleepAttainment(new Map(nights.map(({ date, value }) => [date, value])), [], range))
      .toEqual({ attained: 6, measured: 6, expected: 7 });
    expect(measuredSleepAttainment(new Map([[range.start, 0]]), [], range)).toEqual({ attained: 0, measured: 1, expected: 7 });
  });
});
