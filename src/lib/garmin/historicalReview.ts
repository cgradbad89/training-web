import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { detectGarminMirrorGroups } from "@/utils/duplicateDetection";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import type { HistoricalAssessment } from "./canonicalState";
import { canonicalGarminJson } from "./publicationSummary";
import { sha256 } from "./stagingCodec";

/** The injected bounded scanner supplies possible overlaps. Existing Garmin
 * mirror detection expands the review set, but never authorizes suppression. */
export function assessGarminHistory(
  workouts: HealthWorkout[],
  suspectedIds: readonly string[],
  ownerEvidence: ReadonlyMap<string, unknown>,
  scanComplete: boolean,
): HistoricalAssessment {
  const candidates = new Set(suspectedIds);
  for (const group of detectGarminMirrorGroups(workouts)) {
    if (group.some(workout => candidates.has(workout.workoutId))) {
      group.forEach(workout => candidates.add(workout.workoutId));
    }
  }
  const candidateIds = [...candidates].sort();
  const byId = new Map(workouts.map(workout => [workout.workoutId, workout]));
  const ownerState = candidateIds.map(id => ownerEvidence.get(id));
  const complete = scanComplete && byId.size === workouts.length &&
    candidateIds.every(id => byId.has(id) && ownerEvidence.has(id));
  return {
    revision: sha256(canonicalGarminJson(candidateIds.map((id, index) => [id, byId.get(id), ownerState[index]]))),
    candidateIds, complete,
    hasOwnerConflicts: new Set(ownerState.map(canonicalGarminJson)).size > 1,
  };
}

export function selectGarminEffectiveHistory(
  workouts: HealthWorkout[],
  overrides: Record<string, WorkoutOverride>,
  suppressedIds: ReadonlySet<string>,
): HealthWorkout[] {
  return selectEffectiveWorkouts(workouts.filter(workout => !suppressedIds.has(workout.workoutId)), overrides);
}
