"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Flag } from "lucide-react";
import { isRunningPlan, type RunningPlan, type WorkoutPlan, type PlannedRunEntry } from "@/types/plan";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { Race } from "@/types/race";
import type { WorkoutOverride } from "@/types/workoutOverride";
import type { PlannedRunningCalendarEvent } from "@/utils/planCalendar";
import { parseLocalDate, weekStart, toLocalIsoDate } from "@/utils/dates";
import { activityReturnPosition } from "@/utils/reporting/activityWeek";
import {
  rememberActivityReportReturn,
  restoreActivityReportPosition,
  type ActivityReportPosition,
} from "@/utils/reporting/activityReportReturn";
import {
  CALENDAR_CATEGORIES,
  calendarStatusLabel,
  trainingCalendarItems,
  type CalendarCategory,
  type CalendarItem,
  type CalendarReturn,
  type CalendarReturnScope,
} from "@/utils/reporting/trainingCalendar";
import { EventPill, calendarEventKey } from "@/components/WeekCalendar";
import { RunActivityModal } from "@/components/runs/RunActivityModal";
import { WorkoutDetailModal } from "@/components/WorkoutDetailModal";
import { CalendarDayDetailModal } from "@/components/CalendarDayDetailModal";

const NO_WORKOUTS: HealthWorkout[] = [];
const NO_RACES: Race[] = [];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const COMPACT_CATEGORY: Record<Exclude<CalendarCategory, "all">, string> = {
  running: "Run", strength: "Lift", orangetheory: "OTF", cycling: "Ride",
  pilates: "Pil.", yoga: "Yoga", hiit: "HIIT", other: "Other", race: "Race",
};

function addDays(date: Date, n: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

function itemKey(item: CalendarItem) {
  return item.kind === "race" ? `race:${item.race.id}` : calendarEventKey(item.event);
}

function itemFocusKey(item: CalendarItem, inDay: boolean) {
  return `calendar-${inDay ? "day" : "grid"}:${itemKey(item)}`;
}

type LocalDetail =
  | { kind: "workout"; activity: HealthWorkout }
  | { kind: "run"; event: PlannedRunningCalendarEvent; entry: PlannedRunEntry; origin: string };

interface CalendarViewProps {
  plans: (RunningPlan | WorkoutPlan)[];
  actualWorkouts?: HealthWorkout[];
  races?: Race[];
  recordings?: "ready" | "loading" | "error";
  pending?: boolean;
  racesUnavailable?: boolean;
  onOpenPlan?: (planId: string, weekIndex: number, origin: CalendarReturn) => void;
  initialAnchor?: Date;
  initialReturn?: CalendarReturn;
  userId: string | null;
  overrides: Record<string, WorkoutOverride>;
  maxHr: number;
  restingHr: number;
  onWorkoutExcludeChange: (workoutId: string, persisted: WorkoutOverride | null) => void;
}

export function CalendarView({
  plans, actualWorkouts = NO_WORKOUTS, races = NO_RACES, recordings = "ready",
  pending = false, racesUnavailable = false, initialAnchor, initialReturn, userId, overrides, maxHr, restingHr,
  onWorkoutExcludeChange, onOpenPlan,
}: CalendarViewProps) {
  const router = useRouter();
  const [view, setView] = useState<CalendarReturnScope["view"]>(initialReturn?.scope.view ?? "week");
  const [anchor, setAnchor] = useState(() => initialReturn ? parseLocalDate(initialReturn.scope.anchor) : initialAnchor ?? new Date());
  const [category, setCategory] = useState<CalendarCategory>(initialReturn?.scope.category ?? "all");
  const [day, setDay] = useState(initialReturn?.scope.day);
  const [dayTrigger, setDayTrigger] = useState(() => initialReturn?.scope.dayTrigger);
  const [detail, setDetail] = useState<LocalDetail | null>(null);
  const [returnPosition, setReturnPosition] = useState<ActivityReportPosition | undefined>(() =>
    initialReturn && {
      ...initialReturn.position,
      panelScrollTop: initialReturn.position.panelScrollTop ?? initialReturn.scope.dayScrollTop,
    });
  const heading = useRef<HTMLHeadingElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const pendingGridScroll = useRef(initialReturn?.scope.gridScrollTop);
  const dayPanel = useRef<HTMLDivElement>(null);

  const events = useMemo(() => trainingCalendarItems(plans, actualWorkouts, races), [plans, actualWorkouts, races]);
  const byDay = useMemo(() => {
    const groups = new Map<string, CalendarItem[]>();
    for (const item of events) {
      if (category !== "all" && item.category !== category) continue;
      const date = toLocalIsoDate(item.date);
      const bucket = groups.get(date) ?? [];
      bucket.push(item);
      groups.set(date, bucket);
    }
    return groups;
  }, [events, category]);

  const month = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const first = weekStart(view === "week" ? anchor : month);
  const monthDays = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
  const cellCount = view === "week" ? 7 : Math.ceil(((month.getDay() + 6) % 7 + monthDays) / 7) * 7;
  const today = toLocalIsoDate(new Date());
  const canRestore = !pending && recordings !== "loading";
  const last = addDays(first, 6);
  const dayLabel = (date: Date) => date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const periodLabel = view === "week"
    ? `${dayLabel(first)} – ${dayLabel(last)}, ${last.getFullYear()}`
    : month.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  // An empty grid can clamp the saved offset while its rows are still loading.
  // Restore its layout before the day dialog restores the inner row and focus.
  useLayoutEffect(() => {
    if (!canRestore || !grid.current || pendingGridScroll.current === undefined) return;
    const scrollTop = pendingGridScroll.current;
    pendingGridScroll.current = undefined;
    grid.current.scrollTop = scrollTop;
  }, [canRestore]);
  useEffect(() => {
    if (canRestore && returnPosition && !day && !detail) {
      restoreActivityReportPosition(returnPosition, heading.current);
    }
  }, [canRestore, returnPosition, day, detail]);

  function positionAt(focusKey: string): ActivityReportPosition {
    return { ...activityReturnPosition(), focusKey, panelScrollTop: (day ? dayPanel : grid).current?.scrollTop };
  }

  function currentScope(): CalendarReturnScope {
    return {
      view, anchor: toLocalIsoDate(anchor), category, day, dayTrigger,
      gridScrollTop: grid.current?.scrollTop,
      dayScrollTop: day ? dayPanel.current?.scrollTop ?? returnPosition?.panelScrollTop : undefined,
    };
  }

  function remember(focusKey: string) {
    rememberActivityReportReturn(userId, currentScope(), focusKey, (day ? dayPanel : grid).current);
  }

  function navigate(href: string, focusKey: string) {
    remember(focusKey);
    router.push(href);
  }

  function clearPendingReturn() {
    pendingGridScroll.current = undefined;
    setReturnPosition(undefined);
  }

  function clearPendingReturnOnScroll() {
    if (!canRestore && !day && returnPosition) clearPendingReturn();
  }

  function changePeriod(offset: number) {
    clearPendingReturn();
    setAnchor(view === "week" ? addDays(anchor, 7 * offset)
      : new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1));
  }

  function openDay(date: string, trigger: string) {
    clearPendingReturn();
    setDayTrigger(trigger);
    setAnchor(parseLocalDate(date));
    setDay(date);
  }

  function closeDay() {
    pendingGridScroll.current = undefined;
    setReturnPosition({
      ...positionAt(dayTrigger ?? `calendar-date:${day}`),
      panelScrollTop: grid.current?.scrollTop,
    });
    setDay(undefined);
  }

  function openRecording(activity: HealthWorkout, origin: string) {
    pendingGridScroll.current = undefined;
    setReturnPosition(positionAt(origin));
    setDetail({ kind: "workout", activity });
  }

  function openItem(item: CalendarItem, origin: string) {
    if (item.kind === "race") {
      navigate(`/races#race-${encodeURIComponent(item.race.id)}`, origin);
      return;
    }
    const event = item.event;
    if (event.kind === "actual-run") {
      navigate(`/runs/${encodeURIComponent(event.activity.workoutId)}`, origin);
    } else if (event.kind === "actual-workout") {
      openRecording(event.activity, origin);
    } else if (event.kind === "planned-workout") {
      navigate(`/workout/${encodeURIComponent(event.planId)}/${event.weekIndex}/${event.weekday}/${event.sessionIndex}?entry=${encodeURIComponent(event.entryId)}`, origin);
    } else {
      const plan = plans.find((candidate) => candidate.id === event.planId);
      const entry = plan && isRunningPlan(plan)
        ? plan.weeks.flatMap((week) => week.entries).find((candidate) =>
          candidate.id === event.entryId && candidate.weekIndex === event.weekIndex && candidate.weekday === event.weekday)
        : undefined;
      if (!entry) return;
      pendingGridScroll.current = undefined;
      setReturnPosition(positionAt(origin));
      setDetail({ kind: "run", event, entry, origin });
    }
  }

  function renderItem(item: CalendarItem, inDay: boolean) {
    const key = itemFocusKey(item, inDay);
    if (item.kind === "race") {
      return (
        <button key={key} type="button" data-activity-return={key} title={item.race.name}
          aria-label={`Race: ${item.race.name}`} onClick={() => openItem(item, key)}
          className="w-full rounded bg-warning/10 px-1 py-1 text-left text-xs font-medium text-textPrimary">
          <Flag size={10} aria-hidden="true" className="mr-0.5 inline" />
          {inDay ? item.race.name : <><span className="sm:hidden">Race</span><span className="hidden sm:inline">{item.race.name}</span></>}
        </button>
      );
    }
    const event = item.event;
    const status = calendarStatusLabel(event, today, recordings !== "ready");
    const planned = event.kind === "planned-workout" || event.kind === "planned-running";
    const associatedWorkout = event.kind === "planned-workout" ? event.activity : undefined;
    return (
      <div key={key} className="min-w-0">
        <EventPill event={event} returnKey={key} onClick={() => openItem(item, key)}
          statusLabel={status}
          compactLabel={inDay ? undefined : COMPACT_CATEGORY[item.category]} />
        {inDay && planned && onOpenPlan && (
          <button type="button" data-activity-return={`${key}:plan`}
            onClick={() => onOpenPlan(event.planId, event.weekIndex, {
              scope: currentScope(), position: positionAt(`${key}:plan`),
            })}
            className="px-2 py-1 text-xs font-medium text-primary hover:underline">
            View {event.planName}
          </button>
        )}
        {inDay && associatedWorkout && (
          <button type="button" data-activity-return={`${key}:recording`}
            onClick={() => openRecording(associatedWorkout, `${key}:recording`)}
            className="px-2 py-1 text-xs font-medium text-primary hover:underline">
            View recording
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <section aria-labelledby="training-calendar" className="flex min-h-0 flex-1 flex-col gap-3 bg-card p-3 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 ref={heading} id="training-calendar" tabIndex={-1} className="text-base font-semibold text-textPrimary">Training Calendar</h2>
          <div className="flex gap-1 rounded-lg border border-border p-1" aria-label="Calendar view">
            {(["week", "month"] as const).map((choice) => (
              <button key={choice} type="button" aria-pressed={view === choice} onClick={() => {
                if (choice === view) return;
                clearPendingReturn();
                setView(choice);
              }} className={`rounded-md px-2.5 py-1 text-sm capitalize ${view === choice ? "bg-primary/10 text-primary" : "text-textSecondary"}`}>
                {choice}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-border">
            <button type="button" aria-label="Previous calendar period" onClick={() => changePeriod(-1)} className="grid min-h-11 min-w-11 place-items-center text-textSecondary">
              <ChevronLeft size={16} />
            </button>
            <span className="text-center text-xs font-medium text-textPrimary sm:text-sm" aria-live="polite">{periodLabel}</span>
            <button type="button" aria-label="Next calendar period" onClick={() => changePeriod(1)} className="grid min-h-11 min-w-11 place-items-center text-textSecondary">
              <ChevronRight size={16} />
            </button>
          </div>
          <label className="text-xs text-textSecondary">
            <span className="sr-only">Calendar category</span>
            <select value={category} onChange={(event) => {
              clearPendingReturn();
              setCategory(event.currentTarget.value as CalendarCategory);
            }} className="rounded-lg border border-border bg-card px-2 py-1.5 text-textPrimary">
              {Object.entries(CALENDAR_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        {recordings === "loading" && <p role="status" className="text-xs text-textSecondary">Loading workout recordings…</p>}
        {recordings === "error" && <p role="status" className="text-xs text-textSecondary">Workout recordings or corrections could not be loaded.</p>}
        {racesUnavailable && <p role="status" className="text-xs text-textSecondary">Race dates could not be loaded.</p>}
        <p aria-label="Calendar key" className="text-xs text-textSecondary">
          Plan · upcoming &nbsp; Full · matched &nbsp; Part · partial match &nbsp; Extra · additional activity
        </p>
        <div ref={grid} data-activity-report-scroll
          onWheel={clearPendingReturnOnScroll} onTouchMove={clearPendingReturnOnScroll}
          className="min-h-0 overflow-y-auto rounded-xl border border-border p-1.5 sm:p-3">
          <div className="grid grid-cols-7 gap-1 sm:gap-2">
            {DAYS.map((label) => <div key={label} className="py-1 text-center text-[10px] font-medium text-textSecondary">{label}</div>)}
            {Array.from({ length: cellCount }, (_, index) => {
              const date = addDays(first, index);
              const key = toLocalIsoDate(date);
              const dateLabel = date.toLocaleDateString("en-US", { dateStyle: "full" });
              const items = byDay.get(key) ?? [];
              const remaining = view === "month" ? items.length - 3 : 0;
              const dayKey = `calendar-date:${key}`;
              const moreKey = `calendar-more:${key}`;
              const inPeriod = view === "week" || date.getMonth() === month.getMonth();
              if (!inPeriod) return <div key={key} aria-hidden="true" />;
              return (
                <div key={key} data-calendar-date={key} className={`min-w-0 min-h-16 rounded-lg border px-0.5 pb-1 sm:min-h-24 sm:p-1.5 ${key === today ? "border-primary/60 bg-primary/5" : "border-border bg-surface/50"}`}>
                  <button type="button" data-activity-return={dayKey} aria-label={`View ${dateLabel}`}
                    aria-current={key === today ? "date" : undefined} onClick={() => openDay(key, dayKey)}
                    className="w-full rounded px-0.5 py-1 text-xs font-semibold text-textPrimary sm:text-left">
                    {date.getDate()}
                  </button>
                  <div className="flex flex-col gap-0.5">
                    {(view === "month" ? items.slice(0, 3) : items).map((item) => renderItem(item, false))}
                    {remaining > 0 && (
                      <button type="button" data-activity-return={moreKey} title={`${remaining} more on ${dateLabel}`}
                        onClick={() => openDay(key, moreKey)} className="text-[10px] text-primary hover:underline">
                        +{remaining} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      {day && !detail && (
        <CalendarDayDetailModal date={parseLocalDate(day)} onClose={closeDay} panelRef={dayPanel}
          returnPosition={canRestore ? returnPosition : undefined}>
          {byDay.get(day)?.map((item) => renderItem(item, true)) ??
            <p className="text-sm text-textSecondary">{canRestore ? "No events in this selection." : "Loading calendar events…"}</p>}
        </CalendarDayDetailModal>
      )}
      {detail?.kind === "run" && <RunActivityModal isOpen onClose={() => setDetail(null)} plannedEntry={detail.entry}
        matchedRun={detail.event.activity} status={detail.event.status} sessionDate={detail.event.date}
        onRunDetailNavigate={() => remember(detail.origin)} />}
      {detail?.kind === "workout" && userId && <WorkoutDetailModal workout={detail.activity}
        override={overrides[detail.activity.workoutId] ?? null} userId={userId}
        maxHr={maxHr} restingHr={restingHr} onClose={() => setDetail(null)}
        onExcludeChange={(workoutId, persisted) => {
          onWorkoutExcludeChange(workoutId, persisted);
          setDetail(null);
        }} />}
    </>
  );
}
