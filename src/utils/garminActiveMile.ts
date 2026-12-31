import type { DetailRecord, PauseInterval } from "@/types/workoutDetail";
import type { MileSplitWindow } from "./mileSplits";
import { HR_CHART_MAX_HR, HR_CHART_MIN_HR } from "./workoutHRChart";
import type { SplitHrDisplay } from "./garminSplitHr";

// The method version binds original pairs, earlier BPM, resolved active time
// and the 30-second continuity ceiling. The minimum also travels in the proof.
export const activeMileMinimum = 95;
export const maximumPairMs = 30_000;
export const activeMileMethod = "garmin-app-mile-active/v2";
export type ActiveMile = {
  startMs: number; endMs: number; activeMs: number; coveredMs: number;
  starts: number; gpsBreak: boolean; bpm: number | null;
};
export type ActiveMileProof = {
  method: typeof activeMileMethod;
  minimum: 90 | 95;
  basis: string;
  rows: ActiveMile[];
};

export function qualifiesActiveMile(row: Omit<ActiveMile, "bpm">, minimum: 90 | 95) {
  return !row.gpsBreak && row.starts >= 2 && row.activeMs > 0 && row.coveredMs * 100 >= minimum * row.activeMs;
}

const usable = (bpm?: number): bpm is number => typeof bpm === "number" && bpm >= HR_CHART_MIN_HR && bpm <= HR_CHART_MAX_HR;

/** Independent cursors for elapsed windows, active time and adjacent source
 * pairs. Pauses reduce the denominator. A straddling pair contributes nothing,
 * including its unobserved active fragment. No invented stop/resume sample. */
export function activeRows({ records, pauseIntervals }: {
  records: Pick<DetailRecord, "tMs" | "latDeg" | "hrBpm">[];
  pauseIntervals: PauseInterval[];
}, windows: MileSplitWindow[], minimum: 90 | 95) {
  let first = 0, pause = 0, pairPause = 0;
  return windows.map(({ startMs, endMs }): ActiveMile => {
    let activeMs = endMs - startMs;
    while (pause < pauseIntervals.length && pauseIntervals[pause].toMs <= startMs) pause++;
    for (let j = pause; j < pauseIntervals.length && pauseIntervals[j].fromMs < endMs; j++) {
      activeMs -= Math.min(endMs, pauseIntervals[j].toMs) - Math.max(startMs, pauseIntervals[j].fromMs);
    }
    let coveredMs = 0, weighted = 0, starts = 0, gpsBreak = false;
    while (first + 1 < records.length && records[first + 1].tMs <= startMs) first++;
    for (let i = first; i + 1 < records.length && records[i].tMs < endMs; i++) {
      const a = records[i], b = records[i + 1];
      const dt = b.tMs - a.tMs;
      const continuous = dt <= maximumPairMs;
      // A missing position or a long interpolated crossing cannot certify
      // which mile owns that time. Never disqualify unrelated windows.
      if (a.latDeg === undefined || b.latDeg === undefined ||
          (!continuous && (a.tMs < startMs || b.tMs > endMs))) gpsBreak = true;
      while (pairPause < pauseIntervals.length && pauseIntervals[pairPause].toMs <= a.tMs) pairPause++;
      if (!continuous || !usable(a.hrBpm) || !usable(b.hrBpm) ||
          (pairPause < pauseIntervals.length && pauseIntervals[pairPause].fromMs < b.tMs)) continue;
      const ms = Math.min(endMs, b.tMs) - Math.max(startMs, a.tMs);
      if (a.tMs >= startMs) starts++;
      weighted += a.hrBpm * ms;
      coveredMs += ms;
    }
    const row = { startMs, endMs, activeMs, coveredMs, gpsBreak, starts };
    return { ...row, bpm: qualifiesActiveMile(row, minimum) ? weighted / coveredMs : null };
  });
}

/** Only inside the measured split view, after session, revision, generation
 * and effective-workout checks. Bind every observation to the pace crossing. */
export function activeMileDisplay(proof: ActiveMileProof, windows: MileSplitWindow[]): SplitHrDisplay | undefined {
  const { rows, minimum } = proof;
  if ((minimum !== 90 && minimum !== 95) || !Array.isArray(rows) || rows.length !== windows.length ||
      !windows.length || Object.keys(proof).length !== 4) return;
  const issues: (string | null)[] = [];
  const splits = [];
  for (const [i, { split, startMs, endMs }] of windows.entries()) {
    const row = rows[i];
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs ||
        !row || Object.keys(row).length !== 7 || row.startMs !== startMs || row.endMs !== endMs ||
        typeof row.gpsBreak !== "boolean" || !Number.isSafeInteger(row.starts) || row.starts < 0 ||
        !Number.isFinite(row.activeMs) || row.activeMs < 0 || row.activeMs > endMs - startMs ||
        !Number.isFinite(row.coveredMs) || row.coveredMs < 0 || row.coveredMs > row.activeMs ||
        (row.starts > 0 && !row.coveredMs) || row.coveredMs > (row.starts + 1) * maximumPairMs ||
        (qualifiesActiveMile(row, minimum) ? row.bpm === null || !Number.isFinite(row.bpm) ||
          row.bpm < HR_CHART_MIN_HR || row.bpm > HR_CHART_MAX_HR : row.bpm !== null)) return;
    const fraction = row.activeMs ? Math.floor(100 * row.coveredMs / row.activeMs) : 0;
    const coverage = fraction === 0 ? "<1% covered" : Math.min(99, fraction) + "% covered";
    issues.push(row.gpsBreak ? "GPS gap" : !row.activeMs ? "Paused" : !row.coveredMs ? "No HR" :
      row.starts < 2 ? "Too few readings" : row.coveredMs < row.activeMs ? coverage : null);
    splits.push(row.bpm === null ? split : { ...split, avgBpm: row.bpm });
  }
  return { splits, issues, note: "Garmin HR uses measured active time per app split (at least " + minimum +
    "% covered). Averages use time between readings up to 30 seconds apart. Pauses and gaps are excluded. " +
    "Only fully measured splits are compared with targets. Pace uses moving time." };
}
