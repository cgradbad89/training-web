"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import {
  Trophy,
  TrendingUp,
  BotMessageSquare,
  Heart,
  CloudSun,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";

import { PersonalInsightsSkeleton } from "./PersonalInsightsSkeleton";
import { InsightsTabsBar, type InsightsTab } from "./InsightsTabsBar";
import { selectRuns } from "@/utils/runSelection";
import { observedRunningStats } from "@/utils/reporting/annualActivity";
import type { RunAnalysisSelection } from "@/components/insights/RunAnalysisSection";
// Best Efforts hidden per product decision (restore with the render block below).
// import { BestEffortsSection } from "./BestEffortsSection";
import { type RunAnalysisWorkout } from "@/lib/runAnalysisTrend";
import { MetricBadge } from "@/components/ui/MetricBadge";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { PERFORMANCE_ANALYSIS_HREF } from "@/lib/performanceAnalysisNavigation";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { type HealthWorkout } from "@/types/healthWorkout";
import { RACE_DISTANCE_LABELS, RACE_DISTANCE_MILES } from "@/types/race";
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
} from "@/utils/dates";
import {
  buildQualifyingEfforts,
  fitRiegel,
  predictSeconds,
  formatRaceTime,
  formatRacePace,
  type RiegelFit,
} from "@/utils/riegelFit";
import { buildDailyLoadMap, buildLoadEwmaSeries } from "@/utils/trainingLoadSeries";
import type { HRZoneNumber } from "@/utils/trainingLoad";
import {
  formatHrZoneBpmLabel,
  hrZoneRangesBpm,
  type HrZoneAnchors,
} from "@/utils/zones";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { type Vo2Entry } from "@/utils/vo2History";
import { readActivityReportReturn, rememberActivityReportReturn, restoreActivityReportPosition } from "@/utils/reporting/activityReportReturn";
import { buildVo2TrendSeries, summarizeVo2Trend, type Vo2TrendSeries } from "@/utils/vo2Trend";
import { isExperimentalHybridV11Enabled, isPhysiologyHydrationEnabled, isRacePerformanceDisplayEnabled, RACE_PERFORMANCE_UNAVAILABLE_REASON } from "@/lib/racePerformanceGate";
import { CurrentFitnessEstimates } from "@/components/insights/CurrentFitnessTable";
import { useEstimateDay } from "@/components/insights/RacePerformancePanel";
import { usePhysiologyEvidence } from "@/hooks/usePhysiologyEvidence";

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

function RunningIntensity({
  intensity, maxHr, restingHr,
}: {
  intensity: AggregatedStatsDoc["hrZoneDistribution"] | null;
  maxHr: number;
  restingHr: number;
}) {
  return (
      <Card>
        <h3 className="text-sm font-semibold text-textPrimary mb-1">
          Running Intensity by HR Zone
        </h3>
        <p className="text-xs text-textSecondary mb-3">
          Percentage of running miles in each HR zone, weighted by distance.
          Based on available per-mile HR from the last 8 weeks of GPS runs, using current HR reserve settings.
        </p>

        {!intensity || intensity.totalMiles <= 0 ? (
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
  series,
  asOf,
  loading,
}: {
  series: Vo2TrendSeries;
  asOf: string;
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

  if (series.points.length === 0) {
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
          This trend needs cardio fitness readings in the history loaded for Personal Insights.
        </p>
      </Card>
    );
  }

  const latest = series.points[series.points.length - 1];
  const currentVo2 = latest.value;
  const currentVo2Date = formatVo2DateShort(latest.date);
  const band = ratingBand(currentVo2);

  // Descriptive only (Phase 3L): the 28-day median is computed over the FULL
  // history so early chart points have their trailing window, and uses only
  // readings dated on or before each point. Nothing is interpolated.
  const recentPoints = series.points.filter(
    (p) => isDateOnlyWithinPastMonths(p.date, 12),
  );
  const chartData = recentPoints.map((p) => ({
    date: formatVo2DateShort(p.date),
    value: Number(p.value.toFixed(1)),
    trend: p.median28 === null ? null : Number(p.median28.toFixed(1)),
  }));
  const recentLevel = summarizeVo2Trend(
    { ...series, points: recentPoints },
    asOf,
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
            No recent readings in this trend window.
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
  maxHr,
  restingHr,
  statsData,
  cardioSeries,
  asOf,
}: {
  workouts: HealthWorkout[];
  maxHr: number;
  restingHr: number;
  statsData: AggregatedStatsDoc | null;
  cardioSeries: Vo2TrendSeries;
  asOf: string;
}) {
  const history = useMemo(() => {
    const DISPLAY_DAYS = 112;
    const SEED_DAYS = 180;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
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
    return fullSeries.slice(-DISPLAY_DAYS);
  }, [workouts, maxHr, restingHr]);
  const chart = history.map((point) => ({
    date: point.date, ctl: Math.round(point.ctl), atl: Math.round(point.atl), tsb: Math.round(point.tsb),
  }));

  return (
    <>
      <SectionHeader icon={Heart} title="Cardio Fitness (VO₂ max)" />
      <CardioFitnessCard series={cardioSeries} asOf={asOf} loading={false} />
      <RunningIntensity intensity={statsData?.hrZoneDistribution ?? null} maxHr={maxHr} restingHr={restingHr} />
      <p className="text-sm text-textSecondary">Qualified provider exercise load is unavailable.</p>
      <details className="rounded-2xl border border-border bg-card p-4">
        <summary className="cursor-pointer text-sm font-semibold text-textPrimary">Historical Training Web fitness curve</summary>
        <p className="my-3 text-xs text-textSecondary">Last 16 weeks · 42-day fitness, 7-day fatigue, and the difference between them.</p>
        {history.some((point) => point.load > 0) ? <FitnessCurveChart data={chart} />
          : <p className="text-sm text-textSecondary">Not enough recorded HR activity to plot the curve.</p>}
      </details>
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

type PersonalInsightReturn = {
  tab: InsightsTab;
  year: number;
  analysis?: RunAnalysisSelection;
  physiologyRequested: boolean;
};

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
  // Read the initial tab from ?tab=; absent or invalid values open Race Readiness. The URL is only written when the user
  // actively clicks a tab (see selectTab). Declared with the other page-level
  // hooks — above the loading early-return — to keep all hooks unconditional
  // (React #310 guard).
  const tabParam = searchParams.get("tab");
  const initialTab: InsightsTab =
    tabParam === "fitness" ||
    tabParam === "performance" ||
    tabParam === "workouts"
      ? tabParam
      : "performance";
  const [saved] = useState(() => readActivityReportReturn<PersonalInsightReturn>("/personal-insights", uid));
  const [activeTab, setActiveTab] = useState<InsightsTab>(saved?.scope.tab ?? initialTab);
  const [physiologyRequested, setPhysiologyRequested] = useState(
    saved?.scope.physiologyRequested ?? tabParam === "performance",
  );
  const [analysisReturn, setAnalysisReturn] = useState(() => saved?.scope.analysis
    ? { selection: saved.scope.analysis, position: saved.position } : undefined);
  const [retainedCardio, setRetainedCardio] = useState<{ uid: string | null; epoch: number; history: Vo2Entry[] } | null>(null);
  const restored = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  function selectTab(tab: InsightsTab) {
    if (tab === activeTab) return;
    restored.current = true;
    setAnalysisReturn(undefined);
    if (tab === "workouts" && stats.data?.vo2History.length) {
      setRetainedCardio({ uid, epoch: sessionEpoch, history: stats.data.vo2History });
    }
    setActiveTab(tab);
    if (tab === "performance") setPhysiologyRequested(true);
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
    maxHr,
    restingHr,
    workoutsLoading,
    workoutsHistoryComplete,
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
  const physiologyAllowed = isPhysiologyHydrationEnabled();
  const physiologyTimeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const physiologyDay = useEstimateDay(false, physiologyTimeZone);
  const performanceInputsLoaded = sourceHasLoaded.workouts && sourceHasLoaded.overrides && sourceHasLoaded.races;
  const physiology = usePhysiologyEvidence({
    enabled: physiologyAllowed && physiologyRequested && activeTab === "performance" && pathname === "/personal-insights",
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
  const [rollingYear, setRollingYear] = useRollingSelectedYear(currentYear);
  const [returnYear, setReturnYear] = useState(saved?.scope.year);
  const selectedYear = returnYear ?? rollingYear;
  function setSelectedYear(year: number) {
    setReturnYear(undefined);
    setRollingYear(year);
  }

  const asOf = toLocalIsoDate(new Date());
  const cardioHistory = stats.data?.vo2History ?? (retainedCardio?.uid === uid && retainedCardio.epoch === sessionEpoch
    ? retainedCardio.history : undefined);
  const cardioSeries = useMemo(() => buildVo2TrendSeries(cardioHistory ?? [], { asOf }), [cardioHistory, asOf]);
  const cardio = summarizeVo2Trend(cardioSeries, asOf);
  const workoutEvidenceReady = sourceHasLoaded.workouts && sourceHasLoaded.overrides &&
    workoutsResolution === "success" && overridesResolution === "success";

  const endurance = useMemo(() => {
    if (!workoutEvidenceReady) return null;
    const start = new Date(asOf + "T00:00:00");
    start.setDate(start.getDate() - 27);
    const end = new Date(asOf + "T00:00:00");
    end.setDate(end.getDate() + 1);
    return observedRunningStats(selectRuns(workouts).filter(run => run.startDate >= start && run.startDate < end));
  }, [workoutEvidenceReady, workouts, asOf]);

  function rememberInsightPosition(focusKey: string, analysis?: RunAnalysisSelection) {
    rememberActivityReportReturn<PersonalInsightReturn>(uid, { tab: activeTab, year: selectedYear, analysis, physiologyRequested }, focusKey);
  }

  useEffect(() => {
    if (!saved || restored.current || showInitialSkeleton || activeTab === "workouts" || saved.scope.analysis ||
        workoutsResolution === "loading" || overridesResolution === "loading" || racesResolution === "loading") return;
    restored.current = true;
    restoreActivityReportPosition(saved.position, heading.current);
  }, [saved, showInitialSkeleton, workoutsResolution, overridesResolution, racesResolution, activeTab]);

  function restoreWorkoutWeek() {
    if (!saved || restored.current || workoutsResolution === "loading" || overridesResolution === "loading") return;
    restored.current = true;
    restoreActivityReportPosition(saved.position, heading.current);
  }

  if (showInitialSkeleton) {
    return <PersonalInsightsSkeleton />;
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold text-textPrimary">Personal Insights</h1>
        <button
          onClick={() => askCoach(
            isRacePerformanceDisplayEnabled()
              ? 'Analyze my completed training, pace trends, and personal records. What do they describe about my preparation, and what race evidence is still needed?'
              : 'Analyze my personal running trends and fitness ' +
            'progression. What do my pace trends, PRs, and ' +
            'predicted race times suggest about my fitness ' +
            'development over time?'
          )}
          className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl bg-primary/10 px-3 text-sm font-semibold text-primary transition-colors hover:bg-primary/20"
        >
          <BotMessageSquare className="w-4 h-4" />
          <span className="max-sm:sr-only">Ask AI Coach</span>
        </button>
      </div>

      <section aria-label="Cardio fitness evidence" className="rounded-2xl border border-border bg-card px-4 py-3">
        <p className="text-sm font-semibold text-textPrimary">Running VO₂ max unavailable</p>
        {cardio.latestValue !== null && cardio.latestDate ? (
          <p className="mt-1 text-xs text-textSecondary">
            Apple Health cardio fitness · {cardio.latestValue.toFixed(1)} mL/kg/min · {cardio.latestDate}
            {cardio.stale ? ` · Last recorded ${cardio.daysSinceLatest} days ago` : ""}. Sport is unavailable for this estimate.
          </p>
        ) : (
          <p className="mt-1 text-xs text-textSecondary">
            {stats.loading ? "Loading Apple Health cardio fitness history…" : <>Personal Insights uses a limited history. <Link href="/health" prefetch={false} className="font-medium text-primary underline">View Apple Health records</Link> for dated estimates without a verified sport.</>}
          </p>
        )}
      </section>
      <InsightsTabsBar value={activeTab} onChange={selectTab} />

      {/* ── Fitness & Load ───────────────────────────────── */}
      {activeTab === "fitness" && (
        <FitnessInsightsTab
          workouts={workouts}
          maxHr={maxHr}
          restingHr={restingHr}
          statsData={stats.data}
          cardioSeries={cardioSeries}
          asOf={asOf}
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
      <section aria-labelledby="race-predictions" className="min-w-0 rounded-2xl border border-border bg-card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="race-predictions" className="font-bold text-textPrimary">
            {isRacePerformanceDisplayEnabled() && !hybridV11 ? "Race Performance" : "Predicted Race Times"}
          </h2>
          <span className="rounded-lg bg-primary/10 px-2 py-1 text-xs font-semibold text-primary">Training Web</span>
        </div>
      {hybridV11 ? (
        // One table of Hybrid v1.1 current-fitness estimates (5K, 10 miles, half marathon, marathon). Replaces the legacy Riegel presentation here;
        // the Plan Insights official / HR-enhanced / race-day-forecast rows are separate and untouched.
        <>
          <CurrentFitnessEstimates
            races={races}
            workouts={rawWorkouts}
            overrides={overrides}
            sources={{ workouts: sourceHasLoaded.workouts, overrides: sourceHasLoaded.overrides, races: sourceHasLoaded.races }}
            physiology={physiology}
          />
          {physiologyAllowed && !physiologyRequested && (
            <button type="button" onClick={() => setPhysiologyRequested(true)}
              className="mt-3 text-xs font-medium text-primary hover:underline">Include recorded physiology</button>
          )}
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
        </>
      ) : isRacePerformanceDisplayEnabled() ? (
        <>
          <p className="font-semibold text-textPrimary">Numerical race predictions unavailable</p>
          <p className="text-sm text-textSecondary mt-2">{RACE_PERFORMANCE_UNAVAILABLE_REASON}</p>
          <button type="button" className="text-sm text-primary hover:underline mt-3" onClick={() => router.push('/plan-insights')}>
            Review race evidence and training progress
          </button>
        </>
      ) : <>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-textSecondary">Based on last 8 weeks of training</p>
          <MetricBadge label="Confidence" value={confidence} level={confidenceLevel} />
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {predictions.map((p) => (
            <div key={p.label} className="min-w-0">
              <p className="mb-1 text-xs font-medium text-textSecondary">
                {p.label}
              </p>
              <p className="text-xl font-bold text-textPrimary tabular-nums">
                {formatRaceTime(p.time)}
              </p>
              <p className="text-xs text-textSecondary mt-1">
                {p.time ? formatRacePace(p.time, p.distance) : "Unavailable"}
              </p>
            </div>
          ))}
        </div>

        {!fit5k && !fitTen && !fitHalf && !fitMarathon && (
          <p className="text-xs text-textSecondary mt-3">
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
            <p className="text-xs text-textSecondary mt-3">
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
      </>}

        <p className="mt-3 border-t border-border pt-2 text-xs text-textSecondary">Garmin race predictions unavailable.</p>
      </section>
      {activeRace && (
        <section aria-label="Goal race" className="rounded-2xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <h2 className="min-w-0 font-bold text-textPrimary [overflow-wrap:anywhere]">
              <Link href={`/races#race-${encodeURIComponent(activeRace.id)}`} prefetch={false}
                data-activity-return="personal-goal-race" onNavigate={() => rememberInsightPosition("personal-goal-race")}
                className="inline-flex min-h-11 items-center hover:underline">{activeRace.name}</Link>
            </h2>
            <Link href="/plan-insights" prefetch={false} data-activity-return="personal-plan-insights"
              onNavigate={() => rememberInsightPosition("personal-plan-insights")}
              className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">Plan Insights</Link>
          </div>
          <p className="text-sm text-textSecondary">Goal race · {activeRace.raceDate} · {RACE_DISTANCE_LABELS[activeRace.raceDistance]}</p>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-xs text-textSecondary">
            <div>
              <dt>Goal pace</dt>
              <dd className="mt-1 text-sm font-semibold text-textPrimary">
                {activeRace.targetPaceSecondsPerMile !== undefined && Number.isFinite(activeRace.targetPaceSecondsPerMile) && activeRace.targetPaceSecondsPerMile > 0
                  ? `${formatPaceLabel(activeRace.targetPaceSecondsPerMile)} /mi` : "Not set"}
              </dd>
            </div>
            <div><dt>Garmin event prediction</dt><dd className="mt-1 text-sm font-semibold text-textPrimary">Unavailable</dd></div>
          </dl>
        </section>
      )}

      {/* Best Efforts hidden per product decision (overlaps the PR table below).
          Calc + data retained (./BestEffortsSection); restore by uncommenting. */}
      {/*
      <SectionHeader icon={Trophy} title="Best Efforts" />

      <BestEffortsSection runs={runs} />
      */}

      {/* ── Run Analysis (merged metric trend by distance range) ──────── */}
      <section aria-labelledby="endurance" className="rounded-2xl border border-border bg-card p-4">
        <h2 id="endurance" className="text-lg font-semibold">Endurance preparation</h2>
        <p className="mt-1 text-xs text-textSecondary">Recorded runs · 28 days through {asOf}</p>
        {endurance && endurance.count > 0 ? <>
          <dl className="mt-3 grid grid-cols-3 gap-2 text-xs text-textSecondary">
            <div><dt>Runs</dt><dd className="text-base font-semibold text-textPrimary">{endurance.count}</dd></div>
            <div><dt>Volume</dt><dd className="text-base font-semibold text-textPrimary">{endurance.miles === null ? "—" : endurance.miles.toFixed(1) + " mi"}</dd></div>
            <div><dt>Longest run</dt><dd className="text-base font-semibold text-textPrimary">{endurance.longestMiles === null ? "—" : endurance.longestMiles.toFixed(1) + " mi"}</dd></div>
          </dl>
          {(!workoutsHistoryComplete || endurance.distanceCount !== endurance.count) &&
            <p className="mt-2 text-xs text-textSecondary">Partial coverage · distance available for {endurance.distanceCount} of {endurance.count} observed runs.</p>}
        </> : <p className="mt-2 text-sm text-textSecondary">Run volume and longest run unavailable in this period.</p>}
      </section>

      <RunAnalysisSection
        workouts={runAnalysisWorkouts}
        restingHr={restingHr}
        maxHr={maxHr}
        showLegacyLoad={false}
        sourcePending={workoutsResolution === "loading" || overridesResolution === "loading"}
        initialReturn={analysisReturn}
        onRunNavigate={(selection, key) => rememberInsightPosition(key, selection)}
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
          {yearRuns.length} runs in {selectedYear}{workoutsHistoryComplete ? "" : " in the available history"}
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
        <WorkoutTrendsSection workouts={workouts} completeHistory={workoutsHistoryComplete}
          activityReady={workoutEvidenceReady} onWeekNavigate={rememberInsightPosition}
          onWeekListReady={restoreWorkoutWeek} />
      )}
    </div>
  );
}
