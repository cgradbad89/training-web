import { validGarminZones } from "./garminHrZones";
import { validGarminHrDrift } from "./garminHrDrift";
import { projectMetrics } from "./garminMetrics";
import { consistentZone } from "@/lib/garmin/activityIdentity";
import { runLimits } from "@/lib/garmin/runLimits";
import type { HealthWorkout, MeasurementAvailability, ProviderWorkoutSummary } from "@/types/healthWorkout";
import { publishedDetailIdentity } from "./workoutAnalysisRevision";
import type { DetailProjection } from "@/types/workoutDetail";
import { garminAddedKinds, garminRunKinds, isAddedKind, isRunKind, type GarminAddedKind, type GarminRunKind } from "@/lib/garmin/activityKinds";
import { qualifyRun, type QualifiedRun, type RunWire } from "./effectiveRunHistory";

/** `d27Summary` of a treadmill run or non-run workout.
 * Outdoor run summaries have no `kind` and keep their original shape. */
export type AddedWire = Pick<RunWire, "workoutId" | "activeGeneration" | "publicationRevision" | "startMs" |
  "elapsedSeconds" | "timerSeconds" | "importedMs" | "avgHeartRate" | "cadenceSPM"> & {
  kind: GarminAddedKind;
  /** Required for treadmill runs, optional for rides. */
  distanceMeters?: number;
};

export interface SourceLocalStart {
  sourceDate: string;
  sourceTime: string;
  sourceTimeZone?: string;
}
export type RouteEvidence = "verified" | "unverified" | "none";
export type DistanceSource = "file" | "corrected";

export interface RunKindWire extends Omit<RunWire, "laps" | "projection">, SourceLocalStart {
  kind: GarminRunKind;
  schema: 3;
  structured: boolean;
  route: RouteEvidence;
  distanceSource: DistanceSource;
}
export type GarminWire = (RunWire & { kind?: undefined }) | AddedWire | RunKindWire;

export type QualifiedRunKind = HealthWorkout & Pick<ProviderWorkoutSummary, "availability"> & {
  sourceProvider: "garmin";
  activeGeneration: string;
  publicationRevision: number;
  elapsedSeconds: number;
  hasRoute: boolean;
  garminRunKind: GarminRunKind;
  structured: boolean;
  routeEvidence: RouteEvidence;
  distanceSource: DistanceSource;
};

export type QualifiedAddedWorkout = HealthWorkout & Pick<ProviderWorkoutSummary, "availability"> & {
  sourceProvider: "garmin";
  activeGeneration: string;
  publicationRevision: number;
  elapsedSeconds: number;
  hasRoute: false;
  laps?: QualifiedRun["laps"];
  projection?: DetailProjection;
};

const measuredOrMissing = (value: unknown) =>
  value === undefined || (typeof value === "number" && Number.isFinite(value) && value > 0);
const availability = (value: unknown): MeasurementAvailability => value === undefined ? "unavailable" : "measured";

function qualifyAdded(row: AddedWire): QualifiedAddedWorkout {
  const { kind, workoutId, activeGeneration, publicationRevision, startMs, elapsedSeconds, timerSeconds,
    distanceMeters, avgHeartRate, cadenceSPM, importedMs } = row;
  const { activityType, displayType, isRunLike } = garminAddedKinds[kind];
  const treadmill = kind === "treadmill_run";
  const endMs = startMs + Math.round(elapsedSeconds * 1000);
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(workoutId) ||
    !/^[a-f0-9]{64}$/.test(activeGeneration) ||
    !Number.isSafeInteger(publicationRevision) || publicationRevision < 1 ||
    !Number.isSafeInteger(startMs) || startMs <= 0 ||
    !Number.isSafeInteger(importedMs) || importedMs < endMs ||
    ![elapsedSeconds, timerSeconds].every(n => Number.isFinite(n) && n > 0) ||
    timerSeconds > elapsedSeconds || elapsedSeconds > runLimits.elapsedSeconds || endMs <= startMs ||
    (treadmill && (distanceMeters === undefined || distanceMeters > runLimits.distanceMeters)) ||
    (!treadmill && (cadenceSPM !== undefined || (kind !== "cycling" && distanceMeters !== undefined))) ||
    !measuredOrMissing(distanceMeters) ||
    !measuredOrMissing(avgHeartRate) || !measuredOrMissing(cadenceSPM)
  )
    throw Error("Incomplete Garmin workout");
  const distanceMiles = distanceMeters === undefined ? 0 : distanceMeters / 1609.344;
  const channel = (value: unknown): MeasurementAvailability => treadmill ? availability(value) : "unsupported";
  return {
    workoutId, activeGeneration, publicationRevision,
    sourceProvider: "garmin", publicationStatus: "published", sourceName: "Garmin",
    activityType, displayType, name: displayType, isRunLike,
    startDate: new Date(startMs), endDate: new Date(endMs), syncedAt: new Date(importedMs),
    durationSeconds: timerSeconds, elapsedSeconds,
    distanceMiles, distanceMeters: distanceMeters ?? null, distanceMilesRecorded: distanceMeters !== undefined,
    avgPaceSecPerMile: treadmill ? timerSeconds / distanceMiles : null,
    avgSpeedMPS: distanceMeters === undefined ? null : distanceMeters / timerSeconds,
    avgHeartRate: avgHeartRate ?? null, cadenceSPM: cadenceSPM ?? null,
    elevationGainM: null, calories: null, hasRoute: false,
    hrDriftPct: null, efficiencyRaw: null, efficiencyScore: null,
    availability: {
      durationSeconds: "measured", elapsedSeconds: "measured", avgHeartRate: availability(avgHeartRate),
      distanceMeters: kind === "cycling" ? availability(distanceMeters) : channel(distanceMeters), cadenceSPM: channel(cadenceSPM),
      elevationGainM: "unsupported", calories: "unsupported",
    },
  };
}

type RunMetadata = Pick<RunKindWire, keyof SourceLocalStart | "kind" | "structured" | "route" | "distanceSource">;

/** Shared by the summary and detail readers. Garmin's wall clock survives a missing or conflicting zone. */
export function readRunMetadata(row: RunMetadata, startMs: number): RunMetadata {
  const { kind, structured, route, distanceSource, sourceDate, sourceTime, sourceTimeZone } = row;
  if (!isRunKind(kind) || typeof structured !== "boolean" ||
      (route !== "verified" && route !== "unverified" && route !== "none") ||
      (garminRunKinds[kind].route === "never" && route === "verified") ||
      (distanceSource !== "file" && distanceSource !== "corrected") ||
      typeof sourceDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ||
      new Date(sourceDate + "T00:00:00Z").getUTCDate() !== Number(sourceDate.slice(-2)) ||
      typeof sourceTime !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(sourceTime))
    throw Error("Invalid Garmin run metadata");

  const metadata = { kind, structured, route, distanceSource, sourceDate, sourceTime };
  const zone = consistentZone({ sourceDate, sourceTime, sourceTimeZone }, startMs);
  if (zone) return { ...metadata, sourceTimeZone: zone };
  return metadata;
}

export function qualifyRunKind(row: RunKindWire): QualifiedRunKind {
  if (row.schema !== 3 || "laps" in row || "projection" in row) throw Error("Invalid Garmin run summary");
  const { kind, structured, route, distanceSource, ...local } = readRunMetadata(row, row.startMs);
  const { activityType, displayType } = garminRunKinds[kind];
  // distanceMeters already contains any Connect correction. Device laps belong to detail only.
  return {
    ...qualifyRun(row), ...local, activityType, displayType, name: displayType, distanceMilesRecorded: true,
    garminRunKind: kind, structured, routeEvidence: route, distanceSource, hasRoute: route === "verified",
  };
}

/** Only the D27 owner endpoint accepts UUIDs bound to immutable SHA-256 generations. */
export function settledGarminIdentity(workout: HealthWorkout) {
  const identity = publishedDetailIdentity(workout);
  if (workout.sourceProvider === "garmin" && identity &&
      typeof identity.workoutId === "string" && typeof identity.activeGeneration === "string" &&
      /^[a-f0-9]{64}$/.test(identity.activeGeneration) &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(identity.workoutId))
    return identity;
}

/** The one check of a stored Garmin summary, for every reader and the inventory. */
export function qualifyGarminWorkout(row: GarminWire): QualifiedRun | QualifiedAddedWorkout | QualifiedRunKind {
  if ("schema" in row) {
    if (row.schema !== 3) throw Error("Unknown Garmin workout schema");
    return qualifyRunKind(row);
  }
  if (row.kind === undefined) return qualifyRun(row);
  if (!isAddedKind(row.kind)) throw Error("Unknown Garmin workout kind");
  return qualifyAdded(row);
}

function parentMillis(value: unknown) {
  if (value instanceof Date) return +value;
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") return value.toMillis();
}

/** Read one published Garmin `healthWorkouts` parent. Throws on anything else. */
export function garminParentWorkout(id: string, data: Record<string, unknown>) {
  const summary = data.d27Summary as GarminWire | undefined;
  if (data.sourceProvider !== "garmin" || data.publicationStatus !== "published" || !summary ||
    summary.workoutId !== id || summary.activeGeneration !== data.activeGeneration ||
    summary.publicationRevision !== data.publicationRevision)
    throw Error("Invalid Garmin workout");
  const base = projectMetrics(qualifyGarminWorkout(summary), summary.kind ?? "outdoor_run", data.d27Metrics);
  const workout: typeof base & Pick<HealthWorkout, "garminHrDrift" | "garminHrZones"> = base;
  const matchesRun = (data.d27HrDrift !== undefined || data.d27HrZones !== undefined) &&
      data.workoutId === id && data.source === "garmin" &&
      data.sourceName === workout.sourceName && parentMillis(data.startDate) === +workout.startDate &&
      parentMillis(data.endDate) === +workout.endDate &&
      !data.entrySource && data.isRunLike === true && data.activityType === workout.activityType &&
      data.displayType === workout.displayType && data.durationSeconds === workout.durationSeconds &&
      data.distanceMeters === workout.distanceMeters && data.distanceMiles === workout.distanceMiles;
  if (matchesRun && validGarminHrDrift(data.d27HrDrift, workout)) workout.garminHrDrift = data.d27HrDrift;
  if (data.d27HrZones !== undefined) {
    // Legacy outdoor parents keep HR in the summary only.
    const agrees = (summary.kind === undefined && data.avgHeartRate === undefined) ||
      (data.avgHeartRate ?? null) === workout.avgHeartRate;
    workout.garminHrZones = matchesRun && agrees && !data.sourceBundle &&
      (data.elapsedSeconds === undefined || data.elapsedSeconds === workout.elapsedSeconds) &&
      validGarminZones(data.d27HrZones, workout) ? data.d27HrZones : null;
  }
  return workout;
}
