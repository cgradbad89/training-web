import { dailyRingProgress, periodRingProgress, resolveGoalForDate, RING_METRICS, type HealthGoalDoc, type RingMetric } from "@/lib/ringMath";
import { disputedGarminSleepDates, sanitizeDay } from "./dailyHealthQualification";
import { appleDailyDefinitions, garminDailyMetrics, type ResolvedHealthDay, type ResolvedDailyHealthCell } from "@/types/dailyHealth";
import type { DayOfWeekGoals } from "@/types/healthGoal";

export const prospectiveRingMetrics = ["activeKcal", "weightedMinutes", "steps", "sleepHours"] as const;
type ProspectiveRingMetric = (typeof prospectiveRingMetrics)[number];
type DailyGoalMetric = Exclude<ProspectiveRingMetric, "weightedMinutes">;
type DayKey = keyof DayOfWeekGoals;
type Range = Readonly<{ startDate: string; endDate: string }>;

export type HealthReportingPeriod = { kind: "day" | "week" | "month" | "yearToDate" } |
  { kind: "rolling"; days: number };

export type ProspectiveHealthGoal = Readonly<{
  version: string;
  effectiveFrom: string;
  createdAt: number;
  daily: Readonly<Record<DailyGoalMetric, Readonly<Record<DayKey, number | null>>>>;
  weeklyIntensityTarget: number | null;
}>;

type ReportingCalendar = Readonly<{ effectiveFrom: string; timeZone: string }>;
export type DailyHealthReportingPolicy = ReportingCalendar & Readonly<{
  scoringPolicyVersion: string;
  goals: readonly ProspectiveHealthGoal[];
  requiredCompleteness: "complete" | "complete-or-partial";
  partialSubtotal: "include" | "exclude";
  missing: "require" | "exclude-explicit-missing";
  splitWeek: "withhold" | "use-full-target";
  comparable: readonly Readonly<{ metric: DailyGoalMetric; historical: string; prospective: string }>[];
}>;

type LegacyDay = Readonly<{ date: string } & Partial<Record<RingMetric, number | null>>>;
type ReportState = ResolvedDailyHealthCell["state"] | "notApplicable" | "definitionMismatch";
type Contribution = Readonly<{
  state: ReportState;
  cell?: ResolvedDailyHealthCell;
  value?: number;
  target?: number;
  goalVersion?: string;
  applicable: boolean;
  eligible: boolean;
  inSubtotal: boolean;
}>;
export type DailyHealthContribution = Readonly<{
  date: string;
  projectionRevision?: number;
  policyVersion?: string;
  metrics: Readonly<Record<ProspectiveRingMetric, Contribution>>;
  intensityComponents: Readonly<{
    moderate?: ResolvedDailyHealthCell;
    vigorous?: ResolvedDailyHealthCell;
  }>;
}>;

type Coverage = Readonly<{
  applicable: number; measured: number; eligible: number; complete: number; partial: number; unknown: number; unavailable: number;
}>;
type ProspectiveSummary = Readonly<{
  measuredSubtotal: number;
  target?: number;
  coverage: Coverage;
  progress?: number;
  achieved?: boolean;
}>;
export type WeeklyIntensityProgress = ProspectiveSummary & Readonly<Range & {
  goalVersion?: string;
  splitByCutover: boolean;
  completeWeekInView: boolean;
}>;

const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const dayMs = 86_400_000;
const dayGoalMetrics = ["activeKcal", "steps", "sleepHours"] as const;
const legacyRingFor = { activeKcal: "move_calories", steps: "steps", sleepHours: "sleep_total_hours" } as const;

function validDate(date: string) {
  if (typeof date !== "string") return false;
  const time = Date.parse(date);
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) && date >= "1001-01-01" && date < "9999-01-01" && Number.isFinite(time) &&
    new Date(time).toISOString().startsWith(date);
}

const shift = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(Date.parse(date)).getUTCDay();
const monday = (date: string) => shift(date, -((weekday(date) + 6) % 7));

function dates({ startDate, endDate }: Range) {
  const days: string[] = [];
  for (let date = startDate; date <= endDate; date = shift(date, 1)) days.push(date);
  return days;
}

export function healthReportingDate(asOf: number, timeZone: string): string {
  if (!Number.isFinite(asOf) || typeof timeZone !== "string" || !timeZone) throw new RangeError("Invalid reporting calendar");
  const parts = new Intl.DateTimeFormat("en", { timeZone, calendar: "iso8601", numberingSystem: "latn",
    year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(asOf);
  const part = (key: string) => parts.find(item => item.type === key)?.value;
  const date = [part("year"), part("month"), part("day")].join("-");
  if (!validDate(date)) throw new RangeError("Invalid reporting date");
  return date;
}

/** Inclusive date labels through the as-of day in the configured reporting calendar. */
export function healthReportingRange(period: HealthReportingPeriod, date: string): Range {
  if (!validDate(date)) throw new RangeError("Invalid reporting date");
  switch (period.kind) {
    case "day": return { startDate: date, endDate: date };
    case "week": return { startDate: monday(date), endDate: date };
    case "month": return { startDate: date.slice(0, 7) + "-01", endDate: date };
    case "yearToDate": return { startDate: date.slice(0, 4) + "-01-01", endDate: date };
    case "rolling": {
      if (!Number.isSafeInteger(period.days) || period.days < 1 || period.days > 366) throw new RangeError("Invalid rolling period");
      const startDate = shift(date, 1 - period.days);
      if (!validDate(startDate)) throw new RangeError("Invalid reporting calendar");
      return { startDate, endDate: date };
    }
  }
}

function goalFor(goals: readonly ProspectiveHealthGoal[], date: string) {
  let active: ProspectiveHealthGoal | undefined;
  for (const goal of goals) {
    if (goal.effectiveFrom <= date && (!active || goal.effectiveFrom > active.effectiveFrom ||
      (goal.effectiveFrom === active.effectiveFrom && goal.createdAt > active.createdAt))) active = goal;
  }
  return active;
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
}

function isTarget(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value) && value > 0);
}

function hasScoringPolicy(input: ReportingCalendar & Partial<DailyHealthReportingPolicy>): input is DailyHealthReportingPolicy {
  if (!isVersion(input.scoringPolicyVersion) || !["complete", "complete-or-partial"].includes(input.requiredCompleteness ?? "") ||
      !["include", "exclude"].includes(input.partialSubtotal ?? "") ||
      !["require", "exclude-explicit-missing"].includes(input.missing ?? "") ||
      !["withhold", "use-full-target"].includes(input.splitWeek ?? "") ||
      !Array.isArray(input.goals) || !Array.isArray(input.comparable)) return false;
  const versions = new Set<string>();
  const goalOrder = new Set<string>();
  for (const goal of input.goals) {
    if (!goal || !validDate(goal.effectiveFrom) || !isVersion(goal.version) || versions.has(goal.version) ||
        !Number.isSafeInteger(goal.createdAt) || goal.createdAt <= 0 || !isTarget(goal.weeklyIntensityTarget) ||
        !dayGoalMetrics.every(metric => weekdays.every(day => isTarget(goal.daily?.[metric]?.[day])))) return false;
    const order = goal.effectiveFrom + "/" + goal.createdAt;
    if (goalOrder.has(order)) return false;
    versions.add(goal.version);
    goalOrder.add(order);
  }
  return input.comparable.every(pair => pair && dayGoalMetrics.includes(pair.metric) &&
    pair.historical === appleDailyDefinitions[pair.metric as DailyGoalMetric] &&
    pair.prospective === garminDailyMetrics[pair.metric as DailyGoalMetric][1]);
}

function contribution(
  metric: ProspectiveRingMetric, cell: ResolvedDailyHealthCell | undefined, date: string,
  goal: ProspectiveHealthGoal | undefined, policy: DailyHealthReportingPolicy | undefined,
): Contribution {
  const matches = cell?.sourceProvider === "garmin";
  const dailyGoal = metric === "weightedMinutes" ? undefined : goal?.daily[metric]?.[weekdays[weekday(date)]];
  const target = dailyGoal ?? undefined;
  const state = dailyGoal === null ? "notApplicable" : matches ? cell.state : cell ? "definitionMismatch" : "pending";
  const applicable = state !== "unsupported" && state !== "notApplicable" &&
    !(state === "missing" && policy?.missing === "exclude-explicit-missing");
  const value = matches && (cell.state === "measured" || cell.state === "measuredZero") ? cell.value : undefined;
  const eligible = !!policy && applicable && value !== undefined && (cell?.completeness === "complete" ||
    (cell?.completeness === "partial" && policy.requiredCompleteness === "complete-or-partial"));
  const inSubtotal = applicable && value !== undefined &&
    (cell?.completeness === "complete" || (cell?.completeness === "partial" && policy?.partialSubtotal === "include"));
  return { cell, state, applicable, eligible, inSubtotal, value, target, goalVersion: goal?.version };
}

function summarize(contributions: readonly Contribution[], target: number | undefined, finalAllowed: boolean): ProspectiveSummary {
  const applicable = contributions.filter(item => item.applicable);
  const measured = applicable.filter(item => item.value !== undefined);
  const eligible = applicable.filter(item => item.eligible);
  const measuredSubtotal = measured.reduce((sum, item) => sum + (item.inSubtotal ? item.value ?? 0 : 0), 0);
  // Scoring and display subtotals have distinct policies. Coverage makes an
  // under-observed display distinguishable even when no samples contribute.
  const ratio = finalAllowed && target !== undefined && Number.isFinite(target) &&
      applicable.length > 0 && eligible.length === applicable.length
    ? eligible.reduce((sum, item) => sum + (item.value ?? 0), 0) / target : undefined;
  const progress = Number.isFinite(ratio) ? ratio : undefined;
  return {
    measuredSubtotal, target,
    coverage: {
      applicable: applicable.length, measured: measured.length, eligible: eligible.length,
      complete: measured.filter(item => item.cell?.completeness === "complete").length,
      partial: measured.filter(item => item.cell?.completeness === "partial").length,
      unknown: measured.filter(item => item.cell?.completeness === "unknown").length,
      unavailable: applicable.length - measured.length,
    },
    progress, achieved: progress === undefined ? undefined : progress >= 1,
  };
}

function weeklyIntensity(
  period: Range, through: string, rows: readonly DailyHealthContribution[], effectiveFrom: string,
  policy: DailyHealthReportingPolicy | undefined,
): WeeklyIntensityProgress[] {
  if (!rows.length) return [];
  const byDate = new Map(rows.map(row => [row.date, row.metrics.weightedMinutes]));
  const weeks: WeeklyIntensityProgress[] = [];
  for (let startDate = monday(rows[0].date); startDate <= period.endDate; startDate = shift(startDate, 7)) {
    const endDate = shift(startDate, 6);
    const splitByCutover = startDate < effectiveFrom;
    const firstApplicable = splitByCutover ? effectiveFrom : startDate;
    const goal = goalFor(policy?.goals ?? [], firstApplicable);
    const target = goal?.weeklyIntensityTarget ?? undefined;
    const fullRange = firstApplicable >= period.startDate && endDate <= period.endDate;
    const observations = dates({ startDate: firstApplicable, endDate }).map(date => byDate.get(date) ?? {
      state: "pending" as const, applicable: true, eligible: false, inSubtotal: false,
    });
    const finalAllowed = !!policy && fullRange && endDate <= through && (!splitByCutover || policy.splitWeek === "use-full-target");
    weeks.push({ ...summarize(observations, target, finalAllowed), startDate, endDate, splitByCutover,
      completeWeekInView: fullRange, goalVersion: goal?.version });
  }
  return weeks;
}

function legacySummary(range: Range, rows: readonly LegacyDay[], goals: readonly HealthGoalDoc[]) {
  const legacyGoals = [...goals];
  const legacyDates = dates(range);
  const rings = RING_METRICS.map(metric => {
    const actuals = rows.map(day => ({ date: day.date, value: day[metric] ?? null }));
    const byDate = new Map(actuals.filter(item => item.value != null && item.value > 0 && Number.isFinite(item.value))
      .map(item => [item.date, item.value as number]));
    const measuredSubtotal = legacyDates.reduce((sum, date) => sum + (byDate.get(date) ?? 0), 0);
    const observed = new Map(actuals.filter(item => item.value != null && Number.isFinite(item.value))
      .map(item => [item.date, item.value as number]));
    const daily = legacyDates.map(date => {
      const target = resolveGoalForDate(legacyGoals, metric, date);
      return { date, target, observedValue: observed.get(date), progress: dailyRingProgress(byDate.get(date), target) };
    });
    return { metric, measuredSubtotal, daily, target: daily.reduce((sum, day) => sum + day.target, 0),
      progress: periodRingProgress(actuals, legacyGoals, metric, range.startDate, range.endDate) };
  });
  return { range, goals: legacyGoals, rings };
}

export function buildDailyHealthReport(input: {
  asOf: number;
  period: HealthReportingPeriod;
  policy: ReportingCalendar & Partial<DailyHealthReportingPolicy>;
  daily: readonly ResolvedHealthDay[];
  historical: Readonly<{ days: readonly LegacyDay[]; goals: readonly HealthGoalDoc[] }>;
}) {
  const { asOf, period, historical } = input;
  const calendar = input.policy;
  if (!calendar || !validDate(calendar.effectiveFrom)) throw new RangeError("Invalid effective-dated reporting calendar");
  const policy = hasScoringPolicy(calendar) ? calendar : undefined;
  const through = healthReportingDate(asOf, calendar.timeZone);
  const range = healthReportingRange(period, through);
  const historicalEnd = range.endDate < calendar.effectiveFrom ? range.endDate : shift(calendar.effectiveFrom, -1);
  const legacy = historicalEnd >= range.startDate
    ? legacySummary({ startDate: range.startDate, endDate: historicalEnd }, historical.days, historical.goals) : undefined;
  const prospectiveStart = range.startDate < calendar.effectiveFrom ? calendar.effectiveFrom : range.startDate;
  const byDay = new Map<string, ResolvedHealthDay>();
  // Resolve revision order before validation. A malformed newer snapshot cannot revive an older one.
  const latest = new Map<string, ResolvedHealthDay>();
  const ambiguous = new Set<string>();
  for (const candidate of input.daily) {
    const existing = latest.get(candidate.date);
    if (!existing || candidate.projectionRevision > existing.projectionRevision) {
      latest.set(candidate.date, candidate);
      ambiguous.delete(candidate.date);
    } else if (candidate.projectionRevision === existing.projectionRevision && candidate !== existing) {
      // Distinct serializations of a projection are compared after allowlisting.
      try {
        if (JSON.stringify(sanitizeDay(candidate.date, existing)) !== JSON.stringify(sanitizeDay(candidate.date, candidate))) {
          ambiguous.add(candidate.date);
        }
      } catch { ambiguous.add(candidate.date); }
    }
  }
  for (const [date, candidate] of latest) {
    if (!ambiguous.has(date)) {
      try { byDay.set(date, sanitizeDay(date, candidate)); } catch { /* Withhold invalid projection. */ }
    }
  }
  const disputedSleepDates = disputedGarminSleepDates(byDay.values());
  const daily = dates({ startDate: prospectiveStart, endDate: range.endDate }).map(date => {
    const day = byDay.get(date);
    const goal = goalFor(policy?.goals ?? [], date);
    const metrics = Object.fromEntries(prospectiveRingMetrics.map(metric =>
      [metric, contribution(metric, metric === "sleepHours" && disputedSleepDates.has(date) ? undefined : day?.metrics[metric],
        date, goal, policy)])) as DailyHealthContribution["metrics"];
    return { date, metrics, projectionRevision: day?.projectionRevision, policyVersion: day?.policyVersion,
      intensityComponents: { moderate: day?.metrics.moderateMinutes, vigorous: day?.metrics.vigorousMinutes } };
  });
  const prospective = daily.length ? {
    range: { startDate: prospectiveStart, endDate: range.endDate },
    scoringPolicyVersion: policy?.scoringPolicyVersion,
    rings: dayGoalMetrics.map(metric => {
      const values = daily.map(row => row.metrics[metric]);
      const applicable = values.filter(item => item.applicable);
      const allTargeted = applicable.length > 0 && applicable.every(item => item.target !== undefined);
      const target = allTargeted ? applicable.reduce((sum, item) => sum + (item.target ?? 0), 0) : undefined;
      const goalVersions = [...new Set(applicable.flatMap(item => item.goalVersion ? [item.goalVersion] : []))];
      return { metric, definition: garminDailyMetrics[metric][1], goalVersions,
        ...summarize(values, target, !!policy && allTargeted) };
    }),
    intensity: weeklyIntensity(range, through, daily, calendar.effectiveFrom, policy),
  } : undefined;
  const comparableTotals = legacy && prospective && policy ? prospective.rings.flatMap(ring => {
    const metric = ring.metric;
    const historicalDefinition = appleDailyDefinitions[metric];
    if (!policy.comparable.some(pair => pair.metric === metric &&
      pair.historical === historicalDefinition && pair.prospective === ring.definition)) return [];
    const oldRing = legacy.rings.find(old => old.metric === legacyRingFor[metric]);
    return oldRing ? [{ metric, historicalDefinition, prospectiveDefinition: ring.definition,
      measuredSubtotal: oldRing.measuredSubtotal + ring.measuredSubtotal }] : [];
  }) : [];
  return { range, through, legacy, prospective, daily, comparableTotals };
}
