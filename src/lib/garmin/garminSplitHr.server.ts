import type { DetailProjection, NormalizedDetail } from "@/types/workoutDetail";
import { qualifyGarminWorkout, type GarminWire } from "@/utils/garminWorkout";
import { splitBasis, splitMethod, type SplitHeartRateProof } from "@/utils/garminSplitHr";
import { coverageIssue, DETAIL_CLOCK_TOLERANCE_MS, recordIssue, structureIssue } from "@/utils/normalizedWorkoutDetail";
import { fitLimits } from "./fitLimits.mjs";

/** Full, already settled detail only. Geometry preserves missing HR if and
 * only if every original record has a position. Never expose timer history. */
export function splitHeartRateProof(
  summary: GarminWire, receipt: GarminWire, detail: NormalizedDetail,
  projection: DetailProjection, corrected: boolean,
): SplitHeartRateProof {
  const method = splitMethod;
  try {
    if (corrected) return { method, reason: "corrected" };
    const { records, sessions, events, pauseIntervals, coverage } = detail;
    const session = sessions[0];
    const run = qualifyGarminWorkout(summary);
    const basis = splitBasis(run);
    if (!basis || splitBasis(qualifyGarminWorkout(receipt)) !== basis ||
        detail.schemaVersion !== 1 || sessions.length !== 1 || session.sport !== "running" ||
        session.subtype === "treadmill" || session.startMs !== +run.startDate ||
        session.recordedDistanceM !== run.distanceMeters || session.timerSeconds !== run.durationSeconds ||
        session.elapsedSeconds !== run.elapsedSeconds || records.length > fitLimits.records ||
        recordIssue(records) || structureIssue(detail) || coverageIssue(records, coverage, records.length, true) ||
        coverage.hr.eligibleRecordCount !== records.length) return { method, reason: "detail" };
    const start = +run.startDate, end = +run.endDate;
    if (records.some(({ tMs }, i) => tMs < start || tMs > end || (i > 0 && tMs <= records[i - 1].tMs)))
      return { method, reason: "timing" };
    const timers = events.filter(e => e.type === "timer");
    if (session.timerSeconds !== session.elapsedSeconds || pauseIntervals.length ||
        (timers.length && (coverage.pauseState !== "resolved" || timers.length !== 2 ||
          timers[0].eventType !== "start" || !["stop", "stopAll"].includes(timers[1].eventType))))
      return { method, reason: "pause" };
    if (timers.length && (timers[0].tMs > start || timers[1].tMs < end ||
        start - timers[0].tMs > DETAIL_CLOCK_TOLERANCE_MS || timers[1].tMs - end > DETAIL_CLOCK_TOLERANCE_MS))
      return { method, reason: "timer" };
    if (projection.geometry.status !== "available" || projection.distanceBreaks.length ||
        coverage.gps.validCount !== records.length || projection.geometry.values.length !== records.length)
      return { method, reason: "route" };
    if (records.length < 2 || records[0].tMs !== start || records.at(-1)!.tMs !== end)
      return { method, reason: "short" };
    return { method, basis, records: records.length };
  } catch {
    // An optional observation can never veto other verified detail.
    return { method, reason: "detail" };
  }
}
