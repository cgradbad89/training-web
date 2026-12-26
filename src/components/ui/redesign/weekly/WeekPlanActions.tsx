import { ChevronRight } from "lucide-react";
import { ExpandablePrescription } from "../ExpandablePrescription";
import type { ReactNode } from "react";
import { formatWeekRange, toLocalIsoDate, weekEnd } from "@/utils/dates";
import { formatMiles, formatPace } from "@/utils/pace";
import { formatHrTarget, resolveHrTarget } from "@/utils/hrTarget";
import { WORKOUT_CATEGORY_LABELS, isExerciseItem, type RunningPlan, type WorkoutPlan } from "@/types/plan";
import type { CalendarEvent, PlannedRunningCalendarEvent, PlannedWorkoutCalendarEvent } from "@/utils/planCalendar";

type ScheduledEvent = PlannedRunningCalendarEvent | PlannedWorkoutCalendarEvent;

function sessionKey(event: ScheduledEvent): string {
  return `session:${event.planId}:${event.entryId}`;
}

function isScheduled(event: CalendarEvent): event is ScheduledEvent {
  return event.kind === "planned-running" || event.kind === "planned-workout";
}

function reviewStatus(event: ScheduledEvent, today: string, actualsUnavailable: boolean) {
  if (event.kind === "planned-running") {
    if (actualsUnavailable) return null;
    if (event.status === "partial") return "Partial";
    if (event.status === "missed") return "Missed";
  } else if (!event.completed && toLocalIsoDate(event.date) < today) {
    return "Missed";
  }
  return null;
}

function Prescription({ event, plan }: { event: ScheduledEvent; plan: RunningPlan | WorkoutPlan | undefined }) {
  if (event.kind === "planned-running") {
    if (!plan || plan.planType === "workout") return null;
    const entry = plan.weeks[event.weekIndex]?.entries.find((candidate) => candidate.id === event.entryId);
    if (!entry) return null;
    const pace = entry.paceTarget || (entry.targetPaceSecondsPerMile && entry.targetPaceSecondsPerMile > 0
      ? `${formatPace(entry.targetPaceSecondsPerMile)}/mi`
      : null);
    const target = resolveHrTarget(entry);
    return (
      <>
        <p className="text-sm text-textSecondary">
          {[entry.scheduledTime, `${formatMiles(entry.distanceMiles)} mi`, pace, target && `${formatHrTarget(target)} bpm`]
            .filter(Boolean).join(" · ")}
        </p>
        {entry.notes && <ExpandablePrescription text={entry.notes} label={event.label} />}
      </>
    );
  }
  if (plan?.planType !== "workout") return null;
  const entry = plan.weeks[event.weekIndex]?.entries.find((candidate) => candidate.id === event.entryId);
  if (!entry) return null;
  const exercises = entry.exercises?.filter(isExerciseItem);
  return (
    <>
      {entry.duration_mins != null && <p className="text-sm text-textSecondary">{entry.duration_mins} min</p>}
      {exercises && exercises.length > 0 && (
        <ExpandablePrescription text={exercises.map((exercise) => exercise.name).join(", ")} label={event.label + " exercises"} />
      )}
      {entry.notes && <ExpandablePrescription text={entry.notes} label={event.label} />}
    </>
  );
}

/** The calendar supplies the same events and detail opener used by its pills. */
export function WeekPlanActions({ events, plans, week, today, onOpen, recovery, actualsUnavailable = false }: {
  events: CalendarEvent[];
  plans: (RunningPlan | WorkoutPlan)[];
  week: Date;
  today: string;
  onOpen: (event: CalendarEvent) => void;
  recovery?: ReactNode;
  /** Recorded runs did not load: no run is called missed or counted as incomplete. */
  actualsUnavailable?: boolean;
}) {
  const from = toLocalIsoDate(week);
  const to = toLocalIsoDate(weekEnd(week));
  const schedule = events.filter(isScheduled)
    .filter((event) => {
      const day = toLocalIsoDate(event.date);
      return day >= from && day <= to;
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const next = schedule.find((event) => !event.completed && toLocalIsoDate(event.date) >= today);
  const nextDate = next && toLocalIsoDate(next.date);
  const nextDay = nextDate ? schedule.filter((event) => toLocalIsoDate(event.date) === nextDate) : [];
  const exceptions = schedule.flatMap((event) => {
    const status = reviewStatus(event, today, actualsUnavailable);
    return status ? [{ event, status }] : [];
  });
  const past = to < today;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-textPrimary">{past ? "Week review" : "Next session"}</h2>
          {next && <time dateTime={nextDate} className="rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold text-primary">
            {next.date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
          </time>}
        </div>
        {next ? (
          <ul className="mt-2 divide-y divide-border">
            {nextDay.map((event) => {
              const plan = plans.find((candidate) => candidate.id === event.planId);
              const weekNumber = plan?.weeks[event.weekIndex]?.weekNumber;
              const runType = event.kind === "planned-running" && plan && plan.planType !== "workout"
                ? plan.weeks[event.weekIndex]?.entries.find((entry) => entry.id === event.entryId)?.workoutType
                : undefined;
              const title = event.label === "Run" && runType
                ? `${runType.charAt(0).toUpperCase()}${runType.slice(1)} run` : event.label;
              return (
                <li key={sessionKey(event)} className="space-y-1 py-2 last:pb-0">
                  <button type="button" data-activity-return={sessionKey(event)}
                    onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onOpen(event); }}
                    className="flex min-h-10 w-full items-center justify-between gap-2 rounded text-left text-lg font-semibold text-textPrimary hover:text-primary">
                    {title}
                    <span className="sr-only">Open {event.kind === "planned-running" ? "run" : "workout"} session</span>
                    <ChevronRight className="size-5 shrink-0 text-primary" aria-hidden />
                  </button>
                  <p className="text-xs text-textSecondary">
                    {event.kind === "planned-running" ? "Run" : event.category ? WORKOUT_CATEGORY_LABELS[event.category] : "Workout"} · {event.planName}
                    {weekNumber != null && ` · Week ${weekNumber}`}{event.completed ? " · Completed" : ""}
                  </p>
                  <Prescription event={event} plan={plan} />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-textSecondary">
            {schedule.length === 0 ? "No sessions planned this week." : past && actualsUnavailable && schedule.some((event) => event.kind === "planned-running")
              ? "Completion is not shown because recorded runs could not be loaded." : past
              ? `${formatWeekRange(week)} · ${schedule.filter((event) => event.completed).length} of ${schedule.length} sessions completed.`
              : "No remaining sessions this week."}
          </p>
        )}
        {exceptions.length > 0 && (
          <details data-week-review className="mt-3 border-t border-border pt-2">
            <summary className="cursor-pointer py-1 text-sm font-semibold text-primary">Sessions to review ({exceptions.length})</summary>
            <ul className="divide-y divide-border">
              {exceptions.map(({ event, status }) => (
                <li key={sessionKey(event)}>
                  <button type="button" data-activity-return={`review:${sessionKey(event)}`}
                    onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onOpen(event); }}
                    className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-2 rounded text-left text-sm text-primary hover:underline">
                    {event.label}
                    <span className="text-xs text-textSecondary">
                      {event.date.toLocaleDateString("en-US", { weekday: "short" })} · {status}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {recovery}
    </div>
  );
}
