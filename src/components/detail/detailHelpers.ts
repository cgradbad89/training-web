import type { HealthWorkout } from "@/types/healthWorkout";
import type { HRStreamSample } from "@/services/hrStream";
import {
  isWorkoutPlan,
  WORKOUT_CATEGORY_HK_TYPES,
  type Plan,
  type PlannedWorkoutEntry,
  type WorkoutPlan,
} from "@/types/plan";
import { BEST_EFFORT_DISTANCES_M, METERS_PER_MILE, type BestEffortsMap } from "@/utils/bestEfforts";
import { toLocalIsoDate, weekStart } from "@/utils/dates";
import { HR_STREAM_MAX_STEP_SEC } from "@/utils/workoutHRChart";
import { hrTimedSamplesFromStream } from "@/utils/hrTarget";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { hasCurrentStoredLoad, resolveDisplayLoad } from "@/utils/trainingLoad";
import { resolveCalendarWorkoutAssociations } from "@/utils/workoutPlanMatching";
import { computeHRZones, type ZoneBucket } from "@/utils/zones";

export interface DetailTrainingLoad {
  score: number;
  methodLabel: string;
}

/**
 * Resolve Training Web V2 load for detail display without converting unavailable
 * or collapsed/withdrawn records to zero, and without substituting Garmin Exercise Load.
 */
export function resolveDetailTrainingLoad(
  workout: Pick<
    HealthWorkout,
    | "workoutId"
    | "sourceProvider"
    | "activeGeneration"
    | "publicationRevision"
    | "publicationStatus"
    | "trainingLoadV2"
    | "trainingLoadMethod"
    | "avgHeartRate"
    | "durationSeconds"
    | "activityType"
  > & { trainingLoadPublicationBasis?: string },
  maxHr: number,
  restingHr: number
): DetailTrainingLoad | null {
  if (workout.publicationStatus === "withdrawn") return null;
  if (workout.trainingLoadMethod === "none") return null;
  const score = resolveDisplayLoad(workout, maxHr, restingHr);
  if (score == null || !Number.isFinite(score)) return null;
  const methodLabel =
    workout.trainingLoadMethod === "streamed" && hasCurrentStoredLoad(workout, maxHr, restingHr)
      ? "Streamed HR"
      : "Avg HR estimate";
  return { score, methodLabel };
}

export interface BestEffortDisplayRow {
  key: string;
  label: string;
  timeSeconds: number;
  paceSecPerMile: number;
}

const BEST_EFFORT_LABELS: Record<keyof typeof BEST_EFFORT_DISTANCES_M, string> = {
  "1mi": "1 mi",
  "5k": "5K",
  "10k": "10K",
  "10mi": "10 mi",
  half: "Half marathon",
};

/** Extract valid stored best-effort times from the original distance stream. */
export function extractValidBestEfforts(
  bestEfforts: BestEffortsMap | undefined | null
): BestEffortDisplayRow[] {
  if (!bestEfforts || bestEfforts.invalidStoredValues) return [];
  const keys = Object.keys(BEST_EFFORT_DISTANCES_M) as Array<keyof typeof BEST_EFFORT_DISTANCES_M>;
  const rows: BestEffortDisplayRow[] = [];
  for (const key of keys) {
    const time = bestEfforts[key];
    if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) continue;
    const miles = BEST_EFFORT_DISTANCES_M[key] / METERS_PER_MILE;
    rows.push({
      key,
      label: BEST_EFFORT_LABELS[key],
      timeSeconds: time,
      paceSecPerMile: time / miles,
    });
  }
  return rows;
}

function isIndoorRun(workout: Pick<HealthWorkout, "displayType" | "activityType" | "hasRoute">): boolean {
  const text = `${workout.displayType} ${workout.activityType}`.toLowerCase();
  if (text.includes("treadmill") || text.includes("indoor") || text.includes("otf")) return true;
  return false;
}

/**
 * Select comparable effective runs from already-loaded history (same indoor/outdoor
 * setting and within ±1.0 mi of effective distance). Performs no new data reads.
 */
export function selectSimilarRuns(
  currentRun: HealthWorkout,
  effectiveWorkouts: HealthWorkout[],
  maxCount = 5
): HealthWorkout[] {
  const currentMiles = recordedRunMiles(currentRun);
  if (currentMiles === null || currentMiles <= 0) return [];
  const indoor = isIndoorRun(currentRun);
  return effectiveWorkouts
    .filter((w) => {
      if (!w.isRunLike || w.workoutId === currentRun.workoutId) return false;
      if (isIndoorRun(w) !== indoor) return false;
      const miles = recordedRunMiles(w);
      return miles !== null && Math.abs(miles - currentMiles) <= 1.0;
    })
    .sort((a, b) => b.startDate.getTime() - a.startDate.getTime())
    .slice(0, maxCount);
}

export interface RunWeeklyContribution {
  weekTotalMiles: number | null;
  weekRunCount: number;
  weekStartIso: string;
}

/** Observed weekly mileage contribution in the run's Mon–Sun Eastern calendar week. */
export function computeRunWeeklyContribution(
  currentRun: HealthWorkout,
  effectiveWorkouts: HealthWorkout[]
): RunWeeklyContribution {
  const targetWeekIso = toLocalIsoDate(weekStart(currentRun.startDate));
  const weekRuns = effectiveWorkouts.filter(
    (w) => w.isRunLike && toLocalIsoDate(weekStart(w.startDate)) === targetWeekIso
  );
  let total = 0;
  let measured = 0;
  for (const run of weekRuns) {
    const miles = recordedRunMiles(run);
    if (miles !== null) {
      total += miles;
      measured += 1;
    }
  }
  return {
    weekTotalMiles: measured > 0 ? total : null,
    weekRunCount: weekRuns.length,
    weekStartIso: targetWeekIso,
  };
}

export type WorkoutDetailCategory =
  | "strength"
  | "pilates"
  | "hiit"
  | "yoga"
  | "cycling"
  | "walking"
  | "hiking"
  | "other";

/**
 * Classify a non-run workout for category-specific detail presentation.
 * Generic raw "workout" stays "other" (never auto-classified as HIIT or Orangetheory).
 */
export function classifyWorkoutDetailCategory(
  workout: Pick<HealthWorkout, "activityType" | "displayType" | "isRunLike">
): WorkoutDetailCategory {
  const raw = (workout.activityType ?? "").trim().toLowerCase();
  const display = (workout.displayType ?? "").trim().toLowerCase();

  if (
    WORKOUT_CATEGORY_HK_TYPES.strength.some((t) => t.toLowerCase() === raw) ||
    display.includes("strength")
  ) {
    return "strength";
  }
  if (
    WORKOUT_CATEGORY_HK_TYPES.pilates.some((t) => t.toLowerCase() === raw) ||
    display.includes("pilates")
  ) {
    return "pilates";
  }
  if (raw === "yoga" || display.includes("yoga")) {
    return "yoga";
  }
  // Do NOT treat generic catch-all "workout" as HIIT.
  if (
    raw !== "workout" &&
    (WORKOUT_CATEGORY_HK_TYPES.hiit.some((t) => t.toLowerCase() === raw) ||
      display.includes("hiit") ||
      display.includes("interval"))
  ) {
    return "hiit";
  }
  if (
    WORKOUT_CATEGORY_HK_TYPES.cycling.some((t) => t.toLowerCase() === raw) ||
    raw.includes("cycling") ||
    display.includes("cycling")
  ) {
    return "cycling";
  }
  if (raw.includes("walk") || display.includes("walk")) {
    return "walking";
  }
  if (raw.includes("hik") || display.includes("hik")) {
    return "hiking";
  }
  return "other";
}

export interface VerifiedWorkoutPlanMatch {
  planId: string;
  planName: string;
  entry: PlannedWorkoutEntry;
}

export type WorkoutPlanAssociationState =
  | { status: "matched"; match: VerifiedWorkoutPlanMatch }
  | { status: "ambiguous" }
  | { status: "unmatched" };

/**
 * Resolve verified workout plan association using the shared calendar association
 * contract. Ambiguous multi-entry claims are withheld rather than guessed.
 */
export function resolveWorkoutPlanAssociation(
  workout: HealthWorkout,
  plans: Plan[] | undefined,
  effectiveWorkouts: HealthWorkout[] | undefined
): WorkoutPlanAssociationState {
  if (!plans?.length || workout.isRunLike) return { status: "unmatched" };
  const workoutPlans: WorkoutPlan[] = plans.filter(isWorkoutPlan);
  if (!workoutPlans.length) return { status: "unmatched" };

  const pool = effectiveWorkouts?.length ? effectiveWorkouts : [workout];
  const resolved = resolveCalendarWorkoutAssociations(workoutPlans, pool);
  const claims = resolved.recordingClaimCounts.get(workout.workoutId) ?? 0;
  if (claims > 1) return { status: "ambiguous" };
  if (claims === 0) return { status: "unmatched" };

  for (const plan of workoutPlans) {
    if (plan.status !== "active") continue;
    for (const week of plan.weeks) {
      for (const entry of week.entries) {
        if (resolved.matchedByEntryId.get(entry.id)?.workoutId === workout.workoutId) {
          return {
            status: "matched",
            match: { planId: plan.id, planName: plan.name, entry },
          };
        }
      }
    }
  }
  return { status: "unmatched" };
}

export interface WorkoutWeeklyContribution {
  weekSessionCount: number;
  categorySessionCount: number;
  weekDurationSeconds: number;
  categoryDurationSeconds: number;
  weekQualifiedLoad: number | null;
  measuredLoadCount: number;
}

/**
 * Observed weekly non-run contribution for the workout's Mon–Sun Eastern week.
 * Uses only the caller-provided effective workout set so excluded/held records
 * never inflate totals.
 */
export function computeWorkoutWeeklyContribution(
  workout: HealthWorkout,
  effectiveWorkouts: HealthWorkout[] | undefined,
  maxHr: number,
  restingHr: number
): WorkoutWeeklyContribution | null {
  if (!effectiveWorkouts?.length) return null;
  const targetWeekIso = toLocalIsoDate(weekStart(workout.startDate));
  const targetCat = classifyWorkoutDetailCategory(workout);
  const weekNonRuns = effectiveWorkouts.filter(
    (w) => !w.isRunLike && toLocalIsoDate(weekStart(w.startDate)) === targetWeekIso
  );
  let weekDurationSeconds = 0;
  let categorySessionCount = 0;
  let categoryDurationSeconds = 0;
  let loadSum = 0;
  let measuredLoadCount = 0;

  for (const w of weekNonRuns) {
    const dur = Number.isFinite(w.durationSeconds) && w.durationSeconds > 0 ? w.durationSeconds : 0;
    weekDurationSeconds += dur;
    if (classifyWorkoutDetailCategory(w) === targetCat) {
      categorySessionCount += 1;
      categoryDurationSeconds += dur;
    }
    const load = resolveDetailTrainingLoad(w, maxHr, restingHr);
    if (load !== null) {
      loadSum += load.score;
      measuredLoadCount += 1;
    }
  }
  return {
    weekSessionCount: weekNonRuns.length,
    categorySessionCount,
    weekDurationSeconds,
    categoryDurationSeconds,
    weekQualifiedLoad: measuredLoadCount > 0 ? loadSum : null,
    measuredLoadCount,
  };
}

export interface StreamHrZonesResult {
  zones: ZoneBucket[];
  observedSeconds: number;
  validSampleCount: number;
}

/**
 * Bucket valid non-run HR stream samples into the app's historical HR-reserve
 * zones without bridging long gaps or fabricating timestamps.
 */
export function computeHrZonesFromStream(
  samples: HRStreamSample[] | null | undefined,
  maxHr: number,
  restingHr: number
): StreamHrZonesResult | null {
  if (!samples || samples.length < 2) return null;
  const timed = hrTimedSamplesFromStream(samples).filter(
    (pt) => pt.bpm >= 40 && pt.bpm <= 220
  );
  if (timed.length < 2) return null;
  const bucketsInput: { bpm: number; seconds: number }[] = [];
  let observedSeconds = 0;
  for (let i = 0; i < timed.length - 1; i++) {
    const dt = timed[i + 1].tSec - timed[i].tSec;
    if (!Number.isFinite(dt) || dt <= 0 || dt > HR_STREAM_MAX_STEP_SEC) continue;
    bucketsInput.push({ bpm: timed[i].bpm, seconds: dt });
    observedSeconds += dt;
  }
  if (bucketsInput.length === 0 || observedSeconds <= 0) return null;
  const zones = computeHRZones(bucketsInput, { maxHr, restingHr });
  if (zones.length === 0) return null;
  return { zones, observedSeconds, validSampleCount: timed.length };
}
