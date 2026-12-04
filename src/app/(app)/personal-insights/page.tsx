"use client";

import React, { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import {
  Timer,
  Trophy,
  TrendingUp,
  BotMessageSquare,
  Activity,
  Heart,
  CloudSun,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";

import { PersonalInsightsSkeleton } from "./PersonalInsightsSkeleton";
import { InsightsTabsBar, type InsightsTab } from "./InsightsTabsBar";
// Best Efforts hidden per product decision (restore with the render block below).
// import { BestEffortsSection } from "./BestEffortsSection";
import { type RunAnalysisWorkout } from "@/lib/runAnalysisTrend";
import { MetricBadge } from "@/components/ui/MetricBadge";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { PERFORMANCE_ANALYSIS_HREF } from "@/lib/performanceAnalysisNavigation";
import {
  buildRunTitleMap,
  findActiveRunningPlan,
  type RunTitleContext,
} from "@/utils/runPlanTitle";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { type HealthWorkout } from "@/types/healthWorkout";
import { RACE_DISTANCE_MILES } from "@/types/race";
import { useAggregatedStats } from "@/hooks/useAggregatedStats";
import {
  useClientPagePerformance,
  useClientPerformanceMark,
} from "@/hooks/useClientPerformanceMark";
import {
  type AggregatedStatsDoc,
  buildFastestMileFromBestEfforts,
  isStatsYearCurrent,
} from "@/utils/aggregatedStats";
import {
  buildPersonalRecordsByYear,
  buildPrYearOptions,
  type PrYearOption,
} from "@/utils/personalRecords";
import { useCurrentLocalYear, useRollingSelectedYear } from "@/hooks/useCurrentLocalYear";
import { formatPaceLabel } from "@/utils/pace";
import {
  isDateOnlyWithinPastMonths,
  toLocalIsoDate,
  weekStart as getWeekStart,
} from "@/utils/dates";
import {
  buildQualifyingEfforts,
  fitRiegel,
  predictSeconds,
  formatRaceTime,
  formatRacePace,
  type RiegelFit,
} from "@/utils/riegelFit";
import {
  buildDailyLoadMap,
  buildLoadEwmaSeries,
  CTL_DAYS,
  valueNWeeksAgo,
  trendVsPast,
  rangePosition,
  typicalLoad,
  type Trend,
  type TypicalLoad,
} from "@/utils/trainingLoadSeries";
import {
  resolveDisplayLoad,
  MIN_RUN_MILES_FOR_AVG,
  MIN_WORKOUT_SECONDS_FOR_AVG,
  type HRZoneNumber,
} from "@/utils/trainingLoad";
import {
  formatHrZoneBpmLabel,
  hrZoneRangesBpm,
  type HrZoneAnchors,
} from "@/utils/zones";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { type Vo2Entry } from "@/utils/vo2History";
import { buildVo2TrendSeries, summarizeVo2Trend } from "@/utils/vo2Trend";
import { isExperimentalHybridV11Enabled, isPhysiologyHydrationEnabled, isRacePerformanceDisplayEnabled, RACE_PERFORMANCE_UNAVAILABLE_REASON } from "@/lib/racePerformanceGate";
import { CurrentFitnessEstimates } from "@/components/insights/CurrentFitnessTable";
import { useEstimateDay } from "@/components/insights/RacePerformancePanel";
import { usePhysiologyEvidence } from "@/hooks/usePhysiologyEvidence";

// ─── Training Load KPI tooltip copy ───────────────────────────────────────────
// Single source of truth so the four KPI cards and any future surfaces stay
// in sync. Copy approved verbatim by product.
const SELF_RELATIVE_NOTE =
  " This is relative to your own training history — not a comparison to other people.";

const KPI_TOOLTIP_COPY = {
  ctl:
    "Chronic Training Load — your 42-day rolling average of daily load. " +
    "A proxy for accumulated fitness: it builds slowly with consistent " +
    "training and reflects the workload your body is adapted to handle." +
    SELF_RELATIVE_NOTE,
  atl:
    "Acute Training Load — your 7-day rolling average of daily load. A " +
    "proxy for short-term fatigue: it rises fast after hard days and " +
    "drops quickly with rest." +
    SELF_RELATIVE_NOTE,
  tsb:
    "Training Stress Balance — Fitness minus Fatigue (CTL − ATL). Your " +
    "freshness. Positive = rested and race-ready; negative = absorbing " +
    "training load (normal and healthy mid-build); near zero = balanced." +
    SELF_RELATIVE_NOTE,
  peak:
    "Your highest single-run training load over the last 30 days, with " +
    "the date it happened — a reference point for your hardest recent " +
    "effort.",
} as const;

// ─── Cardio Fitness (VO₂ max) — ACSM population norms for men 35–39 ──────────
const VO2_NORMS = {
  label: 'men 35–39',
  bands: [
    { label: 'Low',           max: 35.4,    color: '#E24B4A' },
    { label: 'Below average', max: 40.9,    color: '#EF9F27' },
    { label: 'Average',       max: 44.9,    color: '#639922' },
    { label: 'Above average', max: 49.4,    color: '#1D9E75' },
    { label: 'High',          max: Infinity, color: '#0F6E56' },
  ],
} as const;

const VO2_BAND_RANGES = [
  '< 35.5',
  '35.5–40.9',
  '41.0–44.9',
  '45.0–49.4',
  '49.5+',
];

const VO2_TOOLTIP_COPY =
  "VO₂ max (Cardio Fitness) is your body's capacity to use oxygen during sustained exercise. " +
  "Unlike training load, it IS population-normed — a genuine comparison to other people. " +
  "It improves gradually over months of aerobic training. " +
  "This is your most clinically meaningful fitness number.";

function ratingBand(value: number): { label: string; color: string; index: number } {
  for (let i = 0; i < VO2_NORMS.bands.length; i++) {
    const b = VO2_NORMS.bands[i];
    if (b.max >= value) return { label: b.label, color: b.color, index: i };
  }
  const last = VO2_NORMS.bands[VO2_NORMS.bands.length - 1];
  return { label: last.label, color: last.color, index: VO2_NORMS.bands.length - 1 };
}


// Recharts-backed sections/charts are lazy-loaded (client-only) so this
// chart-heavy route ships less JS on initial load. Each renders a ChartSkeleton
// placeholder while its chunk streams in. The three "…Chart" wrappers are the
// page's own inline charts extracted verbatim (props/behavior/colors unchanged);
// the section components are lazy-imported at their existing call sites.
const RunAnalysisSection = dynamic(
  () =>
    import("@/components/insights/RunAnalysisSection").then(
      (m) => m.RunAnalysisSection,
    ),
  { ssr: false, loading: () => <ChartSkeleton height={400} /> },
);
const WorkoutTrendsSection = dynamic(
  () =>
    import("@/components/WorkoutTrendsSection").then(
      (m) => m.WorkoutTrendsSection,
    ),
  { ssr: false, loading: () => <ChartSkeleton height={300} /> },
);
const WeeklyLoadTile = dynamic(
  () => import("@/components/charts/WeeklyLoadTile").then((m) => m.WeeklyLoadTile),
  { ssr: false, loading: () => <ChartSkeleton height={400} /> },
);
const FitnessCurveChart = dynamic(
  () => import("./FitnessCurveChart").then((m) => m.FitnessCurveChart),
  { ssr: false, loading: () => <ChartSkeleton height={220} /> },
);
const Vo2TrendChart = dynamic(
  () => import("./Vo2TrendChart").then((m) => m.Vo2TrendChart),
  { ssr: false, loading: () => <ChartSkeleton height={160} /> },
);
const PaceTrendChart = dynamic(
  () => import("./PaceTrendChart").then((m) => m.PaceTrendChart),
  { ssr: false, loading: () => <ChartSkeleton height={220} /> },
);
const WeatherImpactSection = dynamic(
  () => import("./WeatherImpactSection").then((m) => m.WeatherImpactSection),
  { ssr: false, loading: () => <ChartSkeleton height={340} /> },
);

// ─── Helpers ─────────────────────────────────────────────────────────────────

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-card rounded-2xl shadow-sm border border-border p-5 ${className}`}>
      {children}
    </div>
  );
}

function SectionHeader({
  icon: Icon,
  title,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  title: string;
}) {
  return (
    <div className="flex items-center gap-2 mb-4">
      <Icon size={18} className="text-primary" />
      <h2 className="text-lg font-bold text-textPrimary">{title}</h2>
    </div>
  );
}

function formatTotalTime(totalSeconds: number): string {
  if (!isFinite(totalSeconds) || totalSeconds <= 0) return "—";
  const s = Math.round(totalSeconds);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

// ─── Fastest Mile Segment ────────────────────────────────────────────────────



// ─── Training Load Section ───────────────────────────────────────────────────

interface TrainingLoadSectionData {
  displaySeries: Array<{
    date: string;
    load: number;
    ctl: number;
    atl: number;
    tsb: number;
  }>;
  last: { ctl: number; atl: number; tsb: number } | null;
  daysOfData: number;
  peakRunLoad: number | null;
  peakRunDate: Date | null;
  // Self-relative context — last ~6 months of converged EWMA + per-session
  // load distributions for runs vs non-run workouts.
  sixMonthCtl: number[];
  sixMonthAtl: number[];
  ctl4wAgo: number | null;
  atl4wAgo: number | null;
  runSessionLoads: number[];
  workoutSessionLoads: number[];
  thisWeekRunAvg: number | null;
  thisWeekWorkoutAvg: number | null;
}

function tsbBand(tsb: number): string {
  if (tsb >= 5) return "Fresh";
  if (tsb >= -10) return "Balanced";
  return "Fatigued";
}

function signedRound(n: number): string {
  const r = Math.round(n);
  if (r > 0) return `+${r}`;
  // Use a real minus sign for negative for typographic consistency.
  if (r < 0) return `−${Math.abs(r)}`;
  return "0";
}

// Zone palette — extends the TrainingLoadBadge low/moderate/hard/very-hard
// family across 5 zones so colours read consistently with the badge.
const ZONE_STYLES: Record<
  HRZoneNumber,
  { bg: string; text: string; label: string }
> = {
  1: { bg: "bg-blue-500",   text: "text-blue-500",   label: "Recovery"  },
  2: { bg: "bg-green-500",  text: "text-green-500",  label: "Aerobic"   },
  3: { bg: "bg-yellow-500", text: "text-yellow-500", label: "Tempo"     },
  4: { bg: "bg-orange-500", text: "text-orange-500", label: "Threshold" },
  5: { bg: "bg-red-500",    text: "text-red-500",    label: "Max"       },
};

function zoneBpmLabel(zone: HRZoneNumber, anchors: HrZoneAnchors): string {
  // % of HR reserve: cuts come from the shared zone helper in utils/zones.
  return formatHrZoneBpmLabel(hrZoneRangesBpm(anchors)[zone - 1]);
}

// ─── KPI context sub-components ─────────────────────────────────────────────

/** Trend chip — ▲ / ▼ / →, with optional color. */
function TrendChip({
  trend,
  colored,
}: {
  trend: Trend | null;
  // colored=true → green up / red down. colored=false → neutral grey arrows.
  // Per spec: only CTL gets coloring (rising fitness = positive). ATL and TSB
  // direction is informational only.
  colored: boolean;
}) {
  if (!trend) {
    return (
      <span className="text-[10px] text-textSecondary">— vs 4 wks ago</span>
    );
  }
  const arrow =
    trend.direction === "up" ? "▲" : trend.direction === "down" ? "▼" : "→";
  let colorClass = "text-textSecondary";
  if (colored) {
    if (trend.direction === "up") colorClass = "text-success";
    else if (trend.direction === "down") colorClass = "text-danger";
  }
  const pctLabel = `${Math.abs(Math.round(trend.pct))}%`;
  return (
    <span className={`text-[10px] font-medium tabular-nums ${colorClass}`}>
      {arrow} {pctLabel} vs 4 wks ago
    </span>
  );
}

/** Small horizontal range bar with a marker for `current` within [min, max]. */
function RangeBar({
  pct,
  label,
}: {
  // 0..1 position within the 6-month [min, max] range
  pct: number;
  label: string;
}) {
  const left = `${Math.round(pct * 100)}%`;
  return (
    <div className="mt-1.5">
      <div className="relative h-1.5 rounded-full bg-surface overflow-visible">
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-primary border border-card shadow-sm"
          style={{ left }}
        />
      </div>
      <p className="text-[10px] text-textSecondary mt-1">{label}</p>
    </div>
  );
}

/** Render a status line beneath the range bar. */
function StatusLine({ label }: { label: string }) {
  return (
    <p className="text-[10px] font-medium text-textPrimary mt-1">{label}</p>
  );
}

/**
 * Compare a current-week avg to a personal typical (median) and return a
 * short qualitative phrase. Bands chosen to be self-relative — no fixed
 * thresholds carry across users.
 */
function compareVsTypical(current: number, median: number): string {
  if (median <= 0) return "—";
  const ratio = current / median;
  if (ratio >= 1.25) return "well above your typical";
  if (ratio >= 1.1) return "a bit above your typical";
  if (ratio >= 0.9) return "right around your typical";
  if (ratio >= 0.75) return "a bit below your typical";
  return "well below your typical";
}

function TypicalLoadCard({
  runTypical,
  workoutTypical,
  runSessionsCount,
  workoutSessionsCount,
  thisWeekRunAvg,
  thisWeekWorkoutAvg,
}: {
  runTypical: TypicalLoad | null;
  workoutTypical: TypicalLoad | null;
  runSessionsCount: number;
  workoutSessionsCount: number;
  thisWeekRunAvg: number | null;
  thisWeekWorkoutAvg: number | null;
}) {
  function renderRow(
    label: string,
    typical: TypicalLoad | null,
    sessionsCount: number,
    thisWeekAvg: number | null
  ) {
    // Thin-history empty state.
    if (!typical) {
      return (
        <div className="flex items-center justify-between py-1.5">
          <span className="text-sm font-medium text-textPrimary">{label}</span>
          <span className="text-xs text-textSecondary">
            Building your baseline ({sessionsCount} sessions)
          </span>
        </div>
      );
    }
    const median = Math.round(typical.median);
    const min = Math.round(typical.min);
    const max = Math.round(typical.max);
    return (
      <div className="py-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium text-textPrimary">{label}</span>
          <span className="text-xs text-textSecondary tabular-nums">
            typical <span className="font-semibold text-textPrimary">{median}</span> · range {min}–{max}
          </span>
        </div>
        {thisWeekAvg != null && (
          <p className="text-[11px] text-textSecondary mt-0.5">
            This week avg <span className="tabular-nums font-medium text-textPrimary">
              {Math.round(thisWeekAvg)}
            </span>{" "}
            → {compareVsTypical(thisWeekAvg, typical.median)}
          </p>
        )}
      </div>
    );
  }

  return (
    <Card>
      <h3 className="text-sm font-semibold text-textPrimary mb-1">
        Your Typical Load
      </h3>
      <p className="text-xs text-textSecondary mb-1">
        Median session load over the last 6 months — your personal reference
        for the per-session scores you see throughout the app.
      </p>
      <p className="text-xs text-textSecondary mb-3">
        Load reflects duration × intensity — so a long easy workout can score
        the same as a short hard run.
      </p>
      <div className="flex flex-col divide-y divide-border/60">
        {renderRow("Runs", runTypical, runSessionsCount, thisWeekRunAvg)}
        {renderRow(
          "Workouts",
          workoutTypical,
          workoutSessionsCount,
          thisWeekWorkoutAvg
        )}
      </div>
    </Card>
  );
}

function ctlStatusLabel(trend: Trend | null): string {
  if (!trend) return "—";
  if (trend.direction === "up") return "Building";
  if (trend.direction === "down") return "Detraining";
  return "Maintaining";
}

function atlStatusLabel(
  current: number,
  values: number[]
): string {
  if (values.length === 0) return "—";
  const sorted = [...values].sort((a, b) => a - b);
  const below = sorted.filter((v) => v < current).length;
  const percentile = (below / sorted.length) * 100;
  if (percentile >= 70) return "Elevated";
  if (percentile < 30) return "Low";
  return "Typical";
}

function tsbStatusLabel(tsb: number): string {
  const base = tsbBand(tsb);
  if (tsb < 0) return `${base} (normal mid-build)`;
  return base;
}

function TrainingLoadSection({
  data,
  workouts,
  restingHr,
  runTitleMap,
  intensity,
  intensityLoading,
  maxHr,
}: {
  data: TrainingLoadSectionData;
  workouts: HealthWorkout[];
  restingHr: number;
  runTitleMap: Map<string, RunTitleContext>;
  intensity: {
    zoneMiles: Record<HRZoneNumber, number>;
    totalMiles: number;
    runsCounted: number;
  } | null;
  intensityLoading: boolean;
  maxHr: number;
}) {
  const {
    displaySeries,
    last,
    daysOfData,
    peakRunLoad,
    peakRunDate,
    sixMonthCtl,
    sixMonthAtl,
    ctl4wAgo,
    atl4wAgo,
    runSessionLoads,
    workoutSessionLoads,
    thisWeekRunAvg,
    thisWeekWorkoutAvg,
  } = data;
  const hasLoadData = displaySeries.some((p) => p.load > 0);
  const baselineBuilding = daysOfData < CTL_DAYS;

  const ctlValue = last && hasLoadData ? Math.round(last.ctl) : null;
  const atlValue = last && hasLoadData ? Math.round(last.atl) : null;
  const tsbValue = last && hasLoadData ? last.tsb : null;

  // ── Self-relative context for each KPI ──
  const ctlTrend =
    last && ctl4wAgo != null ? trendVsPast(last.ctl, ctl4wAgo) : null;
  const atlTrend =
    last && atl4wAgo != null ? trendVsPast(last.atl, atl4wAgo) : null;
  // TSB trend is shown vs 4w-ago derived TSB. We don't store a tsb4wAgo
  // explicitly; reconstruct it as ctl4w − atl4w.
  const tsb4wAgo =
    ctl4wAgo != null && atl4wAgo != null ? ctl4wAgo - atl4wAgo : null;
  // For TSB, % vs past has degenerate semantics around 0; show only the
  // absolute "vs" arrow + magnitude difference rather than a percentage.
  // trendVsPast guards past <= 0 so we feed |tsb4wAgo| as a denominator
  // surrogate; if 4w-ago tsb was 0 we skip the chip.
  const tsbTrend =
    last && tsb4wAgo != null && Math.abs(tsb4wAgo) > 0
      ? trendVsPast(last.tsb, Math.abs(tsb4wAgo))
      : null;

  const ctlRange =
    last && sixMonthCtl.length > 0 ? rangePosition(last.ctl, sixMonthCtl) : null;
  const atlRange =
    last && sixMonthAtl.length > 0 ? rangePosition(last.atl, sixMonthAtl) : null;
  // TSB range — built from per-day tsb derived from CTL/ATL pairs in the
  // 6-month tail.
  const sixMonthTsb = sixMonthCtl.map((c, i) => c - (sixMonthAtl[i] ?? 0));
  const tsbRange =
    last && sixMonthTsb.length > 0 ? rangePosition(last.tsb, sixMonthTsb) : null;

  // Typical run/workout load distributions (last 6 months, per session).
  const MIN_SESSIONS_FOR_TYPICAL = 8;
  const runTypical: TypicalLoad | null =
    runSessionLoads.length >= MIN_SESSIONS_FOR_TYPICAL
      ? typicalLoad(runSessionLoads)
      : null;
  const workoutTypical: TypicalLoad | null =
    workoutSessionLoads.length >= MIN_SESSIONS_FOR_TYPICAL
      ? typicalLoad(workoutSessionLoads)
      : null;

  // Quiet anchor under Peak Run Load: "vs ~N typical run".
  const peakVsTypicalSubtext: string | null =
    peakRunLoad != null && runTypical
      ? `vs ~${Math.round(runTypical.median)} typical run`
      : null;

  // Recharts data — round CTL/ATL for chart readability; keep raw TSB for tooltip.
  const chartData = displaySeries.map((p) => ({
    date: p.date,
    ctl: Math.round(p.ctl),
    atl: Math.round(p.atl),
    tsb: Math.round(p.tsb),
  }));


  return (
    <>
      <Card>
        {/* KPI row */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-2">
          <div className="text-center">
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-2 inline-flex items-center justify-center w-full">
              <span>Fitness (CTL)</span>
              <InfoTooltip
                ariaLabel="What is Fitness (CTL)?"
                content={KPI_TOOLTIP_COPY.ctl}
              />
            </p>
            <p className="text-2xl font-bold text-textPrimary tabular-nums">
              {ctlValue != null ? ctlValue : "—"}
            </p>
            <p className="text-xs text-textSecondary mt-1">42-day load</p>
            {ctlValue != null && (
              <>
                <div className="mt-2">
                  {/* CTL is the one metric where up=positive (fitness rising),
                      so its trend arrow is colored. ATL/TSB direction is
                      neutral grey. */}
                  <TrendChip trend={ctlTrend} colored />
                </div>
                {ctlRange && (
                  <RangeBar pct={ctlRange.pct} label={ctlRange.label} />
                )}
                <StatusLine label={ctlStatusLabel(ctlTrend)} />
              </>
            )}
          </div>
          <div className="text-center">
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-2 inline-flex items-center justify-center w-full">
              <span>Fatigue (ATL)</span>
              <InfoTooltip
                ariaLabel="What is Fatigue (ATL)?"
                content={KPI_TOOLTIP_COPY.atl}
              />
            </p>
            <p className="text-2xl font-bold text-textPrimary tabular-nums">
              {atlValue != null ? atlValue : "—"}
            </p>
            <p className="text-xs text-textSecondary mt-1">7-day load</p>
            {atlValue != null && (
              <>
                <div className="mt-2">
                  <TrendChip trend={atlTrend} colored={false} />
                </div>
                {atlRange && (
                  <RangeBar pct={atlRange.pct} label={atlRange.label} />
                )}
                <StatusLine
                  label={atlStatusLabel(atlValue, sixMonthAtl)}
                />
              </>
            )}
          </div>
          <div className="text-center">
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-2 inline-flex items-center justify-center w-full">
              <span>Form (TSB)</span>
              <InfoTooltip
                ariaLabel="What is Form (TSB)?"
                content={KPI_TOOLTIP_COPY.tsb}
              />
            </p>
            <p className="text-2xl font-bold text-textPrimary tabular-nums">
              {tsbValue != null ? signedRound(tsbValue) : "—"}
            </p>
            <p className="text-xs text-textSecondary mt-1">
              {tsbValue != null ? tsbBand(tsbValue) : "—"}
            </p>
            {tsbValue != null && (
              <>
                <div className="mt-2">
                  <TrendChip trend={tsbTrend} colored={false} />
                </div>
                {tsbRange && (
                  <RangeBar pct={tsbRange.pct} label={tsbRange.label} />
                )}
                <StatusLine label={tsbStatusLabel(tsbValue)} />
              </>
            )}
          </div>
          <div className="text-center">
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-2 inline-flex items-center justify-center w-full">
              <span>Peak Run Load</span>
              <InfoTooltip
                ariaLabel="What is Peak Run Load?"
                content={KPI_TOOLTIP_COPY.peak}
              />
            </p>
            <p className="text-2xl font-bold text-textPrimary tabular-nums">
              {peakRunLoad != null ? Math.round(peakRunLoad) : "—"}
            </p>
            <p className="text-xs text-textSecondary mt-1">
              {peakRunDate
                ? peakRunDate.toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })
                : "—"}
            </p>
            {peakVsTypicalSubtext && (
              <p className="text-[10px] text-textSecondary mt-2">
                {peakVsTypicalSubtext}
              </p>
            )}
          </div>
        </div>

        {baselineBuilding && hasLoadData && (
          <p className="text-xs text-textSecondary text-center mt-3">
            Baseline still building ({daysOfData} days)
          </p>
        )}
      </Card>

      {/* Your Typical Load — anchor card for the KPI values above. Placed
          directly after the KPIs so the "vs typical" framing reads as a
          reference, not a sidebar. */}
      <TypicalLoadCard
        runTypical={runTypical}
        workoutTypical={workoutTypical}
        runSessionsCount={runSessionLoads.length}
        workoutSessionsCount={workoutSessionLoads.length}
        thisWeekRunAvg={thisWeekRunAvg}
        thisWeekWorkoutAvg={thisWeekWorkoutAvg}
      />

      {/* Fitness curve */}
      <Card>
        <h3 className="text-sm font-semibold text-textPrimary mb-1">
          Fitness curve — last 16 weeks
        </h3>
        <p className="text-xs text-textSecondary mb-3">
          Fitness (CTL) is your 42-day load average; Fatigue (ATL) is 7-day. The
          gap is your form.
        </p>
        {hasLoadData ? (
          <FitnessCurveChart data={chartData} />
        ) : (
          <p className="text-sm text-textSecondary text-center py-6">
            Not enough HR-bearing activity yet to plot fitness and fatigue.
          </p>
        )}
      </Card>

      {/* Weekly Training Load tile (replaced the 16-week stacked bar chart) */}
      <WeeklyLoadTile
        workouts={workouts}
        maxHr={maxHr}
        restingHr={restingHr}
        runTitleMap={runTitleMap}
      />

      {/* Running Intensity by HR Zone — distance-weighted share per zone */}
      <Card>
        <h3 className="text-sm font-semibold text-textPrimary mb-1">
          Running Intensity by HR Zone
        </h3>
        <p className="text-xs text-textSecondary mb-3">
          Percentage of running miles in each HR zone, weighted by distance.
          Based on per-mile HR from your last 8 weeks of GPS runs.
        </p>

        {intensityLoading ? (
          <p className="text-sm text-textSecondary text-center py-6">
            Loading per-mile heart rate…
          </p>
        ) : !intensity || intensity.totalMiles <= 0 ? (
          <p className="text-sm text-textSecondary text-center py-6">
            Per-mile heart rate data not available yet.
          </p>
        ) : (
          <>
            {/* Single horizontal stacked bar, split into 5 zone segments. */}
            <div className="flex w-full h-3 rounded-full overflow-hidden mb-4">
              {([1, 2, 3, 4, 5] as const).map((z) => {
                const pct =
                  intensity.totalMiles > 0
                    ? (intensity.zoneMiles[z] / intensity.totalMiles) * 100
                    : 0;
                if (pct <= 0) return null;
                return (
                  <div
                    key={z}
                    className={ZONE_STYLES[z].bg}
                    style={{ width: `${pct}%` }}
                    title={`Z${z} ${ZONE_STYLES[z].label} — ${pct.toFixed(1)}%`}
                  />
                );
              })}
            </div>

            {/* Per-zone legend rows */}
            <div className="flex flex-col gap-1.5">
              {([1, 2, 3, 4, 5] as const).map((z) => {
                const miles = intensity.zoneMiles[z];
                const pct =
                  intensity.totalMiles > 0
                    ? (miles / intensity.totalMiles) * 100
                    : 0;
                return (
                  <div
                    key={z}
                    className="flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`inline-block w-2.5 h-2.5 rounded-sm shrink-0 ${ZONE_STYLES[z].bg}`}
                      />
                      <span className="text-textPrimary font-medium">
                        Z{z} {ZONE_STYLES[z].label}
                      </span>
                      <span className="text-textSecondary tabular-nums">
                        {zoneBpmLabel(z, { maxHr, restingHr })} bpm
                      </span>
                    </div>
                    <span className="text-textPrimary font-semibold tabular-nums">
                      {pct.toFixed(1)}%
                    </span>
                  </div>
                );
              })}
            </div>

            <p className="text-xs text-textSecondary mt-3">
              Based on {intensity.runsCounted}{" "}
              {intensity.runsCounted === 1 ? "run" : "runs"} ·{" "}
              {intensity.totalMiles.toFixed(1)} mi of per-mile HR data.
            </p>
          </>
        )}
      </Card>
    </>
  );
}

// ─── Cardio Fitness (VO₂ max) Card ───────────────────────────────────────────



function formatVo2DateShort(iso: string): string {
  // iso comes as YYYY-MM-DD from healthMetrics doc id/date field — parse as
  // a local date (avoid UTC shift from `new Date("YYYY-MM-DD")`).
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function CardioFitnessCard({
  history,
  loading,
}: {
  history: Vo2Entry[];
  loading: boolean;
}) {
  if (loading) {
    return (
      <Card>
        <p className="text-sm text-textSecondary text-center py-16">
          Loading Cardio Fitness data…
        </p>
      </Card>
    );
  }

  if (history.length === 0) {
    return (
      <Card>
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide inline-flex items-center">
            <span>Cardio fitness (VO₂ max)</span>
            <InfoTooltip
              ariaLabel="What is VO₂ max?"
              content={VO2_TOOLTIP_COPY}
              widthPx={300}
            />
          </p>
        </div>
        <p className="text-sm text-textSecondary text-center py-10">
          No Cardio Fitness data yet — generated by Apple Watch after outdoor workouts.
        </p>
      </Card>
    );
  }

  const latest = history[history.length - 1];
  const currentVo2 = latest.value;
  const currentVo2Date = formatVo2DateShort(latest.date);
  const band = ratingBand(currentVo2);

  // Descriptive only (Phase 3L): the 28-day median is computed over the FULL
  // history so early chart points have their trailing window, and uses only
  // readings dated on or before each point. Nothing is interpolated.
  const trendSeries = buildVo2TrendSeries(history);
  const recentPoints = trendSeries.points.filter(
    (p) => isDateOnlyWithinPastMonths(p.date, 12),
  );
  const chartData = recentPoints.map((p) => ({
    date: formatVo2DateShort(p.date),
    value: Number(p.value.toFixed(1)),
    trend: p.median28 === null ? null : Number(p.median28.toFixed(1)),
  }));
  const recentLevel = summarizeVo2Trend(
    { ...trendSeries, points: recentPoints },
    toLocalIsoDate(new Date()),
  );

  return (
    <Card>
      {/* Header row */}
      <div className="flex items-center justify-between mb-5">
        <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide inline-flex items-center">
          <span>Cardio fitness (VO₂ max)</span>
          <InfoTooltip
            ariaLabel="What is VO₂ max?"
            content={VO2_TOOLTIP_COPY}
            widthPx={300}
          />
        </p>
      </div>

      {/* KPI row */}
      <div className="text-center mb-6">
        <p className="text-4xl font-bold text-textPrimary tabular-nums">
          {currentVo2.toFixed(1)}
        </p>
        <p className="text-xs text-textSecondary mt-1">ml/kg·min</p>
        <p className="text-xs text-textSecondary mt-0.5">
          Updated {currentVo2Date}
        </p>
      </div>

      {/* Population band */}
      <div className="mb-2">
        <div className="grid grid-cols-5 gap-1 items-end">
          {VO2_NORMS.bands.map((b, i) => {
            const active = i === band.index;
            const height = active ? 36 : 18;
            const opacity = active ? 1 : 0.3;
            return (
              <div key={b.label} className="flex flex-col items-center">
                <div className="h-5 w-full flex items-end justify-center">
                  {active && (
                    <span
                      className="text-[10px] font-semibold leading-none"
                      style={{ color: b.color }}
                    >
                      ▼ you
                    </span>
                  )}
                </div>
                <div
                  className="w-full rounded-md"
                  style={{
                    height: `${height}px`,
                    backgroundColor: b.color,
                    opacity,
                  }}
                />
                <p className="text-[10px] font-semibold text-textPrimary mt-1 text-center leading-tight">
                  {b.label}
                </p>
                <p className="text-[10px] text-textSecondary tabular-nums leading-tight">
                  {VO2_BAND_RANGES[i]}
                </p>
              </div>
            );
          })}
        </div>
        <p className="text-[11px] text-textSecondary text-center mt-3">
          ACSM norms · {VO2_NORMS.label} · consistent with Apple Health.
        </p>
      </div>

      {/* Trend chart */}
      <div className="mt-5">
        {chartData.length === 0 ? (
          <p className="text-sm text-textSecondary text-center py-10">
            No recent Cardio Fitness data — Apple Watch generates readings after outdoor workouts.
          </p>
        ) : (
          <Vo2TrendChart data={chartData} referenceLevel={recentLevel.referenceMedian} />
        )}
        <div className="flex items-center justify-center gap-4 mt-2 text-[11px] text-textSecondary">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-3 h-0.5 rounded-full"
              style={{ backgroundColor: 'var(--color-chart-primary)' }}
            />
            VO₂ max readings
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-3 border-t border-dashed"
              style={{ borderColor: '#639922' }}
            />
            Median of readings shown
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block w-3 border-t-2 border-dashed"
              style={{ borderColor: 'var(--color-chart-secondary)' }}
            />
            28-day median (3+ readings)
          </span>
        </div>
        <p className="text-[11px] text-textSecondary text-center mt-2">
          Apple Watch estimates, not a lab measurement. Descriptive only — not a race prediction.
          {recentLevel.stale && recentLevel.daysSinceLatest !== null
            ? ` Latest reading is ${recentLevel.daysSinceLatest} days old.`
            : ''}
        </p>
      </div>
    </Card>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

function FitnessInsightsTab({
  workouts,
  plans,
  maxHr,
  restingHr,
  statsData,
}: {
  workouts: HealthWorkout[];
  plans: ReturnType<typeof useAppData>["plans"];
  maxHr: number;
  restingHr: number;
  statsData: AggregatedStatsDoc | null;
}) {
  const activeRunningPlan = useMemo(
    () => findActiveRunningPlan(plans),
    [plans]
  );
  const trainingLoadData = useMemo<TrainingLoadSectionData>(() => {
    const DISPLAY_DAYS = 112;
    const PEAK_RUN_LOAD_DAYS = 30;
    const SEED_DAYS = 180;

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const displayStart = new Date(today);
    displayStart.setDate(today.getDate() - (DISPLAY_DAYS - 1));

    const earliestWorkoutTime = workouts.reduce(
      (min, workout) => Math.min(min, workout.startDate.getTime()),
      Infinity
    );
    const seedFromHistory = Number.isFinite(earliestWorkoutTime)
      ? new Date(earliestWorkoutTime)
      : null;
    const seedFromSeedWindow = new Date(today);
    seedFromSeedWindow.setDate(today.getDate() - (SEED_DAYS - 1));
    const seedStart =
      seedFromHistory && seedFromHistory > seedFromSeedWindow
        ? new Date(
            seedFromHistory.getFullYear(),
            seedFromHistory.getMonth(),
            seedFromHistory.getDate()
          )
        : seedFromSeedWindow;

    const seedableWorkouts = workouts.filter(
      (workout) => workout.startDate >= seedStart
    );
    const dailyMap = buildDailyLoadMap(seedableWorkouts, maxHr, restingHr);
    const fullSeries = buildLoadEwmaSeries(dailyMap, seedStart, today);
    const displaySeries = fullSeries.slice(
      Math.max(0, fullSeries.length - DISPLAY_DAYS)
    );
    const last = fullSeries[fullSeries.length - 1] ?? null;
    const daysOfData = fullSeries.length;

    const peakStart = new Date(today);
    peakStart.setDate(today.getDate() - (PEAK_RUN_LOAD_DAYS - 1));
    const peakStartTime = peakStart.getTime();
    let peakRunLoad = 0;
    let peakRunDate: Date | null = null;
    for (const workout of workouts) {
      if (!workout.isRunLike || workout.startDate.getTime() < peakStartTime) {
        continue;
      }
      const score = resolveDisplayLoad(workout, maxHr, restingHr);
      if (score == null) continue;
      if (score > peakRunLoad) {
        peakRunLoad = score;
        peakRunDate = workout.startDate;
      }
    }

    const SIXMO_DAYS = 180;
    const sixMonthSeries = fullSeries.slice(
      Math.max(0, fullSeries.length - SIXMO_DAYS)
    );
    const sixMonthCtl = sixMonthSeries.map((point) => point.ctl);
    const sixMonthAtl = sixMonthSeries.map((point) => point.atl);
    const ctl4wAgo = valueNWeeksAgo(fullSeries, 4, "ctl");
    const atl4wAgo = valueNWeeksAgo(fullSeries, 4, "atl");

    const sixMoCutoffMs = today.getTime() - SIXMO_DAYS * 86400 * 1000;
    const runSessionLoads: number[] = [];
    const workoutSessionLoads: number[] = [];
    for (const workout of workouts) {
      if (workout.startDate.getTime() < sixMoCutoffMs) continue;
      if (workout.isRunLike) {
        if (workout.distanceMiles < MIN_RUN_MILES_FOR_AVG) continue;
      } else if (workout.durationSeconds < MIN_WORKOUT_SECONDS_FOR_AVG) {
        continue;
      }
      const score = resolveDisplayLoad(workout, maxHr, restingHr);
      if (score == null) continue;
      if (workout.isRunLike) runSessionLoads.push(score);
      else workoutSessionLoads.push(score);
    }

    const weekStartMonday = getWeekStart(today);
    const weekStartMs = weekStartMonday.getTime();
    const weekEndMs = weekStartMs + 7 * 86400 * 1000;
    const thisWeekRuns: number[] = [];
    const thisWeekWorkouts: number[] = [];
    for (const workout of workouts) {
      const timestamp = workout.startDate.getTime();
      if (timestamp < weekStartMs || timestamp >= weekEndMs) continue;
      if (workout.isRunLike) {
        if (workout.distanceMiles < MIN_RUN_MILES_FOR_AVG) continue;
      } else if (workout.durationSeconds < MIN_WORKOUT_SECONDS_FOR_AVG) {
        continue;
      }
      const score = resolveDisplayLoad(workout, maxHr, restingHr);
      if (score == null) continue;
      if (workout.isRunLike) thisWeekRuns.push(score);
      else thisWeekWorkouts.push(score);
    }
    const average = (values: number[]): number | null =>
      values.length > 0
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null;

    return {
      displaySeries,
      last,
      daysOfData,
      peakRunLoad: peakRunDate ? peakRunLoad : null,
      peakRunDate,
      sixMonthCtl,
      sixMonthAtl,
      ctl4wAgo,
      atl4wAgo,
      runSessionLoads,
      workoutSessionLoads,
      thisWeekRunAvg: average(thisWeekRuns),
      thisWeekWorkoutAvg: average(thisWeekWorkouts),
    };
  }, [workouts, maxHr, restingHr]);
  const runTitleMap = useMemo(
    () => buildRunTitleMap(activeRunningPlan, workouts),
    [activeRunningPlan, workouts]
  );

  return (
    <>
      <SectionHeader icon={Heart} title="Cardio Fitness (VO₂ max)" />
      <CardioFitnessCard history={statsData?.vo2History ?? []} loading={false} />
      <SectionHeader icon={Activity} title="Training Load" />
      <TrainingLoadSection
        data={trainingLoadData}
        workouts={workouts}
        restingHr={restingHr}
        runTitleMap={runTitleMap}
        intensity={statsData?.hrZoneDistribution ?? null}
        intensityLoading={false}
        maxHr={maxHr}
      />
    </>
  );
}

function overallConfidence(
  _fit5k: RiegelFit | null,
  fitLong: RiegelFit | null
): string {
  if (!fitLong) return "Limited Data";
  if (fitLong.n >= 6 && fitLong.r2 >= 0.55) return "High";
  if (fitLong.n >= 4 && fitLong.r2 >= 0.45) return "Moderate";
  return "Limited Data";
}

interface PerformanceTabData {
  fit5k: RiegelFit | null;
  fitTen: RiegelFit | null;
  fitHalf: RiegelFit | null;
  fitMarathon: RiegelFit | null;
  confidence: string;
  confidenceLevel: "good" | "ok" | "low";
  predictions: Array<{ label: string; distance: number; time: number | null }>;
  runAnalysisWorkouts: RunAnalysisWorkout[];
  yearRuns: HealthWorkout[];
  prs: AggregatedStatsDoc["personalRecordsByYear"]["prs"];
  specificPrs: AggregatedStatsDoc["personalRecordsByYear"]["specificPrs"];
  paceTrendData: AggregatedStatsDoc["paceTrends"];
  hasPaceTrend: boolean;
  fastestMileByYear: Record<number, AggregatedStatsDoc["fastestMileSegment"]>;
  /** Years offered by the PR year selector (runs' years + current local year). */
  prYearOptions: PrYearOption[];
  /** True while the current-year cached PRs cannot yet be painted (stale statsYear). */
  prsPending: boolean;
}

const PR_BUCKETS = ["1–3 mi", "3–6 mi", "6–7 mi", "7–10 mi", "10+ mi"];
const SPECIFIC_DISTANCES = [
  "5K",
  "5 Miles",
  "10K",
  "15K",
  "10 Miles",
  "Half Marathon",
];

function PerformanceTabScope({
  workouts,
  raceInputs,
  selectedYear,
  currentYear,
  statsData,
  statsFailed,
  children,
}: {
  workouts: HealthWorkout[];
  raceInputs: { raceDate: Date | string; distanceMiles: number }[];
  selectedYear: number;
  currentYear: number;
  statsData: AggregatedStatsDoc | null;
  statsFailed: boolean;
  children: (data: PerformanceTabData) => React.ReactNode;
}) {
  const racePerformanceEnabled = isRacePerformanceDisplayEnabled();
  const runs = useMemo(
    () => workouts.filter((workout) => workout.isRunLike),
    [workouts]
  );
  const runAnalysisWorkouts = useMemo<RunAnalysisWorkout[]>(
    () =>
      runs.map((run) => ({
        workoutId: run.workoutId,
        date: run.startDate.toISOString(),
        distanceMiles: run.distanceMiles,
        durationSeconds: run.durationSeconds,
        avgPaceSecPerMile: run.avgPaceSecPerMile,
        avgHeartRate: run.avgHeartRate,
        cadenceSPM: run.cadenceSPM,
        activityType: run.activityType,
        trainingLoadV2: run.trainingLoadV2,
      })),
    [runs]
  );
  const runInputs = useMemo(
    () =>
      runs.map((run) => ({
        workoutId: run.workoutId,
        distanceMiles: run.distanceMiles,
        durationSeconds: run.durationSeconds,
        startDate: run.startDate,
        activityType: run.activityType,
        sourceName: run.sourceName,
      })),
    [runs]
  );
  const efforts = useMemo(
    () => racePerformanceEnabled ? [] : buildQualifyingEfforts(runInputs, 56, { races: raceInputs }),
    [runInputs, raceInputs, racePerformanceEnabled]
  );
  const fit5k = useMemo(
    () => racePerformanceEnabled ? null : fitRiegel(efforts, 3.1069, 0, { min: 0.9, max: 1.3 }),
    [efforts, racePerformanceEnabled]
  );
  const fitTen = useMemo(
    () => racePerformanceEnabled ? null : fitRiegel(efforts, 10.0, 3.0, { min: 1.04, max: 1.10 }),
    [efforts, racePerformanceEnabled]
  );
  const fitHalf = useMemo(
    () => racePerformanceEnabled ? null : fitRiegel(efforts, 13.109, 3.0, { min: 1.04, max: 1.10 }),
    [efforts, racePerformanceEnabled]
  );
  const fitMarathon = useMemo(
    () => racePerformanceEnabled ? null : fitRiegel(efforts, 26.219, 3.0, { min: 1.04, max: 1.10 }),
    [efforts, racePerformanceEnabled]
  );
  const yearRuns = useMemo(
    () => runs.filter((run) => run.startDate.getFullYear() === selectedYear),
    [runs, selectedYear]
  );

  const prYearOptions = useMemo(
    () => buildPrYearOptions(runs, currentYear),
    [runs, currentYear]
  );
  // Current-year records come from the cached aggregate, but ONLY once its
  // statsYear matches the local year (a 2026 doc must never be painted under a
  // 2027 label). Every other year — and the current year when the aggregate
  // cannot be validated because it errored — is computed from live workouts
  // with the same functions the aggregate uses. No extra Firestore reads.
  const isCurrentYear = selectedYear === currentYear;
  const statsYearFresh = isStatsYearCurrent(statsData, currentYear);
  const prsPending = isCurrentYear && !statsYearFresh && !statsFailed;
  const liveRecords = useMemo(
    () =>
      !isCurrentYear || (!statsYearFresh && statsFailed)
        ? {
            records: buildPersonalRecordsByYear(workouts, selectedYear),
            fastestMile: buildFastestMileFromBestEfforts(workouts, selectedYear),
          }
        : null,
    [isCurrentYear, statsYearFresh, statsFailed, workouts, selectedYear]
  );
  const yearRecords = prsPending
    ? null
    : liveRecords?.records ?? statsData?.personalRecordsByYear ?? null;
  const yearFastestMile = prsPending
    ? null
    : liveRecords
      ? liveRecords.fastestMile
      : statsData?.fastestMileSegment ?? null;

  const confidence = overallConfidence(fit5k, fitHalf);
  const paceTrendData = statsData?.paceTrends ?? [];
  const t5k = fit5k ? predictSeconds(fit5k, 3.1069) : null;
  const t10 = fitTen ? predictSeconds(fitTen, 10.0) : null;
  const tHalf = fitHalf ? predictSeconds(fitHalf, 13.109) : null;
  const tMar = fitMarathon ? predictSeconds(fitMarathon, 26.219) : null;

  return children({
    fit5k,
    fitTen,
    fitHalf,
    fitMarathon,
    confidence,
    confidenceLevel:
      confidence === "High" ? "good" : confidence === "Moderate" ? "ok" : "low",
    predictions: [
      { label: "5K", distance: 3.1069, time: t5k },
      { label: "10 Miler", distance: 10.0, time: t10 },
      { label: "Half Marathon", distance: 13.109, time: tHalf },
      { label: "Marathon", distance: 26.219, time: tMar },
    ],
    runAnalysisWorkouts,
    yearRuns,
    prs: yearRecords?.prs ?? [],
    specificPrs: yearRecords?.specificPrs ?? [],
    paceTrendData,
    hasPaceTrend: paceTrendData.some(
      (week) => week.short || week.medium || week.long
    ),
    fastestMileByYear: {
      [selectedYear]: yearFastestMile,
    },
    prYearOptions,
    prsPending,
  });
}

export default function PersonalInsightsPage() {
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const uid = user?.uid ?? null;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  useEffect(() => {
    function forwardLegacyPerformanceLink() {
      if (window.location.hash === "#performance-analysis") {
        window.removeEventListener("hashchange", forwardLegacyPerformanceLink);
        router.replace(PERFORMANCE_ANALYSIS_HREF);
      }
    }
    window.addEventListener("hashchange", forwardLegacyPerformanceLink);
    forwardLegacyPerformanceLink();
    return () => window.removeEventListener("hashchange", forwardLegacyPerformanceLink);
  }, [router]);
  useClientPagePerformance("/personal-insights");
  useClientPerformanceMark(
    "training:personal-insights:shell-visible",
    true
  );

  // ── Tab state (URL-synced) ────────────────────────────────────────────────
  // Read the initial tab from ?tab=; anything missing/invalid falls back to
  // "fitness" WITHOUT rewriting the URL. The URL is only written when the user
  // actively clicks a tab (see selectTab). Declared with the other page-level
  // hooks — above the loading early-return — to keep all hooks unconditional
  // (React #310 guard).
  const tabParam = searchParams.get("tab");
  const initialTab: InsightsTab =
    tabParam === "fitness" ||
    tabParam === "performance" ||
    tabParam === "workouts"
      ? tabParam
      : "fitness";
  const [activeTab, setActiveTab] = useState<InsightsTab>(initialTab);

  function selectTab(tab: InsightsTab) {
    setActiveTab(tab);
    // This is client-only view state, so use Next's integrated native History
    // API instead of starting a route navigation. Preserve any unrelated query
    // parameters while keeping refresh/deep-link behavior deterministic.
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.set("tab", tab);
    window.history.replaceState(null, "", `${pathname}?${nextParams}`);
  }

  function askCoach(question: string) {
    router.push(`/coach?q=${encodeURIComponent(question)}`);
  }

  // Shared cross-page data (workouts / plans / races / overrides / HR anchors)
  // now comes from AppDataContext instead of a per-page Promise.all fetch.
  const {
    workouts: rawWorkouts,
    overrides,
    races,
    plans,
    maxHr,
    restingHr,
    workoutsLoading,
    workoutsResolution,
    settingsResolution,
    racesResolution,
    overridesResolution,
    sourceHasLoaded,
  } = useAppData();

  // Apply overrides and drop excluded workouts — same processing the old
  // per-page fetch did inline before setting local state.
  const workouts = useMemo(
    () => selectEffectiveWorkouts(rawWorkouts, overrides),
    [rawWorkouts, overrides]
  );
  const raceInputs = useMemo(
    () =>
      races
        .map((r) => {
          const distance = r.raceDistance === "custom"
            ? (r.customDistanceMiles ?? 0)
            : (RACE_DISTANCE_MILES[r.raceDistance] ?? 0);
          return { raceDate: r.raceDate, distanceMiles: distance };
        })
        .filter((r) => r.distanceMiles > 0),
    [races]
  );
  const activeRace = useMemo(
    () => races.find((race) => race.isActive) ?? null,
    [races]
  );
  const stats = useAggregatedStats(
    uid,
    workouts,
    maxHr,
    restingHr,
    raceInputs,
    {
      workouts: workoutsResolution,
      settings: settingsResolution,
      races: racesResolution,
      overrides: overridesResolution,
    },
    {
      enabled: activeTab !== "workouts",
      sessionEpoch,
      isSessionCurrent,
      activeRaceId: activeRace?.id ?? null,
      activeRaceDate: activeRace?.raceDate.slice(0, 10) ?? null,
      overrides,
    }
  );
  // Hybrid v1.1 current-fitness table (Race Readiness tab). Bounded, demand-driven VO₂ max and HR-stream evidence — the SAME session-scoped
  // stores Plan Insights uses, so both pages show identical half-marathon numbers. Nothing is read unless the experiment is enabled, this
  // tab is showing and the performance inputs have loaded.
  const hybridV11 = isExperimentalHybridV11Enabled();
  const physiologyTimeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const physiologyDay = useEstimateDay(false, physiologyTimeZone);
  const performanceInputsLoaded = sourceHasLoaded.workouts && sourceHasLoaded.overrides && sourceHasLoaded.races;
  const physiology = usePhysiologyEvidence({
    enabled: hybridV11 && activeTab === "performance" && pathname === "/personal-insights" && isPhysiologyHydrationEnabled(),
    uid, sessionEpoch, isSessionCurrent, races, workouts: rawWorkouts, overrides, timeZone: physiologyTimeZone, day: physiologyDay,
    ready: hybridV11 && performanceInputsLoaded,
  });
  const initialLoadPending =
    activeTab === "workouts"
      ? workoutsLoading
      : stats.loading && stats.data === null;
  const [hasCompletedInitialLoad, setHasCompletedInitialLoad] = useState(
    () => !initialLoadPending
  );
  useEffect(() => {
    if (initialLoadPending) return;
    const timer = window.setTimeout(() => setHasCompletedInitialLoad(true), 0);
    return () => window.clearTimeout(timer);
  }, [initialLoadPending]);
  const showInitialSkeleton =
    initialLoadPending && !hasCompletedInitialLoad;
  useClientPerformanceMark(
    "training:personal-insights:usable",
    !showInitialSkeleton,
    {
      measureFrom: "training:auth-ready",
      measureName: "training:personal-insights:usable-duration",
    }
  );
  useClientPerformanceMark(
    "training:personal-insights:data-ready",
    activeTab === "workouts" && !workoutsLoading,
    { detail: { cacheSource: "app-data" } }
  );

  // Device-local year; advances at local midnight / on focus, and the PR year
  // selector follows it unless the user picked an earlier year.
  const currentYear = useCurrentLocalYear();
  const [selectedYear, setSelectedYear] = useRollingSelectedYear(currentYear);

  if (showInitialSkeleton) {
    return <PersonalInsightsSkeleton />;
  }

  return (
    <div className="flex flex-col gap-6 p-6 lg:p-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-textPrimary">Personal Insights</h1>
        <button
          onClick={() => askCoach(
            isRacePerformanceDisplayEnabled()
              ? 'Analyze my completed training, pace trends, and personal records. What do they describe about my preparation, and what race evidence is still needed?'
              : 'Analyze my personal running trends and fitness ' +
            'progression. What do my pace trends, PRs, and ' +
            'predicted race times suggest about my fitness ' +
            'development over time?'
          )}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary/10 text-primary text-sm font-semibold hover:bg-primary/20 transition-colors"
        >
          <BotMessageSquare className="w-4 h-4" />
          Ask AI Coach
        </button>
      </div>

      <InsightsTabsBar value={activeTab} onChange={selectTab} />

      {/* ── Fitness & Load ───────────────────────────────── */}
      {activeTab === "fitness" && (
        <FitnessInsightsTab
          workouts={workouts}
          plans={plans}
          maxHr={maxHr}
          restingHr={restingHr}
          statsData={stats.data}
        />
      )}

      {/* ── Race Readiness ───────────────────────────────── */}
      {activeTab === "performance" && (
        <PerformanceTabScope
          workouts={workouts}
          raceInputs={raceInputs}
          selectedYear={selectedYear}
          currentYear={currentYear}
          statsData={stats.data}
          statsFailed={Boolean(stats.error)}
        >
          {({
            fit5k,
            fitTen,
            fitHalf,
            fitMarathon,
            confidence,
            confidenceLevel,
            predictions,
            runAnalysisWorkouts,
            yearRuns,
            prs,
            specificPrs,
            paceTrendData,
            hasPaceTrend,
            fastestMileByYear,
            prYearOptions,
            prsPending,
          }) => (
        <>
      {/* ── Predicted Race Times ─────────────────────────── */}
      <SectionHeader icon={Timer} title={isRacePerformanceDisplayEnabled() && !hybridV11 ? "Race Performance" : "Predicted Race Times"} />

      {hybridV11 ? (
        // One table of Hybrid v1.1 current-fitness estimates (5K, 10 miles, half marathon, marathon). Replaces the legacy Riegel presentation here;
        // the Plan Insights official / HR-enhanced / race-day-forecast rows are separate and untouched.
        <Card>
          <CurrentFitnessEstimates
            races={races}
            workouts={rawWorkouts}
            overrides={overrides}
            sources={{ workouts: sourceHasLoaded.workouts, overrides: sourceHasLoaded.overrides, races: sourceHasLoaded.races }}
            physiology={physiology}
          />
          <button
            onClick={() => askCoach(
              'Based on my current-fitness race estimates, how realistic is ' +
              'my half marathon goal? What training would most ' +
              'improve my race readiness?'
            )}
            className="text-xs text-primary hover:underline flex items-center gap-1 mt-4"
          >
            <BotMessageSquare className="w-3 h-3" />
            Ask about my race predictions
          </button>
        </Card>
      ) : isRacePerformanceDisplayEnabled() ? (
        <Card>
          <p className="font-semibold text-textPrimary">Numerical race predictions unavailable</p>
          <p className="text-sm text-textSecondary mt-2">{RACE_PERFORMANCE_UNAVAILABLE_REASON}</p>
          <button type="button" className="text-sm text-primary hover:underline mt-3" onClick={() => router.push('/plan-insights')}>
            Review race evidence and training progress
          </button>
        </Card>
      ) : <Card>
        <div className="flex items-center justify-between mb-5">
          <p className="text-xs text-textSecondary">Based on last 8 weeks of training</p>
          <MetricBadge label="Confidence" value={confidence} level={confidenceLevel} />
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {predictions.map((p) => (
            <div key={p.label} className="text-center">
              <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-2">
                {p.label}
              </p>
              <p className="text-2xl font-bold text-textPrimary tabular-nums">
                {formatRaceTime(p.time)}
              </p>
              <p className="text-xs text-textSecondary mt-1">
                {p.time ? formatRacePace(p.time, p.distance) : "—"}
              </p>
            </div>
          ))}
        </div>

        {!fit5k && !fitTen && !fitHalf && !fitMarathon && (
          <p className="text-xs text-textSecondary mt-4 text-center">
            Need 4+ qualifying runs in the last 8 weeks for predictions.
          </p>
        )}

        {/* Show the model line for the strongest long fit available — prefer
            half (closest to the prior `fitLong` semantics), fall back to
            marathon, then 10mi, so post-race recovery still gets a model
            summary even when only the half fit is unlocked. */}
        {(() => {
          const modelFit = fitHalf ?? fitMarathon ?? fitTen;
          if (!modelFit) return null;
          return (
            <p className="text-xs text-textSecondary mt-4 text-center">
              Model: {modelFit.n} efforts, R² {modelFit.r2.toFixed(2)}, exponent{" "}
              {modelFit.k.toFixed(3)}
            </p>
          );
        })()}
        <button
          onClick={() => askCoach(
            'Based on my predicted race times, how realistic is ' +
            'my half marathon goal? What training would most ' +
            'improve my predicted finish time?'
          )}
          className="text-xs text-primary hover:underline flex items-center gap-1 mt-2"
        >
          <BotMessageSquare className="w-3 h-3" />
          Ask about my race predictions
        </button>
      </Card>}

      {/* Best Efforts hidden per product decision (overlaps the PR table below).
          Calc + data retained (./BestEffortsSection); restore by uncommenting. */}
      {/*
      <SectionHeader icon={Trophy} title="Best Efforts" />

      <BestEffortsSection runs={runs} />
      */}

      {/* ── Run Analysis (merged metric trend by distance range) ──────── */}
      <RunAnalysisSection
        workouts={runAnalysisWorkouts}
        restingHr={restingHr}
        maxHr={maxHr}
      />

      {/* ── Pace Trends (Last 8 Weeks) ───────────────────── */}
      <SectionHeader icon={TrendingUp} title="Pace Trends — Last 8 Weeks" />

      {hasPaceTrend ? (
        <Card>
          <PaceTrendChart data={paceTrendData} />
          <p className="text-xs text-textSecondary mt-3 text-center">
            Lower on chart = faster pace. Gaps indicate no runs in that bucket for the week.
          </p>
        </Card>
      ) : (
        <Card>
          <p className="text-sm text-textSecondary text-center">
            Not enough recent data for pace trends. Keep logging runs!
          </p>
        </Card>
      )}

      {/* ── Weather impact (pace & HR vs. temperature) ──── */}
      <SectionHeader icon={CloudSun} title="Weather Impact" />

      <WeatherImpactSection workouts={workouts} />

      {/* ── Personal Records by Year ─────────────────────── */}
      <SectionHeader icon={Trophy} title="Personal Records by Year" />

      <Card>
        {/* Year selector — same chevron navigator as the Runs page. Years are
            newest-first: ← goes older (idx + 1), → goes newer (idx - 1). */}
        {(() => {
          const years = prYearOptions.map((o) => o.year);
          const idx = years.indexOf(selectedYear);
          return (
            <div className="flex items-center justify-center gap-1 mb-5">
              <button
                onClick={() => { if (idx >= 0 && idx < years.length - 1) setSelectedYear(years[idx + 1]); }}
                disabled={idx < 0 || idx >= years.length - 1}
                className="p-1.5 rounded-lg hover:bg-surface text-textSecondary disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                aria-label="Previous year"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-lg font-bold text-textPrimary tabular-nums w-16 text-center">
                {selectedYear}
              </span>
              <button
                onClick={() => { if (idx > 0) setSelectedYear(years[idx - 1]); }}
                disabled={idx <= 0}
                className="p-1.5 rounded-lg hover:bg-surface text-textSecondary disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                aria-label="Next year"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          );
        })()}

        {yearRuns.length === 0 ? (
          <p className="text-sm text-textSecondary text-center py-8">
            No runs logged in {selectedYear} yet.
          </p>
        ) : prsPending ? (
          <div className="flex flex-col gap-3 py-2" aria-busy="true" aria-label="Loading personal records">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-8 rounded-lg bg-surface animate-pulse" />
            ))}
          </div>
        ) : (
        <>

        {/* Unified PR table with two sections */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-2 text-textSecondary font-medium">Distance</th>
                <th className="text-right py-2 text-textSecondary font-medium">Pace</th>
                <th className="text-right py-2 text-textSecondary font-medium">Time</th>
                <th className="text-right py-2 text-textSecondary font-medium">Date</th>
              </tr>
            </thead>
            <tbody>
              {/* Section 1: Best Pace by Distance */}
              <tr>
                <td colSpan={4} className="pt-4 pb-1">
                  <span className="text-xs font-semibold text-textSecondary uppercase tracking-widest">
                    Best Pace by Distance
                  </span>
                </td>
              </tr>

              {/* 1 Mile — from GPS segments */}
              {(() => {
                const mile = fastestMileByYear[selectedYear];
                return (
                  <tr className="border-b border-border/50">
                    <td className="py-3 text-textSecondary font-medium">1 Mile</td>
                    {mile ? (
                      <>
                        <td className="py-3 text-right font-semibold text-textPrimary tabular-nums">
                          {formatPaceLabel(mile.seconds)} /mi
                        </td>
                        <td className="py-3 text-right text-textSecondary tabular-nums">
                          {formatTotalTime(mile.seconds)}
                        </td>
                        <td className="py-3 text-right text-textSecondary text-xs">
                          {mile.date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="py-3 text-right text-textSecondary">—</td>
                        <td className="py-3 text-right text-textSecondary">—</td>
                        <td className="py-3 text-right text-textSecondary">—</td>
                      </>
                    )}
                  </tr>
                );
              })()}

              {PR_BUCKETS.map((label, idx) => {
                const pr = prs[idx];
                return (
                  <tr key={label} className="border-b border-border/50">
                    <td className="py-3 text-textSecondary font-medium">{label}</td>
                    {pr ? (
                      <>
                        <td className="py-3 text-right font-semibold text-textPrimary tabular-nums">
                          {formatPaceLabel(pr.pace)} /mi
                        </td>
                        <td className="py-3 text-right text-textSecondary tabular-nums">
                          {formatTotalTime(pr.pace * pr.miles)}
                        </td>
                        <td className="py-3 text-right text-textSecondary text-xs">
                          {pr.date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="py-3 text-right text-textSecondary">—</td>
                        <td className="py-3 text-right text-textSecondary">—</td>
                        <td className="py-3 text-right text-textSecondary">—</td>
                      </>
                    )}
                  </tr>
                );
              })}

              {/* Section 2: Specific Runs */}
              <tr>
                <td colSpan={4} className="pt-6 pb-1">
                  <span className="text-xs font-semibold text-textSecondary uppercase tracking-widest">
                    Specific Runs
                  </span>
                </td>
              </tr>
              {SPECIFIC_DISTANCES.map((label, idx) => {
                const pr = specificPrs[idx];
                return (
                  <tr key={label} className="border-b border-border/50">
                    <td className="py-3 text-textSecondary font-medium">{label}</td>
                    {pr ? (
                      <>
                        <td className="py-3 text-right font-semibold text-textPrimary tabular-nums">
                          {formatPaceLabel(pr.pace)} /mi
                        </td>
                        <td className="py-3 text-right text-textSecondary tabular-nums">
                          {formatTotalTime(pr.totalSeconds)}
                        </td>
                        <td className="py-3 text-right text-textSecondary text-xs">
                          {pr.date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="py-3 text-right text-textSecondary">—</td>
                        <td className="py-3 text-right text-textSecondary">—</td>
                        <td className="py-3 text-right text-textSecondary">—</td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="text-xs text-textSecondary mt-3 text-center">
          {yearRuns.length} runs in {selectedYear}
        </p>
        </>
        )}
        <button
          onClick={() => askCoach(
            'What do my personal records across distances suggest ' +
            'about my fitness trajectory? Am I improving, plateauing, ' +
            'or declining? What should I do differently?'
          )}
          className="text-xs text-primary hover:underline flex items-center gap-1 mt-2"
        >
          <BotMessageSquare className="w-3 h-3" />
          Ask about my PRs and trends
        </button>
      </Card>

        </>
          )}
        </PerformanceTabScope>
      )}

      {/* ── Workout Trends ───────────────────────────────── */}
      {activeTab === "workouts" && uid && (
        <WorkoutTrendsSection workouts={workouts} />
      )}
    </div>
  );
}
