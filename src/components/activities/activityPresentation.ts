import type { HealthWorkout } from "@/types/healthWorkout";
import { weekStart, toLocalIsoDate } from "@/utils/dates";
import { observedRunningStats } from "@/utils/reporting/annualActivity";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { friendlyWorkoutLabel, resolveActivityTitle } from "@/utils/resolveActivityTitle";

export type Range = { start: string; end: string };
export type Period = Range & { mode: string };
export const annual: Period = { mode: "year", start: "", end: "" };

export function reportingRange(
  period: Period,
  year: number,
  month: number | null,
  week: Date | null,
  rows: HealthWorkout[],
  today = new Date(),
): Range {
  const iso = toLocalIsoDate;
  if (week)
    return { start: iso(week), end: iso(new Date(week.getFullYear(), week.getMonth(), week.getDate() + 6)) };
  if (period.mode === "custom") return period;
  if (period.mode === "all") {
    const dates = rows.map((w) => iso(w.startDate)).sort();
    return { start: dates[0] ?? iso(today), end: dates.at(-1) ?? iso(today) };
  }
  if (period.mode !== "year")
    return {
      start: iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1 - Number(period.mode))),
      end: iso(today),
    };
  return { start: iso(new Date(year, month ?? 0, 1)), end: iso(new Date(year, (month ?? 11) + 1, 0)) };
}
export function inRange(w: HealthWorkout, range: Range) {
  const day = toLocalIsoDate(w.startDate);
  return day >= range.start && day <= range.end;
}

export type ChartState = {
  interval: "weekly" | "monthly" | "cumulative";
  secondary: boolean;
  full: boolean;
  offset: number;
  selected?: string;
};
export const recent: ChartState = { interval: "weekly", secondary: false, full: false, offset: 0 };

const localDate = (day: string) => new Date(day + "T12:00:00");

export function intervalLabel(start: string, end: string) {
  const format = (iso: string, year: boolean) =>
    localDate(iso).toLocaleDateString("en-US", {
      month: "short", day: "numeric", year: year ? "numeric" : undefined,
    });
  if (start === end) return format(end, true);
  return format(start, start.slice(0, 4) !== end.slice(0, 4)) + " – " + format(end, true);
}

export function runDistances(rows: HealthWorkout[]) {
  const distances = rows.map(recordedRunMiles).filter((d) => d !== null);
  const totalMiles = distances.reduce((s, n) => s + n, 0);
  const measured = distances.length;
  return { totalMiles, measured, average: measured ? totalMiles / measured : null };
}

export function workoutTitle(row: HealthWorkout) {
  return resolveActivityTitle({
    customTitle: row.customTitle,
    activityType: row.displayType || "Workout",
    // The plan matching vocabulary includes "workout" under HIIT. That
    // catch-all alone does not qualify a generic recording's title.
    rawActivityType: row.isRunLike || row.activityType?.trim().toLowerCase() === "workout"
      ? undefined : row.activityType,
    distanceMiles: row.distanceMiles,
  });
}

// Review is independent of detection. A suppressed mirror may have no effective row.
export function reviewScope(groups: string[][], loaded: HealthWorkout[], shown: HealthWorkout[]) {
  const available = new Set(loaded.map((w) => w.workoutId));
  const visible = new Set(shown.map((w) => w.workoutId));
  const counts = { here: 0, split: 0, elsewhere: 0, uncertain: 0 };
  for (const group of groups) {
    const ids = new Set(group);
    if (ids.size < 2 || ids.size !== group.length || group.some((id) => !id || !available.has(id))) {
      counts.uncertain++;
      continue;
    }
    const n = group.filter((id) => visible.has(id)).length;
    counts[n >= 2 ? "here" : n ? "split" : "elsewhere"]++;
  }
  return counts;
}

// Use the same effective input for every window. Build the running total before paging.
export function activityPeriods(
  rows: HealthWorkout[],
  interval: ChartState["interval"],
  runs: boolean,
  range?: Range,
  now = new Date(),
) {
  const key = (date: Date) =>
    interval === "weekly" ? toLocalIsoDate(weekStart(date)) : toLocalIsoDate(date).slice(0, 7) + "-01";
  const groups = new Map<string, HealthWorkout[]>();
  for (const w of rows) {
    const k = key(w.startDate);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(w);
  }
  const keys = Array.from(groups.keys()).sort();
  if (!keys.length) return [];
  const today = toLocalIsoDate(now);
  const last = keys[keys.length - 1];
  const cutoff = range ? key(localDate(range.end < today ? range.end : today)) : last;
  const cursor = localDate(range ? key(localDate(range.start)) : keys[0]);
  const result = [];
  let cumulative: number | null = null;
  let partial = false;
  for (
    ;
    toLocalIsoDate(cursor) <= (last > cutoff ? last : cutoff);
    interval === "weekly" ? cursor.setDate(cursor.getDate() + 7) : cursor.setMonth(cursor.getMonth() + 1)
  ) {
    const day = toLocalIsoDate(cursor);
    const set = groups.get(day) ?? [];
    // Keep the calendar key for membership, navigation and return state.
    // Only the displayed interval is clipped. Future records still contribute.
    const boundary = new Date(cursor);
    if (interval === "weekly") boundary.setDate(cursor.getDate() + 6);
    else boundary.setMonth(cursor.getMonth() + 1, 0);
    const calendarEnd = toLocalIsoDate(boundary);
    const start = range && range.start > day ? range.start : day;
    const through = range && range.end < calendarEnd ? range.end : calendarEnd;
    const future = start > today;
    const end = !future && through > today ? today : through;
    const current = !future && end === today;
    const futureDays = set.map((w) => toLocalIsoDate(w.startDate)).filter((d) => d > today).sort();
    const { measured, totalMiles } = runDistances(runs ? set : []);
    const miles = measured ? totalMiles : null;
    const incomplete = runs && measured !== set.length;
    const stats = runs ? observedRunningStats(set) : null;
    if (miles !== null) cumulative = (cumulative ?? 0) + miles;
    partial ||= incomplete;
    const durations = set.filter((w) => w.durationSeconds > 0);
    result.push({
      day,
      start,
      end,
      future,
      current,
      futureDays,
      label: intervalLabel(start, end),
      month: localDate(start).toLocaleDateString("en-US", { month: "short" }),
      count: set.length,
      target: set.reduce<HealthWorkout | undefined>(
        (latest, w) => (!latest || w.startDate > latest.startDate ? w : latest),
        undefined,
      ),
      seconds: durations.length ? durations.reduce((a, w) => a + w.durationSeconds, 0) : null,
      durationCount: durations.length,
      pace: stats?.pace ?? null,
      paceCount: stats?.paceCount ?? 0,
      miles: interval === "cumulative" ? cumulative : miles,
      incomplete: interval === "cumulative" ? partial : incomplete,
    });
  }
  return result;
}

export function category(w: HealthWorkout) {
  return friendlyWorkoutLabel(w.activityType) || w.displayType || "Workout";
}
export function distribution(rows: HealthWorkout[]) {
  const map = new Map<string, { label: string; seconds: number; count: number }>();
  for (const w of rows) {
    const label = category(w);
    const item = map.get(label) ?? { label, seconds: 0, count: 0 };
    item.count++;
    if (Number.isFinite(w.durationSeconds) && w.durationSeconds > 0) item.seconds += w.durationSeconds;
    map.set(label, item);
  }
  return [...map.values()].sort((a, b) => b.seconds - a.seconds || a.label.localeCompare(b.label));
}
