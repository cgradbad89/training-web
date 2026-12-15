"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dumbbell, Footprints } from "lucide-react";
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

export function EventPill({ event, onClick, returnKey, statusLabel, compactLabel, roomyOnPhone = false }: {
  event: CalendarEvent;
  onClick: () => void;
  returnKey?: string;
  statusLabel?: string;
  compactLabel?: string;
  roomyOnPhone?: boolean;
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
  const sizing = roomyOnPhone
    ? "min-h-11 px-2 py-1.5 text-sm sm:min-h-11 sm:px-1.5 sm:py-1 sm:text-xs"
    : "px-1.5 py-0.5 text-xs";
  const labelClass = compactLabel ? "hidden truncate sm:block"
    : roomyOnPhone ? "min-w-0 [overflow-wrap:anywhere]" : "truncate";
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
      className={`flex w-full items-center gap-1 rounded text-left leading-tight ${sizing} ${eventPillClass(event)}`}
    >
      {!statusLabel && event.kind === "planned-running" && <RunStatusIcon status={event.status} size={12} />}
      {!statusLabel && workoutStatus && <RunStatusIcon status={workoutStatus} size={12} />}
      {event.kind === "actual-run" && <Footprints aria-label="Actual run" size={12} className={compactLabel ? "hidden shrink-0 sm:block" : "shrink-0"} />}
      {event.kind === "actual-workout" && <Dumbbell aria-label="Actual workout" size={12} className={compactLabel ? "hidden shrink-0 sm:block" : "shrink-0"} />}
      {compactLabel && <span className="w-full truncate text-center text-[10px] leading-tight sm:hidden">
        {compactLabel}<span className="block opacity-90">{compactStatus}</span>
      </span>}
      <span className={labelClass}>
        {actual && `${time} · `}{event.label}
        {event.kind === "planned-running" && event.distanceMiles != null && ` · ${event.distanceMiles.toFixed(1)} mi`}
        {statusLabel && <span className="block text-[10px] opacity-90">{statusLabel}</span>}
      </span>
    </button>
  );
}

interface WeekCalendarProps {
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
}

/** Local event construction stays planned-only unless explicitly opted in. */
export function WeekCalendar({
  plans, actualRuns, overrides, prebuiltEvents, includeActualOnly = false,
  onActualWorkoutClick, onRunDetailNavigate, onSessionNavigate, renderWeekActions, weekStart, onEventClick,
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

      <section aria-label="Training week">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-textPrimary">Training week</h2>
          <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline"
            href={`/plans?calendar=${toLocalIsoDate(monday)}`}>Open Calendar</Link>
        </div>
        <div className="grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-7">
          {days.map((day, i) => {
            const dayKey = toLocalIsoDate(day);
            const isToday = dayKey === todayKey;
            const dayEvents = builtEvents.filter((event) => toLocalIsoDate(event.date) === dayKey);
            return (
              <div key={dayKey}
                className={`grid min-w-0 grid-cols-[3.25rem_minmax(0,1fr)] gap-2 p-2 sm:flex sm:flex-col sm:gap-0 sm:p-0 ${isToday ? "bg-card/95" : "bg-card"}`}>
                <time dateTime={dayKey} aria-current={isToday ? "date" : undefined}
                  className="flex flex-col justify-center text-center sm:border-b sm:border-border sm:p-2">
                  <span className="text-xs font-semibold text-textSecondary">{DAY_HEADERS[i]}</span>
                  <span className={`mt-0.5 text-base font-bold sm:text-sm ${isToday ? "text-primary" : "text-textPrimary"}`}>{day.getDate()}</span>
                </time>
                <div className="flex min-w-0 flex-col justify-center gap-1 sm:min-h-[100px] sm:justify-start sm:p-2">
                  {dayEvents.map((event) => (
                    <EventPill key={calendarEventKey(event)} event={event}
                      onClick={() => handleClick(event)} roomyOnPhone />
                  ))}
                  {dayEvents.length === 0 && <span className="py-1 text-sm text-textSecondary sm:sr-only">No sessions</span>}
                </div>
              </div>
            );
          })}
        </div>
      </section>
      {renderWeekActions?.(builtEvents, handleClick)}
      {selected && (
        <RunActivityModal isOpen onClose={() => setSelected(null)} plannedEntry={selected.entry}
          matchedRun={selected.activity} status={selected.status} sessionDate={selected.date}
          onRunDetailNavigate={() => onRunDetailNavigate?.(selected.focusKey)} />
      )}
    </>
  );
}
