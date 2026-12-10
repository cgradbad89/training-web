export const garminManualActions = ["sync", "pause", "resume"] as const;
export type GarminManualAction = typeof garminManualActions[number];

export const garminCancellationOutcomes = [
  "cancelled", "completed-before-cancellation", "published-before-cancellation", "unknown",
] as const;
export type GarminCancellationOutcome = typeof garminCancellationOutcomes[number];
export const garminExecutionHeader = "x-garmin-pilot-execution";

export const garminWorkoutStates = ["disabled", "disconnected", "idle", "running", "paused", "completed", "partial", "failed"] as const;
export type GarminWorkoutState = typeof garminWorkoutStates[number];
export type GarminManualIssue = "interrupted" | "cooldown" | "budget" | "review" | "connection" | "storage";
export type GarminWorkoutStatus = Readonly<{
  state: GarminWorkoutState;
  lastAttemptAt?: number;
  lastSuccessAt?: number;
  nextAttemptAt?: number;
  issue?: GarminManualIssue;
}>;

export const isGarminManualRequestId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
