import { isDeepStrictEqual } from "node:util";
import type { DetailProjection, NormalizedDetail } from "@/types/workoutDetail";
import { qualifyGarminWorkout, type GarminWire } from "@/utils/garminWorkout";
import { splitBasis, splitMethod, type SplitHeartRateProof } from "@/utils/garminSplitHr";
import { activeMileMethod, activeRows } from "@/utils/garminActiveMile";
import { computeMileSplitWindows, routeDistanceCoverage } from "@/utils/mileSplits";
import { coverageIssue, projectComplete, recordIssue, structureIssue } from "@/utils/normalizedWorkoutDetail";
import { fitLimits } from "./fitLimits.mjs";

/** Disabled full-detail alternative. No API argument can select a policy.
 * Reuse the existing reason-only holds without exposing rows or falling
 * back to a different measurement method. */
export function reviewActiveMiles(summary: GarminWire, receipt: GarminWire, detail: NormalizedDetail,
  projection: DetailProjection, corrected: boolean, minimum: 90 | 95): SplitHeartRateProof {
  const method = splitMethod;
  try {
    if (corrected) return { method, reason: "corrected" };
    const run = qualifyGarminWorkout(summary);
    const basis = splitBasis(run);
    const { sessions, records, events, pauseIntervals, coverage } = detail;
    const s = sessions[0], start = +run.startDate, end = +run.endDate;
    if ((minimum !== 90 && minimum !== 95) || !basis || splitBasis(qualifyGarminWorkout(receipt)) !== basis ||
        detail.schemaVersion !== 1 || sessions.length !== 1 || s.sport !== "running" || s.subtype === "treadmill" ||
        s.startMs !== start || s.timerSeconds !== run.durationSeconds || s.elapsedSeconds !== run.elapsedSeconds ||
        s.recordedDistanceM !== run.distanceMeters || (s.avgHeartRate ?? null) !== run.avgHeartRate ||
        records.length > fitLimits.records || recordIssue(records) || structureIssue(detail) ||
        coverageIssue(records, coverage, records.length, true) || coverage.hr.eligibleRecordCount !== records.length)
      return { method, reason: "detail" };
    if (records.some(({ tMs }, i) => tMs < start || tMs > end || (i && tMs <= records[i - 1].tMs)))
      return { method, reason: "timing" };
    const timers = events.filter(e => e.type === "timer");
    if (Math.round((s.elapsedSeconds - s.timerSeconds) * 1000) !==
          pauseIntervals.reduce((sum, p) => sum + p.toMs - p.fromMs, 0) ||
        ((timers.length || pauseIntervals.length) && (coverage.pauseState !== "resolved" ||
          timers.length !== 2 + 2 * pauseIntervals.length || timers[0].eventType !== "start" ||
          !["stop", "stopAll"].includes(timers.at(-1)!.eventType)))) return { method, reason: "pause" };
    if (timers.length && (timers[0].tMs !== start || timers.at(-1)!.tMs !== end)) return { method, reason: "timer" };
    const expected = projectComplete(detail, []);
    if (projection.geometry.status !== "available" || projection.distanceBreaks.length || expected.distanceBreaks.length ||
        !isDeepStrictEqual(projection.geometry, expected.geometry) || !isDeepStrictEqual(projection.hrStream, expected.hrStream))
      return { method, reason: "route" };
    const points = projection.geometry.values;
    const ratio = routeDistanceCoverage(points, run.distanceMiles);
    if (ratio == null || !Number.isFinite(ratio) || ratio < 0.95 ||
        Date.parse(points[0].timestamp) !== start || Date.parse(points.at(-1)!.timestamp) !== end)
      return { method, reason: "short" };
    const windows = computeMileSplitWindows(points, run.distanceMiles);
    if (!windows.length || windows.length > 256) return { method, reason: "route" };
    return { method: activeMileMethod, basis, minimum, rows: activeRows(detail, windows, minimum) };
  } catch { return { method, reason: "detail" }; }
}
