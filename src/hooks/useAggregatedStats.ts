import { requiresPublishedDetail } from "@/utils/workoutAnalysisRevision";
import { useState, useLayoutEffect, useMemo, useRef } from "react";
import {
  doc,
  getDocFromCache,
  getDocFromServer,
  getDocsFromServer,
  collection,
  query,
  where,
  orderBy,
  runTransaction,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { type HealthWorkout } from "@/types/healthWorkout";
import {
  AGGREGATED_STATS_VERSION,
  type AggregatedStatsDoc,
  type AggregatedStatsFreshnessFingerprint,
  buildAggregatedStats,
  aggregateWorkoutInputRevision,
  stableRevision,
  computeFreshnessFingerprint,
  computeVo2FreshnessKey,
  isFingerprintStale,
  isVo2CacheInconsistent,
  isVo2Stale,
  reviveCompatibleAggregatedStats,
  reviveStoredAggregatedStats,
} from "@/utils/aggregatedStats";
import { getAuthoritativeMileSplits, type MileSplitDoc } from "@/utils/mileSplitsCache";
import { buildVo2History, vo2HistoryCutoffISO } from "@/utils/vo2History";
import { fetchLatestVo2SampleDate } from "@/services/healthMetrics";
import {
  markClientPerformance,
  measureClientPerformance,
} from "@/hooks/useClientPerformanceMark";

function stripUndefined<T extends object>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export interface UseAggregatedStatsResult {
  data: AggregatedStatsDoc | null;
  loading: boolean;
  error: Error | null;
}

export type AggregationPrerequisiteResolution =
  | "loading"
  | "success"
  | "error";

export interface AggregationPrerequisiteState {
  workouts: AggregationPrerequisiteResolution;
  settings: AggregationPrerequisiteResolution;
  races: AggregationPrerequisiteResolution;
  overrides: AggregationPrerequisiteResolution;
}

export interface UseAggregatedStatsOptions {
  enabled?: boolean;
  activeRaceId?: string | null;
  activeRaceDate?: string | null;
  overrides?: unknown;
  sessionEpoch?: number;
  isSessionCurrent?: (epoch: number) => boolean;
}

export type AggregationLogEvent =
  | "start"
  | "skip-in-flight"
  | "skip-not-ready"
  | "complete"
  | "error";

const aggregationInFlight = new Map<string, {
  promise: Promise<AggregatedStatsDoc>;
  isCurrent: () => boolean;
}>();
const currentAggregation = new Map<string, symbol>();

function cacheRevision(value: AggregatedStatsDoc | null): string | null {
  if (!value) return null;
  const fingerprint = Object.entries(value.freshnessFingerprint).sort(([first], [second]) => first.localeCompare(second));
  return JSON.stringify([value.computedAt, fingerprint, value.vo2FreshnessKey?.latestVo2SampleDate]);
}

export function getAggregationLockKey(
  uid: string,
  freshnessRevision: string
): string {
  return `${uid}:${freshnessRevision}`;
}

export function isAggregationReady(
  uid: string | null,
  prerequisiteState: AggregationPrerequisiteState
): uid is string {
  return (
    uid !== null &&
    prerequisiteState.workouts === "success" &&
    prerequisiteState.settings === "success" &&
    prerequisiteState.races === "success" &&
    prerequisiteState.overrides === "success"
  );
}

export function logAggregationEvent(
  event: AggregationLogEvent,
  details: Record<string, unknown>
): void {
  const payload = { event, ...details };
  if (event === "error") {
    console.warn("[aggregated-stats]", payload);
    return;
  }
  console.log("[aggregated-stats]", payload);
}

async function computeAggregatedStats(
  uid: string,
  workouts: HealthWorkout[],
  maxHr: number,
  restingHr: number,
  races: { raceDate: Date | string; distanceMiles: number }[],
  currentFingerprint: AggregatedStatsFreshnessFingerprint,
  cachedStatsPromise: Promise<AggregatedStatsDoc | null> | undefined,
  isCurrent: () => boolean,
): Promise<AggregatedStatsDoc> {
  const statsRef = doc(db, `users/${uid}/insights/aggregatedStats`);
  const loadCachedStats = async (): Promise<AggregatedStatsDoc | null> => {
    const statsSnap = await getDocFromServer(statsRef);
    return statsSnap.exists()
      ? reviveStoredAggregatedStats(statsSnap.data())
      : null;
  };
  // These reads are independent. Starting them together removes one network
  // round-trip from every cold validation without adding Firestore reads.
  const [cached, latestVo2SampleDate] = await Promise.all([
    cachedStatsPromise ?? loadCachedStats(),
    fetchLatestVo2SampleDate(uid),
  ]);
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error("Aggregate inputs changed");
  };
  assertCurrent();
  const persist = async (result: AggregatedStatsDoc) => {
    assertCurrent();
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(statsRef);
      assertCurrent();
      const latest = snapshot.exists() ? reviveStoredAggregatedStats(snapshot.data()) : null;
      // A calculation based on an older cache document cannot replace a newer write.
      if (cacheRevision(latest) !== cacheRevision(cached)) return;
      transaction.set(statsRef, stripUndefined(result));
    });
    assertCurrent();
  };
  const currentVo2Key = computeVo2FreshnessKey(latestVo2SampleDate);
  const hasStoredVo2Baseline =
    cached !== null &&
    Object.prototype.hasOwnProperty.call(cached, "latestVo2SampleDate");
  const storedVo2Key = hasStoredVo2Baseline
    ? computeVo2FreshnessKey(cached.latestVo2SampleDate ?? null)
    : cached?.vo2FreshnessKey;
  const mainStale =
    !cached?.freshnessFingerprint ||
    isFingerprintStale(cached.freshnessFingerprint, currentFingerprint);
  const vo2Stale =
    !hasStoredVo2Baseline ||
    !cached?.vo2FreshnessKey ||
    !storedVo2Key ||
    isVo2Stale(storedVo2Key, currentVo2Key) ||
    isVo2Stale(cached.vo2FreshnessKey, currentVo2Key) ||
    isVo2CacheInconsistent(cached.vo2FreshnessKey, cached.vo2History);

  let healthMetrics: {
    id: string;
    data: { date?: string; vo2_max?: number };
  }[] = [];
  let currentVo2History = cached?.vo2History ?? [];
  let observedVo2Key = currentVo2Key;

  if (vo2Stale) {
    const cutoffStr = vo2HistoryCutoffISO(new Date());
    const metricsSnap = await getDocsFromServer(
      query(
        collection(db, `users/${uid}/healthMetrics`),
        where("date", ">=", cutoffStr),
        orderBy("date")
      )
    );
    healthMetrics = metricsSnap.docs.map((d) => ({
      id: d.id,
      data: d.data() as { date?: string; vo2_max?: number },
    }));
    currentVo2History = buildVo2History(healthMetrics);
    observedVo2Key = computeVo2FreshnessKey(
      currentVo2History.at(-1)?.date ?? null
    );
  }

  if (!mainStale && !vo2Stale) {
    return cached;
  }

  if (!mainStale && cached) {
    const vo2OnlyStats: AggregatedStatsDoc = {
      ...cached,
      computedAt: new Date().toISOString(),
      vo2History: currentVo2History,
      vo2FreshnessKey: observedVo2Key,
      latestVo2SampleDate: observedVo2Key.latestVo2SampleDate,
    };
    await persist(vo2OnlyStats);
    return vo2OnlyStats;
  }

  // Main stale path: fetch mileSplits for up to ~40 runs (unchanged;
  // HR-zone distribution only).
  const eightWeeksAgo = new Date();
  eightWeeksAgo.setDate(eightWeeksAgo.getDate() - 8 * 7);

  const candidateRuns = workouts
    .filter(
      (r) =>
        r.isRunLike &&
        !requiresPublishedDetail(r) &&
        r.hasRoute &&
        r.startDate >= eightWeeksAgo &&
        r.distanceMiles > 0
    )
    .sort((a, b) => b.startDate.getTime() - a.startDate.getTime())
    .slice(0, 40);

  const mileSplitsByWorkoutId: Record<string, MileSplitDoc[]> = {};
  const batchSize = 10;
  for (let i = 0; i < candidateRuns.length; i += batchSize) {
    assertCurrent();
    const batch = candidateRuns.slice(i, i + batchSize);
    await Promise.all(batch.map(async (run) => {
      mileSplitsByWorkoutId[run.workoutId] = await getAuthoritativeMileSplits(uid, run.workoutId);
    }));
  }

  // Compute fresh aggregated stats
  const freshStats = buildAggregatedStats({
    workouts,
    mileSplitsByWorkoutId,
    healthMetrics,
    maxHr,
    restingHr,
    now: new Date(),
    races,
    freshnessFingerprint: currentFingerprint,
    vo2FreshnessKey: observedVo2Key,
    vo2HistoryOverride: vo2Stale ? undefined : cached?.vo2History,
  });

  // The computation is not complete until the cache write is confirmed. A
  // rejected write propagates to the caller so the in-flight lock can release
  // and a later trigger can retry instead of treating an unpersisted result as
  // complete.
  await persist(freshStats);

  return freshStats;
}

export function fetchAndComputeAggregatedStats(
  uid: string,
  workouts: HealthWorkout[],
  maxHr: number,
  restingHr: number,
  races: { raceDate: Date | string; distanceMiles: number }[],
  currentFingerprint: AggregatedStatsFreshnessFingerprint,
  cachedStatsPromise?: Promise<AggregatedStatsDoc | null>,
  callerIsCurrent: () => boolean = () => true,
): Promise<AggregatedStatsDoc> {
  const latestWorkoutId = currentFingerprint.latestWorkoutId;
  const lockKey = getAggregationLockKey(uid, JSON.stringify(currentFingerprint));
  const existing = aggregationInFlight.get(lockKey);
  if (existing?.isCurrent()) {
    logAggregationEvent("skip-in-flight", {
      uid,
      latestWorkoutId,
      lockKey,
    });
    return existing.promise;
  }

  logAggregationEvent("start", { uid, latestWorkoutId, lockKey });

  const token = Symbol(uid);
  currentAggregation.set(uid, token);
  const isCurrent = () => currentAggregation.get(uid) === token && callerIsCurrent();
  const lockedPromise = computeAggregatedStats(
    uid,
    workouts,
    maxHr,
    restingHr,
    races,
    currentFingerprint,
    cachedStatsPromise,
    isCurrent,
  )
    .then((result) => {
      logAggregationEvent("complete", { uid, latestWorkoutId, lockKey });
      return result;
    })
    .catch((error: unknown) => {
      if (isCurrent()) logAggregationEvent("error", {
        uid,
        latestWorkoutId,
        lockKey,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    })
    .finally(() => {
      if (aggregationInFlight.get(lockKey)?.promise === lockedPromise) {
        aggregationInFlight.delete(lockKey);
      }
      if (currentAggregation.get(uid) === token) currentAggregation.delete(uid);
    });

  aggregationInFlight.set(lockKey, { promise: lockedPromise, isCurrent });
  return lockedPromise;
}

export function useAggregatedStats(
  uid: string | null,
  workouts: HealthWorkout[],
  maxHr: number,
  restingHr: number,
  races: { raceDate: Date | string; distanceMiles: number }[],
  prerequisiteState: AggregationPrerequisiteState,
  options?: UseAggregatedStatsOptions
): UseAggregatedStatsResult {
  const enabled = options?.enabled ?? true;
  const { sessionEpoch, isSessionCurrent } = options ?? {};
  const [dataState, setDataState] = useState<{
    uid: string;
    sessionEpoch?: number;
    data: AggregatedStatsDoc;
  } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const serverStatsRef = useRef<{
    uid: string;
    promise: Promise<AggregatedStatsDoc | null>;
  } | null>(null);
  const cachePresentedRef = useRef<{ uid: string; presented: boolean } | null>(
    null
  );

  // Read the cache in parallel with prerequisites. A candidate becomes visible
  // only when its fingerprint agrees with the resolved analytical inputs.
  useLayoutEffect(() => {
    if (!enabled || !uid) {
      serverStatsRef.current = null;
      return;
    }

    let cancelled = false;
    const ownsSession = () => !cancelled && (sessionEpoch === undefined || !isSessionCurrent || isSessionCurrent(sessionEpoch));
    let serverSettled = false;
    cachePresentedRef.current = { uid, presented: false };
    queueMicrotask(() => { if (ownsSession()) setError(null); });

    const statsRef = doc(db, `users/${uid}/insights/aggregatedStats`);
    const serverPromise = getDocFromServer(statsRef).then((statsSnap) =>
      statsSnap.exists()
        ? reviveStoredAggregatedStats(statsSnap.data())
        : null
    );
    serverStatsRef.current = { uid, promise: serverPromise };

    getDocFromCache(statsRef)
      .then((cached) => {
        if (!ownsSession() || serverSettled || !cached.exists()) return;
        const cachedData = reviveCompatibleAggregatedStats(cached.data());
        if (!cachedData) return;
        cachePresentedRef.current = { uid, presented: true };
        markClientPerformance("training:personal-insights:cache-visible", {
          cacheSource: "local-cache",
        });
        setDataState({ uid, sessionEpoch, data: cachedData });
      })
      .catch(() => {
        // Cache misses, unsupported IndexedDB, and corrupt local documents are
        // presentation misses only. The authoritative server path below still
        // handles first-time and recovery loads.
      });

    serverPromise
      .then((serverData) => {
        serverSettled = true;
        if (!ownsSession()) return;
        const compatibleServerData =
          serverData?.computationVersion === AGGREGATED_STATS_VERSION
            ? serverData
            : null;
        if (compatibleServerData) {
          setDataState({ uid, sessionEpoch, data: compatibleServerData });
        }
      })
      .catch((err) => {
        serverSettled = true;
        if (ownsSession()) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, uid, sessionEpoch, isSessionCurrent]);

  const latestWorkoutStartTime = enabled
    ? workouts.reduce(
        (max, w) => Math.max(max, w.startDate.getTime()),
        0
      )
    : 0;
  const latestWorkoutId =
    enabled && workouts.length > 0
      ? workouts.reduce((latest, current) =>
          current.startDate > latest.startDate ? current : latest
        ).workoutId
      : null;
  const workoutInputRevision = useMemo(
    () => enabled ? aggregateWorkoutInputRevision(workouts, options?.overrides ?? {}) : "disabled",
    [enabled, workouts, options?.overrides],
  );
  const raceInputsRevision = races.length > 0 ? stableRevision(races) : undefined;
  const baseFingerprint = computeFreshnessFingerprint({
    latestWorkoutId,
    computationVersion: AGGREGATED_STATS_VERSION,
    maxHr,
    restingHr,
    activeRaceId: options?.activeRaceId ?? null,
    activeRaceDate: options?.activeRaceDate ?? null,
    overrides: options?.overrides ?? {},
  });
  const currentFingerprint: AggregatedStatsFreshnessFingerprint = {
    ...baseFingerprint,
    overridesRevision: workoutInputRevision,
    raceInputsRevision,
  };
  const fingerprintRevision = JSON.stringify(currentFingerprint);
  const ready = isAggregationReady(uid, prerequisiteState);
  const candidate = dataState && dataState.uid === uid && dataState.sessionEpoch === sessionEpoch
    ? dataState.data
    : null;
  const data = ready && candidate && !isFingerprintStale(candidate.freshnessFingerprint, currentFingerprint)
    ? candidate
    : null;

  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }

    if (!isAggregationReady(uid, prerequisiteState)) {
      logAggregationEvent("skip-not-ready", {
        uid,
        latestWorkoutId,
        ...prerequisiteState,
      });
      return;
    }

    let cancelled = false;
    const ownsSession = () => !cancelled && (sessionEpoch === undefined || !isSessionCurrent || isSessionCurrent(sessionEpoch));

    const cachedStatsPromise =
      serverStatsRef.current?.uid === uid
        ? serverStatsRef.current.promise
        : undefined;
    serverStatsRef.current = null;
    const validationStartMark = "training:insights-aggregate:start";
    const validationEndMark = "training:insights-aggregate:ready";
    markClientPerformance(validationStartMark);

    fetchAndComputeAggregatedStats(
      uid,
      workouts,
      maxHr,
      restingHr,
      races,
      currentFingerprint,
      cachedStatsPromise,
      ownsSession,
    )
      .then((result) => {
        markClientPerformance(validationEndMark, { status: "success" });
        measureClientPerformance(
          "training:insights-aggregate:duration",
          validationStartMark,
          validationEndMark,
          { status: "success" }
        );
        if (ownsSession()) {
          markClientPerformance("training:personal-insights:data-ready", {
            cacheSource:
              cachePresentedRef.current?.uid === uid &&
              cachePresentedRef.current.presented
                ? "local-cache"
                : "server",
          });
          setDataState({ uid, sessionEpoch, data: result });
          setError(null);
        }
      })
      .catch((err) => {
        markClientPerformance(validationEndMark, { status: "error" });
        measureClientPerformance(
          "training:insights-aggregate:duration",
          validationStartMark,
          validationEndMark,
          { status: "error" }
        );
        if (ownsSession()) {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    uid,
    latestWorkoutStartTime,
    fingerprintRevision,
    maxHr,
    restingHr,
    sessionEpoch,
    isSessionCurrent,
    prerequisiteState.workouts,
    prerequisiteState.settings,
    prerequisiteState.races,
    prerequisiteState.overrides,
  ]);

  return {
    data,
    loading:
      enabled && uid !== null
        ? !data && !error && (ready || Object.values(prerequisiteState).includes("loading"))
        : false,
    error: enabled ? error : null,
  };
}
