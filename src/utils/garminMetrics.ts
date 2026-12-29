import type { GarminAddedKind, GarminRunKind } from "@/lib/garmin/activityKinds";
import { isAddedKind, isRunKind } from "@/lib/garmin/activityKinds";
import { supportsFitProfile } from "../lib/garmin/fitLimits.mjs";
import type { HealthWorkout } from "@/types/healthWorkout";
import { DETAIL_CLOCK_TOLERANCE_MS } from "./normalizedWorkoutDetail";
import { workoutPublicationBasis } from "./workoutAnalysisRevision";
import { STREAMED_HR_COVERAGE_MIN, STREAMED_LOAD_COLLAPSE_THRESHOLD, trainingLoadPublicationBasis } from "./trainingLoad";

export type MetricKind = GarminAddedKind | GarminRunKind;
export type SessionEnergy = {
  fitSha256: string;
  fitProfileVersion: number;
  totalKcal: number;
  restingKcal: number;
};
export type ActivityEnergy = SessionEnergy & {
  policy: "fit-original-session-kcal/v1";
  kind: MetricKind;
  api: "matched" | "absent";
};
export type PublishedLoad = {
  method: "streamed";
  score: number;
  activityType: string;
  basis: string;
  maxHr: number;
  restingHr: number;
  coveredMs: number;
  hrCoverage: number;
};
export type GarminMetrics = {
  v: 1;
  publication: string;
  startMs: number;
  timerSeconds: number;
  elapsedSeconds: number;
  energy?: ActivityEnergy;
  load?: PublishedLoad;
};

function closed(value: unknown, fields: string) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(" ") === fields.split(" ").sort().join(" ");
}

export function validEnergy(value: unknown, kind: MetricKind): value is ActivityEnergy {
  const e = value as ActivityEnergy;
  return closed(e, "fitSha256 fitProfileVersion totalKcal restingKcal policy kind api") &&
    e.policy === "fit-original-session-kcal/v1" && (e.api === "matched" || e.api === "absent") &&
    (isRunKind(kind) || isAddedKind(kind)) && e.kind === kind &&
    typeof e.fitSha256 === "string" && /^[a-f0-9]{64}$/.test(e.fitSha256) &&
    supportsFitProfile(e.fitProfileVersion, true) &&
    Number.isInteger(e.totalKcal) && Number.isInteger(e.restingKcal) &&
    e.totalKcal < 65535 && e.totalKcal >= e.restingKcal && e.restingKcal >= 0;
}

export function validLoad(load: PublishedLoad, duration: number) {
  return closed(load, "method score activityType basis maxHr restingHr coveredMs hrCoverage") &&
    load.method === "streamed" && typeof load.activityType === "string" && !!load.activityType && typeof load.basis === "string" && load.basis.length <= 1024 &&
    Number.isSafeInteger(load.score) && load.score > STREAMED_LOAD_COLLAPSE_THRESHOLD &&
    Number.isFinite(load.maxHr) && Number.isFinite(load.restingHr) && load.maxHr > load.restingHr && load.restingHr > 0 &&
    Number.isSafeInteger(load.coveredMs) && load.coveredMs >= duration * 1000 * STREAMED_HR_COVERAGE_MIN &&
    load.coveredMs <= Math.round(duration * 1000) + DETAIL_CLOCK_TOLERANCE_MS &&
    Number.isFinite(load.hrCoverage) && load.hrCoverage >= STREAMED_HR_COVERAGE_MIN && load.hrCoverage <= 1;
}

export function validMetrics(value: unknown, workout: HealthWorkout, kind: MetricKind): value is GarminMetrics {
  const m = value as GarminMetrics;
  return !!m && m.v === 1 && m.publication === workoutPublicationBasis(workout) &&
    m.startMs === +workout.startDate && m.elapsedSeconds === workout.elapsedSeconds &&
    m.timerSeconds === workout.durationSeconds &&
    closed(m, "v publication startMs timerSeconds elapsedSeconds" + (m.energy ? " energy" : "") + (m.load ? " load" : "")) &&
    !!(m.energy || m.load) && (!m.energy || (workout.distanceSource !== "corrected" && validEnergy(m.energy, kind))) &&
    (!m.load || (validLoad(m.load, workout.durationSeconds) &&
      m.load.basis === trainingLoadPublicationBasis({ ...workout, activityType: m.load.activityType },
        m.load.maxHr, m.load.restingHr)));
}

export function projectMetrics<W extends HealthWorkout & { availability: { calories: string } }>(
  workout: W, kind: MetricKind, value: unknown,
): Omit<W, "calories"> & Pick<HealthWorkout,
  "calories" | "trainingLoadV2" | "trainingLoadMethod" | "trainingLoadPublicationBasis"> {
  if (!validMetrics(value, workout, kind)) return workout;
  const { energy, load } = value;
  if (energy) {
    workout.calories = energy.totalKcal - energy.restingKcal;
    workout.availability.calories = "measured";
  }
  // The effective override and current anchors are only known at consumption.
  if (load) {
    workout.trainingLoadV2 = load.score;
    workout.trainingLoadMethod = load.method;
    workout.trainingLoadPublicationBasis = load.basis;
  }
  return workout;
}
