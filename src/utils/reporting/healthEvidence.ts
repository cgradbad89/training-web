import { eachDate, resolveGoalForDate, type HealthGoalDoc } from "@/lib/ringMath";
import type { HealthMetric } from "@/services/healthMetrics";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import type { CoveredRange } from "@/utils/healthMetricsCache";

export function isHealthDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && toLocalIsoDate(parseLocalDate(value)) === value;
}

export function recordedHealthValue(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function recordedSleepTime(value: string | undefined): string | null {
  if (!value || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const time = new Date(value);
  return Number.isFinite(time.getTime())
    ? time.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : null;
}

export function sleepEvidence(
  metrics: readonly HealthMetric[],
  range: CoveredRange,
  goals: HealthGoalDoc[] | null,
  archiveDates?: string[],
) {
  const byDate = new Map(metrics.map((metric) => [metric.date, metric]));
  return (archiveDates ?? eachDate(range.start, range.end)).map((date) => ({
    date,
    value: recordedHealthValue(byDate.get(date)?.sleep_total_hours),
    goal: goals ? resolveGoalForDate(goals, "sleep_total_hours", date) : undefined,
  }));
}

export function uniformSleepGoal(days: ReturnType<typeof sleepEvidence>): number | undefined {
  const goal = days[0]?.goal;
  return days.every((day) => day.goal === goal) ? goal : undefined;
}
