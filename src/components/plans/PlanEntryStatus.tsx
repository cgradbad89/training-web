/**
 * Text status labels for planned entries (TW-03B-08).
 *
 * Presentation only: every label is derived from status the existing domain
 * code already computed (`statusForRunEntry` for runs, the stored completion
 * fields for workout sessions). Nothing here matches recordings or does date
 * arithmetic beyond comparing an entry's local calendar day with today, so a
 * pending or future session is never presented as missed.
 */

import type { Plan } from "@/types/plan";
import { planWeekIndexFor, type RunEntryStatus } from "@/utils/planMatching";
import { derivePlanEndDate } from "@/utils/planDateEdit";

export type PlanDisplayStatus =
  | "full"
  | "partial"
  | "missed"
  | "pending"
  | "upcoming"
  | "rest"
  | "additional"
  | "matched-workout"
  | "owner-complete"
  | "unavailable";

export const PLAN_STATUS_LABEL: Record<PlanDisplayStatus, string> = {
  full: "Full match",
  partial: "Partial match",
  missed: "Missed",
  pending: "Pending",
  upcoming: "Upcoming",
  rest: "Rest",
  additional: "Additional activity",
  "matched-workout": "Matched workout",
  "owner-complete": "Marked complete",
  unavailable: "Recordings unavailable",
};

const TONE: Record<PlanDisplayStatus, string> = {
  full: "border-success/30 bg-success/10 text-success",
  "matched-workout": "border-success/30 bg-success/10 text-success",
  "owner-complete": "border-success/30 bg-card text-success",
  partial: "border-warning/30 bg-warning/10 text-warning",
  missed: "border-danger/30 bg-danger/10 text-danger",
  pending: "border-primary/30 bg-primary/10 text-primary",
  upcoming: "border-border bg-surface text-textSecondary",
  rest: "border-border bg-surface text-textSecondary",
  additional: "border-primary/30 bg-card text-primary",
  unavailable: "border-border bg-surface text-textSecondary",
};

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function beforeToday(date: Date, now: Date): boolean {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return date < start;
}

/** Maps the canonical four-state run status to its display label. */
export function runDisplayStatus(
  status: RunEntryStatus,
  date: Date,
  now: Date,
  recordingsReady = true
): PlanDisplayStatus {
  if (status === "met") return "full";
  if (status === "partial") return "partial";
  if (sameLocalDay(date, now)) return "pending";
  // Only a day that has fully passed can be missed; a future entry stays
  // upcoming even if a caller hands over a stale "missed" status.
  if (status === "missed" && beforeToday(date, now)) return recordingsReady ? "missed" : "unavailable";
  return "upcoming";
}

/**
 * Workout sessions keep owner-entered completion separate from wearable
 * evidence: a stored completion with a linked recording is a matched workout,
 * a stored completion without one is the owner's own mark. Sets are never
 * inferred from a recording.
 */
export function workoutDisplayStatus(
  entry: { completed?: boolean; matchedWorkoutId?: string },
  hasRecording: boolean,
  date: Date,
  now: Date,
  recordingsReady = true
): PlanDisplayStatus {
  if (entry.completed) return entry.matchedWorkoutId && hasRecording ? "matched-workout" : "owner-complete";
  if (sameLocalDay(date, now)) return "pending";
  if (beforeToday(date, now)) return recordingsReady ? "missed" : "unavailable";
  return "upcoming";
}

export function PlanStatusBadge({ status, className = "" }: { status: PlanDisplayStatus; className?: string }) {
  return (
    <span data-plan-status={status}
      className={`inline-flex max-w-full shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-semibold leading-5 ${TONE[status]} ${className}`}>
      {PLAN_STATUS_LABEL[status]}
    </span>
  );
}

/**
 * Compact plan span for detail headers, e.g. "Oct 19, 2026 – Jan 24, 2027 ·
 * 14 weeks · Week 9 of 14". End date and week index come from the canonical
 * plan date helpers; nothing is recalculated here.
 */
export function planSpanLabel(plan: Plan, now: Date = new Date()): string {
  const count = plan.weeks.length;
  const end = derivePlanEndDate(plan);
  const sameYear = plan.startDate.slice(0, 4) === end.slice(0, 4);
  const format = (iso: string, year: boolean) => new Date(iso + "T00:00:00")
    .toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" as const } : {}) });
  const index = planWeekIndexFor(plan.startDate, now);
  const current = plan.status === "active" && index >= 0 && index < count
    ? ` · Week ${plan.weeks[index]?.weekNumber ?? index + 1} of ${count}` : "";
  return `${format(plan.startDate, !sameYear)} – ${format(end, true)} · ${count} ${count === 1 ? "week" : "weeks"}${current}`;
}
