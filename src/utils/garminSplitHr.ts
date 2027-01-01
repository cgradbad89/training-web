import type { HealthWorkout } from "@/types/healthWorkout";
import type { DetailProjection, GeometryPoint } from "@/types/workoutDetail";
import { settledGarminIdentity } from "./garminWorkout";
import { routeDistanceCoverage, type MileSplit, type MileSplitWindow } from "./mileSplits";
import { HR_CHART_MAX_HR, HR_CHART_MIN_HR, HR_STREAM_MAX_STEP_SEC } from "./workoutHRChart";
import { workoutPublicationBasis } from "./workoutAnalysisRevision";

import { activeMileDisplay, activeMileMethod, activeMileMinimum, activeRows, maximumPairMs, type ActiveMileProof } from "./garminActiveMile";

export const splitMethod = "garmin-app-mile-intervals/v1";
const reasons = {
  timing: "HR timestamps conflict with the recording.",
  timer: "The timer does not cover the recorded route.",
  pause: "Split HR needs a verified timer and matching pause intervals.",
  route: "A continuous GPS route is required for split HR.",
  short: "The recorded route does not cover enough of the workout.",
  corrected: "Split HR is unavailable after a correction.",
  excluded: "Split HR is unavailable for an excluded run.",
  missing: "No usable HR readings were recorded for these miles.",
  detail: "Split HR could not be verified for this recording.",
};

export type SplitHeartRateProof =
  | ActiveMileProof
  | { method: typeof splitMethod; reason: keyof typeof reasons }
  | { method: typeof splitMethod; basis: string; records: number };

export type SplitHrDisplay = {
  splits: MileSplit[];
  note: string;
  /** Partial active-time averages carry a visible coverage label. */
  issues?: (string | null)[];
};

export function splitBasis(run: HealthWorkout) {
  const { distanceMeters, distanceMiles, durationSeconds, elapsedSeconds, garminRunKind } = run;
  if (!settledGarminIdentity(run) || run.sourceName !== "Garmin" || run.sourceBundle || run.entrySource ||
      !run.isRunLike || run.activityType !== "running" || run.displayType !== "Run" ||
      (garminRunKind === undefined ? run.distanceSource !== undefined :
        run.distanceSource !== "file" || run.routeEvidence !== "verified") ||
      distanceMeters == null || !Number.isFinite(distanceMeters) || distanceMeters <= 0 ||
      distanceMiles !== distanceMeters / 1609.344 || !Number.isFinite(durationSeconds) || durationSeconds <= 0 ||
      elapsedSeconds == null || !Number.isFinite(elapsedSeconds) || durationSeconds > elapsedSeconds ||
      +run.endDate - +run.startDate !== Math.round(elapsedSeconds * 1000)) return;
  return JSON.stringify([workoutPublicationBasis(run), garminRunKind, run.structured, run.distanceSource,
    +run.startDate, durationSeconds, elapsedSeconds, distanceMeters]);
}

function usable(bpm: number | null): bpm is number {
  return bpm !== null && Number.isFinite(bpm) && bpm >= HR_CHART_MIN_HR && bpm <= HR_CHART_MAX_HR;
}

/** Linear sweep. An original pair may overlap two windows. Only its time
 * is partitioned at the crossing, never its BPM. No extrapolated tail. */
function measure(points: GeometryPoint[], times: number[], windows: MileSplitWindow[]): SplitHrDisplay {
  const issues: (string | null)[] = [];
  let cursor = 0, complete = 0, any = false;
  const splits = windows.map(({ split, startMs, endMs }) => {
    let weighted = 0, covered = 0, count = 0;
    while (cursor + 1 < points.length && times[cursor + 1] <= startMs) cursor++;
    for (let i = cursor; i + 1 < points.length && times[i] < endMs; i++) {
      const bpm = points[i].hr;
      if (times[i] >= startMs && usable(bpm)) count++;
      if (!usable(bpm) || !usable(points[i + 1].hr) ||
          times[i + 1] - times[i] > HR_STREAM_MAX_STEP_SEC * 1000) continue;
      const ms = Math.min(times[i + 1], endMs) - Math.max(times[i], startMs);
      covered += ms;
      weighted += bpm * ms;
    }
    any ||= count > 0 || covered > 0;
    const duration = endMs - startMs;
    if (duration > 0 && covered === duration && count >= 2) {
      complete++;
      issues.push(null);
      return { ...split, avgBpm: weighted / covered };
    }
    const percent = duration > 0 ? Math.round(100 * covered / duration) : 0;
    const partial = percent === 100 ? ">99% covered" : percent ? percent + "% covered" : "<1% covered";
    issues.push(!covered ? (count ? "HR gap" : "No HR") :
      covered < duration ? partial : "Too few readings");
    return split;
  });
  const note = !any ? reasons.missing : complete === windows.length
    ? "Each average uses the time between HR readings within the app mile. Pace uses moving time."
    : `HR covers ${complete} of ${windows.length} app splits in full. ` +
      "Averages use time between readings. Incomplete splits have no average.";
  return { splits, note, issues };
}

/** For the two split displays only. The caller supplies the exact pace windows.
 * Never consume cache values, compressed streams, workout averages or laps. */
export function displaySplitHr(
  run: HealthWorkout,
  parent: HealthWorkout | undefined,
  projection: DetailProjection | undefined,
  windows: MileSplitWindow[],
  state: { verified: boolean; edited: boolean; excluded: boolean; activeMinimum?: 90 | 95 | null },
): SplitHrDisplay {
  const hold = (reason: keyof typeof reasons) => ({ splits: windows.map(w => w.split), note: reasons[reason] });
  if (!state.verified || !parent || !projection) return hold("detail");
  if (state.excluded) return hold("excluded");
  if (state.edited || run.distanceSource === "corrected") return hold("corrected");
  const proof = projection.splitHeartRate;
  if (!proof || (proof.method !== activeMileMethod && proof.method !== splitMethod)) return hold("detail");
  if ("reason" in proof) {
    return hold(proof.method === splitMethod && Object.keys(proof).length === 2 &&
      typeof proof.reason === "string" && Object.hasOwn(reasons, proof.reason) ? proof.reason : "detail");
  }
  const basis = splitBasis(run);
  if (!basis || basis !== proof.basis || splitBasis(parent) !== basis) return hold("detail");
  if (proof.method === activeMileMethod) {
    if (state.activeMinimum !== activeMileMinimum || proof.minimum !== activeMileMinimum || windows.length > 256)
      return hold("detail");
  } else if (state.activeMinimum != null || run.elapsedSeconds !== run.durationSeconds ||
      Object.keys(proof).length !== 3) return hold("detail");
  if (projection.geometry?.status !== "available" || !Array.isArray(projection.geometry.values) ||
      !Array.isArray(projection.distanceBreaks) || projection.distanceBreaks.length) return hold("route");
  const points = projection.geometry.values;
  if (points.length < 2 || (proof.method === splitMethod && points.length !== proof.records)) return hold("short");
  // Both selected channels must describe this one recording. A compact stream
  // alone cannot establish where missing original readings interrupted it.
  const stream = projection.hrStream?.status === "available" ? projection.hrStream.values : [];
  if (!Array.isArray(stream)) return hold("detail");
  let observed = 0;
  for (const point of points) {
    if (!point || typeof point.timestamp !== "string") return hold("detail");
    if (point.hr == null) continue;
    const sample = stream[observed++];
    if (typeof point.hr !== "number" || !Number.isFinite(point.hr) || sample?.timestamp !== point.timestamp || sample.hr !== point.hr) return hold("detail");
  }
  if (observed !== stream.length) return hold("detail");
  const times = points.map(p => Date.parse(p.timestamp));
  if (times[0] !== +run.startDate || times.at(-1) !== +run.endDate) return hold("short");
  if (points.some((p, i) => !Number.isFinite(times[i]) || !Number.isSafeInteger(p.index) ||
      !Number.isFinite(p.lat) || Math.abs(p.lat) > 90 || !Number.isFinite(p.lng) || Math.abs(p.lng) > 180 ||
      (i > 0 && (p.index <= points[i - 1].index || times[i] <= times[i - 1] || times[i] - times[i - 1] > maximumPairMs))))
    return hold("route");
  const ratio = routeDistanceCoverage(points, run.distanceMiles);
  if (!windows.length || ratio == null || !Number.isFinite(ratio) || ratio < 0.95) return hold("short");
  if (proof.method === splitMethod) return measure(points, times, windows);

  const display = activeMileDisplay(proof, windows);
  if (!display) return hold("detail");
  // A projected stream cannot prove pauses. Reproduce the unpaused ceiling
  // from the complete geometry. Where no time was lost, require exact replay.
  // For paused miles only the settled server knows the stop/resume boundaries.
  const ceiling = activeRows({
    records: points.map((point, i) => ({ tMs: times[i], latDeg: point.lat, hrBpm: point.hr ?? undefined })),
    pauseIntervals: [],
  }, windows, proof.minimum);
  let removedMs = 0;
  for (const [i, row] of proof.rows.entries()) {
    const full = ceiling[i];
    if (row.gpsBreak || row.starts > full.starts || row.coveredMs > full.coveredMs ||
        (row.coveredMs === full.coveredMs && (row.starts !== full.starts ||
          (full.bpm !== null && row.bpm !== full.bpm)))) return hold("detail");
    removedMs += full.activeMs - row.activeMs;
  }
  // The pace algorithm omits tiny final fractions. Only the remaining tail
  // could contain any unaccounted pause time.
  const pausedMs = Math.round((run.elapsedSeconds! - run.durationSeconds) * 1000);
  const tail = +run.endDate - windows.at(-1)!.endMs;
  if (removedMs > pausedMs || removedMs + tail < pausedMs ||
      (!pausedMs && proof.rows.some((row, i) => row.coveredMs !== ceiling[i].coveredMs))) return hold("detail");
  return display;
}
