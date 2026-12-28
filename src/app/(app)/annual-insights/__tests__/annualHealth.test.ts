import { expect, it } from "vitest";
import type { HealthGoalDoc } from "@/types/healthGoal";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningGoal } from "@/types/goal";
import type { HealthMetric } from "@/services/healthMetrics";
import { HR_ZONE_MODEL_VERSION } from "@/utils/zones";
import { annualHealth, annualIntensity, healthComparison, raceGoalTime, summarize, trainingGoals } from "../annualAnalysis";

const period = { start: "2026-11-01", end: "2026-12-31" };
const today = "2026-12-27";
function version(effectiveFrom: string, steps = 8000): HealthGoalDoc {
  const week = (n: number) => ({ mon: n, tue: n, wed: n, thu: n, fri: n, sat: n, sun: n });
  return { effectiveFrom, createdAt: 1, intensity_minutes_weekly: 150, metrics: {
    steps: week(steps), move_calories: { ...week(500), sun: 300 },
    sleep_total_hours: week(8), stand_hours: week(10), exercise_mins: week(30),
  } };
}
const goals = [version("2026-01-01"), version("2026-12-01", 10000)];
const analyze = (rows: HealthMetric[]) => annualHealth(rows, goals, period, today);
const night = (date: string, hours = 7) => ({ date, sleep_total_hours: hours, resting_hr: 52 });

it.each([
  [["2026-11-29"], "apple"], [["2026-11-30"], "garmin"], [["2026-11-29", "2026-12-01"], "mixed"],
] as const)("attributes %j to %s", (dates, source) => {
  expect(analyze(dates.map(day => night(day))).health).toMatchObject({ sleepSource: source, restingHrSource: source });
});
it("uses actual coverage separately per field", () => {
  expect(analyze([{ date: "2026-11-10", resting_hr: 52 }, { date: "2026-12-01", sleep_total_hours: 8 }]).health)
    .toMatchObject({ sleepSource: "garmin", restingHrSource: "apple", sleepNights: 1, restingHrDays: 1 });
});
it("leaves missing values absent", () => {
  expect(analyze([{ date: "2026-11-30" }]).health).toMatchObject({ sleepAvgHours: null,
    sleepGoalMet: null, stepsPerDay: null, activeKcalPerDay: null, restingHrAvg: null, restingHrSource: null });
});
it("retains measured zero while excluding partial totals today and all future readings", () => {
  expect(analyze([{ date: "2026-12-26", steps: 0 }, { ...night(today, 8), steps: 3000, move_calories: 30 },
    night("2026-12-28", 12)]).health).toMatchObject({ sleepAvgHours: 8, sleepNights: 1, stepsDays: 1,
      stepsPerDay: 0, activeKcalPerDay: null, restingHrDays: 1 });
});
it("resolves step versions by date", () => {
  expect(analyze([{ date: "2026-11-30", steps: 9000 }, { date: "2026-12-01", steps: 9000 }]).goals)
    .toMatchObject({ stepGoalDays: 1, stepDays: 2 });
});
it("applies the Sunday calorie goal", () => {
  expect(analyze([{ date: "2026-12-05", move_calories: 350 }, { date: "2026-12-06", move_calories: 350 }]).goals)
    .toMatchObject({ activeKcalGoalDays: 1, activeKcalDays: 2 });
});
it("compares sleep with the nightly target only for measured nights", () => {
  expect(analyze([night("2026-12-01", 8), night("2026-12-03", 7)]).health)
    .toMatchObject({ sleepAvgHours: 7.5, sleepGoalMet: 1, sleepGoalNights: 2 });
});
it("uses double vigorous minutes on completed, measured Garmin weeks only", () => {
  const rows = ["2026-11-23", "2026-11-30", "2026-12-07", "2026-12-21"].map((date, i) =>
    ({ date, intensity_moderate_mins: i === 2 ? 49 : 50, intensity_vigorous_mins: 50 }));
  expect(analyze(rows).goals).toMatchObject({ intensityWeeksMeasured: 2, intensityWeeksMet: 1 });
  expect(annualHealth(rows, goals, { ...period, start: "2026-12-01" }, today).goals.intensityWeeksMeasured).toBe(1);
});
it("requires both intensity fields and a dated weekly target", () => {
  const day = { date: "2026-12-01", intensity_moderate_mins: 200 };
  expect(analyze([day]).goals.intensityWeeksMeasured).toBe(0);
  expect(annualHealth([{ ...day, intensity_vigorous_mins: 0 }], [], period, today).goals.intensityWeeksMeasured).toBe(0);
});
it("hides mixed-source change and names the year", () => {
  const mixed = analyze([night("2026-11-29"), night("2026-11-30")]).health;
  expect(healthComparison(mixed, mixed, "hr", ["2026", "2025"], true, false))
    .toEqual({ change: "—", note: "No sleep or heart rate change shown: 2026 mixes Apple and Garmin." });
});
it("hides changes for different sources and unequal periods", () => {
  const a = analyze([night("2026-11-29")]).health, b = analyze([night("2026-12-01")]).health;
  expect(healthComparison(b, a, "sleep", ["2026", "2025"], true, false).change).toBe("—");
  expect(healthComparison(a, a, "sleep", ["2026", "2025"], false, false).change).toBe("—");
});
it("shows same-source change in minutes and percent", () => {
  const a = analyze([night("2026-12-01", 7.5)]).health, b = analyze([night("2026-12-02", 6)]).health;
  expect(healthComparison(a, b, "sleep", ["2027", "2026"], true, false).change).toBe("+90 min");
  expect(healthComparison(a, b, "sleep", ["2027", "2026"], true, true).change).toBe("+25%");
});

const anchors = { maxHr: 192, restingHr: 51 };
const run = (seconds: number[], day = 1) => ({
  startDate: new Date(2026, 11, day, 12), isRunLike: true, distanceMiles: 3,
  activityType: "running", durationSeconds: 1500, sourceName: "Test",
  zoneBreakdown: { ...anchors, hrZoneModelVersion: HR_ZONE_MODEL_VERSION,
    hrZones: seconds.map((n, i) => ({ zone: i + 1, seconds: n, pct: 1 })) },
} as HealthWorkout);
it("omits stale, malformed and zero-time zones from coverage", () => {
  const stale = run([1, 1, 1, 1, 1]);
  stale.zoneBreakdown!.maxHr++;
  expect(annualIntensity([stale, run([1]), run([0, 0, 0, 0, 0]), run([1, 2, -1, 0, 0])], anchors))
    .toEqual({ measured: 0, eligible: 4, shares: [] });
});
it("weights by measured seconds only", () => {
  const result = annualIntensity([run([30, 0, 0, 0, 0]), run([0, 70, 0, 0, 0]), run([])], anchors);
  expect(result).toEqual({ measured: 2, eligible: 3, shares: [0.3, 0.7, 0, 0, 0] });
});
it("uses miles for standard race goals", () => {
  expect(raceGoalTime({ raceDistance: "5K", targetPaceSecondsPerMile: 480 })).toBe("0:24:51");
});
it("uses custom miles and avoids inventing a target", () => {
  expect(raceGoalTime({ raceDistance: "custom", customDistanceMiles: 10, targetPaceSecondsPerMile: 450 })).toBe("1:15:00");
  expect(raceGoalTime({ raceDistance: "10K" })).toBeNull();
});
it("counts a goal ending in the month over its full window, plus Monday weeks with non-runs", () => {
  const range = { start: "2026-12-01", end: "2026-12-13" };
  const history = { records: [run([], 0), run([]), { ...run([], 9), isRunLike: false }], duplicates: [] };
  const goal = { metric: "distance", target: 6, startDate: "2026-11-25", endDate: range.end, isActive: true } as RunningGoal;
  expect(trainingGoals(summarize(history, range), history, [goal, { ...goal, isActive: false },
    { ...goal, endDate: "2026-12-14" }], today)).toEqual({
      trainingGoalsAchieved: 1, trainingGoalsTotal: 1, trainingWeeks: 2, elapsedWeeks: 2,
    });
});
