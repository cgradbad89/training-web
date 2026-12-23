"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback, useLayoutEffect } from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ArrowLeft, Pencil, RotateCcw } from "lucide-react";

import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { MileSplitsTable } from "@/components/MileSplitsTable";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import { ZoneBreakdown } from "@/components/ZoneBreakdown";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ManualActivityModal } from "@/components/manualActivity/ManualActivityModal";
import { ManualSourceBadge } from "@/components/manualActivity/ManualSourceBadge";
import {hrTimedSamplesFromStream} from "@/utils/hrTarget";
import {computeAllPRs,buildPRBadgeMap} from "@/utils/prComputation";
import { standingWorkoutWrites } from "@/services/workoutAuthorityMode";
import { garminSettledDetail } from "@/services/garminSyncClient";
import { routineEnabled } from "@/services/routineRuns";
import { GuardedManualDelete } from "@/components/manualActivity/GuardedManualDelete";
import { guardedManualActivity, useManualActivityActions } from "@/hooks/useManualActivityActions";
import { StatBlock } from "@/components/ui/StatBlock";
import { MetricBadge } from "@/components/ui/MetricBadge";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { RunDetailTabs } from "@/components/runs/RunDetailTabs";
import { EfficiencyScoreBadge } from "@/components/runs/EfficiencyScoreBadge";
import { WeatherTile } from "@/components/runs/WeatherTile";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { RoutePerformanceSection } from "@/components/runs/RoutePerformanceSection";
import { RunImpactSection } from "@/components/runs/RunImpactSection";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import {
  buildEfficiencyBaseline,
  computeEfficiencyScore,
} from "@/utils/efficiencyScore";
import {
  backfillRouteClusterIds,
  checkBestEffortsRouteGrowth,
  computeAndStoreBestEfforts,
  hasAttemptedBestEfforts,
  fetchHealthWorkout,
  fetchHealthWorkoutsInRange,
  fetchWorkoutsByRouteCluster,
  saveRouteClusterId,
  saveRunDetailCaches,
  saveWeatherForWorkoutIfAbsent,
  type RunDetailCacheWrites,
} from "@/services/healthWorkouts";
import { assessBestEffortsCache, BEST_EFFORTS_VERIFICATION } from "@/utils/bestEfforts";
import { type RoutePoint } from "@/services/routes";
import { evictRoute, getRoutePoints, isRouteCached } from "@/utils/routeCache";
import { hydrateFastFinishSplits } from "@/services/fastFinishSplits";
import { fetchUserSettings } from "@/services/userSettings";
import { fetchRaces } from "@/services/races";
import { saveManualAssignments } from "@/services/shoes";
import { useShoeData } from "@/contexts/ShoeDataContext";
import {
  fetchOverride,
  saveOverrideFields,
  resetOverrideFields,
  excludeWorkout,
  restoreWorkout,
} from "@/services/workoutOverrides";
import {
  type HealthWorkout,
} from "@/types/healthWorkout";
import {
  type WorkoutOverride,
  type WorkoutOverrideFields,
  applyOverride,
  withPersistedOverride,
} from "@/types/workoutOverride";
import { formatPace, formatDuration } from "@/utils/pace";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import {
  buildRunPlanMatchMap,
  buildRunTitleMap,
  findActiveRunningPlan,
} from "@/utils/runPlanTitle";
import {
  isTimeAboveCapEligible,
  percentTimeAbove,
  resolveHrTarget,
} from "@/utils/hrTarget";
import { useHrTimedSamples } from "@/hooks/useHrTimedSamples";
import { HrTargetCard } from "@/components/runs/HrTargetCard";
import { fetchPlans } from "@/services/plans";
import { type RunningPlan } from "@/types/plan";
import {
  distanceBucket,
  driftLevel,
} from "@/utils/metrics";
import {
  computeMileSplits,
  MIN_ROUTE_COVERAGE,
  routeDistanceCoverage,
  type MileSplit,
} from "@/utils/mileSplits";
import {
  expectedRoutePointCount,
  parentRouteCachesStale,
  routeReadIncomplete,
} from "@/utils/routeCacheFreshness";
import {
  computeRunGap,
  selectGapDisplay,
  type RunGap,
} from "@/utils/gradeAdjustedPace";
import {
  deriveEffectiveHasRoute,
  isRoutePresent,
  isRouteSyncing,
} from "@/utils/routeAvailability";
import {
  resolveMaxHr,
  resolveRestingHr,
} from "@/utils/trainingLoad";
import {
  deriveRouteClusterId,
  isNolocClusterId,
} from "@/utils/routeClusterId";
import {
  computeOverlayChartCache,
  gapByPointFromPerPoint,
} from "@/utils/overlayChartCache";
import {
  splitsFromCachedDocs,
  cachedGapPerMile,
  mileSplitCacheWrites,
} from "@/utils/mileSplitDocs";
import { simplifyPolyline } from "@/utils/simplifyPolyline";
import {
  computeZoneBreakdown,
  zoneBreakdownMatchesHrModel,
} from "@/utils/zoneBreakdown";
import { type HrZoneAnchors } from "@/utils/zones";
import { routeCachesComplete } from "@/utils/runDetailCacheGate";
import {
  computeRoutePerformance,
  toMatchedRunSummaries,
} from "@/utils/routePerformance";
import {
  computeRunImpact,
  computeCtlImpact,
  computeCtlImpactFromCache,
  type CtlImpact,
} from "@/utils/runImpact";
import {
  recentImpactWindowStart,
  ctlSeedWindowStart,
  planTitleWindow,
} from "@/utils/runDetailQueryWindows";
import {
  aggregateWorkoutInputRevision,
  isCtlAggregateCurrent,
  reviveStoredAggregatedStats,
} from "@/utils/aggregatedStats";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import { type Race, RACE_DISTANCE_MILES } from "@/types/race";
import { type UserSettings } from "@/types/userSettings";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  getMileSplits,
  saveMileSplitCache,
  type MileSplitDoc,
} from "@/utils/mileSplitsCache";
import { fetchWeatherForRun } from "@/lib/weather";
import {
  claimWeatherWork,
  isUsableStartCoordinate,
  releaseWeatherWork,
} from "@/utils/weatherBackfill";
import { requiresPublishedDetail, workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { isRacePerformanceDisplayEnabled, isExperimentalHrEnhancedEstimateEnabled } from "@/lib/racePerformanceGate";
import { useCurrentHalfRunImpact } from "@/hooks/useCurrentHalfRunImpact";
import { useHrEnhancedRunImpact } from "@/hooks/useHrEnhancedRunImpact";

const RunMap = dynamic(() => import("@/components/RunMap"), { ssr: false });

// Recharts-backed charts are lazy-loaded (client-only) so the run-detail route
// ships less JS up front; a ChartSkeleton holds each chart's space while the
// chunk streams in. Props/behavior/colors unchanged.
const MileSplitCharts = dynamic(
  () => import("@/components/MileSplitCharts").then((m) => m.MileSplitCharts),
  { ssr: false, loading: () => <ChartSkeleton height={300} /> },
);
const RunOverlayChart = dynamic(
  () => import("@/components/RunOverlayChart").then((m) => m.RunOverlayChart),
  { ssr: false, loading: () => <ChartSkeleton height={320} /> },
);

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Douglas–Peucker tolerance (metres) for the cached map path. 3 m keeps every
 * turn visually intact while collapsing dense straight-line runs of GPS points.
 * TUNABLE — product owner may adjust after a visual review of routed runs.
 */
const SIMPLIFY_TOLERANCE_METERS = 3;

function getDriftBadgeLevel(
  workout: HealthWorkout
): "good" | "ok" | "high" | "neutral" {
  if (workout.hrDriftPct == null) return "neutral";
  return driftLevel(
    workout.hrDriftPct,
    distanceBucket(workout.distanceMiles)
  );
}

function parseDuration(s: string): number | null {
  const parts = s.split(":").map(Number);
  if (parts.some(isNaN)) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function RunDetailPage() {
  const params = useParams();
  const router = useRouter();
  const pathname = usePathname();
  const workoutId = params.id as string;
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const uid = user?.uid ?? null;
  const garminUser = useRef(user);
  garminUser.current = user;
  // A router may retain a previous page. Its effects own work only while this
  // exact detail route and authenticated session are current.
  const pageActive = pathname === `/runs/${workoutId}`;
  const isCurrentPage = useCallback(
    () => pageActive && isSessionCurrent(sessionEpoch),
    [pageActive, sessionEpoch, isSessionCurrent]
  );
  // Shared, already-fetched workouts (AppDataContext one-time fetch) — used ONLY
  // to build the efficiency baselines below. No new Firestore read.
  const {
    workouts: sharedWorkouts,
    overrides: sharedOverrides,
    workoutsResolution,
    overridesResolution,
    workoutsHistoryComplete,
    sourceHasLoaded,
    patchOverrides,
  } = useAppData();
  const sharedParent = sharedWorkouts.find((candidate) => candidate.workoutId === workoutId);
  const sharedPublicationBasis = sharedParent && workoutPublicationBasis(sharedParent);
  const effectiveSharedWorkouts = useMemo(
    () => selectEffectiveWorkouts(sharedWorkouts, sharedOverrides),
    [sharedWorkouts, sharedOverrides]
  );

  const { remove: removeManualActivity } = useManualActivityActions();
  const [isEditingManual, setIsEditingManual] = useState(false);
  const [showManualDeleteConfirm, setShowManualDeleteConfirm] = useState(false);
  const [deletingManual, setDeletingManual] = useState(false);
  const [manualDeleteError, setManualDeleteError] = useState<string | null>(null);
  const [workout, setWorkout] = useState<HealthWorkout | null>(null);
  const [mapOpenFor, setMapOpenFor] = useState<string | null>(null);
  const [routePoints, setRoutePoints] = useState<RoutePoint[]>([]);
  const { shoes, assignments } = useShoeData();
  const [initialOverride, setOverride] = useState<WorkoutOverride | null>(null);
  const override = overridesResolution === "success" || sourceHasLoaded?.overrides
    ? sharedOverrides[workoutId] ?? null
    : initialOverride;
  const [perMileHR, setPerMileHR] = useState<Record<number, number>>({});
  // Raw mileSplits subcollection docs (null until read) and the splits rebuilt
  // from them when the cache is complete (null = cache miss → compute from
  // route points and write back). basisMiles records the authoritative
  // distance the cached splits were computed against, so an in-session
  // distance edit falls back to a fresh computation.
  const [mileSplitDocs, setMileSplitDocs] = useState<MileSplitDoc[] | null>(
    null
  );
  const [cachedSplits, setCachedSplits] = useState<{
    splits: MileSplit[];
    basisMiles: number;
  } | null>(null);
  const [userSettings, setUserSettings] = useState<UserSettings | null>();
  const [loading, setLoading] = useState(true);
  const [routeLoading, setRouteLoading] = useState(true);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [activeRunningPlan, setActiveRunningPlan] = useState<RunningPlan | null>();

  // Route Performance + Run Impact data — loaded in a SEPARATE, non-blocking
  // effect so the core run view never waits on the all-workouts query.
  const [allWorkoutsRaw, setAllWorkoutsRaw] = useState<HealthWorkout[] | null>(
    null
  );
  const allOverrides = overridesResolution === "success" ? sharedOverrides : null;
  const [races, setRaces] = useState<Race[]>([]);
  // Plan-title mapping data source: a narrow ±2-day window around the VIEWED
  // run's date (not today), so this run gets the same plan-entry label the Runs
  // list shows even when it falls outside the account's most recent workouts.
  const [planWindowWorkouts, setPlanWindowWorkouts] = useState<
    HealthWorkout[] | null
  >(null);
  // Route Performance data source: the runs sharing this run's deterministic
  // routeClusterId (narrow where-query — replaces the geographic clustering
  // over the all-workouts scan). clusterBackfillDone gates the query so the
  // one-time lazy ID backfill lands before membership is read.
  const [clusterRuns, setClusterRuns] = useState<HealthWorkout[] | null>(null);
  const [clusterBackfillDone, setClusterBackfillDone] = useState(false);
  // Insights run set with fast-finish `mileSplits` hydrated (route-derived pace +
  // per-mile HR). Null until the async hydration resolves; the impact tile falls
  // back to the full-run-only prediction meanwhile.
  const [hydratedInsightsRuns, setHydratedInsightsRuns] = useState<
    HealthWorkout[] | null
  >(null);

  // Edit panel state
  const [isEditing, setIsEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const editBasis = useRef<{ distance: string; duration: string; type: string } | null>(null);
  const [formDistance, setFormDistance] = useState("");
  const [formDuration, setFormDuration] = useState("");
  const [formRunType, setFormRunType] = useState("");
  const [selectedShoeId, setSelectedShoeId] = useState<string | null>(null);

  // Exclude state
  const [excluding, setExcluding] = useState(false);
  const [showExcludeConfirm, setShowExcludeConfirm] = useState(false);

  // Unsaved-changes warning for the edit form
  const editFormDirty = isEditing && (
    formDistance !== "" ||
    formDuration !== "" ||
    formRunType !== "" ||
    selectedShoeId !== (assignments[workoutId] ?? null)
  );
  useUnsavedChanges(editFormDirty);

  // Compute mile splits unconditionally (before early returns) to satisfy Rules of Hooks
  const displayWorkoutForSplits = workout ? applyOverride(workout, override) : null;

  // Resolved HR anchors (same source Training Load uses). Declared before the
  // efficiency memo below, which reads them.
  const resolvedMaxHR = resolveMaxHr(userSettings);
  const resolvedRestingHR = resolveRestingHr(userSettings);

  // Efficiency score for THIS run vs the runner's own baseline, anchored to the
  // viewed run's OWN date (a trailing 60-day window ending strictly before it,
  // self-excluded) so the score is stable regardless of newer runs. Baseline
  // runs come from the shared AppDataContext set (no new read); HR anchors from
  // the same resolved settings used for Training Load.
  const runEfficiency = useMemo(() => {
    if (!displayWorkoutForSplits) return null;
    const runWorkouts = effectiveSharedWorkouts.filter(
      (w) => w.isRunLike && w.workoutId !== displayWorkoutForSplits.workoutId
    );
    const baseline = buildEfficiencyBaseline(
      runWorkouts,
      displayWorkoutForSplits.startDate,
      resolvedRestingHR,
      resolvedMaxHR
    );
    const result = computeEfficiencyScore({
      avgPaceSecPerMile: displayWorkoutForSplits.avgPaceSecPerMile ?? 0,
      avgHeartRate: displayWorkoutForSplits.avgHeartRate ?? 0,
      cadenceSPM: displayWorkoutForSplits.cadenceSPM ?? null,
      restingHr: resolvedRestingHR,
      maxHr: resolvedMaxHR,
      baseline,
    });
    return { result, baselineRunCount: baseline.runCount };
  }, [effectiveSharedWorkouts, displayWorkoutForSplits, resolvedMaxHR, resolvedRestingHR]);
  const mileSplits = useMemo<MileSplit[]>(
    () => {
      // Cached path: splits persisted on the mileSplits subcollection are used
      // verbatim when their distance basis still matches (an in-session
      // distance edit invalidates them and falls through to the fresh
      // computation below).
      if (
        cachedSplits &&
        displayWorkoutForSplits &&
        Math.abs(cachedSplits.basisMiles - displayWorkoutForSplits.distanceMiles) <=
          0.005
      ) {
        return cachedSplits.splits;
      }
      if (routePoints.length < 2 || !displayWorkoutForSplits) return [];
      const computed = computeMileSplits(
        routePoints,
        displayWorkoutForSplits.avgHeartRate,
        displayWorkoutForSplits.distanceMiles
      );
      // Merge in per-mile HR from iOS-synced subcollection
      return computed.map((split) => ({
        ...split,
        avgBpm: perMileHR[split.mile] ?? undefined,
      }));
    },
    [cachedSplits, routePoints, displayWorkoutForSplits, perMileHR]
  );

  // Compute grade-adjusted pace once from the already-fetched route points.
  // (No new Firestore read.) Kept before any early return per Rules of Hooks.
  const runGap = useMemo<RunGap>(
    () => {
      if (routePoints.length < 2 || !displayWorkoutForSplits) {
        return {
          runGapSecPerMile: 0,
          perPointGap: [],
          perMileGapSecPerMile: [],
          netRiseM: null,
          aggregateGradeFlat: false,
        };
      }
      return computeRunGap(
        routePoints,
        displayWorkoutForSplits.distanceMiles,
        displayWorkoutForSplits.durationSeconds,
        displayWorkoutForSplits.avgPaceSecPerMile
      );
    },
    [routePoints, displayWorkoutForSplits]
  );

  // Per-mile GAP for the Mile Splits table: the cached subcollection column
  // (index = mile-1) when every mile has it and its basis still matches,
  // otherwise the freshly computed series. Kept before any early return.
  const gapPerMile = useMemo<number[]>(() => {
    if (mileSplitDocs && displayWorkoutForSplits) {
      const cached = cachedGapPerMile(
        mileSplitDocs,
        displayWorkoutForSplits.distanceMiles,
        {
          routePointCount: workout?.routePointCount,
          durationSeconds: workout?.durationSeconds,
        }
      );
      if (cached) return cached;
    }
    return runGap.perMileGapSecPerMile;
  }, [mileSplitDocs, displayWorkoutForSplits, runGap, workout]);

  // NET elevation (ft) for the elevation KPI's secondary line. Prefer the live
  // GAP computation (Total cumulative ascent and Net stay consistent); on the
  // route-skip (cache-hit) path runGap has no geometry, so fall back to the
  // cached gapNetRiseM persisted alongside the GAP KPI. Negative = net descent.
  // Hidden when unavailable (no NaN).
  const netRiseM =
    runGap.netRiseM != null
      ? runGap.netRiseM
      : displayWorkoutForSplits?.gapNetRiseM ?? null;
  const netRiseFt = netRiseM != null ? Math.round(netRiseM * 3.28084) : null;
  const netElevationLabel =
    netRiseFt != null
      ? `Net ${netRiseFt > 0 ? "+" : netRiseFt < 0 ? "−" : ""}${Math.abs(
          netRiseFt
        )} ft`
      : undefined;

  useEffect(() => {
    if (!uid || !workoutId || !isCurrentPage()) return;
    let cancelled = false;
    const isCurrent = () => !cancelled && isCurrentPage();
    setLoading(true);
    setRouteLoading(true);
    setRouteError(null);
    setRoutePoints([]);
    setMileSplitDocs(null);
    setCachedSplits(null);
    setPerMileHR({});

    void (async () => {
      // ── Wave 1: core doc + override/settings, and the mileSplits
      //    subcollection. All cheap (a single doc get + a small subcollection);
      //    none is the big `route` read. These decide whether the route read is
      //    needed at all, so they run first.
      let core: {
        w: HealthWorkout | null;
        o: WorkoutOverride | null;
        settings: UserSettings | null | undefined;
      } | null = null;
      try {
        const [w, o, settings] = await Promise.all([
          fetchHealthWorkout(uid, workoutId),
          fetchOverride(uid, workoutId),
          fetchUserSettings(uid),
        ]);
        if (!isCurrent()) return;
        if (sharedPublicationBasis !== undefined && (!w || workoutPublicationBasis(w) !== sharedPublicationBasis)) {
          setWorkout(null);
          setRouteLoading(false);
          return;
        }
        setWorkout(w);
        setOverride(o);
        setUserSettings(settings);
        core = { w, o, settings };
      } catch (err) {
        if(routineEnabled() && isCurrent())setWorkout(null);
        console.error(err);
      } finally {
        if (isCurrent()) setLoading(false);
      }
      if (!isCurrent()) return;
      if (!core || !core.w) {
        if (isCurrent()) setRouteLoading(false);
        return;
      }
      const { w, o, settings } = core;

      // A manual activity has no telemetry by definition: no route, split, or
      // cache reads, and nothing route-derived to back-fill onto the doc.
      if ((routineEnabled() || standingWorkoutWrites()) && w.sourceProvider === "garmin") {
        let direct = w as import("@/utils/effectiveRunHistory").QualifiedRun;
        try {
          const owner = garminUser.current;
          if (standingWorkoutWrites() && owner?.uid === uid)
            direct = await garminSettledDetail(owner, direct, AbortSignal.timeout(12000));
          if (!isCurrent()) return;
          setWorkout(direct);
          const projection = direct.projection;
          if (projection?.altitudeRoute.status === "available" && !projection.distanceBreaks.length)
            setRoutePoints(projection.altitudeRoute.values);
        } catch {
          // The verified workout summary is independent of optional detail.
        } finally {
          if (isCurrent()) setRouteLoading(false);
        }
        return;
      }
      if (w.entrySource === "manual") {
        setRouteLoading(false);
        return;
      }

      // mileSplits subcollection (per-mile HR + the web app's cached
      // distance/pace/GAP). For routeless workouts this is empty and safe.
      const usesPublishedDetail = requiresPublishedDetail(w);
      let splits: MileSplitDoc[] | null = null;
      try {
        splits = usesPublishedDetail
          ? await getMileSplits(uid, workoutId, { workout: w })
          : await getMileSplits(uid, workoutId);
        if (!isCurrent()) return;
        setMileSplitDocs(splits);
        const hrMap: Record<number, number> = {};
        splits.forEach((data) => {
          if (data.avgBpm && (data.sampleCount as number) >= 2) {
            hrMap[data.mile as number] = data.avgBpm as number;
          }
        });
        setPerMileHR(hrMap);
      } catch (err) {
        if (isCurrent()) console.error(err);
      }
      // Rejected reads also retire here; catch must not start a new route
      // acquisition after navigation or a synchronous auth-session change.
      if (!isCurrent()) return;

      const authoritativeMiles =
        o?.distanceMilesOverride ?? w.distanceMiles ?? 0;
      const maxHr = resolveMaxHr(settings);
      // HR zones are %-of-HR-reserve: they need resting HR as well as max HR.
      const restingHr = resolveRestingHr(settings);
      const hrZoneAnchors: HrZoneAnchors = { maxHr, restingHr };
      const thresholdPace = settings?.thresholdPaceSecPerMile ?? null;
      // A distance/duration override changes GAP + the mile basis; the KPI GAP
      // cache carries no basis, so any such override forces a live recompute
      // from the route regardless of what is cached.
      const basisOverride =
        o?.distanceMilesOverride != null || o?.durationSecondsOverride != null;
      // Point-count freshness (routeCacheFreshness.ts): the parent's iOS-written
      // routePointCount says how many route documents exist. A cache computed
      // from fewer is stale even though the distance basis still matches.
      const expectedPoints = expectedRoutePointCount(w);
      const cacheFreshness = {
        routePointCount: expectedPoints,
        durationSeconds: w.durationSeconds,
      };
      const splitsHaveGap =
        splits != null &&
        cachedGapPerMile(splits, authoritativeMiles, cacheFreshness) != null;
      const routeIsComplete = w.routeComplete !== false;
      // Cache-integrity decision (missing / stale version / partial-now-complete / invalid / truncated-looking records, with bounded
      // retries), and never twice in one session against the same unchanged record.
      const routeFacts = { distanceMiles: w.distanceMiles, durationSeconds: w.durationSeconds };
      const assessment = assessBestEffortsCache(w.bestEfforts, routeIsComplete, routeFacts);
      const attempted = hasAttemptedBestEfforts(uid, workoutId, w.bestEfforts);
      // A record that exhausted its retries is re-opened only by INDEPENDENT evidence that its route has since grown (a cheap
      // aggregate count of the route documents); a genuinely sparse or corrupt route has the same count and stays bounded.
      let routeGrew = false;
      if (!usesPublishedDetail && !assessment.recompute && assessment.state === "unavailable_confirmed" && !attempted && !basisOverride) {
        routeGrew = await checkBestEffortsRouteGrowth(uid, workoutId, w.bestEfforts, { isCurrent });
        if (!isCurrent()) return;
      }
      const bestEffortsNeedRecompute = !attempted && (assessment.recompute || routeGrew);

      // ── Route-fetch gate. Skip the big `route` read only when every
      //    route-derived cache the page renders is present & fresh AND there is
      //    no basis override or stale best-effort basis. Otherwise fetch once
      //    and back-fill the gaps.
      const needsRoute =
        basisOverride ||
        bestEffortsNeedRecompute ||
        !routeCachesComplete(w, {
          maxHr,
          restingHr,
          thresholdPace,
          splitsHaveGap,
        });

      if (!needsRoute) {
        if (splits) {
          const cached = splitsFromCachedDocs(
            splits,
            authoritativeMiles,
            cacheFreshness
          );
          if (cached) {
            setCachedSplits({ splits: cached, basisMiles: authoritativeMiles });
          }
        }
        // Fully cached — render map/GAP/zones/splits from the doc; no route read.
        if (isCurrent()) {
          setRoutePoints([]);
          setRouteLoading(false);
        }
        return;
      }

      // ── Cache miss: read the route once, render live, and back-fill.
      let points: RoutePoint[] | null = null;
      try {
        const wasCached = !usesPublishedDetail && isRouteCached(uid, workoutId);
        // A copy cached in memory while iOS was still uploading holds fewer
        // points than the parent reports; the cache drops it and refetches.
        points = await getRoutePoints(uid, workoutId, {
          expectedPointCount: expectedPoints,
          ...(usesPublishedDetail ? { workout: w } : {}),
        });
        if (!isCurrent()) return;
        // A route cached in memory while it was still uploading would otherwise be reused for the rest of the session: when a
        // best-effort recovery is needed and the cached route is far shorter than the workout, fetch the current route once.
        if (
          bestEffortsNeedRecompute && wasCached && w.durationSeconds >= BEST_EFFORTS_VERIFICATION.minDurationForDensitySeconds &&
          points.length < BEST_EFFORTS_VERIFICATION.minPointsPerSecond * w.durationSeconds
        ) {
          evictRoute(uid, workoutId);
          points = await getRoutePoints(uid, workoutId);
          if (!isCurrent()) return;
        }
        setRoutePoints(points);
      } catch (err) {
        if (isCurrent()) {
          setRouteError(err instanceof Error ? err.message : "The complete route could not be loaded.");
          console.error(err);
        }
      } finally {
        if (isCurrent()) setRouteLoading(false);
      }
      if (!isCurrent() || !points) return;

      // Cached splits validation (distance/pace/HR) — unchanged.
      if (splits && isRoutePresent(points.length)) {
        const cached = splitsFromCachedDocs(
          splits,
          authoritativeMiles,
          cacheFreshness
        );
        if (cached) {
          setCachedSplits({ splits: cached, basisMiles: authoritativeMiles });
        }
      }

      // Weather backfill: a GPS run with no stored weather gets its start
      // conditions fetched and persisted. Failures are swallowed.
      // Shares in-tab de-duplication with the background runner and saves only
      // when no snapshot exists, so an existing observation is never replaced.
      if (
        w.weather == null &&
        points.length > 0 &&
        isUsableStartCoordinate(points[0].lat, points[0].lng) &&
        claimWeatherWork(workoutId)
      ) {
        fetchWeatherForRun(points[0].lat, points[0].lng, w.startDate)
          .then(async (weather) => {
            if (!isCurrent() || !weather) return;
            const outcome = await saveWeatherForWorkoutIfAbsent(uid, workoutId, weather);
            if (outcome === "saved" && isCurrent()) {
              setWorkout((current) =>
                current ? { ...current, weather } : current
              );
            }
          })
          .catch(console.error)
          .finally(() => releaseWeatherWork(workoutId));
      }

      if (isRoutePresent(points.length)) {
        // Natural new-run hook: best efforts computed here (route already read).
        if (bestEffortsNeedRecompute) {
          computeAndStoreBestEfforts(uid, workoutId, points, routeIsComplete, { isCurrent, facts: routeFacts, existing: w.bestEfforts, routeGrew })
            .then((bestEfforts) => {
              if (isCurrent()) {
                setWorkout((current) =>
                  current ? { ...current, bestEfforts } : current
                );
              }
            })
            .catch(console.error);
        }

        // Deterministic route-cluster ID (raw distance; noloc re-derived).
        if (
          w.isRunLike &&
          (w.routeClusterId === undefined || isNolocClusterId(w.routeClusterId))
        ) {
          const clusterId = deriveRouteClusterId(w.distanceMiles, {
            lat: points[0].lat,
            lng: points[0].lng,
          });
          if (clusterId !== w.routeClusterId) {
            saveRouteClusterId(uid, workoutId, clusterId)
              .then(() => {
                if (isCurrent()) {
                  setWorkout((current) =>
                    current ? { ...current, routeClusterId: clusterId } : current
                  );
                }
              })
              .catch(console.error);
          }
        }

        // ── Route-derived caches computed from the SAME route read and merge-
        //    written back in one pass. GAP is computed once (from RAW workout
        //    values) and reused for the KPI, the overlay per-point series, and
        //    (via the mile-split cache effect) the per-mile column. Skipped for
        //    a still-syncing partial route (routeComplete === false).
        // Also skipped when the read holds fewer points than the parent reports
        // (still uploading / truncated) or covers only a fraction of the run's
        // distance: nothing computed from a partial route may be persisted as a
        // cache — it would outlive the upload (distance never changes).
        const routeCoverage = routeDistanceCoverage(points, w.distanceMiles);
        const routeTrustworthy =
          !routeReadIncomplete(points.length, expectedPoints) &&
          (routeCoverage == null || routeCoverage >= MIN_ROUTE_COVERAGE);
        if (w.routeComplete !== false && routeTrustworthy) {
          const rawGap = computeRunGap(
            points,
            w.distanceMiles,
            w.durationSeconds,
            w.avgPaceSecPerMile
          );
          const updates: RunDetailCacheWrites = {};

          const overlay = w.overlayChartCache;
          const overlayStale =
            overlay === undefined ||
            overlay.sourcePointCount !== points.length ||
            overlay.gapSecPerMile.length !== overlay.distancesMiles.length;
          if (overlayStale) {
            const gapByPoint = gapByPointFromPerPoint(
              rawGap.perPointGap,
              points.length
            );
            const chartCache = computeOverlayChartCache(points, gapByPoint);
            if (chartCache) updates.overlayChartCache = chartCache;
          }

          // KPI GAP: cache the value AND its two sublabel signals (net rise +
          // flat flag) together, so a legacy gapSecPerMile-only doc self-heals
          // the missing sublabels on this one route read. Cache only when there
          // is no basis override (needsRoute is already true in that case, so
          // this branch never runs then anyway). gapNetRiseM may be null — a
          // valid cached value (stripUndefined keeps null), distinct from the
          // "never cached" undefined the gate treats as incomplete.
          // A parent cache computed from fewer route points than now exist
          // forces zones, GAP KPI and map path to be recomputed TOGETHER, so the
          // basis stamp below is true of all three.
          const parentStale = parentRouteCachesStale(w);
          const gapKpiCacheMissing =
            parentStale ||
            w.gapSecPerMile === undefined ||
            w.gapNetRiseM === undefined ||
            w.gapAggregateGradeFlat === undefined;
          let gapKpiRecomputed = false;
          if (
            gapKpiCacheMissing &&
            !basisOverride &&
            rawGap.runGapSecPerMile > 0
          ) {
            updates.gapSecPerMile = rawGap.runGapSecPerMile;
            updates.gapNetRiseM = rawGap.netRiseM;
            updates.gapAggregateGradeFlat = rawGap.aggregateGradeFlat;
            gapKpiRecomputed = true;
          }

          const zb = w.zoneBreakdown;
          // A legacy (%-of-max) cache, or one computed against different max /
          // resting HR, is rebuilt here from the route we just read and
          // overwrites ONLY this run's own zoneBreakdown — lazy per-view
          // self-heal, never a loop over workouts.
          const zoneStale =
            parentStale ||
            zb === undefined ||
            !zoneBreakdownMatchesHrModel(zb, hrZoneAnchors) ||
            zb.thresholdPaceSecPerMile !== thresholdPace;
          if (zoneStale) {
            updates.zoneBreakdown = computeZoneBreakdown(
              points,
              hrZoneAnchors,
              thresholdPace
            );
          }

          const pathRecomputed = parentStale || w.simplifiedPath === undefined;
          if (pathRecomputed) {
            updates.simplifiedPath = simplifyPolyline(
              points,
              SIMPLIFY_TOLERANCE_METERS
            );
          }

          // Stamp the basis only when every parent route cache was computed from
          // THIS read; a partially-refreshed set must not claim freshness.
          if (zoneStale && gapKpiRecomputed && pathRecomputed) {
            updates.routeCacheBasisPointCount = points.length;
          }

          if (Object.keys(updates).length > 0) {
            saveRunDetailCaches(uid, workoutId, updates)
              .then((written) => {
                if (written !== false && isCurrent()) {
                  setWorkout((current) =>
                    current && workoutPublicationBasis(current) === workoutPublicationBasis(w)
                      ? { ...current, ...updates } : current
                  );
                }
              })
              .catch(console.error);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [uid, workoutId, isCurrentPage, sharedPublicationBasis]);

  // ── Route Performance + Run Impact data (deferred, non-blocking) ──────────
  // Two narrow, purpose-specific reads replace the old unconditional 500-doc
  // cap: a 56-day recency window (feeds the prediction impact, fast-finish
  // hydration, and the routeClusterId backfill) and a ±2-day window around the
  // VIEWED run's date (feeds plan-title mapping). No new collections/rules.
  const runStartMs = workout ? workout.startDate.getTime() : null;
  useEffect(() => {
    if (!uid || runStartMs == null || !isCurrentPage()) return;
    let cancelled = false;
    const isCurrent = () => !cancelled && isCurrentPage();

    const recentSince = recentImpactWindowStart(new Date());
    const planWin = planTitleWindow(new Date(runStartMs));

    if(routineEnabled() && (!workoutsHistoryComplete||workoutsResolution!=="success")){
      setAllWorkoutsRaw([]);setPlanWindowWorkouts([]);return;
    }
    Promise.all([
      routineEnabled()?Promise.resolve(sharedWorkouts.filter(w=>w.startDate>=recentSince)):fetchHealthWorkoutsInRange(uid, recentSince),
      fetchRaces(uid),
      routineEnabled()?Promise.resolve(sharedWorkouts.filter(w=>w.startDate>=planWin.start&&w.startDate<=planWin.end)):fetchHealthWorkoutsInRange(uid, planWin.start, planWin.end),
    ])
      .then(([recent, fetchedRaces, planWorkouts]) => {
        if (!isCurrent()) return;
        setAllWorkoutsRaw(recent);
        setRaces(fetchedRaces);
        setPlanWindowWorkouts(planWorkouts);

        // One-time lazy migration: assign routeClusterId to any run-like,
        // routed workout still missing it (start-point read + merge write per
        // missing run — the SAME per-run start-point read the old geographic
        // clustering paid on every view). Fed by the 56-day recency window (the
        // closest still-running superset); any run viewed also self-heals its
        // own ID in Wave 1 above. Gates the narrow cluster query so first-view
        // membership is complete.
        backfillRouteClusterIds(uid, recent, { isCurrent })
          .catch(console.error)
          .then(() => {
            if (isCurrent()) setClusterBackfillDone(true);
          });
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [uid, runStartMs, isCurrentPage,sharedWorkouts,workoutsHistoryComplete,workoutsResolution]);

  // Route Performance membership — one narrow equality query on the current
  // run's deterministic routeClusterId (typically a handful of docs) instead
  // of geographic clustering over the all-workouts scan. Always accurate: the
  // ranking is recomputed from the queried docs on every view; nothing about
  // the aggregate is cached.
  const currentClusterId = workout?.routeClusterId ?? null;
  useEffect(() => {
    if (!uid || !currentClusterId || !clusterBackfillDone || !isCurrentPage()) return;
    let cancelled = false;
    fetchWorkoutsByRouteCluster(uid, currentClusterId)
      .then((runs) => {
        if (!cancelled && isCurrentPage()) setClusterRuns(runs);
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [uid, currentClusterId, clusterBackfillDone, isCurrentPage]);

  // Insights run set — overrides applied, excluded filtered (the same shaping
  // Personal/Plan Insights use), so the prediction here matches those pages.
  const workoutsForInsights = useMemo(() => {
    if (!allWorkoutsRaw || !allOverrides) return null;
    return selectEffectiveWorkouts(allWorkoutsRaw, allOverrides);
  }, [allWorkoutsRaw, allOverrides]);

  // Hydrate fast-finish mileSplits across the recency-window insights runs (not
  // just the viewed run), so the impact tile credits an easy-start / hard-finish
  // run the whole-run HR gate rejects. The avgBpm pre-filter keeps route reads to
  // runs with a genuinely hard mile; route reads are cached. Read-only.
  useEffect(() => {
    if (isRacePerformanceDisplayEnabled() || !uid || !workoutsForInsights || !isCurrentPage()) {
      setHydratedInsightsRuns(null);
      return;
    }
    let cancelled = false;
    hydrateFastFinishSplits(uid, workoutsForInsights, {
      maxHr: resolvedMaxHR,
      restingHr: resolvedRestingHR,
      isCurrent: () => !cancelled && isCurrentPage(),
    })
      .then((res) => {
        if (!cancelled && isCurrentPage()) setHydratedInsightsRuns(res.runs);
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [uid, workoutsForInsights, resolvedMaxHR, resolvedRestingHR, isCurrentPage]);

  const matchedSummaries = useMemo(
    () =>
      clusterRuns
        ? toMatchedRunSummaries(clusterRuns, resolvedMaxHR, resolvedRestingHR)
        : [],
    [clusterRuns, resolvedMaxHR, resolvedRestingHR]
  );

  const routePerformance = useMemo(
    () => computeRoutePerformance(workoutId, matchedSummaries),
    [workoutId, matchedSummaries]
  );

  // The route's nominal distance = the fastest matched run's distance (the
  // same "representative run" rule clusterRoutesGeographic used).
  const routeDistanceMiles = useMemo(() => {
    if (!clusterRuns || clusterRuns.length === 0) return null;
    const rep = [...clusterRuns].sort(
      (a, b) => (a.avgPaceSecPerMile ?? 999) - (b.avgPaceSecPerMile ?? 999)
    )[0];
    return rep.distanceMiles ?? 0;
  }, [clusterRuns]);

  // Write freshly computed mile splits (distance/pace/GAP) back to the
  // mileSplits subcollection (once per workout+distance basis) so the next view
  // reads them instead of recomputing from the full route. Skipped only when
  // BOTH the splits AND the per-mile GAP are already cached at the current
  // basis, while the route is still partially syncing, or before the
  // subcollection docs are known (their IDs are the merge targets). When only
  // the GAP is missing (a run cached by an earlier build), the write still
  // fires — but not until the route points are present so a real GAP series is
  // available (never persist an all-zero GAP).
  const wroteMileCacheFor = useRef<string | null>(null);
  useEffect(() => {
    if (!uid || !workout || workout.workoutId !== workoutId || !displayWorkoutForSplits || !isCurrentPage()) return;
    if (workout.sourceProvider==="garmin"||workout.routeComplete === false) return;
    if (mileSplitDocs === null || mileSplits.length === 0) return;
    const basisMiles = displayWorkoutForSplits.distanceMiles;
    const splitsCached =
      cachedSplits && Math.abs(cachedSplits.basisMiles - basisMiles) <= 0.005;
    const gapCached =
      cachedGapPerMile(mileSplitDocs, basisMiles, {
        routePointCount: workout.routePointCount,
        durationSeconds: workout.durationSeconds,
      }) != null;
    if (splitsCached && gapCached) {
      return; // fully cached — nothing new to persist
    }
    // Never persist splits computed from a partial route: fewer points than the
    // parent reports, or a route spanning only a fraction of the run. Distance
    // never changes as iOS finishes uploading, so such a cache would never
    // refresh.
    if (routePoints.length >= 2) {
      if (
        routeReadIncomplete(
          routePoints.length,
          expectedRoutePointCount(workout)
        )
      ) {
        return;
      }
      const coverage = routeDistanceCoverage(routePoints, basisMiles);
      if (coverage != null && coverage < MIN_ROUTE_COVERAGE) return;
    }
    // Need a real GAP series to persist when it isn't cached yet.
    if (!gapCached && routePoints.length < 2) return;
    const writeKey = `${workoutId}:${basisMiles}`;
    if (wroteMileCacheFor.current === writeKey) return;
    wroteMileCacheFor.current = writeKey;
    saveMileSplitCache(
      uid,
      workoutId,
      mileSplitCacheWrites(
        mileSplits,
        gapPerMile,
        mileSplitDocs,
        basisMiles,
        routePoints.length >= 2 ? routePoints.length : undefined
      )
    ).catch(console.error);
  }, [
    uid,
    workoutId,
    workout,
    displayWorkoutForSplits,
    cachedSplits,
    mileSplitDocs,
    mileSplits,
    gapPerMile,
    routePoints,
    isCurrentPage,
  ]);

  // Active goal race + its distance/inputs (same mapping Plan Insights uses).
  const activeRace = useMemo(
    () => races.find((r) => r.isActive) ?? null,
    [races]
  );
  const raceDistanceMiles = useMemo(() => {
    if (!activeRace) return null;
    if (activeRace.raceDistance === "custom")
      return activeRace.customDistanceMiles ?? null;
    return RACE_DISTANCE_MILES[activeRace.raceDistance] ?? null;
  }, [activeRace]);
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

  // Prediction impact — runs only, capped at end of race day (parity with
  // Plan Insights; for an upcoming race the cutoff is in the future → no-op).
  // Routes through computeRunImpact, which folds the SAME §7b HR-gated
  // best-effort segments the dashboard uses (per-set, incl. the fast-finish
  // segments hydrated above), so the "with" number matches the dashboard's
  // projection.
  const predictionImpact = useMemo(() => {
    if (isRacePerformanceDisplayEnabled()) return null;
    const insightsRuns = hydratedInsightsRuns ?? workoutsForInsights;
    if (!insightsRuns || !activeRace || !raceDistanceMiles) return null;
    const cutoff = parseLocalDate(activeRace.raceDate);
    cutoff.setHours(23, 59, 59, 999);
    const predictionRuns = insightsRuns.filter(
      (w) => w.isRunLike && w.startDate <= cutoff
    );
    return computeRunImpact(
      predictionRuns,
      workoutId,
      { raceDistanceMiles, races: raceInputs },
      resolvedMaxHR,
      resolvedRestingHR
    );
  }, [
    hydratedInsightsRuns,
    workoutsForInsights,
    activeRace,
    raceDistanceMiles,
    raceInputs,
    workoutId,
    resolvedMaxHR,
    resolvedRestingHR,
  ]);

  // Current half-marathon estimate impact (experimental-current-hm-v2). Derived
  // synchronously from the shared AppData sources Plan Insights uses — never from
  // the 56-day window above, which cannot hold the estimator's 180-day anchor and
  // pre-race baseline evidence. No Firestore reads; the legacy prediction above is
  // disabled whenever this is enabled.
  const viewedIsRunLike = workout ? applyOverride(workout, override).isRunLike : false;
  const currentEstimateImpact = useCurrentHalfRunImpact(
    workoutId,
    isRacePerformanceDisplayEnabled() && viewedIsRunLike
  );
  // Experimental HR-enhanced estimate, beside (never replacing) the official impact above.
  const hrEnhancedImpact = useHrEnhancedRunImpact(
    workoutId,
    isExperimentalHrEnhancedEstimateEnabled() && viewedIsRunLike
  );

  const ctlDay = toLocalIsoDate(new Date());
  const ctlWorkoutId = workout?.workoutId;
  const ctlBasis = useMemo(() => {
    if (!uid || !ctlWorkoutId || !isCurrentPage() || !allOverrides || workoutsResolution !== "success") return null;
    const now = parseLocalDate(ctlDay);
    const seedStart = ctlSeedWindowStart(now);
    const sharedCoversSeed = workoutsHistoryComplete ||
      sharedWorkouts.some((entry) => entry.startDate < seedStart);
    return {
      uid, now, seedStart, sharedCoversSeed, effective: effectiveSharedWorkouts,
      overrides: allOverrides, workoutId: ctlWorkoutId,
      maxHr: resolvedMaxHR, restingHr: resolvedRestingHR,
    };
  }, [uid, ctlWorkoutId, isCurrentPage, allOverrides, workoutsResolution, ctlDay,
      workoutsHistoryComplete, sharedWorkouts, effectiveSharedWorkouts, resolvedMaxHR, resolvedRestingHR]);
  const [ctlResult, setCtlResult] = useState<{ basis: typeof ctlBasis; impact: CtlImpact | null } | null>(null);
  const ctlImpact = ctlBasis && ctlResult?.basis === ctlBasis ? ctlResult.impact : null;

  // A committed input change retires pending work before it can publish. The
  // cache is optional: a covered shared snapshot can also feed the same EWMA.
  useLayoutEffect(() => {
    if (!ctlBasis) return;
    const { uid, now, seedStart, effective, overrides, workoutId, maxHr, restingHr } = ctlBasis;
    const viewed = effective.find((entry) => entry.workoutId === workoutId);
    if (overrides[workoutId]?.isExcluded || (ctlBasis.sharedCoversSeed && !viewed)) return;
    let cancelled = false;
    const isCurrent = () => !cancelled && isCurrentPage();

    void (async () => {
      let impact: CtlImpact | null;
      if (ctlBasis.sharedCoversSeed && viewed) {
        const snapshot = await getDoc(doc(db, `users/${uid}/insights/aggregatedStats`)).catch(() => null);
        if (!isCurrent()) return;
        const cached = snapshot?.exists() ? reviveStoredAggregatedStats(snapshot.data()) : null;
        const revision = aggregateWorkoutInputRevision(effective, overrides);
        impact = isCtlAggregateCurrent(cached, { revision, maxHr, restingHr, now })
          ? computeCtlImpactFromCache(viewed, cached.trainingLoad.series, maxHr, restingHr)
          : computeCtlImpact(effective, workoutId, maxHr, restingHr, now);
      } else {
        const seed = await fetchHealthWorkoutsInRange(uid, seedStart, undefined, { serverOnly: true });
        if (!isCurrent()) return;
        const shaped = selectEffectiveWorkouts(seed, overrides);
        impact = shaped.some((entry) => entry.workoutId === workoutId)
          ? computeCtlImpact(shaped, workoutId, maxHr, restingHr, now)
          : null;
      }
      if (isCurrent()) setCtlResult({ basis: ctlBasis, impact });
    })().catch((error) => {
      if (isCurrent()) console.error("[ctlImpact]", error);
    });
    return () => { cancelled = true; };
  }, [ctlBasis, isCurrentPage]);

  // Active running plan → priority-1 plan label. Cheap one-shot fetch; the
  // match is computed over the deferred all-workouts set so this run gets the
  // SAME entry assignment the Runs list shows.
  useEffect(() => {
    if (!uid || !isCurrentPage()) return;
    let cancelled = false;
    fetchPlans(uid)
      .then((plans) => { if (!cancelled && isCurrentPage()) setActiveRunningPlan(findActiveRunningPlan(plans)); })
      .catch((err) => console.error("[fetchPlans]", err));
    return () => { cancelled = true; };
  }, [uid, isCurrentPage]);

  const effectivePlanWindowWorkouts = useMemo(
    () =>
      planWindowWorkouts && allOverrides
        ? selectEffectiveWorkouts(planWindowWorkouts, allOverrides)
        : [],
    [planWindowWorkouts, allOverrides]
  );
  const runTitleMap = useMemo(
    () => buildRunTitleMap(activeRunningPlan ?? null, effectivePlanWindowWorkouts),
    [activeRunningPlan, effectivePlanWindowWorkouts]
  );

  // HR target vs actual. The matched plan entry comes from the SAME plan +
  // plan-window workouts the title map uses (no new reads). The hrStream read
  // happens ONLY for an easy/long run with a cap-only target whose workout has
  // an hrStream; everything else renders from data already loaded.
  const runPlanMatchMap = useMemo(
    () => buildRunPlanMatchMap(activeRunningPlan ?? null, effectivePlanWindowWorkouts),
    [activeRunningPlan, effectivePlanWindowWorkouts]
  );
  const planMatch = runPlanMatchMap.get(workoutId) ?? null;
  const planMatchLabel = planMatch
    ? planMatch.quality === "partial" ? "Partial plan match" : "Matched plan session"
    : activeRunningPlan === null || (
        activeRunningPlan && effectivePlanWindowWorkouts.some((entry) => entry.workoutId === workoutId)
      ) ? "Additional run" : null;
  const hrTarget = planMatch ? resolveHrTarget(planMatch.entry) : null;
  const timeAboveEligible =
    planMatch != null && isTimeAboveCapEligible(planMatch.entry, hrTarget);
  const { samples: nativeSamples, loading: hrSamplesLoading } =
    useHrTimedSamples(
      workoutId,
      timeAboveEligible && workout?.sourceProvider!=="garmin" && workout?.hasHRStream === true
    );
  const direct=workout?.sourceProvider==="garmin"?workout as import("@/utils/effectiveRunHistory").QualifiedRun:undefined;
  const hrTimedSamples=useMemo(()=>{
    const hr=direct?.projection?.hrStream;
    return direct?(hr?.status==="available"?hrTimedSamplesFromStream(hr.values):null):nativeSamples;
  },[direct,nativeSamples]);
  const currentBadges=useMemo(()=>routineEnabled()&&workoutsHistoryComplete?
    buildPRBadgeMap(computeAllPRs(effectiveSharedWorkouts)).get(workoutId)??[]:undefined,[workoutsHistoryComplete,effectiveSharedWorkouts,workoutId]);
  const timeAbove = useMemo(() => {
    if (!timeAboveEligible || hrTarget?.maxBpm == null || !hrTimedSamples) {
      return null;
    }
    const pct = percentTimeAbove(hrTimedSamples, hrTarget.maxBpm);
    return pct == null ? null : { pct, capBpm: hrTarget.maxBpm };
  }, [timeAboveEligible, hrTarget, hrTimedSamples]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (!workout || (routineEnabled() && workout.sourceProvider==="garmin" && (!sharedParent || !workoutsHistoryComplete || workoutsResolution==="error"))) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <p className="text-textSecondary">Workout not found</p>
        <button
          onClick={() => router.back()}
          className="text-primary text-sm font-medium"
        >
          Go back
        </button>
      </div>
    );
  }

  // Apply override for display
  const displayWorkout = applyOverride(currentBadges?{...workout,prBadges:currentBadges}:workout, override);
  const matchedPlanEntry = runTitleMap.get(displayWorkout.workoutId) ?? null;
  // Cached simplified map path (>= 2 pts). Present ⇒ the route existed and was
  // read on an earlier view, so it also proves route availability on a
  // route-skip render where routePoints is empty.
  const cachedMapPath =
    displayWorkout.simplifiedPath && displayWorkout.simplifiedPath.length >= 2
      ? displayWorkout.simplifiedPath
      : null;
  // Derive route availability from the DATA, not just the parent flag. The iOS
  // headless sync can leave `hasRoute: false` on a doc that nonetheless has a
  // populated `route` subcollection; once we've read >= 2 points (or cached a
  // simplified path from an earlier read), render the run as routed regardless
  // of the flag. (< 2 points and no cache → unchanged no-route UI.)
  const effectiveHasRoute =
    deriveEffectiveHasRoute(displayWorkout.hasRoute, routePoints.length) ||
    cachedMapPath != null;
  // A renderable route path exists from either the freshly read points or the
  // cached simplified path (the route-skip render path).
  const hasRoutePath = routePoints.length > 0 || cachedMapPath != null;
  // Display-only hint: iOS marks an in-progress route with `routeComplete:
  // false`. We still render every point we have — this never gates rendering.
  // Absent (legacy) or true → no hint.
  const routeSyncing = isRouteSyncing(displayWorkout.routeComplete);
  const isManual = displayWorkout.entrySource === "manual";
  const isExcluded = override?.isExcluded === true;
  const hasOverrides =
    override != null &&
    (override.distanceMilesOverride != null ||
      override.durationSecondsOverride != null ||
      override.runTypeOverride != null);

  const assignedShoeId = assignments[workout.workoutId] ?? null;
  const assignedShoe = shoes.find((s) => s.id === assignedShoeId) ?? null;
  const shoeName = assignedShoe
    ? assignedShoe.name ||
      `${assignedShoe.brand} ${assignedShoe.model}`.trim()
    : null;
  const assignableShoes = shoes.filter((shoe) => !shoe.isRetired || shoe.id === assignedShoeId);

  // Date formatting
  const startDate = new Date(displayWorkout.startDate);
  const dateDisplay = startDate.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timeDisplay = startDate.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  // Combined meta-row format: "Sat Jun 7 · 6:42 AM". Strip the comma en-US adds
  // after the short weekday; native Intl only, no date library.
  const dateTimeDisplay = `${dateDisplay.replace(",", "")} · ${timeDisplay}`;

  // HR Drift
  const driftBadgeLevel = getDriftBadgeLevel(displayWorkout);
  const driftStr =
    displayWorkout.hrDriftPct != null
      ? `${displayWorkout.hrDriftPct.toFixed(1)}%`
      : "\u2014";

  // Edit form handlers
  function openEdit() {
    const distance = override?.distanceMilesOverride?.toString() ?? "";
    const duration = override?.durationSecondsOverride != null
      ? formatDuration(override.durationSecondsOverride)
      : "";
    const type = override?.runTypeOverride ?? displayWorkout.displayType;
    editBasis.current = { distance, duration, type };
    setFormDistance(distance);
    setFormDuration(duration);
    setFormRunType(type);
    setSelectedShoeId(assignedShoeId);
    setIsEditing(true);
  }

  async function handleSave() {
    if (!uid || !workout) return;
    setSaving(true);
    const distance = formDistance ? Number(formDistance) : null;
    const duration = formDuration ? parseDuration(formDuration) : null;
    const type = formRunType !== workout.displayType ? formRunType : null;
    const changes: Partial<WorkoutOverrideFields> = {};
    if (formDistance !== editBasis.current?.distance) changes.distanceMilesOverride = distance;
    if (formDuration !== editBasis.current?.duration) changes.durationSecondsOverride = duration;
    if (formRunType !== editBasis.current?.type) changes.runTypeOverride = type;
    try {
      if (Object.keys(changes).length > 0) {
        const persisted = await saveOverrideFields(uid, workout.workoutId, changes);
        if (!isCurrentPage()) return;
        setOverride(persisted);
        patchOverrides((previous) => withPersistedOverride(previous, workout.workoutId, persisted));
      }
      if (selectedShoeId !== assignedShoeId) {
        await saveManualAssignments(uid, { [workout.workoutId]: selectedShoeId });
      }
      setIsEditing(false);
    } catch (err) {
      console.error("[RunDetail] save workout override", err);
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    if (!uid) return;
    setSaving(true);
    try {
      const persisted = await resetOverrideFields(uid, workoutId);
      if (!isCurrentPage()) return;
      setOverride(persisted);
      patchOverrides((previous) => withPersistedOverride(previous, workoutId, persisted));
      setIsEditing(false);
    } catch (err) {
      console.error("[RunDetail] reset workout override", err);
    } finally {
      setSaving(false);
    }
  }

  async function handleExclude() {
    if (!uid) return;
    setExcluding(true);
    try {
      const persisted = await excludeWorkout(uid, workoutId);
      if (!isCurrentPage()) return;
      setOverride(persisted);
      patchOverrides((prev) => ({ ...prev, [workoutId]: persisted }));
      setShowExcludeConfirm(false);
    } catch (err) {
      console.error("[RunDetail] exclude workout", err);
    } finally {
      setExcluding(false);
    }
  }

  async function handleRestore() {
    if (!uid) return;
    setExcluding(true);
    try {
      const persisted = await restoreWorkout(uid, workoutId);
      if (!isCurrentPage()) return;
      setOverride(persisted);
      patchOverrides((previous) => withPersistedOverride(previous, workoutId, persisted));
    } catch (err) {
      console.error("[RunDetail] restore workout", err);
    } finally {
      setExcluding(false);
    }
  }

  // Live pace preview
  const previewPace = (() => {
    const dist = formDistance ? Number(formDistance) : null;
    const dur = formDuration ? parseDuration(formDuration) : null;
    const effectiveDist = dist ?? displayWorkout.distanceMiles;
    const effectiveDur = dur ?? displayWorkout.durationSeconds;
    if (effectiveDist && effectiveDist > 0 && effectiveDur > 0) {
      return formatPace(effectiveDur / effectiveDist);
    }
    return null;
  })();

  const contributionMiles = recordedRunMiles(displayWorkout);
  const originalMiles = recordedRunMiles(workout);

  return (
    <div className="mx-auto flex w-full max-w-[1100px] min-w-0 flex-col gap-4 py-2">
      {displayWorkout.sourceProvider==="garmin" && displayWorkout.elapsedSeconds!=null &&
        <p className="text-sm text-textSecondary">Garmin · Timer {formatDuration(workout.durationSeconds)} · Elapsed {formatDuration(displayWorkout.elapsedSeconds)} · Active energy unavailable</p>}
      {routeError && <p role="alert" className="rounded-xl border border-border p-3 text-sm text-textSecondary">Route details unavailable: {routeError} No partial route cache was saved.</p>}
      <header className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
        <button
          onClick={() => router.back()}
          aria-label="Back"
          className="p-2 rounded-xl hover:bg-surface transition-colors text-textSecondary"
        >
          <ArrowLeft size={20} />
        </button>
        <div className="flex min-w-[10rem] flex-1 flex-wrap items-center gap-2">
          <h1 className="break-words text-lg font-bold text-textPrimary sm:text-xl">
            {resolveActivityTitle({
              customTitle: displayWorkout.customTitle,
              activityType: displayWorkout.displayType,
              distanceMiles: displayWorkout.distanceMiles,
              matchedPlanEntry,
            })}{" "}
            &middot; {dateDisplay}
          </h1>
          <ManualSourceBadge workout={displayWorkout} />
          {!isManual && (
            <span className="truncate rounded-full bg-surface px-2 py-0.5 text-xs text-textSecondary">
              {activitySourceLabel(displayWorkout)}
            </span>
          )}
          {hasOverrides && (
            <span className="text-[10px] bg-warning/15 text-warning px-2 py-0.5 rounded-full font-semibold shrink-0">
              Edited
            </span>
          )}
          {isExcluded && (
            <span className="text-[10px] bg-danger/15 text-danger px-2 py-0.5 rounded-full font-semibold shrink-0">
              Excluded
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {shoeName && (
            <span className="text-xs bg-success/10 text-success px-2.5 py-1 rounded-full font-medium">
              {shoeName}
            </span>
          )}
          {isManual ? (
            <>
              <button
                onClick={() => setIsEditingManual(true)}
                className="p-2 rounded-xl hover:bg-surface transition-colors text-textSecondary"
                title="Edit activity"
              >
                <Pencil size={16} />
              </button>
              <button
                onClick={() => { setManualDeleteError(null); setShowManualDeleteConfirm(true); }}
                className="text-xs text-danger font-medium hover:underline"
              >
                Delete
              </button>
            </>
          ) : (
            !isEditing && (
              <button
                onClick={openEdit}
                className="p-2 rounded-xl hover:bg-surface transition-colors text-textSecondary"
                title="Edit workout"
              >
                <Pencil size={16} />
              </button>
            )
          )}
          {isExcluded ? (
            <button
              onClick={handleRestore}
              disabled={excluding}
              className="text-xs text-primary font-medium hover:underline disabled:opacity-50"
            >
              Restore
            </button>
          ) : (
            <button
              onClick={() => setShowExcludeConfirm(true)}
              className="text-xs text-danger font-medium hover:underline"
            >
              Exclude
            </button>
          )}
        </div>
      </header>

      {manualDeleteError && (
        <p role="alert" className="rounded-xl bg-danger/10 p-3 text-sm text-danger">
          {manualDeleteError}
        </p>
      )}
      {showManualDeleteConfirm && guardedManualActivity() ? (showManualDeleteConfirm && workout?.entrySource === "manual" ? (
        <GuardedManualDelete key={"delete-"+workoutId} workoutId={workoutId}
          onCancel={() => setShowManualDeleteConfirm(false)} onDeleted={() => router.replace("/runs")} />
      ) : null) : <ConfirmDialog
        isOpen={showManualDeleteConfirm}
        title="Delete this run?"
        message="This manually entered run will be permanently deleted. This can't be undone."
        confirmLabel="Delete"
        confirmVariant="danger"
        onConfirm={async () => {
          setDeletingManual(true);
          try {
            await removeManualActivity(workoutId);
            router.replace("/runs");
          } catch (err) {
            setManualDeleteError(
              err instanceof Error ? err.message : "This activity couldn't be deleted."
            );
          } finally {
            setDeletingManual(false);
            setShowManualDeleteConfirm(false);
          }
        }}
        onCancel={() => setShowManualDeleteConfirm(false)}
        loading={deletingManual}
      />}
      {isEditingManual && workout?.workoutId === workoutId && (
        <ManualActivityModal
          key={"edit-"+workoutId}
          isDetailCurrent={isCurrentPage}
          mode={{ type: "edit", workout }}
          onClose={() => setIsEditingManual(false)}
          onSaved={(saved, confirmedOverride) => {
            if (!isCurrentPage() || saved.workoutId !== workoutId) return;
            setWorkout(saved);
            setIsEditingManual(false);
            // Apply the guarded readback together, including cleared overrides.
            if (confirmedOverride !== undefined) {
              setOverride(confirmedOverride);
            }
            else fetchOverride(uid!, workoutId).then(setOverride).catch(console.error);
          }}
        />
      )}

      {/* ── Exclude confirm ─────────────────────────────────── */}
      <ConfirmDialog
        isOpen={showExcludeConfirm}
        title="Exclude this run?"
        message="This run will be hidden from your stats and insights. You can un-exclude it later."
        confirmLabel="Exclude"
        confirmVariant="danger"
        onConfirm={handleExclude}
        onCancel={() => setShowExcludeConfirm(false)}
        loading={excluding}
      />

      {/* ── Edit Panel ──────────────────────────────────────── */}
      {isEditing && (
        <div className="bg-card rounded-2xl border border-border p-5">
          <h2 className="text-sm font-semibold text-textPrimary mb-1">
            Edit Workout Data
          </h2>
          <p className="text-xs text-textSecondary mb-4">
            Overrides are layered on top of HealthKit data. Original data is
            preserved and can be restored anytime.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs text-textSecondary block mb-1">
                Distance (mi)
              </label>
              <input
                type="number"
                step="0.01"
                value={formDistance}
                onChange={(e) => setFormDistance(e.target.value)}
                placeholder={workout.distanceMiles.toFixed(2)}
                className="w-full border border-border rounded-lg px-3 py-2 text-sm bg-surface text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <span className="text-[10px] text-textSecondary mt-0.5 block">
                Original: {workout.distanceMiles.toFixed(2)} mi
              </span>
            </div>
            <div>
              <label className="text-xs text-textSecondary block mb-1">
                Duration (H:MM:SS or M:SS)
              </label>
              <input
                type="text"
                value={formDuration}
                onChange={(e) => setFormDuration(e.target.value)}
                placeholder={formatDuration(workout.durationSeconds)}
                className="w-full border border-border rounded-lg px-3 py-2 text-sm bg-surface text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <span className="text-[10px] text-textSecondary mt-0.5 block">
                Original: {formatDuration(workout.durationSeconds)}
              </span>
            </div>
          </div>

          {workout.isRunLike && (
            <div className="mt-4">
              <label className="text-xs text-textSecondary block mb-1.5">
                Run Type
              </label>
              <div className="flex gap-2 flex-wrap">
                {["Run", "Treadmill Run", "OTF", "Long Run"].map((type) => (
                  <button
                    key={type}
                    onClick={() => setFormRunType(type)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-full transition-colors ${
                      formRunType === type
                        ? "bg-primary text-white"
                        : "border border-border text-textSecondary hover:text-textPrimary"
                    }`}
                  >
                    {type}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4">
            <label className="text-xs text-textSecondary block mb-1">
              Shoe
            </label>
            {assignableShoes.length === 0 ? (
              <p className="text-sm text-textSecondary">
                No shoes registered —{" "}
                <a href="/shoes" className="text-primary hover:underline">
                  add shoes on the Shoes page
                </a>
              </p>
            ) : (
              <select
                value={selectedShoeId ?? ""}
                onChange={(e) => setSelectedShoeId(e.target.value || null)}
                className="w-full bg-surface border border-border rounded-lg px-3 py-2 text-sm text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">— No shoe —</option>
                {assignableShoes.map((shoe) => {
                  const name = shoe.name || `${shoe.brand} ${shoe.model}`.trim();
                  return (
                    <option key={shoe.id} value={shoe.id}>
                      {name}{shoe.brand && shoe.name ? ` · ${shoe.brand}` : ""}{shoe.isRetired ? " (retired)" : ""}
                    </option>
                  );
                })}
              </select>
            )}
          </div>

          {previewPace && (formDistance || formDuration) && (
            <p className="text-sm text-primary font-medium mt-3">
              New pace: {previewPace} /mi
            </p>
          )}

          <div className="flex gap-2 mt-4 pt-4 border-t border-border">
            <button
              onClick={() => setIsEditing(false)}
              className="px-4 py-2 text-sm text-textSecondary border border-border rounded-lg hover:bg-surface transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-2 text-sm font-semibold text-white bg-primary rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
            {hasOverrides && (
              <button
                onClick={handleReset}
                disabled={saving}
                className="flex items-center gap-1 px-4 py-2 text-sm text-textSecondary border border-border rounded-lg hover:bg-surface transition-colors disabled:opacity-50 ml-auto"
              >
                <RotateCcw size={14} />
                Reset to Original
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-4"
        aria-label="Run summary">
          <StatBlock
            label="Distance"
            value={
              contributionMiles !== null
                ? contributionMiles.toFixed(2)
                : "\u2014"
            }
            unit={contributionMiles !== null ? "mi" : undefined}
            sublabel={override?.distanceMilesOverride != null && originalMiles !== null && originalMiles !== contributionMiles
              ? "Recorded " + originalMiles.toFixed(2) + " mi"
              : undefined}
          />
          <StatBlock
            label="Pace"
            value={
              displayWorkout.avgPaceSecPerMile
                ? formatPace(displayWorkout.avgPaceSecPerMile)
                : "\u2014"
            }
            unit={displayWorkout.avgPaceSecPerMile ? "/mi" : undefined}
          />
          <StatBlock
            label="Duration"
            value={formatDuration(displayWorkout.durationSeconds)}
          />
          <StatBlock
            label="Avg HR"
            value={
              displayWorkout.avgHeartRate
                ? Math.round(displayWorkout.avgHeartRate).toString()
                : "\u2014"
            }
            unit={displayWorkout.avgHeartRate ? "bpm" : undefined}
          />
      </div>
      <RunDetailTabs key={workoutId} panels={{
        overview: (<>
          <div className="grid gap-3 md:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="font-semibold text-textPrimary">Plan &amp; Actual</h2>
              <p className="mt-2 text-sm text-textSecondary">{planMatchLabel ?? "Plan association unavailable"}</p>
              {planMatch && Number.isFinite(planMatch.entry.distanceMiles) && planMatch.entry.distanceMiles > 0 &&
                <p className="text-sm text-textSecondary">Planned · {planMatch.entry.distanceMiles.toFixed(1)} mi</p>}
              <p className="text-sm text-textPrimary">Recorded · {formatDuration(displayWorkout.durationSeconds)}</p>
            </section>
            <section className="rounded-xl border border-border bg-card p-4">
              <h2 className="font-semibold text-textPrimary">Training Effect</h2>
              <p className="mt-2 text-sm text-textSecondary">Aerobic and anaerobic effects unavailable for this run.</p>
            </section>
          </div>
          <h2 className="font-semibold text-textPrimary">Running metrics</h2>
              <div className="grid grid-cols-2 gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-4">
          {(() => {
            // Prefer the cached run-level GAP (no route read) when there is no
            // distance/duration override \u2014 the cache carries no basis, so an
            // override falls back to the live route computation. Dead-band/flat
            // runs show the actual pace labelled "flat"; "\u2014" is reserved for
            // runs with no route/elevation data at all. On the route-skip path
            // the cached gapAggregateGradeFlat flag drives the "flat" sublabel,
            // mirroring selectGapDisplay on the live-compute path.
            const useCachedGap =
              override?.distanceMilesOverride == null &&
              override?.durationSecondsOverride == null &&
              displayWorkout.gapSecPerMile != null &&
              displayWorkout.gapSecPerMile > 0 &&
              runGap.runGapSecPerMile <= 0;
            const gapDisplay = useCachedGap
              ? displayWorkout.gapAggregateGradeFlat
                ? {
                    mode: "flat" as const,
                    paceSecPerMile: displayWorkout.gapSecPerMile!,
                  }
                : {
                    mode: "value" as const,
                    paceSecPerMile: displayWorkout.gapSecPerMile!,
                  }
              : selectGapDisplay(runGap);
            return (
              <StatBlock
                label="GAP"
                value={
                  gapDisplay.mode === "none"
                    ? "\u2014"
                    : formatPace(gapDisplay.paceSecPerMile)
                }
                unit={gapDisplay.mode === "none" ? undefined : "/mi"}
                sublabel={gapDisplay.mode === "flat" ? "flat" : undefined}
              />
            );
          })()}
          <StatBlock
            label="Calories"
            value={
              displayWorkout.calories
                ? Math.round(displayWorkout.calories).toString()
                : "\u2014"
            }
            unit={displayWorkout.calories ? "kcal" : undefined}
          />
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-textSecondary uppercase tracking-wide flex items-center">
              HR Drift
              <InfoTooltip
                ariaLabel="About HR Drift"
                content={
                  <div className="flex flex-col gap-1.5">
                    <p>
                      <strong>HR Drift</strong> measures the percentage change in heart rate between the first and second halves of your run.
                    </p>
                    <p>
                      Thresholds are mileage-dependent and evaluate absolute drift:
                    </p>
                    <ul className="list-disc pl-3.5 space-y-0.5 mt-0.5">
                      <li><strong>1–3 mi:</strong> Good ≤5%, OK ≤10%</li>
                      <li><strong>3–6 mi:</strong> Good ≤7%, OK ≤12%</li>
                      <li><strong>6+ mi:</strong> Good ≤10%, OK ≤15%</li>
                    </ul>
                  </div>
                }
              />
            </span>
            <MetricBadge
              label="Drift"
              value={driftStr}
              level={driftStr === "\u2014" ? "neutral" : driftBadgeLevel}
            />
          </div>
          <StatBlock
            label="Total Ascent"
            value={
              displayWorkout.elevationGainM != null
                ? Math.round(displayWorkout.elevationGainM * 3.28084).toString()
                : "\u2014"
            }
            unit={displayWorkout.elevationGainM != null ? "ft" : undefined}
            sublabel={netElevationLabel}
          />
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-textSecondary uppercase tracking-wide">
              {"Date & Time"}
            </span>
            <span className="text-sm font-medium text-textPrimary">
              {dateTimeDisplay}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-textSecondary uppercase tracking-wide">Shoe</span>
            {assignedShoe ? (
              <>
                <span className="text-sm font-semibold text-textPrimary leading-tight">
                  {assignedShoe.name || `${assignedShoe.brand} ${assignedShoe.model}`.trim()}
                </span>
                {assignedShoe.brand && assignedShoe.name && (
                  <span className="text-xs text-textSecondary">{assignedShoe.brand}</span>
                )}
              </>
            ) : (
              <span className="text-sm text-textSecondary italic">
                {assignments[workout.workoutId] === null ? "No shoe selected" : "No shoe assigned"}
              </span>
            )}
          </div>
          {displayWorkout.weather && (
            <WeatherTile weather={displayWorkout.weather} />
          )}
              </div>
      {/* ── Heart rate vs target (only when the run matches a plan entry with a target) ── */}
      {planMatch && hrTarget && (
        <HrTargetCard
          target={hrTarget}
          avgHr={displayWorkout.avgHeartRate}
          isWholeRunWorkout={planMatch.entry.workoutType === "tempo"}
          timeAbove={timeAbove}
          timeAboveLoading={hrSamplesLoading}
        />
      )}

      {/* ── PR Badges ───────────────────────────────────────── */}
      {displayWorkout.prBadges && displayWorkout.prBadges.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {displayWorkout.prBadges.map((badge) => (
            <span
              key={badge}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-500 border border-amber-500/25"
            >
              🏅 {badge}
            </span>
          ))}
        </div>
      )}

      {isManual && displayWorkout.notes && (
        <div className="bg-card rounded-2xl border border-border p-5">
          <h2 className="text-sm font-semibold text-textPrimary mb-2">Notes</h2>
          <p className="whitespace-pre-wrap text-sm text-textSecondary">
            {displayWorkout.notes}
          </p>
        </div>
      )}

              {isManual ? (
        <div className="bg-card rounded-2xl border border-border p-5">
          <p className="text-sm text-textSecondary">
            Manually entered — no GPS route, splits, or elevation were recorded for this run.
          </p>
        </div>
              ) : (
      <div className="bg-card rounded-2xl border border-border overflow-hidden">
        {routeLoading ? (
          <div className="h-14 bg-surface animate-pulse" />
        ) : effectiveHasRoute && hasRoutePath ? (
          <>
            <button type="button" aria-expanded={mapOpenFor === workoutId}
              onClick={() => setMapOpenFor(mapOpenFor === workoutId ? null : workoutId)}
              className="min-h-11 px-4 py-2 text-sm font-semibold text-primary hover:underline">
              {mapOpenFor === workoutId ? "Hide route map" : "Show route map"}
            </button>
            {mapOpenFor === workoutId && <RunMap
              points={routePoints}
              simplifiedPath={cachedMapPath ?? undefined}
            />}
            {routeSyncing && (
              <div className="px-4 py-2 border-t border-border">
                <p className="text-xs text-textSecondary">
                  Route still syncing — showing the portion received so far.
                </p>
              </div>
            )}
          </>
        ) : effectiveHasRoute ? (
          <div className="flex items-center px-4 py-3">
            <p className="text-sm text-textSecondary">
              Route data not yet synced
            </p>
          </div>
        ) : (
          <div className="flex items-center px-4 py-3">
            <p className="text-sm text-textSecondary">
              No GPS route available for this run
            </p>
          </div>
        )}
      </div>

              )}

              {displayWorkout.isRunLike && (predictionImpact || ctlImpact || currentEstimateImpact) && (
                <details className="rounded-2xl border border-border bg-card p-4">
                  <summary className="cursor-pointer text-sm font-semibold text-textPrimary">Model estimates</summary>
                  <p className="mt-2 text-sm text-textSecondary">Model outputs for race performance and training load. Treat them as estimates.</p>
                  <RunImpactSection
                    currentEstimate={currentEstimateImpact}
                    hrEnhancedEstimate={hrEnhancedImpact}
                    prediction={
                      predictionImpact && activeRace
                        ? {
                            impact: predictionImpact,
                            raceName: activeRace.name,
                            raceDateIso: activeRace.raceDate,
                          }
                        : null
                    }
                    ctl={ctlImpact}
                  />
                </details>
              )}
            </>),
        performance: (<>
              <div className="grid grid-cols-2 gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-4">
          <StatBlock
            label="Cadence"
            value={
              displayWorkout.cadenceSPM != null
                ? Math.round(displayWorkout.cadenceSPM).toString()
                : "\u2014"
            }
            unit={displayWorkout.cadenceSPM != null ? "spm" : undefined}
          />
          {runEfficiency && (
            <div className="flex flex-col gap-0.5">
              <span className="text-xs text-textSecondary uppercase tracking-wide">
                Efficiency
              </span>
              <EfficiencyScoreBadge
                result={runEfficiency.result}
                baselineRunCount={runEfficiency.baselineRunCount}
              />
            </div>
          )}
              </div>
      <ZoneBreakdown
        points={routePoints}
        hasRoute={effectiveHasRoute}
        maxHR={resolvedMaxHR}
        restingHR={resolvedRestingHR}
        thresholdPaceSecPerMile={userSettings?.thresholdPaceSecPerMile}
        cache={displayWorkout.zoneBreakdown}
        samplesLoading={routeLoading}
      />
      {/* ── Overlaid Analysis Chart (elevation + pace + GAP + HR) ─
          Renders from the persisted decimated cache while the route
          subcollection is still loading; switches to the raw points (with the
          GAP overlay) once they arrive. */}
      {effectiveHasRoute &&
        (routePoints.length > 1 || displayWorkout.overlayChartCache) && (
          <RunOverlayChart
            points={routePoints}
            perPointGap={runGap.perPointGap}
            cache={displayWorkout.overlayChartCache}
          />
        )}

              {!effectiveHasRoute && <p className="rounded-xl border border-border bg-card p-4 text-sm text-textSecondary">
                Route-based performance charts are unavailable for this recording.
              </p>}
            </>),
        splits: (<>
              {!isManual ? <>
      {/* ── Mile Splits ────────────────────────────────────── */}
      <MileSplitsTable
        splits={mileSplits}
        routeLoading={routeLoading}
        hasRoute={effectiveHasRoute}
        gapPerMile={gapPerMile}
        hrTarget={hrTarget}
      />

      {/* ── Pace & HR Charts ───────────────────────────────── */}
      <MileSplitCharts
        splits={mileSplits}
        hasRoute={effectiveHasRoute}
      />
              </> : <p className="rounded-xl border border-border bg-card p-4 text-sm text-textSecondary">
                Manual runs have no recorded splits.
              </p>}
              <section className="rounded-xl border border-border bg-card p-4">
                <h2 className="font-semibold">Device laps</h2>
                {direct?.laps?.length?<ol>{direct.laps.map(lap=><li key={lap.lapIndex}>
                  Lap {lap.lapIndex+1} · Timer {formatDuration(lap.timerSeconds)} · Elapsed {formatDuration(lap.elapsedSeconds)}
                  {lap.distanceM!=null&&" · "+(lap.distanceM/1609.344).toFixed(2)+" mi"}
                  {lap.avgHeartRate!=null&&" · "+lap.avgHeartRate+" bpm"}
                </li>)}</ol>:<p className="mt-1 text-sm text-textSecondary">Device lap evidence is unavailable for this recording.</p>}
              </section>
            </>),
        comparisons: (
          <>
            {displayWorkout.isRunLike && (
              <section aria-label="Training contribution" className="rounded-2xl border border-border bg-card p-5">
                <h2 className="text-sm font-semibold text-textPrimary">Training contribution</h2>
                <p className="mt-1 text-sm text-textSecondary">
                  {isExcluded ? "Excluded from training totals." : (
                    <>
                      {contributionMiles === null ? "Recorded distance unavailable." : contributionMiles.toFixed(2) + " mi in weekly mileage"}
                      {planMatchLabel && " · " + planMatchLabel}
                    </>
                  )}
                </p>
              </section>
            )}
            <section aria-label="Run Durability" className="rounded-2xl border border-border bg-card p-5">
              <h2 className="text-sm font-semibold text-textPrimary">Run Durability</h2>
              <p className="mt-1 text-sm text-textSecondary">Unavailable. This run has no qualified durability evidence.</p>
            </section>
            {routePerformance && routeDistanceMiles != null && (
              <RoutePerformanceSection
                performance={routePerformance}
                matchedRuns={matchedSummaries}
                currentRunId={workoutId}
                routeDistanceMiles={routeDistanceMiles}
              />
            )}
          </>
        ),
      }} />
    </div>
  );
}
