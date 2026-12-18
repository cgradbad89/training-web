import type { HealthWorkout } from "@/types/healthWorkout";
import { toLocalIsoDate } from "@/utils/dates";

export function shoeRotation(
  activities: HealthWorkout[],
  assignments: Record<string, string | null>,
  now: Date,
) {
  const firstDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 27);
  const from = toLocalIsoDate(firstDate);
  const through = toLocalIsoDate(now);
  const assigned = new Map<string, number>();
  let unassignedMiles = 0;
  let totalMiles = 0;
  for (const run of activities) {
    if (!run.isRunLike || run.startDate < firstDate || run.startDate > now ||
      !Number.isFinite(run.distanceMiles) || run.distanceMiles <= 0) continue;
    totalMiles += run.distanceMiles;
    const shoeId = assignments[run.workoutId];
    if (shoeId) assigned.set(shoeId, (assigned.get(shoeId) ?? 0) + run.distanceMiles);
    else unassignedMiles += run.distanceMiles;
  }
  return { assigned, unassignedMiles, totalMiles, from, through };
}
