import { toLocalIsoDate, weekStart } from "@/utils/dates";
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
