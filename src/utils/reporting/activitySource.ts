import { isManualActivity, MANUAL_ACTIVITY_SOURCE_NAME, type HealthWorkout } from "@/types/healthWorkout";

/** Display the recorded label, with the explicit manual-entry flag taking precedence. */
export function activitySourceLabel(workout: Pick<HealthWorkout, "entrySource" | "sourceName">): string {
  return isManualActivity(workout) ? MANUAL_ACTIVITY_SOURCE_NAME : workout.sourceName?.trim() || "Source unavailable";
}
