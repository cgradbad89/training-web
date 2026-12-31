import type { HealthWorkout } from "@/types/healthWorkout";
import type { UserSettings } from "@/types/userSettings";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { garminZoneBasis, validGarminZones, validZoneAnchors, zoneMethod, type GarminHrZones } from "@/utils/garminHrZones";
import { coverageIssue, DETAIL_CLOCK_TOLERANCE_MS, recordIssue, structureIssue } from "@/utils/normalizedWorkoutDetail";
import { resolveMaxHr, resolveRestingHr } from "@/utils/trainingLoad";
import { HR_CHART_MAX_HR, HR_CHART_MIN_HR, HR_STREAM_MAX_STEP_SEC } from "@/utils/workoutHRChart";
import { HR_ZONE_MODEL_VERSION, hrZoneIndex } from "@/utils/zones";
import { fitLimits } from "./fitLimits.mjs";

function usable(bpm?: number): bpm is number {
  return bpm !== undefined && bpm >= HR_CHART_MIN_HR && bpm <= HR_CHART_MAX_HR;
}

/** Only called with the same verified generation used to create the summary.
 * Preserve missing records as breaks. The compact display stream loses them. */
export function deriveGarminZones(w: HealthWorkout, detail: NormalizedDetail, settings?: UserSettings): GarminHrZones | undefined {
  try {
    const basis = garminZoneBasis(w);
    if (!basis) return;
    const common = { basis, method: zoneMethod } as const;
    const { sessions, records, coverage, pauseIntervals, events } = detail;
    const s = sessions[0];
    const start = +w.startDate, end = +w.endDate;
    if (detail.schemaVersion !== 1 || sessions.length !== 1 || s.sport !== "running" ||
        s.startMs !== start || s.timerSeconds !== w.durationSeconds || s.elapsedSeconds !== w.elapsedSeconds ||
        (s.avgHeartRate ?? null) !== w.avgHeartRate || (w.distanceSource !== "corrected" && s.recordedDistanceM !== w.distanceMeters) ||
        records.length > fitLimits.records || recordIssue(records) || structureIssue(detail) ||
        coverageIssue(records, coverage, records.length, true) || coverage.hr.eligibleRecordCount !== records.length) return;

    const anchors = { maxHr: resolveMaxHr(settings), restingHr: resolveRestingHr(settings) };
    if (!validZoneAnchors(anchors))
      return { ...common, reason: "settings" };
    const timers = events.filter(e => e.type === "timer");
    if ((s.timerSeconds !== s.elapsedSeconds && !pauseIntervals.length) ||
        ((timers.length || pauseIntervals.length) && (coverage.pauseState !== "resolved" ||
          timers.length !== 2 + 2 * pauseIntervals.length || timers[0].eventType !== "start" ||
          !["stop", "stopAll"].includes(timers[timers.length - 1].eventType) ||
          Math.abs(timers[0].tMs - start) > DETAIL_CLOCK_TOLERANCE_MS ||
          Math.abs(timers[timers.length - 1].tMs - end) > DETAIL_CLOCK_TOLERANCE_MS)))
      return { ...common, reason: "pause" };

    const activeStart = timers[0]?.tMs ?? start;
    const activeEnd = timers.at(-1)?.tMs ?? end;
    const milliseconds = [0, 0, 0, 0, 0];
    let segment = 0, intervals = 0, samples = 0, coveredMs = 0;
    for (let i = 0; i < records.length; i++) {
      const current = records[i], previous = records[i - 1];
      if (current.tMs < start || current.tMs > end || (previous && current.tMs <= previous.tMs))
        return { ...common, reason: "timing" };
      if (!usable(current.hrBpm)) continue;
      samples++;
      if (!previous || !usable(previous.hrBpm)) continue;
      const dt = current.tMs - previous.tMs;
      if (previous.tMs < activeStart || current.tMs > activeEnd || dt > HR_STREAM_MAX_STEP_SEC * 1000) continue;
      // A step ending at stop or beginning at resume is wholly active.
      // A straddling step has no measured boundary. Never split or fill it.
      while (segment < pauseIntervals.length && pauseIntervals[segment].toMs <= previous.tMs) segment++;
      if (segment < pauseIntervals.length && pauseIntervals[segment].fromMs < current.tMs) continue;
      milliseconds[hrZoneIndex(previous.hrBpm, anchors) - 1] += dt;
      coveredMs += dt;
      intervals++;
    }
    if (!intervals) return { ...common, reason: samples < 2 ? "missing" : "gap" };
    const result = { ...common, ...anchors, hrZoneModelVersion: HR_ZONE_MODEL_VERSION, milliseconds, coveredMs, intervals };
    if (!validGarminZones(result, w)) return { ...common, reason: "timing" };
    return result;
  } catch {
    // A failed optional derivation cannot veto publication, load, energy or drift.
    return;
  }
}
