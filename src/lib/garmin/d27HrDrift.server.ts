import type { HealthWorkout } from "@/types/healthWorkout";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { coverageIssue, DETAIL_CLOCK_TOLERANCE_MS, recordIssue, structureIssue } from "@/utils/normalizedWorkoutDetail";
import {
  driftLimits, driftMethod, driftPercent, garminDriftBasis, qualifiedHalf,
  type DriftHalf, type GarminHrDrift,
} from "@/utils/garminHrDrift";
import { fitLimits } from "./fitLimits.mjs";

/** Only the already verified normalized generation may supply this optional observation. */
export function deriveGarminHrDrift(w: HealthWorkout, detail: NormalizedDetail): GarminHrDrift | undefined {
  try {
    const basis = garminDriftBasis(w);
    if (!basis) return;
    const common = { method: driftMethod, basis } as const;
    const { records, coverage, sessions, pauseIntervals, events } = detail;
    const s = sessions[0];
    const start = +w.startDate, end = +w.endDate;
    if (detail.schemaVersion !== 1 || sessions.length !== 1 || s.sport !== "running" || s.subtype === "treadmill" ||
        s.startMs !== start || s.timerSeconds !== w.durationSeconds || s.elapsedSeconds !== w.elapsedSeconds ||
        s.recordedDistanceM !== w.distanceMeters || (s.avgHeartRate ?? null) !== w.avgHeartRate ||
        records.length > fitLimits.records || recordIssue(records) || structureIssue(detail) ||
        coverageIssue(records, coverage, records.length, true) || coverage.hr.eligibleRecordCount !== records.length) return;

    // Avoid shifting the native midpoint or admitting recovery readings.
    // Equal clocks need either no timer events or just the resolved outer pair.
    const timers = events.filter(e => e.type === "timer");
    if (s.timerSeconds !== s.elapsedSeconds || pauseIntervals.length ||
        (timers.length && (coverage.pauseState !== "resolved" || timers.length !== 2 ||
          Math.abs(timers[0].tMs - start) > DETAIL_CLOCK_TOLERANCE_MS ||
          Math.abs(timers[1].tMs - end) > DETAIL_CLOCK_TOLERANCE_MS))) return { ...common, reason: "pause" };

    const halfMs = (end - start) / 2, mid = start + halfMs;
    const first: DriftHalf = { records: 0, samples: 0, coveredMs: 0, avgBpm: 0 };
    const second = { ...first };
    let lastMeasured = start, maxGapMs = 0;
    for (let i = 0; i < records.length; i++) {
      const { tMs, hrBpm } = records[i];
      if (tMs < start || tMs > end || (i && tMs <= records[i - 1].tMs)) return { ...common, reason: "timing" };
      const half = tMs < mid ? first : second;
      half.records++;
      if (hrBpm === undefined || hrBpm < driftLimits.minBpm || hrBpm > driftLimits.maxBpm) continue;
      maxGapMs = Math.max(maxGapMs, tMs - lastMeasured);
      lastMeasured = tMs;
      half.samples++;
      half.avgBpm += hrBpm;
      // Time is only a quality screen. Never carry HR into the mean, across
      // a missing reading or across the midpoint. The last sample has no span.
      const next = records[i + 1]?.tMs ?? tMs;
      half.coveredMs += Math.min(next - tMs, driftLimits.stepMs, (tMs < mid ? mid : end) - tMs);
    }
    maxGapMs = Math.max(maxGapMs, end - lastMeasured);
    if (!first.samples && !second.samples) return { ...common, reason: "missing" };
    if (maxGapMs > driftLimits.gapMs) return { ...common, reason: "gap" };
    for (const half of [first, second]) {
      half.avgBpm /= half.samples;
      if (!qualifiedHalf(half, halfMs)) return { ...common, reason: "coverage" };
    }
    return { ...common, first, second, maxGapMs, driftPct: driftPercent(first, second) };
  } catch {
    // An optional metric cannot block settlement, energy or training load.
    return;
  }
}
