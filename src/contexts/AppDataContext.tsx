"use client";

import { PlanDraftProvider, planSource } from "./PlanDraftContext";

/**
 * AppDataContext — single shared source for the cross-page domain data that
 * every auth-guarded route previously fetched independently on mount
 * (workouts, plans, races, workout overrides, and user settings / HR anchors).
 *
 * Before this context, dashboard, personal-insights, plan-insights, runs, and
 * shoes each opened their own Firestore reads for the same collections, with
 * no shared cache — five workout reads, four plans reads, and so on per app
 * session. The provider consolidates those into one read per collection,
 * owned lazily for one authenticated session at the (app) layout.
 *
 * Design constraints (do not regress):
 *  - Workouts use a full getDocs read (limit 1000) on first training activation
 *    and manual refresh.
 *    Same-local-day focus refreshes use a seven-day overlap delta; the first
 *    eligible focus on a later local day performs another full reconciliation.
 *    Every consumer (dashboard, runs, personal-insights, plan-insights, shoes,
 *    workouts) reads the same array.
 *  - Overrides are exposed as the raw Record keyed by workoutId (matching how
 *    every page consumes them: `overrides[workout.workoutId]`). Pages apply
 *    overrides themselves via applyOverride — the context does not pre-apply.
 *  - `patchOverrides` preserves the optimistic-update UX that dashboard/runs
 *    relied on (they mutated a local override map immediately after a write).
 *  - `userSettings` is exposed raw (not only maxHr/restingHr) because runs and
 *    workouts feed the whole object to useEnrichTrainingLoads.
 */

import { APP_DATA_WORKOUTS_LIMIT } from "@/utils/workoutHistoryLimit";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  fetchHealthWorkouts,
  fetchHealthWorkoutsInRange,
  type WorkoutHistorySnapshot,
} from "@/services/healthWorkouts";
import { useRefetchOnFocus } from "@/hooks/useRefetchOnFocus";
import {
  markClientPerformance,
  useClientPerformanceMark,
} from "@/hooks/useClientPerformanceMark";
import { fetchPlans } from "@/services/plans";
import { fetchRaces } from "@/services/races";
import { fetchAllOverrides } from "@/services/workoutOverrides";
import { fetchUserSettings } from "@/services/userSettings";
import { resolveMaxHr, resolveRestingHr } from "@/utils/trainingLoad";
import { toLocalIsoDate } from "@/utils/dates";
import {
  type HealthWorkout,
  type TrainingLoadFields,
} from "@/types/healthWorkout";
import { type Plan } from "@/types/plan";
import { type Race } from "@/types/race";
import { routineEnabled,invalidateRoutineRuns,watchRuns,routineGeneration } from "@/services/routineRuns";
import { sameOverride, withPersistedOverride, type WorkoutOverride } from "@/types/workoutOverride";
import { type UserSettings } from "@/types/userSettings";

/** Shared workouts read limit. Raised from 500 to 1000 when workouts/page.tsx
 *  moved from its own server-filtered (isRunLike==false, limit 500) query to
 *  filtering this shared array client-side — without the higher cap, a
 *  heavy-run user's non-run history could fall outside the shared top-N
 *  window that used to be reserved for non-runs alone. */
export { APP_DATA_WORKOUTS_LIMIT };
export const WORKOUT_DELTA_OVERLAP_DAYS = 7;

export type AppDataResolution = "loading" | "success" | "error";
export const WORKOUT_AUTO_REFRESH_INTERVAL_MS = 30000;
// Firestore reads cannot be aborted. Only this bounded promise can publish
// into the provider or hold its in-flight slot. A late SDK result is ignored.
export const REPORT_READ_TIMEOUT_MS = 30_000;
function boundedReportRead<T>(read: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Report read timed out")), REPORT_READ_TIMEOUT_MS);
    read.then(
      value => { clearTimeout(timeout); resolve(value); },
      error => { clearTimeout(timeout); reject(error); },
    );
  });
}

type WorkoutRefreshMode = "full" | "delta";

interface WorkoutRefreshRequest {
  mode: WorkoutRefreshMode;
  promise: Promise<void>;
}

export function workoutDeltaStartDate(latestWorkoutDate: Date): Date {
  return new Date(
    latestWorkoutDate.getTime() -
      WORKOUT_DELTA_OVERLAP_DAYS * 24 * 60 * 60 * 1000
  );
}

export function mergeWorkoutDelta(
  current: HealthWorkout[],
  incoming: HealthWorkout[],
  limitCount: number = APP_DATA_WORKOUTS_LIMIT
): HealthWorkout[] {
  const byId = new Map(current.map((workout) => [workout.workoutId, workout]));
  for (const workout of incoming) byId.set(workout.workoutId, workout);
  return [...byId.values()]
    .sort((a, b) => b.startDate.getTime() - a.startDate.getTime())
    .slice(0, limitCount);
}

/** Persisted manual-activity writes a pending source read must not undo. A null
 *  value is a deletion, which a read started before the delete would resurrect. */
export function applyWorkoutMutations(
  workouts: HealthWorkout[],
  mutations: ReadonlyMap<string, HealthWorkout | null>,
  limitCount = APP_DATA_WORKOUTS_LIMIT,
): HealthWorkout[] {
  if (mutations.size === 0) return workouts;
  const retained = workouts.filter((workout) => !mutations.has(workout.workoutId));
  const published = [...mutations.values()].filter(
    (workout): workout is HealthWorkout => workout !== null
  );
  return mergeWorkoutDelta(retained, published, limitCount);
}

interface WorkoutHistory {
  rows: HealthWorkout[];
  complete: boolean;
  withdrawn: ReadonlySet<string>;
}

function emptyHistory(complete = false): WorkoutHistory {
  return { rows: [], complete, withdrawn: new Set() };
}

// Only an explicit withdrawal removes an ID from a delta. Apply newer local
// writes before trimming so a stale insert cannot evict an unrelated row.
function reconcileHistory(
  previous: WorkoutHistory,
  incoming: HealthWorkout[],
  snapshot: WorkoutHistorySnapshot,
  full: boolean,
  routine: boolean,
  mutations: ReadonlyMap<string, HealthWorkout | null>,
): WorkoutHistory {
  const limit = routine ? Infinity : APP_DATA_WORKOUTS_LIMIT;
  const uncapped = snapshot.rawCount < limit;
  const withdrawn = new Set(full && uncapped ? [] : previous.withdrawn);
  for (const id of snapshot.withdrawnIds) withdrawn.add(id);
  for (const row of incoming) withdrawn.delete(row.workoutId);
  for (const [id, row] of mutations) {
    if (row) withdrawn.delete(id);
    else withdrawn.add(id);
  }
  const base = full ? incoming : mergeWorkoutDelta(
    previous.rows.filter(row => !withdrawn.has(row.workoutId)), incoming, Infinity,
  );
  const rows = applyWorkoutMutations(base, mutations, limit);
  return {
    rows: rows.length > limit ? rows.slice(0, limit) : rows,
    complete: (full || previous.complete) && uncapped && rows.length + withdrawn.size < limit,
    withdrawn,
  };
}

interface AppDataRefreshOptions {
  afterMutation?: boolean;
}

export interface AppDataContextValue {
  /** Health-only sessions never activate the canonical training loaders. */
  trainingActivated: boolean;
  trainingActive: boolean;
  /** Complete source reads that succeeded in this authenticated session,
   * including empty results. Display-only residency, never a freshness gate
   * for calculations that persist data, enrichment, or background runners. */
  sourceHasLoaded: Record<"workouts" | "plans" | "races" | "overrides" | "settings", boolean>;
  workouts: HealthWorkout[];
  /** True only while the first successful workouts load is pending. */
  workoutsLoading: boolean;
  workoutsResolution: AppDataResolution;
  /** True during a later background/manual workouts refresh. */
  workoutsRefreshing: boolean;
  /** Ordinary same-day overlap only. Never authorizes writes or a fresh result. */
  checkingWorkoutOverlap?: boolean;
  /** Confirmed removals also invalidate resident fallback copies on Shoes. */
  withdrawnWorkoutIds: ReadonlySet<string>;
  /** Uncapped full read with no subsequent truncation. */
  workoutsHistoryComplete: boolean;
  /** Advances after each successful full reconciliation so AutoMatch can
   *  re-evaluate due sessions after an old-dated delayed insert. */
  workoutsFullReconciliationVersion: number;
  /** Explicit user refresh is full. Automatic recovery can retry a failed delta. */
  refreshWorkouts: (options?: AppDataRefreshOptions & { retryFailed?: boolean }) => Promise<void>;
  plans: Plan[];
  plansLoading: boolean;
  plansResolution: AppDataResolution;
  plansRefreshing: boolean;
  races: Race[];
  racesLoading: boolean;
  racesResolution: AppDataResolution;
  racesRefreshing: boolean;
  /** Raw override map keyed by workoutId. Pages apply via applyOverride. */
  overrides: Record<string, WorkoutOverride>;
  overridesLoading: boolean;
  overridesResolution: AppDataResolution;
  overridesRefreshing: boolean;
  /** Raw settings doc — needed by useEnrichTrainingLoads (runs/workouts). */
  userSettings: UserSettings | null;
  maxHr: number;
  restingHr: number;
  settingsLoading: boolean;
  settingsResolution: AppDataResolution;
  settingsRefreshing: boolean;
  refreshPlans: (options?: AppDataRefreshOptions) => Promise<void>;
  /** Persistence-first targeted publication of a saved plan. */
  patchPlan: (plan: Plan, expected?: Plan) => void;
  refreshRaces: (options?: AppDataRefreshOptions) => Promise<void>;
  refreshOverrides: (options?: AppDataRefreshOptions) => Promise<void>;
  refreshSettings: (options?: AppDataRefreshOptions) => Promise<void>;
  /** Persistence-first shared race mutation. Failed writes must never call it. */
  patchRaces: (updater: (prev: Race[]) => Race[]) => void;
  /** Optimistic local override mutation (post-write UX), mirrors the old
   *  per-page `setOverrides((prev) => ...)` calls. */
  patchOverrides: (
    updater: (prev: Record<string, WorkoutOverride>) => Record<string, WorkoutOverride>
  ) => void;
  /** Compare and publish only this verified readback; returns false if a
   * different authoritative override arrived since the read began. */
  captureOverrideReadback: (owner: string, workoutId: string) =>
    (confirmed: WorkoutOverride | null, current: () => boolean) => boolean;
  /** Persistence-first publication of a saved manual activity (add or replace),
   *  so backdated records outside the focus-delta window still appear at once. */
  publishWorkout: (workout: HealthWorkout) => void;
  /** Persistence-first removal of a deleted manual activity. The delta merge can
   *  never remove a record, so this is the only same-session removal path. */
  removeWorkout: (workoutId: string) => void;
  /** Advances on each publishWorkout/removeWorkout. */
  workoutsMutationVersion: number;
  /** Local-only targeted publication after the matching enrichment merge write
   *  succeeds. Raw source identity, ordering, and all unrelated fields remain. */
  patchTrainingLoad: (
    workoutId: string,
    patch: TrainingLoadFields
  ) => void;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

interface AppDataProviderProps {
  children: React.ReactNode;
  uid: string;
  trainingActive?: boolean;
  historyFallback?: React.ReactNode;
  sessionEpoch?: number;
  /** Invalidates async work synchronously in the existing auth observer. */
  isSessionCurrent?: (epoch: number) => boolean;
}

export function AppDataProvider({
  children,
  uid,
  trainingActive = true,
  historyFallback,
  sessionEpoch = 0,
  isSessionCurrent,
}: AppDataProviderProps) {
  return (
    <AppDataProviderGeneration
      key={`${uid}:${sessionEpoch}`}
      uid={uid}
      historyFallback={historyFallback}
      trainingActive={trainingActive}
      sessionEpoch={sessionEpoch}
      isSessionCurrent={isSessionCurrent}
    >
      {children}
    </AppDataProviderGeneration>
  );
}

/** One keyed owner per authenticated session; route activity never resets it. */
function AppDataProviderGeneration({
  children,
  uid,
  trainingActive,
  historyFallback,
  sessionEpoch,
  isSessionCurrent,
}: Required<Pick<AppDataProviderProps, "trainingActive" | "sessionEpoch">> & AppDataProviderProps) {
  const [activationVersion, setActivationVersion] = useState(0);
  const trainingActivated = activationVersion > 0;
  const activatedRef = useRef(false);
  const wasTrainingActiveRef = useRef(false);
  const lastAutomaticWorkoutRefreshRef = useRef<number | null>(null);
  const [history, setHistory] = useState(() => emptyHistory());
  const { rows: workouts, complete: workoutsHistoryComplete, withdrawn: withdrawnWorkoutIds } = history;
  const [workoutsLoading, setWorkoutsLoading] = useState(trainingActive);
  const [workoutsResolution, setWorkoutsResolution] =
    useState<AppDataResolution>("loading");
  const [checkingWorkoutOverlap, setCheckingWorkoutOverlap] = useState(false);
  const [workoutsRefreshing, setWorkoutsRefreshing] = useState(false);
  const [
    workoutsFullReconciliationVersion,
    setWorkoutsFullReconciliationVersion,
  ] = useState(0);
  const workoutsLoadedRef = useRef(false);
  const workoutReadRevision = useRef(0);
  const workoutsInFlightRef = useRef<WorkoutRefreshRequest | null>(null);
  const workoutsQueuedFullRef = useRef<Promise<void> | null>(null);
  const lastSuccessfulFullDateRef = useRef<string | null>(null);
  const workoutsRef = useRef<HealthWorkout[]>([]);
  const workoutsPendingPatchesRef = useRef(new Map<string, TrainingLoadFields>());
  const workoutsPendingMutationsRef = useRef(new Map<string, HealthWorkout | null>());
  const [workoutsMutationVersion, setWorkoutsMutationVersion] = useState(0);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [plansLoading, setPlansLoading] = useState(trainingActive);
  const [plansResolution, setPlansResolution] =
    useState<AppDataResolution>("loading");
  const [plansRefreshing, setPlansRefreshing] = useState(false);
  const plansLoadedRef = useRef(false);
  const plansInFlightRef = useRef<Promise<void> | null>(null);
  const plansMutationVersionRef = useRef(0);
  const plansQueuedRefreshRef = useRef<Promise<void> | null>(null);
  const [races, setRaces] = useState<Race[]>([]);
  const [racesLoading, setRacesLoading] = useState(trainingActive);
  const [racesResolution, setRacesResolution] =
    useState<AppDataResolution>("loading");
  const [racesRefreshing, setRacesRefreshing] = useState(false);
  const racesLoadedRef = useRef(false);
  const racesInFlightRef = useRef<Promise<void> | null>(null);
  const racesMutationVersionRef = useRef(0);
  const racesQueuedRefreshRef = useRef<Promise<void> | null>(null);
  const [overrides, setOverrides] = useState<Record<string, WorkoutOverride>>({});
  // Keep the authoritative rows current synchronously, including when React
  // has not committed a refresh yet. Every override ingress updates both.
  const overridesRef = useRef(overrides);
  const replaceOverrides = useCallback((next: Record<string, WorkoutOverride>) => {
    overridesRef.current = next;
    setOverrides(next);
  }, []);
  const [overridesLoading, setOverridesLoading] = useState(trainingActive);
  const [overridesResolution, setOverridesResolution] =
    useState<AppDataResolution>("loading");
  const [overridesRefreshing, setOverridesRefreshing] = useState(false);
  const overridesLoadedRef = useRef(false);
  const overridesInFlightRef = useRef<Promise<void> | null>(null);
  const overridesMutationVersionRef = useRef(0);
  const overridesQueuedRefreshRef = useRef<Promise<void> | null>(null);
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(trainingActive);
  const [settingsResolution, setSettingsResolution] =
    useState<AppDataResolution>("loading");
  const [settingsRefreshing, setSettingsRefreshing] = useState(false);
  const settingsLoadedRef = useRef(false);
  const settingsInFlightRef = useRef<Promise<void> | null>(null);
  const settingsMutationVersionRef = useRef(0);
  const settingsQueuedRefreshRef = useRef<Promise<void> | null>(null);
  const requestGenerationRef = useRef(0);
  const activeUidRef = useRef<string | null>(uid);

  const isCurrentRequest = useCallback(
    (requestUid: string, generation: number): boolean =>
      activeUidRef.current === requestUid &&
      requestGenerationRef.current === generation &&
      (!isSessionCurrent || isSessionCurrent(sessionEpoch)),
    [isSessionCurrent, sessionEpoch]
  );

  // Return/consumer reads reuse pending sources. A refresh requested after a
  // persisted mutation must observe that write, so it queues one newer read.
  const requestSourceRefresh = useCallback((
    start: () => Promise<void>,
    inFlight: React.RefObject<Promise<void> | null>,
    queuedRef: React.RefObject<Promise<void> | null>,
    mutationVersion: React.RefObject<number>,
    afterMutation: boolean = false
  ): Promise<void> => {
    const generation = requestGenerationRef.current;
    if (!isCurrentRequest(uid, generation)) return Promise.resolve();
    if (afterMutation) mutationVersion.current += 1;
    if (!afterMutation || !inFlight.current) return start();
    if (queuedRef.current) return queuedRef.current;
    const queued = inFlight.current.then(() => {
      if (queuedRef.current === queued) queuedRef.current = null;
      if (!isCurrentRequest(uid, generation)) return;
      return start();
    });
    queuedRef.current = queued;
    return queued;
  }, [isCurrentRequest, uid]);

  useEffect(() => {
    // Every setup owns this keyed UID, including Strict Mode's second setup.
    // Cleanup still invalidates all earlier requests; replay must restore
    // ownership before the data effects start their new generation's reads.
    activeUidRef.current = uid;
    const pendingWorkoutPatches = workoutsPendingPatchesRef.current;
    const pendingWorkoutMutations = workoutsPendingMutationsRef.current;
    return () => {
      activeUidRef.current = null;
      activatedRef.current = false;
      wasTrainingActiveRef.current = false;
      lastAutomaticWorkoutRefreshRef.current = null;
      plansInFlightRef.current = null;
      plansQueuedRefreshRef.current = null;
      racesInFlightRef.current = null;
      racesQueuedRefreshRef.current = null;
      overridesInFlightRef.current = null;
      overridesQueuedRefreshRef.current = null;
      settingsInFlightRef.current = null;
      settingsQueuedRefreshRef.current = null;
      requestGenerationRef.current += 1;
      workoutsInFlightRef.current = null;
      workoutsQueuedFullRef.current = null;
      lastSuccessfulFullDateRef.current = null;
      workoutsRef.current = [];
      pendingWorkoutPatches.clear();
      pendingWorkoutMutations.clear();
    };
  }, [uid]);
  const appDataReady =
    workoutsResolution === "success" &&
    plansResolution === "success" &&
    racesResolution === "success" &&
    overridesResolution === "success" &&
    settingsResolution === "success";

  useClientPerformanceMark("training:app-data:ready", appDataReady, {
    measureFrom: "training:app-data:start",
    measureName: "training:app-data:duration",
  });

  workoutsRef.current = workouts;

  const startWorkoutRefresh = useCallback(
    (mode: WorkoutRefreshMode): Promise<void> => {
      const requestUid = uid;
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(requestUid, generation)) return Promise.resolve();

      if (!uid) {
        setHistory(emptyHistory(true));
        setWorkoutsLoading(false);
        setWorkoutsRefreshing(false);
        setWorkoutsResolution("success");
        workoutsLoadedRef.current = true;
        return Promise.resolve();
      }

      lastAutomaticWorkoutRefreshRef.current = Date.now();
      workoutsPendingPatchesRef.current.clear();
      workoutsPendingMutationsRef.current.clear();
      const revision = routineEnabled() ? routineGeneration() : 0;
      const readRevision = workoutReadRevision.current;
      const isInitialLoad = !workoutsLoadedRef.current;
      if (isInitialLoad) setWorkoutsLoading(true);
      else setWorkoutsRefreshing(true);
      setCheckingWorkoutOverlap(mode === "delta" && !isInitialLoad && !routineEnabled());
      setWorkoutsResolution("loading");

      const promise = (async () => {
        try {
          const routine = routineEnabled();
          const full = mode === "full" || routine;
          let snapshot: WorkoutHistorySnapshot = { rawCount: 0, withdrawnIds: [] };
          const onHistory = (value: WorkoutHistorySnapshot) => { snapshot = value; };
          const loaded = await boundedReportRead(full
            ? fetchHealthWorkouts(requestUid, {
                limitCount: routine ? 3201 : APP_DATA_WORKOUTS_LIMIT,
                serverOnly: true, onHistory,
              })
            : fetchHealthWorkoutsInRange(
                requestUid, workoutDeltaStartDate(workoutsRef.current[0]?.startDate ?? new Date()),
                undefined, { serverOnly: true, onHistory },
              ));
          if (!isCurrentRequest(requestUid, generation)) return;
          if (readRevision !== workoutReadRevision.current) return;
          if (routine && revision !== routineGeneration()) return;

          const mutations = new Map(workoutsPendingMutationsRef.current);
          const rows = loaded.map(workout => {
            const patch = workoutsPendingPatchesRef.current.get(workout.workoutId);
            return patch ? { ...workout, ...patch } : workout;
          });
          setHistory(previous => reconcileHistory(previous, rows, snapshot, full, routine, mutations));
          if (full) {
            lastSuccessfulFullDateRef.current = toLocalIsoDate(new Date());
            setWorkoutsFullReconciliationVersion(current => current + 1);
            workoutsLoadedRef.current = true;
          }
          setWorkoutsResolution("success");
        } catch (err) {
          if (!isCurrentRequest(requestUid, generation)) return;
          if (readRevision !== workoutReadRevision.current) return;
          if(routineEnabled()){
            if(revision!==routineGeneration())return;
            invalidateRoutineRuns();
            setHistory(emptyHistory());
          }
          // A smaller delta cannot settle a failed same-day full read.
          if (mode === "full") lastSuccessfulFullDateRef.current = null;
          setWorkoutsResolution("error");
          console.error(
            mode === "full"
              ? "[AppData] fetchHealthWorkouts"
              : "[AppData] refreshRecentWorkouts",
            err
          );
        } finally {
          if (!isCurrentRequest(requestUid, generation)) return;
          setCheckingWorkoutOverlap(false);
          if (isInitialLoad) setWorkoutsLoading(false);
          else setWorkoutsRefreshing(false);
        }
      })();

      const request = { mode, promise };
      workoutsInFlightRef.current = request;
      const clearRequest = () => {
        if (workoutsInFlightRef.current === request) {
          workoutsInFlightRef.current = null;
          workoutsPendingPatchesRef.current.clear();
          workoutsPendingMutationsRef.current.clear();
        }
      };
      void promise.then(clearRequest, clearRequest);
      return promise;
    },
    [isCurrentRequest, uid]
  );

  const requestWorkoutRefresh = useCallback(
    (mode: WorkoutRefreshMode, afterMutation = false): Promise<void> => {
      if (!isCurrentRequest(uid, requestGenerationRef.current)) return Promise.resolve();
      const active = workoutsInFlightRef.current;
      if (!active) return startWorkoutRefresh(mode);

      // A full request already satisfies either caller. A delta caller can
      // reuse any active read. Only full-behind-delta needs queued promotion.
      if (!afterMutation && (active.mode === "full" || mode === "delta")) {
        return active.promise;
      }
      // Never publish rows (or a failure) observed before a persisted edit.
      if (afterMutation) workoutReadRevision.current += 1;
      // A queued full read (including a persisted mutation) supersedes
      // the narrower overlap. Stop presenting the old snapshot immediately.
      setCheckingWorkoutOverlap(false);
      if (workoutsQueuedFullRef.current) {
        return workoutsQueuedFullRef.current;
      }

      const requestUid = uid;
      const generation = requestGenerationRef.current;
      const queued = active.promise.then(() => {
        if (!isCurrentRequest(requestUid, generation)) return;
        if(workoutsQueuedFullRef.current===queued)workoutsQueuedFullRef.current=null;
        return startWorkoutRefresh("full");
      });
      workoutsQueuedFullRef.current = queued;
      const clearQueued = () => {
        if (workoutsQueuedFullRef.current === queued) {
          workoutsQueuedFullRef.current = null;
        }
      };
      void queued.then(clearQueued, clearQueued);
      return queued;
    },
    [isCurrentRequest, startWorkoutRefresh, uid]
  );

  // Public/manual action: always reconcile the authoritative shared top 1000.
  const refreshWorkouts = useCallback(
    (options?: AppDataRefreshOptions & { retryFailed?: boolean }): Promise<void> => {
      const retryDelta = options?.retryFailed && lastSuccessfulFullDateRef.current === toLocalIsoDate(new Date());
      return requestWorkoutRefresh(retryDelta ? "delta" : "full", options?.afterMutation);
    },
    [requestWorkoutRefresh]
  );

  useEffect(()=>{
    if(!routineEnabled()||!trainingActive)return;
    function reset(fresh:boolean){
      workoutsRef.current=[];
      setHistory(emptyHistory());
      setWorkoutsResolution(fresh?"loading":"error");
      if(fresh)void refreshWorkouts({afterMutation:true});
    }
    const stop=watchRuns(uid,reset);
    function invalidate(){invalidateRoutineRuns();reset(true);}
    window.addEventListener("routine-runs-invalidated",invalidate);
    return ()=>{window.removeEventListener("routine-runs-invalidated",invalidate);stop();};
  },[uid,refreshWorkouts,trainingActive]);
  // Same-day focus stays on the seven-day overlap delta. The first eligible
  // focus after the local date rolls over performs one full reconciliation;
  // only a successful full advances the provider-lifetime in-memory marker.
  const refreshWorkoutsOnFocus = useCallback((): Promise<void> => {
    if (!trainingActive || !activatedRef.current || !navigator.onLine) return Promise.resolve();
    const today = toLocalIsoDate(new Date());
    const mode: WorkoutRefreshMode =
      lastSuccessfulFullDateRef.current === today ? "delta" : "full";
    // Return and visibility share one floor and one request coordinator. Later
    // local-day full reconciliation is never downgraded to a same-day delta.
    if ((mode === "delta" || lastSuccessfulFullDateRef.current === null) && !workoutsInFlightRef.current &&
        lastAutomaticWorkoutRefreshRef.current !== null &&
        Date.now() - lastAutomaticWorkoutRefreshRef.current < WORKOUT_AUTO_REFRESH_INTERVAL_MS) {
      return Promise.resolve();
    }
    return requestWorkoutRefresh(mode);
  }, [requestWorkoutRefresh, trainingActive]);

  useRefetchOnFocus(refreshWorkoutsOnFocus, WORKOUT_AUTO_REFRESH_INTERVAL_MS, trainingActive);

  const loadPlans = useCallback((): Promise<void> => {
    const requestUid = uid;
    const generation = requestGenerationRef.current;
    if (!isCurrentRequest(requestUid, generation)) return Promise.resolve();
    if (plansInFlightRef.current) return plansInFlightRef.current;
    const mutationVersion = plansMutationVersionRef.current;
    const isInitialLoad = !plansLoadedRef.current;
    if (isInitialLoad) setPlansLoading(true);
    else setPlansRefreshing(true);
    setPlansResolution("loading");
    const promise = (async () => {
      try {
        const loaded = uid ? await boundedReportRead(fetchPlans(requestUid, { serverOnly: true })) : [];
        if (!isCurrentRequest(requestUid, generation)) return;
        if (plansMutationVersionRef.current !== mutationVersion) return;
        setPlans(loaded);
        plansLoadedRef.current = true;
        setPlansResolution("success");
      } catch (err) {
        if (!isCurrentRequest(requestUid, generation)) return;
        setPlansResolution("error");
        console.error("[AppData] fetchPlans", err);
      } finally {
        if (!isCurrentRequest(requestUid, generation)) return;
        setPlansLoading(false);
        setPlansRefreshing(false);
      }
    })();
    plansInFlightRef.current = promise;
    const clearRequest = () => {
      if (plansInFlightRef.current === promise) plansInFlightRef.current = null;
    };
    void promise.then(clearRequest, clearRequest);
    return promise;
  }, [isCurrentRequest, uid]);

  const refreshPlans = useCallback((options?: AppDataRefreshOptions) =>
    requestSourceRefresh(loadPlans, plansInFlightRef, plansQueuedRefreshRef, plansMutationVersionRef, options?.afterMutation),
    [loadPlans, requestSourceRefresh]);

  const loadRaces = useCallback((): Promise<void> => {
    const requestUid = uid;
    const generation = requestGenerationRef.current;
    if (!isCurrentRequest(requestUid, generation)) return Promise.resolve();
    if (racesInFlightRef.current) return racesInFlightRef.current;
    const mutationVersion = racesMutationVersionRef.current;
    const isInitialLoad = !racesLoadedRef.current;
    if (isInitialLoad) setRacesLoading(true);
    else setRacesRefreshing(true);
    setRacesResolution("loading");
    const promise = (async () => {
      try {
        const loaded = uid ? await boundedReportRead(fetchRaces(requestUid, { serverOnly: true })) : [];
        if (!isCurrentRequest(requestUid, generation)) return;
        if (racesMutationVersionRef.current !== mutationVersion) return;
        setRaces(loaded);
        racesLoadedRef.current = true;
        setRacesResolution("success");
      } catch (err) {
        if (!isCurrentRequest(requestUid, generation)) return;
        setRacesResolution("error");
        console.error("[AppData] fetchRaces", err);
      } finally {
        if (!isCurrentRequest(requestUid, generation)) return;
        setRacesLoading(false);
        setRacesRefreshing(false);
      }
    })();
    racesInFlightRef.current = promise;
    const clearRequest = () => {
      if (racesInFlightRef.current === promise) racesInFlightRef.current = null;
    };
    void promise.then(clearRequest, clearRequest);
    return promise;
  }, [isCurrentRequest, uid]);

  const refreshRaces = useCallback((options?: AppDataRefreshOptions) =>
    requestSourceRefresh(loadRaces, racesInFlightRef, racesQueuedRefreshRef, racesMutationVersionRef, options?.afterMutation),
    [loadRaces, requestSourceRefresh]);

  const loadOverrides = useCallback((): Promise<void> => {
    const requestUid = uid;
    const generation = requestGenerationRef.current;
    if (!isCurrentRequest(requestUid, generation)) return Promise.resolve();
    if (overridesInFlightRef.current) return overridesInFlightRef.current;
    const mutationVersion = overridesMutationVersionRef.current;
    const isInitialLoad = !overridesLoadedRef.current;
    if (isInitialLoad) setOverridesLoading(true);
    else setOverridesRefreshing(true);
    setOverridesResolution("loading");
    const promise = (async () => {
      try {
        const loaded = uid ? await boundedReportRead(fetchAllOverrides(requestUid)) : {};
        if (!isCurrentRequest(requestUid, generation)) return;
        if (overridesMutationVersionRef.current !== mutationVersion) return;
        replaceOverrides(loaded);
        overridesLoadedRef.current = true;
        setOverridesResolution("success");
      } catch (err) {
        if (!isCurrentRequest(requestUid, generation) || overridesMutationVersionRef.current !== mutationVersion) return;
        setOverridesResolution("error");
        console.error("[AppData] fetchAllOverrides", err);
      } finally {
        if (!isCurrentRequest(requestUid, generation)) return;
        setOverridesLoading(false);
        setOverridesRefreshing(false);
      }
    })();
    overridesInFlightRef.current = promise;
    const clearRequest = () => {
      if (overridesInFlightRef.current === promise) overridesInFlightRef.current = null;
    };
    void promise.then(clearRequest, clearRequest);
    return promise;
  }, [isCurrentRequest, uid, replaceOverrides]);

  const refreshOverrides = useCallback((options?: AppDataRefreshOptions) =>
    requestSourceRefresh(loadOverrides, overridesInFlightRef, overridesQueuedRefreshRef, overridesMutationVersionRef, options?.afterMutation),
    [loadOverrides, requestSourceRefresh]);

  const loadSettings = useCallback((): Promise<void> => {
    const requestUid = uid;
    const generation = requestGenerationRef.current;
    if (!isCurrentRequest(requestUid, generation)) return Promise.resolve();
    if (settingsInFlightRef.current) return settingsInFlightRef.current;
    const mutationVersion = settingsMutationVersionRef.current;
    const isInitialLoad = !settingsLoadedRef.current;
    if (isInitialLoad) setSettingsLoading(true);
    else setSettingsRefreshing(true);
    setSettingsResolution("loading");
    const promise = (async () => {
      try {
        const loaded = uid ? await fetchUserSettings(requestUid) : null;
        if (!isCurrentRequest(requestUid, generation)) return;
        if (settingsMutationVersionRef.current !== mutationVersion) return;
        setUserSettings(loaded ?? null);
        settingsLoadedRef.current = true;
        setSettingsResolution("success");
      } catch (err) {
        if (!isCurrentRequest(requestUid, generation)) return;
        setSettingsResolution("error");
        console.error("[AppData] fetchUserSettings", err);
      } finally {
        if (!isCurrentRequest(requestUid, generation)) return;
        setSettingsLoading(false);
        setSettingsRefreshing(false);
      }
    })();
    settingsInFlightRef.current = promise;
    const clearRequest = () => {
      if (settingsInFlightRef.current === promise) settingsInFlightRef.current = null;
    };
    void promise.then(clearRequest, clearRequest);
    return promise;
  }, [isCurrentRequest, uid]);

  const refreshSettings = useCallback((options?: AppDataRefreshOptions) =>
    requestSourceRefresh(loadSettings, settingsInFlightRef, settingsQueuedRefreshRef, settingsMutationVersionRef, options?.afterMutation),
    [loadSettings, requestSourceRefresh]);

  useEffect(() => {
    const wasActive = wasTrainingActiveRef.current;
    wasTrainingActiveRef.current = trainingActive;
    if (!trainingActive) return;
    if (!activatedRef.current) {
      activatedRef.current = true;
      setActivationVersion(current => current + 1);
      markClientPerformance("training:app-data:start");
      void refreshWorkouts();
    } else if (!wasActive) {
      setActivationVersion(current => current + 1);
      markClientPerformance("training:app-data:resume");
      void refreshWorkoutsOnFocus();
    } else {
      return;
    }
    // All canonical sources retain their existing initialization parallelism.
    // Returning from Health revalidates P/R/O/H without a cold loading flag.
    void refreshPlans();
    void refreshRaces();
    void refreshOverrides();
    void refreshSettings();
  }, [trainingActive, refreshWorkouts, refreshWorkoutsOnFocus, refreshPlans,
      refreshRaces, refreshOverrides, refreshSettings]);

  const patchOverrides = useCallback(
    (
      updater: (
        prev: Record<string, WorkoutOverride>
      ) => Record<string, WorkoutOverride>
    ) => {
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(uid, generation)) return;
      if (overridesInFlightRef.current) void refreshOverrides({ afterMutation: true });
      replaceOverrides(updater(overridesRef.current));
    },
    [isCurrentRequest, refreshOverrides, replaceOverrides, uid]
  );

  const captureOverrideReadback = useCallback((owner: string, workoutId: string) => {
    const generation = requestGenerationRef.current;
    const expected = overridesRef.current[workoutId] ?? null;
    return (confirmed: WorkoutOverride | null, current: () => boolean) => {
      if (uid !== owner || !isCurrentRequest(owner, generation) || !current()) return false;
      const latest = overridesRef.current[workoutId] ?? null;
      // A concurrently completed refresh of the exact same committed row is
      // fine. Do not replay an older readback over a different server value.
      if (sameOverride(latest, confirmed)) return true;
      if (!sameOverride(latest, expected)) return false;
      patchOverrides(previous => withPersistedOverride(previous, workoutId, confirmed));
      return true;
    };
  }, [isCurrentRequest, patchOverrides, uid]);

  const patchRaces = useCallback(
    (updater: (prev: Race[]) => Race[]) => {
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(uid, generation)) return;
      if (racesInFlightRef.current) void refreshRaces({ afterMutation: true });
      setRaces(updater);
    },
    [isCurrentRequest, refreshRaces, uid]
  );

  const patchPlan = useCallback(
    (savedPlan: Plan, expected?: Plan) => {
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(uid, generation)) return;
      if (plansInFlightRef.current) void refreshPlans({ afterMutation: true });
      setPlans((current) => {
        // Compare inside the state update, including a refresh batched with
        // this acknowledgement. A guarded patch must never recreate a plan.
        if (expected) {
          const matches = current.filter(plan => plan.id === savedPlan.id);
          if (matches.length !== 1 || planSource(matches[0]) !== planSource(expected)) return current;
        }
        const exists = current.some((plan) => plan.id === savedPlan.id);
        if (!exists) return [...current, savedPlan];
        return current.map((plan) =>
          plan.id === savedPlan.id ? savedPlan : plan
        );
      });
    },
    [isCurrentRequest, refreshPlans, uid]
  );

  const patchTrainingLoad = useCallback(
    (workoutId: string, patch: TrainingLoadFields) => {
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(uid, generation)) return;
      // A source snapshot requested before the persisted enrichment must not
      // overwrite that successful local publication when it arrives later.
      if (workoutsInFlightRef.current && workoutsRef.current.some(w => w.workoutId === workoutId)) {
        workoutsPendingPatchesRef.current.set(workoutId, {
          ...workoutsPendingPatchesRef.current.get(workoutId), ...patch,
        });
      }
      const pending = workoutsPendingMutationsRef.current.get(workoutId);
      if (pending) workoutsPendingMutationsRef.current.set(workoutId, { ...pending, ...patch });
      setHistory(current => {
        const index = current.rows.findIndex(workout => workout.workoutId === workoutId);
        if (index < 0) return current;
        const rows = current.rows.map((workout, i) => i === index ? { ...workout, ...patch } : workout);
        return { ...current, rows };
      });
    },
    [isCurrentRequest, uid]
  );

  const publishWorkout = useCallback(
    (workout: HealthWorkout) => {
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(uid, generation)) return;
      if (workoutsInFlightRef.current) {
        workoutsPendingMutationsRef.current.set(workout.workoutId, workout);
      }
      workoutsPendingPatchesRef.current.delete(workout.workoutId);
      const routine = routineEnabled();
      setHistory(current => reconcileHistory(current, [workout],
        { rawCount: 1, withdrawnIds: [] }, false, routine, new Map()));
      setWorkoutsMutationVersion((current) => current + 1);
    },
    [isCurrentRequest, uid]
  );

  const removeWorkout = useCallback(
    (workoutId: string) => {
      const generation = requestGenerationRef.current;
      if (!isCurrentRequest(uid, generation)) return;
      if (workoutsInFlightRef.current) {
        workoutsPendingMutationsRef.current.set(workoutId, null);
      }
      workoutsPendingPatchesRef.current.delete(workoutId);
      setHistory(current => ({
        ...current,
        rows: current.rows.filter(row => row.workoutId !== workoutId),
        withdrawn: new Set(current.withdrawn).add(workoutId),
      }));
      setWorkoutsMutationVersion((current) => current + 1);
    },
    [isCurrentRequest, uid]
  );

  const maxHr = resolveMaxHr(userSettings);
  const restingHr = resolveRestingHr(userSettings);

  // The first training render from a dormant Health owner is still cold.
  const awaitingActivation = trainingActive && !trainingActivated;
  // Wait for the explicit plan return read before recreating AutoMatch; arrays
  // remain usable, and activationVersion commits this barrier even if reads
  // resolve to the exact same resident objects.
  const resuming = trainingActive && activatedRef.current && !wasTrainingActiveRef.current;
  const effectivePlansResolution = resuming ? "loading" : plansResolution;
  const value = useMemo<AppDataContextValue>(
    () => ({
      trainingActivated,
      trainingActive,
      sourceHasLoaded: {
        workouts: workoutsLoadedRef.current,
        plans: plansLoadedRef.current,
        races: racesLoadedRef.current,
        overrides: overridesLoadedRef.current,
        settings: settingsLoadedRef.current,
      },
      workouts,
      workoutsLoading: workoutsLoading || awaitingActivation,
      workoutsResolution,
      workoutsRefreshing,
      checkingWorkoutOverlap,
      workoutsHistoryComplete,
      withdrawnWorkoutIds,
      workoutsFullReconciliationVersion,
      refreshWorkouts,
      plans,
      plansLoading: plansLoading || awaitingActivation,
      plansResolution: effectivePlansResolution,
      plansRefreshing,
      races,
      racesLoading: racesLoading || awaitingActivation,
      racesResolution,
      racesRefreshing,
      overrides,
      overridesLoading: overridesLoading || awaitingActivation,
      overridesResolution,
      overridesRefreshing,
      userSettings,
      maxHr,
      restingHr,
      settingsLoading: settingsLoading || awaitingActivation,
      settingsResolution,
      settingsRefreshing,
      refreshPlans,
      patchPlan,
      refreshRaces,
      refreshOverrides,
      refreshSettings,
      patchRaces,
      patchOverrides,
      captureOverrideReadback,
      publishWorkout,
      removeWorkout,
      workoutsMutationVersion,
      patchTrainingLoad,
    }),
    [
      awaitingActivation,
      trainingActivated,
      trainingActive,
      workouts,
      workoutsLoading,
      workoutsResolution,
      workoutsRefreshing,
      checkingWorkoutOverlap,
      workoutsHistoryComplete,
      withdrawnWorkoutIds,
      workoutsFullReconciliationVersion,
      refreshWorkouts,
      plans,
      plansLoading,
      effectivePlansResolution,
      plansRefreshing,
      races,
      racesLoading,
      racesResolution,
      racesRefreshing,
      overrides,
      overridesLoading,
      overridesResolution,
      overridesRefreshing,
      userSettings,
      maxHr,
      restingHr,
      settingsLoading,
      settingsResolution,
      settingsRefreshing,
      refreshPlans,
      patchPlan,
      refreshRaces,
      refreshOverrides,
      refreshSettings,
      patchRaces,
      patchOverrides,
      captureOverrideReadback,
      publishWorkout,
      removeWorkout,
      workoutsMutationVersion,
      patchTrainingLoad,
    ]
  );

  return (
    <AppDataContext.Provider value={value}>
      {routineEnabled() && workoutsResolution==="error" && <p role="alert" className="p-3 text-sm text-danger">Workout history is incomplete. Mileage and plan totals are unavailable.</p>}
      <PlanDraftProvider plans={plans} resolved={effectivePlansResolution === "success"}>
        {routineEnabled()&&trainingActive&&(!workoutsHistoryComplete||workoutsResolution==="error")?
          <>{historyFallback}<p role="status" className="p-3 text-sm text-textSecondary">{workoutsResolution==="error"?"Refresh to verify workout history.":"Verifying workout history…"}</p></>:children}
      </PlanDraftProvider>
    </AppDataContext.Provider>
  );
}

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) {
    throw new Error("useAppData must be used within an AppDataProvider");
  }
  return ctx;
}
