import type { GarminHrDrift } from "@/utils/garminHrDrift";
import type { GarminRunKind } from "@/lib/garmin/activityKinds";
import type { DistanceSource, RouteEvidence, SourceLocalStart } from "@/utils/garminWorkout";
import type { BestEffortsMap } from "@/utils/bestEfforts";
import type { WeatherSnapshot } from "@/types/weather";
import type { MileSplit } from "@/utils/mileSplits";
import type { OverlayChartCache } from "@/utils/overlayChartCache";
import type { ZoneBreakdownCache } from "@/utils/zoneBreakdown";
import type { SimplifiedPathPoint } from "@/utils/simplifyPolyline";

/**
 * HealthWorkout — mirrors the Firestore document stored at
 * users/{uid}/healthWorkouts/{workoutId}
 *
 * Written by iOS HealthKitSyncService from HealthKit data, or by the web app's
 * manual activity workflow (`entrySource: "manual"`, src/services/manualActivities.ts).
 */

/** Display label written to `sourceName` on manually entered activities. */
export const MANUAL_ACTIVITY_SOURCE_NAME = "Manual Entry";

/** Optional parent metadata. An absent historical provider tag stays absent. */
export interface WorkoutSourceFields {
  sourceProvider?: string;
  activeGeneration?: string;
  publicationRevision?: number;
  publicationStatus?: "published" | "withdrawn";
}

export type WorkoutMeasurementChannel = "distanceMeters" | "avgHeartRate" | "cadenceSPM" | "elevationGainM";

/** Normalized same-session evidence supplied in memory, never fetched by a summary reader. */
export interface WorkoutSummaryEvidence {
  workoutId: string;
  activeGeneration?: string;
  publicationRevision?: number;
  environment: "indoor" | "outdoor" | "unknown";
  sessionCount: number;
  providerManual?: boolean;
  unsupportedChannels?: readonly WorkoutMeasurementChannel[];
  timerSeconds?: number;
  elapsedSeconds?: number;
}

export type MeasurementAvailability = "measured" | "unavailable" | "unsupported";

/** Nullable fixture view, deliberately separate from the numeric/date requirements of legacy consumers. */
export interface ProviderWorkoutSummary extends WorkoutSourceFields {
  workoutId: string;
  sourceProvider: string;
  sourceName: string;
  activityType: string;
  displayType: string;
  name: string;
  isRunLike: boolean;
  importedAt: Date | null;
  sourceUpdatedAt: Date | null;
  startDate: Date | null;
  endDate: Date | null;
  durationSeconds: number | null;
  elapsedSeconds: number | null;
  distanceMeters: number | null;
  distanceMiles: number | null;
  avgPaceSecPerMile: number | null;
  avgSpeedMPS: number | null;
  avgHeartRate: number | null;
  cadenceSPM: number | null;
  elevationGainM: number | null;
  calories: number | null;
  availability: Record<WorkoutMeasurementChannel | "durationSeconds" | "elapsedSeconds" | "calories", MeasurementAvailability>;
}

export interface HealthWorkout extends WorkoutSourceFields, Partial<SourceLocalStart> {
  garminRunKind?: GarminRunKind;
  structured?: boolean;
  routeEvidence?: RouteEvidence;
  distanceSource?: DistanceSource;
  workoutId: string;
  /** Provenance marker: "manual" = entered by the owner in the web app. Absent
   *  on every Apple Health record, which is the only other source. This, never
   *  the title or activity type, decides whether a record may be edited/deleted. */
  entrySource?: "manual";
  /** Owner-entered title (manual activities only). */
  customTitle?: string;
  /** Owner-entered notes (manual activities only). */
  notes?: string;
  /** Manual activities only — iOS docs carry `syncedAt` instead. */
  createdAt?: Date;
  updatedAt?: Date;
  /** Equals displayType — used as a display name across the UI */
  name: string;
  activityType: string;   // raw HK activity type string
  displayType: string;    // human-readable: "Run", "Treadmill Run", "Strength", etc.
  startDate: Date;
  endDate: Date;
  durationSeconds: number;
  sourceName: string;
  isRunLike: boolean;
  hasRoute: boolean;
  /** iOS route-completion marker: true = full route written, false = partial
   *  (still completing on a later wake), absent = legacy doc (treat as
   *  complete). Display-hint only — a partial route still renders its points;
   *  route availability is NEVER gated on this. */
  routeComplete?: boolean;
  /** iOS-written number of GPS route documents for this workout (read-only on
   *  the web). The freshness reference for every route-derived cache: a cache
   *  computed from fewer points than this is stale. Absent on legacy docs. */
  routePointCount?: number;
  /** Web-written: the number of route points the parent-doc route caches
   *  (zoneBreakdown, GAP KPI, simplifiedPath) were computed from. Absent on
   *  caches written before the point-count contract. */
  routeCacheBasisPointCount?: number;
  /** True when iOS wrote a per-sample HR stream subcollection (hrStream) for
   *  this workout. Drives the streamed-load path for non-route workouts.
   *  Absent/false ⇒ no stream (fall back to avg HR). */
  hasHRStream?: boolean;
  /** For qualified runs this is the verified server publication instant. */
  syncedAt: Date;
  elapsedSeconds?: number;
  sourceBundle?: string;
  calories: number | null;
  avgHeartRate: number | null;
  distanceMiles: number;
  /** Browser read projection. Distinguishes a stored mileage value from a missing field defaulted to zero. */
  distanceMilesRecorded?: boolean;
  distanceMeters: number | null;
  avgPaceSecPerMile: number | null;
  avgSpeedMPS: number | null;
  hrDriftPct: number | null;
  /** Qualified D27 evidence for Training Quality only. Keep the native field separate. */
  garminHrDrift?: GarminHrDrift;
  /** Absent on older imports. Null marks a rejected parent channel. */
  garminHrZones?: import("@/utils/garminHrZones").GarminHrZones | null;
  cadenceSPM: number | null;
  efficiencyRaw: number | null;
  efficiencyScore: number | null;
  elevationGainM: number | null;
  /** PR badge labels held by this run, e.g. ["5K PR", "1 Mile PR"].
   *  Computed by PRComputerRunner; absent or empty = no PRs. */
  prBadges?: string[];
  /** Standard-distance best efforts, keyed by distance → timeSeconds | null,
   *  plus the route-completeness/point-count/version freshness basis. */
  bestEfforts?: BestEffortsMap;
  /** Training Load V2 (Banister HR-reserve) score; null when HR/duration can't
   *  yield a score (UI renders "—"). Written by computeAndStoreTrainingLoad. */
  trainingLoadPublicationBasis?: string;
  trainingLoadV2?: number | null;
  /** Which V2 model produced trainingLoadV2: per-second "streamed" integral or
   *  the avg-HR baseline ("avg-hr-fallback"). */
  trainingLoadMethod?: TrainingLoadMethod;
  /** Whether the route basis was COMPLETE (routeComplete !== false) at the moment
   *  trainingLoadV2 was computed. Written by computeAndStoreTrainingLoad. Lets the
   *  enrich guard recompute a "streamed" load exactly once after a two-pass iOS
   *  sync finishes — when routeComplete flips to true but this still reads false —
   *  without re-running healthy, already-complete loads. Absent on legacy docs. */
  trainingLoadBasisComplete?: boolean;
  /** Historical weather at the run's start point/time, fetched from Open-Meteo
   *  and persisted by the web app. Absent on iOS-synced docs until backfilled
   *  (null/undefined = not yet fetched or no GPS). */
  weather?: WeatherSnapshot | null;
  /** Deterministic route-cluster ID (see src/utils/routeClusterId.ts). Written
   *  lazily by the web app (run-detail view / backfill); absent until then.
   *  Drives the narrow Route Performance query. */
  routeClusterId?: string;
  /** Decimated pace/HR/elevation series for the overlay chart, computed once
   *  from the route subcollection and cached here by the web app. Absent until
   *  the run's detail page has been viewed. */
  overlayChartCache?: OverlayChartCache;
  /** Run-level grade-adjusted pace (sec/mi) — the GAP KPI value. Cached from the
   *  full route on first detail view; lets the KPI render without a route read.
   *  No basis field, so it is only used/written when there is no distance or
   *  duration override (an override recomputes GAP live from the route). */
  gapSecPerMile?: number;
  /** Run NET elevation change (metres, end − start) from the SAME GAP
   *  computation that produced gapSecPerMile — RunGap.netRiseM. Drives the Total
   *  Ascent "Net ±X ft" sublabel on the cache-hit (route-skip) path. Written
   *  alongside gapSecPerMile; `null` is a valid cached value (real geometry with
   *  no derivable net, e.g. all-stopped), distinct from `undefined` (never
   *  cached → gate treats the doc as incomplete). */
  gapNetRiseM?: number | null;
  /** RunGap.aggregateGradeFlat from the same GAP computation: true when the run
   *  HAS elevation geometry but the aggregate grade resolved to flat, so the GAP
   *  KPI is labelled "flat" on the cache-hit path. Written alongside
   *  gapSecPerMile; absent (undefined) on legacy gapSecPerMile-only docs. */
  gapAggregateGradeFlat?: boolean;
  /** Cached HR + pace zone breakdown, tagged with the maxHR / threshold pace it
   *  was computed against (stale when the current settings differ). Absent until
   *  the run's detail page has been viewed. */
  zoneBreakdown?: ZoneBreakdownCache;
  /** Douglas–Peucker simplified map path, computed once from the full route so
   *  the map renders without a route read. Absent until the detail page has been
   *  viewed. */
  simplifiedPath?: SimplifiedPathPoint[];
  /** TRANSIENT (never persisted to Firestore): per-mile splits hydrated from the
   *  GPS `route` subcollection (pace) merged with the `mileSplits` subcollection
   *  (per-mile avgBpm). Attached at the wiring layer for HR-gated best-effort
   *  extraction — see src/utils/bestEffortExtraction.ts. */
  mileSplits?: MileSplit[];
}

export type TrainingLoadMethod =
  | "streamed"
  | "avg-hr-fallback"
  | "none";

export interface TrainingLoadFields {
  trainingLoadV2: number | null;
  trainingLoadMethod: TrainingLoadMethod;
  trainingLoadBasisComplete: boolean;
}

export function isManualActivity(w: Pick<HealthWorkout, "entrySource">): boolean {
  return w.entrySource === "manual";
}

export function isRunWorkout(w: HealthWorkout): boolean {
  return w.isRunLike;
}

export function isNonRunWorkout(w: HealthWorkout): boolean {
  return !w.isRunLike;
}

// Efficiency-score helpers (computeEfficiencyDisplay / efficiencyColor) were
// removed when the efficiency metric was replaced by Training Load — see
// src/utils/trainingLoad.ts. The Firestore fields `efficiencyRaw` and
// `efficiencyScore` on HealthWorkout remain in the type for backward compat
// with iOS-synced docs but are no longer read by any UI.

export function driftColor(pct: number): "good" | "ok" | "low" {
  if (pct <= 5) return "good";
  if (pct <= 12) return "ok";
  return "low";
}
