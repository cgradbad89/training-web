import type { HealthMetric } from "@/services/healthMetrics";
import { eachDate, shiftDate, resolveGoalForDate, type HealthGoalDoc } from "@/lib/ringMath";
import { weekToDateWindow } from "@/utils/dates";
import { isHealthDate, recordedHealthValue, recordedSleepTime } from "@/utils/reporting/healthEvidence";

export type PeriodKey = "today" | "week" | "7d" | "30d" | "60d" | "90d" | "ytd" | "all" | "custom";
type Bounds = { start: string; end: string };

export function reportingPeriod(range: PeriodKey, end: string, archive: HealthMetric[] = [], custom?: Bounds): Bounds | null {
  if (range === "custom") return custom && custom.start <= custom.end && custom.end <= end ? custom : null;
  if (range === "all") {
    const start = archive.reduce<string | undefined>((first, row) =>
      isHealthDate(row.date) && row.date <= end && (!first || row.date < first) ? row.date : first, undefined);
    return start ? { start, end } : null;
  }
  if (range === "week") return { start: weekToDateWindow(end).start, end };
  if (range === "ytd") return { start: end.slice(0, 4) + "-01-01", end };
  const days = range === "today" ? 1 : parseInt(range);
  return { start: shiftDate(end, 1 - days), end };
}

export function previousDates(start: string, length: number) {
  return eachDate(shiftDate(start, -length), shiftDate(start, -1));
}

export const measurements = {
  sleep_total_hours: ["Main sleep", "h", "Sleep", "secondary"],
  sleep_awake_mins: ["Awake", "min", "Sleep", "orange"],
  resting_hr: ["Resting heart rate", "bpm", "Cardiovascular", "primary"],
  steps: ["Steps", "steps", "Activity", "primary"],
  move_calories: ["Move", "kcal", "Activity", "hr"],
  exercise_mins: ["Exercise", "min", "Activity", "teal"],
  stand_hours: ["Stand", "h", "Activity", "cyan"],
  weight_lbs: ["Weight", "lb", "Body measurements", "primary"],
  bmi: ["Recorded BMI", "kg/m²", "Body measurements", "secondary"],
  vo2_max: ["VO₂ max", "mL/kg/min", "Fitness", "primary"],
  brush_count: ["Dental sessions", "sessions", "Dental and oral care", "primary"],
  brush_avg_duration_mins: ["Average brushing", "min", "Dental and oral care", "teal"],
} as const;
export type Field = keyof typeof measurements;
export const fields = Object.keys(measurements) as Field[];
export type Ledger = ReadonlyMap<string, HealthMetric>;
export type WeightUnit = "lb" | "kg";
export const validWeight = (v?: number): v is number => v !== undefined && Number.isFinite(v) && v >= 155;

export function reading(record: HealthMetric | undefined, field: Field, unit: WeightUnit = "lb") {
  if (!record) return;
  const value = recordedHealthValue(record[field]);
  if (value === undefined) return;
  if (field === "weight_lbs") return validWeight(value) ? value * (unit === "kg" ? 0.45359237 : 1) : undefined;
  if (field === "bmi" && !validWeight(record.weight_lbs)) return;
  if (["vo2_max", "bmi", "resting_hr"].includes(field) && value === 0) return;
  return value;
}

export function duration(hours: number) {
  const minutes = Math.round(hours * 60);
  return Math.floor(minutes / 60) + "h " + String(minutes % 60).padStart(2, "0") + "m";
}

export function sleepClock(record?: HealthMetric) {
  const wake = recordedSleepTime(record?.sleep_end);
  const bed = recordedSleepTime(record?.sleep_start);
  const sleep = reading(record, "sleep_total_hours");
  const awake = reading(record, "sleep_awake_mins");
  if (record?.sleep_start || !wake || sleep === undefined || sleep === 0 || awake === undefined) {
    return { wake, bed, inferred: false };
  }
  // Elapsed minutes, including on DST transitions. Never shift the document's wake date.
  const start = new Date(Date.parse(record!.sleep_end!) - Math.round(sleep * 60 + awake) * 60000);
  return { wake, bed: recordedSleepTime(start.toISOString()), inferred: true, start };
}

export function meanClock(times: Date[]) {
  const angle = (date: Date) => (date.getHours() * 60 + date.getMinutes()) * Math.PI / 720;
  const x = times.reduce((s, time) => s + Math.cos(angle(time)), 0);
  const y = times.reduce((s, time) => s + Math.sin(angle(time)), 0);
  if (Math.hypot(x, y) < 1e-9) return "—";
  const minutes = (Math.round(Math.atan2(y, x) * 720 / Math.PI) + 1440) % 1440;
  return new Date(2000, 0, 1, 0, minutes).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function series(records: Ledger, dates: string[], field: Field, goals: HealthGoalDoc[] | null, unit: WeightUnit = "lb") {
  return dates.map(date => ({
    date, value: reading(records.get(date), field, unit),
    goal: field === "sleep_total_hours" && goals ? resolveGoalForDate(goals, field, date) : undefined,
  }));
}
export type Series = ReturnType<typeof series>;

export function stats(points: Series) {
  const recorded = points.flatMap(p => p.value === undefined ? [] : [p.value]);
  const count = recorded.length;
  const paired = points.flatMap(({value, goal}) =>
    value === undefined || goal === undefined ? [] : [{value, goal}]);
  const total = recorded.reduce((a, b) => a + b, 0);
  const goalCount = paired.length;
  return {
    count, total, goalCount,
    averageGoal: goalCount ? paired.reduce((sum, p) => sum + p.goal, 0) / goalCount : undefined,
    difference: goalCount ? paired.reduce((sum, p) => sum + p.value - p.goal, 0) / goalCount : undefined,
    latest: points.findLast(p => p.value !== undefined),
    average: count ? total / count : undefined,
    low: count ? Math.min(...recorded) : undefined, high: count ? Math.max(...recorded) : undefined,
    met: points.filter(p => p.value !== undefined && p.goal !== undefined && p.value >= p.goal).length,
  };
}

// Only compare complete adjacent periods of the same daily Apple series.
export function change(records: Ledger, points: Series, field: Field, today: string) {
  if (!points.length || !["sleep_total_hours", "resting_hr", "sleep_awake_mins", "steps", "move_calories", "stand_hours", "exercise_mins"].includes(field)) return;
  if (points.at(-1)?.date === today && measurements[field][2] === "Activity") return;
  const current = stats(points);
  if (current.count !== points.length || current.average === undefined) return;
  const previous = stats(series(records, previousDates(points[0].date, points.length), field, null));
  if (previous.count === points.length && previous.average !== undefined) {
    if (field === "sleep_total_hours") {
      const minutes = Math.round((current.average - previous.average) * 60);
      return (minutes > 0 ? "+" : "") + minutes + " min vs prior " + points.length + "d";
    }
    const difference = +(current.average - previous.average).toFixed(1);
    return (difference > 0 ? "+" : "") + difference + " " + measurements[field][1] + " vs prior " + points.length + "d";
  }
}

export function sleepDifference(hours?: number) {
  if (hours === undefined) return "Unavailable";
  const minutes = Math.round(Math.abs(hours) * 60);
  return minutes ? duration(minutes / 60) + (hours < 0 ? " below goal" : " above goal") : "At goal";
}

export function attainment(points: Series) {
  const { met, goalCount } = stats(points);
  return goalCount ? met / goalCount : undefined;
}
