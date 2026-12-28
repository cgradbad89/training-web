import { displayGeometry, observations } from "@/utils/normalizedWorkoutDetail";
import { metersToMiles } from "@/utils/pace";
import { computeStreamedTrainingLoad, computeTrainingLoadV2, TRAINING_LOAD_DT_CLAMP_SEC } from "@/utils/trainingLoad";
import type { NormalizedFitWorkoutCandidate } from "./fitNormalization";

const activityTypes = {
  "outdoor-running": { activityType: "running", displayType: "Run", isRunLike: true },
  "structured-running": { activityType: "running", displayType: "Run", isRunLike: true },
  treadmill: { activityType: "running", displayType: "Treadmill Run", isRunLike: true },
  strength: { activityType: "traditionalStrengthTraining", displayType: "Strength", isRunLike: false },
  hiit: { activityType: "high_intensity_interval_training", displayType: "HIIT", isRunLike: false },
  cycling: { activityType: "cycling", displayType: "Cycling", isRunLike: false },
  pilates: { activityType: "pilates", displayType: "Pilates", isRunLike: false },
} as const;

/**
 * Offline consumer inputs. The local fixture ID identifies a match candidate,
 * and carries no publication authority. Workout measurement and plan data
 * remain independent even when both contain an interval of the same length.
 */
export function projectFitWorkoutCandidate(candidate: NormalizedFitWorkoutCandidate, workoutId: string) {
  const { detail, activityClass, environment, sourceProvider, workoutSteps } = candidate;
  const [session] = detail.sessions;
  const { startMs, timerSeconds, elapsedSeconds, recordedDistanceM, avgHeartRate, summaryTimestampMs } = session;
  const endMs = startMs + Math.round(elapsedSeconds * 1_000);
  const activity = activityTypes[activityClass];
  const summary = {
    workoutId, sourceProvider, activityClass, environment, ...activity,
    startDate: new Date(startMs), endDate: new Date(endMs), durationSeconds: timerSeconds, elapsedSeconds,
    summaryTimestampMs, distanceMeters: recordedDistanceM, avgHeartRate,
  };
  const distanceMiles = activity.isRunLike && recordedDistanceM !== undefined ? metersToMiles(recordedDistanceM) : undefined;
  const run = distanceMiles === undefined || recordedDistanceM === undefined ? undefined : {
    ...summary, isRunLike: true as const, distanceMiles, distanceMeters: recordedDistanceM,
    avgPaceSecPerMile: distanceMiles > 0 && timerSeconds > 0 ? timerSeconds / distanceMiles : null,
  };
  const outdoorRun = activityClass === "outdoor-running" || activityClass === "structured-running";
  const hrSamples = detail.records.flatMap(({ hrBpm, tMs }) => hrBpm === undefined ? [] : [{
    timestamp: new Date(tMs).toISOString(), hr: hrBpm,
  }]);
  return {
    summary,
    runMileage: run?.distanceMiles,
    runningPlanInput: run,
    workoutPlanInput: activity.isRunLike ? undefined : summary,
    observations: {
      geometry: observations(outdoorRun ? displayGeometry(detail.records) : []),
      hrStream: observations(hrSamples),
      gpsCoverage: detail.coverage.gps,
      hrCoverage: detail.coverage.hr,
      deviceLaps: detail.laps,
      deviceWorkoutSteps: workoutSteps,
      webMileSplits: { status: "unavailable" } as const,
      planIntervals: { status: "unavailable" } as const,
    },
  };
}

/** Evaluate the existing V2 scale for fixtures with an independently usable HR basis. */
export function evaluateFitWorkoutCandidateLoad(candidate: NormalizedFitWorkoutCandidate, maxHr: number, restingHr: number) {
  const { detail, activityClass } = candidate;
  const [{ startMs, timerSeconds, elapsedSeconds, avgHeartRate }] = detail.sessions;
  const { activityType } = activityTypes[activityClass];
  const records = detail.records;
  // Sample count alone cannot qualify a stream. Require a fully observed,
  // unpaused timer span with no interval larger than the existing V2 clamp.
  if (records.length >= 2 && timerSeconds === elapsedSeconds && detail.coverage.pauseState === "resolved" &&
      records[0].tMs === startMs && records.at(-1)?.tMs === startMs + Math.round(elapsedSeconds * 1_000) &&
      records.every((record, i) => record.hrBpm !== undefined && (i === 0 ||
        (record.tMs > records[i - 1].tMs && record.tMs - records[i - 1].tMs <= TRAINING_LOAD_DT_CLAMP_SEC * 1_000)))) {
    const { load, method } = computeStreamedTrainingLoad(records.map(record => ({
      timestamp: new Date(record.tMs).toISOString(), hr: record.hrBpm!,
    })), timerSeconds, avgHeartRate, maxHr, restingHr, activityType);
    if (load !== null && method !== "none") return { load, method, definition: "training-web.load-v2" } as const;
  }
  const load = computeTrainingLoadV2(timerSeconds, avgHeartRate, maxHr, restingHr, activityType);
  return load === null ? undefined : { load, method: "avg-hr-fallback", definition: "training-web.load-v2" } as const;
}
