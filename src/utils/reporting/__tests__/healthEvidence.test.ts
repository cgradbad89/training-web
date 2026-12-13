import { describe, expect, it } from "vitest";
import { DEFAULT_GOALS, periodRingProgress } from "@/lib/ringMath";
import type { HealthGoalDoc } from "@/types/healthGoal";
import { averageRecordedSleep, isHealthDate, recordedSleepTime, sleepEvidence, uniformSleepGoal } from "../healthEvidence";

const day = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 7, sun: 9 };
const base = { steps: day, exercise_mins: day, move_calories: day, stand_hours: day, sleep_total_hours: day };

describe("dated Apple sleep evidence", () => {
  it("retains the wake-date calendar over DST, gives measured zero its own value and resolves same-day goals", () => {
    const goalVersions: HealthGoalDoc[] = [
      { effectiveFrom: "2026-03-01", createdAt: 1, metrics: base },
      { effectiveFrom: "2026-03-08", createdAt: 2, metrics: base },
      { effectiveFrom: "2026-03-08", createdAt: 3, metrics: { ...base, sleep_total_hours: { ...day, sun: 8.5 } } },
    ];
    const range = { start: "2026-03-07", end: "2026-03-09" };
    const days = sleepEvidence([
      { date: "2026-03-07", sleep_total_hours: 6.5 },
      { date: "2026-03-09", sleep_total_hours: 0, sleep_start: "2026-03-09T03:00:00Z" },
      { date: "2026-03-10", sleep_total_hours: 10 },
    ], range, goalVersions);
    expect(days).toEqual([
      { date: "2026-03-07", value: 6.5, goal: 7 },
      { date: "2026-03-08", value: undefined, goal: 8.5 },
      { date: "2026-03-09", value: 0, goal: 8 },
    ]);
    expect(uniformSleepGoal(days)).toBeUndefined();
    expect(periodRingProgress(days.map(({ date, value }) => ({ date, value: value ?? null })), goalVersions,
      "sleep_total_hours", range.start, range.end)).toBeCloseTo(6.5 / 23.5);
  });

  it("averages only finite recorded sleep and counts a recorded zero toward the minimum", () => {
    const metrics = [
      { date: "2026-03-07", sleep_total_hours: 0 },
      { date: "2026-03-08" },
      { date: "2026-03-09", sleep_total_hours: 8 },
      { date: "2026-03-10", sleep_total_hours: -1 },
      { date: "2026-03-11", sleep_total_hours: Number.NaN },
      { date: "2026-03-12", sleep_total_hours: Number.POSITIVE_INFINITY },
    ];
    expect(averageRecordedSleep(metrics, 2)).toBe(4);
    expect(averageRecordedSleep(metrics, 3)).toBeNull();
    expect(averageRecordedSleep(metrics.slice(0, 2))).toBe(0);
    expect(averageRecordedSleep(metrics.slice(1, 2))).toBeNull();
  });

  it("distinguishes a failed goal read from successfully loaded historical defaults", () => {
    const date = "2026-03-08";
    expect(sleepEvidence([], { start: date, end: date }, null)[0].goal).toBeUndefined();
    expect(sleepEvidence([], { start: date, end: date }, [])[0].goal).toBe(DEFAULT_GOALS.sleep_total_hours);
    expect(isHealthDate("2026-02-30")).toBe(false);
    expect(recordedSleepTime("2026-03-08T07:20:00")).toBeNull();
    expect(recordedSleepTime("2026-03-08T07:20:00Z")).toBeTruthy();
  });
});
