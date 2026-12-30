"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, ChevronRight, Dumbbell, Footprints } from "lucide-react";
import type { RunningPlan, WorkoutPlan, WorkoutCategory, PlannedRunEntry } from "@/types/plan";
import { isRunningPlan, isWorkoutPlan } from "@/types/plan";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { buildCalendarEvents, type CalendarEvent } from "@/utils/planCalendar";
import { weekStart as getWeekStart, weekEnd, toLocalIsoDate } from "@/utils/dates";
import type { RunEntryStatus } from "@/utils/planMatching";
import { RunActivityModal } from "@/components/runs/RunActivityModal";
import { RunStatusIcon } from "@/components/RunStatusIcon";
import { resolveCalendarWorkoutAssociations } from "@/utils/workoutPlanMatching";

const CATEGORY_PILL: Record<WorkoutCategory, string> = {
  strength: "bg-blue-600 text-white", orangetheory: "bg-orange-800 text-white",
  cycling: "bg-green-800 text-white", pilates: "bg-purple-700 text-white",
  yoga: "bg-teal-800 text-white", hiit: "bg-red-700 text-white",
};

export function calendarEventKey(event: CalendarEvent): string {
  return event.kind === "actual-run" || event.kind === "actual-workout"
    ? `${event.kind}-${event.activity.workoutId}`
    : `${event.kind}-${event.planId}-${event.entryId}`;
}

function eventPillClass(event: CalendarEvent): string {
  if (event.kind === "actual-run" || event.kind === "actual-workout") {
    return "bg-surface text-textPrimary border border-border";
  }
  if (event.kind === "planned-running") return "bg-blue-100 text-blue-800";
  return event.category ? CATEGORY_PILL[event.category] : "bg-gray-100 text-gray-600";
}

function addDays(date: Date, n: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + n);
  return result;
}

const DAY_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function EventPill({ event, onClick, returnKey, statusLabel, compactLabel, roomyOnPhone = false, statusUnavailable = false }: {
  event: CalendarEvent;
  onClick: () => void;
  returnKey?: string;
  statusLabel?: string;
  compactLabel?: string;
  roomyOnPhone?: boolean;
  statusUnavailable?: boolean;
}) {
  const actual = event.kind === "actual-run" || event.kind === "actual-workout";
  const time = actual ? event.activity.startDate.toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit",
  }) : null;
  const workoutStatus = event.kind === "planned-workout"
    ? event.completed
      ? "met"
      : toLocalIsoDate(event.date) < toLocalIsoDate(new Date())
        ? "missed"
        : "upcoming"
    : null;
  const compactStatus = statusLabel === "Additional activity" ? "Extra"
    : statusLabel === "Matched run" || statusLabel === "Matched workout" ? "Full"
    : statusLabel === "Partial match" ? "Part"
    : statusLabel === "Upcoming" ? "Plan" : statusLabel?.split(" · ")[0];
  const running = event.kind === "planned-running" || event.kind === "actual-run";
  const status = event.kind === "planned-running" ? (statusUnavailable ? null : event.status) : workoutStatus;
  const Icon = running ? Footprints : Dumbbell;
  // Compact pills switch on the calendar grid's own width (TW-03B-10), so 200 %
  // text on a tablet uses the compact codes instead of splitting words.
  const labelClass = compactLabel ? "hidden truncate @min-[34rem]:block"
    : statusLabel ? "min-w-0 whitespace-normal [overflow-wrap:anywhere]" : "truncate";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.currentTarget.focus({ preventScroll: true });
        onClick();
      }}
      data-activity-return={returnKey ?? calendarEventKey(event)}
      title={statusLabel ? `${event.label} · ${statusLabel}` : undefined}
      aria-label={compactLabel ? `${event.label}, ${statusLabel}` : undefined}
      className={roomyOnPhone
        ? "flex min-h-11 w-full flex-wrap items-center gap-2 rounded-lg p-1 text-left text-sm leading-tight hover:bg-primary/10 @min-[46rem]:flex-nowrap @min-[46rem]:flex-col @min-[46rem]:text-center @min-[46rem]:text-xs"
        : `flex w-full items-center gap-1 rounded px-1.5 py-0.5 text-left text-xs leading-tight ${eventPillClass(event)}`}
    >
      {roomyOnPhone ? (
        <>
          <span className={`relative grid size-8 shrink-0 place-items-center rounded-lg ${running ? "bg-primary/10 text-primary" : "bg-chart-secondary/10 text-chart-secondary"}`}>
            <Icon size={17} aria-label={actual ? (running ? "Actual run" : "Actual workout") : undefined} />
            {status && <span className="absolute -right-1 -bottom-1 rounded-full bg-card">
              <RunStatusIcon status={status} size={14} />
              <span className="sr-only">{status}</span>
            </span>}
          </span>
          <span className="min-w-0 flex-[1_1_6rem] font-semibold [overflow-wrap:anywhere] @min-[46rem]:w-full @min-[46rem]:flex-none">
            {actual && `${time} · `}{event.label}
            {actual && <span className="block text-xs font-normal text-textSecondary">Additional activity</span>}
          </span>
          {event.kind === "planned-running" && event.distanceMiles != null &&
            <span className="text-xs text-textSecondary">{event.distanceMiles.toFixed(1)} mi</span>}
        </>
      ) : (
        <>
          {!statusLabel && event.kind === "planned-running" && <RunStatusIcon status={event.status} size={12} />}
          {!statusLabel && workoutStatus && <RunStatusIcon status={workoutStatus} size={12} />}
          {event.kind === "actual-run" && <Footprints aria-label="Actual run" size={12} className={compactLabel ? "hidden shrink-0 @min-[34rem]:block" : "shrink-0"} />}
          {event.kind === "actual-workout" && <Dumbbell aria-label="Actual workout" size={12} className={compactLabel ? "hidden shrink-0 @min-[34rem]:block" : "shrink-0"} />}
          {compactLabel && <span className="w-full whitespace-nowrap text-center text-xs leading-tight @min-[34rem]:hidden">
            {compactLabel}<span className="block opacity-90">{compactStatus}</span>
          </span>}
          <span className={labelClass}>
            {actual && `${time} · `}{event.label}
            {event.kind === "planned-running" && event.distanceMiles != null && ` · ${event.distanceMiles.toFixed(1)} mi`}
            {statusLabel && <span className="block text-xs opacity-90">{statusLabel}</span>}
          </span>
        </>
      )}
    </button>
  );
}

interface WeekCalendarProps {
  planContext?: string;
  plans: (RunningPlan | WorkoutPlan)[];
  actualRuns: HealthWorkout[];
  overrides?: Record<string, WorkoutOverride>;
  prebuiltEvents?: CalendarEvent[];
  includeActualOnly?: boolean;
  onActualWorkoutClick?: (workout: HealthWorkout) => void;
  onRunDetailNavigate?: (focusKey?: string) => void;
  onSessionNavigate?: () => void;
  renderWeekActions?: (events: CalendarEvent[], openEvent: (event: CalendarEvent) => void) => React.ReactNode;
  weekStart?: Date;
  onEventClick?: (event: CalendarEvent) => void;
  /** Text for a day with no events. Change it when a source did not load. */
  emptyDayLabel?: string;
  /** Recorded runs did not load, so planned runs have no known result. */
  actualsUnavailable?: boolean;
}

/** Local event construction stays planned-only unless explicitly opted in. */
export function WeekCalendar({
  plans, actualRuns, overrides, planContext, prebuiltEvents, includeActualOnly = false,
  onActualWorkoutClick, onRunDetailNavigate, onSessionNavigate, renderWeekActions, weekStart, onEventClick,
  emptyDayLabel = "No sessions", actualsUnavailable = false,
}: WeekCalendarProps) {
  const router = useRouter();
  const [selected, setSelected] = useState<{
    entry: PlannedRunEntry; activity: HealthWorkout | null;
    status: RunEntryStatus; date: Date; focusKey: string;
  } | null>(null);
  const monday = useMemo(() => weekStart ?? getWeekStart(new Date()), [weekStart]);
  const builtEvents = useMemo(
    () => prebuiltEvents ?? buildCalendarEvents(plans, actualRuns, overrides, {
      includeActualOnly,
      actualWeek: includeActualOnly ? { start: monday, end: weekEnd(monday) } : undefined,
    }),
    [prebuiltEvents, plans, actualRuns, overrides, includeActualOnly, monday]
  );
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(monday, i)), [monday]);
  const todayKey = toLocalIsoDate(new Date());

  function handleClick(event: CalendarEvent) {
    if (onEventClick) return onEventClick(event);
    if (event.kind === "planned-workout") {
      if (includeActualOnly && event.completed && onActualWorkoutClick) {
        const recording = resolveCalendarWorkoutAssociations(plans.filter(isWorkoutPlan), actualRuns)
          .matchedByEntryId.get(event.entryId);
        if (recording) return onActualWorkoutClick(recording);
      }
      onSessionNavigate?.();
      router.push(`/workout/${event.planId}/${event.weekIndex}/${event.weekday}/${event.sessionIndex}`);
      return;
    }
    if (event.kind === "actual-run") {
      const focusKey = document.activeElement?.closest<HTMLElement>("[data-activity-return]")?.dataset.activityReturn
        ?? calendarEventKey(event);
      onRunDetailNavigate?.(focusKey);
      router.push(`/runs/${encodeURIComponent(event.activity.workoutId)}`);
      return;
    }
    if (event.kind === "actual-workout") {
      onActualWorkoutClick?.(event.activity);
      return;
    }
    const plan = plans.find((candidate) => candidate.id === event.planId);
    if (!plan || !isRunningPlan(plan)) return;
    const entry = plan.weeks.flatMap((week) => week.entries).find((candidate) => candidate.id === event.entryId);
    if (entry) {
      const focusKey = document.activeElement?.closest<HTMLElement>("[data-activity-return]")?.dataset.activityReturn
        ?? calendarEventKey(event);
      setSelected({ entry, activity: event.activity, status: event.status, date: event.date, focusKey });
    }
  }

  return (
    <>
      {renderWeekActions?.(builtEvents, handleClick)}
      <section aria-label="Training week" className="@container rounded-2xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h2 className="text-base font-semibold text-textPrimary">Training week</h2>
          <Link className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
            href={`/plans?calendar=${toLocalIsoDate(monday)}`}>
            <CalendarDays size={16} aria-hidden />Open Calendar<ChevronRight size={15} aria-hidden />
          </Link>
        </div>
        <div className="grid gap-1.5 @min-[46rem]:grid-cols-7">
          {days.map((day, i) => {
            const dayKey = toLocalIsoDate(day);
            const isToday = dayKey === todayKey;
            const dayEvents = builtEvents.filter((event) => toLocalIsoDate(event.date) === dayKey);
            return (
              <div key={dayKey}
                className={`grid min-w-0 grid-cols-1 @min-[16rem]:grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-2 rounded-xl border p-1.5 @min-[46rem]:flex @min-[46rem]:flex-col @min-[46rem]:py-3 ${isToday ? "border-primary bg-primary/5" : "border-transparent bg-surface"}`}>
                <time dateTime={dayKey} aria-current={isToday ? "date" : undefined}
                  className={`text-center text-xs font-medium ${isToday ? "text-primary" : "text-textSecondary"}`}>
                  {DAY_HEADERS[i]} <strong>{day.getDate()}</strong>
                </time>
                <div className="flex min-w-0 flex-col gap-1 @min-[46rem]:w-full">
                  {dayEvents.map((event) => (
                    <EventPill key={calendarEventKey(event)} event={event}
                      onClick={() => handleClick(event)} roomyOnPhone statusUnavailable={actualsUnavailable} />
                  ))}
                  {dayEvents.length === 0 && <span className="py-2 text-xs text-textSecondary @min-[46rem]:text-center">{emptyDayLabel}</span>}
                </div>
              </div>
            );
          })}
        </div>
        {planContext && <Link href={`/plans?calendar=${toLocalIsoDate(monday)}`}
          className="mt-3 block border-t border-border pt-3 text-sm font-medium text-primary hover:underline">{planContext} →</Link>}
      </section>
      {selected && (
        <RunActivityModal isOpen onClose={() => setSelected(null)} plannedEntry={selected.entry}
          matchedRun={selected.activity} status={selected.status} statusUnavailable={actualsUnavailable} sessionDate={selected.date}
          onRunDetailNavigate={() => onRunDetailNavigate?.(selected.focusKey)} />
      )}
    </>
  );
}
