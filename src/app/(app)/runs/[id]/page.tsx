"use client";

import { buildDeployment } from "@/lib/deployment";
import React, { useState, useEffect, useMemo, useRef, useCallback, useLayoutEffect } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { ArrowLeft, ChevronDown, ChevronRight, MapPin, Pencil, RotateCcw } from "lucide-react";

import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { GarminSplitView } from "@/components/GarminSplitView";
import { garminSplitHrEnabled } from "@/utils/garminSplitHrGate";
import { MileSplitsTable } from "@/components/MileSplitsTable";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import { ZoneBreakdown } from "@/components/ZoneBreakdown";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { LoadErrorNotice } from "@/components/ui/LoadErrorNotice";
import { ManualActivityModal } from "@/components/manualActivity/ManualActivityModal";
import { ManualSourceBadge } from "@/components/manualActivity/ManualSourceBadge";
import {hrTimedSamplesFromStream} from "@/utils/hrTarget";
import { effectivePRBadges } from "@/utils/prComputation";
import { standingWorkoutWrites } from "@/services/workoutAuthorityMode";
import { garminSettledDetail } from "@/services/garminSyncClient";
import { routineEnabled } from "@/services/routineRuns";
import { GuardedManualDelete } from "@/components/manualActivity/GuardedManualDelete";
import { guardedManualActivity, useManualActivityActions } from "@/hooks/useManualActivityActions";
import { MetricBadge } from "@/components/ui/MetricBadge";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { RunDetailTabs } from "@/components/runs/RunDetailTabs";
import { EfficiencyScoreBadge } from "@/components/runs/EfficiencyScoreBadge";
import { WeatherTile } from "@/components/runs/WeatherTile";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { RoutePerformanceSection } from "@/components/runs/RoutePerformanceSection";
import { RunImpactSection } from "@/components/runs/RunImpactSection";
import { DetailBadge, DetailCard, DetailLine, DetailMetric } from "@/components/detail/DetailPrimitives";
import {
  computeRunWeeklyContribution,
  extractValidBestEfforts,
  resolveDetailTrainingLoad,
  selectSimilarRuns,
} from "@/components/detail/detailHelpers";
import s from "@/components/detail/detail.module.css";
import { settledGarminIdentity } from "@/utils/garminWorkout";
import { detailDurability, RunningMetrics } from "@/components/detail/RunEvidence";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { usePlanNavigation } from "@/contexts/PlanNavigationContext";
import { PlanDiscardDialog } from "@/components/ui/redesign/PlanDiscardDialog";
import { DIRECT_WRITE_LIMIT_MS, SAVE_UNCONFIRMED, useSaveWithFeedback } from "@/hooks/useSaveWithFeedback";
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
  if (!/^\d+:(?:[0-5]?\d:)?[0-5]?\d(?:\.\d+)?$/.test(s.trim())) return null;
  const parts = s.split(":").map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

const ENTRIES_KEPT = `${SAVE_UNCONFIRMED} Your entries are still here.`;
const SHOE_UNCONFIRMED = "The run details were saved, but the shoe change wasn't confirmed. Try again.";

// The server's own limits (ownerWorkoutOverride.server.ts). A legacy client write has none.
const MAX_OVERRIDE_MILES = 500;
const MAX_OVERRIDE_SECONDS = 86_400;

interface EditForm { distance: string; duration: string; type: string }
interface FieldErrors { distance?: string; duration?: string }

/** Who a save belongs to, fixed at the click. A later session must not publish it. */
interface RunSave { uid: string; workoutId: string; isCurrent: () => boolean }

interface EditSave extends RunSave {
  changes: Partial<WorkoutOverrideFields>;
  form: EditForm;
  shoeId: string | null;
  shoeChanged: boolean;
  /** The edit this save came from: openEdit starts a new one. */
  basis: EditForm | null;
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
    withdrawnWorkoutIds,
    overrides: sharedOverrides,
    workoutsResolution,
    overridesResolution,
    workoutsHistoryComplete,
    sourceHasLoaded,
    patchOverrides,
    refreshWorkouts,
  } = useAppData();
  const sharedParent = sharedWorkouts.find((candidate) => candidate.workoutId === workoutId);
  const sharedPublicationBasis = sharedParent && workoutPublicationBasis(sharedParent);
  const withdrawn = withdrawnWorkoutIds?.has(workoutId) || sharedParent?.publicationStatus === "withdrawn";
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
  // The run whose last read threw. A failed read is not a missing run.
  const [failedLoadId, setFailedLoadId] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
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
  const editBasis = useRef<EditForm | null>(null);
  // The same values as editBasis, as state, so the leave warning can compare during render.
  const [editBaseline, setEditBaseline] = useState<EditForm | null>(null);
  const [formDistance, setFormDistance] = useState("");
  const [formDuration, setFormDuration] = useState("");
  const [formRunType, setFormRunType] = useState("");
  const [selectedShoeId, setSelectedShoeId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  // The run details of this edit are saved, so a failure can only be the shoe.
  const [detailsSaved, setDetailsSaved] = useState(false);

  const detailsSave = useSaveWithFeedback<EditSave, WorkoutOverride | null>(
    (edit) => saveOverrideFields(edit.uid, edit.workoutId, edit.changes),
    {
      message: ENTRIES_KEPT,
      onSaved: (persisted, edit) => {
        if (!edit.isCurrent()) return;
        setOverride(persisted);
        patchOverrides((previous) => withPersistedOverride(previous, edit.workoutId, persisted));
        // From here a retry sends only the shoe.
        editBasis.current = edit.form;
        setEditBaseline(edit.form);
        setDetailsSaved(true);
        finishEdit({ ...edit, basis: edit.form });
      },
    }
  );
  const shoeSave = useSaveWithFeedback<EditSave>(
    (edit) => saveManualAssignments(edit.uid, { [edit.workoutId]: edit.shoeId }),
    {
      message: ENTRIES_KEPT,
      timeLimitMs: DIRECT_WRITE_LIMIT_MS,
      onSaved: (_, edit) => {
        // A write can land after the time limit. Do not close a newer edit or drop newer entries.
        const unchanged = edit.basis === editBasis.current && edit.shoeId === selectedShoeId &&
          edit.form.distance === formDistance && edit.form.duration === formDuration && edit.form.type === formRunType;
        if (unchanged) setIsEditing(false);
      },
    }
  );
  const resetSave = useSaveWithFeedback<RunSave, WorkoutOverride | null>(
    (run) => resetOverrideFields(run.uid, run.workoutId),
    {
      message: isEditing ? ENTRIES_KEPT : SAVE_UNCONFIRMED,
      onSaved: (persisted, run) => {
        if (!run.isCurrent()) return;
        setOverride(persisted);
        patchOverrides((previous) => withPersistedOverride(previous, run.workoutId, persisted));
        setIsEditing(false);
      },
    }
  );
  const saving = detailsSave.saving || shoeSave.saving || resetSave.saving;
  const shoeError = shoeSave.error && detailsSaved ? SHOE_UNCONFIRMED : shoeSave.error;
  const editError = saving ? null : detailsSave.error ?? shoeError;

  function finishEdit(edit: EditSave) {
    if (edit.shoeChanged) void shoeSave.run(edit);
    else setIsEditing(false);
  }

  // Exclude state
  const [showExcludeConfirm, setShowExcludeConfirm] = useState(false);
  const excludeSave = useSaveWithFeedback<RunSave, WorkoutOverride>(
    (run) => excludeWorkout(run.uid, run.workoutId),
    {
      message: SAVE_UNCONFIRMED,
      onSaved: (persisted, run) => {
        if (!run.isCurrent()) return;
        setOverride(persisted);
        patchOverrides((prev) => ({ ...prev, [run.workoutId]: persisted }));
        setShowExcludeConfirm(false);
      },
    }
  );
  const restoreSave = useSaveWithFeedback<RunSave, WorkoutOverride | null>(
    (run) => restoreWorkout(run.uid, run.workoutId),
    {
      message: SAVE_UNCONFIRMED,
      onSaved: (persisted, run) => {
        if (!run.isCurrent()) return;
        setOverride(persisted);
        patchOverrides((previous) => withPersistedOverride(previous, run.workoutId, persisted));
      },
    }
  );
  const excluding = excludeSave.saving || restoreSave.saving;

  // Unsaved-changes warning for the edit form: dirty only when Save would write something.
  const editHasChanges = isEditing && editBaseline !== null && (
    formDistance !== editBaseline.distance ||
    formDuration !== editBaseline.duration ||
    formRunType !== editBaseline.type ||
    selectedShoeId !== (assignments[workoutId] ?? null) ||
    shoeSave.error !== null
  );
  const editSaving = detailsSave.saving || shoeSave.saving;
  const leave = usePlanNavigation(editHasChanges, editSaving);

  // A link is held while a save runs: leaving would skip the shoe write that follows.
  function guardLink(href: string) {
    return (event: { preventDefault: () => void }) => {
      if (!editHasChanges && !editSaving) return;
      event.preventDefault();
      if (!editSaving) leave.guardNavigation(() => router.push(href));
    };
  }

  // Compute mile splits unconditionally (before early returns) to satisfy Rules of Hooks
  const displayWorkoutForSplits = workout ? applyOverride(workout, override) : null;
  const direct = workout?.sourceProvider === "garmin"
    ? workout as import("@/utils/effectiveRunHistory").QualifiedRun : undefined;
  // GPS suffices for the map and pace. Reserve altitude-complete points for
  // elevation, the overlay and GAP. Neither path may span a distance break.
  const projection = direct?.projection;
  const geometry = projection?.geometry.status === "available" && !projection.distanceBreaks.length
    ? projection.geometry.values : routePoints;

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
      // The Garmin display owns its windows and never feeds the cache writer.
      if (direct && garminSplitHrEnabled()) return [];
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
      if (geometry.length < 2 || !displayWorkoutForSplits) return [];
      const computed = computeMileSplits(
        geometry,
        displayWorkoutForSplits.avgHeartRate,
        displayWorkoutForSplits.distanceMiles
      );
      // Merge in per-mile HR from iOS-synced subcollection
      return computed.map((split) => ({
        ...split,
        avgBpm: perMileHR[split.mile] ?? undefined,
      }));
    },
    [cachedSplits, geometry, displayWorkoutForSplits, perMileHR, direct]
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
    setFailedLoadId(null);
    // AppData removes withdrawn rows. Do not fetch the retired detail again.
    if (withdrawn) {
      setWorkout(null);
      setLoading(false);
      return;
    }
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
        if (isCurrent()) setFailedLoadId(workoutId);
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

      // Everything below this point is enrichment or cache persistence.
      if (buildDeployment() === "preview") return;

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
  }, [uid, workoutId, isCurrentPage, sharedPublicationBasis, withdrawn, loadAttempt]);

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
        if (buildDeployment() === "preview") {
          setClusterBackfillDone(true);
          return;
        }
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
      clusterRuns && allOverrides
        ? toMatchedRunSummaries(selectEffectiveWorkouts(clusterRuns, allOverrides), resolvedMaxHR, resolvedRestingHR)
        : [],
    [clusterRuns, allOverrides, resolvedMaxHR, resolvedRestingHR]
  );

  const routePerformance = useMemo(
    () => computeRoutePerformance(workoutId, matchedSummaries),
    [workoutId, matchedSummaries]
  );

  // The route's nominal distance = the fastest matched run's distance (the
  // same "representative run" rule clusterRoutesGeographic used).
  const routeDistanceMiles = routePerformance?.bestEfforts[0]?.distanceMiles ?? null;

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
    if (buildDeployment() === "preview") return;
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

  const hrTimedSamples=useMemo(()=>{
    const hr=direct?.projection?.hrStream;
    return direct?(hr?.status==="available"?hrTimedSamplesFromStream(hr.values):null):nativeSamples;
  },[direct,nativeSamples]);
  const badges = useMemo(() => {
    if (!routineEnabled() && !sharedWorkouts.some(w => w.isRunLike && w.sourceProvider === "garmin")) return;
    return effectivePRBadges(effectiveSharedWorkouts, workoutsHistoryComplete &&
      workoutsResolution === "success" && overridesResolution === "success");
  }, [sharedWorkouts, effectiveSharedWorkouts, workoutsHistoryComplete, workoutsResolution, overridesResolution]);
  const currentBadges = direct && sharedPublicationBasis !== workoutPublicationBasis(direct)
    ? [] : badges?.get(workoutId) ?? (badges ? [] : undefined);
  const timeAbove = useMemo(() => {
    if (!timeAboveEligible || hrTarget?.maxBpm == null || !hrTimedSamples) {
      return null;
    }
    const pct = percentTimeAbove(hrTimedSamples, hrTarget.maxBpm);
    return pct == null ? null : { pct, capBpm: hrTarget.maxBpm };
  }, [timeAboveEligible, hrTarget, hrTimedSamples]);

  // Shown by every view: the guard stays registered while the page reloads or loses the run.
  const leaveDialog = (
    <PlanDiscardDialog
      isOpen={leave.showNavWarning}
      title="Leave without saving?"
      message="Your changes to this run have not been saved."
      confirmLabel="Leave"
      onConfirm={leave.confirmNav}
      onCancel={leave.cancelNav}
    />
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoadingSpinner size="lg" />
        {leaveDialog}
      </div>
    );
  }

  const goBack = () => { if (!editSaving) leave.guardNavigation(() => router.back()); };
  // A copy of this run already on screen stays there when a re-read fails.
  const sharedReadFailed = routineEnabled() && workout?.sourceProvider === "garmin" && workoutsResolution === "error";
  if (sharedReadFailed || (failedLoadId === workoutId && workout?.workoutId !== workoutId)) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center justify-center min-h-64 gap-3">
        <LoadErrorNotice message="This workout could not be loaded. Check your connection and try again."
          onRetry={() => {
            if (sharedReadFailed) void refreshWorkouts();
            setLoadAttempt((attempt) => attempt + 1);
          }} />
        <button onClick={goBack} className="min-h-11 text-primary text-sm font-medium">
          Go back
        </button>
        {leaveDialog}
      </div>
    );
  }

  if (!workout || withdrawn || (direct && sharedParent && sharedPublicationBasis !== workoutPublicationBasis(direct)) ||
      (routineEnabled() && workout.sourceProvider==="garmin" && (!sharedParent || !workoutsHistoryComplete))) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <p className="text-textSecondary">Workout not found</p>
        <button
          onClick={goBack}
          className="text-primary text-sm font-medium"
        >
          Go back
        </button>
        {leaveDialog}
      </div>
    );
  }

  // Apply override for display
  // Repairs preserve the detail revision. Follow metric-only snapshots without
  // replacing local edits, lap data or the current trace.
  const currentWorkout = sharedParent?.sourceProvider === "garmin" && sharedPublicationBasis === workoutPublicationBasis(workout)
    ? { ...workout, garminHrDrift: sharedParent.garminHrDrift, calories: sharedParent.calories, trainingLoadV2: sharedParent.trainingLoadV2,
      garminHrZones: sharedParent.garminHrZones,
      trainingLoadMethod: sharedParent.trainingLoadMethod, trainingLoadPublicationBasis: sharedParent.trainingLoadPublicationBasis }
    : workout;
  const displayWorkout = applyOverride(currentBadges ? { ...currentWorkout, prBadges: currentBadges } : currentWorkout, override);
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
    deriveEffectiveHasRoute(displayWorkout.hasRoute, geometry.length) ||
    cachedMapPath != null;
  // A renderable route path exists from either the freshly read points or the
  // cached simplified path (the route-skip render path).
  const hasRoutePath = (direct ? geometry.length >= 2 : geometry.length > 0) || cachedMapPath != null;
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

  // Edit form handlers
  function openEdit() {
    const distance = override?.distanceMilesOverride?.toString() ?? "";
    const duration = override?.durationSecondsOverride != null
      ? formatDuration(override.durationSecondsOverride)
      : "";
    const type = override?.runTypeOverride ?? displayWorkout.displayType;
    editBasis.current = { distance, duration, type };
    setEditBaseline(editBasis.current);
    setFormDistance(distance);
    setFormDuration(duration);
    setFormRunType(type);
    setSelectedShoeId(assignedShoeId);
    setDetailsSaved(false);
    clearEditErrors();
    setIsEditing(true);
  }

  function clearEditErrors() {
    setFieldErrors({});
    detailsSave.clearError();
    shoeSave.clearError();
    resetSave.clearError();
  }

  function handleSave() {
    if (!uid || !workout) return;
    const distance = formDistance ? Number(formDistance) : null;
    const duration = formDuration ? parseDuration(formDuration) : null;
    const type = formRunType !== workout.displayType ? formRunType : null;
    const changes: Partial<WorkoutOverrideFields> = {};
    if (formDistance !== editBasis.current?.distance) changes.distanceMilesOverride = distance;
    if (formDuration !== editBasis.current?.duration) changes.durationSecondsOverride = duration;
    if (formRunType !== editBasis.current?.type) changes.runTypeOverride = type;

    const limited = guardedManualActivity();
    const errors: FieldErrors = {};
    if (changes.distanceMilesOverride != null &&
      (!Number.isFinite(distance) || changes.distanceMilesOverride < 0 ||
        (limited && (changes.distanceMilesOverride === 0 || changes.distanceMilesOverride > MAX_OVERRIDE_MILES)))) {
      errors.distance = limited
        ? `Distance must be more than 0 and no more than ${MAX_OVERRIDE_MILES}.`
        : "Distance cannot be negative.";
    }
    if (changes.durationSecondsOverride !== undefined && formDuration && (duration === null ||
      !Number.isFinite(duration) || (limited && (!Number.isSafeInteger(duration) || duration <= 0 || duration > MAX_OVERRIDE_SECONDS)))) {
      errors.duration = "Enter the duration in a format like 45:30.";
    }
    setFieldErrors(errors);
    if (errors.distance || errors.duration) return;

    const edit: EditSave = {
      uid, workoutId: workout.workoutId, isCurrent: isCurrentPage, changes,
      form: { distance: formDistance, duration: formDuration, type: formRunType },
      shoeId: selectedShoeId,
      // An unconfirmed shoe write may still land, so the current choice is sent again after one.
      shoeChanged: selectedShoeId !== assignedShoeId || shoeSave.error !== null,
      basis: editBasis.current,
    };
    if (Object.keys(changes).length > 0) void detailsSave.run(edit);
    else finishEdit(edit);
  }

  function handleReset() {
    if (uid) void resetSave.run({ uid, workoutId, isCurrent: isCurrentPage });
  }

  function handleExclude() {
    if (uid) void excludeSave.run({ uid, workoutId, isCurrent: isCurrentPage });
  }

  function handleRestore() {
    if (!uid) return;
    resetSave.clearError();
    void restoreSave.run({ uid, workoutId, isCurrent: isCurrentPage });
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
  const detailLoad = resolveDetailTrainingLoad(displayWorkout, resolvedMaxHR, resolvedRestingHR);
  const validBestEfforts = extractValidBestEfforts(displayWorkout.bestEfforts);
  const weeklyContribution = computeRunWeeklyContribution(displayWorkout, effectiveSharedWorkouts);
  const similarRuns = selectSimilarRuns(displayWorkout, effectiveSharedWorkouts, 5);
  const isGarminRun = displayWorkout.sourceProvider === "garmin";

  const providerDistance = isGarminRun && workout.distanceSource === "corrected";
  const editedDistance = override?.distanceMilesOverride != null && originalMiles !== contributionMiles;
  const editedTime = override?.durationSecondsOverride != null && workout.durationSeconds !== displayWorkout.durationSeconds;
  const durationLabel = editedTime ? "Corrected duration" : isManual ? "Manual duration" : "Duration";
  const sourceDuration = workout.durationSeconds > 0 && Number.isFinite(workout.durationSeconds)
    ? formatDuration(workout.durationSeconds) : "—";
  const actualDuration = displayWorkout.durationSeconds > 0 && Number.isFinite(displayWorkout.durationSeconds)
    ? formatDuration(displayWorkout.durationSeconds) : "—";
  const activityTitle = resolveActivityTitle({
    customTitle: displayWorkout.customTitle,
    activityType: displayWorkout.displayType,
    distanceMiles: displayWorkout.distanceMiles,
    matchedPlanEntry,
  });

  const fullDateLabel = startDate.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const detailChanged = sharedParent && !sharedPublicationBasis && (
    sharedParent.startDate.getTime() !== workout.startDate.getTime() ||
    sharedParent.durationSeconds !== workout.durationSeconds ||
    sharedParent.distanceMiles !== workout.distanceMiles ||
    sharedParent.customTitle !== workout.customTitle ||
    sharedParent.notes !== workout.notes ||
    sharedParent.avgHeartRate !== workout.avgHeartRate ||
    sharedParent.calories !== workout.calories ||
    sharedParent.activityType !== workout.activityType
  );
  const publicationChanged = !!direct && !!sharedParent && sharedPublicationBasis !== workoutPublicationBasis(direct);
  const showRecordedMax = direct?.isRunLike && !!settledGarminIdentity(direct);
  const sessionMax = showRecordedMax && !routeLoading && !publicationChanged ? projection?.maxHeartRate : undefined;
  const recordedMax = sessionMax !== undefined && Number.isFinite(sessionMax) &&
    sessionMax > 0 && sessionMax >= (workout.avgHeartRate ?? 0) ? Math.round(sessionMax) : undefined;
  const comparisonUnavailable = workoutsResolution === "error" || overridesResolution === "error"
    ? "Workout history or corrections could not be loaded"
    : workoutsResolution !== "success" || overridesResolution !== "success"
      ? "Waiting for workout history and corrections…"
      : publicationChanged || detailChanged ? "Recording changed. Reload to compare." : null;
  const durability = detailDurability({
    run: displayWorkout, corrected: hasOverrides, excluded: isExcluded, unavailable: comparisonUnavailable,
  });
  // A Garmin observation is separate from the native badge and its rating.
  const driftStr = direct ? durability.value ?? "—" :
    displayWorkout.hrDriftPct != null ? `${displayWorkout.hrDriftPct.toFixed(1)}%` : "—";
  const headerSubtitle = [
    activitySourceLabel(displayWorkout),
    fullDateLabel,
    timeDisplay,
    displayWorkout.displayType,
  ].filter(Boolean).join(" · ");

  // Cached vs live GAP calculation (unchanged basis precedence)
  const useCachedGap =
    override?.distanceMilesOverride == null &&
    override?.durationSecondsOverride == null &&
    displayWorkout.gapSecPerMile != null &&
    displayWorkout.gapSecPerMile > 0 &&
    runGap.runGapSecPerMile <= 0;
  const gapDisplay = useCachedGap
    ? displayWorkout.gapAggregateGradeFlat
      ? { mode: "flat" as const, paceSecPerMile: displayWorkout.gapSecPerMile! }
      : { mode: "value" as const, paceSecPerMile: displayWorkout.gapSecPerMile! }
    : selectGapDisplay(runGap);

  const planBadgeTone = planMatch
    ? planMatch.quality === "partial"
      ? "warning"
      : "success"
    : "neutral";
  const planBadgeText = planMatch
    ? planMatch.quality === "partial"
      ? "Partial"
      : "Matched"
    : planMatchLabel === "Additional run"
      ? "Additional"
      : "Unmatched";

  return (
    <div className={s.page}>
      {isGarminRun && displayWorkout.elapsedSeconds != null && (
        <p className={s.infoBanner}>
          Garmin · Timer {formatDuration(workout.durationSeconds)} · Elapsed {formatDuration(displayWorkout.elapsedSeconds)} · {displayWorkout.calories != null && Number.isFinite(displayWorkout.calories) && displayWorkout.calories >= 0
            ? `Active calories ${Math.round(displayWorkout.calories)} kcal` : "Active energy unavailable"}
        </p>
      )}
      {routeError && (
        <p role="alert" className={s.alertBanner}>
          Route details unavailable: {routeError} No partial route cache was saved.
        </p>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => { if (!editSaving) leave.guardNavigation(() => router.back()); }}
          aria-label="Back"
          className={s.backBtn}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>Back</span>
        </button>

        {(failedLoadId === workoutId || detailChanged) && (
          <LoadErrorNotice
            message={failedLoadId === workoutId
              ? "Could not refresh this run. Showing the previous details."
              : "This run has changed. The details below may be out of date."}
            onRetry={isEditing || isEditingManual || editSaving ? undefined : () => setLoadAttempt(n => n + 1)}
          />
        )}
        <header className={s.pageHeader}>
          <div className={s.titleBlock}>
            <div className={s.titleRow}>
              <h1 className={s.pageTitle}>{activityTitle}</h1>
              <ManualSourceBadge workout={displayWorkout} />
              {hasOverrides && <DetailBadge tone="warning">Edited</DetailBadge>}
              {isExcluded && <DetailBadge tone="danger">Excluded</DetailBadge>}
            </div>
            <p className={s.subtitle}>{headerSubtitle}</p>
          </div>

          {buildDeployment() !== "preview" && <div className={s.actionBar}>
            {isManual ? (
              <>
                <button
                  type="button"
                  onClick={() => setIsEditingManual(true)}
                  className={s.btn}
                  title="Edit activity"
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setManualDeleteError(null); setShowManualDeleteConfirm(true); }}
                  className={`${s.btn} ${s.btnDanger}`}
                >
                  Delete
                </button>
              </>
            ) : (
              !isEditing && (
                <button
                  type="button"
                  onClick={openEdit}
                  className={s.btn}
                  title="Edit workout"
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>Correct</span>
                </button>
              )
            )}
            {isExcluded ? (
              <button
                type="button"
                onClick={handleRestore}
                disabled={excluding}
                className={s.btn}
              >
                Restore
              </button>
            ) : (
              <button
                type="button"
                onClick={() => { excludeSave.clearError(); setShowExcludeConfirm(true); }}
                className={`${s.btn} ${s.btnDanger}`}
              >
                Exclude
              </button>
            )}
          </div>}
        </header>
      </div>

      {manualDeleteError && (
        <p role="alert" className={s.alertBanner}>
          {manualDeleteError}
        </p>
      )}
      {(resetSave.error ?? restoreSave.error) && (
        <p role="alert" className={s.alertBanner}>
          {resetSave.error ?? restoreSave.error}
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
        onCancel={() => { if (!excludeSave.saving) setShowExcludeConfirm(false); }}
        loading={excluding}
        error={excludeSave.error ?? undefined}
      />

      {/* ── Edit Panel ──────────────────────────────────────── */}
      {isEditing && (
        <section aria-label="Edit Workout Data" className={s.card}>
          <div>
            <h2 className={s.cardTitle}>Edit Workout Data</h2>
            <p className={`${s.caption} mt-1`}>
              Your edits apply to this run and its reports. You can reset them to the source values.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="edit-run-distance" className="text-xs text-textSecondary block mb-1">
                Distance (mi)
              </label>
              <input
                type="number"
                step="0.01"
                id="edit-run-distance"
                value={formDistance}
                onChange={(e) => { setFormDistance(e.target.value); setFieldErrors(({ duration }) => ({ duration })); }}
                placeholder={workout.distanceMiles.toFixed(2)}
                aria-invalid={fieldErrors.distance ? true : undefined}
                aria-describedby={fieldErrors.distance ? "edit-distance-error" : undefined}
                className="w-full border border-border rounded-lg px-3 py-2 text-sm bg-surface text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              {fieldErrors.distance && (
                <p id="edit-distance-error" role="alert" className="mt-1 text-sm text-danger">{fieldErrors.distance}</p>
              )}
              <span className="text-[11px] text-textSecondary mt-1 block">
                Original: {workout.distanceMiles.toFixed(2)} mi
              </span>
            </div>
            <div>
              <label htmlFor="edit-run-duration" className="text-xs text-textSecondary block mb-1">
                Duration (H:MM:SS or M:SS)
              </label>
              <input
                type="text"
                id="edit-run-duration"
                value={formDuration}
                onChange={(e) => { setFormDuration(e.target.value); setFieldErrors(({ distance }) => ({ distance })); }}
                placeholder={formatDuration(workout.durationSeconds)}
                aria-invalid={fieldErrors.duration ? true : undefined}
                aria-describedby={fieldErrors.duration ? "edit-duration-error" : undefined}
                className="w-full border border-border rounded-lg px-3 py-2 text-sm bg-surface text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              {fieldErrors.duration && (
                <p id="edit-duration-error" role="alert" className="mt-1 text-sm text-danger">{fieldErrors.duration}</p>
              )}
              <span className="text-[11px] text-textSecondary mt-1 block">
                Original: {formatDuration(workout.durationSeconds)}
              </span>
            </div>
          </div>

          {workout.isRunLike && (
            <fieldset>
              <legend className="text-xs text-textSecondary block mb-1.5">
                Run Type
              </legend>
              <div className="flex gap-2 flex-wrap">
                {["Run", "Treadmill Run", "OTF", "Long Run"].map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={formRunType === type}
                    onClick={() => setFormRunType(type)}
                    className={`min-h-9 px-3 py-1.5 text-xs font-semibold rounded-full transition-colors ${
                      formRunType === type
                        ? "bg-primary text-white"
                        : "border border-border text-textSecondary hover:text-textPrimary"
                    }`}
                  >
                    {type}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          <div>
            <label htmlFor="edit-run-shoe" className="text-xs text-textSecondary block mb-1">
              Shoe
            </label>
            {assignableShoes.length === 0 ? (
              <p className="text-sm text-textSecondary">
                No shoes registered —{" "}
                <Link href="/shoes" onNavigate={guardLink("/shoes")} className={s.linkBtn}>
                  add shoes on the Shoes page
                </Link>
              </p>
            ) : (
              <select
                id="edit-run-shoe"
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
            <p className="text-sm text-primary font-medium">
              New pace: {previewPace} /mi
            </p>
          )}

          {editError && <p role="alert" className={s.alertBanner}>{editError}</p>}

          <div className="flex flex-wrap gap-2 pt-3 border-t border-border">
            <button
              type="button"
              onClick={() => { clearEditErrors(); setIsEditing(false); }}
              disabled={saving}
              className={s.btn}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className={`${s.btn} ${s.btnPrimary}`}
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
            {hasOverrides && (
              <button
                type="button"
                onClick={handleReset}
                disabled={saving}
                className={`${s.btn} ml-auto`}
              >
                <RotateCcw size={14} aria-hidden="true" />
                Reset to Original
              </button>
            )}
          </div>
        </section>
      )}

      {/* ── Persistent Summary Card ──────────────────────────── */}
      <section aria-label="Run summary" className={s.card}>
        <div className={s.metrics}>
          <DetailMetric
            label={editedDistance ? "Corrected distance" : "Distance"}
            value={contributionMiles !== null ? contributionMiles.toFixed(2) : "\u2014"}
            unit={contributionMiles !== null ? "mi" : undefined}
            sublabel={
              providerDistance && !editedDistance && contributionMiles !== null ? "Garmin corrected distance" : undefined
            }
          />
          <DetailMetric
            label="Pace"
            value={displayWorkout.avgPaceSecPerMile ? formatPace(displayWorkout.avgPaceSecPerMile) : "\u2014"}
            unit={displayWorkout.avgPaceSecPerMile ? "/mi" : undefined}
          />
          <DetailMetric
            label={editedTime ? "Corrected time" : isGarminRun ? "Timer" : "Duration"}
            value={actualDuration}
            sublabel={
              displayWorkout.elapsedSeconds != null &&
              displayWorkout.elapsedSeconds !== workout.durationSeconds
                ? `Elapsed ${formatDuration(displayWorkout.elapsedSeconds)}`
                : undefined
            }
          />
          <DetailMetric
            label="Avg HR"
            value={displayWorkout.avgHeartRate ? Math.round(displayWorkout.avgHeartRate) : "\u2014"}
            unit={displayWorkout.avgHeartRate ? "bpm" : undefined}
          />
          {showRecordedMax && (
            <DetailMetric
              label="Recorded max HR"
              value={recordedMax ?? (routeLoading ? "Loading…" : "Unavailable")}
              unit={recordedMax !== undefined ? "bpm" : undefined}
              unavailable={recordedMax === undefined}
            />
          )}
          <DetailMetric
            label="Training Web Load"
            value={detailLoad ? detailLoad.score : "Unavailable"}
            unit={detailLoad ? "pts" : undefined}
            sublabel={detailLoad ? detailLoad.methodLabel : undefined}
            unavailable={!detailLoad}
          />
        </div>

        {hasOverrides && (
          <div className={s.divider}>
            <DetailLine
              label={providerDistance ? "Before your edit · Garmin corrected distance" : isManual ? "Manual entry before edit" : "Before your edit"}
              value={
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  <span>
                    {originalMiles !== null ? `${originalMiles.toFixed(2)} mi` : "—"} · {sourceDuration} · {workout.displayType}
                  </span>
                  {buildDeployment() !== "preview" && !isManual && (
                    <button
                      type="button"
                      onClick={handleReset}
                      disabled={saving}
                      className={s.linkBtn}
                    >
                      Reset
                    </button>
                  )}
                </span>
              }
            />
          </div>
        )}
      </section>

      <RunDetailTabs
        key={workoutId}
        panels={{
          overview: (
            <>
              <div className={s.twoCol}>
                <DetailCard
                  title="Plan & Actual"
                  ariaLabel="Plan & Actual"
                  action={<DetailBadge tone={planBadgeTone}>{planBadgeText}</DetailBadge>}
                >
                  {planMatch && activeRunningPlan ? (
                    <div className={s.lineList}>
                      <Link
                        href={`/plans?id=${encodeURIComponent(activeRunningPlan.id)}`}
                        onNavigate={guardLink(`/plans?id=${encodeURIComponent(activeRunningPlan.id)}`)}
                        className={s.linkBtn}
                      >
                        {activeRunningPlan.name}
                        {planMatch.entry.workoutType ? ` · ${planMatch.entry.workoutType}` : ""}
                      </Link>
                      {Number.isFinite(planMatch.entry.distanceMiles) && planMatch.entry.distanceMiles > 0 && (
                        <DetailLine
                          label="Planned"
                          value={
                            `${planMatch.entry.distanceMiles.toFixed(1)} mi` +
                            (planMatch.entry.paceTarget ? ` · ${planMatch.entry.paceTarget} /mi` : "")
                          }
                        />
                      )}
                      <DetailLine
                        label="Actual"
                        value={
                          `${contributionMiles !== null ? `${contributionMiles.toFixed(2)} mi` : "—"}` +
                          (displayWorkout.avgPaceSecPerMile
                            ? ` · ${formatPace(displayWorkout.avgPaceSecPerMile)} /mi`
                            : "")
                        }
                      />
                      <DetailLine
                        label={durationLabel}
                        value={actualDuration}
                      />
                      {planMatch.entry.description && (
                        <p className={s.caption}>{planMatch.entry.description}</p>
                      )}
                    </div>
                  ) : (
                    <div className={s.lineList}>
                      <p className={s.bodyText}>{planMatchLabel ?? "Plan association unavailable"}</p>
                      <DetailLine
                        label={durationLabel}
                        value={actualDuration}
                      />
                    </div>
                  )}
                </DetailCard>

                <DetailCard title="Training Effect" ariaLabel="Training Effect">
                  {/* TW-03B-10: the scores are never recorded for these runs, so they sit
                      behind one disclosure instead of two large "Unavailable" tiles. */}
                  <div className={s.lineList}>
                    <DetailLine
                      label="Activity calories"
                      value={
                        displayWorkout.calories != null && Number.isFinite(displayWorkout.calories) &&
                          (displayWorkout.calories > 0 || (isGarminRun && displayWorkout.calories === 0))
                            ? `${Math.round(displayWorkout.calories)} kcal`
                            : "Unavailable"
                      }
                    />
                  </div>
                  <details className={s.divider}>
                    <summary className="flex min-h-6 cursor-pointer items-center text-sm text-textSecondary hover:text-textPrimary">
                      Aerobic, anaerobic and benefit scores · Unavailable
                    </summary>
                    <div className={`${s.lineList} mt-2`}>
                      <DetailLine label="Aerobic (out of 5)" value="Unavailable" />
                      <DetailLine label="Anaerobic (out of 5)" value="Unavailable" />
                      <DetailLine label="Primary Training Benefit" value="Unavailable" />
                    </div>
                    <p className={`${s.caption} mt-2`}>
                      Aerobic and anaerobic effects unavailable for this run.
                    </p>
                  </details>
                </DetailCard>
              </div>

              {/* ── Heart rate vs target (only when matched plan entry defines a target) ── */}
              {planMatch && hrTarget && (
                <HrTargetCard
                  target={hrTarget}
                  avgHr={displayWorkout.avgHeartRate}
                  isWholeRunWorkout={planMatch.entry.workoutType === "tempo"}
                  timeAbove={timeAbove}
                  timeAboveLoading={hrSamplesLoading}
                />
              )}

              {/* ── Running metrics ──────────────────────────────────── */}
              <DetailCard title="Running metrics" ariaLabel="Running metrics">
                <div className={s.metrics}>
                  <DetailMetric
                    label="GAP"
                    value={gapDisplay.mode === "none" ? "\u2014" : formatPace(gapDisplay.paceSecPerMile)}
                    unit={gapDisplay.mode === "none" ? undefined : "/mi"}
                    sublabel={gapDisplay.mode === "flat" ? "flat" : undefined}
                  />
                  <DetailMetric
                    label="Cadence"
                    value={displayWorkout.cadenceSPM != null ? Math.round(displayWorkout.cadenceSPM) : "\u2014"}
                    unit={displayWorkout.cadenceSPM != null ? "spm" : undefined}
                  />
                  <div className={s.metric}>
                    <span className={s.metricLabel}>Efficiency</span>
                    <div className="pt-0.5">
                      {runEfficiency ? (
                        <EfficiencyScoreBadge
                          result={runEfficiency.result}
                          baselineRunCount={runEfficiency.baselineRunCount}
                        />
                      ) : (
                        <span className={`${s.metricValue} ${s.metricValueMuted}`}>{"\u2014"}</span>
                      )}
                    </div>
                  </div>
                  <div className={s.metric}>
                    <span className={s.metricLabel}>
                      HR Drift
                      <InfoTooltip
                        ariaLabel="About HR Drift"
                        content={direct ? (
                          <p>Training Quality compares average heart rate in the first and second halves of a qualifying outdoor run of at least 6 miles. Positive drift means heart rate rose.</p>
                        ) : (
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
                        )}
                      />
                    </span>
                    <div className="pt-0.5">
                      <MetricBadge
                        label="Drift"
                        value={driftStr}
                        level={direct ? "neutral" : getDriftBadgeLevel(displayWorkout)}
                      />
                    </div>
                  </div>
                  <DetailMetric
                    label="Total Ascent"
                    value={
                      displayWorkout.elevationGainM != null
                        ? Math.round(displayWorkout.elevationGainM * 3.28084)
                        : "\u2014"
                    }
                    unit={displayWorkout.elevationGainM != null ? "ft" : undefined}
                    sublabel={netElevationLabel}
                  />
                </div>

                {!isManual && (editedDistance || providerDistance) && (
                  <p className={s.caption}>
                    With enough GPS coverage, the app can recalculate mile splits using corrected distance.
                    Original GPS samples and device laps stay unchanged.
                  </p>
                )}

                <div className={`${s.divider} ${s.lineList}`}>
                  {displayWorkout.elapsedSeconds != null ? (
                    <DetailLine
                      label={isManual ? "Manual time / elapsed" : "Recorded timer / elapsed"}
                      value={`${sourceDuration} · ${formatDuration(displayWorkout.elapsedSeconds)}`}
                    />
                  ) : (
                    <DetailLine
                      label={isManual ? "Manual duration" : "Recorded duration"}
                      value={sourceDuration}
                    />
                  )}
                  <DetailLine label="Date & Time" value={dateTimeDisplay} />
                  <DetailLine
                    label="Shoes"
                    value={
                      <span className="inline-flex flex-wrap items-center justify-end gap-2">
                        {assignedShoe ? (
                          <span>
                            {shoeName}
                            {assignedShoe.brand && assignedShoe.name ? ` · ${assignedShoe.brand}` : ""}
                          </span>
                        ) : (
                          <span className="text-textSecondary font-normal italic">
                            {assignments[workout.workoutId] === null ? "No shoe selected" : "No shoe assigned"}
                          </span>
                        )}
                        {buildDeployment() !== "preview" && !isManual && !isEditing && (
                          <button type="button" onClick={openEdit} className={s.linkBtn}>
                            {assignedShoe ? "Change" : "Assign"}
                          </button>
                        )}
                      </span>
                    }
                  />
                  {displayWorkout.weather && (
                    <div className="pt-1 flex flex-wrap items-start justify-between gap-3">
                      <span className={s.lineLabel}>Recorded weather</span>
                      <WeatherTile weather={displayWorkout.weather} />
                    </div>
                  )}
                </div>
              </DetailCard>

              {/* ── PR Badges ───────────────────────────────────────── */}
              {displayWorkout.prBadges && displayWorkout.prBadges.length > 0 && (
                <div className="flex flex-wrap gap-2" aria-label="Personal records">
                  {displayWorkout.prBadges.map((badge) => (
                    <DetailBadge key={badge} tone="warning">
                      🏅 {badge}
                    </DetailBadge>
                  ))}
                </div>
              )}

              {/* ── Best Efforts (saved effort evidence only) ────────── */}
              {validBestEfforts.length > 0 && (
                <DetailCard title="Best efforts" ariaLabel="Best efforts">
                  <div className={s.tableWrap}>
                    <table className={s.table}>
                      <thead>
                        <tr>
                          <th>Distance</th>
                          <th className={s.numCell}>Time</th>
                          <th className={s.numCell}>Pace</th>
                        </tr>
                      </thead>
                      <tbody>
                        {validBestEfforts.map((effort) => (
                          <tr key={effort.key}>
                            <td className="font-medium">{effort.label}</td>
                            <td className={s.numCell}>{formatDuration(Math.round(effort.timeSeconds))}</td>
                            <td className={s.numCell}>{formatPace(effort.paceSecPerMile)} /mi</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className={s.caption}>Saved effort evidence · original distance stream</p>
                </DetailCard>
              )}

              {isManual && displayWorkout.notes && (
                <DetailCard title="Notes" ariaLabel="Notes">
                  <p className="whitespace-pre-wrap text-sm text-textPrimary leading-relaxed">
                    {displayWorkout.notes}
                  </p>
                </DetailCard>
              )}

              {/* ── Route (on-demand) ───────────────────────────────── */}
              <DetailCard title="Route" ariaLabel="Route">
                {buildDeployment() === "preview" ? (
                  <div className={s.insetNotice}>Maps are disabled in this preview.</div>
                ) : isManual ? (
                  <div className={s.insetNotice}>
                    Manually entered — no GPS route, splits, or elevation were recorded for this run.
                  </div>
                ) : routeLoading ? (
                  <div className="h-12 bg-surface rounded-lg animate-pulse" />
                ) : effectiveHasRoute && hasRoutePath ? (
                  <div className="flex flex-col gap-3">
                    <button
                      type="button"
                      aria-expanded={mapOpenFor === workoutId}
                      onClick={() => setMapOpenFor(mapOpenFor === workoutId ? null : workoutId)}
                      className={s.routeToggleBtn}
                    >
                      <MapPin size={16} aria-hidden="true" />
                      <span>{mapOpenFor === workoutId ? "Hide route map" : "Show route map"}</span>
                    </button>
                    {mapOpenFor === workoutId && (
                      <div className="rounded-xl overflow-hidden border border-border">
                        <RunMap
                          points={geometry}
                          simplifiedPath={cachedMapPath ?? undefined}
                        />
                      </div>
                    )}
                    {routeSyncing && (
                      <p className={s.caption}>
                        Route still syncing — showing the portion received so far.
                      </p>
                    )}
                  </div>
                ) : effectiveHasRoute ? (
                  <div className={s.insetNotice}>{direct ? "Continuous GPS route unavailable" : "Route data not yet synced"}</div>
                ) : (
                  <div className={s.insetNotice}>No GPS route available for this run</div>
                )}
              </DetailCard>

              {/* ── Secondary Model Estimates Disclosure (closed by default) ── */}
              {displayWorkout.isRunLike && (predictionImpact || ctlImpact || currentEstimateImpact) && (
                <details className={s.detailsCard}>
                  <summary className={s.detailsSummary}>
                    <span>Model estimates</span>
                    <ChevronDown size={16} aria-hidden="true" className="text-textSecondary shrink-0" />
                  </summary>
                  <div className={s.detailsBody}>
                    <p className={s.caption}>
                      Model outputs for race performance and training load. Treat them as estimates.
                    </p>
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
                  </div>
                </details>
              )}
            </>
          ),
          performance: (
            <>
              <DetailCard title="Running dynamics" ariaLabel="Running dynamics">
                <RunningMetrics
                  run={displayWorkout}
                  projection={projection}
                  loading={routeLoading}
                  changed={publicationChanged}
                />
                {runEfficiency && (
                  <div className={s.divider}>
                    <DetailLine
                      label="Efficiency"
                      value={
                        <EfficiencyScoreBadge
                          result={runEfficiency.result}
                          baselineRunCount={runEfficiency.baselineRunCount}
                        />
                      }
                    />
                  </div>
                )}
                <p className={s.caption}>
                  {direct && "Power and running dynamics come from the original Garmin session when recorded. "}
                  W/kg and power zones remain unavailable.
                </p>
              </DetailCard>

              {effectiveHasRoute &&
                (routePoints.length > 1 || displayWorkout.overlayChartCache) ? (
                <RunOverlayChart
                  points={routePoints}
                  perPointGap={runGap.perPointGap}
                  cache={displayWorkout.overlayChartCache}
                />
              ) : (
                <DetailCard title="Recorded samples" ariaLabel="Recorded samples">
                  <div className={s.insetNotice}>
                    Route-based performance charts are unavailable for this recording.
                  </div>
                </DetailCard>
              )}

              <ZoneBreakdown
                points={geometry}
                garminRun={direct ? displayWorkout : undefined}
                recordedHr={direct ? (projection?.hrStream.status === "available" ? projection.hrStream.values : null) : undefined}
                hasRoute={effectiveHasRoute}
                maxHR={resolvedMaxHR}
                restingHR={resolvedRestingHR}
                thresholdPaceSecPerMile={userSettings?.thresholdPaceSecPerMile}
                cache={displayWorkout.zoneBreakdown}
                samplesLoading={routeLoading}
              />
            </>
          ),
          splits: (
            <>
              {!isManual && direct && garminSplitHrEnabled() ? (
                <GarminSplitView run={displayWorkout} projection={projection} loading={routeLoading}
                  gapPerMile={gapPerMile} hrTarget={hrTarget} Charts={MileSplitCharts} />
              ) : !isManual ? (
                <>
                  <MileSplitsTable
                    splits={mileSplits}
                    routeLoading={routeLoading}
                    hasRoute={effectiveHasRoute}
                    gapPerMile={gapPerMile}
                    hrTarget={hrTarget}
                  />
                  <MileSplitCharts
                    splits={mileSplits}
                    hasRoute={effectiveHasRoute}
                  />
                </>
              ) : (
                <DetailCard title="App splits" ariaLabel="App splits">
                  <div className={s.insetNotice}>Manual runs have no recorded splits.</div>
                </DetailCard>
              )}

              <DetailCard title="Device laps" ariaLabel="Device laps">
                {direct?.laps?.length ? (
                  <>
                    <div className={s.tableWrap} tabIndex={0} role="region" aria-label="Recorded lap values">
                      <table className={s.table}>
                        <thead>
                          <tr>
                            <th>Lap</th>
                            <th className={s.numCell}>Distance</th>
                            <th className={s.numCell}>Timer</th>
                            <th className={s.numCell}>Elapsed</th>
                            <th className={s.numCell}>Avg HR</th>
                          </tr>
                        </thead>
                        <tbody>
                          {direct.laps.map((lap) => (
                            <tr key={lap.lapIndex}>
                              <td className="font-medium">Lap {lap.lapIndex + 1}</td>
                              <td className={s.numCell}>
                                {lap.distanceM != null
                                  ? `${(lap.distanceM / 1609.344).toFixed(2)} mi`
                                  : "\u2014"}
                              </td>
                              <td className={s.numCell}>{formatDuration(lap.timerSeconds)}</td>
                              <td className={s.numCell}>{formatDuration(lap.elapsedSeconds)}</td>
                              <td className={s.numCell}>
                                {lap.avgHeartRate != null ? `${Math.round(lap.avgHeartRate)} bpm` : "\u2014"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className={s.caption}>
                      Recorded device aggregates · original lap order preserved with no inferred interval association.
                    </p>
                  </>
                ) : (
                  <div className={s.insetNotice}>
                    Device lap evidence is unavailable for this recording.
                  </div>
                )}
              </DetailCard>
            </>
          ),
          comparisons: (
            <>
              {displayWorkout.isRunLike && (
                <DetailCard title="Training contribution" ariaLabel="Training contribution">
                  {isExcluded ? (
                    <div className={s.insetNotice}>Excluded from training totals.</div>
                  ) : (
                    <>
                      <div className={s.metrics}>
                        <DetailMetric
                          label="Run / week"
                          value={
                            contributionMiles === null
                              ? "Distance unavailable"
                              : weeklyContribution.weekTotalMiles != null
                                ? `${contributionMiles.toFixed(2)} / ${weeklyContribution.weekTotalMiles.toFixed(2)}`
                                : contributionMiles.toFixed(2)
                          }
                          unit={contributionMiles !== null ? "mi" : undefined}
                          sublabel={
                            weeklyContribution.weekRunCount > 0
                              ? `${weeklyContribution.weekRunCount} effective ${weeklyContribution.weekRunCount === 1 ? "run" : "runs"} in week`
                              : "Observed effective mileage"
                          }
                          unavailable={contributionMiles === null}
                        />
                        <DetailMetric
                          label="Training Web Load"
                          value={detailLoad ? detailLoad.score : "Unavailable"}
                          unit={detailLoad ? "pts" : undefined}
                          sublabel={detailLoad ? detailLoad.methodLabel : undefined}
                          unavailable={!detailLoad}
                        />
                        <DetailMetric
                          label="Plan session"
                          value={planMatchLabel ?? "Unmatched"}
                          unavailable={!planMatch}
                        />
                      </div>
                      <p className={s.caption}>
                        {contributionMiles !== null
                          ? `${contributionMiles.toFixed(2)} mi in weekly mileage · observed from effective activity history.`
                          : "Observed contribution from effective activity history. One effective activity contributes once."}
                      </p>
                    </>
                  )}
                </DetailCard>
              )}

              <DetailCard title="Run Durability" ariaLabel="Run Durability">
                {durability.value === null ? (
                  <div className={s.insetNotice}>{durability.reason}</div>
                ) : (
                  <DetailMetric
                    label="HR drift"
                    value={durability.value}
                    sublabel="Change in average heart rate from the first half to the second. Training Quality compares outdoor runs of 6 miles or more."
                  />
                )}
              </DetailCard>

              {similarRuns.length > 0 && (
                <DetailCard title="Similar distance & setting" ariaLabel="Similar distance & setting">
                  <div className="flex flex-col">
                    {similarRuns.map((peer) => {
                      const peerMiles = recordedRunMiles(peer);
                      const peerDate = peer.startDate.toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                      });
                      return (
                        <Link
                          key={peer.workoutId}
                          href={`/runs/${encodeURIComponent(peer.workoutId)}`}
                          onNavigate={guardLink(`/runs/${encodeURIComponent(peer.workoutId)}`)}
                          className={s.listItemLink}
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-textPrimary truncate">
                              {resolveActivityTitle({
                                customTitle: peer.customTitle,
                                activityType: peer.displayType,
                                distanceMiles: peer.distanceMiles,
                              })}
                            </div>
                            <div className={s.caption}>
                              {peerDate} · {activitySourceLabel(peer)}
                            </div>
                          </div>
                          <div className="flex items-center gap-3 shrink-0 tabular-nums text-right">
                            <div>
                              <div className="text-sm font-semibold text-textPrimary">
                                {peerMiles !== null ? `${peerMiles.toFixed(2)} mi` : "\u2014"}
                              </div>
                              <div className={s.caption}>
                                {peer.avgPaceSecPerMile ? `${formatPace(peer.avgPaceSecPerMile)} /mi` : "\u2014"}
                              </div>
                            </div>
                            <ChevronRight size={15} aria-hidden="true" className="text-textSecondary" />
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </DetailCard>
              )}

              {routePerformance && routeDistanceMiles != null && (
                <RoutePerformanceSection
                  performance={routePerformance}
                  matchedRuns={matchedSummaries}
                  currentRunId={workoutId}
                  routeDistanceMiles={routeDistanceMiles}
                  beforeNavigate={(go) => {
                    if (!editHasChanges && !editSaving) { go(); return; }
                    if (!editSaving) leave.guardNavigation(go);
                  }}
                />
              )}
            </>
          ),
        }}
      />

      {leaveDialog}
    </div>
  );
}
