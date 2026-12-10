import type { HealthWorkout, WorkoutSourceFields } from "@/types/healthWorkout";
import type { DetailIdentity, DetailParent, WorkoutDetailReader } from "@/types/workoutDetail";

export function requiresPublishedDetail(workout: WorkoutSourceFields): boolean {
  return workout.sourceProvider === "garmin" || workout.activeGeneration !== undefined ||
    workout.publicationStatus !== undefined;
}

export function workoutPublicationBasis(workout: WorkoutSourceFields & { workoutId?: string }): string | undefined {
  if (workout.publicationRevision === undefined && !requiresPublishedDetail(workout)) return;
  return JSON.stringify([
    workout.workoutId, workout.publicationRevision, workout.activeGeneration,
    workout.publicationStatus, workout.sourceProvider,
  ]);
}

export function publishedDetailIdentity(parent: DetailParent): DetailIdentity | undefined {
  const { workoutId, activeGeneration, publicationRevision } = parent;
  if (parent.publicationStatus !== "published" || !workoutId || !activeGeneration ||
      publicationRevision === undefined || !Number.isSafeInteger(publicationRevision) || publicationRevision < 1) return;
  return { workoutId, activeGeneration, publicationRevision };
}

export function sameWorkoutDetail(a: DetailIdentity, b: DetailIdentity): boolean {
  return a.workoutId === b.workoutId && a.activeGeneration === b.activeGeneration &&
    a.publicationRevision === b.publicationRevision;
}

/** Appropriate for exact revisioned detail only. Partial and unsupported
 * projections cannot populate an analytical channel cache. */
export async function readPublishedWorkoutDetail(parent: DetailParent, reader?: WorkoutDetailReader) {
  const identity = publishedDetailIdentity(parent);
  if (!reader || !identity) return;
  const result = await reader.read(identity);
  if (result.status === "complete" && sameWorkoutDetail(identity, result.identity)) return result;
}

/** Remove projections computed from a different detail basis. The source row
 * and all stored owner values remain intact. Revisioned caches can be attached
 * separately by a consumer that verified its own applicable dependencies. */
export function withoutUnverifiedWorkoutCaches(workout: HealthWorkout): HealthWorkout {
  if (workoutPublicationBasis(workout) === undefined) return workout;
  return {
    ...workout,
    routeCacheBasisPointCount: undefined,
    routeClusterId: undefined,
    weather: undefined,
    overlayChartCache: undefined,
    gapSecPerMile: undefined,
    gapNetRiseM: undefined,
    gapAggregateGradeFlat: undefined,
    zoneBreakdown: undefined,
    simplifiedPath: undefined,
    mileSplits: undefined,
    bestEfforts: undefined,
    prBadges: undefined,
    hrDriftPct: null,
    efficiencyRaw: null,
    efficiencyScore: null,
    trainingLoadV2: undefined,
    trainingLoadMethod: undefined,
    trainingLoadBasisComplete: undefined,
  };
}
