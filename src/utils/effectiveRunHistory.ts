import { runLimits } from "@/lib/garmin/runLimits";
import type { HealthWorkout, ProviderWorkoutSummary } from "@/types/healthWorkout";
import { withProviderWorkoutSummary } from "./providerWorkoutSummary";
import { selectEffectiveWorkouts } from "./selectActiveWorkouts";
import type { WorkoutOverride } from "@/types/workoutOverride";

import type { DetailProjection } from "@/types/workoutDetail";
export type RunWire = {
  avgHeartRate?: number;
  cadenceSPM?: number;
  elevationGainM?: number;
  laps?: Pick<
    import("@/types/workoutDetail").DeviceLap,
    "lapIndex" | "timerSeconds" | "elapsedSeconds" | "distanceM" | "avgHeartRate"
  >[];
  projection?: DetailProjection;
  workoutId: string;
  activeGeneration: string;
  publicationRevision: number;
  startMs: number;
  elapsedSeconds: number;
  timerSeconds: number;
  distanceMeters: number;
  importedMs: number;
};
export type QualifiedRun = ProviderWorkoutSummary & {
  startDate: Date;
  endDate: Date;
  sourceProvider: "garmin";
  activeGeneration: string;
  publicationRevision: number;
  distanceMiles: number;
  distanceMeters: number;
  durationSeconds: number;
  elapsedSeconds: number;
  calories: null;
  syncedAt: Date;
  hasRoute: false;
  laps?: Pick<
    import("@/types/workoutDetail").DeviceLap,
    "lapIndex" | "timerSeconds" | "elapsedSeconds" | "distanceM" | "avgHeartRate"
  >[];
  projection?: DetailProjection;
  simplifiedPath?: { lat: number; lng: number }[];
  hrDriftPct: null;
  efficiencyRaw: null;
  efficiencyScore: null;
};
const project = withProviderWorkoutSummary(() => {
  throw Error("Native lookup prohibited");
});
export function qualifyRun(row: RunWire): QualifiedRun {
  const {
    workoutId,
    activeGeneration,
    publicationRevision,
    startMs,
    elapsedSeconds,
    timerSeconds,
    distanceMeters,
  } = row;
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(workoutId) ||
    !Number.isSafeInteger(row.importedMs) ||
    row.importedMs < startMs + Math.round(elapsedSeconds * 1000) ||
    !/^[a-f0-9]{64}$/.test(activeGeneration) ||
    !Number.isSafeInteger(publicationRevision) ||
    publicationRevision < 1 ||
    !Number.isSafeInteger(startMs) ||
    ![elapsedSeconds, timerSeconds, distanceMeters].every((n) => Number.isFinite(n) && n > 0) ||
    timerSeconds > elapsedSeconds ||
    elapsedSeconds > runLimits.elapsedSeconds ||
    distanceMeters > runLimits.distanceMeters
  )
    throw Error("Incomplete run");
  const measurement = { workoutId, activeGeneration, publicationRevision };
  const summary = project(
    workoutId,
    {
      ...measurement,
      sourceProvider: "garmin",
      publicationStatus: "published",
      activityType: "running",
      isRunLike: true,
      displayType: "Run",
      startDate: new Date(startMs),
      importedAt: new Date(row.importedMs),
      avgHeartRate: row.avgHeartRate,
      cadenceSPM: row.cadenceSPM,
      elevationGainM: row.elevationGainM,
      distanceMeters,
    },
    {
      ...measurement,
      environment: "outdoor",
      sessionCount: 1,
      providerManual: false,
      timerSeconds,
      elapsedSeconds,
    },
  );
  if (!summary?.startDate || !summary.endDate || !summary.importedAt || !summary.distanceMiles)
    throw Error("Invalid projection");
  return {
    ...summary,
    ...measurement,
    sourceProvider: "garmin",
    startDate: summary.startDate,
    endDate: summary.endDate,
    durationSeconds: timerSeconds,
    elapsedSeconds,
    distanceMiles: summary.distanceMiles,
    distanceMeters,
    calories: null,
    syncedAt: summary.importedAt,
    ...(row.projection
      ? {
          projection: row.projection,
          laps: row.laps,
          ...(row.projection.geometry.status === "available"
            ? { simplifiedPath: row.projection.geometry.values.map(({ lat, lng }) => ({ lat, lng })) }
            : {}),
        }
      : {}),
    hasRoute: false,
    hrDriftPct: null,
    efficiencyRaw: null,
    efficiencyScore: null,
  };
}
export function joinRuns(native: HealthWorkout[], runs: QualifiedRun[]) {
  const ids = new Set(native.map((w) => w.workoutId));
  for (const r of runs) {
    if (
      ids.has(r.workoutId) ||
      runs.some((w) => w !== r && w.startDate < r.endDate && w.endDate > r.startDate) ||
      native.some((w) => w.startDate < r.endDate && w.endDate > r.startDate)
    )
      throw Error("History needs reconciliation");
    ids.add(r.workoutId);
  }
  return [...native, ...runs].sort(
    (a, b) => +b.startDate - +a.startDate || a.workoutId.localeCompare(b.workoutId),
  );
}
export function effectiveRunHistory(
  native: HealthWorkout[],
  runs: QualifiedRun[],
  overrides: Record<string, WorkoutOverride>,
) {
  return selectEffectiveWorkouts(joinRuns(native, runs), overrides);
}
