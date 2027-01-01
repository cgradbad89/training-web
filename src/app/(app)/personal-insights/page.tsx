"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import {
  Trophy,
  TrendingUp,
  BotMessageSquare,


  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";

import { PersonalInsightsSkeleton } from "./PersonalInsightsSkeleton";
import { InsightsTabsBar, type InsightsTab } from "./InsightsTabsBar";
import { selectRuns } from "@/utils/runSelection";
import { InsightControls, type ReportProps } from "@/components/insights/InsightControls";
import { Endurance, WeeklyEvidence } from "@/components/insights/InsightEvidence";
import { runMeasurementNote } from "@/components/insights/runMeasurementNote";
import { loadObservation, recordedMiles, reportDates, type Selection } from "@/components/insights/personalReport";
import { inRange, type Range } from "@/components/activities/activityPresentation";
import { buildPaceTrendsByDistanceBucket } from "@/utils/paceTrends";
import s from "@/components/insights/personal.module.css";
import type { RunAnalysisSelection } from "@/components/insights/RunAnalysisSection";
// Best Efforts hidden per product decision (restore with the render block below).
// import { BestEffortsSection } from "./BestEffortsSection";
import { type RunAnalysisWorkout } from "@/lib/runAnalysisTrend";
import { MetricBadge } from "@/components/ui/MetricBadge";
import { useAuth } from "@/hooks/useAuth";
import { RunningVo2Evidence } from "@/components/insights/RunningVo2Evidence";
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
  daysUntil, parseLocalDate,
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

const VO2_TOOLTIP_COPY = "Estimated oxygen use in milliliters per kilogram per minute. The historical Apple Health readings have no verified sport.";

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
          Training Web HR reserve zones · Share of covered running miles, weighted by distance.
          Based on available per-mile HR from the last 8 weeks of GPS runs (up to 40), using current HR reserve settings.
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
                    className="flex flex-wrap items-center justify-between text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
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
                      {miles.toFixed(1)} mi · {pct.toFixed(1)}%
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
  start,
  asOf,
  loading,
}: {
  start: string;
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
        <div className="flex flex-wrap items-center justify-between mb-3">
          <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide inline-flex items-center">
            <span>Cardio Fitness (VO₂ max)</span>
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

  const band = ratingBand(currentVo2);

  // Descriptive only (Phase 3L): the 28-day median is computed over the FULL
  // history so early chart points have their trailing window, and uses only
  // readings dated on or before each point. Nothing is interpolated.
  const recentPoints = series.points.filter(p => p.date >= start);
  const chartData = recentPoints.flatMap(p => [
    ...(p.gapBefore && p !== recentPoints[0] ? [{date:"",value:null,trend:null}] : []),
    {date:formatVo2DateShort(p.date),value:Number(p.value.toFixed(1)),trend:p.median28},
  ]);
  const recentLevel = summarizeVo2Trend(
    { ...series, points: recentPoints },
    asOf,
  );

  return (
    <Card>
      <div className={s.between}>
        <h2 className={s.title}>Cardio Fitness (VO₂ max)<InfoTooltip ariaLabel="What is VO₂ max?" content={VO2_TOOLTIP_COPY} widthPx={260}/></h2>
        <span className={s.note}>Apple Health · Sport unknown</span>
      </div>
      <dl className={s.metrics}>
        <div><dt>Latest · {latest.date}</dt><dd>{currentVo2.toFixed(1)} mL/kg/min</dd></div>
        <div><dt>First in interval</dt><dd>{recentPoints.length ? recentPoints[0].value.toFixed(1) : "—"}</dd></div>
        <div><dt>Readings</dt><dd>{recentPoints.length}</dd></div>
        <div><dt>Median</dt><dd>{recentLevel.referenceMedian?.toFixed(1) ?? "—"}</dd></div>
      </dl>
      {latest.date<start && <p className={s.note}>The latest reading predates the selected interval.</p>}
      <details data-disclosure="rating"><summary>Reference band · {band.label}</summary>
      {/* Population band */}
      <div className="mb-2">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5rem),1fr))] gap-1 items-end">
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

      </details>
      <div className="mt-5">
        {chartData.length === 0 ? (
          <p className="text-sm text-textSecondary text-center py-10">
            No recent readings in this trend window.
          </p>
        ) : (
          <Vo2TrendChart data={chartData} referenceLevel={recentLevel.referenceMedian} />
        )}
        <div className="flex flex-wrap items-center justify-center gap-4 mt-2 text-[11px] text-textSecondary">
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
        <p className={s.note}>Medians can use earlier readings from the available history.</p>
        <details data-disclosure="vo2"><summary>Reading history · mL/kg/min</summary><div className={s.table}>
          <table><thead><tr><th>Date</th><th>Observed</th><th>28-day median</th></tr></thead>
            <tbody>{recentPoints.map(p=><tr key={p.date}><td>{p.date}</td><td>{p.value.toFixed(1)}</td><td>{p.median28?.toFixed(1) ?? "—"}</td></tr>)}</tbody></table>
        </div></details>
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
  report, remember, today,
  asOf,
}: {
  workouts: HealthWorkout[];
  maxHr: number;
  restingHr: number;
  statsData: AggregatedStatsDoc | null;
  cardioSeries: Vo2TrendSeries;
  report: ReportProps; remember: (key:string)=>void; today: string;
  asOf: string;
}) {
  const [expanded,setExpanded] = useState(false);
  const history = useMemo(() => {
    const DISPLAY_DAYS = 112;
    const SEED_DAYS = 180;
    const today = parseLocalDate(asOf);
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
  }, [workouts, maxHr, restingHr, asOf]);
  const chart = history.map((point) => ({
    date: point.date, ctl: Math.round(point.ctl), atl: Math.round(point.atl), tsb: Math.round(point.tsb),
  }));

  return (
    <>
      <CardioFitnessCard series={cardioSeries} start={report.range.start} asOf={asOf} loading={false}/>
      <WeeklyEvidence {...report} rows={workouts} remember={remember} max={maxHr} rest={restingHr}/>
      {today===asOf && statsData ? <RunningIntensity intensity={statsData?.hrZoneDistribution ?? null} maxHr={maxHr} restingHr={restingHr} /> :
        <p className={s.note}>Per-mile HR coverage is unavailable for this cutoff. The zone summary covers the current eight weeks only.</p>}
      <p className={s.note}>Qualified provider exercise load is unavailable.</p>
      <details data-disclosure="curves" className={s.panel} onToggle={e=>setExpanded(e.currentTarget.open)}>
        <summary>Historical Training Web fitness curve</summary>
        <p className={s.note}>Legacy Training Web points · Up to 112 days through {asOf}. Fitness (CTL) uses 42 days, fatigue (ATL) uses 7 days. Form (TSB) is the difference. This legacy series uses the original combined daily inputs and current HR settings.</p>
        {expanded && (history.some(point=>point.load>0)? <>
          <FitnessCurveChart data={chart}/>
          <div className={s.table}><table><thead><tr><th>Date</th><th>CTL</th><th>ATL</th><th>TSB</th></tr></thead>
            <tbody>{chart.map(p=><tr key={p.date}><td>{p.date}</td><td>{p.ctl}</td><td>{p.atl}</td><td>{p.tsb}</td></tr>)}</tbody></table></div>
        </> : <p className={s.note}>Not enough recorded HR activity to plot the curve.</p>)}
      </details>
    </>
  );
}

function RecordRow({ label, target, record, runs, originals, remember }: {
  label: string;
  target?: number;
  record: { date: Date; miles: number; pace: number; totalSeconds?: number } | null;
  runs: HealthWorkout[];
  originals: HealthWorkout[];
  remember: (key: string) => void;
}) {
  if (!record) return <li className={s.record}>{label}<span className={s.note}>No match</span></li>;
  // Cached PRs contain observations, not IDs. Only link an exact, unique
  // match in the same corrected population, including the recording instant.
  const matches = runs.filter(w => +w.startDate === +record.date && w.distanceMiles === record.miles &&
    w.durationSeconds / w.distanceMiles === record.pace &&
    (record.totalSeconds === undefined || record.totalSeconds === w.durationSeconds));
  const match = matches.length === 1 ? matches[0] : undefined;
  const id = match?.workoutId;
  const parents = originals.filter(w => w.workoutId === id);
  const note = match && runMeasurementNote(match, parents.length === 1 ? parents[0] : undefined);
  const key = "record-" + label + "-" + id;
  const date = record.date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return <li className={s.record}>
    <div>
      <strong>{label}</strong>
      {target !== undefined && target !== record.miles && <span className={s.note}> · Approximate match</span>}
      <p>{recordedMiles(record.miles)} · {formatPaceLabel(record.pace)}/mi</p>
      {match?.entrySource === "manual" && <p className={s.note}>Manual entry</p>}
      {note && <p className={s.note}>{note}</p>}
    </div>
    <div>
      <strong>{formatTotalTime(record.totalSeconds ?? record.pace * record.miles)}</strong>
      <p>{id ? <Link className={s.link} href={"/runs/" + encodeURIComponent(id)} prefetch={false}
        data-activity-return={key} aria-label={label + " recording · " + date} onNavigate={() => remember(key)}>{date}</Link> :
        <span className={s.note}>{date} · Recording unresolved</span>}</p>
    </div>
  </li>;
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
// Display references only. Eligibility and ranking stay in personalRecords.
const SPECIFIC_DISTANCES = [
  ["5K", 3.107, 0.3], ["5 Miles", 5, 0.5], ["10K", 6.214, 0.5],
  ["15K", 9.321, 0.75], ["10 Miles", 10, 0.75], ["Half Marathon", 13.109, 1],
] as const;

function PerformanceTabScope({
  workouts,
  raceInputs,
  range, cutoff, month, maxHr, restingHr,
  selectedYear,
  currentYear,
  statsData,
  statsFailed,
  children,
}: {
  workouts: HealthWorkout[];
  range: Range; cutoff: HealthWorkout[]; month?: number; maxHr:number; restingHr:number;
  raceInputs: { raceDate: Date | string; distanceMiles: number }[];
  selectedYear: number;
  currentYear: number;
  statsData: AggregatedStatsDoc | null;
  statsFailed: boolean;
  children: (data: PerformanceTabData) => React.ReactNode;
}) {
  const racePerformanceEnabled = isRacePerformanceDisplayEnabled();
  const runs = useMemo(
    () => selectRuns(workouts),
    [workouts]
  );
  const runAnalysisWorkouts = useMemo<RunAnalysisWorkout[]>(
    () =>
      selectRuns(cutoff).map((run) => ({
        ...run, loadMethod:loadObservation(run,maxHr,restingHr)?.method,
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
    [cutoff,maxHr,restingHr]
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
    () => selectRuns(cutoff).filter(run=>inRange(run,range)),
    [cutoff,range]
  );

  const prYearOptions = useMemo(
    () => buildPrYearOptions(runs.filter(r=>r.startDate<=new Date()), currentYear),
    [runs,currentYear]
  );
  // Current-year records come from the cached aggregate, but ONLY once its
  // statsYear matches the local year (a 2026 doc must never be painted under a
  // 2027 label). Every other year — and the current year when the aggregate
  // cannot be validated because it errored — is computed from live workouts
  // with the same functions the aggregate uses. No extra Firestore reads.
  const isCurrentYear = selectedYear === currentYear && month === undefined && cutoff.length===workouts.length;
  const statsYearFresh = isStatsYearCurrent(statsData, currentYear);
  const prsPending = isCurrentYear && !statsYearFresh && !statsFailed;
  const liveRecords = useMemo(
    () =>
      !isCurrentYear || (!statsYearFresh && statsFailed)
        ? {
            records: buildPersonalRecordsByYear(yearRuns, selectedYear),
            fastestMile: buildFastestMileFromBestEfforts(yearRuns, selectedYear),
          }
        : null,
    [isCurrentYear, statsYearFresh, statsFailed, yearRuns, selectedYear]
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
  const paceTrendData = range.end === toLocalIsoDate(new Date()) && cutoff.length === workouts.length && statsData?.paceTrends
    ? statsData.paceTrends : buildPaceTrendsByDistanceBucket(cutoff,8,parseLocalDate(range.end));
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
  epoch: number;
  views: Partial<Record<InsightsTab,Selection>>;
  disclosures: string[];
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
  const [saved] = useState(() => {
    const back=readActivityReportReturn<PersonalInsightReturn>("/personal-insights",uid);
    return back && back.scope.epoch===sessionEpoch && (!tabParam || initialTab===back.scope.tab) ? back : undefined;
  });
  const [views,setViews]=useState<Partial<Record<InsightsTab,Selection>>>(saved?.scope.views ?? {});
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
    refreshWorkouts, refreshOverrides, workoutsRefreshing, overridesRefreshing,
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

  const today=toLocalIsoDate(new Date());
  const view = views[activeTab] ?? {mode:activeTab==="performance"?"year":activeTab==="fitness"?"90":"weeks"};
  const available=useMemo(()=>workouts.filter(w=>Number.isFinite(+w.startDate) && toLocalIsoDate(w.startDate)<=today && w.startDate<=new Date())
    .sort((a,b)=>+b.startDate-+a.startDate),[workouts,today]);
  const years=Array.from(new Set([currentYear,...available.map(w=>w.startDate.getFullYear())]));
  const first=[today,stats.data?.vo2History?.[0]?.date ?? today,available.length?toLocalIsoDate(available.at(-1)!.startDate):today].sort()[0];
  const range=reportDates(activeTab==="performance"?{...view,year:selectedYear}:view,today,first);
  const asOf=range.end;
  const cutoff=useMemo(()=>available.filter(w=>toLocalIsoDate(w.startDate)<=asOf),[available,asOf]);
  function change(next:Selection) {
    if(activeTab==="performance" && next.year!==undefined && next.year!==selectedYear) setSelectedYear(next.year);
    if (next.year!==view.year || next.month!==view.month) setAnalysisReturn(undefined);
    setViews(prev=>({...prev,[activeTab]:next}));
  }
  const report={view,range,change};
  const cardioHistory = stats.data?.vo2History ?? (activeTab==="workouts" && retainedCardio?.uid === uid && retainedCardio.epoch === sessionEpoch
    ? retainedCardio.history : undefined);
  const cardioSeries = useMemo(() => buildVo2TrendSeries(cardioHistory ?? [], { asOf }), [cardioHistory, asOf]);
  const cardio = summarizeVo2Trend(cardioSeries, asOf);
  const workoutEvidenceReady = sourceHasLoaded.workouts && sourceHasLoaded.overrides &&
    workoutsResolution === "success" && overridesResolution === "success";

  const failed=workoutsResolution==="error" || overridesResolution==="error";
  const historyMissing = !sourceHasLoaded.workouts || !sourceHasLoaded.overrides;
  const retrying = workoutsLoading || workoutsRefreshing || overridesRefreshing || overridesResolution === "loading";
  const historyBlocked = historyMissing && (failed || retrying);
  function retryHistory() {
    if (workoutsResolution === "error") void refreshWorkouts();
    if (overridesResolution === "error") void refreshOverrides();
  }
  const eligibleRaces=races.filter(r=>r.raceDate>=today).sort((a,b)=>Number(b.isActive)-Number(a.isActive)||a.raceDate.localeCompare(b.raceDate));
  const events=asOf===today?eligibleRaces:races.filter(r=>r.raceDate>=range.start && r.raceDate<=asOf);
  function rememberInsightPosition(focusKey: string, analysis?: RunAnalysisSelection) {
    const disclosures=Array.from(document.querySelectorAll<HTMLDetailsElement>("details[open][data-disclosure]"),d=>d.dataset.disclosure!);
    const node=Array.from(document.querySelectorAll<HTMLElement>("[data-activity-return]")).find(n=>n.dataset.activityReturn===focusKey);
    rememberActivityReportReturn<PersonalInsightReturn>(uid, { tab:activeTab,year:selectedYear,analysis,physiologyRequested,epoch:sessionEpoch,views,disclosures },
      focusKey,node?.closest<HTMLElement>("[data-activity-report-scroll]"));
  }

  useEffect(()=>{
    if (!saved || showInitialSkeleton || restored.current || workoutsResolution==="loading" || overridesResolution==="loading") return;
    // A returning link can live inside a deferred chart or disclosure.
    const restore=()=>{
      document.querySelectorAll<HTMLDetailsElement>("details[data-disclosure]").forEach(d=>{
        if (saved.scope.disclosures.includes(d.dataset.disclosure!)) d.open=true;
      });
      if (saved.scope.analysis) return !!document.querySelector("[data-disclosure=analysis]");
      const found=Array.from(document.querySelectorAll<HTMLElement>("[data-activity-return]")).some(n=>n.dataset.activityReturn===saved.position.focusKey);
      if (found) {
        restored.current=true;
        restoreActivityReportPosition(saved.position,heading.current);
      }
      return found;
    };
    if (restore()) return;
    const observer=new MutationObserver(()=>{ if(restore()) observer.disconnect(); });
    observer.observe(heading.current?.parentElement?.parentElement ?? document.body,{childList:true,subtree:true});
    const timer=window.setTimeout(()=>{
      observer.disconnect();
      if (!restored.current && !saved.scope.analysis) restoreActivityReportPosition(saved.position,heading.current);
    },2500);
    return ()=>{observer.disconnect();window.clearTimeout(timer);};
  },[saved,showInitialSkeleton,workoutsResolution,overridesResolution,activeTab]);



  if (showInitialSkeleton) {
    return <PersonalInsightsSkeleton />;
  }

  return (
    <div className={s.page}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight text-textPrimary">Personal Insights</h1>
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
        <div className={s.between}>
          <RunningVo2Evidence uid={uid} epoch={sessionEpoch} isSessionCurrent={isSessionCurrent} end={asOf} inInsights />
          {cardio.latestDate && <Link href="/health" prefetch={false} className={s.link+" text-xs [--color-primary-raw:var(--color-chart-primary-raw)]"} data-activity-return="apple" onNavigate={()=>rememberInsightPosition("apple")}>Apple history</Link>}
        </div>
        {cardio.latestValue !== null && cardio.latestDate ? (
          <p className="mt-1 text-xs text-textSecondary">
            Apple Health cardio fitness · {cardio.latestValue.toFixed(1)} mL/kg/min · {cardio.latestDate}
            {cardio.stale ? ` · Last recorded ${cardio.daysSinceLatest} days ago${asOf===today?"":" at cutoff"}` : ""}. Sport is unavailable for this estimate.
          </p>
        ) : (
          <p className="mt-1 text-xs text-textSecondary">
            {stats.loading ? "Loading Apple Health cardio fitness history…" : <>Personal Insights uses a limited history. <Link href="/health" prefetch={false} className="font-medium text-chart-primary underline">View Apple Health records</Link> for dated estimates without a verified sport.</>}
          </p>
        )}
      </section>
      <InsightsTabsBar value={activeTab} onChange={selectTab} />

      <InsightControls key={activeTab} {...report} view={activeTab==="performance"?{...view,year:selectedYear}:view}
        years={years} today={today} race={activeTab==="performance"}/>
      {failed ? <div className={s.between} role={historyMissing ? "alert" : "status"}>
        <p className={s.note}>{historyMissing ? "Training history or corrections could not be loaded." : "Refresh failed. Retained recordings may be stale."}</p>
        <button type="button" className={s.control} disabled={retrying} onClick={retryHistory}>{retrying ? "Retrying…" : "Retry"}</button>
      </div> : historyBlocked ? <p role="status">Loading training history…</p> :
        activeTab !== "workouts" && (stats.error || racesResolution === "error" || settingsResolution === "error") &&
          <p role="status" className={s.note}>Some sources could not refresh. Retained evidence may be stale.</p>}
      {!historyBlocked && !workoutsHistoryComplete && <p className={s.note}>Results reflect loaded history only. Gaps may reflect missing coverage.</p>}
      {/* ── Fitness & Load ───────────────────────────────── */}
      {activeTab === "fitness" && !historyBlocked && (
        <FitnessInsightsTab
          workouts={cutoff} report={report} today={today} remember={rememberInsightPosition}
          maxHr={maxHr}
          restingHr={restingHr}
          statsData={stats.data}
          cardioSeries={cardioSeries}
          asOf={asOf}
        />
      )}

      {/* ── Race Readiness ───────────────────────────────── */}
      {activeTab === "performance" && !historyBlocked && (
        <PerformanceTabScope
          workouts={workouts}
          raceInputs={raceInputs} range={range} cutoff={cutoff} month={view.month} maxHr={maxHr} restingHr={restingHr}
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
      {asOf!==today ? <p className={s.note}>Current estimates are withheld for historical reports. Model evaluation uses today’s evidence.</p> :
        failed || racesResolution==="error" ? <p role="status">Current race evidence unavailable.</p> : hybridV11 ? (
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
          <p className="text-xs text-textSecondary">Legacy Riegel · {today} · Based on last 8 weeks of training</p>
          <MetricBadge label="Confidence" value={confidence} level={confidenceLevel} />
        </div>

        <div className="@container">
        <div className="grid grid-cols-1 gap-3 @min-[16rem]:grid-cols-2 @min-[34rem]:grid-cols-4">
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
      {events.length ? <section aria-label="Goal race" className={s.panel}>
        {events.map((race,i)=>{
          const key="race-"+race.id;
          const pace=race.targetPaceSecondsPerMile;
          const historical=asOf!==today;
          const row=<>
            <div className={s.between}>
              <Link href={`/races#race-${encodeURIComponent(race.id)}`} prefetch={false} data-activity-return={key}
                className={s.title+" hover:underline"} onNavigate={()=>rememberInsightPosition(key)}>{race.name}</Link>
              {!i && <Link className={s.link+" text-sm"} prefetch={false} href="/plan-insights" data-activity-return="personal-plan-insights"
                onNavigate={()=>rememberInsightPosition("personal-plan-insights")}>Plan Insights</Link>}
            </div>
            <p className={s.note}>{race.raceDate} · {RACE_DISTANCE_LABELS[race.raceDistance]} · {historical?"Historical event":daysUntil(race.raceDate)+" days to go"}</p>
            {!historical && <p className="mt-1 text-sm">Goal pace · <strong>{pace && pace>0 && Number.isFinite(pace)?formatPaceLabel(pace)+" /mi":"Not set"}</strong>
              {race.linkedPlanId?" · Linked plan":" · No linked plan"}</p>}
          </>;
          return i===0?<div key={key}>{row}</div>:<details data-disclosure={key} key={key}><summary>{race.raceDate} · {race.name}</summary>{row}</details>;
        })}
        {asOf===today && <p className={s.note}>Race-day forecasts are separate from current fitness. See Plan Insights for eligible forecasts.</p>}
      </section> : <p className={s.note}>{racesResolution==="error"?"Race history unavailable.":asOf===today?"No upcoming race.":"No events recorded in this interval."} <Link href="/races" prefetch={false} className={s.link}>Races</Link></p>}
      <nav className={s.line+" text-sm text-primary"} aria-label="Race Readiness sections">
        {Object.entries({endurance:"Endurance",analysis:"Run Analysis",pace:"Pace",weather:"Weather",records:"Records"}).map(([id,title])=>
          <a className="rounded-lg px-2 py-2 font-medium hover:underline" key={id} href={"#"+id}>{title}</a>)}
      </nav>

      {/* Best Efforts hidden per product decision (overlaps the PR table below).
          Calc + data retained (./BestEffortsSection); restore by uncommenting. */}
      {/*
      <SectionHeader icon={Trophy} title="Best Efforts" />

      <BestEffortsSection runs={runs} />
      */}

      {/* ── Run Analysis (merged metric trend by distance range) ──────── */}
      {workoutEvidenceReady && <Endurance {...report} rows={selectRuns(cutoff)} max={maxHr} rest={restingHr} remember={rememberInsightPosition}/>}
      <div id="analysis">
      <RunAnalysisSection
        workouts={runAnalysisWorkouts}
        restingHr={restingHr}
        maxHr={maxHr}
        key={asOf} asOf={asOf}
        sourcePending={workoutsResolution === "loading" || overridesResolution === "loading"}
        initialReturn={analysisReturn}
        onRunNavigate={(selection, key) => rememberInsightPosition(key, selection)}
      />

      </div>
      <div id="pace">
      {/* ── Pace Trends (Last 8 Weeks) ───────────────────── */}
      <SectionHeader icon={TrendingUp} title="Pace Trends — Last 8 Weeks" />

      {hasPaceTrend ? (
        <Card>
          <PaceTrendChart data={paceTrendData} />
          <details data-disclosure="pace"><summary>Weekly pace per mile through {asOf}</summary><div className={s.table}>
            <table><thead><tr><th>Week</th><th>1 to &lt;3 mi</th><th>3 to &lt;6 mi</th><th>6+ mi</th></tr></thead>
              <tbody>{paceTrendData.map(w=><tr key={w.label}><td>{w.label}</td>{[w.short,w.medium,w.long].map((v,i)=><td key={i}>{v?formatPaceLabel(v):"—"}</td>)}</tr>)}</tbody>
            </table></div></details>
          <p className="text-xs text-textSecondary mt-3 text-center">
            Faster pace appears higher. Weighted by paired miles. Gaps indicate no eligible runs.
          </p>
        </Card>
      ) : (
        <Card>
          <p className="text-sm text-textSecondary text-center">
            Not enough recent data for pace trends. Keep logging runs!
          </p>
        </Card>
      )}

      </div>
      <div id="weather"><WeatherImpactSection workouts={selectRuns(cutoff)} asOf={asOf} range={view.weather??180}
        setRange={weather=>change({...view,weather})} remember={rememberInsightPosition}/></div>
      <div id="records">
      <SectionHeader icon={Trophy} title={view.month === undefined ? "Personal Records by Year" : "Personal Records by Month"} />

      <Card>
        <p className={s.note}>{view.month===undefined?"Calendar-year records":"Selected-month records"} · {range.start} – {range.end}</p>
        {/* Year selector — same chevron navigator as the Runs page. Years are
            newest-first: ← goes older (idx + 1), → goes newer (idx - 1). */}
        {(() => {
          const years = prYearOptions.map((o) => o.year);
          const idx = years.indexOf(selectedYear);
          return (
            <div className="flex items-center justify-center gap-1 mb-2">
              <button
                onClick={() => { if (idx >= 0 && idx < years.length - 1) change({mode:"year", year:years[idx + 1],month:view.month}); }}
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
                onClick={() => { if (idx > 0) change({mode:"year",year:years[idx - 1], month:years[idx-1]===currentYear && (view.month??0)>new Date().getMonth()?undefined:view.month}); }}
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
            No runs logged in {view.month===undefined?selectedYear:range.start.slice(0,7)} yet.
          </p>
        ) : prsPending ? (
          <div className="flex flex-col gap-3 py-2" aria-busy="true" aria-label="Loading personal records">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="h-8 rounded-lg bg-surface animate-pulse" />
            ))}
          </div>
        ) : (
        <>

        <h3 className="text-sm font-semibold">Race-distance categories</h3>
        <p className={s.note}>Records include applicable corrections. Distance alone cannot verify an official result.</p>
        <details data-disclosure="eligibility">
          <summary>How distances qualify</summary>
          <p className={s.note}>Fastest pace wins within each inclusive tolerance. Pace must be over 3:00 and under 20:00 per mile. Times are never scaled.</p>
          <ul className={s.note}>{SPECIFIC_DISTANCES.map(([label, miles, tolerance]) =>
            <li key={label}>{label} · {miles} ± {tolerance} mi</li>)}</ul>
        </details>
        <ul aria-label="Race-distance records">
          {SPECIFIC_DISTANCES.map(([label, target], idx) => <RecordRow key={label} label={label} target={target}
            record={specificPrs[idx]} runs={yearRuns} originals={rawWorkouts} remember={rememberInsightPosition} />)}
        </ul>
        <details data-disclosure="bands">
          <summary>Best pace by distance band and mile segment</summary>
          <ul>
            <li className={s.record}>1 Mile · GPS segment
              {fastestMileByYear[selectedYear] ? <span>{formatTotalTime(fastestMileByYear[selectedYear]!.seconds)} · {fastestMileByYear[selectedYear]!.date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span> : " —"}
            </li>
            {PR_BUCKETS.map((label, idx) => <RecordRow key={label} label={label}
              record={prs[idx]} runs={yearRuns} originals={rawWorkouts} remember={rememberInsightPosition} />)}
          </ul>
        </details>

        <p className="text-xs text-textSecondary mt-3 text-center">
          {yearRuns.length} runs in {view.month===undefined?selectedYear:range.start.slice(0,7)}{workoutsHistoryComplete ? "" : " in the available history"}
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

        </div>
        </>
          )}
        </PerformanceTabScope>
      )}

      {/* ── Workout Trends ───────────────────────────────── */}
      {activeTab === "workouts" && uid && !historyBlocked && (
        <WorkoutTrendsSection report={report} max={maxHr} rest={restingHr} workouts={cutoff} completeHistory={workoutsHistoryComplete}
          activityReady={workoutEvidenceReady} onWeekNavigate={rememberInsightPosition}
          />
      )}
    </div>
  );
}
