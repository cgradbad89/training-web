import type { QualifiedWorkoutSummary } from "@/lib/garmin/qualifiedWorkoutSummary";
import { formatRecordedDistance, formatRecordedDuration, type DistanceDisplayUnit } from "./presentation";

export type QualifiedWorkoutDetailScope = Readonly<{
  lifetime: symbol;
  sessionEpoch: string;
  workoutId: string;
  associationRevision: string;
}>;

export type QualifiedWorkoutDetailResponse = Readonly<{
  scope: QualifiedWorkoutDetailScope;
  summary: QualifiedWorkoutSummary | null;
}>;

/** Call once for each approved, verified view/session/association lifetime. Never memoize across a close. */
export function createQualifiedWorkoutDetailScope(
  binding: Omit<QualifiedWorkoutDetailScope, "lifetime">,
): QualifiedWorkoutDetailScope {
  return Object.freeze({ ...binding, lifetime: Symbol() });
}

export function selectQualifiedWorkoutDetailPresentation(
  scope: QualifiedWorkoutDetailScope | null,
  completed: QualifiedWorkoutDetailResponse | null,
  display: { distanceUnit: DistanceDisplayUnit; locale?: string; timeZone: string },
) {
  // The exact object that started the read must still own the displayed view.
  if (scope === null || completed?.scope !== scope || !completed.summary) return null;

  const { source, startUtc, recordedDistanceM, elapsedSeconds, timerSeconds } = completed.summary;
  const facts: { label: string; value: string; dateTime?: string }[] = [];
  if (startUtc !== undefined) {
    const value = new Intl.DateTimeFormat(display.locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: display.timeZone,
    }).format(new Date(startUtc));
    facts.push({ label: "Recorded start", value, dateTime: startUtc });
  }
  if (recordedDistanceM !== undefined) {
    facts.push({ label: "Recorded distance", value: formatRecordedDistance(recordedDistanceM, display.distanceUnit) });
  }
  if (elapsedSeconds !== undefined) {
    facts.push({ label: "Elapsed time", value: formatRecordedDuration(elapsedSeconds) });
  }
  if (timerSeconds !== undefined) {
    facts.push({ label: "Timer time", value: formatRecordedDuration(timerSeconds) });
  }
  return facts.length ? { source, facts } : null;
}
