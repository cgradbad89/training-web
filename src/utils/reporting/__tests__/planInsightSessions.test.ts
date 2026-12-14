import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan } from "@/types/plan";
import { buildActualVsPlannedWeeks } from "@/utils/planActualTable";
import { reviewPlanSessions } from "@/utils/reporting/planInsightSessions";

const today = new Date(2026, 9, 21, 12);
const plan: RunningPlan = {
  id: "synthetic", name: "Synthetic", weeks: [{ weekNumber: 1, entries: [
    { id: "missed", weekIndex: 0, weekday: 1, dayOfWeek: 0, runType: "outdoor", distanceMiles: 5 },
    { id: "earlier", weekIndex: 0, weekday: 4, dayOfWeek: 3, runType: "outdoor", distanceMiles: 5 },
  ] }, { weekNumber: 2, entries: [
    { id: "today", weekIndex: 1, weekday: 3, dayOfWeek: 2, runType: "outdoor", distanceMiles: 4 },
    { id: "tomorrow", weekIndex: 1, weekday: 4, dayOfWeek: 3, runType: "longRun", distanceMiles: 6 },
    { id: "after-race", weekIndex: 1, weekday: 7, dayOfWeek: 6, runType: "longRun", distanceMiles: 6 },
  ] }], startDate: "2026-10-12", status: "active", isActive: true, createdAt: "", updatedAt: "",
};
const run = {
  workoutId: "observed", isRunLike: true, startDate: new Date(2026, 9, 15, 10),
  distanceMiles: 3, durationSeconds: 1800, avgPaceSecPerMile: 600,
} as HealthWorkout;

describe("Plan Insights review coverage", () => {
  it("shows observed exceptions even with partial coverage, and separates pending and race-capped schedules", () => {
    const raceEnd = new Date(2026, 9, 23, 23, 59);
    const weeks = buildActualVsPlannedWeeks(plan, [run], today, raceEnd);
    const partial = reviewPlanSessions(weeks, today, raceEnd, false);
    expect(partial.earlier.map(({ row, reasons }) => [row.workoutId, reasons])).toEqual([["observed", ["Partial match"]]]);
    expect(partial.pending.map(({ row }) => row.key)).toEqual(["today"]);
    expect(partial.upcomingLongRuns.map(({ row }) => row.key)).toEqual(["tomorrow"]);
    expect(reviewPlanSessions(weeks, today, raceEnd, true).earlier.map(({ row }) => row.key)).toEqual(["earlier", "missed"]);
  });

  it("keeps a future prescription scheduled even if the matcher can credit today's adjacent run", () => {
    const todayRun = { ...run, workoutId: "today-run", startDate: today };
    const futureOnly = { ...plan, weeks: [plan.weeks[0], { weekNumber: 2, entries: [plan.weeks[1].entries[1]] }] };
    const row = buildActualVsPlannedWeeks(futureOnly, [todayRun], today)[1].rows[0];
    expect(row).toMatchObject({ status: "upcoming", workoutId: null, actualDistanceMiles: null });
  });
});
