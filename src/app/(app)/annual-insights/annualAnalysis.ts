import { isManualActivity, type HealthWorkout } from "@/types/healthWorkout";
import { WORKOUT_CATEGORY_HK_TYPES } from "@/types/plan";
import {
  addMonthsClamped,
  elapsedWeeksIn,
  mondayKey,
  parseLocalDate,
  toLocalIsoDate,
  weeksBetweenMondays,
} from "@/utils/dates";
import { formatDuration, formatMiles, formatPaceLabel } from "@/utils/pace";
import {
  annualCalendarRange,
  observedDuration,
  observedRunningStats,
  workoutsWithinAnnualRange,
} from "@/utils/reporting/annualActivity";
import type { DateRange } from "@/utils/reporting/contracts";
import { reportingDateCount } from "@/utils/reporting/presentation";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { APP_DATA_WORKOUTS_LIMIT } from "@/utils/workoutHistoryLimit";
import { selectRuns } from "@/utils/runSelection";
import { computeEfficiencyFactor } from "@/utils/efficiencyScore";

export const labels = {
  miles: "Running distance",
  runs: "Runs",
  time: "Run time",
  pace: "Weighted pace",
  longest: "Longest run",
  active: "Active run weeks",
  weekly: "Miles per week",
  frequency: "Runs per week",
  hr: "Average run HR",
  workouts: "Workouts",
  workoutTime: "Workout time",
  strength: "Strength sessions",
  strengthRate: "Strength per week",
  cross: "Cross-training time",
};
export type Metric = keyof typeof labels;
// Running volume and pace combine Apple, Garmin and manual runs. Heart rate
// and workout measurements are compared only within one source.
export type SourceRule = "any-source" | "same-source";
export type WindowSize = "28" | "90" | "quarters";
export type History = { records: HealthWorkout[]; duplicates: HealthWorkout[]; boundary?: string };
export const days = (range: DateRange) => reportingDateCount(range)!;
export const rangeLabel = (range: DateRange) => range.start + " to " + range.end + " · " + days(range) + " days";
const monthKey = (index: number) => String(index).padStart(2, "0");
function shift(day: string, n: number) {
  const d = parseLocalDate(day);
  d.setDate(d.getDate() + n);
  return toLocalIsoDate(d);
}

// Keep device-local attribution. Completed months use the target month's own last day.
export function correspondingRange(selected: DateRange, year: string, month: string, full = false): DateRange {
  const from = selected.start.slice(0, 4);
  const target = annualCalendarRange(year, month);
  if (full || selected.end === annualCalendarRange(from, month).end) return target;
  return {
    start: target.start,
    end: toLocalIsoDate(addMonthsClamped(parseLocalDate(selected.end), (Number(year) - Number(from)) * 12)),
  };
}

export function windows(period: DateRange, size: WindowSize): [DateRange, DateRange] | null {
  const { start, end } = period;
  if (size === "quarters") {
    const year = start.slice(0, 4);
    for (const m of [12, 9, 6]) {
      const last = annualCalendarRange(year, monthKey(m)).end;
      if (last <= end)
        return [
          { start, end: year + "-03-31" },
          { start: year + "-" + monthKey(m - 2) + "-01", end: last },
        ];
    }
    return null;
  }
  const length = Number(size);
  if (days(period) < length * 2) return null;
  return [
    { start, end: shift(start, length - 1) },
    { start: shift(end, 1 - length), end },
  ];
}

export function historyBoundary(raw: HealthWorkout[], complete: boolean) {
  // A recent delta can fill the ordinary page without refreshing the flag
  // from the preceding full read. Treat that exact size conservatively.
  if (complete && raw.length !== APP_DATA_WORKOUTS_LIMIT) return undefined;
  // The cap precedes overrides, withdrawals and provider filtering. Include the
  // boundary day since a newest-first page may stop anywhere within it.
  let oldest = "9999-12-31";
  for (const r of raw) {
    if (!Number.isFinite(+r.startDate)) continue;
    const day = toLocalIsoDate(r.startDate);
    if (day < oldest) oldest = day;
  }
  return oldest;
}

export function source(r: HealthWorkout) {
  return isManualActivity(r) ? "Manual" : r.sourceProvider || r.sourceBundle || r.sourceName || "Unknown";
}
const positive = (n: number | null): n is number => n !== null && Number.isFinite(n) && n > 0;
const strengthTypes = new Set(WORKOUT_CATEGORY_HK_TYPES.strength.map((t) => t.toLowerCase()));
export const strengthRecording = (r: HealthWorkout) =>
  !r.isRunLike && strengthTypes.has(r.activityType.toLowerCase().trim());

export function summarize(history: History, range: DateRange, normalized = false) {
  const records = workoutsWithinAnnualRange(history.records, range);
  const conflicted = workoutsWithinAnnualRange(history.duplicates, range).length > 0;
  const limited = !!history.boundary && range.start <= history.boundary;
  const runs = selectRuns(records),
    workouts = records.filter((r) => !r.isRunLike);
  const strength = workouts.filter(strengthRecording),
    cross = workouts.filter((r) => !strengthRecording(r));
  const running = observedRunningStats(runs);
  const measured = runs.filter((r) => recordedRunMiles(r) !== null);
  const miles = running.miles ?? (measured.length ? 0 : null);
  const longest = measured.find((r) => r.distanceMiles === (running.longestMiles ?? miles));
  const heart = runs.filter((r) => positive(r.avgHeartRate));
  const weeks = elapsedWeeksIn(parseLocalDate(range.start), parseLocalDate(range.end));
  const divisor = normalized ? days(range) / 7 : weeks;
  const active = new Set(runs.map((r) => mondayKey(r.startDate))).size;
  const count = (rows: HealthWorkout[]) => (records.length ? rows.length : null);
  const observation = (
    value: number | null,
    eligible: HealthWorkout[],
    samples = eligible,
    membership = false,
    sourceRule: SourceRule = "same-source",
  ) => {
    const providers = [...new Set(samples.map(source))].sort();
    return {
      value,
      samples,
      eligible: eligible.length,
      providers,
      membership,
      sourceRule,
      range,
      limited,
      conflicted,
      status: limited
        ? "limited"
        : value === null
          ? "missing"
          : samples.length < eligible.length
            ? "partial"
            : "recorded",
      method: normalized ? "seven-day" : "calendar-week",
    };
  };
  const anySource = (value: number | null, samples = runs) =>
    observation(value, runs, samples, false, "any-source");
  function duration(rows: HealthWorkout[], sourceRule?: SourceRule) {
    const result = observedDuration(rows);
    return observation(
      result.count ? result.seconds : null,
      rows,
      rows.filter((r) => positive(r.durationSeconds)),
      false,
      sourceRule,
    );
  }
  const metrics = {
    miles: anySource(miles, measured),
    runs: anySource(count(runs)),
    time: duration(runs, "any-source"),
    pace: anySource(
      running.pace,
      runs.filter((r) => positive(r.distanceMiles) && positive(r.durationSeconds)),
    ),
    longest: anySource(running.longestMiles ?? miles, measured),
    active: anySource(records.length ? active : null),
    weekly: anySource(miles === null ? null : miles / divisor, measured),
    frequency: anySource(records.length ? runs.length / divisor : null),
    hr: observation(
      heart.length ? heart.reduce((sum, r) => sum + r.avgHeartRate!, 0) / heart.length : null,
      runs,
      heart,
    ),
    workouts: observation(count(workouts), workouts, workouts, true),
    workoutTime: duration(workouts),
    strength: observation(count(strength), strength, strength, true),
    strengthRate: observation(records.length ? strength.length / divisor : null, strength, strength, true),
    cross: duration(cross),
  };
  return { range, records, runs, workouts, metrics, weeks, limited, conflicted, longest };
}
export type Report = ReturnType<typeof summarize>;
export type Observation = Report["metrics"][Metric];

// One source rule for the comparison tables and the mileage chart overlay.
export function sourcesComparable(current: Observation, base: Observation) {
  if (current.sourceRule === "any-source" && base.sourceRule === "any-source") return true;
  // Counting sessions does not depend on a device's measurement method.
  // A manual addition is compatible only alongside the same single device source.
  const basis = (o: Observation) =>
    o.membership && o.providers.length > 1 ? o.providers.filter((p) => p !== "Manual") : o.providers;
  const a = basis(current),
    b = basis(base);
  if (!current.samples.length || !base.samples.length) return true;
  return a.length === 1 && b.length === 1 && a[0] === b[0] && b[0] !== "Unknown";
}

export function comparison(current: Observation, base: Observation, aligned = true) {
  if (!aligned) return "Different periods";
  if (current.limited || base.limited) return "History limit";
  if (current.conflicted || base.conflicted) return "Conflicting IDs";
  if (base.value === null) return "No baseline";
  if (current.value === null) return "No observation";
  if (current.status === "partial" || base.status === "partial") return "Partial coverage";
  if (current.method !== base.method) return "Different methods";
  // Empty category counts are observations of the loaded list only. Never
  // interpret a period with no records as zero or use a zero divisor.
  if (!sourcesComparable(current, base)) return "Different or unverified sources";
  const delta = current.value - base.value;
  if (!Number.isFinite(delta)) return "Invalid measurement";
  const percent = base.value === 0 ? null : (delta / base.value) * 100;
  return { delta, percent: Number.isFinite(percent) ? percent : null };
}

export function display(key: Metric, n: number | null) {
  if (n === null || !Number.isFinite(n)) return "—";
  switch (key) {
    case "miles":
    case "longest":
      return formatMiles(n) + " mi";
    case "weekly":
      return n.toFixed(1) + " mi";
    case "frequency":
    case "strengthRate":
      return n.toFixed(1);
    case "pace":
      return formatPaceLabel(n) + " /mi";
    case "time":
    case "workoutTime":
    case "cross":
      return formatDuration(n);
    case "hr":
      return Math.round(n) + " bpm";
    default:
      return String(n);
  }
}
export function changeLabel(
  key: Metric,
  result: string | { delta: number; percent: number | null },
  percent = false,
) {
  if (typeof result === "string") return "—";
  const n = percent ? result.percent : result.delta;
  if (n === null || !Number.isFinite(n)) return "—";
  const magnitude = Math.abs(n);
  if (key === "pace" && !percent)
    return Math.round(magnitude) + " s/mi" + (Math.round(magnitude) ? (n < 0 ? " faster" : " slower") : "");
  const value = percent ? Number(magnitude.toFixed(1)) + "%" : display(key, magnitude);
  return (/[1-9]/.test(value) ? (n > 0 ? "+" : "−") : "") + value;
}

export function consistency(report: Report) {
  const weeks = new Map<string, HealthWorkout[]>(),
    months = new Map<string, HealthWorkout[]>();
  const dates = new Set<string>();
  for (const r of report.runs) {
    const day = toLocalIsoDate(r.startDate),
      monday = mondayKey(r.startDate),
      month = day.slice(0, 7);
    dates.add(day);
    if (!weeks.has(monday)) weeks.set(monday, []);
    weeks.get(monday)!.push(r);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(r);
  }
  let last = "",
    streak = 0,
    best = 0;
  let peak: { date: string; miles: number; partial: boolean } | undefined;
  for (const [date, rows] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
    streak = last && weeksBetweenMondays(parseLocalDate(last), parseLocalDate(date)) === 1 ? streak + 1 : 1;
    best = Math.max(best, streak);
    last = date;
    const miles = observedRunningStats(rows).miles ?? (rows.some((r) => recordedRunMiles(r) === 0) ? 0 : null);
    if (miles !== null && (!peak || peak.miles < miles))
      peak = { date, miles, partial: date < report.range.start || shift(date, 6) > report.range.end };
  }
  const busiest = [...months].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
  return { days: dates.size, best, peak, busiest };
}

// Descriptive, individual run factors only. No fitted baseline or current HR anchors.
export function efficiencyPoints(runs: HealthWorkout[]) {
  return runs
    .filter(
      (r) =>
        !isManualActivity(r) &&
        positive(r.avgHeartRate) &&
        positive(r.avgPaceSecPerMile) &&
        positive(r.distanceMiles) &&
        positive(r.durationSeconds),
    )
    .sort((a, b) => +a.startDate - +b.startDate)
    .map((run) => ({ run, value: computeEfficiencyFactor(run.avgPaceSecPerMile!, run.avgHeartRate!) }));
}

export function mileageSeries(all: History, period: DateRange) {
  const history = {
    records: workoutsWithinAnnualRange(all.records, period),
    duplicates: workoutsWithinAnnualRange(all.duplicates, period),
    boundary: all.boundary,
  };
  const year = period.start.slice(0, 4);
  const points = [];
  for (let i = Number(period.start.slice(5, 7)); i <= Number(period.end.slice(5, 7)); i++) {
    const calendar = annualCalendarRange(year, monthKey(i));
    const end = calendar.end > period.end ? period.end : calendar.end;
    const monthly = summarize(history, { start: calendar.start, end }).metrics.miles;
    const cumulative = summarize(history, { start: period.start, end }).metrics.miles;
    points.push({
      monthly,
      cumulative,
      partial: end < calendar.end,
      label: parseLocalDate(end).toLocaleDateString("en-US", { month: "long" }),
    });
  }
  return { year, points };
}
export type Series = ReturnType<typeof mileageSeries>;
