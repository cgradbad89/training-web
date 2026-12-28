import type { HealthWorkout } from "@/types/healthWorkout";
import { addWeeks, daysUntil, localDateCutoff, parseLocalDate, toLocalIsoDate, weekStart } from "@/utils/dates";
import { settledGarminIdentity } from "@/utils/garminWorkout";
import { hasCurrentStoredLoad, resolveDisplayLoad } from "@/utils/trainingLoad";
import { zoneBreakdownMatchesHrModel } from "@/utils/zoneBreakdown";
import { workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import { category, reportingRange, type Range, type ChartState } from "@/components/activities/activityPresentation";
import type { WeeklyLoadFilter } from "@/utils/weeklyLoad";

export type Selection = {
  mode: string;
  year?: number;
  month?: number;
  dates?: Range;
  category?: string;
  chart?: ChartState & { longest?: boolean };
  week?: string;
  method?: string;
  scope?: WeeklyLoadFilter;
  weather?: 180 | 365;
};

export function reportDates(view: Selection, today: string, first: string): Range {
  const now = parseLocalDate(today);
  if (view.mode === "all") return { start: first, end: today };
  if (view.mode === "weeks") return { start: toLocalIsoDate(addWeeks(weekStart(now), -7)), end: today };
  if (view.mode === "custom" && view.dates) return view.dates;
  if (view.mode === "ytd") return { start: today.slice(0, 4) + "-01-01", end: today };
  const range = reportingRange({ mode: view.mode, start: "", end: "" },
    view.year ?? now.getFullYear(), view.month ?? null, null, [], now);
  return { start: range.start, end: range.end < today ? range.end : today };
}

// A Sunday cutoff includes the whole week only after that date has ended.
export function weekIsPartial(sunday: string, end: string, today = toLocalIsoDate(new Date())) {
  return sunday > end || (sunday === end && end === today);
}

export function reportWeeks(range: Range, rows: HealthWorkout[]) {
  const groups = new Map<string, HealthWorkout[]>();
  for (const row of rows) {
    const day = toLocalIsoDate(weekStart(row.startDate));
    const group = groups.get(day) ?? [];
    group.push(row);
    groups.set(day, group);
  }
  const first = weekStart(parseLocalDate(range.start));
  const n = Math.floor(daysUntil(range.end, first) / 7) + 1;
  return Array.from({ length: n }, (_, i) => {
    const date = addWeeks(first, i);
    const day = toLocalIsoDate(date);
    const sunday = localDateCutoff(-6, date);
    return {
      day, start: day < range.start ? range.start : day, end: sunday > range.end ? range.end : sunday,
      partial: day < range.start || weekIsPartial(sunday, range.end), rows: groups.get(day) ?? []
    };
  });
}

export function timer(rows: HealthWorkout[]) {
  const measured = rows.filter(w => Number.isFinite(w.durationSeconds) && w.durationSeconds >= 0);
  return { count: measured.length, seconds: measured.length ? measured.reduce((n, w) => n + w.durationSeconds, 0) : null };
}

// Keep display units and eligibility with the existing resolver. Unknown historical
// methods may be inspected individually but cannot establish a comparable series.
export function loadObservation(w: HealthWorkout, max: number, rest: number) {
  const value = resolveDisplayLoad(w, max, rest);
  if (workoutPublicationBasis(w) !== undefined && (w.isRunLike || !settledGarminIdentity(w))) return null;
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  const stored = hasCurrentStoredLoad(w, max, rest);
  const method = !stored ? "Average HR · calculated" :
    w.trainingLoadMethod === "streamed" ? "HR stream · stored" :
      w.trainingLoadMethod === "avg-hr-fallback" ? "Average HR · stored" : null;
  return { value, method };
}

// The shared plan vocabulary intentionally treats "workout" as a HIIT match.
// A generic recording cannot establish that category in an analytical report.
export function workoutCategory(row: HealthWorkout) {
  return row.activityType?.trim().toLowerCase() === "workout" ? row.displayType || "Workout" : category(row);
}

export function workoutGroups(rows: HealthWorkout[]) {
  const groups = new Map<string, HealthWorkout[]>();
  for (const row of rows) {
    const label = workoutCategory(row);
    const items = groups.get(label) ?? [];
    items.push(row);
    groups.set(label, items);
  }
  return Array.from(groups, ([label, items]) => ({ label, count: items.length, seconds: timer(items).seconds }))
    .sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0) || a.label.localeCompare(b.label));
}

export function zoneTime(rows: HealthWorkout[], maxHr: number, restingHr: number) {
  const seconds = [0, 0, 0, 0, 0];
  let covered = 0;
  for (const row of rows) {
    const cache = row.zoneBreakdown;
    if (workoutPublicationBasis(row) !== undefined || !cache || !zoneBreakdownMatchesHrModel(cache, { maxHr, restingHr })) continue;
    const zones = cache.hrZones;
    if (zones.length !== 5 || !seconds.every((_, i) => zones.some(z => z.zone === i + 1 && Number.isFinite(z.seconds) && z.seconds >= 0))) continue;
    covered++;
    for (const z of zones) seconds[z.zone - 1] += z.seconds;
  }
  return { covered, seconds, total: seconds.reduce((n, v) => n + v, 0) };
}

export function recordedMiles(miles: number | null) {
  return miles === null ? "—" : miles.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 }) + " mi";
}
