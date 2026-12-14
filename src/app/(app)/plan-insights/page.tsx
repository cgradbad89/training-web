"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { Target, TrendingUp, Calendar, AlertTriangle, Shield, Layers, BotMessageSquare, Table2, ChevronDown, ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { SessionsToReview } from "./SessionsToReview";
import { PlanInsightsSkeleton } from "./PlanInsightsSkeleton";
import { PlanPerformanceActions } from "./PlanPerformanceActions";
import { EmptyState } from "@/components/ui/EmptyState";
import { MetricBadge } from "@/components/ui/MetricBadge";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { isPhysiologyHydrationEnabled, isRacePerformanceDisplayEnabled } from "@/lib/racePerformanceGate";
import { RacePerformancePanel, useEstimateDay } from "@/components/insights/RacePerformancePanel";
import { usePhysiologyEvidence } from "@/hooks/usePhysiologyEvidence";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type RunningPlan, type PlanRunType, isRunningPlan } from "@/types/plan";
import {
  RACE_DISTANCE_MILES,
  RACE_DISTANCE_LABELS,
  HALF_MARATHON_MILES,
} from "@/types/race";
import { formatPace } from "@/utils/pace";
import {
  weekStart as getWeekStart,
  parseLocalDate,
  daysUntil,
  toLocalIsoDate,
} from "@/utils/dates";
import {
  predictSeconds,
  formatRaceTime,
  formatRacePace,
  riegelConfidenceLabel,
  type RiegelFit,
} from "@/utils/riegelFit";
import { buildPlanAdherence, weekHitsMileageTarget } from "@/utils/planAdherence";
import { formatHrActualLabel } from "@/utils/hrTarget";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import {
  readActivityReportReturn,
  rememberActivityReportReturn,
  restoreActivityReportPosition,
} from "@/utils/reporting/activityReportReturn";
import { activityReturnPosition } from "@/utils/reporting/activityWeek";
import {
  hasUnsafePlanMileageMembership,
  insightSessionKey,
  isPlanWeekWithinReport,
  reviewPlanSessions,
  type InsightSession,
} from "@/utils/reporting/planInsightSessions";
import { matchPlanToActual, planWeekIndexFor } from "@/utils/planMatching";
import { resolvePlanStartDate } from "@/utils/planDateEdit";
import {
  buildActualVsPlannedWeeks,
  distanceDelta,
  paceDelta,
  RUN_TYPE_LABELS,
  type DeltaTone,
} from "@/utils/planActualTable";
import dynamic from "next/dynamic";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import { type WeekAdherenceData } from "@/components/charts/PlanAdherenceChart";

// Recharts-backed charts are lazy-loaded (client-only) so the plan-insights
// route ships less JS on initial load; a ChartSkeleton holds each chart's
// space while the chunk streams in. Behavior/props/colors unchanged.
const PlanAdherenceChart = dynamic(
  () =>
    import("@/components/charts/PlanAdherenceChart").then(
      (m) => m.PlanAdherenceChart,
    ),
  { ssr: false, loading: () => <ChartSkeleton height={300} /> },
);
const PredictionTrendChart = dynamic(
  () =>
    import("@/components/charts/PredictionTrendChart").then(
      (m) => m.PredictionTrendChart,
    ),
  { ssr: false, loading: () => <ChartSkeleton height={300} /> },
);
import { predictRaceTime, buildPredictionTrend } from "@/utils/racePrediction";
import { buildBestEffortSegments } from "@/utils/bestEffortExtraction";
import { hydrateFastFinishSplits } from "@/services/fastFinishSplits";
type PlanInsightsReturn = { raceId: string | null; planId: string | null; weeks: number[]; earlierOpen: boolean };

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Maps an Actual-vs-Planned delta tone to its text token class. Direction
 *  rules live in planActualTable (faster pace / longer distance = positive). */
const DELTA_TONE_CLASS: Record<DeltaTone, string> = {
  positive: "text-success",
  negative: "text-danger",
  neutral: "text-textSecondary",
};

/** Parse a finish-time string ("H:MM:SS" or "M:SS") into seconds. */
function parseResultToSeconds(result: string): number | null {
  const parts = result.trim().split(":").map((p) => Number(p));
  if (parts.length < 2 || parts.length > 3) return null;
  if (parts.some((n) => !isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0] * 60 + parts[1];
}

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-card rounded-2xl shadow-sm border border-border p-5 ${className}`}>
      {children}
    </div>
  );
}

function SectionHeader({ icon: Icon, title }: { icon: React.ComponentType<{ size?: number; className?: string }>; title: string }) {
  return (
    <div className="flex items-center gap-2 mb-4">
      <Icon size={18} className="text-primary" />
      <h2 className="text-lg font-bold text-textPrimary">{title}</h2>
    </div>
  );
}

// ─── Race Prediction Card ────────────────────────────────────────────────────

interface PredictionCardProps {
  label: string;
  distanceMiles: number;
  fit: RiegelFit | null;
  targetPace?: number;
}

function PredictionCard({ label, distanceMiles, fit, targetPace }: PredictionCardProps) {
  const predicted = fit ? predictSeconds(fit, distanceMiles) : null;
  const confidence = fit ? riegelConfidenceLabel(fit) : null;

  const vsTarget = predicted && targetPace && targetPace > 0
    ? predicted - targetPace * distanceMiles
    : null;

  const confidenceLevel: "good" | "ok" | "low" =
    confidence === "High" ? "good" : confidence === "Medium" ? "ok" : "low";

  return (
    <Card>
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
          {label}
        </p>
        {confidence && (
          <MetricBadge label="Fit" value={confidence} level={confidenceLevel} />
        )}
      </div>

      {predicted ? (
        <>
          <p className="text-3xl font-bold text-textPrimary tabular-nums">
            {formatRaceTime(predicted)}
          </p>
          <p className="text-sm text-textSecondary mt-1">
            {formatRacePace(predicted, distanceMiles)}
          </p>

          {vsTarget !== null && (
            <p className="text-xs mt-2">
              {vsTarget <= 0 ? (
                <span className="text-success">
                  {formatRaceTime(Math.abs(vsTarget))} under target
                </span>
              ) : (
                <span className="text-danger">
                  {formatRaceTime(vsTarget)} over target
                </span>
              )}
            </p>
          )}

          <p className="text-xs text-textSecondary mt-2">
            Based on {fit!.n} efforts (R² {fit!.r2.toFixed(2)})
          </p>
        </>
      ) : (
        <p className="text-sm text-textSecondary">
          Not enough recent run data for prediction.
          Need 4+ qualifying runs in the last 8 weeks.
        </p>
      )}
    </Card>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

function CurrentPerformanceWithoutEstimate() {
  return <section className="min-w-0 space-y-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
    <h2 className="text-lg font-bold text-textPrimary">Current Performance</h2>
    <p className="text-sm text-textSecondary">The experimental half-marathon estimate is unavailable.</p>
    <PlanPerformanceActions />
  </section>;
}

export default function PlanInsightsPage() {
  const racePerformanceEnabled = isRacePerformanceDisplayEnabled();
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const pageActive = usePathname() === "/plan-insights";
  const uid = user?.uid ?? null;
  const router = useRouter();

  function askCoach(question: string) {
    router.push(`/coach?q=${encodeURIComponent(question)}`);
  }

  // Shared cross-page data now comes from AppDataContext instead of a per-page
  // Promise.all fetch.
  const {
    workouts: rawWorkouts,
    overrides,
    plans: allPlans,
    races,
    maxHr,
    restingHr,
    workoutsLoading,
    workoutsHistoryComplete,
    sourceHasLoaded,
    workoutsResolution,
    overridesResolution,
    plansResolution,
    racesResolution,
    settingsResolution,
  } = useAppData();

  // Apply overrides and drop excluded workouts — same processing the old
  // per-page fetch did inline before setting local state.
  const workouts = useMemo(
    () => selectEffectiveWorkouts(rawWorkouts, overrides),
    [rawWorkouts, overrides]
  );
  const plans = useMemo(() => allPlans.filter(isRunningPlan), [allPlans]);
  // Read-only performance sections handle their own prerequisites. A plan
  // refresh/error must not replace already-usable race and training evidence.
  const loading = workoutsLoading || (!racePerformanceEnabled && plansResolution === "loading");
  const performanceInputsAvailable = !racePerformanceEnabled ||
    (sourceHasLoaded.workouts && sourceHasLoaded.overrides && sourceHasLoaded.races);
  // Bounded, demand-driven VO₂ max and warm-up-trimmed HR-stream evidence for the experimental hybrid v1.1 estimate. Reads nothing
  // unless the experiment is enabled, this page is active and the performance inputs have loaded; session-scoped and in-memory.
  const physiologyTimeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const physiologyDay = useEstimateDay(false, physiologyTimeZone);
  const physiology = usePhysiologyEvidence({
    enabled: racePerformanceEnabled && pageActive && isPhysiologyHydrationEnabled(), uid, sessionEpoch, isSessionCurrent,
    races, workouts: rawWorkouts, overrides, timeZone: physiologyTimeZone, day: physiologyDay,
    ready: racePerformanceEnabled && sourceHasLoaded.workouts && sourceHasLoaded.overrides && sourceHasLoaded.races,
  });
  // Runs with fast-finish `mileSplits` hydrated (route-derived pace + per-mile
  // HR), for the HR-gated best-effort pipeline. Null until the async hydration
  // resolves; the segments fall back to the full-run-only path meanwhile.
  const [hydrated, setHydrated] = useState<{
    inputs: object;
    runs: HealthWorkout[];
  } | null>(null);

  // ── Race-driven page state ─────────────────────────────────────────────────
  // Plan Insights is keyed off a user-selected race. By default we pick the
  // user's goal race (race.isActive); falling back to the soonest upcoming
  // race, then the most recent past race.
  const [saved] = useState(() => readActivityReportReturn<PlanInsightsReturn>("/plan-insights", uid));
  const [selectedRaceId, setSelectedRaceId] = useState(saved?.scope.raceId ?? null);
  const [earlierOpen, setEarlierOpen] = useState(saved?.scope.earlierOpen ?? false);
  const [reviewFocus, setReviewFocus] = useState<string | null>(null);
  const restored = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  // Sorted race list for the picker — upcoming first (asc), then past (desc).
  const sortedRaces = useMemo(() => {
    const upcoming = races
      .filter((r) => daysUntil(r.raceDate) >= 0)
      .sort((a, b) => a.raceDate.localeCompare(b.raceDate));
    const past = races
      .filter((r) => daysUntil(r.raceDate) < 0)
      .sort((a, b) => b.raceDate.localeCompare(a.raceDate));
    return [...upcoming, ...past];
  }, [races]);

  // Default selection: goal race → soonest upcoming → most recent past.
  useEffect(() => {
    if (racesResolution === "loading" || (selectedRaceId && sortedRaces.some(race => race.id === selectedRaceId))) return;
    if (sortedRaces.length === 0) {
      if (selectedRaceId) setSelectedRaceId(null);
      return;
    }
    const goal = sortedRaces.find((r) => r.isActive);
    setSelectedRaceId((goal ?? sortedRaces[0]).id);
  }, [sortedRaces, selectedRaceId, racesResolution]);

  // Currently-viewed race (replaces the old activeRace useMemo).
  const activeRace = useMemo(
    () => races.find((r) => r.id === selectedRaceId) ?? null,
    [races, selectedRaceId]
  );

  // Plan linked to the selected race (replaces the old user-active-plan logic).
  const activePlan = useMemo<RunningPlan | null>(() => {
    if (!activeRace?.linkedPlanId) return null;
    return plans.find((p) => p.id === activeRace.linkedPlanId) ?? null;
  }, [plans, activeRace]);

  // Date cutoff for all run-based stats. Set to the END of race day so that
  // a run completed on race day itself (e.g. the actual race) is INCLUDED in
  // the plan totals, while runs after race day are excluded.
  const raceDateCutoff = useMemo<Date | null>(() => {
    if (!activeRace) return null;
    const d = parseLocalDate(activeRace.raceDate);
    d.setHours(23, 59, 59, 999);
    return d;
  }, [activeRace]);

  // A race counts as past if its calendar day is on or before today
  // (string-compare ISO YYYY-MM-DD avoids timezone/midnight edge cases).
  // This lets today's race show the Actual Performance tile all day.
  const isPastRace = useMemo(() => {
    if (!activeRace) return false;
    return daysUntil(activeRace.raceDate) <= 0;
  }, [activeRace]);

  // TEMP debug: log PNC race fields so we can confirm what's set on the doc
  // when the Actual Performance tile is missing. Remove once verified.
  useEffect(() => {
    if (activeRace?.name?.includes("PNC")) {
      console.log("[PlanInsights] PNC race data:", {
        isPastRace,
        actualRunId: activeRace.actualRunId,
        actualRunDurationSeconds: activeRace.actualRunDurationSeconds,
        actualRunDistanceMiles: activeRace.actualRunDistanceMiles,
        actualRunAvgPace: activeRace.actualRunAvgPace,
        actualRunDate: activeRace.actualRunDate,
        raceDate: activeRace.raceDate,
      });
    }
  }, [activeRace, isPastRace]);

  // Race distance in miles
  const raceDistanceMiles = useMemo(() => {
    if (!activeRace) return null;
    if (activeRace.raceDistance === "custom") return activeRace.customDistanceMiles ?? null;
    return RACE_DISTANCE_MILES[activeRace.raceDistance] ?? null;
  }, [activeRace]);

  // Runs only — filtered to the race-date cutoff so post-race runs never
  // contaminate stats for a historical race. Future races: cutoff = race day,
  // so behaviour is unchanged for upcoming races.
  const runs = useMemo(() => {
    const all = workouts.filter((w) => w.isRunLike);
    if (!raceDateCutoff) return all;
    return all.filter((w) => w.startDate < raceDateCutoff);
  }, [workouts, raceDateCutoff]);

  const hydrationReady = [
    workoutsResolution, overridesResolution, plansResolution,
    racesResolution, settingsResolution,
  ].every((status) => status === "success");
  const needsFastFinish = !racePerformanceEnabled && hydrationReady && !!raceDistanceMiles &&
    raceDistanceMiles >= HALF_MARATHON_MILES;
  // Invalidate settled results during render when the selection or anchors
  // change, before the next effect can cancel an in-flight hydration.
  const hydrationInputs = useMemo(() => ({
    uid, runs, activeRace, activePlan, maxHr, restingHr, needsFastFinish,
  }), [
    uid, runs, activeRace, activePlan, maxHr, restingHr, needsFastFinish,
  ]);
  const hydratedRuns = hydrated?.inputs === hydrationInputs ? hydrated.runs : null;

  // Hydrate fast-finish mileSplits only for a settled half+ prediction consumer
  // (including successful missing settings, whose default anchors are deliberate).
  // Hydrate the recency-window runs (route-derived
  // pace + per-mile HR), behind the cheap avgBpm pre-filter so route reads are
  // spent only on runs with a genuinely hard mile. Read-only.
  useEffect(() => {
    if (!uid || !pageActive || !needsFastFinish || runs.length === 0) return;
    let cancelled = false;
    const isCurrent = () => !cancelled && pageActive && isSessionCurrent(sessionEpoch);
    hydrateFastFinishSplits(uid, runs, { maxHr, restingHr, isCurrent })
      .then((res) => {
        if (isCurrent()) setHydrated({ inputs: hydrationInputs, runs: res.runs });
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [uid, runs, maxHr, restingHr, needsFastFinish, hydrationInputs, sessionEpoch, isSessionCurrent, pageActive]);

  // Riegel fit for race prediction
  // Race inputs for ±1-day RACE-tier matching — shared by the live prediction
  // and the weekly prediction trend so both anchor on the same races.
  const raceInputs = useMemo(
    () =>
      races
        .map((r) => {
          const distance =
            r.raceDistance === "custom"
              ? r.customDistanceMiles ?? 0
              : RACE_DISTANCE_MILES[r.raceDistance] ?? 0;
          return { raceDate: r.raceDate, distanceMiles: distance };
        })
        .filter((r) => r.distanceMiles > 0),
    [races]
  );

  // HR-gated best-effort segments folded into the prediction (half+ targets
  // only). Full-run efforts derive purely from the already-loaded runs (no extra
  // reads); fast-finish / continuous efforts use the hydrated mileSplits set
  // (see the hydration effect above), whose avgBpm pre-filter keeps route reads
  // to the handful of runs with a genuinely hard mile. selectCeilingEfforts keeps
  // the fastest full-run/fixed-window effort per distance ≥5mi, while fast-finish
  // segments use their own shorter floor. See src/utils/bestEffortExtraction.ts.
  // HR anchors come from prefs.
  const bestEffortSegments = useMemo(() => {
    if (racePerformanceEnabled || !raceDistanceMiles || raceDistanceMiles < HALF_MARATHON_MILES) return [];
    // Shared recipe — identical to the Run Detail impact tile so the two never
    // diverge. Uses the fast-finish-hydrated run set when available (route-derived
    // per-mile pace + HR), falling back to the full-run-only path until hydration
    // resolves. asOf = now for the live card; the per-week trend re-filters by
    // date inside predictRaceTime.
    return buildBestEffortSegments(
      hydratedRuns ?? runs,
      new Date(),
      maxHr,
      restingHr
    );
  }, [racePerformanceEnabled, hydratedRuns, runs, raceDistanceMiles, maxHr, restingHr]);

  // Riegel fit for the LIVE race prediction (asOf = now). Routed through the
  // shared pure predictRaceTime so the card and the weekly trend can never
  // diverge; asOf defaults to now, reproducing the prior inline fit exactly.
  // (predictRaceTime applies the same race-anchored long-run model: races
  // dominate while fresh, 5-week half-life decay, k-clamp [1.04, 1.10] for HM+.)
  // Best-effort segments are folded in as high-weight race-effort efforts.
  // Current estimate retains its existing qualified inputs and model.
  const livePrediction = useMemo(() => {
    if (racePerformanceEnabled || !raceDistanceMiles) return null;
    return predictRaceTime(runs, {
      raceDistanceMiles,
      races: raceInputs,
      bestEffortSegments,
    });
  }, [racePerformanceEnabled, runs, raceDistanceMiles, raceInputs, bestEffortSegments]);
  const raceFit = livePrediction?.fit ?? null;

  // Goal finish (seconds) from the race's target pace — the trend's reference
  // line; null when no target is set.
  const goalSeconds = useMemo(
    () =>
      activeRace?.targetPaceSecondsPerMile &&
      activeRace.targetPaceSecondsPerMile > 0 &&
      raceDistanceMiles
        ? activeRace.targetPaceSecondsPerMile * raceDistanceMiles
        : null,
    [activeRace, raceDistanceMiles]
  );

  // Weekly prediction trend — predicted finish recomputed as of each plan
  // week's end (in-memory, no storage). Empty without a plan + race distance.
  const predictionTrend = useMemo(() => {
    if (racePerformanceEnabled || !activePlan || !raceDistanceMiles) return [];
    return buildPredictionTrend(activePlan, runs, {
      raceDistanceMiles,
      races: raceInputs,
      goalSeconds,
      bestEffortSegments,
    });
  }, [racePerformanceEnabled, activePlan, runs, raceDistanceMiles, raceInputs, goalSeconds, bestEffortSegments]);

  const todayKey = toLocalIsoDate(new Date());
  const today = useMemo(() => parseLocalDate(todayKey), [todayKey]);
  const activityReady = sourceHasLoaded.workouts && sourceHasLoaded.overrides &&
    workoutsResolution === "success" && overridesResolution === "success";
  const completeHistory = activityReady && workoutsHistoryComplete;
  const trainingReportNotice = completeHistory ? null : activityReady
    ? "Actual mileage and period comparisons are unavailable because the loaded workout history is incomplete."
    : workoutsResolution === "error" || overridesResolution === "error"
      ? "Actual mileage and comparisons are unavailable because workouts or corrections could not be loaded."
      : "Waiting for workout records and corrections.";
  const reportRuns = useMemo(() => {
    if (!activityReady) return [];
    const end = new Date(today);
    end.setHours(23, 59, 59, 999);
    const cutoff = Math.min(Date.now(), end.getTime());
    return runs.filter((run) => Number.isFinite(run.startDate.getTime()) && run.startDate.getTime() <= cutoff);
  }, [runs, today, activityReady]);
  const reportRunsById = useMemo(() => new Map(reportRuns.map((run) => [run.workoutId, run])), [reportRuns]);

  // Plan adherence — weekly planned vs actual (±1 day matching). Single source
  // is buildPlanAdherence; the page passes throughDate = getWeekStart(now) to
  // keep its historical "elapsed weeks only" behavior. The chart shape
  // (WeekAdherenceData) is mapped from the util's per-week result.
  const adherence = useMemo(() => {
    if (!activePlan) return null;
    return buildPlanAdherence(activePlan, reportRuns, {
      maxHr,
      restingHr,
      throughDate: getWeekStart(new Date()),
    });
  }, [activePlan, reportRuns, maxHr, restingHr]);

  // Plan summary stats
  const planStats = useMemo(() => {
    if (!adherence || adherence.weeks.length === 0) return null;

    return {
      totalPlanned: adherence.totalPlannedMiles,
      weeksCompleted: adherence.weeks.length,
      totalWeeks: activePlan?.weeks.length ?? 0,
    };
  }, [adherence, activePlan]);

  // Current week in plan
  const currentPlanWeek = useMemo(() => {
    if (!activePlan) return null;
    const weekIndex = planWeekIndexFor(
      activePlan.startDate,
      getWeekStart(new Date())
    );
    if (weekIndex < 0 || weekIndex >= activePlan.weeks.length) return null;
    return activePlan.weeks[weekIndex];
  }, [activePlan]);

  // ── Actual vs Planned table (collapsible week groups) ──────────────────────
  // In-memory derivation only — buildActualVsPlannedWeeks reuses the canonical
  // matchPlanToActual / statusForRunEntry engine. No Firestore writes. All hooks
  // here precede the `loading` early return (React error #310).
  const reportMatches = useMemo(() => activePlan ? matchPlanToActual(activePlan, reportRuns) : null, [activePlan, reportRuns]);
  const actualVsPlannedWeeks = useMemo(() => {
    if (!activePlan || !reportMatches) return [];
    return buildActualVsPlannedWeeks(activePlan, reportRuns, today, raceDateCutoff, reportMatches);
  }, [activePlan, reportRuns, today, raceDateCutoff, reportMatches]);

  const sessions = useMemo(
    () => reviewPlanSessions(actualVsPlannedWeeks, today, raceDateCutoff, completeHistory),
    [actualVsPlannedWeeks, today, raceDateCutoff, completeHistory],
  );
  const matchedSessions = actualVsPlannedWeeks.flatMap((week) => week.rows).filter((row) =>
    row.workoutId && (!raceDateCutoff || row.date <= raceDateCutoff));
  const hasUnsafeMileage = useMemo(() => activePlan !== null && reportMatches !== null && activityReady &&
    hasUnsafePlanMileageMembership(activePlan, reportRuns, actualVsPlannedWeeks, reportMatches),
  [activePlan, activityReady, reportRuns, actualVsPlannedWeeks, reportMatches]);
  const canReportMileage = completeHistory && !hasUnsafeMileage;
  const adherenceData: WeekAdherenceData[] = (adherence?.weeks ?? []).map((week, index) => ({
    label: week.label,
    planned: week.plannedMiles,
    actual: canReportMileage && Number.isFinite(week.actualMiles) &&
      isPlanWeekWithinReport(actualVsPlannedWeeks[index], today, raceDateCutoff) ? week.actualMiles : null,
    weekNumber: week.weekNumber,
    runLoad: week.runLoad,
  }));

  const closedWeeks = adherence?.weeks.filter((week, index) => {
    const end = actualVsPlannedWeeks[index]?.end;
    return end && end < today && (!raceDateCutoff || end <= raceDateCutoff) && week.plannedMiles > 0;
  }) ?? [];
  const closedTargetsMet = closedWeeks.filter((week) => weekHitsMileageTarget(week.actualMiles, week.plannedMiles)).length;

  // Default-expanded week: the current plan week (same date math as
  // currentPlanWeek), falling back to the most-recent week when the plan is
  // finished or hasn't started.
  const defaultExpandedWeekIndex = useMemo<number | null>(() => {
    if (!activePlan || actualVsPlannedWeeks.length === 0) return null;
    const wi = planWeekIndexFor(activePlan.startDate, getWeekStart(new Date()));
    if (wi >= 0 && wi < actualVsPlannedWeeks.length) return wi;
    return actualVsPlannedWeeks[actualVsPlannedWeeks.length - 1].weekIndex;
  }, [activePlan, actualVsPlannedWeeks]);

  const [expandedWeeks, setExpandedWeeks] = useState(() => new Set(saved?.scope.weeks ?? []));
  const seededExpandedPlanId = useRef<string | null>(null);

  // Seed the default-expanded week once per plan; re-seeds when the selected
  // race's linked plan changes. Manual toggles afterward are preserved.
  useEffect(() => {
    const planId = activePlan?.id ?? null;
    if (!planId || defaultExpandedWeekIndex == null) return;
    if (seededExpandedPlanId.current === planId) return;
    const returnWeeks = !restored.current && saved?.scope.planId === planId ? saved.scope.weeks : undefined;
    setExpandedWeeks(new Set(returnWeeks ?? [defaultExpandedWeekIndex]));
    seededExpandedPlanId.current = planId;
  }, [activePlan, defaultExpandedWeekIndex, saved]);

  function toggleWeek(weekIndex: number) {
    setReviewFocus(null);
    setExpandedWeeks((prev) => {
      const next = new Set(prev);
      if (next.has(weekIndex)) next.delete(weekIndex);
      else next.add(weekIndex);
      return next;
    });
  }

  useEffect(() => {
    if (!saved || restored.current || loading || racesResolution === "loading" || plansResolution === "loading" ||
        workoutsResolution === "loading" || overridesResolution === "loading") return;
    if (activePlan && seededExpandedPlanId.current !== activePlan.id && defaultExpandedWeekIndex !== null) return;
    restored.current = true;
    restoreActivityReportPosition(saved.position, heading.current);
  }, [saved, loading, racesResolution, plansResolution, workoutsResolution, overridesResolution,
    activePlan, defaultExpandedWeekIndex]);

  useEffect(() => {
    if (!reviewFocus) return;
    restoreActivityReportPosition({ ...activityReturnPosition(), focusKey: reviewFocus }, heading.current);
  }, [reviewFocus, expandedWeeks]);

  function openReviewSession(session: InsightSession) {
    setExpandedWeeks((previous) => new Set(previous).add(session.weekIndex));
    setReviewFocus(insightSessionKey(session.weekIndex, session.row));
  }

  function rememberRecording(focusKey: string) {
    rememberActivityReportReturn<PlanInsightsReturn>(uid, {
      raceId: selectedRaceId, planId: activePlan?.id ?? null, weeks: [...expandedWeeks], earlierOpen,
    }, focusKey);
  }

  // This week's actual mileage
  const currentReportWeek = activePlan ? actualVsPlannedWeeks[planWeekIndexFor(activePlan.startDate, today)] : undefined;
  const currentWeekInReport = currentReportWeek && isPlanWeekWithinReport(currentReportWeek, today, raceDateCutoff);
  const thisWeekMiles = useMemo(() => {
    if (!canReportMileage || !currentWeekInReport) return null;
    const ws = getWeekStart(today);
    const we = new Date(ws);
    we.setDate(ws.getDate() + 6);
    we.setHours(23, 59, 59, 999);
    return reportRuns
      .filter((r) => r.startDate >= ws && r.startDate <= we)
      .reduce((s, r) => s + r.distanceMiles, 0);
  }, [reportRuns, today, canReportMileage, currentWeekInReport]);

  const thisWeekPlanned = currentPlanWeek
    ? currentPlanWeek.entries.reduce((s, e) => s + e.distanceMiles, 0)
    : 0;

  // ── Recent Trends time frame: active plan start → today ────────────────────
  // Replaces the previous hardcoded 30-day (and 56-day) lookbacks. All Recent
  // Trends KPIs share this single cutoff/label so they describe one window.
  // Resolution order:
  //   1) activePlan.startDate (ISO, Monday-normalized) — always present on a
  //      linked RunningPlan, so this is the live path. Parsed as LOCAL midnight.
  //   2) 30-day fallback (e.g. race with no linked plan), with a warning.
  // The old fallback that parsed a week label with the CURRENT year was removed:
  // it produced the wrong year for a plan that started in December and was
  // viewed in January. Plan entries have no dates of their own, so without a
  // startDate there is nothing else to derive a window from.
  const planStartDate = useMemo<Date | null>(() => {
    const start = resolvePlanStartDate(activePlan);
    if (start) return start;
    console.warn(
      "Plan Insights: could not resolve plan start date, falling back to 30-day window"
    );
    return null;
  }, [activePlan]);

  const trendCutoffMs = planStartDate
    ? planStartDate.getTime()
    : Date.now() - 30 * 24 * 60 * 60 * 1000;

  const trendLabel = planStartDate
    ? `Since plan start · ${planStartDate.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      })}`
    : "Last 30 days";

  // runs[].startDate is a Date here; the instanceof branch is the live path.
  // The string / Timestamp branches are defensive for other shapes.
  const trendRuns = reportRuns.filter((r) => {
    const ms =
      r.startDate instanceof Date
        ? r.startDate.getTime()
        : typeof r.startDate === "string"
          ? new Date(r.startDate).getTime()
          : (r.startDate as { toMillis?: () => number })?.toMillis?.() ?? 0;
    return ms >= trendCutoffMs;
  });

  // ── Half Marathon Readiness computations ──────────────────────────────────

  function toMs(d: Date): number {
    return d.getTime();
  }

  const nowMs = Date.now();
  const runsLast56 = runs.filter((r) => nowMs - toMs(r.startDate) < 56 * 86400000);

  const longRunsSorted = runsLast56
    .filter((r) => r.distanceMiles >= 6)
    .sort((a, b) => toMs(b.startDate) - toMs(a.startDate));

  type ReadinessStatus = "onTrack" | "building" | "needsWork" | "insufficient";
  interface ReadinessIndicator {
    title: string;
    status: ReadinessStatus;
    detail: string;
  }

  const longRunReadiness: ReadinessIndicator = (() => {
    const recent = longRunsSorted[0];
    if (!recent)
      return {
        title: "Long Run Readiness",
        status: "insufficient",
        detail: "Need a long run (6+ mi) in the last 8 weeks.",
      };
    const mi = recent.distanceMiles;
    return {
      title: "Long Run Readiness",
      status: mi >= 9.5 ? "onTrack" : mi >= 8.0 ? "building" : "needsWork",
      detail: `Longest recent run: ${mi.toFixed(1)} mi`,
    };
  })();

  const weeklyMilesMap = new Map<string, number>();
  runs.forEach((r) => {
    const d = new Date(toMs(r.startDate));
    const day = d.getDay();
    const mondayOffset = day === 0 ? -6 : 1 - day;
    const monday = new Date(d);
    monday.setDate(d.getDate() + mondayOffset);
    monday.setHours(0, 0, 0, 0);
    const key = toLocalIsoDate(monday);
    weeklyMilesMap.set(key, (weeklyMilesMap.get(key) ?? 0) + r.distanceMiles);
  });

  const thisMondayStr = (() => {
    const d = new Date();
    const day = d.getDay();
    const offset = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + offset);
    d.setHours(0, 0, 0, 0);
    return toLocalIsoDate(d);
  })();

  const completedWeeks = Array.from(weeklyMilesMap.entries())
    .filter(([k]) => k < thisMondayStr)
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 4)
    .map(([, miles]) => miles);

  const volumeReadiness: ReadinessIndicator = (() => {
    if (completedWeeks.filter((m) => m > 0).length < 3)
      return {
        title: "Volume Readiness",
        status: "insufficient",
        detail: "Need more recent weekly mileage data.",
      };
    const avg = completedWeeks.reduce((a, b) => a + b, 0) / completedWeeks.length;
    const trend = (completedWeeks[0] ?? 0) - (completedWeeks[completedWeeks.length - 1] ?? 0);
    const detail =
      trend >= 2.0
        ? "Recent weekly mileage is building"
        : trend <= -2.0
          ? "Recent weekly mileage has dipped"
          : `Recent avg: ${avg.toFixed(1)} mi/week`;
    return {
      title: "Volume Readiness",
      status: avg >= 16 ? "onTrack" : avg >= 12 ? "building" : "needsWork",
      detail,
    };
  })();

  const paceReadiness: ReadinessIndicator = (() => {
    if (!raceFit || !raceDistanceMiles)
      return {
        title: "Pace Readiness",
        status: "insufficient",
        detail: "Need more recent runs of 3+ miles.",
      };
    const conf = riegelConfidenceLabel(raceFit);
    const predicted = predictSeconds(raceFit, raceDistanceMiles);
    const predStr = formatRaceTime(predicted);
    const distLabel = activeRace ? RACE_DISTANCE_LABELS[activeRace.raceDistance] : "race";
    return {
      title: "Pace Readiness",
      status: conf === "High" ? "onTrack" : conf === "Medium" ? "building" : "needsWork",
      detail: `Predicted ${distLabel}: ${predStr}`,
    };
  })();

  const driftValues = longRunsSorted
    .slice(0, 4)
    .map((r) => r.hrDriftPct)
    .filter((v): v is number => v !== null && v !== undefined && isFinite(v));

  const durabilityReadiness: ReadinessIndicator = (() => {
    if (driftValues.length < 3)
      return {
        title: "Durability Readiness",
        status: "insufficient",
        detail: "Need more long-run HR drift data.",
      };
    const avg = driftValues.reduce((a, b) => a + b, 0) / driftValues.length;
    const delta = driftValues[0] - driftValues[driftValues.length - 1];
    const detail =
      delta <= -1.0
        ? "Long-run drift is improving"
        : avg > 8.0
          ? "Long-run drift remains elevated"
          : `Avg long-run drift: ${avg.toFixed(1)}%`;
    return {
      title: "Durability Readiness",
      status: avg <= 6.0 ? "onTrack" : avg <= 8.5 ? "building" : "needsWork",
      detail,
    };
  })();

  const readinessIndicators: ReadinessIndicator[] = [
    longRunReadiness,
    volumeReadiness,
    paceReadiness,
    durabilityReadiness,
  ].filter((i) => i.status !== "insufficient");

  const overallReadiness = (() => {
    const scored = readinessIndicators;
    const onTrack = scored.filter((i) => i.status === "onTrack").length;
    const needsWork = scored.filter((i) => i.status === "needsWork").length;
    if (scored.length === 0)
      return { label: "Building", status: "building", detail: "Based on limited recent data." };
    if (needsWork >= 2)
      return {
        label: "Needs Work",
        status: "needsWork",
        detail: "Multiple readiness areas still need work.",
      };
    if (onTrack >= 2 && needsWork === 0)
      return {
        label: "On Track",
        status: "onTrack",
        detail: "Current performance trends support half marathon readiness.",
      };
    return { label: "Building", status: "building", detail: "Current readiness signals are mixed." };
  })();

  // ── Performance by Run Type (plan period) ─────────────────────────────────

  const planStartMs = activePlan
    ? parseLocalDate(activePlan.startDate).getTime()
    : 0;

  const planPeriodRuns = planStartMs > 0
    ? runs.filter((r) => toMs(r.startDate) >= planStartMs)
    : runs;

  const shortRuns = planPeriodRuns.filter((r) => r.distanceMiles >= 1 && r.distanceMiles < 3);
  const mediumRuns = planPeriodRuns.filter((r) => r.distanceMiles >= 3 && r.distanceMiles < 6);
  const longRuns2 = planPeriodRuns.filter((r) => r.distanceMiles >= 6);

  function avgPaceStr(bucket: HealthWorkout[]): string {
    let totalSec = 0,
      totalMi = 0;
    bucket.forEach((r) => {
      const mi = r.distanceMiles;
      if (mi <= 0) return;
      const sec = r.durationSeconds / mi;
      if (!isFinite(sec) || sec <= 0) return;
      totalSec += sec * mi;
      totalMi += mi;
    });
    if (totalMi === 0) return "—";
    const pace = totalSec / totalMi;
    return `${Math.floor(pace / 60)}:${String(Math.round(pace % 60)).padStart(2, "0")} /mi`;
  }

  function avgHRStr(bucket: HealthWorkout[]): string {
    const vals = bucket
      .map((r) => r.avgHeartRate)
      .filter((v): v is number => v !== null && v !== undefined && v > 0 && isFinite(v));
    if (vals.length === 0) return "—";
    return `${Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)} bpm`;
  }

  const runTypePace = [shortRuns, mediumRuns, longRuns2].map(avgPaceStr);
  const runTypeHR = [shortRuns, mediumRuns, longRuns2].map(avgHRStr);
  const runTypeCount = [shortRuns, mediumRuns, longRuns2].map((b) =>
    b.length > 0 ? String(b.length) : "—"
  );

  if (loading) {
    return <PlanInsightsSkeleton />;
  }

  if (!racePerformanceEnabled && plansResolution === "error") {
    return (
      <div className="p-6 max-w-5xl mx-auto space-y-6">
        <p className="text-sm text-danger" role="alert">
          Plan insights are unavailable because plans could not be loaded.
        </p>
        <CurrentPerformanceWithoutEstimate />
      </div>
    );
  }

  const raceDistanceLabel = activeRace
    ? RACE_DISTANCE_LABELS[activeRace.raceDistance] ?? activeRace.raceDistance
    : "Race";

  return (
    <div className="flex flex-col gap-6 p-6 lg:p-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold text-textPrimary">Plan Insights</h1>
        <button
          onClick={() => askCoach(
            'Analyze my training plan adherence and progress. ' +
            'Am I on track for my race goal? What should I ' +
            'focus on in the coming weeks?'
          )}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary/10 text-primary text-sm font-semibold hover:bg-primary/20 transition-colors"
        >
          <BotMessageSquare className="w-4 h-4" />
          Ask AI Coach
        </button>
      </div>

      {/* ── Race picker ──────────────────────────────────── */}
      {!sourceHasLoaded.races ? (
        <p role={racesResolution === "error" ? "alert" : "status"} className="text-sm text-textSecondary">
          {racesResolution === "error" ? "Race records could not be loaded. Reload to retry." : "Loading race records…"}
        </p>
      ) : sortedRaces.length === 0 ? (
        <Card>
          <EmptyState
            title="No races yet"
            description="Add a race on the Races page to see plan insights."
          />
        </Card>
      ) : (
        <div className="flex items-center gap-3 flex-wrap">
          <label htmlFor="race-picker" className="text-sm text-textSecondary">
            Viewing:
          </label>
          <select
            id="race-picker"
            value={selectedRaceId ?? ""}
            onChange={(e) => {
              restored.current = true;
              setReviewFocus(null);
              setEarlierOpen(false);
              setSelectedRaceId(e.target.value);
            }}
            className="min-w-0 max-w-full w-full sm:w-auto bg-surface border border-border rounded-lg px-3 py-2 text-sm text-textPrimary"
          >
            {sortedRaces.map((race) => {
              const dateLabel = parseLocalDate(race.raceDate).toLocaleDateString(
                "en-US",
                { month: "short", day: "numeric", year: "numeric" }
              );
              return (
                <option key={race.id} value={race.id}>
                  {race.name} · {dateLabel}
                  {race.isActive ? " ★" : ""}
                </option>
              );
            })}
          </select>
          {activeRace?.isActive && (
            <span className="text-xs font-medium text-success bg-success/10 px-2 py-0.5 rounded-full">
              Goal Race
            </span>
          )}
          {isPastRace && (
            <span className="text-xs font-medium text-textSecondary bg-surface px-2 py-0.5 rounded-full">
              Past Race
            </span>
          )}
        </div>
      )}

      {/* ── Race Predictions ─────────────────────────────── */}
      {racePerformanceEnabled ? (
        <RacePerformancePanel
          renderActions={estimateDetails => <PlanPerformanceActions estimateDetails={estimateDetails} />}
          physiology={physiology}
          races={races}
          workouts={rawWorkouts}
          overrides={overrides}
          plan={activePlan}
          selectedRace={activeRace}
          trainingReportNotice={trainingReportNotice}
          unsafePlanMileage={hasUnsafeMileage}
          sources={{
            workouts: { hasLoaded: sourceHasLoaded.workouts, resolution: workoutsResolution },
            overrides: { hasLoaded: sourceHasLoaded.overrides, resolution: overridesResolution },
            races: { hasLoaded: sourceHasLoaded.races, resolution: racesResolution },
            plans: { hasLoaded: sourceHasLoaded.plans, resolution: plansResolution },
          }}
        />
      ) : <CurrentPerformanceWithoutEstimate />}
      {!racePerformanceEnabled && activeRace && (
        <>
          <SectionHeader icon={Target} title="Race Predictions" />

          <Card className="bg-primary/5 border-primary/20">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-textPrimary">{activeRace.name}</p>
                <p className="text-xs text-textSecondary">
                  {raceDistanceLabel} · {parseLocalDate(activeRace.raceDate).toLocaleDateString("en-US", {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </p>
              </div>
              <div className="text-right">
                <p className="text-2xl font-bold text-primary tabular-nums">
                  {isPastRace
                    ? Math.abs(daysUntil(activeRace.raceDate))
                    : Math.max(0, daysUntil(activeRace.raceDate))}
                </p>
                <p className="text-xs text-textSecondary">
                  {isPastRace ? "days ago" : "days away"}
                </p>
              </div>
            </div>

            {/* Target — shown whenever set */}
            {activeRace.targetPaceSecondsPerMile && activeRace.targetPaceSecondsPerMile > 0 && raceDistanceMiles && (
              <p className="text-xs text-textSecondary mt-2">
                Target: {formatPace(activeRace.targetPaceSecondsPerMile)} /mi →{" "}
                {formatRaceTime(activeRace.targetPaceSecondsPerMile * raceDistanceMiles)}
              </p>
            )}

            {/* Actual — shown for past races with EITHER a linked run OR a
                manually-entered result string ("H:MM:SS"). Linked-run fields
                take priority; result string is a fallback for races recorded
                before the run-linking feature existed. Sub-fields render "—"
                individually when missing; pace is derived from duration and
                whichever distance source is available. */}
            {isPastRace && (activeRace.actualRunId || activeRace.result) && (() => {
              const actualSec =
                activeRace.actualRunDurationSeconds ??
                (activeRace.result ? parseResultToSeconds(activeRace.result) : null);
              // Distance to use for pace derivation: prefer the linked run's
              // recorded distance, fall back to the race's registered distance.
              const milesForPace =
                activeRace.actualRunDistanceMiles && activeRace.actualRunDistanceMiles > 0
                  ? activeRace.actualRunDistanceMiles
                  : raceDistanceMiles && raceDistanceMiles > 0
                    ? raceDistanceMiles
                    : null;
              const actualPace =
                activeRace.actualRunAvgPace && activeRace.actualRunAvgPace > 0
                  ? activeRace.actualRunAvgPace
                  : actualSec != null && milesForPace
                    ? actualSec / milesForPace
                    : null;
              const targetSec =
                activeRace.targetPaceSecondsPerMile && activeRace.targetPaceSecondsPerMile > 0 && raceDistanceMiles
                  ? activeRace.targetPaceSecondsPerMile * raceDistanceMiles
                  : null;
              const beatTarget =
                actualSec != null && targetSec != null && actualSec <= targetSec;
              const actualColorClass =
                actualSec != null && targetSec != null
                  ? beatTarget
                    ? "text-success font-medium"
                    : "text-warning font-medium"
                  : "text-textPrimary font-medium";

              return (
                <>
                  <p className="text-xs mt-1">
                    <span className="text-textSecondary">Actual: </span>
                    {actualSec != null ? (
                      <span className={actualColorClass}>
                        {actualPace != null ? `${formatPace(actualPace)} /mi → ` : ""}
                        {formatRaceTime(actualSec)}
                      </span>
                    ) : (
                      <span className="text-textSecondary">—</span>
                    )}
                  </p>

                  {/* Delta vs target */}
                  {actualSec != null && targetSec != null && (
                    <p className={`text-xs mt-1 ${beatTarget ? "text-success" : "text-warning"}`}>
                      {beatTarget
                        ? `✓ ${formatRaceTime(targetSec - actualSec)} under target`
                        : `${formatRaceTime(actualSec - targetSec)} over target`}
                    </p>
                  )}

                  {/* Delta vs prediction (preserved from removed tile) */}
                  {completeHistory && actualSec != null && raceFit && raceDistanceMiles && (() => {
                    const predictedSec = predictSeconds(raceFit, raceDistanceMiles);
                    const diff = predictedSec - actualSec;
                    const isUnder = diff >= 0;
                    return (
                      <p
                        className={`text-xs mt-1 ${
                          isUnder ? "text-success" : "text-textSecondary"
                        }`}
                      >
                        {formatRaceTime(Math.abs(diff))} {isUnder ? "faster" : "slower"} than predicted
                      </p>
                    );
                  })()}
                </>
              );
            })()}
          </Card>

          {completeHistory && raceDistanceMiles && (
            <PredictionCard
              label={raceDistanceLabel + " Prediction"}
              distanceMiles={raceDistanceMiles}
              fit={raceFit}
              targetPace={activeRace?.targetPaceSecondsPerMile}
            />
          )}

          {trainingReportNotice && <p role="status" className="text-sm text-textSecondary">{trainingReportNotice}</p>}
          {completeHistory && !raceFit && (
            <Card className="border-warning/30">
              <div className="flex items-start gap-3">
                <AlertTriangle size={18} className="text-warning shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-textPrimary">Not enough data for predictions</p>
                  <p className="text-xs text-textSecondary mt-1">
                    Race predictions require at least 4 qualifying runs
                    {isPastRace ? " before the race" : " in the last 8 weeks"}.
                    {isPastRace
                      ? ""
                      : " Keep logging runs and predictions will appear automatically."}
                  </p>
                </div>
              </div>
            </Card>
          )}

          {/* Weekly predicted-finish trend vs. goal (recomputed each plan week).
              Only present with a linked plan + race distance; the chart itself
              shows a "not enough data yet" state until ≥2 weeks can predict. */}
          {completeHistory && predictionTrend.length > 0 && (
            <PredictionTrendChart
              data={predictionTrend}
            />
          )}
        </>
      )}

      {/* ── Plan Progress ────────────────────────────────── */}
      {sourceHasLoaded.plans && activeRace && activePlan && (
        <section aria-label="Linked plan report" className="space-y-5">
          <SectionHeader icon={Calendar} title={`Plan: ${activePlan.name}`} />
          {trainingReportNotice && <p role="status" className="text-sm text-textSecondary">{trainingReportNotice}</p>}
          {hasUnsafeMileage && <p role="status" className="text-sm text-textSecondary">
            Actual mileage totals are unavailable because workout assignments across plan weeks need review.
          </p>}

          {/* Summary stats row */}
          {planStats && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Card>
                <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
                  Progress
                </p>
                <p className="text-2xl font-bold text-textPrimary">
                  {planStats.weeksCompleted}
                  <span className="text-sm font-normal text-textSecondary ml-1">
                    / {planStats.totalWeeks} wks
                  </span>
                </p>
              </Card>
              <Card>
                <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
                  Closed weeks at mileage target
                </p>
                <p className="text-2xl font-bold text-textPrimary">
                  {canReportMileage && closedWeeks.length > 0 ? `${closedTargetsMet} / ${closedWeeks.length}` : "—"}
                </p>
                <p className="text-xs text-textSecondary mt-1">
                  85% of planned miles in eligible closed weeks, including bonus runs.
                </p>
              </Card>
              <Card>
                <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
                  Scheduled through current week
                </p>
                <p className="text-2xl font-bold text-textPrimary tabular-nums">
                  {planStats.totalPlanned.toFixed(1)}
                  <span className="text-sm font-normal text-textSecondary ml-1">mi</span>
                </p>
              </Card>
              <Card>
                <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
                  {completeHistory && !hasUnsafeMileage ? "Matched sessions" : "Observed matched sessions"}
                </p>
                <p className="text-2xl font-bold text-textPrimary tabular-nums">
                  {canReportMileage || matchedSessions.length > 0 ? matchedSessions.length : "—"}
                </p>
                <p className="text-xs text-textSecondary mt-1">Full and partial matches in loaded records</p>
              </Card>
            </div>
          )}

          {/* This week progress bar */}
          {currentPlanWeek && thisWeekPlanned > 0 && (!raceDateCutoff || raceDateCutoff >= today) && (
            <Card>
              <div className="flex justify-between items-center mb-2">
                <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
                  This Week to Date — Week {currentPlanWeek.weekNumber}
                </p>
                <p className="text-sm text-textSecondary tabular-nums">
                  {thisWeekMiles === null
                    ? `${thisWeekPlanned.toFixed(1)} mi scheduled · actual unavailable`
                    : `${thisWeekMiles.toFixed(1)} / ${thisWeekPlanned.toFixed(1)} mi`}
                </p>
              </div>
              {thisWeekMiles !== null && <div className="h-3 bg-surface rounded-full overflow-hidden border border-border">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    thisWeekMiles >= thisWeekPlanned ? "bg-success" : "bg-primary"
                  }`}
                  style={{ width: `${Math.min(100, (thisWeekMiles / thisWeekPlanned) * 100)}%` }}
                />
              </div>}
            </Card>
          )}

          <PlanAdherenceChart data={adherenceData} />
          <SessionsToReview review={sessions} completeHistory={completeHistory} activityReady={activityReady}
            earlierOpen={earlierOpen} onToggleEarlier={setEarlierOpen} onSelect={openReviewSession} />

          {/* ── Actual vs Planned table ──────────────────────────────────────
              Per-run planned-vs-actual distance, pace, and actual avg HR,
              grouped into collapsible week rows with weighted-pace subtotals.
              Pure in-memory derivation via buildActualVsPlannedWeeks (reuses the
              canonical matching engine). */}
          <SectionHeader icon={Table2} title="Actual vs Planned" />

          <div className="bg-card rounded-2xl border border-border p-6">
            <p className="text-xs text-textSecondary mb-4">
              Planned / actual. Actual subtotals use matched recordings through today. Weekly differences require a closed week within the race report and complete workout evidence.
              {!completeHistory && activityReady && " Identified recordings below are from loaded history only."}
            </p>

            {actualVsPlannedWeeks.some((w) => w.rows.length > 0) ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="text-left py-2 text-textSecondary font-medium">Run</th>
                      <th className="text-left py-2 text-textSecondary font-medium">Type</th>
                      <th className="text-right py-2 text-textSecondary font-medium">Distance</th>
                      <th className="text-right py-2 text-textSecondary font-medium">Pace</th>
                      <th className="text-right py-2 text-textSecondary font-medium">Avg HR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {actualVsPlannedWeeks.map((week) => {
                      const expanded = expandedWeeks.has(week.weekIndex);
                      const showActual = canReportMileage && isPlanWeekWithinReport(week, today, raceDateCutoff);
                      const showWeeklyDelta = showActual && week.end < today;
                      const actualDistance = showActual ? week.actualDistanceTotal : null;
                      const actualPace = showActual ? week.actualPaceAvgSecPerMile : null;
                      const wkDist = showWeeklyDelta ? distanceDelta(week.plannedDistanceTotal, actualDistance) : null;
                      const wkPace = showWeeklyDelta ? paceDelta(week.plannedPaceAvgSecPerMile, actualPace) : null;
                      return (
                        <React.Fragment key={week.weekIndex}>
                          {/* Week subtotal / collapse toggle */}
                          <tr
                            className="border-b border-border bg-surface"
                          >
                            <td colSpan={2} className="py-2.5 pr-2 font-semibold text-textPrimary">
                              <button type="button" aria-expanded={expanded} onClick={() => toggleWeek(week.weekIndex)}
                                className="inline-flex items-center gap-1.5 text-left">
                                {expanded ? (
                                  <ChevronDown size={15} className="text-textSecondary" />
                                ) : (
                                  <ChevronRight size={15} className="text-textSecondary" />
                                )}
                                {week.weekLabel}
                                <span className="font-normal text-textSecondary">
                                  · {week.dateRangeLabel}
                                </span>
                              </button>
                            </td>
                            <td className="py-2.5 text-right tabular-nums text-textPrimary">
                              {week.plannedDistanceTotal.toFixed(1)} /{" "}
                              {actualDistance?.toFixed(1) ?? "—"}
                              {wkDist && (
                                <span className={`ml-1.5 text-xs ${DELTA_TONE_CLASS[wkDist.tone]}`}>
                                  {wkDist.label}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 text-right tabular-nums text-textPrimary">
                              {week.plannedPaceAvgSecPerMile != null
                                ? formatPace(week.plannedPaceAvgSecPerMile)
                                : "—"}{" "}
                              /{" "}
                              {actualPace != null
                                ? formatPace(actualPace)
                                : "—"}
                              {wkPace && (
                                <span className={`ml-1.5 text-xs ${DELTA_TONE_CLASS[wkPace.tone]}`}>
                                  {wkPace.label}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 text-right text-textSecondary">—</td>
                          </tr>

                          {/* Run rows */}
                          {expanded &&
                            week.rows.map((row) => {
                              const focusKey = insightSessionKey(week.weekIndex, row);
                              const recording = row.workoutId ? reportRunsById.get(row.workoutId) : undefined;
                              const statusLabel = row.status === "rest" ? "Rest"
                                : raceDateCutoff && row.date > raceDateCutoff ? "Outside race report"
                                : row.conflictingEntryId ? "Session identity needs review"
                                : row.status === "met" ? (completeHistory ? "Matched" : "Observed match")
                                : row.status === "partial" ? (completeHistory ? "Partial match" : "Observed partial match")
                                : toLocalIsoDate(row.date) > todayKey ? "Upcoming"
                                : !activityReady ? "Recording evidence unavailable"
                                : row.status === "missed" ? (completeHistory ? "Missed" : "No match in available history")
                                : "Pending";
                              const isActive =
                                row.status === "met" || row.status === "partial";
                              const labelClass = isActive
                                ? "text-textPrimary"
                                : "text-textSecondary";
                              const dDist = distanceDelta(
                                row.plannedDistanceMiles,
                                row.actualDistanceMiles
                              );
                              const dPace = paceDelta(
                                row.plannedPaceSecPerMile,
                                row.actualPaceSecPerMile
                              );
                              return (
                                <tr
                                  key={focusKey}
                                  data-activity-return={focusKey}
                                  tabIndex={-1}
                                  className="border-b border-border/50 focus:bg-primary/10"
                                >
                                  <td className={`py-2 ${labelClass}`}>
                                    {row.weekday}{" "}
                                    <span className="text-textSecondary">{row.dateLabel}</span>
                                    <p className="text-xs text-textSecondary">{row.label} · {statusLabel}</p>
                                    {recording && (
                                      <Link href={`/runs/${encodeURIComponent(recording.workoutId)}`} prefetch={false}
                                        data-activity-return={`${focusKey}:recording`}
                                        onNavigate={() => rememberRecording(`${focusKey}:recording`)}
                                        className="text-xs text-primary hover:underline">
                                        View recorded run · {activitySourceLabel(recording)}
                                      </Link>
                                    )}
                                  </td>
                                  <td className={`py-2 ${labelClass}`}>
                                    {RUN_TYPE_LABELS[row.runType as PlanRunType] ??
                                      (row.runType || "—")}
                                  </td>
                                  {/* Distance — planned / actual + delta */}
                                  <td className="py-2 text-right tabular-nums">
                                    <span className={labelClass}>
                                      {row.plannedDistanceMiles != null
                                        ? row.plannedDistanceMiles.toFixed(1)
                                        : "—"}{" "}
                                      /{" "}
                                      {row.actualDistanceMiles != null
                                        ? row.actualDistanceMiles.toFixed(1)
                                        : "—"}
                                    </span>
                                    {dDist && (
                                      <span
                                        className={`ml-1.5 text-xs ${DELTA_TONE_CLASS[dDist.tone]}`}
                                      >
                                        {dDist.label}
                                      </span>
                                    )}
                                  </td>
                                  {/* Pace — planned / actual + inverted delta */}
                                  <td className="py-2 text-right tabular-nums">
                                    <span className={labelClass}>
                                      {row.plannedPaceSecPerMile != null
                                        ? formatPace(row.plannedPaceSecPerMile)
                                        : "—"}{" "}
                                      /{" "}
                                      {row.actualPaceSecPerMile != null
                                        ? formatPace(row.actualPaceSecPerMile)
                                        : "—"}
                                    </span>
                                    {dPace && (
                                      <span
                                        className={`ml-1.5 text-xs ${DELTA_TONE_CLASS[dPace.tone]}`}
                                      >
                                        {dPace.label}
                                      </span>
                                    )}
                                  </td>
                                  {/* Avg HR — run-level only, no conditional color */}
                                  <td className={`py-2 text-right tabular-nums ${labelClass}`}>
                                    {row.hrResult && formatHrActualLabel(row.hrResult) ||
                                      (row.actualAvgHr != null ? Math.round(row.actualAvgHr) : "—")}
                                  </td>
                                </tr>
                              );
                            })}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                title="No planned runs to compare yet"
                description="Once this plan has scheduled runs, they'll appear here with planned-vs-actual splits."
              />
            )}
          </div>
        </section>
      )}

      {sourceHasLoaded.plans && activeRace && !activePlan && (
        <Card>
          <EmptyState
            title="No training plan linked to this race"
            description="Open this race on the Races page and pick a Training Plan to see weekly adherence tracking and mileage insights here."
          />
        </Card>
      )}

      {performanceInputsAvailable && completeHistory && activeRace && (
        <>
      {/* ── Half Marathon Readiness ─────────────────────────── */}
      {!racePerformanceEnabled && <>
      <SectionHeader icon={Shield} title={`${raceDistanceLabel} Readiness`} />

      <div className="bg-card rounded-2xl border border-border p-6">
        {/* Overall badge */}
        <div className="flex items-center gap-3 mb-5">
          <span
            className={`px-3 py-1 rounded-full text-sm font-bold ${
              overallReadiness.status === "onTrack"
                ? "bg-success/10 text-success"
                : overallReadiness.status === "building"
                  ? "bg-warning/10 text-warning"
                  : overallReadiness.status === "needsWork"
                    ? "bg-danger/10 text-danger"
                    : "bg-surface text-textSecondary"
            }`}
          >
            {overallReadiness.label}
          </span>
          <p className="text-sm text-textSecondary flex-1">{overallReadiness.detail}</p>
        </div>

        {/* 2x2 indicator grid */}
        {readinessIndicators.length > 0 ? (
          <div className="grid grid-cols-2 gap-3">
            {readinessIndicators.map((indicator) => (
              <div
                key={indicator.title}
                className="bg-surface rounded-xl border border-border p-4"
              >
                <div className="flex items-center gap-2 mb-1">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      indicator.status === "onTrack"
                        ? "bg-success"
                        : indicator.status === "building"
                          ? "bg-warning"
                          : indicator.status === "needsWork"
                            ? "bg-danger"
                            : "bg-border"
                    }`}
                  />
                  <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide">
                    {indicator.title}
                  </p>
                </div>
                <p className="text-xs text-textSecondary mt-1">{indicator.detail}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-textSecondary">
            Not enough recent data to assess readiness. Keep logging runs!
          </p>
        )}
        <button
          onClick={() => askCoach(
            'What does my current readiness signal suggest? ' +
            'How should I adjust my training given my long run ' +
            'distance, volume, and pace readiness?'
          )}
          className="text-xs text-primary hover:underline flex items-center gap-1 mt-2"
        >
          <BotMessageSquare className="w-3 h-3" />
          Ask about my readiness
        </button>
      </div>

      </>}

      {/* ── Performance by Run Type ─────────────────────────── */}
      <SectionHeader icon={Layers} title="Performance by Run Type" />

      <div className="bg-card rounded-2xl border border-border p-6">
        <p className="text-xs text-textSecondary mb-4">
          {activePlan ? "During the selected plan period" : "Based on available run history"}
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-2 text-textSecondary font-medium w-36">Metric</th>
                <th className="text-center py-2 text-textSecondary font-medium">Short (1–3 mi)</th>
                <th className="text-center py-2 text-textSecondary font-medium">Medium (3–6 mi)</th>
                <th className="text-center py-2 text-textSecondary font-medium">Long (6+ mi)</th>
              </tr>
            </thead>
            <tbody>
              {[
                { label: "Avg Pace", values: runTypePace },
                { label: "Avg HR", values: runTypeHR },
                { label: "Run Count", values: runTypeCount },
              ].map((row) => (
                <tr key={row.label} className="border-b border-border/50">
                  <td className="py-3 text-textSecondary font-medium">{row.label}</td>
                  {row.values.map((v, i) => (
                    <td key={i} className="py-3 text-center font-semibold text-textPrimary">
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          onClick={() => askCoach(
            'Looking at my performance across short, medium, ' +
            'and long runs — what does the training load and pace ' +
            'data suggest about where I should focus my training?'
          )}
          className="text-xs text-primary hover:underline flex items-center gap-1 mt-2"
        >
          <BotMessageSquare className="w-3 h-3" />
          Ask about my run performance
        </button>
      </div>

      {/* ── Training Trend ───────────────────────────────── */}
      <SectionHeader icon={TrendingUp} title="Recent Trends" />

      {trainingReportNotice && <p role="status" className="text-sm text-textSecondary">{trainingReportNotice}</p>}
      {completeHistory && trendRuns.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Card>
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
              {trendLabel}
            </p>
            <p className="text-2xl font-bold text-textPrimary tabular-nums">
              {trendRuns
                .reduce((s, r) => s + r.distanceMiles, 0)
                .toFixed(1)}
              <span className="text-sm font-normal text-textSecondary ml-1">mi</span>
            </p>
            <p className="text-xs text-textSecondary mt-1">
              {trendRuns.length} runs
            </p>
          </Card>
          <Card>
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
              Avg Run Distance
            </p>
            {(() => {
              const avg = trendRuns.length > 0
                ? trendRuns.reduce((s, r) => s + r.distanceMiles, 0) / trendRuns.length
                : 0;
              return (
                <p className="text-2xl font-bold text-textPrimary tabular-nums">
                  {avg.toFixed(1)}
                  <span className="text-sm font-normal text-textSecondary ml-1">mi</span>
                </p>
              );
            })()}
            <p className="text-xs text-textSecondary mt-1">{trendLabel}</p>
          </Card>
          <Card>
            <p className="text-xs font-semibold text-textSecondary uppercase tracking-wide mb-1">
              Longest Run
            </p>
            {(() => {
              const longest = trendRuns.length > 0
                ? Math.max(...trendRuns.map((r) => r.distanceMiles))
                : 0;
              return (
                <p className="text-2xl font-bold text-textPrimary tabular-nums">
                  {longest.toFixed(1)}
                  <span className="text-sm font-normal text-textSecondary ml-1">mi</span>
                </p>
              );
            })()}
            <p className="text-xs text-textSecondary mt-1">{trendLabel}</p>
          </Card>
        </div>
      )}
        </>
      )}
    </div>
  );
}
