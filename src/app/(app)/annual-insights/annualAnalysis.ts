import { eachDate, resolveGoalForDate, shiftDate, weekdayKey, type HealthGoalDoc } from "@/lib/ringMath";
import { garminMergeEnabled, intensityForRange } from "@/lib/ringSet";
import { GARMIN_DAILY_HEALTH_CUTOVER as cutover } from "@/types/garminDailyHealth";
import type { RunningGoal } from "@/types/goal";
import { RACE_DISTANCE_MILES, type Race } from "@/types/race";
import type { HealthMetric } from "@/services/healthMetrics";
import { computeGoalProgress } from "@/utils/goalProgress";
import { averageRecordedSleep, recordedHealthValue } from "@/utils/reporting/healthEvidence";
import { measuredSleepAttainment } from "@/utils/reporting/sleepAttainment";
import { storedZoneSeconds } from "@/utils/trainingQuality";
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
// Apple, Garmin and manual recordings count together. Only heart rate, which
// depends on the measuring device, is compared within one source.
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
const positive = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && n > 0;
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
    sourceRule: SourceRule = "any-source",
  ) => {
    const providers = [...new Set(samples.map(source))].sort();
    return {
      value,
      samples,
      eligible: eligible.length,
      providers,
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
  function duration(rows: HealthWorkout[]) {
    const result = observedDuration(rows);
    return observation(
      result.count ? result.seconds : null,
      rows,
      rows.filter((r) => positive(r.durationSeconds)),
    );
  }
  const metrics = {
    miles: observation(miles, runs, measured),
    runs: observation(count(runs), runs),
    time: duration(runs),
    pace: observation(
      running.pace,
      runs,
      runs.filter((r) => positive(r.distanceMiles) && positive(r.durationSeconds)),
    ),
    longest: observation(running.longestMiles ?? miles, runs, measured),
    active: observation(records.length ? active : null, runs),
    weekly: observation(miles === null ? null : miles / divisor, runs, measured),
    frequency: observation(records.length ? runs.length / divisor : null, runs),
    hr: observation(
      heart.length ? heart.reduce((sum, r) => sum + r.avgHeartRate!, 0) / heart.length : null,
      runs,
      heart,
      "same-source",
    ),
    workouts: observation(count(workouts), workouts),
    workoutTime: duration(workouts),
    strength: observation(count(strength), strength),
    strengthRate: observation(records.length ? strength.length / divisor : null, strength),
    cross: duration(cross),
  };
  return { range, records, runs, workouts, metrics, weeks, limited, conflicted, longest };
}
export type Report = ReturnType<typeof summarize>;
export type Observation = Report["metrics"][Metric];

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
  const [a, b] = [current.providers, base.providers];
  if (
    (current.sourceRule === "same-source" || base.sourceRule === "same-source") &&
    (a.length !== 1 || b.length !== 1 || a[0] !== b[0] || b[0] === "Unknown")
  )
    return "Different or unverified sources";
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

export type HealthSourceMix = "apple" | "garmin" | "mixed" | null;
export interface AnnualHealth {
  sleepAvgHours: number | null; sleepNights: number;
  sleepGoalMet: number | null; sleepGoalNights: number;
  stepsPerDay: number | null; stepsDays: number;
  activeKcalPerDay: number | null; activeKcalDays: number;
  restingHrAvg: number | null; restingHrDays: number;
  sleepSource: HealthSourceMix; restingHrSource: HealthSourceMix;
}
export interface AnnualGoals {
  trainingGoalsAchieved: number; trainingGoalsTotal: number;
  trainingWeeks: number; elapsedWeeks: number;
  stepGoalDays: number; stepDays: number;
  activeKcalGoalDays: number; activeKcalDays: number;
  intensityWeeksMet: number; intensityWeeksMeasured: number;
}

export function raceGoalSeconds(race: Pick<Race, "raceDistance" | "customDistanceMiles" | "targetPaceSecondsPerMile">): number | null {
  const miles = race.raceDistance === "custom" ? race.customDistanceMiles : RACE_DISTANCE_MILES[race.raceDistance];
  const pace = race.targetPaceSecondsPerMile;
  if (!positive(miles) || !positive(pace)) return null;
  const seconds = Math.round(miles * pace);
  return positive(seconds) ? seconds : null;
}

export function raceGoalTime(race: Pick<Race, "raceDistance" | "customDistanceMiles" | "targetPaceSecondsPerMile">) {
  const seconds = raceGoalSeconds(race);
  if (seconds === null) return null;
  return seconds < 3600 ? "0:" + formatDuration(seconds).padStart(5, "0") : formatDuration(seconds);
}

export function annualIntensity(runs: HealthWorkout[], anchors: { maxHr: number; restingHr: number }) {
  const seconds = [0, 0, 0, 0, 0];
  let measured = 0;
  const eligible = selectRuns(runs).filter(run => run.publicationStatus !== "withdrawn");
  for (const run of eligible) {
    const zones = storedZoneSeconds(run, anchors);
    if (!zones) continue;
    measured++;
    zones.forEach((n, i) => { seconds[i] += n; });
  }
  const total = seconds.reduce((sum, n) => sum + n, 0);
  return { measured, eligible: eligible.length, shares: total ? seconds.map(n => n / total) : [] };
}

function sourceMix(dates: string[], garmin: boolean): HealthSourceMix {
  if (!dates.length) return null;
  if (!garmin || dates.every(date => date < cutover)) return "apple";
  return dates.some(date => date < cutover) ? "mixed" : "garmin";
}

export function annualHealth(metrics: HealthMetric[], goals: HealthGoalDoc[], range: DateRange, today: string,
  garmin = garminMergeEnabled()) {
  const end = range.end < today ? range.end : today;
  const rows = metrics.filter(row => row.date >= range.start && row.date <= end);
  const complete = rows.filter(row => row.date < today);
  const nights = new Map<string, number>();
  for (const row of rows) {
    const hours = recordedHealthValue(row.sleep_total_hours);
    if (hours !== undefined) nights.set(row.date, hours);
  }
  const sleep = measuredSleepAttainment(nights, goals, { start: range.start, end });
  function observed(field: "resting_hr" | "steps" | "move_calories") {
    const days = field === "resting_hr" ? rows : complete;
    const readings = days.flatMap(row => {
      const value = recordedHealthValue(row[field]);
      return value === undefined ? [] : [{ date: row.date, value }];
    });
    return { days: readings.length, readings,
      mean: readings.length ? readings.reduce((sum, r) => sum + r.value, 0) / readings.length : null };
  }
  const hr = observed("resting_hr"), steps = observed("steps"), calories = observed("move_calories");
  const health: AnnualHealth = {
    sleepAvgHours: averageRecordedSleep(rows), sleepNights: nights.size,
    sleepGoalMet: sleep?.measured ? sleep.attained : null, sleepGoalNights: sleep?.measured ?? 0,
    stepsPerDay: steps.mean, stepsDays: steps.days, activeKcalPerDay: calories.mean, activeKcalDays: calories.days,
    restingHrAvg: hr.mean, restingHrDays: hr.days,
    sleepSource: sourceMix([...nights.keys()], garmin), restingHrSource: sourceMix(hr.readings.map(r => r.date), garmin),
  };
  const source = sourceMix([...nights.keys(), ...[...hr.readings, ...steps.readings, ...calories.readings].map(r => r.date)], garmin);
  let intensityWeeksMet = 0, intensityWeeksMeasured = 0;
  if (garmin && end >= cutover) {
    for (const monday of eachDate(range.start < cutover ? cutover : range.start, end)) {
      if (weekdayKey(monday) !== "mon") continue;
      const sunday = shiftDate(monday, 6);
      if (sunday > end || sunday >= today) continue;
      const { value, goal } = intensityForRange(rows, goals, monday, sunday, true);
      if (value === null || goal === null) continue;
      intensityWeeksMeasured++;
      if (value >= goal) intensityWeeksMet++;
    }
  }
  return { health, source, goals: {
    stepGoalDays: steps.readings.filter(r => r.value >= resolveGoalForDate(goals, "steps", r.date)).length,
    stepDays: steps.days,
    activeKcalGoalDays: calories.readings.filter(r => r.value >= resolveGoalForDate(goals, "move_calories", r.date)).length,
    activeKcalDays: calories.days, intensityWeeksMet, intensityWeeksMeasured,
  } };
}

export type HealthPeriod = ReturnType<typeof annualHealth>;

export function trainingGoals(report: Report, history: History, goals: RunningGoal[], today: string) {
  const ending = goals.filter(g => g.isActive && g.endDate >= report.range.start && g.endDate <= report.range.end);
  // A goal ending this month may have started before it. Use all effective runs for its own window.
  const runs = selectRuns(history.records);
  const achieved = ending.filter(goal => {
    const { actual, target } = computeGoalProgress(goal, runs, parseLocalDate(today));
    return actual >= target;
  });
  return {
    trainingGoalsAchieved: achieved.length, trainingGoalsTotal: ending.length,
    trainingWeeks: new Set(report.records.map(row => mondayKey(row.startDate))).size, elapsedWeeks: report.weeks,
  };
}

export function healthComparison(a: AnnualHealth, b: AnnualHealth, field: "sleep" | "hr",
  years: [string, string], aligned: boolean, percent: boolean) {
  const sleep = field === "sleep";
  const [current, prior] = [a, b].map(row => sleep ? row.sleepAvgHours : row.restingHrAvg);
  const sources = [a, b].map(row => sleep ? row.sleepSource : row.restingHrSource);
  const mixed = sources.indexOf("mixed");
  const note = mixed >= 0 ? "No sleep or heart rate change shown: " + years[mixed] + " mixes Apple and Garmin."
    : sources[0] && sources[1] && sources[0] !== sources[1]
      ? "No sleep or heart rate change shown: " + sources.map((s, i) =>
          years[i] + " uses " + (s === "apple" ? "Apple Health" : "Garmin")).join(", ") + "."
      : null;
  if (!aligned || note || !sources[0] || !sources[1] || current === null || prior === null || (percent && !prior))
    return { change: "—", note };
  const value = (current - prior) * (percent ? 100 / prior : sleep ? 60 : 1);
  const delta = Math.round(value);
  return { change: (delta > 0 ? "+" : "") + delta + (percent ? "%" : sleep ? " min" : " bpm"), note };
}
