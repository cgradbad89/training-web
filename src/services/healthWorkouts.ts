import { buildDeployment } from "@/lib/deployment";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { standingWorkoutWrites } from "./workoutAuthorityMode";
import { combinedRuns, routineById, routineEnabled, routineGeneration, markRoutineHistoryIncomplete } from "./routineRuns";
import { guardedDerived, guardedWrites } from "./workoutDerivedClient";
/**
 * HealthWorkout service.
 *
 * Firestore collection: users/{uid}/healthWorkouts
 * Doc ID: workout UUID (from HealthKit), or manual_<UUID> for manual activities
 *         (entrySource "manual" — see src/services/manualActivities.ts)
 *
 * Schema (Firestore field names written by iOS HealthKitSyncService):
 *   workoutId         string   (UUID)
 *   source            string   "healthkit"
 *   activityType      string   raw HK activity type
 *   displayType       string   human-readable type
 *   startDate         Timestamp
 *   endDate           Timestamp
 *   durationSeconds   number
 *   sourceName        string
 *   isRunLike         boolean
 *   hasRoute          boolean
 *   syncedAt          Timestamp
 *   sourceBundle?     string
 *   calories?         number
 *   avgHeartRate?     number
 *   distanceMiles?    number
 *   distanceMeters?   number
 *   avgPaceSecPerMile? number
 *   avgSpeedMPS?      number
 *   hrDriftPct?       number
 *   cadenceSPM?       number
 *   efficiencyRaw?    number
 *   efficiencyScore?  number
 */

import { withProviderWorkoutSummary, workoutSourceFields } from "@/utils/providerWorkoutSummary";
import { requiresPublishedDetail, withoutUnverifiedWorkoutCaches, workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import {
  collection,
  doc,
  getCountFromServer,
  getDocs,
  getDocsFromServer,
  getDoc,
  setDoc,
  onSnapshot,
  runTransaction,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  writeBatch,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { workoutModelSummary, manualWorkoutFields } from "@/utils/workoutModelSummary";
import {
  type HealthWorkout,
  type TrainingLoadMethod,
  type TrainingLoadFields,
} from "@/types/healthWorkout";
import { type WeatherSnapshot } from "@/types/weather";
import { type UserSettings } from "@/types/userSettings";
import {
  computeBestEfforts,
  EMPTY_BEST_EFFORTS,
  nextVerificationAttempts,
  parseStoredBestEfforts,
  routeDistanceMeters,
  shouldReplaceBestEfforts,
  withBestEffortsFreshness,
  type BestEffortKey,
  type BestEffortsMap,
  type WorkoutRouteFacts,
} from "@/utils/bestEfforts";
import {
  computeTrainingLoadV2,
  computeStreamedTrainingLoad,
  resolveMaxHr,
  resolveRestingHr,
  shouldEnrichLoad,
  MIN_HRSTREAM_SAMPLES,
} from "@/utils/trainingLoad";
import { fetchRoutePoints, type RoutePoint } from "@/services/routes";
import { fetchHRStream } from "@/services/hrStream";
import {
  parseOverlayChartCache,
  type OverlayChartCache,
} from "@/utils/overlayChartCache";
import {
  parseZoneBreakdown,
  type ZoneBreakdownCache,
} from "@/utils/zoneBreakdown";
import {
  parseSimplifiedPath,
  type SimplifiedPathPoint,
} from "@/utils/simplifyPolyline";
import {
  deriveRouteClusterId,
  isNolocClusterId,
} from "@/utils/routeClusterId";
import { getRouteStartPoint } from "@/utils/routeCache";

function stripUndefined<T extends object>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

const BEST_EFFORT_KEYS = Object.keys(EMPTY_BEST_EFFORTS) as BestEffortKey[];

const parseBestEfforts = parseStoredBestEfforts;

function bestEffortsEqual(
  a: BestEffortsMap | undefined,
  b: BestEffortsMap
): boolean {
  if (!a) return false;
  return (
    BEST_EFFORT_KEYS.every((key) => a[key] === b[key]) &&
    a.computedFromRouteComplete === b.computedFromRouteComplete &&
    a.computedFromPointCount === b.computedFromPointCount &&
    a.computationVersion === b.computationVersion &&
    a.computedFromRouteDistanceMeters === b.computedFromRouteDistanceMeters &&
    (a.verificationAttempts ?? 0) === (b.verificationAttempts ?? 0)
  );
}

/** A Firestore number that is a positive safe integer, else undefined. */
function positiveSafeInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}

export const docToHealthWorkout = withProviderWorkoutSummary<HealthWorkout>((id, data) => {
  return withoutUnverifiedWorkoutCaches({
    ...workoutModelSummary(id, data),
    ...manualWorkoutFields(data),
    distanceMilesRecorded: typeof data.distanceMiles === "number" && Number.isFinite(data.distanceMiles),
    // Display-hint marker only (see HealthWorkout.routeComplete). Preserve the
    // tri-state: true / false / undefined (legacy absent → treated as complete).
    routeComplete:
      typeof data.routeComplete === "boolean"
        ? (data.routeComplete as boolean)
        : undefined,
    routePointCount: positiveSafeInt(data.routePointCount),
    routeCacheBasisPointCount: positiveSafeInt(data.routeCacheBasisPointCount),
    sourceBundle: data.sourceBundle as string | undefined,
    calories: (data.calories as number) ?? 0,
    avgSpeedMPS: (data.avgSpeedMPS as number | null) ?? null,
    hrDriftPct: (data.hrDriftPct as number | null) ?? null,
    cadenceSPM: (data.cadenceSPM as number | null) ?? null,
    efficiencyRaw: (data.efficiencyRaw as number | null) ?? null,
    efficiencyScore: (data.efficiencyScore as number | null) ?? null,
    prBadges: Array.isArray(data.prBadges)
      ? (data.prBadges as unknown[]).filter(
          (v): v is string => typeof v === "string"
        )
      : undefined,
    bestEfforts: parseBestEfforts(data.bestEfforts),
    trainingLoadV2:
      typeof data.trainingLoadV2 === "number" &&
      Number.isFinite(data.trainingLoadV2)
        ? (data.trainingLoadV2 as number)
        : data.trainingLoadV2 === null
          ? null
          : undefined,
    trainingLoadMethod:
      data.trainingLoadMethod === "streamed" ||
      data.trainingLoadMethod === "avg-hr-fallback" ||
      data.trainingLoadMethod === "none"
        ? data.trainingLoadMethod
        : undefined,
    trainingLoadBasisComplete:
      typeof data.trainingLoadBasisComplete === "boolean"
        ? (data.trainingLoadBasisComplete as boolean)
        : undefined,
    overlayChartCache: parseOverlayChartCache(data.overlayChartCache),
    gapSecPerMile:
      typeof data.gapSecPerMile === "number" &&
      Number.isFinite(data.gapSecPerMile)
        ? (data.gapSecPerMile as number)
        : undefined,
    // Preserve the tri-state: a finite number, an explicit null (real geometry
    // with no derivable net rise), or undefined (never cached). Only undefined
    // leaves the run-detail cache incomplete (route re-read to backfill).
    gapNetRiseM:
      typeof data.gapNetRiseM === "number" && Number.isFinite(data.gapNetRiseM)
        ? (data.gapNetRiseM as number)
        : data.gapNetRiseM === null
          ? null
          : undefined,
    gapAggregateGradeFlat:
      typeof data.gapAggregateGradeFlat === "boolean"
        ? (data.gapAggregateGradeFlat as boolean)
        : undefined,
    zoneBreakdown: parseZoneBreakdown(data.zoneBreakdown),
    simplifiedPath: parseSimplifiedPath(data.simplifiedPath),
  });
});

function readWorkoutDocument(id: string, data: Record<string, unknown>): HealthWorkout {
  if (data.sourceProvider === "garmin") {
    // Only the generated Firestore adapter supplies a symbol in place of a
    // database. A real SDK client still requires standing D27 authority.
    const generated = buildDeployment() === "preview" && typeof db === "symbol";
    if (standingWorkoutWrites() || generated) return garminParentWorkout(id, data);
  }
  return docToHealthWorkout(id, data);
}

export interface WorkoutHistorySnapshot {
  rawCount: number;
  withdrawnIds: string[];
}

interface WorkoutReadOptions {
  serverOnly?: boolean;
  onHistory?: (snapshot: WorkoutHistorySnapshot) => void;
}

function visibleWorkoutDocuments(
  documents: readonly { id: string; data(): Record<string, unknown> }[],
  onHistory?: WorkoutReadOptions["onHistory"],
): HealthWorkout[] {
  const withdrawnIds: string[] = [];
  const rows = documents.flatMap(document => {
    const data = document.data();
    if (data.publicationStatus !== "withdrawn") return [readWorkoutDocument(document.id, data)];
    withdrawnIds.push(document.id);
    return [];
  });
  onHistory?.({ rawCount: documents.length, withdrawnIds });
  return rows;
}

export async function fetchHealthWorkouts(
  uid: string,
  opts: WorkoutReadOptions & { limitCount?: number } = {}
): Promise<HealthWorkout[]> {
  const constraints: QueryConstraint[] = [orderBy("startDate", "desc")];
  if (opts.limitCount) constraints.push(limit(opts.limitCount));

  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    ...constraints
  );
  const routine = routineEnabled();
  const revision = routine ? routineGeneration() : null;
  const serverOnly = opts.serverOnly || routine;
  const snap = await (serverOnly ? getDocsFromServer(q) : getDocs(q));
  if (revision !== null && revision !== routineGeneration()) throw Error("Stale workout history");
  if (serverOnly && (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites)) {
    if (routine) markRoutineHistoryIncomplete();
    throw Error("Unverified native history");
  }
  // Withdrawals occupy query slots even though they contribute no workout.
  if (routine && opts.limitCount && snap.docs.length >= opts.limitCount) {
    markRoutineHistoryIncomplete();
    throw Error("Incomplete native history");
  }
  return combinedRuns(uid, visibleWorkoutDocuments(snap.docs, opts.onHistory));
}

/**
 * Bounded `startDate`-range read of healthWorkouts. `start` is inclusive; `end`
 * is inclusive when provided. Both bounds sit on the single `startDate` field,
 * so only Firestore's automatic single-field index is required — no composite
 * index. Ordered newest-first for parity with {@link fetchHealthWorkouts}.
 *
 * Replaces the run-detail page's unconditional 500-doc cap with narrow,
 * purpose-specific windows (56-day recency for impact, ±2-day for plan-title
 * matching, 180-day seed for the CTL live fallback).
 */
export async function fetchHealthWorkoutsInRange(
  uid: string,
  start: Date,
  end?: Date,
  options: WorkoutReadOptions = {},
): Promise<HealthWorkout[]> {
  const constraints: QueryConstraint[] = [where("startDate", ">=", start)];
  if (end) constraints.push(where("startDate", "<=", end));
  constraints.push(orderBy("startDate", "desc"));

  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    ...constraints
  );
  const snap = await (options.serverOnly ? getDocsFromServer(q) : getDocs(q));
  if (options.serverOnly && (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites)) {
    throw Error("Unverified workout changes");
  }
  return combinedRuns(uid, visibleWorkoutDocuments(snap.docs, options.onHistory),
    +start, end ? +end + 1 : Number.MAX_SAFE_INTEGER);
}



export async function fetchHealthWorkout(
  uid: string,
  workoutId: string
): Promise<HealthWorkout | null> {
  const qualified=await routineById(uid,workoutId);
  if(qualified)return qualified;
  const snap = await getDoc(
    doc(db, "users", uid, "healthWorkouts", workoutId)
  );
  if (!snap.exists()) return null;
  const data = snap.data() as Record<string, unknown>;
  return data.publicationStatus === "withdrawn" ? null : readWorkoutDocument(snap.id, data);
}

/** AutoMatch's live page size. This bounds each read, not the total candidate set. */
export const AUTO_MATCH_CANDIDATE_PAGE_SIZE = 250;

export type HealthWorkoutQueryCursor = QueryDocumentSnapshot<DocumentData>;

export interface AutoMatchCandidatePageOptions {
  /** Already-mapped first live-listener page, in descending startDate order. */
  initialCandidates?: HealthWorkout[];
  initialDocumentCount?: number;
  /** Last Firestore document from initialCandidates, used by startAfter(). */
  initialCursor?: HealthWorkoutQueryCursor;
}

function autoMatchCandidateQuery(
  uid: string,
  earliestDueDayStart: Date,
  cursor?: HealthWorkoutQueryCursor
) {
  const constraints: QueryConstraint[] = [
    where("isRunLike", "==", false),
    where("startDate", ">=", earliestDueDayStart),
    orderBy("startDate", "desc"),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(AUTO_MATCH_CANDIDATE_PAGE_SIZE));
  return query(
    collection(db, "users", uid, "healthWorkouts"),
    ...constraints
  );
}

function autoMatchPageCoversDueBoundary(
  page: HealthWorkout[],
  documentCount: number,
  earliestDueDayStart: Date
): boolean {
  if (documentCount < AUTO_MATCH_CANDIDATE_PAGE_SIZE) return true;
  const oldest = page[page.length - 1];
  return Boolean(
    oldest && oldest.startDate.getTime() < earliestDueDayStart.getTime()
  );
}

/**
 * Fetch all non-run AutoMatch candidates through the entire local calendar day
 * of the earliest due incomplete workout session.
 *
 * The live listener supplies the recent first page and its last-document
 * cursor. A saturated page is followed with the same filtered query plus
 * startAfter(lastDocument). The production query cannot return a candidate
 * before its due-day-midnight lower bound, so normal exhaustion is proved only
 * when Firestore returns fewer than 250 documents. An exact multiple therefore
 * requires one final empty read. The oldest-before-boundary check is retained
 * only as a defensive guard for a caller-supplied initial page.
 */
export async function fetchAutoMatchCandidatesThroughDate(
  uid: string,
  earliestDueDate: Date,
  options: AutoMatchCandidatePageOptions = {}
): Promise<HealthWorkout[]> {
  const earliestDueDayStart = new Date(earliestDueDate);
  earliestDueDayStart.setHours(0, 0, 0, 0);

  const combined: HealthWorkout[] = [];
  const seenWorkoutIds = new Set<string>();
  const appendPage = (page: HealthWorkout[]) => {
    for (const workout of page) {
      if (seenWorkoutIds.has(workout.workoutId)) continue;
      seenWorkoutIds.add(workout.workoutId);
      combined.push(workout);
    }
  };

  let cursor = options.initialCursor;
  if (options.initialCandidates) {
    appendPage(options.initialCandidates);
    if (
      autoMatchPageCoversDueBoundary(
        options.initialCandidates,
        options.initialDocumentCount ?? options.initialCandidates.length,
        earliestDueDayStart
      )
    ) {
      return combined;
    }
  }

  // A saturated initial page should always provide a listener cursor. If it
  // does not, re-read page 1 rather than silently accepting an incomplete set.
  while (true) {
    const snap = await getDocsFromServer(
      autoMatchCandidateQuery(uid, earliestDueDayStart, cursor)
    );
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
      throw Error("Unconfirmed AutoMatch candidates");
    }
    const page = visibleWorkoutDocuments(snap.docs);
    appendPage(page);

    if (
      autoMatchPageCoversDueBoundary(
        page,
        snap.docs.length,
        earliestDueDayStart
      )
    ) {
      return combined;
    }

    cursor = snap.docs[snap.docs.length - 1];
  }
}

/**
 * Real-time listener for healthWorkouts. Calls `onData` whenever the
 * result set changes (initial load + subsequent writes from iOS sync).
 * Returns an unsubscribe function — caller MUST call it on unmount.
 */
export function onHealthWorkoutsSnapshot(
  uid: string,
  opts: { limitCount?: number; isRunLike?: boolean; startDate?: Date },
  onData: (
    workouts: HealthWorkout[],
    lastDocument?: HealthWorkoutQueryCursor,
    documentCount?: number,
  ) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const constraints: QueryConstraint[] = [];
  if (opts.isRunLike !== undefined) {
    constraints.push(where("isRunLike", "==", opts.isRunLike));
  }
  if (opts.startDate) {
    constraints.push(where("startDate", ">=", opts.startDate));
  }
  constraints.push(orderBy("startDate", "desc"));
  if (opts.limitCount) constraints.push(limit(opts.limitCount));

  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    ...constraints
  );

  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snap) => {
      // AutoMatch writes completions. Invalidate a stale pool, then allow a
      // metadata-only server confirmation to deliver the same documents.
      if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
        onData([]);
        return;
      }
      const workouts = visibleWorkoutDocuments(snap.docs);
      onData(workouts, snap.docs[snap.docs.length - 1], snap.docs.length);
    },
    (err) => {
      console.error("[onHealthWorkoutsSnapshot] listener error:", err);
      onError?.(err);
    }
  );
}

// ── Best-effort recovery: in-flight deduplication and a per-session attempt memo ────────────────────────────────
// One computation/save per (user, workout) at a time; a second caller shares the first's promise. The memo remembers the stored
// record signature a recovery was already attempted against, so a visit in the same session never re-reads a route for the same
// unchanged record (the route read is the expensive part). It is in-memory only and never persisted.
const bestEffortsInFlight = new Map<string, Promise<BestEffortsMap>>();
const bestEffortsAttempted = new Map<string, string>();
const bestEffortsKey = (uid: string, workoutId: string) => JSON.stringify([uid, workoutId]);
export function bestEffortsSignature(existing: BestEffortsMap | undefined): string {
  return existing === undefined ? "none" : JSON.stringify([existing.computationVersion, existing.computedFromRouteComplete, existing.computedFromPointCount,
    existing.verificationAttempts ?? 0, BEST_EFFORT_KEYS.map((key) => existing[key])]);
}
/** True when a recovery was already attempted this session against exactly this stored record. */
export function hasAttemptedBestEfforts(uid: string, workoutId: string, existing: BestEffortsMap | undefined): boolean {
  return bestEffortsAttempted.get(bestEffortsKey(uid, workoutId)) === bestEffortsSignature(existing);
}
/** Test/auth-boundary reset. */
export function resetBestEffortsRecoveryState(): void {
  bestEffortsInFlight.clear();
  bestEffortsAttempted.clear();
  routeGrowthChecks.clear();
}

// ── Late route growth: independent, cheap evidence that a route has more points than the stored record was computed from ──
// An aggregate COUNT of the route subcollection (≈ 1 billed read per 1,000 points; same read permission as the route itself).
// Used only for a record that exhausted its bounded retries: a sparse or corrupt route has the SAME count as before and stays
// bounded; a route that was still uploading has MORE points and earns a fresh set of attempts. Memoized per session and record.
const routeGrowthChecks = new Map<string, Promise<boolean>>();
export async function checkBestEffortsRouteGrowth(uid: string, workoutId: string, existing: BestEffortsMap | undefined, options: { isCurrent?: () => boolean } = {}): Promise<boolean> {
  if (!existing || typeof existing.computedFromPointCount !== "number") return false;
  const key = JSON.stringify([uid, workoutId, bestEffortsSignature(existing)]);
  const known = routeGrowthChecks.get(key);
  if (known) return known;
  const stored = existing.computedFromPointCount;
  const promise = (async () => {
    if (options.isCurrent?.() === false) return false;
    const count = (await getCountFromServer(collection(db, "users", uid, "healthWorkouts", workoutId, "route"))).data().count;
    return Number.isFinite(count) && count > stored;
  })().catch(() => false);
  routeGrowthChecks.set(key, promise);
  return promise;
}

export async function computeAndStoreBestEfforts(
  uid: string,
  workoutId: string,
  points: RoutePoint[],
  routeComplete: boolean,
  options: { isCurrent?: () => boolean; facts?: WorkoutRouteFacts; existing?: BestEffortsMap; routeGrew?: boolean } = {}
): Promise<BestEffortsMap> {
  if(guardedWrites()){if(options.isCurrent?.()===false)return EMPTY_BEST_EFFORTS;return (await guardedDerived(uid,workoutId,"bestEfforts")).bestEfforts;}
  const key = bestEffortsKey(uid, workoutId);
  const running = bestEffortsInFlight.get(key);
  if (running) return running;
  const promise = (async (): Promise<BestEffortsMap> => {
    const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
    const attemptedAgainst = bestEffortsSignature(options.existing);
    const computed = computeBestEfforts(points);
    const distance = routeDistanceMeters(points);
    const base = withBestEffortsFreshness(computed, routeComplete, points.length, { routeDistanceMeters: distance });
    if (options.isCurrent?.() === false) return base;
    // Marked BEFORE any I/O: a failed read/write must not turn into a route re-read on every visit within this session.
    bestEffortsAttempted.set(key, attemptedAgainst);
    // Read-decide-write is ATOMIC. Two sessions/devices can recover the same workout at once (one with a stale cached partial route);
    // a transaction makes the loser retry against the winner's record, so a newer or more complete result is never overwritten.
    // The callback may run more than once, so it is free of side effects.
    const result = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists() ? snap.data() : undefined;
      if (data && requiresPublishedDetail(workoutSourceFields(data))) return { value: EMPTY_BEST_EFFORTS, wrote: false };
      const existing = parseBestEfforts(data?.bestEfforts);
      // The attempt counter advances only while the result still looks implausible; a route observed to have GROWN starts a fresh budget.
      const attempts = nextVerificationAttempts(options.routeGrew ? undefined : existing, base, options.facts);
      const fresh = withBestEffortsFreshness(computed, routeComplete, points.length, { routeDistanceMeters: distance, verificationAttempts: attempts });
      if (options.isCurrent?.() === false || bestEffortsEqual(existing, fresh)) return { value: existing ?? fresh, wrote: false };
      // Never overwrite a better-grounded record with a partial calculation; report the authoritative one.
      if (!shouldReplaceBestEfforts(existing, fresh)) return { value: existing ?? fresh, wrote: false };
      tx.set(ref, stripUndefined({ bestEfforts: fresh }), { merge: true });
      return { value: fresh, wrote: true };
    });
    return result.value;
  })().finally(() => { if (bestEffortsInFlight.get(key) === promise) bestEffortsInFlight.delete(key); });
  bestEffortsInFlight.set(key, promise);
  return promise;
}

/**
 * Persist a fetched WeatherSnapshot onto the workout document via an owner
 * merge write — the same pattern as computeAndStoreBestEfforts, so no new
 * Firestore rule is required. The web app augments the iOS-synced doc with
 * `weather`; merge leaves every other field untouched.
 */
export async function saveWeatherForWorkout(
  uid: string,
  workoutId: string,
  weather: WeatherSnapshot
): Promise<void> {
  if(guardedWrites()){await guardedDerived(uid,workoutId,"weather",{weather});return;}
  const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
  await setDoc(ref, stripUndefined({ weather }), { merge: true });
}

export type SaveWeatherOutcome = "saved" | "preserved" | "missing";

/**
 * Persist weather ONLY when the workout document exists and holds none. The
 * read-check-write runs in one transaction, so a concurrent tab, the Run Detail
 * backfill and the background runner can never replace an existing snapshot (and
 * with it its original `fetchedAt`). Uses the same owner merge-write permission
 * as saveWeatherForWorkout; no rule change.
 *   "saved"     — written
 *   "preserved" — a snapshot already existed; nothing written
 *   "missing"   — the workout document no longer exists; nothing created
 */
export async function saveWeatherForWorkoutIfAbsent(
  uid: string,
  workoutId: string,
  weather: WeatherSnapshot
): Promise<SaveWeatherOutcome> {
  if(guardedWrites())return (await guardedDerived(uid,workoutId,"weatherIfAbsent",{weather})).weather?"saved":"preserved";
  const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return "missing";
    if ((snap.data() as Record<string, unknown>).weather != null) return "preserved";
    tx.set(ref, stripUndefined({ weather }), { merge: true });
    return "saved";
  });
}

/**
 * Compute Training Load V2 for a single workout and persist it.
 *
 * Mirrors computeAndStoreBestEfforts: resolves the profile HR anchors, then
 * selects the load model via a 3-tier chain and merges the result back via
 * owner setDoc(merge:true) — the same write pattern computeAndStoreBestEfforts
 * uses in production (so no new Firestore rule is required). NEVER writes 0 for
 * a null load: a null is written explicitly so the UI renders "—".
 *
 * Method-selection (3-tier):
 *   1. hasRoute       → per-second streamed integral over route-point HR
 *                       (UNCHANGED run path). method "streamed".
 *   2. hasHRStream    → per-sample streamed integral over the iOS hrStream
 *                       subcollection. method "streamed". Teaches non-route
 *                       workouts (HIIT/OTF/strength) a true intensity basis.
 *   3. else           → avg-HR Banister baseline. method "avg-hr-fallback".
 *
 * An empty/too-sparse hrStream despite hasHRStream falls through to tier 3
 * (defensive — never errors).
 */
export interface EnrichedTrainingLoadResult extends TrainingLoadFields {
  workoutId: string;
  trainingLoadV2: number | null;
  trainingLoadMethod: TrainingLoadMethod;
  trainingLoadBasisComplete: boolean;
}

export async function computeAndStoreTrainingLoad(
  uid: string,
  workoutId: string,
  settings: UserSettings | null | undefined,
  options: { isCurrent?: () => boolean } = {}
): Promise<EnrichedTrainingLoadResult | null> {
  // Background page consumers may retire while metadata/raw acquisition awaits.
  // Explicit backfill/recompute callers retain the default uninterrupted writer.
  const isCurrent = () => options.isCurrent?.() ?? true;
  if (!isCurrent()) return null;
  if(guardedWrites()){const patch=await guardedDerived(uid,workoutId,"trainingLoad");return isCurrent()?{workoutId,...patch}:null;}
  const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
  const snap = await getDoc(ref);
  if (!isCurrent() || !snap.exists()) return null;

  const data = snap.data() as Record<string, unknown>;
  const metadata = workoutSourceFields(data);
  if (requiresPublishedDetail(metadata)) return null;
  const maxHr = resolveMaxHr(settings);
  const restingHr = resolveRestingHr(settings);
  const durationSeconds = (data.durationSeconds as number) ?? 0;
  const avgHeartRate = (data.avgHeartRate as number | null) ?? null;
  const activityType = (data.activityType as string) ?? undefined;
  const hasRoute = (data.hasRoute as boolean) ?? false;
  const hasHRStream = (data.hasHRStream as boolean) ?? false;
  // Record whether the route basis is COMPLETE at compute time. Only an explicit
  // routeComplete === false (iOS partial route still syncing) counts as
  // incomplete; true / absent (legacy) are treated as complete. This is the
  // signal shouldEnrichLoad (case c) uses to recompute exactly once after a
  // two-pass sync finishes.
  const basisComplete = data.routeComplete !== false;

  let load: number | null;
  let method: "streamed" | "avg-hr-fallback" | "none";

  // Tier 1 — route runs: per-second integral over route-point HR (UNCHANGED).
  if (hasRoute) {
    const points = await fetchRoutePoints(uid, workoutId, { isCurrent });
    if (!isCurrent()) return null;
    const result = computeStreamedTrainingLoad(
      points.map((p) => ({ timestamp: p.timestamp, hr: p.hr })),
      durationSeconds,
      avgHeartRate,
      maxHr,
      restingHr,
      activityType,
      workoutId
    );
    load = result.load;
    method = result.method;
  } else if (hasHRStream) {
    // Tier 2 — non-route workouts with an iOS hrStream: integrate over the
    // per-sample HR. The hrStream samples ARE the points array (reuse
    // computeStreamedTrainingLoad verbatim — same Δt-clamp/coverage logic).
    const samples = await fetchHRStream(uid, workoutId);
    if (!isCurrent()) return null;
    if (samples.length >= MIN_HRSTREAM_SAMPLES) {
      const result = computeStreamedTrainingLoad(
        samples.map((s) => ({ timestamp: s.timestamp, hr: s.hr })),
        durationSeconds,
        avgHeartRate,
        maxHr,
        restingHr,
        activityType,
        workoutId
      );
      load = result.load;
      method = result.method;
    } else {
      // Empty/too-sparse stream despite the flag → avg-HR fallback (no error).
      load = computeTrainingLoadV2(
        durationSeconds,
        avgHeartRate,
        maxHr,
        restingHr,
        activityType
      );
      method = "avg-hr-fallback";
    }
  } else {
    // Tier 3 — avg-HR Banister baseline.
    load = computeTrainingLoadV2(
      durationSeconds,
      avgHeartRate,
      maxHr,
      restingHr,
      activityType
    );
    method = "avg-hr-fallback";
  }

  // stripUndefined drops `undefined` keys but PRESERVES explicit null, so a
  // null load is stored (→ "—") rather than written as 0. trainingLoadBasisComplete
  // records the route-completeness this load was computed from, so a later
  // resume-completion can trigger exactly one recompute (shouldEnrichLoad case c).
  if (!isCurrent()) return null;
  await setDoc(
    ref,
    stripUndefined({
      trainingLoadV2: load,
      trainingLoadMethod: method,
      trainingLoadBasisComplete: basisComplete,
    }),
    { merge: true }
  );

  return {
    workoutId,
    trainingLoadV2: load,
    trainingLoadMethod: method,
    trainingLoadBasisComplete: basisComplete,
  };
}

/**
 * Backfill Training Load V2 across all of a user's runs. Mirrors
 * backfillBestEfforts: iterates run-like workouts, computes + stores each, and
 * tallies the outcome. Idempotent — safe to re-run (overwrites the field).
 */
export async function backfillTrainingLoad(
  uid: string,
  settings: UserSettings | null | undefined
): Promise<{
  processed: number;
  streamed: number;
  fallback: number;
  skipped: number;
}> {
  const stats = { processed: 0, streamed: 0, fallback: 0, skipped: 0 };

  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    where("isRunLike", "==", true),
    orderBy("startDate", "desc")
  );
  for await (const workoutDoc of recomputeRows(q)) {
    const result = await computeAndStoreTrainingLoad(
      uid,
      workoutDoc.id,
      settings
    );
    if (!result) {
      stats.skipped++;
      continue;
    }
    stats.processed++;
    if (result.trainingLoadMethod === "streamed") stats.streamed++;
    else stats.fallback++;
  }

  return stats;
}

/**
 * Recompute Training Load V2 for ALL of the user's HR-bearing workouts (ANY
 * activity type — runs, HIIT/OTF, strength, Pilates) under the given settings,
 * persisting each via computeAndStoreTrainingLoad (the verbatim per-workout
 * compute+write — no new math). This is the source-of-truth realignment run
 * when a user changes their HR anchors (max/resting) on the Settings page, so
 * the STORED loads track the new reserve instead of the values they were last
 * written with.
 *
 * UNLIKE backfillTrainingLoad, there is deliberately NO `isRunLike` filter:
 * HIIT/OTF is exactly where the avg-HRR factor (and therefore the anchors)
 * matter most, so it must be included. A doc is recomputed only when it has an
 * HR basis (route, hrStream, or a finite positive avgHeartRate) — mirroring the
 * widened admin backfill's selection; no-HR docs could only yield a null load,
 * so they are skipped (never written). Idempotent — safe to re-run.
 */
export async function recomputeAllTrainingLoad(
  uid: string,
  settings: UserSettings | null | undefined
): Promise<{
  processed: number;
  streamed: number;
  fallback: number;
  skipped: number;
}> {
  const stats = { processed: 0, streamed: 0, fallback: 0, skipped: 0 };

  // ALL workouts, any type (no isRunLike filter), newest-first.
  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    orderBy("startDate", "desc")
  );
  for await (const workoutDoc of recomputeRows(q)) {
    const data = workoutDoc.data() as Record<string, unknown>;
    const hasRoute = (data.hasRoute as boolean) ?? false;
    const hasHRStream = (data.hasHRStream as boolean) ?? false;
    const avgHeartRate = data.avgHeartRate;
    const hasFiniteAvgHr =
      typeof avgHeartRate === "number" &&
      Number.isFinite(avgHeartRate) &&
      avgHeartRate > 0;

    // No route, no stream, no usable avgHR ⇒ the 3-tier chain could only return
    // null. Skip pre-compute (matches the admin backfill's HR-basis filter).
    if (!hasRoute && !hasHRStream && !hasFiniteAvgHr) {
      stats.skipped++;
      continue;
    }

    let result: EnrichedTrainingLoadResult | null;
    try {
      result = await computeAndStoreTrainingLoad(uid, workoutDoc.id, settings);
    } catch (cause) {
      throw new TrainingLoadRecomputeError(workoutDoc.id, stats, cause);
    }
    if (!result) {
      stats.skipped++;
      continue;
    }
    stats.processed++;
    if (result.trainingLoadMethod === "streamed") stats.streamed++;
    else stats.fallback++;
  }

  return stats;
}

export type TrainingLoadRecomputeStats = Awaited<
  ReturnType<typeof recomputeAllTrainingLoad>
>;

/**
 * Progress-bearing failure for the sequential all-workout recompute. Already
 * completed writes stay persisted; callers can report the honest partial
 * result and keep the same anchors eligible for retry.
 */
export class TrainingLoadRecomputeError extends Error {
  constructor(
    public readonly failedWorkoutId: string,
    public readonly progress: TrainingLoadRecomputeStats,
    options?: unknown
  ) {
    super(`Training-load recomputation failed at workout ${failedWorkoutId}`, {
      cause: options,
    });
    this.name = "TrainingLoadRecomputeError";
  }
}

/**
 * Enrich-on-load: compute + store Training Load V2 for the workouts in a freshly
 * loaded list that need it. A workout needs it when it has an HR basis but no
 * stored load (STORE), or when it was stored via the avg-HR fallback and a
 * route/stream has since arrived (UPGRADE → "streamed") — see {@link shouldEnrichLoad}.
 *
 * Reuses computeAndStoreTrainingLoad VERBATIM (the same 3-tier writer the admin
 * backfill and the Settings recompute call) so there is exactly one load model and
 * no new math. Sequential (concurrency 1) to avoid a write burst on first load;
 * idempotent and safe to run after every shared-data update — the caller's
 * per-basis guard keeps the AppData patch→render cycle from repeating work.
 * Returns the exact successfully persisted fields for targeted local
 * AppData patching. One failed workout is logged and skipped without hiding
 * successful writes for the rest of the sequential batch.
 */
export async function enrichTrainingLoads(
  uid: string,
  workouts: HealthWorkout[],
  settings: UserSettings | null | undefined,
  options: { isCurrent?: () => boolean } = {}
): Promise<EnrichedTrainingLoadResult[]> {
  const isCurrent = () => options.isCurrent?.() ?? true;
  // Resolve HR anchors once (same source as the writer) so shouldEnrichLoad's
  // branch (d) avg-HR reference matches what computeAndStoreTrainingLoad will use.
  const maxHr = resolveMaxHr(settings);
  const restingHr = resolveRestingHr(settings);
  const enriched: EnrichedTrainingLoadResult[] = [];
  for (const workout of workouts) {
    if (!isCurrent()) break;
    if (requiresPublishedDetail(workout) || !shouldEnrichLoad(workout, maxHr, restingHr)) continue;
    try {
      const result = await computeAndStoreTrainingLoad(
        uid,
        workout.workoutId,
        settings,
        { isCurrent }
      );
      if (result) enriched.push(result);
    } catch (err) {
      if (!isCurrent()) break;
      console.error(
        `[enrichTrainingLoads] ${workout.workoutId} failed`,
        err
      );
    }
  }
  return enriched;
}

/**
 * All workouts sharing a deterministic route-cluster ID. Single-field equality
 * query (automatic index — no composite index needed); callers sort in memory.
 * This is the narrow replacement for the Route Performance all-workouts scan:
 * it reads only the cluster's docs (typically a handful) and is always
 * accurate because membership is derived per-run at write time, never cached
 * as an aggregate.
 */
export async function fetchWorkoutsByRouteCluster(
  uid: string,
  routeClusterId: string
): Promise<HealthWorkout[]> {
  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    where("routeClusterId", "==", routeClusterId)
  );
  const snap = await getDocs(q);
  return visibleWorkoutDocuments(snap.docs);
}

/** Merge-write the deterministic cluster ID (same pattern as best efforts). */
async function* recomputeRows(base:import("firebase/firestore").Query<DocumentData>){
  // Native recomputes require route subcollections and writable native parents.
  const native = (row: QueryDocumentSnapshot<DocumentData>) => !requiresPublishedDetail(workoutSourceFields(row.data()));
  if(!guardedWrites()){yield* (await getDocs(base)).docs.filter(native);return;}
  let last:QueryDocumentSnapshot<DocumentData>|undefined;
  for(let n=0;;n++){
    const page=await getDocsFromServer(query(base,...(last?[startAfter(last)]:[]),limit(100)));
    if(n>=32 && page.docs.length)throw Error("Workout recompute limit reached");
    yield* page.docs.filter(native);
    if(page.docs.length<100)return;
    last=page.docs.at(-1);
  }
}
export async function saveRouteClusterId(
  uid: string,
  workoutId: string,
  routeClusterId: string
): Promise<void> {
  if(guardedWrites()){await guardedDerived(uid,workoutId,"cluster",{routeClusterId});return;}
  const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
  await setDoc(ref, { routeClusterId }, { merge: true });
}

/** Merge-write the decimated overlay chart series onto the workout doc. */
export async function saveOverlayChartCache(
  uid: string,
  workoutId: string,
  cache: OverlayChartCache
): Promise<void> {
  if(guardedWrites()){await guardedDerived(uid,workoutId,"overlay",{overlayChartCache:cache});return;}
  const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
  await setDoc(ref, stripUndefined({ overlayChartCache: cache }), {
    merge: true,
  });
}

/** The route-derived caches the run-detail page computes lazily on a cache
 *  miss and merge-writes back in ONE pass. Every field is optional — only the
 *  pieces actually missing are supplied. */
export interface RunDetailCacheWrites {
  overlayChartCache?: OverlayChartCache;
  gapSecPerMile?: number;
  /** RunGap.netRiseM cached alongside gapSecPerMile. `null` is a valid value to
   *  persist (stripUndefined keeps null, drops only undefined). */
  gapNetRiseM?: number | null;
  /** RunGap.aggregateGradeFlat cached alongside gapSecPerMile. */
  gapAggregateGradeFlat?: boolean;
  zoneBreakdown?: ZoneBreakdownCache;
  simplifiedPath?: SimplifiedPathPoint[];
  /** Number of route points the parent route caches above were ALL computed
   *  from. Written only when zones, GAP KPI and map path were recomputed
   *  together in the same pass (see routeCacheFreshness.ts). */
  routeCacheBasisPointCount?: number;
}

/**
 * Merge-write whichever route-derived caches were missing onto the workout doc
 * in a single owner write (same pattern as saveOverlayChartCache, so no new
 * Firestore rule). stripUndefined drops the absent fields; a caller passing an
 * empty object writes nothing.
 */
export async function saveRunDetailCaches(
  uid: string,
  workoutId: string,
  writes: RunDetailCacheWrites
): Promise<boolean> {
  const payload = stripUndefined(writes);
  if (Object.keys(payload).length === 0) return false;
  if(guardedWrites()){await guardedDerived(uid,workoutId,"detail",payload);return true;}
  const ref = doc(db, "users", uid, "healthWorkouts", workoutId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists() || workoutPublicationBasis(workoutSourceFields(snap.data())) !== undefined) return false;
    tx.set(ref, payload, { merge: true });
    return true;
  });
}

/**
 * Lazily assign `routeClusterId` to the run-like, routed workouts in `workouts`
 * that are still missing it. One-time cost per run: a 1-doc start-point read
 * (module-cached via getRouteStartPoint — the SAME read the old geographic
 * clustering paid on EVERY page view) plus a batched merge write. Idempotent;
 * once every run has an ID this is a pure in-memory filter with zero reads.
 * Returns the number of workouts written.
 */
export async function backfillRouteClusterIds(
  uid: string,
  workouts: HealthWorkout[],
  options: { isCurrent?: () => boolean } = {}
): Promise<number> {
  const isCurrent = () => options.isCurrent?.() !== false;
  if (!isCurrent()) return 0;
  // A noloc ID on a routed run means the start point wasn't resolvable when
  // the ID was written — re-derive so it self-heals to a geographic ID.
  const missing = workouts.filter(
    (w) =>
      w.isRunLike &&
      w.hasRoute &&
      (w.routeClusterId === undefined || isNolocClusterId(w.routeClusterId))
  );
  if (missing.length === 0) return 0;

  // Resolve start points with bounded concurrency (mirrors clusterRoutesGeographic).
  const ids = new Map<string, string>();
  for (let i = 0; i < missing.length; i += 10) {
    if (!isCurrent()) return 0;
    const batch = missing.slice(i, i + 10);
    await Promise.all(
      batch.map(async (w) => {
        if (requiresPublishedDetail(w)) return null;
        const start = await getRouteStartPoint(uid, w.workoutId);
        // A null start is indistinguishable from a transient read failure —
        // never persist a distance-only ID for a routed run; retry next view.
        if (!start || !isCurrent()) return;
        const id = deriveRouteClusterId(w.distanceMiles, start);
        if (id !== w.routeClusterId) ids.set(w.workoutId, id);
      })
    );
  }

  // Batched merge writes (Firestore caps a WriteBatch at 500 ops).
  const entries = [...ids.entries()];
  let written = 0;
  for (let i = 0; i < entries.length; i += 400) {
    if (!isCurrent()) return written;
    if (guardedWrites()) {
      for(const [id,cluster] of entries.slice(i,i+400)) {
        if (!isCurrent()) return written;
        await saveRouteClusterId(uid,id,cluster);
        written++;
      }
      continue;
    }
    const batch = writeBatch(db);
    for (const [workoutId, routeClusterId] of entries.slice(i, i + 400)) {
      batch.set(
        doc(db, "users", uid, "healthWorkouts", workoutId),
        { routeClusterId },
        { merge: true }
      );
    }
    await batch.commit();
    written += Math.min(400, entries.length - i);
  }

  return written;
}

export async function backfillBestEfforts(uid: string): Promise<{
  scanned: number;
  computed: number;
  skippedAlreadyDone: number;
  skippedNoRoute: number;
}> {
  const stats = {
    scanned: 0,
    computed: 0,
    skippedAlreadyDone: 0,
    skippedNoRoute: 0,
  };

  const q = query(
    collection(db, "users", uid, "healthWorkouts"),
    where("hasRoute", "==", true),
    orderBy("startDate", "desc")
  );
  for await (const workoutDoc of recomputeRows(q)) {
    stats.scanned++;
    const data = workoutDoc.data() as Record<string, unknown>;

    // Idempotent resume path: do not spend route reads on already-backfilled
    // docs. Safe to interrupt and re-run.
    if (data.bestEfforts !== undefined) {
      stats.skippedAlreadyDone++;
      continue;
    }

    const points = await fetchRoutePoints(uid, workoutDoc.id);
    if (points.length < 2) {
      stats.skippedNoRoute++;
      continue;
    }

    await computeAndStoreBestEfforts(
      uid,
      workoutDoc.id,
      points,
      data.routeComplete !== false
    );
    stats.computed++;
  }

  return stats;
}
