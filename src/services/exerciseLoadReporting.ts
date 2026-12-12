import { createExerciseLoadIntegration, type ExerciseLoadRead, type SyntheticExerciseLoadIntegration } from "@/lib/garmin/exerciseLoadEvidence";
import type { HealthWorkout } from "@/types/healthWorkout";
import { isPerformanceDate, performanceLocalDate, shiftPerformanceDate } from "@/utils/performanceEvidence";
import { selectRuns } from "@/utils/runSelection";
import { resolveDisplayLoad } from "@/utils/trainingLoad";
import { publishedDetailIdentity } from "@/utils/workoutAnalysisRevision";

type LoadBasis =
  | { source: "training-web"; definition: "banister-v2" }
  | { source: "garmin"; definition: string };

type Ownership = Readonly<{
  version: string;
  effectiveFrom: string;
  basis: LoadBasis;
}>;

type SyntheticConfig = Readonly<{
  integration: SyntheticExerciseLoadIntegration;
  timeZone: string;
  policies: readonly Ownership[];
  /** Applied at the explicit report cutoff. Fixtures provide a bound for each reporting purpose. */
  maxAgeMs: number;
}>;

type LoadRequest = Readonly<{
  ownerUid: string;
  asOf: string;
  timeZone: string;
  startDate: string;
  endDate: string;
  scope: "runs" | "all-activities";
  /** Effective, deduplicated workouts for this owner and cutoff, including manual workouts. */
  workouts: readonly HealthWorkout[];
  /** Civil days for which the caller has a complete effective workout roster at the cutoff. */
  completeRosterDates: ReadonlySet<string>;
  maxHr: number;
  restingHr: number;
}>;

type LoadActivity = Readonly<{
  workoutId: string;
  kind: "run" | "other";
  entry: "manual" | "workout";
  legacyLoad: number | null;
  primary: { state: "measured"; value: number } | { state: "missing" | "manual" | "no-garmin-basis"; value: null } |
    { state: ExerciseLoadRead["state"] | "before-workout-end"; value: number | null; observation: ExerciseLoadRead };
}>;

type LoadDay = Readonly<{
  date: string;
  basis: LoadBasis;
  policyVersion: string | null;
  roster: "complete" | "incomplete";
  eligibleCount: number;
  measuredCount: number;
  observedSubtotal: number | null;
  total: number | null;
  activities: readonly LoadActivity[];
}>;

type LoadSegment = {
  startDate: string;
  endDate: string;
  basis: LoadBasis;
  observedSubtotal: number | null;
  total: number | null;
  eligibleCount: number;
  measuredCount: number;
  completeDays: number;
  days: number;
};

export type ExerciseLoadReport = Readonly<{
  mode: "synthetic" | "legacy-only";
  ownerUid: string;
  scope: LoadRequest["scope"];
  asOf: string;
  timeZone: string;
  days: readonly LoadDay[];
  segments: readonly Readonly<LoadSegment>[];
  comparableTotal: number | null;
}>;

const legacyBasis = { source: "training-web", definition: "banister-v2" } as const;

function sumObserved(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  const sum = (a ?? 0) + (b ?? 0);
  if (!Number.isFinite(sum)) throw new RangeError("Exercise Load subtotal exceeds numeric range");
  return sum;
}

function comparableSegments(days: readonly LoadDay[]): LoadSegment[] {
  const segments: LoadSegment[] = [];
  for (const day of days) {
    const current = segments.at(-1);
    if (current?.basis.source === day.basis.source && current.basis.definition === day.basis.definition) {
      current.endDate = day.date;
      current.observedSubtotal = sumObserved(current.observedSubtotal, day.observedSubtotal);
      current.total = current.total === null || day.total === null ? null : sumObserved(current.total, day.total);
      current.eligibleCount += day.eligibleCount;
      current.measuredCount += day.measuredCount;
      current.completeDays += Number(day.total !== null);
      current.days++;
    } else {
      segments.push({ startDate: day.date, endDate: day.date, basis: day.basis, observedSubtotal: day.observedSubtotal,
        total: day.total, eligibleCount: day.eligibleCount, measuredCount: day.measuredCount,
        completeDays: Number(day.total !== null), days: 1 });
    }
  }
  return segments;
}

export function createExerciseLoadReport(config?: SyntheticConfig) {
  const synthetic = config?.integration.mode === "synthetic" ? config : undefined;
  const integration = createExerciseLoadIntegration(synthetic?.integration);
  const policies = (synthetic?.policies ?? []).map(p => ({ ...p, basis: { ...p.basis } }))
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  if (new Set(policies.map(p => p.version)).size !== policies.length ||
      policies.some((p, i) => !p.version || !isPerformanceDate(p.effectiveFrom) || !p.basis.definition ||
        !(p.basis.source === "garmin" || (p.basis.source === "training-web" && p.basis.definition === "banister-v2")) ||
        p.effectiveFrom === policies[i - 1]?.effectiveFrom) ||
      (synthetic && (!Number.isSafeInteger(synthetic.maxAgeMs) || synthetic.maxAgeMs < 0))) {
    throw new TypeError("Invalid synthetic Exercise Load policy");
  }

  return async (input: LoadRequest): Promise<ExerciseLoadReport> => {
    if (synthetic && input.timeZone !== synthetic.timeZone) throw new TypeError("Exercise Load policy uses a fixed reporting time zone");
    const asOfDate = performanceLocalDate(input.asOf, input.timeZone);
    const cutoff = Date.parse(input.asOf);
    if (!input.ownerUid || !isPerformanceDate(input.startDate) || !isPerformanceDate(input.endDate) ||
        input.startDate > input.endDate || input.endDate > asOfDate) throw new TypeError("Invalid Exercise Load report window");

    const workoutsByDate = new Map<string, HealthWorkout[]>();
    const seen = new Set<string>();
    for (const workout of input.workouts) {
      if (workout.publicationStatus === "withdrawn") continue;
      const date = performanceLocalDate(workout.startDate.toISOString(), input.timeZone);
      if (date < input.startDate || date > input.endDate) continue;
      if (!workout.workoutId || seen.has(workout.workoutId)) throw new TypeError("Expected one effective row per workout");
      seen.add(workout.workoutId);
      const endedAt = workout.endDate.getTime();
      if (!Number.isFinite(endedAt) || endedAt < workout.startDate.getTime()) throw new TypeError("Invalid workout time bounds");
      if (endedAt > cutoff) continue;
      const day = workoutsByDate.get(date) ?? [];
      day.push(workout);
      workoutsByDate.set(date, day);
    }

    const days: LoadDay[] = [];
    let policyIndex = -1;
    for (let date = input.startDate; ; date = shiftPerformanceDate(date, 1)) {
      while (policies[policyIndex + 1]?.effectiveFrom <= date) policyIndex++;
      const policy = policies[policyIndex];
      const basis = policy?.basis ?? legacyBasis;
      const activities: LoadActivity[] = [];
      let eligibleCount = 0;
      let measuredCount = 0;
      let observedSubtotal: number | null = null;
      const workouts = workoutsByDate.get(date) ?? [];
      for (const workout of input.scope === "runs" ? selectRuns(workouts) : workouts) {
        const legacyLoad = resolveDisplayLoad(workout, input.maxHr, input.restingHr);
        const entry = workout.entrySource === "manual" ? "manual" : "workout";
        let primary: LoadActivity["primary"];
        if (basis.source === "training-web") {
          primary = legacyLoad === null ? { state: "missing", value: null } : { state: "measured", value: legacyLoad };
        } else if (entry === "manual") {
          primary = { state: "manual", value: null };
        } else {
          const identity = publishedDetailIdentity(workout);
          if (!identity) {
            primary = { state: "no-garmin-basis", value: null };
          } else {
            const key = { ownerUid: input.ownerUid, workoutId: workout.workoutId, definition: basis.definition };
            const observation = await integration.read(key, identity, input.asOf, synthetic?.maxAgeMs);
            if (observation.state === "measured" && observation.evidence.measurement.state === "measured") {
              primary = Date.parse(observation.evidence.observedAt) < workout.endDate.getTime()
                ? { state: "before-workout-end", value: null, observation }
                : { state: "measured", value: observation.evidence.measurement.value, observation };
            } else {
              primary = { state: observation.state, value: null, observation };
            }
          }
        }
        if (primary.state !== "manual") eligibleCount++;
        if (primary.value !== null) {
          measuredCount++;
          observedSubtotal = sumObserved(observedSubtotal, primary.value);
        }
        activities.push({ workoutId: workout.workoutId, kind: workout.isRunLike ? "run" : "other", entry, legacyLoad, primary });
      }
      const roster = input.completeRosterDates.has(date) ? "complete" : "incomplete";
      const total = roster === "complete" && measuredCount === eligibleCount ? observedSubtotal ?? 0 : null;
      days.push({ date, basis, policyVersion: policy?.version ?? null, roster, eligibleCount, measuredCount,
        observedSubtotal: total === 0 && eligibleCount === 0 ? 0 : observedSubtotal, total, activities });
      if (date === input.endDate) break;
    }

    const segments = comparableSegments(days);
    return {
      mode: synthetic ? "synthetic" : "legacy-only",
      ownerUid: input.ownerUid, scope: input.scope, asOf: input.asOf, timeZone: input.timeZone, days, segments,
      comparableTotal: segments.length === 1 ? segments[0].total : null,
    };
  };
}
