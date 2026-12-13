import { eachDate, resolveGoalForDate, type HealthGoalDoc } from "@/lib/ringMath";
import type { DateRange } from "./contracts";
import { reportingDateCount } from "./presentation";

/** Compare each measured night with its dated goal. Historical ring progress has its own denominator. */
export function measuredSleepAttainment(
  nights: ReadonlyMap<string, number | null>,
  goals: HealthGoalDoc[],
  range: DateRange,
): { attained: number; measured: number; expected: number } | null {
  const expected = reportingDateCount(range);
  if (expected === null) return null;

  let attained = 0;
  let measured = 0;
  for (const date of eachDate(range.start, range.end)) {
    const hours = nights.get(date);
    if (hours == null || !Number.isFinite(hours) || hours < 0) continue;
    measured++;
    if (hours >= resolveGoalForDate(goals, "sleep_total_hours", date)) attained++;
  }
  return { attained, measured, expected };
}
