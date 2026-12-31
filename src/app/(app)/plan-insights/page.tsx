"use client";

import React, { useState, useEffect, useEffectEvent, useMemo, useRef } from "react";
import { Shield, BotMessageSquare } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { TrainingQualityReport, type QualityReturn } from "./TrainingQualityReport";
import { SessionsToReview } from "./SessionsToReview";
import { PlanInsightsSkeleton } from "./PlanInsightsSkeleton";
import { PlanPerformanceActions } from "./PlanPerformanceActions";
import { ActualTable, PlanProgress } from "./Execution";
import { Intensity, RunTypes, Trends, distanceBands, defaultFilters } from "./Training";
import { mileageSeries, purposeMap, shortDate } from "./planPresentation";
import { JumpToSection, focusSection } from "./JumpToSection";
import { Overview } from "./Overview";
import type { PlanEstimates } from "@/components/insights/RacePerformancePanel";
import styles from "./plan.module.css";

import { useAuth } from "@/hooks/useAuth";
import { useAppData, WORKOUT_AUTO_REFRESH_INTERVAL_MS } from "@/contexts/AppDataContext";
import { isPhysiologyHydrationEnabled, isRacePerformanceDisplayEnabled } from "@/lib/racePerformanceGate";
import { RacePerformancePanel, useEstimateDay } from "@/components/insights/RacePerformancePanel";
import { usePhysiologyEvidence } from "@/hooks/usePhysiologyEvidence";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type RunningPlan, isRunningPlan } from "@/types/plan";
import { RACE_DISTANCE_MILES, RACE_DISTANCE_LABELS, HALF_MARATHON_MILES } from "@/types/race";
import { formatPace } from "@/utils/pace";
import { weekStart as getWeekStart, parseLocalDate, daysUntil, toLocalIsoDate } from "@/utils/dates";
import { predictSeconds, formatRaceTime, riegelConfidenceLabel } from "@/utils/riegelFit";
import { buildPlanAdherence } from "@/utils/planAdherence";
import {
  readActivityReportReturn,
  rememberActivityReportReturn,
  restoreActivityReportPosition,
} from "@/utils/reporting/activityReportReturn";
import { activityReturnPosition } from "@/utils/reporting/activityWeek";
import {
  hasUnsafePlanMileageMembership,
  insightSessionKey,
  reviewPlanSessions,
  type InsightSession,
} from "@/utils/reporting/planInsightSessions";
import { matchPlanToActual, planWeekIndexFor } from "@/utils/planMatching";
import { resolvePlanStartDate } from "@/utils/planDateEdit";
import { buildActualVsPlannedWeeks } from "@/utils/planActualTable";
import dynamic from "next/dynamic";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
const PredictionTrendChart = dynamic(
  () => import("@/components/charts/PredictionTrendChart").then((m) => m.PredictionTrendChart),
  { ssr: false, loading: () => <ChartSkeleton height={300} /> },
);
import { predictRaceTime, buildPredictionTrend } from "@/utils/racePrediction";
import { buildBestEffortSegments } from "@/utils/bestEffortExtraction";
import { hydrateFastFinishSplits } from "@/services/fastFinishSplits";
type PlanInsightsReturn = {
  raceId: string | null;
  planId: string | null;
  weeks: number[];
  earlierOpen: boolean;
  disclosures: string[];
  filters: typeof defaultFilters;
  quality?: QualityReturn;
  sessionEpoch?: number;
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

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

// A provider generation owns stable refresh callbacks across route remounts.
// Weak keys retain only the retry time, never an owner or workout payload.
const lastRetry = new WeakMap<() => Promise<void>, number>();

export default function PlanInsightsPage() {
  const racePerformanceEnabled = isRacePerformanceDisplayEnabled();
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const uid = user?.uid ?? null;
  const [saved] = useState(() => {
    const entry = readActivityReportReturn<PlanInsightsReturn>("/plan-insights", uid);
    return entry?.scope.sessionEpoch === undefined || entry.scope.sessionEpoch === sessionEpoch ? entry : undefined;
  });
  // Decide before enabling either Plan-only hydration path, including on Back.
  const [quality, setQuality] = useState(!!saved?.scope.quality);
  const [returning, setReturning] = useState(saved?.scope.quality);
  const planDisclosures = useRef(saved?.scope.quality ? saved.scope.disclosures : []);
  const pageActive = usePathname() === "/plan-insights" && !quality;
  const router = useRouter();

  function askCoach(question: string) {
    router.push(`/coach?q=${encodeURIComponent(question)}`);
  }

  // Shared cross-page data now comes from AppDataContext instead of a per-page
  // Promise.all fetch.
  const {
    refreshWorkouts,
    refreshOverrides,
    refreshPlans,
    refreshRaces,
    workouts: rawWorkouts,
    overrides,
    plans: allPlans,
    races,
    maxHr,
    restingHr,
    workoutsLoading,
    checkingWorkoutOverlap,
    workoutsHistoryComplete,
    workoutsFullReconciliationVersion,
    workoutsMutationVersion,
    sourceHasLoaded,
    workoutsResolution,
    overridesResolution,
    plansResolution,
    racesResolution,
    settingsResolution,
  } = useAppData();

  // AppData survives navigation. Retry only failed inputs on a visible
  // return. One delayed attempt covers a failure settling after reconnect.
  // A persistent error must not turn into a polling loop.
  const [manualRetry, setManualRetry] = useState(false);
  const [retryOffline, setRetryOffline] = useState(false);
  const retryFailedSources = useEffectEvent((resume: boolean) => {
    if (document.visibilityState !== "visible" || !navigator.onLine) return;
    const sources = [
      [workoutsResolution, refreshWorkouts],
      [overridesResolution, refreshOverrides],
      [plansResolution, refreshPlans],
      [racesResolution, refreshRaces],
    ] as const;
    let delay = Infinity;
    for (const [resolution, refresh] of sources) {
      if (resolution !== "error") continue;
      const last = lastRetry.get(refresh);
      if (last !== undefined) {
        if (!resume) continue;
        const remaining = WORKOUT_AUTO_REFRESH_INTERVAL_MS - (Date.now() - last);
        if (remaining > 0) {
          delay = Math.min(delay, remaining);
          continue;
        }
      }
      lastRetry.set(refresh, Date.now());
      if (refresh === refreshWorkouts) void refreshWorkouts({ retryFailed: true });
      else void refresh();
    }
    return delay;
  });
  useEffect(() => {
    if (!pageActive) return;
    let trailing: number | undefined;
    function retry(event?: Event) {
      if (event?.type === "pageshow" && !(event as PageTransitionEvent).persisted) return;
      window.clearTimeout(trailing);
      if (navigator.onLine) setRetryOffline(false);
      const delay = retryFailedSources(true);
      if (delay !== undefined && delay < Infinity) trailing = window.setTimeout(retry, delay);
    }
    retry();
    window.addEventListener("online", retry);
    window.addEventListener("pageshow", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.clearTimeout(trailing);
      window.removeEventListener("online", retry);
      window.removeEventListener("pageshow", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [pageActive]);
  useEffect(() => {
    if (!pageActive) return;
    if (workoutsResolution === "success") lastRetry.delete(refreshWorkouts);
    if (overridesResolution === "success") lastRetry.delete(refreshOverrides);
    if (plansResolution === "success") lastRetry.delete(refreshPlans);
    if (racesResolution === "success") lastRetry.delete(refreshRaces);
    if (![workoutsResolution, overridesResolution, plansResolution, racesResolution].includes("error")) return;
    const timer = window.setTimeout(() => retryFailedSources(false), WORKOUT_AUTO_REFRESH_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [pageActive, workoutsResolution, overridesResolution, plansResolution, racesResolution,
    refreshWorkouts, refreshOverrides, refreshPlans, refreshRaces]);

  // Apply overrides and drop excluded workouts — same processing the old
  // per-page fetch did inline before setting local state.
  const workouts = useMemo(() => selectEffectiveWorkouts(rawWorkouts, overrides), [rawWorkouts, overrides]);
  const corrections = useMemo(() => {
    const ids = new Set<string>();
    const revisions = [];
    for (const [id, edit] of Object.entries(overrides)) {
      if (edit.distanceMilesOverride != null || edit.durationSecondsOverride != null || edit.runTypeOverride != null) {
        ids.add(id);
        revisions.push([id, edit.updatedAt]);
      }
    }
    return { ids, version: JSON.stringify(revisions) };
  }, [overrides]);
  const plans = useMemo(() => allPlans.filter(isRunningPlan), [allPlans]);
  // Read-only performance sections handle their own prerequisites. A plan
  // refresh/error must not replace already-usable race and training evidence.
  // A workout retry must not replace an already mounted schedule and its
  // keyboard target with the cold-start skeleton.
  const loading = !manualRetry && (workoutsLoading || (!racePerformanceEnabled && plansResolution === "loading"));
  const performanceInputsAvailable =
    !racePerformanceEnabled || (sourceHasLoaded.workouts && sourceHasLoaded.overrides && sourceHasLoaded.races);
  // Bounded, demand-driven VO₂ max and warm-up-trimmed HR-stream evidence for the experimental hybrid v1.1 estimate. Reads nothing
  // unless the experiment is enabled, this page is active and the performance inputs have loaded; session-scoped and in-memory.
  const physiologyTimeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const physiologyDay = useEstimateDay(false, physiologyTimeZone);
  const physiology = usePhysiologyEvidence({
    enabled: racePerformanceEnabled && pageActive && isPhysiologyHydrationEnabled(),
    uid,
    sessionEpoch,
    isSessionCurrent,
    races,
    workouts: rawWorkouts,
    overrides,
    timeZone: physiologyTimeZone,
    day: physiologyDay,
    ready:
      racePerformanceEnabled && sourceHasLoaded.workouts && sourceHasLoaded.overrides && sourceHasLoaded.races,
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
  const [selectedRaceId, setSelectedRaceId] = useState(saved?.scope.raceId ?? null);
  const [earlierOpen, setEarlierOpen] = useState(saved?.scope.earlierOpen ?? false);
  const [reviewFocus, setReviewFocus] = useState<string | null>(null);
  const [filters, setFilters] = useState(saved?.scope.filters ?? defaultFilters);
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
    if (
      racesResolution === "loading" ||
      (selectedRaceId && sortedRaces.some((race) => race.id === selectedRaceId))
    )
      return;
    if (sortedRaces.length === 0) {
      if (selectedRaceId) setSelectedRaceId(null);
      return;
    }
    const goal = sortedRaces.find((r) => r.isActive);
    setSelectedRaceId((goal ?? sortedRaces[0]).id);
  }, [sortedRaces, selectedRaceId, racesResolution]);

  // Currently-viewed race (replaces the old activeRace useMemo).
  const activeRace = useMemo(() => races.find((r) => r.id === selectedRaceId) ?? null, [races, selectedRaceId]);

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
    workoutsResolution,
    overridesResolution,
    plansResolution,
    racesResolution,
    settingsResolution,
  ].every((status) => status === "success");
  const needsFastFinish =
    !racePerformanceEnabled && hydrationReady && !!raceDistanceMiles && raceDistanceMiles >= HALF_MARATHON_MILES;
  // Invalidate settled results during render when the selection or anchors
  // change, before the next effect can cancel an in-flight hydration.
  const hydrationInputs = useMemo(
    () => ({
      uid,
      runs,
      activeRace,
      activePlan,
      maxHr,
      restingHr,
      needsFastFinish,
    }),
    [uid, runs, activeRace, activePlan, maxHr, restingHr, needsFastFinish],
  );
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
              ? (r.customDistanceMiles ?? 0)
              : (RACE_DISTANCE_MILES[r.raceDistance] ?? 0);
          return { raceDate: r.raceDate, distanceMiles: distance };
        })
        .filter((r) => r.distanceMiles > 0),
    [races],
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
    return buildBestEffortSegments(hydratedRuns ?? runs, new Date(), maxHr, restingHr);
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
      activeRace?.targetPaceSecondsPerMile && activeRace.targetPaceSecondsPerMile > 0 && raceDistanceMiles
        ? activeRace.targetPaceSecondsPerMile * raceDistanceMiles
        : null,
    [activeRace, raceDistanceMiles],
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
  // Reuse only the exact inputs this mounted Plan view already verified.
  // Replacing any input retires the snapshot, even if the IDs still match.
  // Nothing in AppData is promoted to success for writers or other consumers.
  const scope = useMemo(() => ({
    uid, sessionEpoch, todayKey, activeRace, activePlan, rawWorkouts, overrides,
    workoutsFullReconciliationVersion, workoutsMutationVersion,
  }), [uid, sessionEpoch, todayKey, activeRace, activePlan, rawWorkouts, overrides,
    workoutsFullReconciliationVersion, workoutsMutationVersion]);
  const [verified, setVerified] = useState<typeof scope | null>(null);
  const sourcesReady = sourceHasLoaded.workouts && sourceHasLoaded.overrides &&
    workoutsResolution === "success" && overridesResolution === "success";
  const planReady = plansResolution === "success" && racesResolution === "success";
  const eligible = pageActive && !quality && uid && activePlan && activeRace && planReady && workoutsHistoryComplete;
  const retaining = !!eligible && checkingWorkoutOverlap === true && workoutsResolution === "loading" &&
    overridesResolution === "success" && verified === scope;
  const nextVerified = eligible && (sourcesReady || retaining) ? scope : null;
  if (verified !== nextVerified) setVerified(nextVerified);

  const activityReady = (sourcesReady && (quality || planReady)) || retaining;
  const completeHistory = activityReady && workoutsHistoryComplete;
  const scopePending = !quality && !planReady;
  const planFailure = plansResolution === "error" || racesResolution === "error";
  const failed = planFailure || workoutsResolution === "error" || overridesResolution === "error";
  const partial = sourcesReady && !workoutsHistoryComplete;
  const trainingReportNotice = (() => {
    if (retaining) return "Refreshing workouts. Showing the last verified totals.";
    if (scopePending && sourcesReady) {
      return planFailure ? "Plan or race records could not be verified." : "Checking plan and race records…";
    }
    if (completeHistory) return null;
    if (activityReady) {
      return "Actual mileage and period comparisons are unavailable because the loaded workout history is incomplete.";
    }
    if (workoutsResolution === "error" || overridesResolution === "error") {
      return "Actual mileage and comparisons are unavailable because workouts or corrections could not be loaded.";
    }
    return sourceHasLoaded.workouts && sourceHasLoaded.overrides
      ? "Refreshing workout records and corrections. Totals are unavailable until verified."
      : "Waiting for workout records and corrections.";
  })();
  // Without a linked plan, Training Progress can still use confirmed
  // workout history. Its own source labels explain missing plan context.
  const progressNotice = !activePlan && sourcesReady && workoutsHistoryComplete ? null : trainingReportNotice;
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
  // keep its historical "elapsed weeks only" behavior. Future bars use the schedule alone.
  const adherence = useMemo(() => {
    if (!activePlan) return null;
    return buildPlanAdherence(activePlan, reportRuns, {
      maxHr,
      restingHr,
      throughDate: getWeekStart(new Date()),
    });
  }, [activePlan, reportRuns, maxHr, restingHr]);

  // ── Actual vs Planned table (collapsible week groups) ──────────────────────
  // In-memory derivation only — buildActualVsPlannedWeeks reuses the canonical
  // matchPlanToActual / statusForRunEntry engine. No Firestore writes. All hooks
  // here precede the `loading` early return (React error #310).
  const reportMatches = useMemo(
    () => (activePlan ? matchPlanToActual(activePlan, reportRuns) : null),
    [activePlan, reportRuns],
  );
  const actualVsPlannedWeeks = useMemo(() => {
    if (!activePlan || !reportMatches) return [];
    return buildActualVsPlannedWeeks(activePlan, reportRuns, today, raceDateCutoff, reportMatches);
  }, [activePlan, reportRuns, today, raceDateCutoff, reportMatches]);

  const sessions = useMemo(
    () => reviewPlanSessions(actualVsPlannedWeeks, today, raceDateCutoff, completeHistory),
    [actualVsPlannedWeeks, today, raceDateCutoff, completeHistory],
  );
  const hasUnsafeMileage = useMemo(
    () =>
      activePlan !== null &&
      reportMatches !== null &&
      activityReady &&
      (!!adherence?.ambiguousMembership ||
        hasUnsafePlanMileageMembership(activePlan, reportRuns, actualVsPlannedWeeks, reportMatches, raceDateCutoff)),
    [activePlan, activityReady, reportRuns, actualVsPlannedWeeks, reportMatches, adherence, raceDateCutoff],
  );
  const canReportMileage = completeHistory && planReady && !hasUnsafeMileage;
  // Default-expanded week: the current plan week (same date math as
  // the progress report), falling back to the most-recent week when the plan is
  // finished or hasn't started.
  const defaultExpandedWeekIndex = useMemo<number | null>(() => {
    if (!activePlan || actualVsPlannedWeeks.length === 0) return null;
    const wi = planWeekIndexFor(activePlan.startDate, getWeekStart(new Date()));
    if (
      wi >= 0 &&
      wi < actualVsPlannedWeeks.length &&
      (!raceDateCutoff || actualVsPlannedWeeks[wi].start <= raceDateCutoff)
    )
      return wi;
    return (
      actualVsPlannedWeeks.findLast((w) => !raceDateCutoff || w.start <= raceDateCutoff) ??
      actualVsPlannedWeeks.at(-1)!
    ).weekIndex;
  }, [activePlan, actualVsPlannedWeeks, raceDateCutoff]);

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
    if (
      !saved ||
      saved.scope.quality ||
      restored.current ||
      loading ||
      racesResolution === "loading" ||
      plansResolution === "loading" ||
      workoutsResolution === "loading" ||
      overridesResolution === "loading"
    )
      return;
    if (activePlan && seededExpandedPlanId.current !== activePlan.id && defaultExpandedWeekIndex !== null) return;
    restored.current = true;
    document.querySelectorAll<HTMLDetailsElement>("details[data-disclosure]").forEach((el) => {
      if (saved.scope.disclosures?.includes(el.dataset.disclosure!)) el.open = true;
    });
    restoreActivityReportPosition(saved.position, heading.current);
  }, [
    saved,
    loading,
    racesResolution,
    plansResolution,
    workoutsResolution,
    overridesResolution,
    activePlan,
    defaultExpandedWeekIndex,
  ]);

  useEffect(() => {
    if (!reviewFocus) return;
    restoreActivityReportPosition({ ...activityReturnPosition(), focusKey: reviewFocus }, heading.current);
  }, [reviewFocus, expandedWeeks]);

  function openReviewSession(session: InsightSession) {
    setExpandedWeeks((previous) => new Set(previous).add(session.weekIndex));
    setReviewFocus(insightSessionKey(session.weekIndex, session.row));
  }

  function openWeek(index: number) {
    setExpandedWeeks((previous) => new Set(previous).add(index));
    setReviewFocus("week-" + index);
  }

  function openDisclosures() {
    return Array.from(document.querySelectorAll<HTMLDetailsElement>("details[open][data-disclosure]"),
      d => d.dataset.disclosure!);
  }

  useEffect(() => {
    if (quality || loading || plansResolution === "loading" || racesResolution === "loading") return;
    document.querySelectorAll<HTMLDetailsElement>("details[data-disclosure]").forEach(el => {
      if (planDisclosures.current.includes(el.dataset.disclosure!)) el.open = true;
    });
    planDisclosures.current = [];
  }, [quality, loading, plansResolution, racesResolution]);

  function changeView(next: boolean) {
    if (next === quality) return;
    if (next) planDisclosures.current = openDisclosures();
    setReturning(undefined);
    setQuality(next);
  }

  function rememberRecording(focusKey: string, state?: QualityReturn, panel?: HTMLElement | null) {
    if (!isSessionCurrent(sessionEpoch)) return;
    rememberActivityReportReturn<PlanInsightsReturn>(
      uid,
      {
        raceId: selectedRaceId,
        planId: activePlan?.id ?? null,
        weeks: [...expandedWeeks],
        earlierOpen,
        filters,
        disclosures: state ? planDisclosures.current : openDisclosures(),
        quality: state,
        sessionEpoch,
      },
      focusKey,
      panel,
    );
  }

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
    // Nothing to resolve until a plan has loaded.
    if (!activePlan) return null;
    console.warn("Plan Insights: could not resolve plan start date, falling back to 30-day window");
    return null;
  }, [activePlan]);

  const trendCutoffMs = planStartDate ? planStartDate.getTime() : Date.now() - 30 * 24 * 60 * 60 * 1000;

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
          : ((r.startDate as { toMillis?: () => number })?.toMillis?.() ?? 0);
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

  const planStartMs = activePlan ? parseLocalDate(activePlan.startDate).getTime() : 0;

  const planPeriodRuns = planStartMs > 0 ? runs.filter((r) => toMs(r.startDate) >= planStartMs) : runs;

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
    return formatPace(pace) + " /mi";
  }

  function avgHRStr(bucket: HealthWorkout[]): string {
    const vals = bucket
      .map((r) => r.avgHeartRate)
      .filter((v): v is number => v !== null && v !== undefined && v > 0 && isFinite(v));
    if (vals.length === 0) return "—";
    return `${Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)} bpm`;
  }

  const buckets = distanceBands(planPeriodRuns);
  const runTypePace = buckets.map(avgPaceStr);
  const runTypeHR = buckets.map(avgHRStr);
  if (loading) {
    return <PlanInsightsSkeleton />;
  }

  const currentWeek = activePlan ? actualVsPlannedWeeks[planWeekIndexFor(activePlan.startDate, today)] : undefined;
  const assigned = new Set(
    actualVsPlannedWeeks.flatMap((w) => w.rows.flatMap((r) => (r.workoutId ? [r.workoutId] : []))),
  );
  const purposes = purposeMap(activePlan, actualVsPlannedWeeks);
  const end = raceDateCutoff && raceDateCutoff < today ? raceDateCutoff : today;
  const through = " · through " + shortDate(end) + ", " + end.getFullYear();
  const summaryScope = activePlan && {
    plan: activePlan,
    weeks: actualVsPlannedWeeks,
    today,
    cutoff: raceDateCutoff,
    canReportMileage,
    completeHistory,
    activityReady,
    remember: rememberRecording,
  };
  const series = adherence
    ? mileageSeries(actualVsPlannedWeeks, adherence, today, raceDateCutoff, canReportMileage)
    : [];
  const last = actualVsPlannedWeeks.at(-1);
  const intensityRecords = workouts.filter(
    (w) =>
      w.startDate.getTime() >= planStartMs &&
      w.startDate.getTime() <= Date.now() &&
      (!raceDateCutoff || w.startDate < raceDateCutoff) &&
      last &&
      toLocalIsoDate(w.startDate) <= toLocalIsoDate(last.end),
  );
  const legacy =
    completeHistory && raceFit && raceDistanceMiles
      ? {
          seconds: predictSeconds(raceFit, raceDistanceMiles),
          confidence: riegelConfidenceLabel(raceFit),
          count: raceFit.n,
          r2: raceFit.r2,
        }
      : null;
  const trend = predictionTrend.filter(
    (_, i) => !raceDateCutoff || actualVsPlannedWeeks[i]?.end <= raceDateCutoff,
  );
  const label = activeRace ? (RACE_DISTANCE_LABELS[activeRace.raceDistance] ?? activeRace.raceDistance) : "Race";

  const linked = sourceHasLoaded.plans && activeRace && summaryScope;
  const retryControl = !manualRetry && (failed || partial) && (
    <div className="my-3 flex flex-wrap items-center gap-3 text-sm">
      {retryOffline && <p role="status">You’re offline. Reconnect to retry.</p>}
      <button type="button" className="rounded-xl border border-border bg-card px-4 py-3 font-semibold text-primary"
        onClick={() => {
          if (!pageActive || !uid || !isSessionCurrent(sessionEpoch)) return;
          if (!navigator.onLine) {
            setRetryOffline(true);
            return;
          }
          setRetryOffline(false);
          (document.getElementById("actuals-heading") ?? heading.current)?.focus({ preventScroll: true });
          setManualRetry(true);
          const reads = [];
          if (workoutsResolution === "error" || partial) reads.push(refreshWorkouts());
          if (overridesResolution === "error") reads.push(refreshOverrides());
          if (plansResolution === "error") reads.push(refreshPlans());
          if (racesResolution === "error") reads.push(refreshRaces());
          void Promise.allSettled(reads).then(() => setManualRetry(false));
        }}>Retry actuals</button>
    </div>
  );
  const training = performanceInputsAvailable && completeHistory && activeRace;
  const sections = [
    ...(activeRace ? ["overview"] : []),
    ...(linked
      ? ["plan-progress", ...(series.length ? ["weekly-mileage"] : []), "sessions-to-review", "actual-planned"]
      : []),
    ...(training
      ? ["run-types", "trends", ...(activePlan && settingsResolution === "success" ? ["intensity"] : [])]
      : []),
    ...(racePerformanceEnabled || activeRace ? ["prediction-evidence"] : []),
  ];

  function renderReport(models?: PlanEstimates) {
    return (
      <div className="space-y-4">
        <section id="overview" className={activeRace ? styles.card : undefined}>
          {activeRace && (
            <Overview
              race={activeRace}
              label={label}
              distance={raceDistanceMiles}
              goal={goalSeconds}
              models={models}
              legacy={legacy}
              remember={rememberRecording}
              recording={
                activeRace.actualRunId && reportRunsById.has(activeRace.actualRunId)
                  ? activeRace.actualRunId
                  : undefined
              }
            />
          )}
          <div className={styles.line}>
            {models && activeRace && (
              <p>
                {isPastRace ? "Independent current estimates" : "Training Web · experimental estimates"} ·{" "}
                {models.calculated}
                {models.current?.dataThrough && " · runs through " + models.current.dataThrough}
              </p>
            )}
            {models ? models.actions : <PlanPerformanceActions />}
          </div>
        </section>
        <div key={selectedRaceId} className="space-y-4">
          {plansResolution === "error" && <p role="alert">Plans could not be loaded.</p>}
          {trainingReportNotice && !activePlan && <p role="status">{trainingReportNotice}</p>}
          {sourceHasLoaded.plans && activeRace && !activePlan && (
            <p className={styles.card}>
              No training plan linked to this race.{" "}
              <Link
                href={"/races#race-" + encodeURIComponent(activeRace.id)}
                prefetch={false}
                data-activity-return="link-plan"
                onNavigate={() => rememberRecording("link-plan")}
              >
                Review race and plan
              </Link>
            </p>
          )}
          {linked && (
            <section className="space-y-4" aria-label="Linked plan report">
              <PlanProgress
                {...summaryScope}
                week={currentWeek}
                series={series}
                runs={reportRuns}
                onWeek={openWeek}
              >
                {trainingReportNotice && <p role="status">{trainingReportNotice}</p>}
                {hasUnsafeMileage && (
                  <p role="status">
                    Actual mileage totals are unavailable because workout assignments across plan weeks need
                    review.
                  </p>
                )}
              </PlanProgress>
              <SessionsToReview
                plan={summaryScope.plan}
                current={currentWeek}
                cutoff={raceDateCutoff}
                today={today}
                review={sessions}
                completeHistory={completeHistory}
                activityReady={activityReady}
                earlierOpen={earlierOpen}
                onToggleEarlier={setEarlierOpen}
                onSelect={openReviewSession}
              />
              <ActualTable
                {...summaryScope}
                retry={retryControl}
                notice={trainingReportNotice ?? (hasUnsafeMileage ? "Workout assignments across plan weeks need review." : null)}
                expanded={expandedWeeks}
                toggle={toggleWeek}
                byId={reportRunsById}
              />
            </section>
          )}
          {training && (
            <>
              <RunTypes
                anchors={settingsResolution === "success" ? { maxHr, restingHr } : undefined}
                range={(activePlan ? "Since plan start" : "Available history") + through}
                buckets={buckets}
                pace={runTypePace}
                hr={runTypeHR}
                purposes={purposes}
                all={planPeriodRuns}
                remember={rememberRecording}
              >
                <button
                  onClick={() =>
                    askCoach(
                      "Looking at my performance across short, medium, " +
                        "and long runs — what does the training load and pace " +
                        "data suggest about where I should focus my training?",
                    )
                  }
                  className="text-xs text-primary hover:underline flex items-center gap-1 mt-2"
                >
                  <BotMessageSquare className="w-3 h-3" />
                  Ask about my run performance
                </button>
              </RunTypes>
              <Trends
                runs={trendRuns}
                range={trendLabel + through}
                remember={rememberRecording}
                longRuns={distanceBands(trendRuns)[2]}
                schedule={linked ? { ...linked, onSelect: openReviewSession } : undefined}
              />
              {!models && (
                <details className={styles.card} data-disclosure="readiness">
                  <summary>Legacy readiness · recent training</summary>
                  <SectionHeader icon={Shield} title={`${label} Readiness`} />

                  <div className="@container bg-card rounded-2xl border border-border p-4 sm:p-6">
                    {/* Overall badge */}
                    <div className="flex flex-wrap items-center gap-3 mb-5">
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
                      <p className="min-w-[min(100%,12rem)] flex-1 text-sm text-textSecondary [overflow-wrap:break-word]">{overallReadiness.detail}</p>
                    </div>

                    {/* 2x2 indicator grid */}
                    {readinessIndicators.length > 0 ? (
                      <div className="grid grid-cols-1 gap-3 @min-[22rem]:grid-cols-2 [overflow-wrap:break-word]">
                        {readinessIndicators.map((indicator) => (
                          <div key={indicator.title} className="bg-surface rounded-xl border border-border p-4">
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
                      onClick={() =>
                        askCoach(
                          "What does my current readiness signal suggest? " +
                            "How should I adjust my training given my long run " +
                            "distance, volume, and pace readiness?",
                        )
                      }
                      className="text-xs text-primary hover:underline flex items-center gap-1 mt-2"
                    >
                      <BotMessageSquare className="w-3 h-3" />
                      Ask about my readiness
                    </button>
                  </div>
                </details>
              )}
              {activePlan && settingsResolution === "success" && (
                <Intensity
                  records={intensityRecords}
                  matched={assigned}
                  maxHr={maxHr}
                  restingHr={restingHr}
                  filters={filters}
                  setFilters={setFilters}
                  remember={rememberRecording}
                />
              )}
            </>
          )}
          {models ? (
            <section id="prediction-evidence" className={styles.card}>
              <h2>Race prediction evidence</h2>
              <p>
                Training Web · {models.calculated} ·{" "}
                {isPastRace
                  ? "Today’s half-marathon estimates and recent training are independent of this historical report."
                  : "Current capability and the future forecast use different assumptions."}
              </p>
              <details data-disclosure="models" open={!activeRace || !performanceInputsAvailable}>
                <summary>Estimates, training context &amp; race history</summary>
                <div className={styles.evidence}>{models.evidence}</div>
              </details>
            </section>
          ) : (
            activeRace && (
              <section className={styles.card} id="prediction-evidence">
                <h2>Race prediction development</h2>
                <p>
                  Legacy Riegel · weekly estimates recomputed from recorded efforts. The dashed line marks the goal
                  when set.
                </p>
                {completeHistory && trend.filter((p) => p.predictedSeconds != null).length >= 2 ? (
                  <>
                    <PredictionTrendChart data={trend} />
                    <details>
                      <summary>Weekly estimates and goal</summary>
                      {trend.map((p, i) => (
                        <p key={p.weekNumber}>
                          {p.label} · {actualVsPlannedWeeks[i]?.dateRangeLabel} ·{" "}
                          {p.predictedSeconds != null ? formatRaceTime(p.predictedSeconds) : "—"} · Goal{" "}
                          {p.goalSeconds != null ? formatRaceTime(p.goalSeconds) : "—"}
                        </p>
                      ))}
                    </details>
                  </>
                ) : (
                  <p>Two qualified weekly estimates are needed for a trend.</p>
                )}
              </section>
            )
          )}
        </div>
      </div>
    );
  }
  return (
    <div className={styles.report}>
      <header className={styles.line}>
        <h1
          id="plan-top"
          ref={heading}
          tabIndex={-1}
          className="shrink-0 text-2xl font-bold tracking-tight sm:text-[1.8125rem]"
        >
          Plan Insights
        </h1>
        <div role="group" aria-label="Plan Insights view" className={styles.viewSwitch + " inline-flex max-w-full rounded-xl border border-border bg-surface p-1"}>
          {["Plan", "Training quality"].map((name, i) => {
            const selected = quality === (i === 1);
            return <button key={name} type="button" aria-pressed={selected}
              onClick={() => changeView(i === 1)}
              className={"rounded-lg px-3 py-2.5 text-sm font-semibold " +
                (selected ? "bg-card text-primary shadow-sm" : "text-textSecondary")}>
              {name}
            </button>;
          })}
        </div>
      </header>
      {!quality && !linked && retryControl}
      {quality ? (
        activityReady && sourceHasLoaded.settings && settingsResolution === "success"
          ? <TrainingQualityReport workouts={workouts} maxHr={maxHr} restingHr={restingHr} complete={completeHistory}
              historyVersion={JSON.stringify([uid, sessionEpoch, workoutsFullReconciliationVersion, workoutsMutationVersion, corrections.version])}
              correctedIds={corrections.ids} remember={rememberRecording} saved={returning} position={saved?.position}
              onReturnHandled={() => setReturning(undefined)} />
          : <p role="status">{[workoutsResolution, overridesResolution, settingsResolution].includes("error")
              ? "Training quality needs workout history, corrections and heart rate settings. Check the connection and reload."
              : "Loading workout history, corrections and heart rate settings…"}</p>
      ) : (<>
        <div className={styles.controls + " mb-4"}>
          <button
            onClick={() =>
              askCoach(
                "Analyze my training plan adherence and progress. " +
                  "Am I on track for my race goal? What should I " +
                  "focus on in the coming weeks?",
              )
            }
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary/10 text-primary text-sm font-semibold hover:bg-primary/20 transition-colors"
          >
            <BotMessageSquare className="w-4 h-4" />
            Ask AI Coach
          </button>
          {sourceHasLoaded.races && sortedRaces.length > 0 && (
            <label>
              <span className="sr-only">Race</span>
              <select
                id="race-picker"
                value={selectedRaceId ?? ""}
                onChange={(e) => {
                  restored.current = true;
                  seededExpandedPlanId.current = null;
                  setReviewFocus(null);
                  setEarlierOpen(false);
                  setFilters(defaultFilters);
                  setSelectedRaceId(e.target.value);
                }}
              >
                {sortedRaces.map((r) => (
                  <option key={r.id} value={r.id}>
                    {parseLocalDate(r.raceDate).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                    {" · "}
                    {r.name}
                    {r.isActive ? " ★" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {sections.length > 1 && <JumpToSection sections={sections} />}
        </div>
      {!sourceHasLoaded.races ? (
        <p role={racesResolution === "error" ? "alert" : "status"}>
          {racesResolution === "error"
            ? "Race records could not be loaded."
            : "Loading race records…"}
        </p>
      ) : (
        !sortedRaces.length && (
          <p className={styles.card}>
            No races yet.{" "}
            <Link href="/races" prefetch={false}>
              Add a race
            </Link>
          </p>
        )
      )}
      {racePerformanceEnabled ? (
        <RacePerformancePanel
          renderPlan={renderReport}
          renderActions={(estimateDetails) => <PlanPerformanceActions estimateDetails={estimateDetails} />}
          physiology={physiology}
          races={races}
          workouts={rawWorkouts}
          overrides={overrides}
          plan={activePlan}
          selectedRace={activeRace}
          trainingReportNotice={progressNotice}
          unsafePlanMileage={hasUnsafeMileage}
          sources={{
            workouts: { hasLoaded: sourceHasLoaded.workouts, resolution: workoutsResolution },
            overrides: { hasLoaded: sourceHasLoaded.overrides, resolution: overridesResolution },
            races: { hasLoaded: sourceHasLoaded.races, resolution: racesResolution },
            plans: { hasLoaded: sourceHasLoaded.plans, resolution: plansResolution },
          }}
        />
      ) : (
        renderReport()
      )}
      {sections.length > 1 && (
        <button className={styles.back} type="button" onClick={() => focusSection("plan-top")}>
          Back to top ↑
        </button>
      )}
      </>)}
    </div>
  );
}
