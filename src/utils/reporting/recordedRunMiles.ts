import type { HealthWorkout } from "@/types/healthWorkout";

/** Keep the legacy numeric default out of reporting when no distance was measured. */
export function recordedRunMiles(run: Pick<HealthWorkout, "distanceMiles" | "distanceMeters" | "distanceMilesRecorded">): number | null {
  const { distanceMiles, distanceMeters, distanceMilesRecorded } = run;
  if (!Number.isFinite(distanceMiles) || distanceMiles < 0) return null;
  if (distanceMiles > 0) return distanceMiles;
  if (distanceMeters === 0 || (distanceMilesRecorded && distanceMeters === null)) return 0;
  return null;
}
