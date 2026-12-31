import type { HealthWorkout } from "@/types/healthWorkout";
import { fitLimits } from "../lib/garmin/fitLimits.mjs";
import { garminRunKinds, isRunKind } from "@/lib/garmin/activityKinds";
import { hasValidHrAnchors } from "./hrReserve";
import { publishedDetailIdentity, workoutPublicationBasis } from "./workoutAnalysisRevision";
import { HR_STREAM_MAX_STEP_SEC } from "./workoutHRChart";
import { HR_ZONE_MODEL_VERSION, type HrZoneAnchors } from "./zones";

// An optional sibling of the closed d27Metrics map. No device zone bins or HR samples.
export const zoneMethod = "garmin-record-intervals/v1";
export const zoneReasons = {
  missing: "Fewer than two usable HR readings",
  gap: "No consecutive HR readings within two minutes of active time",
  pause: "Pause times could not be verified",
  timing: "HR timestamps conflict with the recording",
  settings: "Invalid HR settings at import",
} as const;

export type GarminHrZones = { method: typeof zoneMethod; basis: string } & (
  | { reason: keyof typeof zoneReasons }
  | (HrZoneAnchors & { hrZoneModelVersion: number; milliseconds: number[]; coveredMs: number; intervals: number })
);

/** Derive from a qualified D27 parent, then recheck after applying edits.
 * A provider distance correction is part of the file's published identity.
 * An owner edit never rebases the measurement onto a different clock or run. */
export function garminZoneBasis(w: HealthWorkout) {
  const kind = w.garminRunKind;
  const legacy = w.activityType === "treadmill_running" ? "treadmill_run" : "outdoor_run";
  const labels = kind === undefined ? garminRunKinds[legacy] : isRunKind(kind) && garminRunKinds[kind];
  if (w.sourceProvider !== "garmin" || w.sourceName !== "Garmin" || w.entrySource || w.sourceBundle ||
      !publishedDetailIdentity(w) || !w.isRunLike || !labels || w.activityType !== labels.activityType ||
      w.displayType !== labels.displayType || (kind === undefined ? w.distanceSource !== undefined :
        (w.distanceSource !== "file" && w.distanceSource !== "corrected") || typeof w.structured !== "boolean") ||
      w.distanceMeters == null || !Number.isFinite(w.distanceMeters) || w.distanceMeters <= 0 ||
      w.distanceMiles !== w.distanceMeters / 1609.344 ||
      !Number.isFinite(w.durationSeconds) || w.durationSeconds <= 0 || w.elapsedSeconds == null ||
      !Number.isFinite(w.elapsedSeconds) || w.durationSeconds > w.elapsedSeconds ||
      +w.endDate - +w.startDate !== Math.round(w.elapsedSeconds * 1000)) return;
  return JSON.stringify([workoutPublicationBasis(w), kind, w.activityType, w.distanceSource, w.structured,
    +w.startDate, w.durationSeconds, w.elapsedSeconds, w.distanceMeters, w.avgHeartRate]);
}

/** Same input limits as Settings, plus the reserve guard. */
export function validZoneAnchors({ restingHr, maxHr }: HrZoneAnchors) {
  return hasValidHrAnchors(restingHr, maxHr) && restingHr >= 30 && restingHr <= 120 && maxHr >= 100 && maxHr <= 230;
}

export function validGarminZones(value: unknown, w: HealthWorkout): value is GarminHrZones {
  const z = value as GarminHrZones;
  if (!z || typeof z !== "object" || Array.isArray(z) || z.method !== zoneMethod ||
      typeof z.basis !== "string" || z.basis !== garminZoneBasis(w)) return false;
  const fields = Object.keys(z).sort().join(" ");
  if ("reason" in z) return fields === "basis method reason" && typeof z.reason === "string" &&
    Object.hasOwn(zoneReasons, z.reason);
  return fields === "basis coveredMs hrZoneModelVersion intervals maxHr method milliseconds restingHr" &&
    z.hrZoneModelVersion === HR_ZONE_MODEL_VERSION && validZoneAnchors(z) &&
    Number.isSafeInteger(z.intervals) && z.intervals > 0 && z.intervals < fitLimits.records &&
    Number.isSafeInteger(z.coveredMs) && z.coveredMs >= z.intervals && z.coveredMs / 1000 <= w.durationSeconds &&
    z.coveredMs <= z.intervals * HR_STREAM_MAX_STEP_SEC * 1000 &&
    Array.isArray(z.milliseconds) && z.milliseconds.length === 5 && Object.keys(z.milliseconds).length === 5 &&
    z.milliseconds.every(n => Number.isSafeInteger(n) && n >= 0) &&
    z.milliseconds.reduce((a, b) => a + b, 0) === z.coveredMs &&
    z.milliseconds.reduce((n, ms) => n + Math.ceil(ms / (HR_STREAM_MAX_STEP_SEC * 1000)), 0) <= z.intervals;
}
