import type { HealthWorkout } from "@/types/healthWorkout";

export function activity(workoutId: string, startDate: Date, changes: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId, startDate, endDate: new Date(startDate.getTime() + 1_800_000), syncedAt: startDate,
    activityType: "running", displayType: "Outdoor Run", name: "Outdoor Run",
    distanceMiles: 4, isRunLike: true, durationSeconds: 1800, sourceName: "Synthetic watch", hasRoute: false,
    calories: 0, avgHeartRate: null, distanceMeters: 6437.376, avgPaceSecPerMile: null, avgSpeedMPS: null,
    hrDriftPct: null, cadenceSPM: null, efficiencyRaw: null, efficiencyScore: null, elevationGainM: null,
    ...changes,
  };
}
