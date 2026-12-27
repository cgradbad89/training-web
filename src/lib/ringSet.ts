import type { HealthMetric } from "@/services/healthMetrics";
import { GARMIN_DAILY_HEALTH_CUTOVER as cutover } from "@/types/garminDailyHealth";
import { weekToDateWindow } from "@/utils/dates";
import { recordedHealthValue } from "@/utils/reporting/healthEvidence";
import { intensityRingMinutes } from "./garmin/dailyHealthSync";
import {
  dailyRingProgress, eachDate, goalVersionForDate, resolveGoalForDate, RING_METRICS,
  type HealthGoalDoc, type RingMetric,
} from "./ringMath";

export type DisplayRingMetric = RingMetric | "intensity_minutes";
export type HealthSourceLabel = "Apple Health" | "Garmin" | "Apple Health + Garmin";
export const garminMergeEnabled = () => process.env.NEXT_PUBLIC_GARMIN_DAILY_HEALTH !== "off";
const garminRings = ["steps", "intensity_minutes", "move_calories", "sleep_total_hours"] as const;

export function ringMetricsFor(rangeEnd: string, garminEnabled: boolean): readonly DisplayRingMetric[] {
  return garminEnabled && rangeEnd >= cutover ? garminRings : RING_METRICS;
}

export function healthSourceLabel(start: string, end: string, garminEnabled: boolean): HealthSourceLabel {
  if (!garminEnabled || end < cutover) return "Apple Health";
  return start < cutover ? "Apple Health + Garmin" : "Garmin";
}

export function intensityStart(end: string) {
  return garminMergeEnabled() && end >= cutover ? weekToDateWindow(end).start : end;
}

export interface IntensityReading {
  value: number | null;
  goal: number | null;
  measuredDays: number;
  expectedDays: number;
}

function weeklyGoal(goals: HealthGoalDoc[], date: string) {
  const goal = goalVersionForDate(goals, date)?.intensity_minutes_weekly;
  return goal != null && Number.isFinite(goal) && goal > 0 ? goal : null;
}

/** A custom period can have the exact same bounds as Today or Week.
 * Callers with a timeframe always specify it to disambiguate those cases. */
export function intensityForRange(
  records: HealthMetric[], goals: HealthGoalDoc[], start: string, end: string,
  weekly = start === end || start === weekToDateWindow(end).start,
): IntensityReading {
  const from = weekly ? weekToDateWindow(end).start : start;
  const dates = eachDate(from < cutover ? cutover : from, end);
  const byDate = new Map(records.map(row => [row.date, row]));
  let total = 0;
  let measuredDays = 0;
  let goalSum: number | null = 0;
  for (const date of dates) {
    const row = byDate.get(date);
    const minutes = intensityRingMinutes(recordedHealthValue(row?.intensity_moderate_mins),
      recordedHealthValue(row?.intensity_vigorous_mins));
    if (minutes !== undefined) {
      measuredDays++;
      total += minutes;
    }
    if (!weekly) {
      const goal = weeklyGoal(goals, date);
      goalSum = goalSum === null || goal === null ? null : goalSum + goal;
    }
  }
  return {
    value: measuredDays ? total : null,
    goal: !dates.length ? null : weekly ? weeklyGoal(goals, end) : goalSum === null ? null : goalSum / 7,
    measuredDays, expectedDays: dates.length,
  };
}

/** Totals score against all elapsed goals. Only Health's measured-day
 * averages use the paired goals. Intensity is always displayed as a total. */
export function ringReadings(records: HealthMetric[], goals: HealthGoalDoc[], start: string, end: string,
  { weekly, failed = false, intensityFailed = failed, enabled = garminMergeEnabled() }: {
    weekly: boolean; failed?: boolean; intensityFailed?: boolean; enabled?: boolean;
  }) {
  const dates = eachDate(start, end);
  const byDate = new Map(records.map(row => [row.date, row]));
  const metrics = ringMetricsFor(end, enabled);
  return metrics.map(metric => {
    let met = 0;
    let pairedGoal = 0;
    let reading: IntensityReading;
    if (metric === "intensity_minutes") {
      reading = intensityForRange(records, goals, start, end, weekly);
    } else {
      let total = 0;
      let goal = 0;
      let measuredDays = 0;
      for (const date of dates) {
        const target = resolveGoalForDate(goals, metric, date);
        goal += target;
        const value = recordedHealthValue(byDate.get(date)?.[metric]);
        if (value === undefined) continue;
        total += value;
        pairedGoal += target;
        measuredDays++;
        if (value >= target) met++;
      }
      reading = { value: measuredDays ? total : null, goal, measuredDays, expectedDays: dates.length };
    }
    const unavailable = (metric === "intensity_minutes" ? intensityFailed : failed) && enabled && end >= cutover;
    const value = unavailable ? null : reading.value;
    return {
      ...reading, value, metric, met, pairedGoal, failed: unavailable,
      progress: dailyRingProgress(value, reading.goal ?? 0),
    };
  });
}
