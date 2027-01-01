"use client";

import { useContext, useEffect, useEffectEvent, useLayoutEffect, useState, useMemo, useCallback, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
import { RunningVo2Context, RunningVo2Evidence } from "@/components/insights/RunningVo2Evidence";
import { useHealthActivity, useHealthData } from "@/contexts/HealthDataContext";
import { useRefetchOnFocus } from "@/hooks/useRefetchOnFocus";
import {
  useClientPagePerformance,
  useClientPerformanceMark,
} from "@/hooks/useClientPerformanceMark";
import {
  fetchAllHealthMetricsWithStatus,
  fetchHealthMetricsRangeWithStatus,
  fetchHourlyHeartRate,
  fetchHealthGoals,
  type HealthGoals,
  type HealthMetric,
  type HourlyHeartRate,
} from "@/services/healthMetrics";
import {
  recordRangeFailure,
  getUncoveredGaps,
  emptyHealthMetricsCache,
  getMissingOrStaleRanges,
  healthDateStatus,
  healthRetentionRange,
  healthRollingRange,
  intersectRanges,
  metricsInCacheRange,
  mergeHealthRead, GARMIN_READ_ERROR, failedGarminRanges,
  type CoveredRange,
  type HealthMetricsCache,
} from "@/utils/healthMetricsCache";
import dynamic from "next/dynamic";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import { HealthSkeleton } from "./HealthSkeleton";
import { ReportingPeriodSelector } from "@/components/ui/redesign/ReportingPrimitives";
import styles from "./health.module.css";
import { duration, fields, previousDates, reportingPeriod, reading, validWeight as isValidWeight, type Field } from "./analysis";
import { GarminRecoverySnapshot, GarminRecoveryTrends } from "./GarminRecoveryPanels";
import { readGarminRecoveryValue, type GarminRecoveryDayStatus, type GarminRecoveryFocus } from "./garminRecovery";
import { Explorer, HealthOverviewEvidence, HealthRecovery } from "./HealthRecovery";
import { averageRecordedSleep, isHealthDate, recordedHealthValue, sleepEvidence, uniformSleepGoal } from "@/utils/reporting/healthEvidence";
import {
  Heart,
  Moon,
  Footprints,
  Zap,
  Scale,
  Clock,
  SmilePlus,
  TrendingUp,
  RefreshCw,
  PersonStanding,
  Target,
  Check,
  ChevronLeft,
  ChevronRight,
  Settings,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { HealthGoalsModal } from "@/components/HealthGoalsModal";
import {
  ActivityRings,
  displayRings,
  RING_UNITS,
  fmtRingNumber,
} from "@/components/ActivityRings";
import { RingGoalEditorModal } from "@/components/health/RingGoalEditorModal";
import { RingCalendar } from "@/components/health/RingCalendar";
import { RingKpiCard } from "@/components/health/RingKpiCard";
import { fetchHealthGoals as fetchRingGoalVersions } from "@/services/healthGoals";
import {
  eachDate,
  onPaceFraction,
  resolveGoalForDate,
  shiftDate as shiftISODate,
  type HealthGoalDoc,
  type RingMetric,
} from "@/lib/ringMath";
import { garminMergeEnabled, healthSourceLabel, intensityStart } from "@/lib/ringSet";
import { weekToDateWindow } from "@/utils/dates";
import {
  evaluateMetricGoal,
  evaluateWeightGoal,
  evaluateBMIGoal,
  type GoalStatus,
} from "@/utils/goalEvaluation";

// Recharts-backed charts are lazy-loaded (client-only) so this chart-heavy
// route ships less JS on initial load; a ChartSkeleton holds each chart's space
// while its chunk streams in. TrendChart is the page's own generic trend chart
// extracted verbatim (same props/behavior/colors); the sleep and hourly-HR
// charts are likewise extracted and lazy-imported.
const TrendChart = dynamic(
  () => import("./HealthTrendChart").then((m) => m.HealthTrendChart),
  { ssr: false, loading: () => <ChartSkeleton height={112} /> },
);
const SleepByDowChart = dynamic(
  () => import("./SleepByDowChart").then((m) => m.SleepByDowChart),
  { ssr: false, loading: () => <ChartSkeleton height={180} /> },
);
const HourlyHRChart = dynamic(
  () => import("./HourlyHRChart").then((m) => m.HourlyHRChart),
  { ssr: false, loading: () => <ChartSkeleton height={220} /> },
);

// ── Helpers ──────────────────────────────────────────────────────────────────

function avg(values: number[]): number | null {
  const valid = values.filter((v) => v >= 0 && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function ordinalSuffix(n: number): string {
  if (n >= 11 && n <= 13) return "th";
  const last = n % 10;
  if (last === 1) return "st";
  if (last === 2) return "nd";
  if (last === 3) return "rd";
  return "th";
}

/** Format "YYYY-MM-DD" → "May 18th" (no year). */
function formatDateOrdinal(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  const month = d.toLocaleDateString("en-US", { month: "short" });
  const day = d.getDate();
  return `${month} ${day}${ordinalSuffix(day)}`;
}

function formatHours(h: number | undefined): string {
  if (h === undefined) return "—";
  const hrs = Math.floor(h);
  const mins = Math.round((h - hrs) * 60);
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function formatHour(hour: number): string {
  if (hour === 0) return "12 AM";
  if (hour === 12) return "12 PM";
  if (hour < 12) return `${hour} AM`;
  return `${hour - 12} PM`;
}

function getColor(metric: string): string {
  const colors: Record<string, string> = {
    weight:   "var(--color-chart-primary)",
    bmi:      "var(--color-chart-secondary)",
    hr:       "var(--color-chart-hr)",
    steps:    "var(--color-chart-success)",
    exercise: "var(--color-chart-orange)",
    calories: "var(--color-chart-warning)",
    stand:    "var(--color-chart-cyan)",
    sleep:    "var(--color-recovery)",
    brush:    "var(--color-chart-teal)",
  };
  return colors[metric] ?? "var(--color-chart-primary)";
}

// ── Selectable KPIs ────────────────────────────────────────────────────────
//
// Section → list of KPI field names (HealthMetric keys). Drives both the
// "All / None" buttons per section and the conditional graph areas below
// each section's tile grid.

const BODY_KPIS     = ["weight_lbs", "bmi"] as const;
const HEART_KPIS = ["resting_hr"] as const;
const ACTIVITY_KPIS = ["steps", "exercise_mins", "move_calories", "stand_hours"] as const;
const RECOVERY_KPIS = [
  "sleep_total_hours",
  "sleep_awake_mins",
] as const;
const DENTAL_KPIS = [
  "brush_count",
  "brush_avg_duration_mins",
] as const;

const DEFAULT_SELECTED: readonly string[] = [
  "weight_lbs",
  "resting_hr",
  "steps",
  "sleep_total_hours",
  "brush_count",
];

const KPI_SELECTION_STORAGE_KEY = "health_selected_kpis";

function loadInitialSelectedKpis(): Set<string> {
  if (typeof window === "undefined") return new Set(DEFAULT_SELECTED);
  try {
    const stored = window.localStorage.getItem(KPI_SELECTION_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as unknown;
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((v): v is string => typeof v === "string"));
      }
    }
  } catch {
    // localStorage unavailable / quota / parse error → fall back to defaults
  }
  return new Set(DEFAULT_SELECTED);
}

// ── Goal-driven status colors ────────────────────────────────────────────────
//
// Hardcoded thresholds were removed in favor of the user-defined HealthGoals
// system. A KPI without a configured goal renders as "neutral" (no coloring).
// See src/utils/goalEvaluation.ts and src/components/HealthGoalsModal.tsx.

function statusColor(status: GoalStatus): string {
  switch (status) {
    case "success": return "var(--color-success)";
    case "warning": return "var(--color-warning)";
    case "danger":  return "var(--color-danger)";
    default:        return "";
  }
}

function statusBg(status: GoalStatus): string {
  switch (status) {
    case "success": return "color-mix(in srgb, var(--color-success) 8%, transparent)";
    case "warning": return "color-mix(in srgb, var(--color-warning) 8%, transparent)";
    case "danger":  return "color-mix(in srgb, var(--color-danger) 8%, transparent)";
    default:        return "";
  }
}

/** CSS var for the status color (used for chart fills). */
function statusChartColor(status: GoalStatus): string {
  switch (status) {
    case "success": return "var(--color-success)";
    case "warning": return "var(--color-warning)";
    case "danger":  return "var(--color-danger)";
    default:        return "var(--color-chart-primary)";
  }
}

// ── Sleep time-of-day helpers ────────────────────────────────────────────────
//
// Bedtime/wake-time averages use a true circular mean (sin/cos → atan2) so
// times clustering around midnight (e.g. 23:40, 00:10, 01:15) don't average
// to mid-afternoon. Inputs are ISO 8601 UTC strings written by the iOS app;
// JavaScript's Date constructor handles the UTC→local conversion, and we
// format for display with toLocaleTimeString.

/** Average a set of times-of-day using a circular mean. Returns null for empty input. */
function circularMeanTime(
  dates: Date[]
): { hours: number; minutes: number } | null {
  if (dates.length === 0) return null;
  let sumSin = 0;
  let sumCos = 0;
  for (const d of dates) {
    const min = d.getHours() * 60 + d.getMinutes();
    const angle = (min / 1440) * 2 * Math.PI;
    sumSin += Math.sin(angle);
    sumCos += Math.cos(angle);
  }
  const meanAngle = Math.atan2(sumSin, sumCos);
  const normalized = meanAngle < 0 ? meanAngle + 2 * Math.PI : meanAngle;
  const meanMin = (normalized / (2 * Math.PI)) * 1440;
  return {
    hours: Math.floor(meanMin / 60) % 24,
    minutes: Math.round(meanMin % 60) % 60,
  };
}

/** Format a {hours, minutes} as "H:MM AM/PM" in the user's locale. */
function formatTimeOfDay(hm: { hours: number; minutes: number } | null): string {
  if (!hm) return "—";
  const d = new Date();
  d.setHours(hm.hours, hm.minutes, 0, 0);
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

// ── KPI Card ──────────────────────────────────────────────────────────────────

function KpiCard({
  failed,
  icon: Icon,
  label,
  today,
  avg7,
  avg30,
  color,
  formatter,
  status = "neutral",
  goalText,
  subtitle,
  selected = false,
  onToggle,
}: {
  failed?: boolean;
  icon: React.ComponentType<{
    className?: string;
    style?: React.CSSProperties;
  }>;
  label: string;
  today: number | undefined;
  avg7: number | null;
  avg30: number | null;
  color: string;
  formatter: (v: number | undefined) => string;
  status?: GoalStatus;
  /** Optional goal summary shown beneath the today value (e.g. "Goal: 170–176 lbs"). */
  goalText?: string;
  /** Optional small italic line beneath the today value (e.g. "as of May 15")
   *  used when the displayed value falls back to the most recent prior day. */
  subtitle?: string;
  /** True when this KPI's chart is currently shown in its section's graph area. */
  selected?: boolean;
  /** Optional click handler to toggle chart visibility. When omitted, the
   * tile is non-interactive (back-compat for any callers not opting in). */
  onToggle?: () => void;
}) {
  if (failed) return <div className="rounded-2xl border border-border bg-card p-4 text-sm">
    <strong>{label}</strong><p>Couldn&apos;t load</p>
  </div>;
  const sc = statusColor(status);
  const sb = statusBg(status);
  const iconColor = status !== "neutral" ? sc : color;
  const iconBg =
    status !== "neutral" ? sb : `color-mix(in srgb, ${color} 10%, transparent)`;

  const interactive = !!onToggle;
  // Selected/unselected only changes presentation when the tile is interactive.
  // Status border colors (success/warning/danger) win over the selection ring
  // because they convey goal state — but we still add the ring on selection
  // for visual confirmation, layered on top.

  return (
    <div
      className={`relative bg-card rounded-2xl border border-border p-4 transition-colors ${
        interactive ? "cursor-pointer" : ""
      } ${selected ? "ring-2 ring-primary" : ""}`}
      style={{
        borderColor: status !== "neutral" ? sc : undefined,
        backgroundColor:
          selected && status === "neutral"
            ? "color-mix(in srgb, var(--color-primary) 5%, transparent)"
            : status !== "neutral"
              ? sb
              : undefined,
      }}
      onClick={interactive ? onToggle : undefined}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-pressed={interactive ? selected : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onToggle?.();
              }
            }
          : undefined
      }
    >
      {selected && (
        <div className="absolute top-1 right-1 w-4 h-4 rounded-full bg-primary text-[color:var(--tw-card)] text-[10px] flex items-center justify-center">
          <Check className="w-2.5 h-2.5" strokeWidth={3} />
        </div>
      )}
      <div className="flex items-center gap-2 mb-3">
        <div
          className="w-8 h-8 rounded-xl flex items-center justify-center"
          style={{ backgroundColor: iconBg }}
        >
          <Icon className="w-4 h-4" style={{ color: iconColor }} />
        </div>
        <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
          {label}
        </p>
      </div>

      <p
        className="text-2xl font-bold mb-1"
        style={{ color: status !== "neutral" ? `var(--color-${status}-ink-raw)` : undefined }}
      >
        {formatter(today)}
      </p>
      {/* subtitle and goalText share the bottom-margin slot; keep mb-3 stable */}
      {(subtitle || goalText) ? (
        <div className="mb-3">
          {subtitle && (
            <p className="text-[11px] text-textSecondary italic">{subtitle}</p>
          )}
          {goalText && (
            <p className="text-xs text-textSecondary">{goalText}</p>
          )}
        </div>
      ) : (
        <div className="mb-3" />
      )}

      <div className="grid grid-cols-2 gap-2">
        <div className="bg-surface rounded-xl p-2 text-center">
          <p className="text-xs text-textSecondary mb-0.5">7-day avg</p>
          <p className="text-sm font-semibold text-textPrimary">
            {avg7 !== null ? formatter(avg7) : "—"}
          </p>
        </div>
        <div className="bg-surface rounded-xl p-2 text-center">
          <p className="text-xs text-textSecondary mb-0.5">30-day avg</p>
          <p className="text-sm font-semibold text-textPrimary">
            {avg30 !== null ? formatter(avg30) : "—"}
          </p>
        </div>
      </div>
    </div>
  );
}

// TrendChart moved to ./HealthTrendChart and lazy-imported above (as TrendChart).

// ── Section wrapper ───────────────────────────────────────────────────────────

function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <details className={styles.category}>
      <summary>{title}</summary>
      {actions}
      {children}
    </details>
  );
}

/** Card chrome around a chart in the graph area below a section's tiles. */
function ChartCard({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-card rounded-2xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between mb-3 gap-2">
        <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
          {title}
        </p>
        {actions}
      </div>
      {children}
    </div>
  );
}

// ── Time Range Filter ────────────────────────────────────────────────────────

export type TimeRange = "today" | "7d" | "30d" | "60d" | "90d" | "ytd" | "all";

const TIME_RANGE_OPTIONS: readonly TimeRange[] = [
  "7d",
  "30d",
  "60d",
  "90d",
  "ytd",
  "all",
];

// Sleep Summary gets a "Today" option (single-day snapshot) the other trend
// charts don't — a one-day point is meaningful for the bedtime/wake tile but
// not for the trend lines.
const SLEEP_SUMMARY_RANGE_OPTIONS: readonly TimeRange[] = [
  "today",
  "7d",
  "30d",
  "60d",
  "90d",
  "ytd",
  "all",
];

const TIME_RANGE_LABELS: Record<TimeRange, string> = {
  today: "Today",
  "7d": "7D",
  "30d": "30D",
  "60d": "60D",
  "90d": "90D",
  ytd: "YTD",
  all: "All",
};

const TIME_RANGE_STORAGE_KEY = "health_time_range";

function isTimeRange(v: unknown): v is TimeRange {
  return (
    v === "today" ||
    v === "7d" ||
    v === "30d" ||
    v === "60d" ||
    v === "90d" ||
    v === "ytd" ||
    v === "all"
  );
}

function loadInitialGlobalRange(): TimeRange {
  if (typeof window === "undefined") return "30d";
  try {
    const stored = window.localStorage.getItem(TIME_RANGE_STORAGE_KEY);
    if (isTimeRange(stored)) return stored;
  } catch {
    // localStorage unavailable / quota / parse — silent
  }
  return "30d";
}

/** Segmented pill-group for picking a time range. Two sizes: default (header) and "sm" (per-chart). */
function TimeRangeSelector({
  value,
  onChange,
  size = "default",
  options = TIME_RANGE_OPTIONS,
}: {
  value: TimeRange;
  onChange: (v: TimeRange) => void;
  size?: "default" | "sm";
  options?: readonly TimeRange[];
}) {
  const compact = size === "sm";
  const base = compact
    ? "text-[10px] px-2 h-6 rounded-md"
    : "text-xs px-3 h-7 rounded-lg";
  return (
    <div className="inline-flex flex-wrap items-center gap-1 bg-surface rounded-lg p-0.5">
      {options.map((r) => {
        const active = r === value;
        return (
          <button
            key={r}
            type="button"
            onClick={() => onChange(r)}
            aria-pressed={active}
            className={`${base} font-semibold transition-colors ${
              active
                ? "bg-primary text-white"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {TIME_RANGE_LABELS[r]}
          </button>
        );
      })}
    </div>
  );
}

// ── Health page tabs + ring timeframe ───────────────────────────────────────

type HealthTab = "today" | "recovery" | "calendar" | "trends";

const HEALTH_TABS: { value: HealthTab; label: string }[] = [
  { value: "today", label: "Overview" },
  { value: "recovery", label: "Recovery" },
  { value: "calendar", label: "Calendar" },
  { value: "trends", label: "Trends" },
];

type RingTimeframe = TimeRange | "week" | "custom";

const RING_TIMEFRAME_OPTIONS: { value: RingTimeframe; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This Week" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "60d", label: "60D" },
  { value: "90d", label: "90D" },
  { value: "all", label: "All" },
  { value: "custom", label: "Dates" },
  { value: "ytd", label: "YTD" },
];

/** Total period numbers vs. daily-average numbers (multi-day timeframes only). */
type RingValueMode = "total" | "avg";

const RING_VALUE_MODE_OPTIONS: { value: RingValueMode; label: string }[] = [
  { value: "total", label: "Total" },
  { value: "avg", label: "Daily Avg" },
];

/** All KPI fields that have a chart section on the Trends tab. */
const TREND_FIELDS: readonly string[] = [
  ...BODY_KPIS,
  ...HEART_KPIS,
  ...DENTAL_KPIS,
  ...ACTIVITY_KPIS,
  ...RECOVERY_KPIS,
  "vo2_max",
];

/** Per-ring KPI card order on the Today tab (mockup: Move first). */
const RING_KPI_ORDER: readonly RingMetric[] = [
  "move_calories",
  "exercise_mins",
  "stand_hours",
  "steps",
  "sleep_total_hours",
];

/** Segmented pill-group for the Today / Calendar / Trends tabs. */
function HealthTabsBar({
  value,
  onChange,
}: {
  value: HealthTab;
  onChange: (t: HealthTab) => void;
}) {
  return (
    <div className={styles.tabs + " rounded-xl bg-surface p-1"}>
      {HEALTH_TABS.map((t) => {
        const active = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            onClick={() => onChange(t.value)}
            aria-pressed={active}
            className={`h-9 rounded-lg px-2 text-sm font-semibold transition-colors sm:px-4 ${
              active
                ? "bg-primary text-white"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** Segmented pill-group for the ring timeframe (Today / 7D / 30D / YTD). */
function CustomDates({ earliest, latest, value, onChange }: {
  earliest: string; latest: string; value: CoveredRange; onChange: (range: CoveredRange) => void;
}) {
  return <div className={styles.controls}>
    <label>From <input type="date" min={earliest} max={value.end} value={value.start}
      onChange={e => {
        const start = e.target.value;
        if (isHealthDate(start) && start >= earliest && start <= value.end) onChange({ ...value, start });
      }} /></label>
    <label>Through <input type="date" min={value.start} max={latest} value={value.end}
      onChange={e => {
        const end = e.target.value;
        if (isHealthDate(end) && end >= value.start && end <= latest) onChange({ ...value, end });
      }} /></label>
    <span>Loaded dates · select All to include earlier history</span>
  </div>;
}

function RingTimeframeSelector({
  value,
  onChange,
}: {
  value: RingTimeframe;
  onChange: (v: RingTimeframe) => void;
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-1 bg-surface rounded-lg p-0.5">
      {RING_TIMEFRAME_OPTIONS.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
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
  );
}

/** Segmented pill-group for Total vs Daily Avg (shown only on multi-day timeframes). */
function RingValueModeSelector({
  value,
  onChange,
}: {
  value: RingValueMode;
  onChange: (v: RingValueMode) => void;
}) {
  return (
    <div className="inline-flex flex-wrap items-center gap-1 bg-surface rounded-lg p-0.5">
      {RING_VALUE_MODE_OPTIONS.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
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
  );
}

function filterMetricsByRange(metrics: HealthMetric[], range: TimeRange, end: string): HealthMetric[] {
  const bounds = reportingPeriod(range, end, metrics);
  return bounds ? metrics.filter((metric) => metric.date >= bounds.start && metric.date <= bounds.end)
    .sort((a, b) => a.date.localeCompare(b.date)) : [];
}

/** Pick the right source array for a given range — avoids pulling large data unnecessarily. */
function sourceForRange(
  range: TimeRange,
  metrics: HealthMetric[],
  ytdMetrics: HealthMetric[],
  allMetrics: HealthMetric[]
): HealthMetric[] {
  if (range === "ytd") return ytdMetrics;
  if (range === "all") return allMetrics;
  return metrics;
}

type LazyRangeFetchStatus = "idle" | "loading" | "success" | "error";

/**
 * Tight [min, max] Y-axis domain with 10% padding around the observed
 * range. Returns undefined for sparse data (<2 points) so Recharts can
 * auto-handle it gracefully.
 */
function tightDomain(
  values: (number | null | undefined)[],
  padding = 0.1
): [number, number] | undefined {
  const valid = values.filter(
    (v): v is number => v != null && !Number.isNaN(v) && Number.isFinite(v)
  );
  if (valid.length < 2) return undefined;
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const range = max - min || 1;
  return [
    Math.floor(min - range * padding),
    Math.ceil(max + range * padding),
  ];
}

// ── Sleep Column Tooltip ──────────────────────────────────────────────────────

/** Inline ⓘ tooltip for sleep table column headers. Fixed-positioned to escape
 *  any overflow-hidden containers (same pattern as TrainingLoadBadge's tooltip). */
function SleepColumnTooltip({ title, body }: { title: string; body: string }) {
  const iconRef = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  function computePos() {
    if (!iconRef.current) return null
    const rect = iconRef.current.getBoundingClientRect()
    return { top: rect.top - 8, left: rect.left + rect.width / 2 }
  }

  return (
    <span className="inline-flex items-center">
      <button
        ref={iconRef}
        type="button"
        className="text-[10px] text-textSecondary cursor-help ml-0.5 outline-none leading-none select-none"
        tabIndex={-1}
        onMouseEnter={() => setPos(computePos())}
        onMouseLeave={() => setPos(null)}
        aria-label={title}
      >
        ⓘ
      </button>
      {pos && (
        <div
          role="tooltip"
          style={{
            position: 'fixed',
            top: pos.top,
            left: pos.left,
            transform: 'translate(-50%, -100%)',
            zIndex: 9999,
          }}
          className="w-44 bg-card border border-border rounded-lg p-3 shadow-lg pointer-events-none"
        >
          <p className="font-medium text-textPrimary mb-1 text-xs">{title}</p>
          <p className="text-textSecondary text-[11px]">{body}</p>
        </div>
      )}
    </span>
  )
}

// ── Sleep Analytics ──────────────────────────────────────────────────────────

const DOW_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** 0=Mon … 6=Sun from a YYYY-MM-DD doc date (parsed as LOCAL midnight). */
function dayOfWeekFromIsoDate(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return (dt.getDay() + 6) % 7;
}

interface SleepAnalyticsProps {
  metrics: HealthMetric[];
  ringGoals: HealthGoalDoc[] | null;
  summaryMetrics: HealthMetric[];
  summaryRange: TimeRange;
  onSummaryRangeChange: (r: TimeRange) => void;
}

/**
 * Two-part sleep section rendered when the Sleep KPI is selected:
 *   A. Avg Sleep by Day of Week — Recharts bar chart, bars colored by
 *      sleep-goal status when a goal is set.
 *   B. Bedtime / Wake Time / Duration table — circular-mean averaged
 *      bedtimes and wake times per weekday.
 */
function SleepAnalytics({
  metrics,
  ringGoals,
  summaryMetrics,
  summaryRange,
  onSummaryRangeChange,
}: SleepAnalyticsProps) {
  // ── Overall summary (circular-mean bedtime / wake, arithmetic mean duration) ──
  const summary = useMemo(() => {
    const minDays = summaryRange === "today" ? 1 : 3;
    const avgDuration = averageRecordedSleep(summaryMetrics, minDays);
    if (avgDuration === null) return null;

    const bedDates = summaryMetrics
      .filter((m): m is HealthMetric & { sleep_start: string } =>
        typeof m.sleep_start === "string"
      )
      .map((m) => new Date(m.sleep_start))
      .filter((d) => !Number.isNaN(d.getTime()));

    const wakeDates = summaryMetrics
      .filter((m): m is HealthMetric & { sleep_end: string } =>
        typeof m.sleep_end === "string"
      )
      .map((m) => new Date(m.sleep_end))
      .filter((d) => !Number.isNaN(d.getTime()));

    return {
      avgDuration,
      avgBedtime: circularMeanTime(bedDates),
      avgWakeTime: circularMeanTime(wakeDates),
    };
  }, [summaryMetrics, summaryRange]);

  const perDay = useMemo(() => {
    // index 0..6 = Mon..Sun
    const hours: number[][] = Array.from({ length: 7 }, () => []);
    const goals: Set<number>[] = Array.from({ length: 7 }, () => new Set());
    const bedStarts: Date[][] = Array.from({ length: 7 }, () => []);
    const wakeEnds: Date[][] = Array.from({ length: 7 }, () => []);

    for (const m of metrics) {
      const dow = dayOfWeekFromIsoDate(m.date);
      const duration = recordedHealthValue(m.sleep_total_hours);
      if (duration !== undefined) {
        hours[dow].push(duration);
        if (ringGoals) goals[dow].add(resolveGoalForDate(ringGoals, "sleep_total_hours", m.date));
      }
      if (m.sleep_start) {
        const d = new Date(m.sleep_start);
        if (!Number.isNaN(d.getTime())) bedStarts[dow].push(d);
      }
      if (m.sleep_end) {
        const d = new Date(m.sleep_end);
        if (!Number.isNaN(d.getTime())) wakeEnds[dow].push(d);
      }
    }

    return DOW_LABELS.map((day, dow) => {
      const hrs = hours[dow];
      const avgHours =
        hrs.length > 0 ? hrs.reduce((a, b) => a + b, 0) / hrs.length : null;
      const avgBed = circularMeanTime(bedStarts[dow]);
      const avgWake = circularMeanTime(wakeEnds[dow]);
      const goal = goals[dow].size === 1 ? [...goals[dow]][0] : undefined;
      return { day, dow, avgHours, avgBed, avgWake, goal };
    });
  }, [metrics, ringGoals]);

  const hasAnyHours = perDay.some((d) => d.avgHours !== null);
  const hasAnyTimes = perDay.some((d) => d.avgBed !== null || d.avgWake !== null);

  // On the single-day "Today" snapshot these are exact values, not averages.
  const isTodaySummary = summaryRange === "today";
  const bedtimeLabel = isTodaySummary ? "Bedtime" : "Avg Bedtime";
  const wakeLabel = isTodaySummary ? "Wake Time" : "Avg Wake Time";
  const durationLabel = isTodaySummary ? "Duration" : "Avg Duration";

  function statusFor(avgHours: number | null, goal: number | undefined): GoalStatus {
    return avgHours == null || goal === undefined ? "neutral" : evaluateMetricGoal(avgHours, goal, "higher");
  }

  return (
    <>
      <ChartCard
        title="SLEEP SUMMARY"
        actions={
          <TimeRangeSelector
            size="sm"
            options={SLEEP_SUMMARY_RANGE_OPTIONS}
            value={summaryRange}
            onChange={onSummaryRangeChange}
          />
        }
      >
        {summary === null ? (
          <div className="h-[72px] flex items-center justify-center">
            <p className="text-xs text-textSecondary">
              {isTodaySummary
                ? "No sleep data for today"
                : "Not enough sleep data for this range"}
            </p>
          </div>
        ) : (
          <div data-sleep-summary="" className="grid grid-cols-3 divide-x divide-border pt-1">
            <div className="pr-4">
              <p className="text-xl font-bold text-textPrimary tabular-nums">
                {formatTimeOfDay(summary.avgBedtime)}
              </p>
              <p className="text-[11px] text-textSecondary mt-0.5">{bedtimeLabel}</p>
            </div>
            <div className="px-4">
              <p className="text-xl font-bold text-textPrimary tabular-nums">
                {formatTimeOfDay(summary.avgWakeTime)}
              </p>
              <p className="text-[11px] text-textSecondary mt-0.5">{wakeLabel}</p>
            </div>
            <div className="pl-4">
              <p className="text-xl font-bold text-textPrimary tabular-nums">
                {duration(summary.avgDuration)}
              </p>
              <p className="text-[11px] text-textSecondary mt-0.5">{durationLabel}</p>
            </div>
          </div>
        )}
      </ChartCard>

      <ChartCard title="Bedtime & Wake Time">
        {!hasAnyTimes && !hasAnyHours ? (
          <div className="h-[180px] flex items-center justify-center">
            <p className="text-xs text-textSecondary">
              No bedtime / wake-time data yet
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
                  <th className="text-left py-2 pr-2">Day</th>
                  <th className="text-left py-2 px-2">
                    <span className="inline-flex items-center">
                      Avg Bedtime
                      <SleepColumnTooltip
                        title="Avg Bedtime"
                        body="The average time you went to bed the night before this day. e.g. Monday's bedtime = Sunday night"
                      />
                    </span>
                  </th>
                  <th className="text-left py-2 px-2">
                    <span className="inline-flex items-center">
                      Avg Wake Time
                      <SleepColumnTooltip
                        title="Avg Wake Time"
                        body="The average time you woke up on this day. e.g. Monday's wake time = Monday morning"
                      />
                    </span>
                  </th>
                  <th className="text-left py-2 pl-2">Avg Duration</th>
                </tr>
              </thead>
              <tbody>
                {perDay.map((row) => {
                  const status = statusFor(row.avgHours, row.goal);
                  const durationColor =
                    status === "neutral" ? "text-textPrimary" : statusColor(status);
                  return (
                    <tr key={row.day} className="border-t border-border">
                      <td className="py-2 pr-2 font-medium text-textPrimary">{row.day}</td>
                      <td className="py-2 px-2 text-textPrimary tabular-nums">
                        {formatTimeOfDay(row.avgBed)}
                      </td>
                      <td className="py-2 px-2 text-textPrimary tabular-nums">
                        {formatTimeOfDay(row.avgWake)}
                      </td>
                      <td className={`py-2 pl-2 tabular-nums font-semibold ${durationColor}`}>
                        {row.avgHours != null ? `${row.avgHours.toFixed(1)} hrs` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="text-[11px] text-textSecondary mt-2">
              Bedtime shown is the night before each day. Wake time is the morning of each day.
            </p>
          </div>
        )}
      </ChartCard>

      <ChartCard title="Avg Sleep by Day of Week">
        {!hasAnyHours ? (
          <div className="h-[180px] flex items-center justify-center">
            <p className="text-xs text-textSecondary">Not enough sleep data yet</p>
          </div>
        ) : (
          <SleepByDowChart
            data={perDay.map((d) => ({
              day: d.day,
              avg: d.avgHours,
              fill: statusChartColor(statusFor(d.avgHours, d.goal)),
            }))}
            domain={tightDomain(perDay.map((d) => d.avgHours)) ?? ["auto", "auto"]}
          />
        )}
      </ChartCard>
    </>
  );
}

/** Per-section "All / None" controls in the section header. */
function SectionActions({
  onSelectAll,
  onClear,
}: {
  onSelectAll: () => void;
  onClear: () => void;
}) {
  return (
    <div className="flex gap-3 text-xs text-textSecondary">
      <button
        type="button"
        onClick={onSelectAll}
        className="hover:text-primary transition-colors"
      >
        All
      </button>
      <button
        type="button"
        onClick={onClear}
        className="hover:text-danger transition-colors"
      >
        None
      </button>
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function HealthPage() {
  const healthActive = useHealthActivity();
  return healthActive ? <HealthPageContent /> : null;
}

function HealthPageContent() {
  const separateRunningHistory = useContext(RunningVo2Context) !== null;
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const userId = user?.uid ?? "";
  useClientPagePerformance("/health");
  useClientPerformanceMark("training:health:shell-visible", true);

  const { cache: metricsCache, hasLoadedRolling, pendingRanges, ensureRange } = useHealthData();
  const [localDay, setLocalDay] = useState(todayISO);
  const metrics = useMemo(() => metricsInCacheRange(metricsCache, healthRollingRange(localDay)).reverse(), [metricsCache, localDay]);
  const ytdMetrics = useMemo(() => metricsInCacheRange(metricsCache, { start: `${localDay.slice(0, 4)}-01-01`, end: localDay }), [metricsCache, localDay]);
  const hasResidentData = hasLoadedRolling || [...(metricsCache?.coverage.values() ?? [])].some(day => day.error === GARMIN_READ_ERROR);
  const [enteredWithResidentData] = useState(hasLoadedRolling);
  const rollingRange = healthRollingRange(localDay);
  const rollingError = [...(metricsCache?.coverage ?? [])].find(([date, coverage]) =>
    date >= rollingRange.start && date <= rollingRange.end && coverage.error)?.[1].error ?? null;
  // Resident refresh failures retain the existing console/error-metadata policy.
  const error = hasResidentData ? null : rollingError;
  const metricsInitialLoading = !hasResidentData && error === null;
  const metricsRefreshing = hasResidentData && pendingRanges.some(range => intersectRanges(range, rollingRange));
  const [allMetrics, setAllMetrics] = useState<HealthMetric[]>([]);
  const allFetchStatusRef = useRef<LazyRangeFetchStatus>("idle");
  const [hourlyHR, setHourlyHR] = useState<HourlyHeartRate | null>(null);
  const [hourlyFailed, setHourlyFailed] = useState(false);
  const [hourlyHRLoading, setHourlyHRLoading] = useState(true);
  const [goals, setGoals] = useState<HealthGoals | null>(null);
  const [goalsModalOpen, setGoalsModalOpen] = useState(false);

  // Page-local sources (including All-time and older Calendar months) require
  // both this mount generation and the authenticated epoch before publication.
  const pageGenerationRef = useRef(0);
  const pageMountedRef = useRef(false);
  useLayoutEffect(() => {
    const generation = pageGenerationRef.current + 1;
    pageGenerationRef.current = generation;
    pageMountedRef.current = true;
    return () => {
      pageGenerationRef.current = generation + 1;
      pageMountedRef.current = false;
      allFetchStatusRef.current = "idle";
    };
  }, []);
  const isPageCurrent = useCallback((generation: number) =>
    pageMountedRef.current && pageGenerationRef.current === generation && isSessionCurrent(sessionEpoch),
  [isSessionCurrent, sessionEpoch]);

  // ── Tabs + activity rings state ─────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<HealthTab>("today");
  const [wakeDate, setWakeDate] = useState<string | null>(null);
  const wakeDateInput = useRef<HTMLInputElement>(null);
  const recoveryTarget = useRef<GarminRecoveryFocus | "date" | null>(null);
  const [overviewPeriod, setOverviewPeriod] = useState<RingTimeframe>("30d");
  const [dayRings, setDayRings] = useState(false);
  const [analysisPeriod, setAnalysisPeriod] = useState<RingTimeframe>("30d");
  const [analysisEnd, setAnalysisEnd] = useState<string | null>(null);
  const [analysisDates, setAnalysisDates] = useState<CoveredRange>(() => ({ start: shiftISODate(localDay, -29), end: localDay }));
  const ringTimeframe = dayRings ? "today" : overviewPeriod;
  function setRingTimeframe(range: RingTimeframe) {
    setOverviewPeriod(range);
    setDayRings(range === "today");
  }
  const [custom, setCustom] = useState<CoveredRange>(() => ({ start: shiftISODate(localDay,-29), end: localDay }));
  const [explored, setExplored] = useState<Field>("sleep_total_hours");
  const [archiveGarminFailed, setArchiveGarminFailed] = useState(false);
  const [archiveState, setArchiveState] = useState<LazyRangeFetchStatus>("idle");
  const [retry, setRetry] = useState(0);
  const [origin, setOrigin] = useState<{ tab: HealthTab; index: number; scroll: number; open: boolean[] } | null>(null);
  const page = useRef<HTMLDivElement>(null);
  function rememberOrigin() {
    const controls = Array.from(page.current?.querySelectorAll("button, [role=button], input, select, a, summary, [role=slider]") ?? []);
    setOrigin({ tab: activeTab, index: controls.findIndex(el => el === document.activeElement), scroll: window.scrollY,
      open: Array.from(page.current?.querySelectorAll("details") ?? [], item => item.open) });
  }
  function returnToOrigin() {
    if (!origin) return;
    setActiveTab(origin.tab);
    setOrigin(null);
    requestAnimationFrame(() => {
      page.current?.querySelectorAll("details").forEach((item, index) => { item.open = !!origin.open[index]; });
      const controls = page.current?.querySelectorAll<HTMLElement>("button, [role=button], input, select, a, summary, [role=slider]");
      controls?.[origin.index]?.focus({ preventScroll: true });
      window.scrollTo(0, origin.scroll);
    });
  }
  const [ringMode, setRingMode] = useState<RingValueMode>("total");
  const [ringGoals, setRingGoals] = useState<HealthGoalDoc[]>([]);
  const [ringGoalsLoaded, setRingGoalsLoaded] = useState(false);
  const [ringGoalEditorOpen, setRingGoalEditorOpen] = useState(false);
  // Metric whose Trends section should be scrolled into view after a ring /
  // KPI-card click (or ?metric= deep link) lands on the Trends tab.
  const [pendingTrendMetric, setPendingTrendMetric] = useState<string | null>(
    null
  );
  const [selectedKpis, setSelectedKpis] = useState<Set<string>>(
    () => loadInitialSelectedKpis()
  );

  // Deep link support: /health?tab=trends&metric=steps (used by dashboard
  // ring clicks). Mirrors the coach page's useSearchParams pattern.
  const searchParams = useSearchParams();
  const calendarDate = searchParams.get("date");
  const queryString = searchParams.toString();
  const applyDeepLink = useEffectEvent(() => {
    const tab = searchParams.get("tab");
    if (tab === "today") setRingTimeframe("today");
    if (tab === "today" || tab === "overview") setActiveTab("today");
    if (tab === "recovery" || tab === "calendar" || tab === "trends") setActiveTab(tab);
    if (tab === "recovery") {
      const date = searchParams.get("date");
      if (date && isHealthDate(date) && date <= localDay) { setWakeDate(date); setAnalysisEnd(date); }
    }
    const hash = window.location.hash;
    const metric = searchParams.get("metric") ?? (hash.startsWith("#trend-") ? hash.slice(7) : null);
    if (metric && TREND_FIELDS.includes(metric)) {
      setActiveTab("trends");
      setSelectedKpis((prev) => {
        const next = new Set(prev);
        next.add(metric);
        return next;
      });
      setExplored(metric as Field);
      setPendingTrendMetric(metric);
    }
  });
  useEffect(() => { applyDeepLink(); }, [queryString]);

  // Date navigator — the day whose stats / 7-day / 30-day averages are shown
  // in the KPI tiles. Initialised null on first render to avoid SSR/client
  // hydration mismatch on timezone boundaries, then set to local today after
  // mount. Capped to a 30-day-back window.
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  // One-time fetch for user-defined health goals.
  useEffect(() => {
    if (!userId) return;
    const generation = pageGenerationRef.current;
    fetchHealthGoals(userId)
      .then(data => { if (isPageCurrent(generation)) setGoals(data); })
      .catch(err => { if (isPageCurrent(generation)) console.error("Health goals fetch error:", err); });
  }, [userId, isPageCurrent]);

  // One-time fetch for the effective-dated ring goal versions
  // (users/{uid}/healthGoals — separate from the settings doc above).
  useEffect(() => {
    if (!userId) return;
    const generation = pageGenerationRef.current;
    fetchRingGoalVersions(userId)
      .then(data => {
        if (isPageCurrent(generation)) {
          setRingGoals(data);
          setRingGoalsLoaded(true);
        }
      })
      .catch(err => { if (isPageCurrent(generation)) console.error("Ring goals fetch error:", err); });
  }, [userId, isPageCurrent]);

  // ── KPI graph selection (persisted in localStorage) ────────────────────
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        KPI_SELECTION_STORAGE_KEY,
        JSON.stringify([...selectedKpis])
      );
    } catch {
      // localStorage unavailable / quota — silent
    }
  }, [selectedKpis]);

  const selectAllInSection = useCallback((fields: readonly string[]) => {
    setSelectedKpis((prev) => {
      const next = new Set(prev);
      for (const f of fields) next.add(f);
      return next;
    });
  }, []);

  const clearSection = useCallback((fields: readonly string[]) => {
    setSelectedKpis((prev) => {
      const next = new Set(prev);
      for (const f of fields) next.delete(f);
      return next;
    });
  }, []);

  const sectionAnyActive = (fields: readonly string[]) =>
    fields.some((f) => selectedKpis.has(f));

  // Older Calendar months are demand-loaded and discarded with this page.
  // They never extend the retained rolling/YTD bounds or copy bounded rows.
  const [calendarPending, setCalendarPending] = useState<CoveredRange[]>([]);
  const [calendarCache, setCalendarCache] = useState(emptyHealthMetricsCache);
  const calendarCacheRef = useRef<HealthMetricsCache>(calendarCache);
  const calendarPendingRef = useRef(new Map<string, { range: CoveredRange; generation: number }>());
  const calendarRangeRef = useRef<CoveredRange | null>(null);

  const loadCalendarRange = useCallback((start: string, end: string): Promise<void> => {
    const generation = pageGenerationRef.current;
    if (!userId || !isPageCurrent(generation)) return Promise.resolve();
    const day = todayISO();
    const requested = { start, end: end < day ? end : day };
    if (requested.start > requested.end) return Promise.resolve();
    const bounds = healthRetentionRange(day);
    const bounded = ensureRange(requested);
    const outside = getUncoveredGaps({ ...calendarCacheRef.current, coveredRanges: [bounds] }, requested);
    const work: Promise<void>[] = [bounded];
    for (const range of outside) {
      for (const gap of getMissingOrStaleRanges(calendarCacheRef.current, range, Date.now())) {
        const reservations = [...calendarPendingRef.current.values()]
          .filter(request => request.generation === generation)
          .map(request => request.range).sort((a, b) => a.start.localeCompare(b.start));
        for (const missing of getUncoveredGaps({ ...calendarCacheRef.current, coveredRanges: reservations }, gap)) {
          const key = `${missing.start}:${missing.end}`;
          const request = { range: missing, generation };
          calendarPendingRef.current.set(key, request);
          setCalendarPending(ranges => [...ranges, missing]);
          work.push(fetchHealthMetricsRangeWithStatus(userId, missing.start, missing.end)
            .then(docs => {
              if (!isPageCurrent(generation)) return;
              const next = mergeHealthRead(calendarCacheRef.current, missing, docs);
              calendarCacheRef.current = next;
              setCalendarCache(next);
            })
            .catch(err => { if (!isPageCurrent(generation)) return;
              const next = recordRangeFailure(calendarCacheRef.current, missing, "Historical read failed");
              calendarCacheRef.current = next;
              setCalendarCache(next);
              console.error("[health calendar] range fetch error:", err); })
            .finally(() => {
              if (isPageCurrent(generation)) setCalendarPending(ranges => ranges.filter(item => item !== missing));
              if (isPageCurrent(generation) && calendarPendingRef.current.get(key) === request) calendarPendingRef.current.delete(key);
            }));
        }
      }
    }
    return Promise.all(work).then(() => undefined);
  }, [userId, ensureRange, isPageCurrent]);

  const handleCalendarRange = useCallback((start: string, end: string) => {
    calendarRangeRef.current = { start, end };
    void loadCalendarRange(start, end);
  }, [loadCalendarRange]);

  const calendarMetricsLive = useMemo(() => {
    const byDate = new Map<string, HealthMetric>();
    const bounds = healthRetentionRange(localDay);
    for (const [date, entry] of calendarCache.entries) {
      if (!intersectRanges({ start: date, end: date }, bounds)) byDate.set(date, entry.metrics);
    }
    for (const [date, entry] of metricsCache?.entries ?? []) byDate.set(date, entry.metrics);
    return byDate;
  }, [metricsCache, calendarCache, localDay]);

  // Ring / KPI-card click → Trends tab, with the metric's chart selected
  // and scrolled into view once it has rendered.
  function goToTrend(field: string) {
    if (activeTab !== "trends") rememberOrigin();
    setExplored(field as Field);
    setSelectedKpis((prev) => {
      const next = new Set(prev);
      next.add(field);
      return next;
    });
    setActiveTab("trends");
    setPendingTrendMetric(field);
  }

  useEffect(() => {
    if (activeTab !== "trends") return;
    if (!pendingTrendMetric) return;
    const legacy = window.location.hash === "#trend-" + pendingTrendMetric;
    const id = legacy ? "trend-" + pendingTrendMetric : "metric-explorer";
    // Defer one tick so the Trends tab (and the newly selected chart) has
    // rendered before we measure/scroll.
    const t = setTimeout(() => {
      const target = document.getElementById(id);
      if (!target) return;
      if (legacy) {
        document.getElementById("health-details")?.setAttribute("open", "");
        target.closest("details")?.setAttribute("open", "");
        target.tabIndex = -1;
      }
      target.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: "start" });
      setPendingTrendMetric(null);
    }, 100);
    return () => clearTimeout(t);
  }, [activeTab, pendingTrendMetric, metricsInitialLoading, archiveState]);

  // ── Time range filter (global + per-chart overrides) ──────────────────
  // Global range persisted in localStorage. Per-chart overrides live in a
  // Map keyed by chart id; when the global range changes we clear overrides
  // so every chart snaps back to the new global (spec: "sync all chart
  // ranges to global on globalRange change").
  const [globalRange, setGlobalRange] = useState<TimeRange>(
    () => loadInitialGlobalRange()
  );
  const [chartRanges, setChartRanges] = useState<Record<string, TimeRange>>({});

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(TIME_RANGE_STORAGE_KEY, globalRange);
    } catch {
      // silent
    }
  }, [globalRange]);
  const changeGlobalRange = useCallback((range: TimeRange) => {
    if (range === globalRange) return;
    setGlobalRange(range);
    setChartRanges({});
  }, [globalRange]);

  const rangeFor = useCallback(
    (key: string): TimeRange => chartRanges[key] ?? globalRange,
    [chartRanges, globalRange]
  );

  const setChartRange = useCallback((key: string, range: TimeRange) => {
    setChartRanges((prev) => ({ ...prev, [key]: range }));
  }, []);

  const trendRanges = Object.values(chartRanges);
  const needsTrendYtd =
    activeTab === "trends" &&
    (globalRange === "ytd" || trendRanges.some((range) => range === "ytd"));
  const needsTrendAll = (activeTab === "trends" &&
    (globalRange === "all" || trendRanges.some((range) => range === "all"))) ||
    (activeTab === "today" && overviewPeriod === "all") ||
    (activeTab === "recovery" && analysisPeriod === "all");
  const needsRingYtd = (activeTab === "today" && overviewPeriod === "ytd") ||
    (activeTab === "recovery" && analysisPeriod === "ytd");
  const recoveryEnd = analysisEnd ?? localDay;
  const recoveryYtdEnd = activeTab === "recovery" && analysisPeriod === "ytd" ? analysisEnd : null;
  const anchorDate = selectedDate ?? localDay;

  // Activation, visibility and day rollover use the same freshness/overlap
  // coordinator. The mounted page owns these triggers, not retained residency.
  const requestCurrentRanges = useCallback((forceRolling = false): Promise<void> => {
    if (!isPageCurrent(pageGenerationRef.current)) return Promise.resolve();
    const day = todayISO();
    const minimum = shiftISODate(day, -30);
    const anchor = !selectedDate || selectedDate === localDay
      ? day : selectedDate < minimum ? minimum : selectedDate;
    setLocalDay(day);
    setSelectedDate(previous => {
      if (!previous || previous === localDay) return day;
      return previous < minimum ? minimum : previous;
    });
    const work = [ensureRange(healthRollingRange(day), forceRolling)];
    if (needsTrendYtd) work.push(ensureRange({ start: `${day.slice(0, 4)}-01-01`, end: day }));
    if (needsRingYtd) {
      const end = activeTab === "recovery" ? recoveryYtdEnd ?? day : anchor;
      if (end.slice(0, 4) + "-01-01" >= healthRetentionRange(day).start) work.push(ensureRange({ start: end.slice(0, 4) + "-01-01", end }));
    }
    if (activeTab === "calendar" && calendarRangeRef.current) {
      const range = calendarRangeRef.current;
      work.push(loadCalendarRange(range.start, range.end));
    }
    return work.length === 1 ? work[0] : Promise.all(work).then(() => undefined);
  }, [ensureRange, localDay, selectedDate, needsTrendYtd, needsRingYtd, recoveryYtdEnd, activeTab, loadCalendarRange, isPageCurrent]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) void requestCurrentRanges(); });
    return () => { cancelled = true; };
  }, [requestCurrentRanges]);
  // Cache timestamps supply the 30-second floor. A new local day must still be
  // recognized when visibility resumes less than 30 seconds after midnight.
  useRefetchOnFocus(requestCurrentRanges, 0);
  const refreshMetrics = useCallback(() => requestCurrentRanges(true), [requestCurrentRanges]);

  // One calendar-boundary timer while Health is mounted; no polling or inactive
  // Health activity. Visibility/activation covers suspended timers as well.
  useEffect(() => {
    const now = new Date();
    const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = setTimeout(() => { void requestCurrentRanges(); }, nextDay.getTime() - now.getTime());
    return () => clearTimeout(timer);
  }, [localDay, requestCurrentRanges]);

  // All-time remains the existing unbounded query, activated only by a
  // visible consumer. Overview requires explicit selection. Errors can retry after the range/tab is chosen
  // again because only loading/success are terminal for the current mount.
  useEffect(() => {
    if (
      !userId ||
      !needsTrendAll ||
      allFetchStatusRef.current === "loading" ||
      allFetchStatusRef.current === "success"
    ) {
      return;
    }

    const generation = pageGenerationRef.current;
    allFetchStatusRef.current = "loading";
    void Promise.resolve().then(() => { if (isPageCurrent(generation)) setArchiveState("loading"); });
    fetchAllHealthMetricsWithStatus(userId)
      .then((data) => {
        if (!isPageCurrent(generation)) return;
        setAllMetrics(data.metrics);
        setArchiveGarminFailed(data.garminStatus === "failed");
        setArchiveState("success");
        allFetchStatusRef.current = data.garminStatus === "failed" ? "error" : "success";
      })
      .catch((err) => {
        if (!isPageCurrent(generation)) return;
        allFetchStatusRef.current = "error";
        setArchiveState("error");
        console.error("All-time health metrics error:", err);
      });
  }, [userId, needsTrendAll, isPageCurrent, retry]);

  // One-time fetch for hourly heart rate averages
  useEffect(() => {
    if (!userId) return;
    const generation = pageGenerationRef.current;
    fetchHourlyHeartRate(userId)
      .then(data => { if (isPageCurrent(generation)) setHourlyHR(data); })
      .catch(err => { if (isPageCurrent(generation)) { setHourlyFailed(true); console.error("Hourly HR fetch error:", err); } })
      .finally(() => { if (isPageCurrent(generation)) setHourlyHRLoading(false); });
  }, [userId, isPageCurrent]);

  const recoveryRecords = useMemo(() => {
    const byDate = new Map(calendarMetricsLive);
    for (const record of allMetrics) {
      if (isHealthDate(record.date) && record.date <= localDay && !byDate.has(record.date) &&
        metricsCache?.coverage.get(record.date)?.lastSuccessAt == null &&
        calendarCache.coverage.get(record.date)?.lastSuccessAt == null) {
        byDate.set(record.date, record);
      }
    }
    return byDate;
  }, [calendarMetricsLive, allMetrics, calendarCache, metricsCache, localDay]);
  const wakeDateMin = useMemo(() => {
    let first = healthRollingRange(localDay).start;
    for (const date of recoveryRecords.keys()) {
      if (date < first) first = date;
    }
    return wakeDate && wakeDate < first ? wakeDate : first;
  }, [recoveryRecords, localDay, wakeDate]);
  const history = useMemo(() => Array.from(recoveryRecords.values())
    .filter(row => isHealthDate(row.date) && row.date <= localDay)
    .sort((a,b) => a.date.localeCompare(b.date)), [localDay, recoveryRecords]);
  const overviewRange = useMemo(() =>
    reportingPeriod(overviewPeriod, overviewPeriod === "custom" ? localDay : anchorDate, history, custom)
      ?? { start: anchorDate, end: anchorDate }, [overviewPeriod, localDay, anchorDate, custom, history]);
  const inspectedDate = wakeDate ?? localDay;
  const pendingHealthRanges = [...pendingRanges, ...calendarPending];
  const coverage = metricsCache?.coverage.get(inspectedDate) ?? calendarCache.coverage.get(inspectedDate);
  const wakeReadStatus = coverage?.error ? "error"
    : pendingHealthRanges.some(({ start, end }) => inspectedDate >= start && inspectedDate <= end) ? "pending"
      : coverage?.lastSuccessAt != null || archiveState === "success" || recoveryRecords.has(inspectedDate) ? "loaded" : "unloaded";

  function selectWakeDate(date: string) {
    if (isHealthDate(date) && date >= wakeDateMin && date <= localDay) setWakeDate(date);
  }

  function openWakeDate(date: string, focus?: GarminRecoveryFocus) {
    if (!isHealthDate(date) || date > localDay) return;
    if (activeTab !== "recovery") rememberOrigin();
    recoveryTarget.current = focus ?? "date";
    setWakeDate(date);
    // Inspecting a plotted observation keeps its reporting interval intact.
    if (activeTab === "today") {
      setAnalysisPeriod(overviewPeriod);
      setAnalysisEnd(overviewRange.end);
      setAnalysisDates(custom);
    } else if (activeTab === "trends") {
      setAnalysisPeriod(globalRange);
      setAnalysisEnd(focus ? anchorDate : localDay);
    } else {
      setAnalysisEnd(date);
      setAnalysisPeriod("30d");
    }
    setActiveTab("recovery");
  }

  useEffect(() => {
    const focus = recoveryTarget.current;
    if (activeTab !== "recovery" || !focus) return;
    const target = focus === "date" ? wakeDateInput.current : document.getElementById("recovery-" + focus);
    if (!target) return;
    recoveryTarget.current = null;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "start" });
  }, [activeTab, wakeDate]);

  // Stats for the selected day. The rolling 90-day query covers the 30-day-back
  // navigation cap, so we filter from cached data — no extra query needed.
  const today = useMemo(() => {
    const doc = metrics.find(m => m.date === anchorDate);
    return doc ? { ...doc } : null;
  }, [metrics, anchorDate]);
  const windowStart7 = shiftISODate(anchorDate, -6);
  const windowStart30 = shiftISODate(anchorDate, -29);
  const last7 = metrics.filter(
    (m) => m.date >= windowStart7 && m.date <= anchorDate
  );
  const last30 = metrics.filter(
    (m) => m.date >= windowStart30 && m.date <= anchorDate
  );

  const trendPeriod = reportingPeriod(globalRange, localDay, history);
  // Like the daily KPIs, use the Overview day navigator for historical inspection.
  // Keep the Explorer and saved charts on their existing ranges.
  const recoveryTrendPeriod = reportingPeriod(globalRange, anchorDate, history);
  const bodyRows = filterMetricsByRange(history, globalRange, localDay)
    .filter(row => isValidWeight(row.weight_lbs));
  const body = bodyRows.at(-1);
  const bodyWindow = (rows: HealthMetric[]) => rows.filter(row => trendPeriod && row.date >= trendPeriod.start && isValidWeight(row.weight_lbs));

  // Averages (weight uses isValidWeight filter)
  const a7 = (key: Field) =>
    avg(last7.flatMap(row => reading(row, key) ?? []));
  const a30 = (key: Field) =>
    avg(last30.flatMap(row => reading(row, key) ?? []));

  const a7Weight = avg(
    bodyWindow(last7).map((m) => m.weight_lbs).filter(isValidWeight)
  );
  const a30Weight = avg(
    bodyWindow(last30).map((m) => m.weight_lbs).filter(isValidWeight)
  );

  // ── Ring timeframe ranges + period values (Today tab) ───────────────────
  // All ranges are to-date, ending at the anchor date (= today unless the
  // user stepped back with the day navigator). YTD = Jan 1 → anchor.
  const analysisRange = reportingPeriod(analysisPeriod, analysisPeriod === "custom" ? localDay : recoveryEnd, history, analysisDates);
  const ringRange = useMemo(() => dayRings ? { start: overviewRange.end, end: overviewRange.end } : overviewRange,
    [dayRings, overviewRange]);
  const isTodayTimeframe = ringRange.start === ringRange.end;

  const garminGaps = useMemo(() => failedGarminRanges(metricsCache, calendarCache), [metricsCache, calendarCache]);
  const garminFailed = useCallback((start: string, end: string) => {
    if (archiveGarminFailed && needsTrendAll && healthSourceLabel(start, end, garminMergeEnabled()) !== "Apple Health") return true;
    return garminGaps.some(range => intersectRanges(range, { start, end }));
  }, [garminGaps, archiveGarminFailed, needsTrendAll]);
  const showAvg = ringMode === "avg" && !isTodayTimeframe;
  const weekly = ringTimeframe === "today" || ringTimeframe === "week";
  const ringFailure = garminFailed(ringRange.start, ringRange.end);
  const tickEnd = ringTimeframe === "ytd" ? anchorDate.slice(0,4) + "-12-31"
    : ringTimeframe === "week" ? weekToDateWindow(anchorDate).weekEnd : ringRange.end;
  const pace = isTodayTimeframe ? undefined : onPaceFraction(ringRange.start, tickEnd, localDay);
  const intensityFailed = weekly ? garminFailed(intensityStart(ringRange.end), ringRange.end) : ringFailure;
  const ringData = displayRings(history, ringGoals, ringRange.start, ringRange.end, {
    weekly, failed: ringFailure, intensityFailed,
  })
    .map(row => ({ ...row, onPaceFraction: row.hidePercent ? undefined : pace }));
  const ringCards = ringData.length === 4 ? ringData :
    RING_KPI_ORDER.flatMap(metric => ringData.find(row => row.metric === metric) ?? []);
  const showLegacy = (range: CoveredRange | null) => !range ||
    healthSourceLabel(range.start, range.end, garminMergeEnabled()) !== "Garmin";
  const dailyFailure = garminFailed(windowStart30, anchorDate);
  function trendFailure(key: string) {
    const range = reportingPeriod(rangeFor(key), localDay, history);
    return range && garminFailed(range.start, range.end);
  }
  const legacyTiles = showLegacy(trendPeriod);
  const hash = typeof window === "undefined" ? "" : window.location.hash;
  const legacyLink = searchParams.get("metric") ?? (hash.startsWith("#trend-") ? hash.slice(7) : null);
  function showActivityChart(key: string) {
    return key !== "stand_hours" && key !== "exercise_mins" || legacyLink === key ||
      showLegacy(reportingPeriod(rangeFor(key), localDay, history));
  }
  const explorerField = !legacyTiles && (explored === "stand_hours" || explored === "exercise_mins") && legacyLink !== explored
    ? "steps" : explored;
  const activityCharts = ACTIVITY_KPIS.filter(showActivityChart);
  const visibleActivity = ACTIVITY_KPIS.filter(key => legacyTiles || (key !== "stand_hours" && key !== "exercise_mins"));

  // Per-chart data slice: given the effective range + an accessor, build
  // the Recharts {date, value}[] series + tight Y-axis domain.
  const buildSlice = useCallback(
    (
      key: string,
      accessor: (m: HealthMetric) => number | undefined
    ): {
      data: { date: string; value: number | undefined }[];
      domain: [number, number] | undefined;
      range: TimeRange;
    } => {
      const range = rangeFor(key);
      const src = sourceForRange(range, metrics, ytdMetrics, history);
      const filtered = filterMetricsByRange(src, range, localDay);
      const values = new Map(filtered.map(m => [m.date, accessor(m)]));
      const bounds = reportingPeriod(range, localDay, src);
      const data = range === "all" ? filtered.flatMap((row, i) => {
        const previous = filtered[i-1];
        const gap = previous && shiftISODate(previous.date, 1) !== row.date;
        return [...(gap ? [{ date: shiftISODate(previous.date, 1), value: undefined }] : []),
          { date: row.date, value: accessor(row) }];
      }) :
        bounds && activeTab === "trends" ? eachDate(bounds.start, bounds.end)
        .map(date => ({ date, value: values.get(date) })) : [];
      const domain = tightDomain(data.map((d) => d.value));
      return { data, domain, range };
    },
    [rangeFor, metrics, ytdMetrics, history, localDay, activeTab]
  );

  // Chart slices — one per selectable KPI. Sleep analytics uses the sleep
  // slice's range too so bedtime/wake analysis follows the same filter.
  const weightSlice     = buildSlice("weight_lbs", (m) => isValidWeight(m.weight_lbs) ? m.weight_lbs : undefined);
  const bmiSlice        = buildSlice("bmi", (m) => reading(m, "bmi"));
  const hrSlice         = buildSlice("resting_hr", (m) => reading(m, "resting_hr"));
  const stepsSlice      = buildSlice("steps", (m) => m.steps);
  const exerciseSlice   = buildSlice("exercise_mins", (m) => m.exercise_mins);
  const moveCalSlice    = buildSlice("move_calories", (m) => m.move_calories);
  const standSlice      = buildSlice("stand_hours", (m) => m.stand_hours);
  const sleepSlice      = buildSlice("sleep_total_hours", (m) => m.sleep_total_hours);
  const awakeSlice      = buildSlice("sleep_awake_mins", (m) => m.sleep_awake_mins);
  const brushSlice      = buildSlice("brush_count", (m) => m.brush_count);
  const avgBrushSlice   = buildSlice("brush_avg_duration_mins", (m) => m.brush_avg_duration_mins);

  // Sleep analytics operates on the same filtered data slice as the sleep
  // KPI so bedtime/wake averages respect the user's range selection.
  const sleepAnalyticsMetrics = useMemo(() => {
    const range = rangeFor("sleep_total_hours");
    return filterMetricsByRange(
      sourceForRange(range, metrics, ytdMetrics, history),
      range,
      localDay
    );
  }, [rangeFor, metrics, ytdMetrics, history, localDay]);

  // Sleep summary tile has its own independent range override.
  const sleepSummaryMetrics = useMemo(() => {
    const range = rangeFor("sleep_summary");
    return filterMetricsByRange(
      sourceForRange(range, metrics, ytdMetrics, history),
      range,
      localDay
    );
  }, [rangeFor, metrics, ytdMetrics, history, localDay]);

  const sleepBounds = activeTab === "trends" ? reportingPeriod(sleepSlice.range, localDay, history) : null;
  const archivedSleepDates = sleepSlice.range === "all"
    ? sleepAnalyticsMetrics.filter((record) => isHealthDate(record.date) && recordedHealthValue(record.sleep_total_hours) !== undefined)
        .map((record) => record.date) : undefined;
  const sleepDays = sleepBounds ? sleepEvidence(
    sleepAnalyticsMetrics, sleepBounds, ringGoalsLoaded ? ringGoals : null, archivedSleepDates,
  ) : [];
  const sleepCovered = sleepSlice.range !== "all" && sleepBounds &&
    metricsCache && getUncoveredGaps(metricsCache, sleepBounds).length === 0;
  const awakeBounds = activeTab === "trends" ? reportingPeriod(awakeSlice.range, localDay, history) : null;
  const awakeByDate = new Map(awakeSlice.data.map((row) => [row.date, recordedHealthValue(row.value)]));
  const awakeDays = awakeSlice.range === "all"
    ? awakeSlice.data.filter((row) => isHealthDate(row.date) && recordedHealthValue(row.value) !== undefined)
    : awakeBounds ? eachDate(awakeBounds.start, awakeBounds.end).map((date) => ({ date, value: awakeByDate.get(date) })) : [];
  const vo2Slice = buildSlice("vo2_max", (m) => reading(m, "vo2_max"));

  // Hourly HR chart data
  const hourlyHRChartData = useMemo(() => {
    if (!hourlyHR) return [];
    return Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: formatHour(hour),
      bpm: hourlyHR.hourlyAvgBpm[String(hour)] ?? null,
    })).filter((d): d is { hour: number; label: string; bpm: number } => d.bpm !== null);
  }, [hourlyHR]);

  const hourlyHRDomain = useMemo((): [number, number] | undefined => {
    const vals = hourlyHRChartData.map((d) => d.bpm);
    if (vals.length < 2) return undefined;
    return [Math.floor(Math.min(...vals) - 3), Math.ceil(Math.max(...vals) + 3)];
  }, [hourlyHRChartData]);

  const hourlyHRLastSync = useMemo(() => {
    if (!hourlyHR?.updatedAt) return null;
    const ts = hourlyHR.updatedAt.toDate();
    return ts.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }, [hourlyHR]);

  // ── Goal-driven status + display text per metric ───────────────────────
  function statusOrNeutral<T>(
    enabled: T | undefined,
    compute: (g: T) => GoalStatus
  ): GoalStatus {
    return enabled ? compute(enabled) : "neutral";
  }

  // The saved KPI panel keeps daily context independently of Overview.
  const dispWeight = reading(body, "weight_lbs");
  const dispBmi = reading(body, "bmi");
  const dispRestingHr = reading(today ?? undefined, "resting_hr");
  const dispSteps = today?.steps;
  const dispExercise = today?.exercise_mins;
  const dispMoveCal = today?.move_calories;
  const dispStand = today?.stand_hours;
  const dispSleep = recordedHealthValue(today?.sleep_total_hours);
  const dispAwake = today?.sleep_awake_mins;
  const dispBrushCount = today?.brush_count;
  const dispAvgBrush = today?.brush_avg_duration_mins;
  const tfSubtitle = anchorDate;
  const weightStatus: GoalStatus = statusOrNeutral(goals?.weight, (g) =>
    dispWeight !== undefined
      ? evaluateWeightGoal(dispWeight, g.goal, g.tolerance, g.warningPct, g.dangerPct)
      : "neutral"
  );
  const weightGoalText = goals?.weight
    ? `Goal: ${(goals.weight.goal - goals.weight.tolerance).toFixed(1)}–${(goals.weight.goal + goals.weight.tolerance).toFixed(1)} lbs`
    : undefined;

  const bmiStatus: GoalStatus = statusOrNeutral(goals?.bmi, (g) =>
    dispBmi !== undefined
      ? evaluateBMIGoal(dispBmi, g.min, g.max, g.warningPct, g.dangerPct)
      : "neutral"
  );
  const bmiGoalText = goals?.bmi
    ? `Goal: ${goals.bmi.min}–${goals.bmi.max}`
    : undefined;

  const hrStatus: GoalStatus = statusOrNeutral(goals?.restingHR, (g) =>
    dispRestingHr !== undefined
      ? evaluateMetricGoal(dispRestingHr, g.goal, "lower", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const hrGoalText = goals?.restingHR
    ? `Goal: ≤${goals.restingHR.goal} bpm`
    : undefined;

  const stepsStatus: GoalStatus = statusOrNeutral(goals?.steps, (g) =>
    dispSteps !== undefined
      ? evaluateMetricGoal(dispSteps, g.goal, "higher", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const stepsGoalText = goals?.steps
    ? `Goal: ≥${Math.round(goals.steps.goal).toLocaleString()} steps`
    : undefined;

  const periodSleepGoals = ringGoalsLoaded ? sleepEvidence([], { start: anchorDate, end: anchorDate }, ringGoals) : [];
  const resolvedSleepGoal = uniformSleepGoal(periodSleepGoals);
  const sleepStatus = dispSleep === undefined || resolvedSleepGoal === undefined
    ? "neutral" : evaluateMetricGoal(dispSleep, resolvedSleepGoal, "higher");
  const sleepGoalText = resolvedSleepGoal === undefined
    ? periodSleepGoals.length ? "Goal varies by wake date" : undefined
    : `Goal: ≥${resolvedSleepGoal} h`;

  const brushingStatus: GoalStatus = statusOrNeutral(goals?.brushing, (g) =>
    dispBrushCount !== undefined
      ? evaluateMetricGoal(dispBrushCount, g.goal, "higher", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const brushingGoalText = goals?.brushing
    ? `Goal: ≥${goals.brushing.goal}/day`
    : undefined;

  // ── Five remaining metrics (extended schema) ──────────────────────────
  const exerciseStatus: GoalStatus = statusOrNeutral(goals?.exerciseMins, (g) =>
    dispExercise !== undefined
      ? evaluateMetricGoal(dispExercise, g.goal, "higher", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const exerciseGoalText = goals?.exerciseMins
    ? `Goal: ≥${goals.exerciseMins.goal} mins`
    : undefined;

  const moveCalStatus: GoalStatus = statusOrNeutral(goals?.moveCalories, (g) =>
    dispMoveCal !== undefined
      ? evaluateMetricGoal(dispMoveCal, g.goal, "higher", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const moveCalGoalText = goals?.moveCalories
    ? `Goal: ≥${Math.round(goals.moveCalories.goal).toLocaleString()} kcal`
    : undefined;

  const standStatus: GoalStatus = statusOrNeutral(goals?.standHours, (g) =>
    dispStand !== undefined
      ? evaluateMetricGoal(dispStand, g.goal, "higher", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const standGoalText = goals?.standHours
    ? `Goal: ≥${goals.standHours.goal} hrs`
    : undefined;

  // Awake mins — lower is better
  const awakeStatus: GoalStatus = statusOrNeutral(goals?.awakeMins, (g) =>
    dispAwake !== undefined
      ? evaluateMetricGoal(dispAwake, g.goal, "lower", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const awakeGoalText = goals?.awakeMins
    ? `Goal: ≤${goals.awakeMins.goal} mins`
    : undefined;

  const avgBrushStatus: GoalStatus = statusOrNeutral(goals?.avgBrushMins, (g) =>
    dispAvgBrush !== undefined
      ? evaluateMetricGoal(dispAvgBrush, g.goal, "higher", g.warningPct, g.dangerPct)
      : "neutral"
  );
  const avgBrushGoalText = goals?.avgBrushMins
    ? `Goal: ≥${goals.avgBrushMins.goal} mins`
    : undefined;

  // Last synced
  const lastSynced = today?.syncedAt
    ? new Date(today.syncedAt).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

  useClientPerformanceMark(
    "training:health:usable",
    !metricsInitialLoading && error === null,
    {
      measureFrom: "training:auth-ready",
      measureName: "training:health:usable-duration",
    }
  );
  useClientPerformanceMark(
    "training:health:data-ready",
    !metricsInitialLoading && error === null,
    { detail: { cacheSource: enteredWithResidentData ? "local-cache" : "server" } }
  );

  if (metricsInitialLoading) {
    return <HealthSkeleton />;
  }

  if (error) {
    return (
      <div className={styles.health}>
        <div role="alert" className={styles.notice}>
          <span>Error loading health data. Try again to view measurements.</span>
          <button type="button" onClick={() => void refreshMetrics()}>Retry</button>
        </div>
      </div>
    );
  }

  const archiveWaiting = needsTrendAll && archiveState !== "success";
  const overviewLoaded = ringFailure || (archiveState === "success" && !archiveGarminFailed) || eachDate(overviewRange.start, overviewRange.end)
    .every(day => (metricsCache?.coverage.get(day) ?? calendarCache.coverage.get(day))?.lastSuccessAt != null);
  const failed = [...(metricsCache?.coverage ?? []), ...calendarCache.coverage].some(([date, day]) =>
    day.error && day.error !== GARMIN_READ_ERROR && (activeTab === "calendar" || activeTab === "recovery" && (date === inspectedDate || (analysisRange && date >= analysisRange.start && date <= analysisRange.end)) ||
      activeTab === "trends" && trendPeriod && date >= trendPeriod.start ||
      activeTab === "today" && date >= overviewRange.start && date <= overviewRange.end));
  const overviewFailed = garminFailed(overviewRange.start, overviewRange.end);
  const failedGarmin = (needsTrendAll && archiveGarminFailed) || garminGaps.length > 0;
  function retryGarmin() {
    for (const gap of garminGaps) void loadCalendarRange(gap.start, gap.end);
    if (archiveGarminFailed && needsTrendAll) setRetry(n => n + 1);
  }
  const hasReadings = history.some(row => row.date >= overviewRange.start && row.date <= overviewRange.end &&
    (fields.some(key => reading(row, key) !== undefined) ||
      readGarminRecoveryValue(row, row.date, "stress_avg", garminMergeEnabled()) !== undefined ||
      readGarminRecoveryValue(row, row.date, "body_battery_latest", garminMergeEnabled()) !== undefined));
  const comparisonRange = activeTab === "today" ? overviewRange : activeTab === "trends" ? trendPeriod : null;
  const checkedAt = new Date().getTime();
  const retained = failed || metricsRefreshing || (!!comparisonRange && (() => {
    const current = eachDate(comparisonRange.start, comparisonRange.end);
    return [...current, ...previousDates(comparisonRange.start, current.length)].some(day => {
      const cache = metricsCache?.coverage.has(day) ? metricsCache : calendarCache;
      const status = healthDateStatus(cache, day, checkedAt);
      return status === "stale" || status === "error";
    });
  })());
  function dayStatus(date: string): GarminRecoveryDayStatus {
    const cache = metricsCache?.coverage.has(date) ? metricsCache : calendarCache;
    const day = cache.coverage.get(date);
    const pending = pendingHealthRanges.some(r => date >= r.start && date <= r.end);
    if (day?.error === GARMIN_READ_ERROR) return pending ? "pending" : "failed";
    if (day?.lastSuccessAt != null) {
      return pending || day.error || healthDateStatus(cache, date, checkedAt) === "stale" ? "retained" : "loaded";
    }
    if (pending) return "pending";
    if (day?.error) return "failed";
    if (archiveState === "success") return archiveGarminFailed ? "failed" : "loaded";
    if (archiveWaiting) return archiveState === "error" ? "failed" : "pending";
    return "unloaded";
  }
  const garmin = { dayStatus, garminEnabled: garminMergeEnabled(), records: recoveryRecords, today: localDay };
  const evidence = { retained, records: recoveryRecords, goals: ringGoalsLoaded ? ringGoals : null, today: localDay };
  return (
    <div ref={page} className={styles.health + " mx-auto w-full min-w-0 max-w-[1300px] sm:p-2"}>
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-textPrimary">Health</h1>
          {lastSynced && (
            <p className="text-xs text-textSecondary mt-0.5 flex items-center gap-1">
              <RefreshCw className="w-3 h-3" />
              Apple Health synced {lastSynced}
            </p>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void refreshMetrics()}
            disabled={metricsInitialLoading || metricsRefreshing}
            aria-label="Refresh metrics"
            title="Refresh metrics"
            className="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-surface text-textSecondary hover:text-textPrimary transition-colors disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${metricsRefreshing ? "animate-spin" : ""}`}
            />
          </button>
          {activeTab === "today" && overviewPeriod !== "custom" && selectedDate && (() => {
            const todayStr = todayISO();
            const minDate = shiftISODate(todayStr, -30);
            const atToday = selectedDate === todayStr;
            const atMinBound = selectedDate <= minDate;
            return (
              <div className="flex items-center gap-1 text-sm text-textSecondary">
                {!atMinBound ? (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDate((d) => shiftISODate(d ?? todayStr, -1))
                    }
                    aria-label="Previous day"
                    className="p-2 rounded hover:bg-surface hover:text-textPrimary transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                ) : (
                  // Reserve space to keep the date label position stable
                  <span className="w-6" aria-hidden />
                )}
                <span className="tabular-nums min-w-[72px] text-center">
                  {formatDateOrdinal(selectedDate)}
                </span>
                {!atToday ? (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedDate((d) => shiftISODate(d ?? todayStr, 1))
                    }
                    aria-label="Next day"
                    className="p-2 rounded hover:bg-surface hover:text-textPrimary transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                ) : (
                  <span className="w-6" aria-hidden />
                )}
              </div>
            );
          })()}
          {activeTab === "trends" && (
            <>
              <div className="hidden sm:block"><TimeRangeSelector value={globalRange} onChange={changeGlobalRange} /></div>
              <div className="sm:hidden"><ReportingPeriodSelector label="Period" options={TIME_RANGE_OPTIONS.map(value => ({ value, label: TIME_RANGE_LABELS[value] }))} value={globalRange} onChange={changeGlobalRange} /></div>
              <button
                type="button"
                onClick={() => setGoalsModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border text-sm text-textPrimary hover:bg-surface transition-colors"
              >
                <Target className="w-4 h-4 text-textSecondary" />
                Set Goals
              </button>
            </>
          )}
        </div>
      </div>

      {/* Health views */}
      <div className="mb-3">
        <HealthTabsBar value={activeTab} onChange={tab => { setOrigin(null); setActiveTab(tab); }} />
      </div>

      {origin && origin.tab !== activeTab && <button type="button" className="mb-2 text-primary" onClick={returnToOrigin}>
        ← Back to {HEALTH_TABS.find(item => item.value === origin.tab)?.label}</button>}
      {metricsRefreshing && <p role="status" className={styles.notice}>Refreshing measurements · showing retained data.</p>}
      {retained && !failed && !failedGarmin && !metricsRefreshing && <p role="status" className={styles.notice}>
        Retained measurements may be stale. Comparisons are paused.
      </p>}
      {failedGarmin && <p role="alert" className={styles.notice}>
        <span>Couldn&apos;t load Garmin health.</span>
        <button type="button" onClick={retryGarmin}>Retry</button>
      </p>}
      {failed && !metricsRefreshing && <p role="alert" className={styles.notice}><span>Some dates could not refresh. Retained measurements may be stale.</span>
        <button type="button" onClick={() => void refreshMetrics()}>Retry</button></p>}
      {archiveWaiting && <p role="status" className={styles.notice}>{archiveState === "error"
        ? <>History could not load. <button type="button" onClick={() => setRetry(n => n + 1)}>Retry history</button></>
        : "Loading history…"}</p>}
      {activeTab === "today" && <div className={styles.stack}>
        <div className={styles.row}>
          <div className="hidden sm:block"><RingTimeframeSelector value={overviewPeriod} onChange={setRingTimeframe} /></div>
          <div className="sm:hidden"><ReportingPeriodSelector label="Period" options={RING_TIMEFRAME_OPTIONS} value={overviewPeriod} onChange={setRingTimeframe} /></div>
          {overviewRange.end === localDay && <span>Today · partial daily totals</span>}
        </div>
        <RunningVo2Evidence uid={userId} epoch={sessionEpoch} isSessionCurrent={isSessionCurrent} end={overviewRange.end} />
        {overviewPeriod === "custom" && <CustomDates earliest={wakeDateMin} latest={localDay} value={custom} onChange={setCustom} />}
        {!archiveWaiting && <>
          {!overviewLoaded && <p role="status">{pendingRanges.length ? "Loading dates…" : "Partial history · select All to include earlier dates."}</p>}
          <HealthOverviewEvidence failed={overviewFailed} {...evidence} {...overviewRange} onRecovery={openWakeDate}
            empty={hasReadings || overviewFailed ? undefined : overviewLoaded && <p role="status" className={styles.notice}>{separateRunningHistory
              ? "No daily summary measurements in these dates. Choose another period."
              : history.length
              ? "No observations in these dates. Choose another period."
              : "No health data yet in the loaded history. Select All to check earlier dates."}</p>}>
          {/* Historic ring calculations use the existing period and denominator. */}
          <div data-rings="" className="bg-card rounded-2xl border border-border p-4">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-semibold">Activity rings</h2>
                {overviewRange.start !== overviewRange.end && <div className={styles.controls}>
                  <button type="button" aria-pressed={dayRings} onClick={() => setDayRings(true)}>End day</button>
                  <button type="button" aria-pressed={!dayRings} onClick={() => setDayRings(false)}>Full period</button>
                </div>}
                {/* Total ↔ Daily Avg — only meaningful on multi-day timeframes. */}
                {!isTodayTimeframe && (
                  <RingValueModeSelector value={ringMode} onChange={setRingMode} />
                )}
              </div>
              <button
                type="button"
                onClick={() => setRingGoalEditorOpen(true)}
                aria-label="Edit ring goals"
                title="Edit ring goals"
                className="p-2 rounded-xl border border-border text-textSecondary hover:text-textPrimary hover:bg-surface transition-colors"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
            <p className="mb-2 text-xs text-textSecondary">
              {healthSourceLabel(ringRange.start, ringRange.end, garminMergeEnabled())} · {ringRange.start} – {ringRange.end} · Historical scoring includes goals for every elapsed day.
              {ringData.length === 4 && (weekly ? " Intensity shows week-to-date minutes." : " Intensity totals start on or after Nov 30, 2026.")}
              {showAvg && " Daily averages use only measured dates and their goals. Percentages show historical progress."}
            </p>
            {!ringFailure && !hasReadings && !ringData.some(row => row.value !== null) ? <p>No data</p> :
            (!ringGoalsLoaded || !overviewLoaded) && !ringFailure ? <p>Scoring unavailable until dates and goals are loaded.</p> :
            <div className="flex flex-col items-center justify-center gap-3 lg:flex-row">
              <div aria-hidden="true" className="hidden lg:block"><ActivityRings rings={ringData} size={112} /></div>
              <div data-ring-cards="" className={ringData.length === 4 ? "grid w-full min-w-0 flex-1 grid-cols-[repeat(2,minmax(0,1fr))] gap-2 md:grid-cols-4"
                : "grid w-full min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2"}>
                {ringCards.map(row => {
                  const { metric, measuredDays: count, expectedDays, value, goal, met } = row;
                  const average = showAvg && metric !== "intensity_minutes" && count > 0 && value !== null;
                  return <RingKpiCard key={metric} {...row} measured={average}
                    coverage={row.failed ? undefined : count + "/" + expectedDays + (metric === "sleep_total_hours" ? " nights" : " days")
                      + (average ? " · Goal met " + met + "/" + count : "")}
                    value={average ? value / count : value}
                    goal={average ? row.pairedGoal / count : goal}
                    valueFormatter={v => metric === "sleep_total_hours" ? duration(v) :
                      fmtRingNumber(metric, v) + RING_UNITS[metric] + (average ? "/day" : "")}
                    onClick={metric === "intensity_minutes" ? undefined : () => goToTrend(metric)}
                  />;
                })}
              </div>
            </div>}
          </div>
          <GarminRecoverySnapshot {...garmin} dates={eachDate(overviewRange.start, overviewRange.end)} onOpen={openWakeDate} />
          </HealthOverviewEvidence>
        </>}
      </div>}

      {activeTab === "recovery" && (
        <HealthRecovery dayStatus={dayStatus} dayFailed={garminFailed(inspectedDate, inspectedDate)}
          analysisFailed={!!analysisRange && garminFailed(analysisRange.start, analysisRange.end)} interval={archiveWaiting ? null : analysisRange}
          controls={<div className={styles.stack}>
            <div className={styles.controls}>
              <select aria-label="Analysis period" value={analysisPeriod}
                onChange={e => { setAnalysisPeriod(e.target.value as RingTimeframe); setAnalysisEnd(inspectedDate); }}>
                {RING_TIMEFRAME_OPTIONS.map(({value, label}) => <option key={value} value={value}>
                  {value === "today" ? "Today" : value === "custom" ? "Custom dates" : label}
                </option>)}
              </select>
              {analysisPeriod !== "custom" && <button type="button" onClick={() => setAnalysisEnd(inspectedDate)}>End on wake date</button>}
            </div>
            {analysisPeriod === "custom" && <CustomDates earliest={wakeDateMin} latest={localDay} value={analysisDates} onChange={setAnalysisDates} />}
            {!archiveWaiting && !analysisRange && <p>No recorded nights in this history.</p>}
            {!archiveWaiting && analysisRange && archiveState !== "success" &&
              eachDate(analysisRange.start, analysisRange.end).some(day => (metricsCache?.coverage.get(day) ?? calendarCache.coverage.get(day))?.lastSuccessAt == null) &&
              <p role="status">{pendingRanges.length ? "Loading dates…" : "Partial history · select All for earlier dates."}</p>}
          </div>}
          date={inspectedDate} earliest={wakeDateMin} latest={localDay}
          records={recoveryRecords} readStatus={wakeReadStatus} dateInputRef={wakeDateInput}
          goals={ringGoalsLoaded ? ringGoals : null} onDate={selectWakeDate}
          onTrends={() => goToTrend("sleep_total_hours")} />
      )}

      {/* ── Calendar tab ───────────────────────────────────────────── */}
      {(activeTab === "calendar" || origin?.tab === "calendar") && (
        <div hidden={activeTab !== "calendar"}>
          {(calendarPending.length > 0 || pendingRanges.length > 0) && <p role="status">Loading calendar measurements…</p>}
          <RingCalendar garminFailed={garminFailed}
          initialDate={searchParams.get("tab") === "calendar" && calendarDate && isHealthDate(calendarDate) && calendarDate <= localDay ? calendarDate : undefined}
          initialView={searchParams.get("view") === "week" ? "week" : searchParams.get("view") === "ytd" ? "ytd" : "month"}
          goalsLoaded={ringGoalsLoaded}
          metricsByDate={calendarMetricsLive}
          goals={ringGoals}
          onVisibleRangeChange={activeTab === "calendar" ? handleCalendarRange : undefined}
          onMetricClick={goToTrend}
          onWakeDateClick={openWakeDate}
          renderRecovery={date => <GarminRecoverySnapshot {...garmin} records={calendarMetricsLive}
            dates={[date]} onOpen={openWakeDate} />}
        /></div>
      )}

      {activeTab === "trends" && (
      <>

      <RunningVo2Evidence uid={userId} epoch={sessionEpoch} isSessionCurrent={isSessionCurrent} end={trendPeriod?.end ?? localDay} />
      {hourlyFailed && <p role="alert">Hourly heart rate could not load.</p>}
      {needsTrendYtd && pendingRanges.length > 0 && <p role="status">Loading historical dates…</p>}
      {!archiveWaiting && !trendPeriod && <p className={styles.notice}>
        {separateRunningHistory ? "No daily summary measurements in this history." : "No recorded measurements in this history."} Choose another period.
      </p>}
      {!archiveWaiting && recoveryTrendPeriod && <GarminRecoveryTrends {...garmin}
        dates={eachDate(recoveryTrendPeriod.start, recoveryTrendPeriod.end)} onInspect={openWakeDate} />}
      {!archiveWaiting && trendPeriod && <Explorer {...evidence} {...trendPeriod} failed={garminFailed(trendPeriod.start, trendPeriod.end)}
        showLegacy={legacyTiles} field={explorerField} choose={setExplored} onInspect={openWakeDate} />}
      <details className="mt-4" id="health-details">
      <summary>Saved charts, hourly heart rate and goal details</summary>
      <p className="mb-3 text-xs text-textSecondary">Daily KPIs at {anchorDate} · Weight and BMI use the latest eligible weight within the reporting period. Each chart has its own range.</p>
      <Section
        title="Activity"
        actions={
          <SectionActions
            onSelectAll={() => selectAllInSection(visibleActivity)}
            onClear={() => clearSection(ACTIVITY_KPIS)}
          />
        }
      >
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
              <KpiCard failed={dailyFailure}
                icon={Footprints}
                label="Steps"
                color={getColor("steps")}
                today={dispSteps}
                avg7={a7("steps")}
                avg30={a30("steps")}
                formatter={(v) => (v !== undefined ? Math.round(v).toLocaleString() : "—")}
                status={stepsStatus}
                goalText={stepsGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("steps")}
              />
              {legacyTiles && <KpiCard
                icon={Clock}
                label="Exercise Mins"
                color={getColor("exercise")}
                today={dispExercise}
                avg7={a7("exercise_mins")}
                avg30={a30("exercise_mins")}
                formatter={(v) => (v !== undefined ? `${Math.round(v)} min` : "—")}
                status={exerciseStatus}
                goalText={exerciseGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("exercise_mins")}
              />}
              <KpiCard failed={dailyFailure}
                icon={Zap}
                label="Move Calories"
                color={getColor("calories")}
                today={dispMoveCal}
                avg7={a7("move_calories")}
                avg30={a30("move_calories")}
                formatter={(v) => (v !== undefined ? `${Math.round(v)} kcal` : "—")}
                status={moveCalStatus}
                goalText={moveCalGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("move_calories")}
              />
              {legacyTiles && <KpiCard
                icon={PersonStanding}
                label="Stand Hours"
                color={getColor("stand")}
                today={dispStand}
                avg7={a7("stand_hours")}
                avg30={a30("stand_hours")}
                formatter={(v) => (v !== undefined ? `${Math.round(v)}h` : "—")}
                status={standStatus}
                goalText={standGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("stand_hours")}
              />}
            </div>
        {!sectionAnyActive(activityCharts) && (
          <p className="text-xs text-textSecondary">
            No charts selected — use “All”, or tap a KPI card above.
          </p>
        )}
        {sectionAnyActive(activityCharts) && (
          <div className="flex flex-col gap-4 transition-all duration-200">
            {selectedKpis.has("steps") && (
              trendFailure("steps") ? <p>Couldn&apos;t load Garmin health.</p> :
              <div id="trend-steps" className="scroll-mt-24">
              <ChartCard
                title="Daily Steps"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={stepsSlice.range}
                    onChange={(r) => setChartRange("steps", r)}
                  />
                }
              >
                <TrendChart
                  data={stepsSlice.data}
                  label="Steps"
                  color={getColor("steps")}
                  formatter={(v) => Math.round(v).toLocaleString()}
                  refValue={goals?.steps?.goal}
                  refLabel={
                    goals?.steps
                      ? `Goal ${Math.round(goals.steps.goal).toLocaleString()}`
                      : undefined
                  }
                  type="bar"
                  yDomain={stepsSlice.domain}
                />
              </ChartCard>
              </div>
            )}
            {selectedKpis.has("exercise_mins") && showActivityChart("exercise_mins") && (
              <div id="trend-exercise_mins" className="scroll-mt-24">
              <ChartCard
                title="Exercise Mins"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={exerciseSlice.range}
                    onChange={(r) => setChartRange("exercise_mins", r)}
                  />
                }
              >
                <TrendChart
                  data={exerciseSlice.data}
                  label="Exercise"
                  color={getColor("exercise")}
                  formatter={(v) => `${Math.round(v)} min`}
                  refValue={goals?.exerciseMins?.goal}
                  refLabel={
                    goals?.exerciseMins
                      ? `Goal ${goals.exerciseMins.goal} min`
                      : undefined
                  }
                  type="bar"
                  yDomain={exerciseSlice.domain}
                />
              </ChartCard>
              </div>
            )}
            {selectedKpis.has("move_calories") && (
              trendFailure("move_calories") ? <p>Couldn&apos;t load Garmin health.</p> :
              <div id="trend-move_calories" className="scroll-mt-24">
              <ChartCard
                title="Move Calories"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={moveCalSlice.range}
                    onChange={(r) => setChartRange("move_calories", r)}
                  />
                }
              >
                <TrendChart
                  data={moveCalSlice.data}
                  label="Move Calories"
                  color={getColor("calories")}
                  formatter={(v) => `${Math.round(v)} kcal`}
                  refValue={goals?.moveCalories?.goal}
                  refLabel={
                    goals?.moveCalories
                      ? `Goal ${Math.round(goals.moveCalories.goal)} kcal`
                      : undefined
                  }
                  type="bar"
                  yDomain={moveCalSlice.domain}
                />
              </ChartCard>
              </div>
            )}
            {selectedKpis.has("stand_hours") && showActivityChart("stand_hours") && (
              <div id="trend-stand_hours" className="scroll-mt-24">
              <ChartCard
                title="Stand Hours"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={standSlice.range}
                    onChange={(r) => setChartRange("stand_hours", r)}
                  />
                }
              >
                <TrendChart
                  data={standSlice.data}
                  label="Stand Hours"
                  color={getColor("stand")}
                  formatter={(v) => `${Math.round(v)}h`}
                  refValue={goals?.standHours?.goal}
                  refLabel={
                    goals?.standHours
                      ? `Goal ${goals.standHours.goal}h`
                      : undefined
                  }
                  type="bar"
                  yDomain={standSlice.domain}
                />
              </ChartCard>
              </div>
            )}
          </div>
        )}
      </Section>
      <Section
        title="Sleep"
        actions={
          <SectionActions
            onSelectAll={() => selectAllInSection(RECOVERY_KPIS)}
            onClear={() => clearSection(RECOVERY_KPIS)}
          />
        }
      >
            <div className="grid grid-cols-2 md:grid-cols-2 gap-4 mb-4">
              <KpiCard failed={dailyFailure}
                icon={Moon}
                label="Total Sleep"
                color={getColor("sleep")}
                today={dispSleep}
                avg7={averageRecordedSleep(last7)}
                avg30={averageRecordedSleep(last30)}
                formatter={(v) => formatHours(v)}
                status={sleepStatus}
                goalText={sleepGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("sleep_total_hours")}
              />
              <KpiCard failed={dailyFailure}
                icon={Moon}
                label="Awake Time"
                color="#6b7280"
                today={dispAwake}
                avg7={a7("sleep_awake_mins")}
                avg30={a30("sleep_awake_mins")}
                formatter={(v) => (v !== undefined ? `${Math.round(v)} min` : "—")}
                status={awakeStatus}
                goalText={awakeGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("sleep_awake_mins")}
              />
            </div>
        {!sectionAnyActive(RECOVERY_KPIS) && (
          <p className="text-xs text-textSecondary">
            No charts selected — use “All”, or tap a KPI card above.
          </p>
        )}
        {sectionAnyActive(RECOVERY_KPIS) && (
          <div className="flex flex-col gap-4 transition-all duration-200">
            {selectedKpis.has("sleep_total_hours") && (
              trendFailure("sleep_total_hours") || trendFailure("sleep_summary") ? <p>Couldn&apos;t load Garmin health.</p> :
              <div
                id="trend-sleep_total_hours"
                className="scroll-mt-24 flex flex-col gap-4"
              >
                <SleepAnalytics
                  metrics={sleepAnalyticsMetrics}
                  ringGoals={ringGoalsLoaded ? ringGoals : null}
                  summaryMetrics={sleepSummaryMetrics}
                  summaryRange={rangeFor("sleep_summary")}
                  onSummaryRangeChange={(r) => setChartRange("sleep_summary", r)}
                />
                <ChartCard
                  title="Sleep Duration"
                  actions={
                    <TimeRangeSelector
                      size="sm"
                      value={sleepSlice.range}
                      onChange={(r) => setChartRange("sleep_total_hours", r)}
                    />
                  }
                >
                  <TrendChart
                    data={sleepDays}
                    label="Sleep"
                    color={getColor("sleep")}
                    formatter={duration}
                    yTickFormatter={hours => hours + "h"}
                    dailyEvidence
                    sparseArchive={sleepSlice.range === "all"}
                    onDateClick={openWakeDate}
                  />
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-textSecondary">
                    <p>
                      {sleepBounds && healthSourceLabel(sleepBounds.start, sleepBounds.end, garminMergeEnabled())} · {sleepDays.filter((day) => day.value !== undefined).length}
                      {sleepCovered ? ` of ${sleepDays.length} wake dates recorded`
                        : sleepSlice.range === "all" ? " recorded wake dates · Archive coverage unavailable"
                          : " recorded wake dates · Full range coverage unavailable"}
                      {ringGoalsLoaded && sleepDays.some((day) => day.value !== undefined) &&
                        (sleepSlice.range === "all" ? " · Dated goals on recorded nights" : " · Dashed line shows the goal on each wake date")}
                    </p>
                    <button type="button" onClick={() => openWakeDate(wakeDate ?? anchorDate)}
                      className="font-semibold text-primary hover:underline">
                      Inspect sleep by wake date
                    </button>
                  </div>
                </ChartCard>
              </div>
            )}
            {selectedKpis.has("sleep_awake_mins") && (
              trendFailure("sleep_awake_mins") ? <p>Couldn&apos;t load Garmin health.</p> :
              <div id="trend-sleep_awake_mins" className="scroll-mt-24">
              <ChartCard
                title="Awake Time"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={awakeSlice.range}
                    onChange={(r) => setChartRange("sleep_awake_mins", r)}
                  />
                }
              >
                <TrendChart
                  data={awakeDays}
                  label="Awake"
                  color="#6b7280"
                  dailyEvidence
                  sparseArchive={awakeSlice.range === "all"}
                  onDateClick={openWakeDate}
                  formatter={(v) => `${Math.round(v)} min`}
                  refValue={goals?.awakeMins?.goal}
                  refLabel={
                    goals?.awakeMins
                      ? `Goal ≤${goals.awakeMins.goal} min`
                      : undefined
                  }
                />
              </ChartCard>
              </div>
            )}
          </div>
        )}
      </Section>
      <Section
        title="Cardiovascular"
        actions={
          <SectionActions
            onSelectAll={() => selectAllInSection(HEART_KPIS)}
            onClear={() => clearSection(HEART_KPIS)}
          />
        }
      >
            <div className="grid grid-cols-2 md:grid-cols-2 gap-4 mb-4">
              <KpiCard failed={dailyFailure}
                icon={Heart}
                label="Resting HR"
                color={getColor("hr")}
                today={dispRestingHr}
                avg7={a7("resting_hr")}
                avg30={a30("resting_hr")}
                formatter={(v) => (v ? `${Math.round(v)} bpm` : "—")}
                status={hrStatus}
                goalText={hrGoalText}
                subtitle={anchorDate}
                onToggle={() => goToTrend("resting_hr")}
              />
            </div>
        {!sectionAnyActive(HEART_KPIS) && (
          <p className="text-xs text-textSecondary">
            No charts selected — use “All”, or tap a KPI card above.
          </p>
        )}
        {sectionAnyActive(HEART_KPIS) && (
          <div className="flex flex-col gap-4 transition-all duration-200">
            {selectedKpis.has("resting_hr") && (
              trendFailure("resting_hr") ? <p>Couldn&apos;t load Garmin health.</p> :
              <div
                id="trend-resting_hr"
                className="scroll-mt-24 flex flex-col gap-4"
              >
                <ChartCard
                  title="Resting HR"
                  actions={
                    <TimeRangeSelector
                      size="sm"
                      value={hrSlice.range}
                      onChange={(r) => setChartRange("resting_hr", r)}
                    />
                  }
                >
                  <TrendChart
                    data={hrSlice.data}
                    label="Resting HR"
                    color={getColor("hr")}
                    formatter={(v) => `${Math.round(v)} bpm`}
                    yDomain={hrSlice.domain}
                    yTickFormatter={(v) => `${Math.round(v)}`}
                  />
                </ChartCard>
              </div>
            )}
          </div>
        )}
      </Section>
      <Section
        title="Body measurements"
        actions={
          <SectionActions
            onSelectAll={() => selectAllInSection(BODY_KPIS)}
            onClear={() => clearSection(BODY_KPIS)}
          />
        }
      >
            <div className="grid grid-cols-2 md:grid-cols-2 gap-4 mb-4">
              <KpiCard
                icon={Scale}
                label="Weight"
                color={getColor("weight")}
                today={dispWeight}
                avg7={a7Weight}
                avg30={a30Weight}
                formatter={(v) => (v ? `${v.toFixed(1)} lb` : "—")}
                status={weightStatus}
                goalText={weightGoalText}
                subtitle={body?.date ?? "No eligible weight"}
                onToggle={() => goToTrend("weight_lbs")}
              />
              <KpiCard
                icon={TrendingUp}
                label="BMI"
                color={getColor("bmi")}
                today={dispBmi}
                avg7={avg(bodyWindow(last7).flatMap(row => reading(row, "bmi") ?? []))}
                avg30={avg(bodyWindow(last30).flatMap(row => reading(row, "bmi") ?? []))}
                formatter={(v) => (v ? v.toFixed(1) : "—")}
                status={bmiStatus}
                goalText={bmiGoalText}
                subtitle={body?.date ?? "No eligible weight"}
                onToggle={() => goToTrend("bmi")}
              />
            </div>
        {!sectionAnyActive(BODY_KPIS) && (
          <p className="text-xs text-textSecondary">
            No charts selected — use “All”, or tap a KPI card above.
          </p>
        )}
        {sectionAnyActive(BODY_KPIS) && (
          <div className="flex flex-col gap-4 transition-all duration-200">
            {selectedKpis.has("weight_lbs") && (
              <div id="trend-weight_lbs" className="scroll-mt-24">
              <ChartCard
                title="Weight"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={weightSlice.range}
                    onChange={(r) => setChartRange("weight_lbs", r)}
                  />
                }
              >
                <TrendChart
                  data={weightSlice.data}
                  label="Weight"
                  color={getColor("weight")}
                  formatter={(v) => `${v.toFixed(1)} lb`}
                  yDomain={weightSlice.domain}
                  yTickFormatter={(v) => `${Math.round(v)} lb`}
                  refValue={goals?.weight?.goal}
                  refLabel={goals?.weight ? `Goal ${goals.weight.goal} lbs` : undefined}
                />
              </ChartCard>
              </div>
            )}
            {selectedKpis.has("bmi") && (
              <div id="trend-bmi" className="scroll-mt-24">
              <ChartCard
                title="BMI"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={bmiSlice.range}
                    onChange={(r) => setChartRange("bmi", r)}
                  />
                }
              >
                <TrendChart
                  data={bmiSlice.data}
                  label="BMI"
                  color={getColor("bmi")}
                  formatter={(v) => v.toFixed(1)}
                  yDomain={bmiSlice.domain}
                />
              </ChartCard>
              </div>
            )}
          </div>
        )}
      </Section>
      <Section title="Fitness">
      <div id="trend-vo2_max" className="mb-6 scroll-mt-24">
        <ChartCard title="Apple Health VO₂ max"
          actions={<TimeRangeSelector size="sm" value={vo2Slice.range} onChange={(range) => setChartRange("vo2_max", range)} />}>
          <TrendChart data={vo2Slice.data} label="VO₂ max" color={getColor("hr")}
            formatter={(value) => `${value.toFixed(1)} mL/kg/min`} />
          <p className="mt-2 text-xs text-textSecondary">Historical Apple Health observations. Sport qualification is unavailable.</p>
        </ChartCard>
      </div>

      </Section>
      <Section title="Historical Apple measurements">
                <div className="bg-card rounded-2xl border border-border p-4">
                  <div className="mb-3">
                    <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
                      Heart Rate by Time of Day
                    </p>
                    <p className="text-xs text-textSecondary mt-0.5">
                      Apple Health · sedentary-filtered hourly aggregate {hourlyHR && "· " + hourlyHR.periodDays + " days"} · independent of chart dates
                      {hourlyHRLastSync ? ` · last sync ${hourlyHRLastSync}` : ""}
                    </p>
                  </div>
                  {hourlyHRLoading ? (
                    <div className="min-h-14 flex items-center justify-center">
                      <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                    </div>
                  ) : hourlyHRChartData.length < 2 ? (
                    <div className="min-h-14 flex items-center justify-center">
                      <p className="text-xs text-textSecondary text-center max-w-xs">
                        No hourly heart rate aggregate available.
                      </p>
                    </div>
                  ) : (
                    <HourlyHRChart
                      data={hourlyHRChartData}
                      domain={hourlyHRDomain}
                    />
                  )}
                </div>
      </Section>
      <Section
        title="Dental and oral care"
        actions={
          <SectionActions
            onSelectAll={() => selectAllInSection(DENTAL_KPIS)}
            onClear={() => clearSection(DENTAL_KPIS)}
          />
        }
      >
            <div className="grid grid-cols-2 md:grid-cols-2 gap-4 mb-4">
              <KpiCard
                icon={SmilePlus}
                label="Brushing Sessions"
                color={getColor("brush")}
                today={dispBrushCount}
                avg7={a7("brush_count")}
                avg30={a30("brush_count")}
                formatter={(v) => (v !== undefined ? `${v.toFixed(1)}x` : "—")}
                status={brushingStatus}
                goalText={brushingGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("brush_count")}
              />
              <KpiCard
                icon={Clock}
                label="Avg Brush Time"
                color={getColor("brush")}
                today={dispAvgBrush}
                avg7={a7("brush_avg_duration_mins")}
                avg30={a30("brush_avg_duration_mins")}
                formatter={(v) => (v !== undefined ? `${v.toFixed(1)} min` : "—")}
                status={avgBrushStatus}
                goalText={avgBrushGoalText}
                subtitle={tfSubtitle}
                onToggle={() => goToTrend("brush_avg_duration_mins")}
              />
            </div>
        {!sectionAnyActive(DENTAL_KPIS) && (
          <p className="text-xs text-textSecondary">
            No charts selected — use “All”, or tap a KPI card above.
          </p>
        )}
        {sectionAnyActive(DENTAL_KPIS) && (
          <div className="flex flex-col gap-4 transition-all duration-200">
            {selectedKpis.has("brush_count") && (
              <div id="trend-brush_count" className="scroll-mt-24">
              <ChartCard
                title="Daily Brushing Sessions"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={brushSlice.range}
                    onChange={(r) => setChartRange("brush_count", r)}
                  />
                }
              >
                <TrendChart
                  data={brushSlice.data}
                  label="Sessions"
                  color={getColor("brush")}
                  formatter={(v) => `${v.toFixed(1)}x`}
                  refValue={goals?.brushing?.goal}
                  refLabel={goals?.brushing ? `Goal ${goals.brushing.goal}x` : undefined}
                  type="bar"
                  yDomain={brushSlice.domain}
                />
              </ChartCard>
              </div>
            )}
            {selectedKpis.has("brush_avg_duration_mins") && (
              <div id="trend-brush_avg_duration_mins" className="scroll-mt-24">
              <ChartCard
                title="Avg Brush Duration"
                actions={
                  <TimeRangeSelector
                    size="sm"
                    value={avgBrushSlice.range}
                    onChange={(r) => setChartRange("brush_avg_duration_mins", r)}
                  />
                }
              >
                <TrendChart
                  data={avgBrushSlice.data}
                  label="Avg Brush"
                  color={getColor("brush")}
                  formatter={(v) => `${v.toFixed(1)} min`}
                  refValue={goals?.avgBrushMins?.goal}
                  refLabel={
                    goals?.avgBrushMins
                      ? `Goal ${goals.avgBrushMins.goal} min`
                      : undefined
                  }
                  yDomain={avgBrushSlice.domain}
                />
              </ChartCard>
              </div>
            )}
          </div>
        )}
      </Section>
      </details>
      </>
      )}

      {/* Health Goals modal — set/edit/clear all goals */}
      {userId && (
        <HealthGoalsModal
          isOpen={goalsModalOpen}
          uid={userId}
          initialGoals={goals}
          onClose={() => setGoalsModalOpen(false)}
          onSaved={(g) => setGoals(g)}
          onCleared={() => setGoals(null)}
        />
      )}

      {/* Ring goals editor — appends a new effective-dated version */}
      {userId && (
        <RingGoalEditorModal
          isOpen={ringGoalEditorOpen}
          uid={userId}
          goals={ringGoals}
          onClose={() => setRingGoalEditorOpen(false)}
          onSaved={(doc) => setRingGoals((prev) => [...prev, doc])}
        />
      )}

    </div>
  );
}
