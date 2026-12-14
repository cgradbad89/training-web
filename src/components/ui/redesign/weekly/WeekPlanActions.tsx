import type { ReactNode } from "react";
import { formatWeekRange, toLocalIsoDate, weekEnd } from "@/utils/dates";
import { formatMiles, formatPace } from "@/utils/pace";
import { formatHrTarget, resolveHrTarget } from "@/utils/hrTarget";
import { isExerciseItem, type RunningPlan, type WorkoutPlan } from "@/types/plan";
import type { CalendarEvent, PlannedRunningCalendarEvent, PlannedWorkoutCalendarEvent } from "@/utils/planCalendar";

type ScheduledEvent = PlannedRunningCalendarEvent | PlannedWorkoutCalendarEvent;

function sessionKey(event: ScheduledEvent): string {
  return `session:${event.planId}:${event.entryId}`;
}

function isScheduled(event: CalendarEvent): event is ScheduledEvent {
  return event.kind === "planned-running" || event.kind === "planned-workout";
}

function reviewStatus(event: ScheduledEvent, today: string) {
  if (event.kind === "planned-running") {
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
          {[entry.scheduledTime, `${formatMiles(entry.distanceMiles)} mi`, pace, target && formatHrTarget(target)]
            .filter(Boolean).join(" · ")}
        </p>
        {entry.notes && <p className="whitespace-pre-line break-words text-sm text-textPrimary">{entry.notes}</p>}
      </>
    );
  }
  if (plan?.planType !== "workout") return null;
  const entry = plan.weeks[event.weekIndex]?.entries.find((candidate) => candidate.id === event.entryId);
  if (!entry) return null;
  const exercises = entry.exercises?.filter(isExerciseItem);
  return (
    <>
      {entry.duration_mins && <p className="text-sm text-textSecondary">{entry.duration_mins} min</p>}
      {exercises && exercises.length > 0 && (
        <p className="text-sm text-textSecondary">{exercises.map((exercise) => exercise.name).join(", ")}</p>
      )}
      {entry.notes && <p className="whitespace-pre-line break-words text-sm text-textPrimary">{entry.notes}</p>}
    </>
  );
}

/** The calendar supplies the same events and detail opener used by its pills. */
export function WeekPlanActions({ events, plans, week, today, onOpen, recovery }: {
  events: CalendarEvent[];
  plans: (RunningPlan | WorkoutPlan)[];
  week: Date;
  today: string;
  onOpen: (event: CalendarEvent) => void;
  recovery?: ReactNode;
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
    const status = reviewStatus(event, today);
    return status ? [{ event, status }] : [];
  });
  const past = to < today;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="min-w-0 rounded-2xl border border-border bg-card p-5 shadow-sm">
        <h2 className="text-base font-semibold text-textPrimary">{past ? "Week review" : "Next session"}</h2>
        {next ? (
          <>
            <p className="mt-1 text-sm text-textSecondary">
              {next.date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}
            </p>
            <ul className="mt-3 divide-y divide-border">
              {nextDay.map((event) => (
                <li key={sessionKey(event)} className="space-y-1 py-3">
                  <button type="button" data-activity-return={sessionKey(event)} onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onOpen(event); }}
                    className="rounded text-left font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4">
                    {event.label}
                  </button>
                  <p className="text-xs text-textSecondary">{event.planName}{event.completed ? " · Completed" : ""}</p>
                  <Prescription event={event} plan={plans.find((plan) => plan.id === event.planId)} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-2 text-sm text-textSecondary">
            {schedule.length === 0 ? "No sessions planned this week." : past
              ? `${formatWeekRange(week)} · ${schedule.filter((event) => event.completed).length} of ${schedule.length} sessions completed.`
              : "No remaining sessions this week."}
          </p>
        )}
      </div>
      {recovery}
      <div className={`min-w-0 rounded-2xl border border-border bg-card p-5 shadow-sm ${recovery ? "lg:col-span-2" : ""}`}>
        <h2 className="text-base font-semibold text-textPrimary">Sessions to review</h2>
        {exceptions.length === 0 ? (
          <p className="mt-2 text-sm text-textSecondary">No missed or partial sessions this week.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {exceptions.map(({ event, status }) => (
              <li key={sessionKey(event)} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <button type="button" data-activity-return={`review:${sessionKey(event)}`} onClick={(e) => { e.currentTarget.focus({ preventScroll: true }); onOpen(event); }}
                  className="rounded text-left text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-4">
                  {event.label}
                </button>
                <span className="text-sm text-textSecondary">
                  {event.date.toLocaleDateString("en-US", { weekday: "short" })} · {status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
