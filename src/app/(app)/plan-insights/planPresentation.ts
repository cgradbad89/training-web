import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan, PlannedRunEntry } from "@/types/plan";
import { formatHrTarget, resolveHrTarget } from "@/utils/hrTarget";
import { formatPace } from "@/utils/pace";
import { toLocalIsoDate } from "@/utils/dates";
import {
  type ActualVsPlannedWeek,
  type ActualVsPlannedRow,
  distanceDelta,
  paceDelta,
} from "@/utils/planActualTable";
import { weekHitsMileageTarget, type PlanAdherenceResult } from "@/utils/planAdherence";
import { isPlanWeekWithinReport } from "@/utils/reporting/planInsightSessions";

export type Remember = (key: string) => void;
export const shortDate = (date: Date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
export const miles = (n: number) => Number(n.toFixed(2)) + " mi";
export function prescription(row: ActualVsPlannedRow, entry?: PlannedRunEntry) {
  const target = entry && resolveHrTarget(entry);
  return [
    row.plannedDistanceMiles != null && miles(row.plannedDistanceMiles),
    row.plannedPaceSecPerMile != null ? formatPace(row.plannedPaceSecPerMile) + " /mi" : entry?.paceTarget,
    target && formatHrTarget(target) + " bpm",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function reportSchedule(weeks: ActualVsPlannedWeek[], today: Date, raceEnd: Date | null) {
  const scheduled = weeks
    .flatMap((w) => w.rows)
    .filter((r) => r.status !== "rest" && (!raceEnd || r.date <= raceEnd));
  const matched = scheduled.filter((r) => r.workoutId);
  const remaining = scheduled.filter((r) => r.status === "upcoming" && !r.conflictingEntryId && r.date >= today);
  const elapsed = scheduled.filter((r) => r.date < today || r.workoutId);
  const missed = scheduled.filter((r) => r.status === "missed" && !r.conflictingEntryId);
  const distance = (rows: ActualVsPlannedRow[]) =>
    rows.reduce((total, r) => total + (r.plannedDistanceMiles ?? 0), 0);
  return { scheduled, matched, remaining, elapsed, missed, distance };
}

// Only extend the schedule. Never feed unobserved weeks into elapsed adherence.
export function mileageSeries(
  weeks: ActualVsPlannedWeek[],
  adherence: PlanAdherenceResult,
  today: Date,
  raceEnd: Date | null,
  allowed: boolean,
) {
  return weeks.map((w, i) => {
    const value = adherence.weeks[i];
    const planned = value?.plannedMiles ?? w.plannedDistanceTotal;
    const actual =
      allowed && value && Number.isFinite(value.actualMiles) && isPlanWeekWithinReport(w, today, raceEnd)
        ? value.actualMiles
        : null;
    const state =
      raceEnd && w.end > raceEnd
        ? w.start > raceEnd
          ? "Outside race report"
          : "Race cutoff · partial"
        : w.start > today
          ? "Scheduled"
          : w.end >= today
            ? "Partial"
            : actual === null
              ? "Unavailable"
              : planned <= 0
                ? "No target"
                : weekHitsMileageTarget(actual, planned)
                  ? "Target met"
                  : "Below target";
    return {
      weekNumber: value?.weekNumber ?? Number(w.weekLabel.slice(5)),
      planned,
      actual,
      state,
      range: w.dateRangeLabel,
      start: w.start,
      end: w.end,
      weekIndex: w.weekIndex,
    };
  });
}
export type MileagePoint = ReturnType<typeof mileageSeries>[number];

export function pairValues(planned: number | null, actual: number | null, pace: boolean, showDelta: boolean) {
  const diff = showDelta ? (pace ? paceDelta : distanceDelta)(planned, actual) : null;
  const basic = (n: number) => (pace ? formatPace(n) : n.toFixed(1));
  const needsPrecision =
    diff && diff.tone !== "neutral" && planned != null && actual != null && basic(planned) === basic(actual);
  const format = (value: number | null) => {
    if (value == null || !Number.isFinite(value)) return "—";
    if (!needsPrecision) return basic(value);
    if (!pace) return value.toFixed(2);
    const tenths = Math.round(value * 10);
    return (
      Math.floor(tenths / 600) +
      ":" +
      String(Math.floor((tenths % 600) / 10)).padStart(2, "0") +
      "." +
      (tenths % 10)
    );
  };
  return {
    pair: format(planned) + " / " + format(actual),
    tone: diff?.tone,
    label: diff?.label,
    direction: pace && diff && diff.tone !== "neutral" ? (diff.value < 0 ? "faster" : "slower") : null,
  };
}

export function purposeMap(plan: RunningPlan | null, weeks: ActualVsPlannedWeek[]) {
  const purposes = new Map<string, string>();
  weeks.forEach((w) =>
    w.rows.forEach((r, i) => {
      if (!r.workoutId) return;
      const entry = plan?.weeks[w.weekIndex]?.entries[i];
      const purpose = r.longRun ? "Long run" : entry?.workoutType;
      if (purpose) purposes.set(r.workoutId, purpose.charAt(0).toUpperCase() + purpose.slice(1));
    }),
  );
  return purposes;
}

export function extraRuns(point: MileagePoint, runs: HealthWorkout[], assigned: Set<string>) {
  const first = toLocalIsoDate(point.start),
    last = toLocalIsoDate(point.end);
  return runs.filter(
    (run) =>
      !assigned.has(run.workoutId) &&
      toLocalIsoDate(run.startDate) >= first &&
      toLocalIsoDate(run.startDate) <= last,
  );
}
