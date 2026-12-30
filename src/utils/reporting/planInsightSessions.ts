import { toLocalIsoDate, weekStart } from "@/utils/dates";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan } from "@/types/plan";
import type { PlanMatch } from "@/utils/planMatching";
import { formatHrActualLabel } from "@/utils/hrTarget";
import type { ActualVsPlannedRow, ActualVsPlannedWeek } from "@/utils/planActualTable";

export interface InsightSession {
  row: ActualVsPlannedRow;
  weekIndex: number;
  reasons: string[];
}

export function insightSessionKey(weekIndex: number, row: ActualVsPlannedRow) {
  return `plan-session:${weekIndex}:${row.key}`;
}

export function reviewPlanSessions(
  weeks: ActualVsPlannedWeek[],
  asOf: Date,
  raceEnd: Date | null,
  completeHistory: boolean,
) {
  const today = toLocalIsoDate(asOf);
  const monday = toLocalIsoDate(weekStart(asOf));
  const current: InsightSession[] = [];
  const earlier: InsightSession[] = [];
  const pending: InsightSession[] = [];
  const upcomingLongRuns: InsightSession[] = [];
  for (const week of weeks) {
    for (const row of week.rows) {
      if (row.status === "rest" || row.conflictingEntryId || (raceEnd && row.date > raceEnd)) continue;
      const date = toLocalIsoDate(row.date);
      const session: InsightSession = { row, weekIndex: week.weekIndex, reasons: [] };
      if (date > today) {
        if (row.longRun && row.status === "upcoming") upcomingLongRuns.push(session);
        continue;
      }
      if (date === today && row.status === "upcoming") {
        pending.push(session);
        continue;
      }
      if (row.status === "partial") session.reasons.push("Partial match");
      if (row.status === "missed" && completeHistory) session.reasons.push("Missed");
      if (row.plannedPaceSecPerMile != null && row.actualPaceSecPerMile != null &&
          Number.isFinite(row.plannedPaceSecPerMile) && row.actualPaceSecPerMile > row.plannedPaceSecPerMile) {
        session.reasons.push("Slower than target pace");
      }
      if (row.hrResult?.status === "over" || row.hrResult?.status === "under-range") {
        const label = formatHrActualLabel(row.hrResult);
        if (label) session.reasons.push(`${label} bpm`);
      }
      if (session.reasons.length > 0) (date >= monday ? current : earlier).push(session);
    }
  }
  earlier.sort((a, b) => b.row.date.getTime() - a.row.date.getTime());
  return { current, earlier, pending, upcomingLongRuns };
}


/** An adjacent-week match is safe when the report actually shows that
 * assignment. A cutoff can hide the session or exclude its recording. */
export function hasUnsafePlanMileageMembership(
  plan: RunningPlan,
  runs: HealthWorkout[],
  weeks: ActualVsPlannedWeek[],
  matches: ReadonlyMap<string, PlanMatch | null>,
  raceEnd: Date | null = null,
): boolean {
  if (new Set(runs.map((run) => run.workoutId)).size !== runs.length) return true;

  const claimed = new Set<string>();
  const weekNumbers = new Set<number>();
  return plan.weeks.some((week, index) => {
    if (weekNumbers.has(week.weekNumber)) return true;
    weekNumbers.add(week.weekNumber);
    const period = weeks[index];
    if (!period || !Number.isFinite(period.start.getTime()) || !Number.isFinite(period.end.getTime())) return true;
    const { start, end } = period;
    const first = toLocalIsoDate(start);
    const last = toLocalIsoDate(end);
    return week.entries.some((entry, rowIndex) => {
      if (entry.runType === "rest") return false;
      const match = matches.get(entry.id);
      if (!match) return false;
      const id = match.activity.workoutId;
      const date = toLocalIsoDate(match.activity.startDate);
      if (claimed.has(id)) return true;
      if (date < first || date > last) {
        const row = period.rows[rowIndex];
        if (row?.workoutId !== id || row.conflictingEntryId ||
            toLocalIsoDate(row.date) < first || toLocalIsoDate(row.date) > last ||
            (raceEnd && date > toLocalIsoDate(raceEnd))) return true;
      }
      claimed.add(id);
      return false;
    });
  });
}

export function isPlanWeekWithinReport(
  week: Pick<ActualVsPlannedWeek, "start" | "end">,
  today: Date,
  raceEnd: Date | null,
): boolean {
  return week.start <= today && (raceEnd === null || week.end <= raceEnd);
}
