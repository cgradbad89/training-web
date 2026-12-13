/** Private owner DTO for existing Training Web workout detail interfaces. */
export const qualifiedWorkoutMetrics = ["startUtc", "recordedDistanceM", "elapsedSeconds", "timerSeconds"] as const;
export type QualifiedWorkoutMetric = typeof qualifiedWorkoutMetrics[number];
export type QualifiedWorkoutSummary = Readonly<{
  source: "Garmin";
  sport: "outdoor-running";
  startUtc?: string;
  recordedDistanceM?: number;
  elapsedSeconds?: number;
  timerSeconds?: number;
}>;
export type QualifiedWorkoutSummaryResponse = Readonly<{ summary: QualifiedWorkoutSummary | null }>;
