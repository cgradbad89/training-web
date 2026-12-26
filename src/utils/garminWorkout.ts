import type { HealthWorkout, MeasurementAvailability, ProviderWorkoutSummary } from "@/types/healthWorkout";
import type { DetailProjection } from "@/types/workoutDetail";
import { garminAddedKinds, isAddedKind, type GarminAddedKind } from "@/lib/garmin/activityKinds";
import { qualifyRun, type QualifiedRun, type RunWire } from "./effectiveRunHistory";

/** `d27Summary` of a treadmill run, strength session or Pilates session.
 * Outdoor run summaries have no `kind` and keep their original shape. */
export type AddedWire = Pick<RunWire, "workoutId" | "activeGeneration" | "publicationRevision" | "startMs" |
  "elapsedSeconds" | "timerSeconds" | "importedMs" | "avgHeartRate" | "cadenceSPM"> & {
  kind: GarminAddedKind;
  /** Treadmill runs only. */
  distanceMeters?: number;
};
export type GarminWire = (RunWire & { kind?: undefined }) | AddedWire;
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
    timerSeconds > elapsedSeconds || elapsedSeconds > 21600 || endMs <= startMs ||
    // A treadmill run needs its distance. The others must not carry one.
    (treadmill ? distanceMeters === undefined || !measuredOrMissing(distanceMeters) || distanceMeters > 150000
      : distanceMeters !== undefined || cadenceSPM !== undefined) ||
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
    avgPaceSecPerMile: distanceMeters === undefined ? null : timerSeconds / distanceMiles,
    avgSpeedMPS: distanceMeters === undefined ? null : distanceMeters / timerSeconds,
    avgHeartRate: avgHeartRate ?? null, cadenceSPM: cadenceSPM ?? null,
    elevationGainM: null, calories: null, hasRoute: false,
    hrDriftPct: null, efficiencyRaw: null, efficiencyScore: null,
    availability: {
      durationSeconds: "measured", elapsedSeconds: "measured", avgHeartRate: availability(avgHeartRate),
      distanceMeters: channel(distanceMeters), cadenceSPM: channel(cadenceSPM),
      elevationGainM: "unsupported", calories: "unsupported",
    },
  };
}

/** The one check of a stored Garmin summary, for every reader and the inventory. */
export function qualifyGarminWorkout(row: GarminWire): QualifiedRun | QualifiedAddedWorkout {
  if (row.kind === undefined) return qualifyRun(row);
  if (!isAddedKind(row.kind)) throw Error("Unknown Garmin workout kind");
  return qualifyAdded(row);
}

/** Read one published Garmin `healthWorkouts` parent. Throws on anything else. */
export function garminParentWorkout(id: string, data: Record<string, unknown>) {
  const summary = data.d27Summary as GarminWire | undefined;
  if (data.sourceProvider !== "garmin" || data.publicationStatus !== "published" || !summary ||
    summary.workoutId !== id || summary.activeGeneration !== data.activeGeneration ||
    summary.publicationRevision !== data.publicationRevision)
    throw Error("Invalid Garmin workout");
  return qualifyGarminWorkout(summary);
}
