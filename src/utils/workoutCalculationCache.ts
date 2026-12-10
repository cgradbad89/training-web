import { zonedDateKey } from "@/lib/hubWeek";
import type { WorkoutSourceFields } from "@/types/healthWorkout";
import { workoutPublicationBasis } from "./workoutAnalysisRevision";

export type WorkoutCalculationInputs = Readonly<{
  workout: WorkoutSourceFields & { workoutId: string };
  algorithm: string;
  source?: string;
  overrides?: string;
  settings?: string;
  membership?: string;
  coverage?: string;
}>;

export function workoutCalculationBasis(input: WorkoutCalculationInputs): string | undefined {
  const basis = workoutPublicationBasis(input.workout);
  if (basis === undefined || input.workout.publicationStatus === "withdrawn") return;
  return JSON.stringify([
    basis, input.algorithm, input.source, input.overrides, input.settings, input.membership, input.coverage,
  ]);
}

export type RevisionedCalculation<T> = { basis: string; value: T };

/** Compare on reads and again inside the adapter's atomic commit. A delayed
 * calculation never overwrites a newer result or revives withdrawn membership. */
export function currentWorkoutCalculation<T>(
  result: RevisionedCalculation<T> | undefined, current: WorkoutCalculationInputs,
): RevisionedCalculation<T> | undefined {
  const basis = workoutCalculationBasis(current);
  if (basis !== undefined && basis === result?.basis) return result;
}

export interface WorkoutCalculationStore<T> {
  // The synthetic or future host adapter checks the actual inputs and stores
  // the calculated value in one transaction. An absent/withdrawn row refuses.
  commitIfCurrent(workoutId: string, calculation: RevisionedCalculation<T>): Promise<boolean>;
}

export async function calculateAtWorkoutRevision<T>(
  input: WorkoutCalculationInputs,
  calculate: () => Promise<T>,
  store: WorkoutCalculationStore<T>,
): Promise<RevisionedCalculation<T> | undefined> {
  const basis = workoutCalculationBasis(input);
  if (basis === undefined) return;
  const calculation = { basis, value: await calculate() };
  if (await store.commitIfCurrent(input.workout.workoutId, calculation)) return calculation;
}

/** Both dates enter membership/aggregate invalidation when an activity moves.
 * EWMA load depends on every later day from the earliest changed observation. */
export function workoutAnalysisWindows(before: Date | null, after: Date | null, timeZone: string) {
  const dates = [...new Set([before, after].flatMap(date => date ? [zonedDateKey(date, timeZone)] : []))].sort();
  return { dates, loadFrom: dates[0] ?? null };
}
