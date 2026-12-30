import type { HealthWorkout } from "@/types/healthWorkout";

// Only compare the two views of the same parent. A PR without a unique
// activity match has no evidence for an attribution.
export function runMeasurementNote(run: HealthWorkout, source?: HealthWorkout) {
  const distance = source && source.distanceMiles !== run.distanceMiles && run.distanceMiles > 0;
  const time = source && source.durationSeconds !== run.durationSeconds && run.durationSeconds > 0;
  if (distance) return time ? "Distance and time corrected" : "Distance corrected";
  const provider = run.sourceProvider === "garmin" && run.distanceSource === "corrected" && run.distanceMiles > 0;
  if (provider) return time ? "Garmin corrected distance · Time corrected" : "Garmin corrected distance";
  return time ? "Time corrected" : null;
}
