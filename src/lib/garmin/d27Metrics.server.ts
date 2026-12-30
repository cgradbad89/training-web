import { garminAddedKinds, isAddedKind } from "./activityKinds";
import { applyOverride, type WorkoutOverride } from "@/types/workoutOverride";
import type { UserSettings } from "@/types/userSettings";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { coverageIssue, recordIssue, structureIssue } from "@/utils/normalizedWorkoutDetail";
import { calculatePublishedTrainingLoad, resolveMaxHr, resolveRestingHr, TRAINING_LOAD_DT_CLAMP_SEC } from "@/utils/trainingLoad";
import { qualifyGarminWorkout, type GarminWire } from "@/utils/garminWorkout";
import { validEnergy, validLoad, type ActivityEnergy, type GarminMetrics } from "@/utils/garminMetrics";
import { workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";

export type VerifiedMetricsInput = { detail: NormalizedDetail; energy?: ActivityEnergy };

function score(summary: GarminWire, detail: NormalizedDetail, prefs?: UserSettings, override?: WorkoutOverride) {
  const { records, coverage, sessions, pauseIntervals } = detail;
  const w = applyOverride(qualifyGarminWorkout(summary), override ?? null);
  const s = sessions[0];
  const sport = isAddedKind(summary.kind) ? garminAddedKinds[summary.kind].sport : "running";
  if (sessions.length !== 1 || s.sport !== sport || s.startMs !== summary.startMs || s.timerSeconds !== w.durationSeconds ||
      s.elapsedSeconds !== summary.elapsedSeconds || (s.avgHeartRate ?? null) !== w.avgHeartRate ||
      recordIssue(records) || structureIssue(detail) || coverageIssue(records, coverage, records.length, true) ||
      coverage.hr.eligibleRecordCount !== records.length ||
      (coverage.pauseState !== "resolved" && (s.timerSeconds !== s.elapsedSeconds ||
        detail.events.some(event => event.type === "timer")))) return;

  // Keep missing points in the denominator. Stop carry-forward at each resolved
  // pause and never charge the time between the two recording segments.
  const values = [];
  let segment = 0, prior = 0, measured = 0, coveredMs = 0, carrying = false;
  for (const { tMs, hrBpm } of records) {
    if (tMs < s.startMs || tMs > +w.endDate || tMs <= prior) return;
    const before = segment;
    while (segment < pauseIntervals.length && tMs >= pauseIntervals[segment].toMs) segment++;
    if (segment < pauseIntervals.length && tMs > pauseIntervals[segment].fromMs) continue;
    const afterPause = before !== segment;
    if (afterPause) carrying = false;
    if (carrying) coveredMs += Math.min(tMs - prior, TRAINING_LOAD_DT_CLAMP_SEC * 1000);
    if (hrBpm !== undefined) { measured++; carrying = true; }
    values.push({ timestamp: new Date(tMs).toISOString(), hr: hrBpm ?? null, afterPause });
    prior = tMs;
  }
  if (measured < 2) return;
  const maxHr = resolveMaxHr(prefs), restingHr = resolveRestingHr(prefs);
  const result = calculatePublishedTrainingLoad(w, { hrStream: { status: "available", values } }, maxHr, restingHr);
  if (result?.method !== "streamed" || result.load === null) return;
  const load = { activityType: w.activityType, method: result.method, score: result.load, basis: result.basis, maxHr, restingHr,
    coveredMs, hrCoverage: result.hrCoverage } as const;
  if (validLoad(load, w.durationSeconds)) return load;
}

/** Optional derivations cannot veto an already verified recording. */
export function deriveMetrics(summary: GarminWire, input: VerifiedMetricsInput,
  prefs?: UserSettings, override?: WorkoutOverride): GarminMetrics | undefined {
  const publication = workoutPublicationBasis(qualifyGarminWorkout(summary))!;
  const { startMs, timerSeconds, elapsedSeconds } = summary;
  const metrics: GarminMetrics = { v: 1, publication, startMs, timerSeconds, elapsedSeconds };
  if (!("distanceSource" in summary && summary.distanceSource === "corrected") &&
      validEnergy(input.energy, summary.kind ?? "outdoor_run")) metrics.energy = input.energy;
  try {
    const load = score(summary, input.detail, prefs, override);
    if (load) metrics.load = load;
  } catch { /* Leave average HR fallback available. */ }
  if (metrics.energy || metrics.load) return metrics;
}
