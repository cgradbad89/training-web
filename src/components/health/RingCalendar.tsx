"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  ActivityRings,
  RING_COLORS,
  RING_LABELS,
  RING_UNITS,
  fmtRingNumber,
  type RingDatum,
} from "@/components/ActivityRings";
import {
  RING_METRICS,
  dailyRingProgress,
  eachDate,
  periodRingProgress,
  resolveGoalForDate,
  shiftDate,
  toIsoDate,
} from "@/lib/ringMath";
import { recordedHealthValue } from "@/utils/reporting/healthEvidence";
import { weekStart, weeksBetweenMondays } from "@/utils/dates";
import type { HealthMetric } from "@/services/healthMetrics";
import type { HealthGoalDoc, RingMetric } from "@/types/healthGoal";

type CalendarView = "week" | "month" | "ytd";

const VIEW_OPTIONS: { value: CalendarView; label: string }[] = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "ytd", label: "YTD" },
];

const WEEKDAY_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export interface RingCalendarProps {
  /** healthMetrics docs keyed by their "YYYY-MM-DD" date. */
  metricsByDate: Map<string, HealthMetric>;
  goals: HealthGoalDoc[];
  goalsLoaded?: boolean;
  /**
   * Fired whenever the visible date range changes (view switch / month nav)
   * so the parent can fetch+cache just that range.
   */
  onVisibleRangeChange?: (startDate: string, endDate: string) => void;
  /** Ring tap inside the day detail panel — routes to the Trends tab. */
  onMetricClick?: (metric: RingMetric) => void;
  initialDate?: string;
  initialView?: CalendarView;
  onWakeDateClick?: (date: string) => void;
}

/** Daily rings (with value labels) for one calendar day. */
function ringsForDate(
  date: string,
  metricsByDate: Map<string, HealthMetric>,
  goals: HealthGoalDoc[],
  todayIso: string
): RingDatum[] {
  const doc = date <= todayIso ? metricsByDate.get(date) : undefined;
  return RING_METRICS.map((metric) => {
    const value = recordedHealthValue(doc?.[metric]);
    const goal = resolveGoalForDate(goals, metric, date);
    return {
      metric,
      label: RING_LABELS[metric],
      progress: dailyRingProgress(value, goal),
      color: RING_COLORS[metric],
      valueLabel: value === undefined ? "Unavailable" : `${fmtRingNumber(metric, value)} / ${fmtRingNumber(metric, goal)}${RING_UNITS[metric]}`,
    };
  });
}

/** "Mon, Jun 8" header for the day detail panel. */
function formatDayTitle(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function measure(row: HealthMetric | undefined, metric: string) {
  if (metric === "sleep") return recordedHealthValue(row?.sleep_total_hours);
  if (metric === "awake") return recordedHealthValue(row?.sleep_awake_mins);
  if (metric === "hr") return recordedHealthValue(row?.resting_hr) || undefined;
}

function cell(date: string, todayIso: string, metricsByDate: Map<string, HealthMetric>, metric: string, goalsLoaded: boolean) {
  const row = metricsByDate.get(date);
  const values = RING_METRICS.flatMap(key => recordedHealthValue(row?.[key]) ?? []);
  const value = measure(row, metric);
  const future = date > todayIso;
  const text = future ? "Future" : metric === "rings" ? !goalsLoaded || !values.length ? "—" :
    values.every(n => n === 0) ? "0" : undefined :
    value === undefined ? "—" : value.toFixed(metric === "sleep" ? 1 : 0);
  return { text, future, value };
}

function sleepTime(hours: number) {
  const minutes = Math.round(hours * 60);
  return Math.floor(minutes / 60) + "h " + String(minutes % 60).padStart(2, "0") + "m";
}

/**
 * Calendar of mini activity rings: current month by default, with Month
 * (grid + ←/→ navigation) and YTD (12-row month summary) views. Tapping a
 * day expands a detail panel with full rings + numbers vs goals.
 */
export function RingCalendar({
  metricsByDate,
  goals,
  goalsLoaded = true,
  onVisibleRangeChange,
  onMetricClick,
  onWakeDateClick,
  initialDate, initialView = "month",
}: RingCalendarProps) {
  const todayIso = toIsoDate(new Date());
  const [view, setView] = useState<CalendarView>(initialView);
  // First-of-month anchoring the Month view.
  const [monthAnchor, setMonthAnchor] = useState<Date>(() => {
    const now = initialDate ? new Date(initialDate + "T12:00:00") : new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selection, setSelectedDay] = useState<string | null | undefined>(initialDate);

  const [weekOffset, setWeekOffset] = useState(() => {
    if (!initialDate || initialView !== "week") return 0;
    return weeksBetweenMondays(new Date(), new Date(initialDate + "T12:00:00"));
  });
  const [metric, setMetric] = useState("rings");

  const currentYear = Number(todayIso.slice(0, 4));
  const currentMonthIdx = Number(todayIso.slice(5, 7)) - 1;

  // Visible range per view — drives the parent's range-scoped fetch.
  const visibleRange = (() => {
    if (view === "week") {
      const ws = weekStart(new Date());
      ws.setDate(ws.getDate() + weekOffset * 7);
      return { start: toIsoDate(ws), end: shiftDate(toIsoDate(ws), 6) };
    }
    if (view === "month") {
      const y = monthAnchor.getFullYear();
      const m = monthAnchor.getMonth();
      return {
        start: toIsoDate(new Date(y, m, 1)),
        end: toIsoDate(new Date(y, m + 1, 0)),
      };
    }
    return { start: `${currentYear}-01-01`, end: todayIso };
  })();

  useEffect(() => {
    onVisibleRangeChange?.(visibleRange.start, visibleRange.end);
  }, [visibleRange.start, visibleRange.end, onVisibleRangeChange]);

  const selectedDay = selection === undefined && todayIso >= visibleRange.start && todayIso <= visibleRange.end ? todayIso : selection;
  const selected = selectedDay ? metricsByDate.get(selectedDay) : undefined;
  const toggleDay = (date: string) =>
    setSelectedDay(selectedDay === date ? null : date);

  // ── Week view: one row of 7 mini rings, Mon–Sun ─────────────────────────
  const weekDays = eachDate(visibleRange.start, shiftDate(visibleRange.start, 6));

  // ── Month view: grid with leading blanks ────────────────────────────────
  const monthGrid = useMemo(() => {
    if (view !== "month") return { blanks: 0, days: [] as string[] };
    const y = monthAnchor.getFullYear();
    const m = monthAnchor.getMonth();
    const first = new Date(y, m, 1);
    const blanks = (first.getDay() + 6) % 7; // Monday-start offset
    return {
      blanks,
      days: eachDate(toIsoDate(first), toIsoDate(new Date(y, m + 1, 0))),
    };
  }, [view, monthAnchor]);

  const monthIsCurrent =
    monthAnchor.getFullYear() === currentYear &&
    monthAnchor.getMonth() === currentMonthIdx;

  // ── YTD view: one summary row per month (Jan → current) ────────────────
  // Implementation choice: 12-row mini summary (one period-ring set per
  // month) rather than vertically stacked month grids — simpler and reads
  // as a true year overview. Tapping a row jumps to that month's grid.
  const ytdMonths = (() => {
    if (view !== "ytd") return [];
    return Array.from({ length: currentMonthIdx + 1 }, (_, monthIdx) => {
      const start = toIsoDate(new Date(currentYear, monthIdx, 1));
      const endOfMonth = toIsoDate(new Date(currentYear, monthIdx + 1, 0));
      const end = endOfMonth > todayIso ? todayIso : endOfMonth; // to-date
      const rings: RingDatum[] = RING_METRICS.map((metric) => {
        const days = eachDate(start, end).map((date) => ({
          date,
          value: (metricsByDate.get(date)?.[metric] as number | undefined) ?? null,
        }));
        const progress = periodRingProgress(days, goals, metric, start, end);
        return {
          metric,
          label: RING_LABELS[metric],
          progress,
          color: RING_COLORS[metric],
          valueLabel: goalsLoaded && days.some(day => recordedHealthValue(day.value ?? undefined) !== undefined) ? `${Math.round(progress * 100)}%` : "—",
        };
      });
      const dates = eachDate(start, end);
      const values = dates.flatMap(date => measure(metricsByDate.get(date), metric) ?? []);
      const count = metric === "rings" ? dates.filter(date =>
        RING_METRICS.some(key => recordedHealthValue(metricsByDate.get(date)?.[key]) !== undefined)).length : values.length;
      const mean = values.length ? values.reduce((a,b) => a+b) / values.length : undefined;
      return { monthIdx, rings, count, days: dates.length, mean };
    });
  })();

  const maximum = Math.max(0, ...(view === "month" ? monthGrid.days : weekDays)
    .filter(date => date <= todayIso).map(date => measure(metricsByDate.get(date), metric) ?? 0));
  const selectedDayRings = selectedDay
    ? ringsForDate(selectedDay, metricsByDate, goals, todayIso)
    : null;

  return (
    <div className="bg-card rounded-2xl border border-border p-3 sm:p-5 mb-8">
      {/* View toggle + (month nav) */}
      <div className="flex items-center justify-between gap-2 flex-wrap mb-4">
        <div className="inline-flex items-center gap-1 bg-surface rounded-lg p-0.5">
          {VIEW_OPTIONS.map((o) => {
            const active = o.value === view;
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => { setSelectedDay(undefined); setView(o.value); }}
                aria-pressed={active}
                className={`text-xs px-3 h-7 rounded-lg font-semibold transition-colors ${
                  active
                    ? "bg-primary text-white"
                    : "text-textSecondary hover:text-textPrimary"
                }`}
              >
                {o.label}
              </button>
            );
          })}
        </div>

        <select aria-label="Calendar measurement" value={metric} onChange={e => setMetric(e.target.value)}>
          <option value="rings">Activity rings</option><option value="sleep">Sleep · hours</option>
          <option value="awake">Awake · min</option><option value="hr">Resting HR · bpm</option>
        </select>
        {view === "week" && <div className="flex flex-wrap items-center gap-2 text-sm [&_button]:min-w-10 [&_button]:bg-surface [&_button]:rounded-lg">
          <button type="button" aria-label="Previous week" onClick={() => { setSelectedDay(undefined); setWeekOffset(weekOffset-1); }}>←</button>
          <span>{visibleRange.start} – {visibleRange.end.slice(5)}</span>
          <button type="button" aria-label="Next week" disabled={!weekOffset} onClick={() => { setSelectedDay(undefined); setWeekOffset(weekOffset+1); }}>→</button>
          <button type="button" onClick={() => { setWeekOffset(0); setSelectedDay(todayIso); }}>Today</button>
        </div>}
        {view === "month" && (
          <div className="flex flex-wrap items-center gap-1 text-sm text-textSecondary">
            <button
              type="button"
              onClick={() => { setSelectedDay(undefined);
                setMonthAnchor(
                  (d) => new Date(d.getFullYear(), d.getMonth() - 1, 1)
                )
              }}
              aria-label="Previous month"
              className="p-1 rounded hover:bg-surface hover:text-textPrimary transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="min-w-[130px] text-center font-medium text-textPrimary">
              {MONTH_NAMES[monthAnchor.getMonth()]} {monthAnchor.getFullYear()}
            </span>
            <button
              type="button"
              onClick={() => { setSelectedDay(undefined);
                setMonthAnchor(
                  (d) => new Date(d.getFullYear(), d.getMonth() + 1, 1)
                )
              }}
              disabled={monthIsCurrent}
              aria-label="Next month"
              className="p-1 rounded hover:bg-surface hover:text-textPrimary transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            {!monthIsCurrent && (
              <button
                type="button"
                onClick={() => { setSelectedDay(todayIso);
                  setMonthAnchor(new Date(currentYear, currentMonthIdx, 1)) }
                }
                className="ml-1 text-xs px-2 h-6 rounded-md bg-surface text-textSecondary hover:text-textPrimary transition-colors"
              >
                Today
              </button>
            )}
          </div>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-textSecondary">
        {(metric === "rings" || view === "ytd") && RING_METRICS.map(key =>
          <span key={key}><i aria-hidden className="mr-1 inline-block size-2.5 rounded-full" style={{background:RING_COLORS[key]}} />{RING_LABELS[key]}</span>)}
        <span>Apple Health · — unavailable · Today is partial · Future dates disabled</span>
        {metric !== "rings" && view !== "ytd" && <span>Stronger color indicates a higher reading in this view.</span>}
      </div>
      <div data-calendar={view}>
      {view !== "ytd" && <div className="overflow-auto" role="region" aria-label="Calendar dates" tabIndex={0}><div className="min-w-[15rem]">
      {/* ── Week view ──────────────────────────────────────────────── */}
      {view === "week" && (
        <div className="grid grid-cols-7 gap-1">
          {weekDays.map((date, i) => (
            <DayCell
              key={date}
              date={date}
              topLabel={WEEKDAY_HEADERS[i]}
              dayNumber={Number(date.slice(8, 10))}
              isToday={date === todayIso}
              selected={selectedDay === date}
              rings={ringsForDate(date, metricsByDate, goals, todayIso)}
              size={44}
              maximum={maximum} {...cell(date, todayIso, metricsByDate, metric, goalsLoaded)} onSelect={() => toggleDay(date)}
            />
          ))}
        </div>
      )}

      {/* ── Month view ─────────────────────────────────────────────── */}
      {view === "month" && (
        <>
          <div className="grid grid-cols-7 gap-1 mb-1">
            {WEEKDAY_HEADERS.map((d) => (
              <span
                key={d}
                className="text-[10px] text-textSecondary text-center font-semibold uppercase"
              >
                {d}
              </span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: monthGrid.blanks }, (_, i) => (
              <span key={`blank-${i}`} aria-hidden />
            ))}
            {monthGrid.days.map((date) => (
              <DayCell
                key={date}
                date={date}
                dayNumber={Number(date.slice(8, 10))}
                isToday={date === todayIso}
                selected={selectedDay === date}
                rings={ringsForDate(date, metricsByDate, goals, todayIso)}
                size={44}
                maximum={maximum} {...cell(date, todayIso, metricsByDate, metric, goalsLoaded)} onSelect={() => toggleDay(date)}
              />
            ))}
          </div>
        </>
      )}

      </div></div>}
      {/* ── YTD view ───────────────────────────────────────────────── */}
      {view === "ytd" && (
        <div className="flex flex-col">
          {ytdMonths.map(({ monthIdx, rings, count, days, mean }) => (
            <button
              key={monthIdx}
              type="button"
              onClick={() => {
                setSelectedDay(undefined);
                setView("month");
                setMonthAnchor(new Date(currentYear, monthIdx, 1));
              }}
              className="flex flex-wrap items-center justify-between gap-3 py-1.5 px-2 rounded-xl hover:bg-surface transition-colors"
            >
              <span className="text-sm text-textPrimary w-24 text-left">
                {MONTH_NAMES[monthIdx]}
              </span>
              <span className="text-xs text-textSecondary">{count}/{days} days</span>
              {mean !== undefined && <strong className="text-sm">Avg {metric === "sleep" ? sleepTime(mean) : Math.round(mean) + (metric === "hr" ? " bpm" : " min")}</strong>}
              <span className="flex flex-1 flex-wrap justify-end gap-2">
                {rings.filter(r => r.valueLabel !== "—").map(r => (
                  <span key={r.metric} className="text-xs tabular-nums" aria-label={r.label + " " + r.valueLabel}>
                    <i aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{background:r.color}} />{r.valueLabel}
                  </span>
                ))}
              </span>
              <span aria-hidden>›</span>
            </button>
          ))}
          <p className="text-xs text-textSecondary mt-2">
            Coverage counts days with {metric === "rings" ? "any recorded ring" : "the selected measurement"}.
            Month completion = total logged ÷ total goal across the month
            (current month to-date). Tap a month to open its grid.
          </p>
        </div>
      )}

      {/* ── Day detail panel ───────────────────────────────────────── */}
      {selectedDay && selectedDayRings && view !== "ytd" && (
        <div data-detail="" className="rounded-2xl border border-border p-3">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-textPrimary">
              {formatDayTitle(selectedDay)}
            </p>
            <button
              type="button"
              onClick={() => { document.getElementById("health-day-" + selectedDay)?.focus(); setSelectedDay(null); }}
              className="text-xs text-textSecondary hover:text-textPrimary transition-colors"
            >
              Close
            </button>
          </div>
          {onWakeDateClick && selectedDay <= todayIso && (
            <button type="button" onClick={() => onWakeDateClick(selectedDay)}
              className="mb-3 text-sm font-semibold text-primary hover:underline">
              Inspect wake date
            </button>
          )}
          {selected?.sleep_total_hours != null && <p className="mb-2 text-sm">Main sleep · {sleepTime(selected.sleep_total_hours)}</p>}
          <p className="mb-3 text-sm">Resting HR · {selected?.resting_hr ? selected.resting_hr + " bpm" : "—"} · Awake · {selected?.sleep_awake_mins != null ? selected.sleep_awake_mins + " min" : "—"}</p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            {goalsLoaded && RING_METRICS.some(key => selected?.[key] != null) && <ActivityRings rings={selectedDayRings} size={124} />}
            <div className="grid min-w-0 flex-1 gap-1">
              {RING_METRICS.map((key, i) => <button key={key} type="button" onClick={() => onMetricClick?.(key)}
                className="flex flex-wrap justify-between gap-1 rounded-xl bg-surface px-3 py-2 text-sm">
                <strong>{RING_LABELS[key]} ↗</strong>
                <span>{selected?.[key] == null ? "—" : key === "sleep_total_hours" ? sleepTime(selected[key]) : fmtRingNumber(key, selected[key])}
                  {" / "}{!goalsLoaded ? "—" : key === "sleep_total_hours"
                    ? sleepTime(resolveGoalForDate(goals,key,selectedDay))
                    : fmtRingNumber(key, resolveGoalForDate(goals,key,selectedDay)) + RING_UNITS[key]}
                  {selected?.[key] != null && goalsLoaded && " · " + Math.round(selectedDayRings[i].progress * 100) + "%"}</span>
              </button>)}
            </div>
          </div>
        </div>
      )}
      {view === "month" && !selectedDay && <p className="p-4 text-sm text-textSecondary">Select a date to see its measurements and historical goals.</p>}
      </div>
    </div>
  );
}

interface DayCellProps {
  date: string;
  text?: string; future: boolean; maximum: number; value?: number;
  topLabel?: string;
  dayNumber: number;
  isToday: boolean;
  selected: boolean;
  rings: RingDatum[];
  size: number;
  onSelect: () => void;
}

function DayCell({
  date,
  text, future, topLabel, maximum, value,
  dayNumber,
  isToday,
  selected,
  rings,
  size,
  onSelect,
}: DayCellProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      style={value !== undefined && maximum && !future ? { background: `color-mix(in srgb, var(--color-primary) ${Math.round(25 * value / maximum)}%, var(--color-card))` } : undefined}
      aria-current={isToday ? "date" : undefined}
      title={value !== undefined && !future ? formatDayTitle(date) + " · " + text : undefined}
      id={"health-day-" + date} disabled={future}
      aria-label={formatDayTitle(date) + (text === "—" ? " unavailable" : " " + (text ?? "rings"))}
      aria-pressed={selected}
      className={`flex flex-col items-center gap-0.5 py-1.5 px-0.5 rounded-xl transition-colors ${
        selected ? "bg-surface ring-2 ring-primary" : "hover:bg-surface"
      }`}
    >
      {topLabel && (
        <span className="text-[10px] text-textSecondary font-semibold uppercase">
          {topLabel}
        </span>
      )}
      {text !== undefined ? <span className="flex items-center text-xs font-semibold" style={{ height: size }}>{future ? "·" : text}</span> : <ActivityRings rings={rings} size={size} />}
      <span
        className={`text-[10px] tabular-nums ${
          isToday
            ? "font-bold text-primary"
            : "text-textSecondary"
        }`}
      >
        {dayNumber}
      </span>
    </button>
  );
}
