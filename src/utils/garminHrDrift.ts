import type { HealthWorkout } from "@/types/healthWorkout";
import { garminRunKinds, isRunKind } from "@/lib/garmin/activityKinds";
import { fitLimits } from "../lib/garmin/fitLimits.mjs";
import { publishedDetailIdentity, workoutPublicationBasis } from "./workoutAnalysisRevision";

// A separate, optional parent field. Older D27 readers reject extra keys in d27Metrics.
export const driftMethod = "garmin-observed-halves/v1";
export const driftLimits = {
  minBpm: 40, maxBpm: 220, minSamples: 30, minCoverage: 0.8, stepMs: 10_000, gapMs: 120_000,
} as const;

export const driftReasons = {
  timing: "Check recording times",
  pause: "Paused run or uncertain timer",
  missing: "No usable HR readings",
  gap: "Gap in HR readings over 2 min",
  coverage: "Insufficient HR coverage in one or both halves",
} as const;

export type DriftHalf = { records: number; samples: number; coveredMs: number; avgBpm: number };
export type GarminHrDrift = { method: typeof driftMethod; basis: string } & (
  | { reason: keyof typeof driftReasons }
  | { first: DriftHalf; second: DriftHalf; maxGapMs: number; driftPct: number }
);

/** Called on a qualified D27 summary and again on its effective projection. */
export function garminDriftBasis(w: HealthWorkout) {
  const kind = w.garminRunKind;
  if (w.sourceProvider !== "garmin" || w.sourceName !== "Garmin" || w.entrySource ||
      !publishedDetailIdentity(w) || !w.isRunLike || w.activityType !== "running" || w.displayType !== "Run" ||
      (kind !== undefined && (!isRunKind(kind) || kind === "other_run" || garminRunKinds[kind].route !== "expected")) ||
      (kind === undefined ? w.distanceSource !== undefined : w.distanceSource !== "file") ||
      w.distanceMeters == null || !Number.isFinite(w.distanceMeters) || w.distanceMeters <= 0 ||
      w.distanceMiles !== w.distanceMeters / 1609.344 ||
      !Number.isFinite(w.durationSeconds) || w.durationSeconds <= 0 ||
      w.elapsedSeconds == null || !Number.isFinite(w.elapsedSeconds) || w.durationSeconds > w.elapsedSeconds ||
      +w.endDate - +w.startDate !== Math.round(w.elapsedSeconds * 1000) ||
      (w.durationSeconds < 1200 && w.distanceMiles < 2)) return;
  return JSON.stringify([workoutPublicationBasis(w), kind, +w.startDate, w.durationSeconds, w.elapsedSeconds, w.distanceMeters]);
}

export function driftPercent(first: DriftHalf, second: DriftHalf) {
  return (second.avgBpm - first.avgBpm) / first.avgBpm * 100;
}

function fields(value: unknown, keys: string) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(" ") === keys;
}

export function qualifiedHalf(half: DriftHalf, halfMs: number) {
  const { minBpm, maxBpm, minCoverage, minSamples, stepMs } = driftLimits;
  return fields(half, "avgBpm coveredMs records samples") &&
    Number.isSafeInteger(half.records) && Number.isSafeInteger(half.samples) &&
    half.samples >= minSamples && half.samples <= half.records && half.samples >= half.records * minCoverage &&
    Number.isFinite(half.coveredMs) && half.coveredMs >= halfMs * minCoverage &&
    half.coveredMs <= Math.min(halfMs, half.samples * stepMs) &&
    Number.isFinite(half.avgBpm) && half.avgBpm >= minBpm && half.avgBpm <= maxBpm;
}

/** Reject a stale, unknown or inconsistent channel without affecting any sibling. */
export function validGarminHrDrift(value: unknown, w: HealthWorkout): value is GarminHrDrift {
  const d = value as GarminHrDrift;
  if (!d || d.method !== driftMethod || typeof d.basis !== "string" || d.basis !== garminDriftBasis(w)) return false;
  if ("reason" in d) return fields(d, "basis method reason") && typeof d.reason === "string" && Object.hasOwn(driftReasons, d.reason);
  const halfMs = (+w.endDate - +w.startDate) / 2;
  return fields(d, "basis driftPct first maxGapMs method second") && w.durationSeconds === w.elapsedSeconds &&
    qualifiedHalf(d.first, halfMs) && qualifiedHalf(d.second, halfMs) &&
    d.first.records + d.second.records <= fitLimits.records &&
    Number.isSafeInteger(d.maxGapMs) && d.maxGapMs > 0 && d.maxGapMs <= driftLimits.gapMs &&
    // No credited step can exceed the observed gap. The last record has
    // no successor, even when it contains a valid HR reading.
    d.first.coveredMs <= d.first.samples * d.maxGapMs &&
    d.second.coveredMs <= Math.min(d.second.samples, d.second.records - 1) *
      Math.min(d.maxGapMs, driftLimits.stepMs) &&
    d.maxGapMs * (d.first.samples + d.second.samples + 1) >= halfMs * 2 &&
    d.driftPct === driftPercent(d.first, d.second);
}
