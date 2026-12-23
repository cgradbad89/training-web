import type { HealthWorkout } from "./healthWorkout";

/**
 * User-applied overrides and exclusions for a single workout.
 * Stored at: users/{uid}/workoutOverrides/{workoutId}
 *
 * The healthWorkouts document is never modified — overrides are
 * layered on top at display time. Deleting this document fully
 * restores the original HealthKit data.
 */
export interface WorkoutOverride {
  workoutId: string;
  userId: string;

  // Exclusion
  isExcluded: boolean;
  excludedAt: string | null; // ISO string
  excludedReason: string | null; // optional note

  // Field overrides — null means "use original value"
  distanceMilesOverride: number | null;
  durationSecondsOverride: number | null;
  runTypeOverride: string | null; // e.g. "outdoor", "treadmill"

  updatedAt: string;
}

export type WorkoutOverrideFields = Pick<
  WorkoutOverride,
  "distanceMilesOverride" | "durationSecondsOverride" | "runTypeOverride"
>;

/** Server refreshes deserialize new objects even when the same row is read.
 * The current override schema has only scalar fields; an unknown non-scalar
 * field with a different identity conservatively counts as a change. */
export function sameOverride(left: WorkoutOverride | null, right: WorkoutOverride | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const keys = Object.keys(left) as (keyof WorkoutOverride)[];
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && Object.is(left[key], right[key]));
}

export function withPersistedOverride(
  overrides: Record<string, WorkoutOverride>,
  workoutId: string,
  persisted: WorkoutOverride | null,
): Record<string, WorkoutOverride> {
  if (persisted) return { ...overrides, [workoutId]: persisted };
  const next = { ...overrides };
  delete next[workoutId];
  return next;
}

/**
 * The HealthWorkout fields an override reads or rewrites. `applyOverride` and
 * `selectEffectiveWorkouts` accept any record carrying them (type-level
 * widening only — behavior is unchanged), so server code can project a slim
 * workout without constructing a full browser-side HealthWorkout.
 */
export type OverridableWorkout = Pick<
  HealthWorkout,
  | "workoutId"
  | "distanceMiles"
  | "distanceMeters"
  | "avgPaceSecPerMile"
  | "durationSeconds"
  | "displayType"
  | "activityType"
>;

/**
 * Merge a WorkoutOverride onto a HealthWorkout for display.
 * Returns the workout with overrides applied.
 * Original workout object is not mutated.
 */
export function applyOverride<W extends OverridableWorkout>(
  workout: W,
  override: WorkoutOverride | null
): W {
  if (!override) return workout;

  const overridden: OverridableWorkout = { ...workout };

  if (override.distanceMilesOverride != null) {
    overridden.distanceMiles = override.distanceMilesOverride;
    overridden.distanceMeters = override.distanceMilesOverride * 1609.344;
    // Recompute pace from overridden distance
    const duration =
      override.durationSecondsOverride ?? workout.durationSeconds;
    overridden.avgPaceSecPerMile = duration / override.distanceMilesOverride;
  }

  if (override.durationSecondsOverride != null) {
    overridden.durationSeconds = override.durationSecondsOverride;
    // Recompute pace from overridden duration
    const distance = override.distanceMilesOverride ?? workout.distanceMiles;
    if (distance && distance > 0) {
      overridden.avgPaceSecPerMile =
        override.durationSecondsOverride / distance;
    }
  }

  if (override.runTypeOverride != null) {
    overridden.displayType = override.runTypeOverride;
    overridden.activityType = override.runTypeOverride
      .toLowerCase()
      .replace(" ", "_");
  }

  return overridden as W;
}
