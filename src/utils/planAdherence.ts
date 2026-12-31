/**
 * Pure plan-adherence aggregation for running plans.
 *
 * This is the SINGLE SOURCE for both:
 *   - Plan Insights (passes `throughDate = getWeekStart(now)` to reproduce its
 *     historical "elapsed weeks only" behavior), and
 *   - the plan-completion summary (omits `throughDate` to compute over the
 *     plan's FULL span).
 *
 * Mileage follows the scheduled week of a match. Unmatched mileage,
 * training load and pace use local recording dates.
 */

import { type RunningPlan } from "@/types/plan";
import { type HealthWorkout } from "@/types/healthWorkout";
import {
  matchPlanToActual,
  planWeekIndexFor,
  type PlanMatch,
  statusForRunEntry,
  isPlanEntryCompleted,
} from "@/utils/planMatching";
import { resolveDisplayLoad, DEFAULT_RESTING_HR } from "@/utils/trainingLoad";
import { parseLocalDate } from "@/utils/dates";

export interface WeekAdherence {
  weekNumber: number; // 1-based
  label: string; // e.g. "W1"
  plannedMiles: number;
  actualMiles: number;
  runLoad: number;
  plannedRuns: number;
  completedRuns: number;
  /** Per-week weighted avg pace (total duration ÷ total miles); null if no runs. */
  avgPaceSecPerMile: number | null;
}

export interface PlanAdherenceResult {
  /** Withhold totals if a recording or session lacks a unique assignment. */
  ambiguousMembership?: true;
  weeks: WeekAdherence[];
  totalPlannedMiles: number;
  totalActualMiles: number;
  totalPlannedRuns: number;
  totalCompletedRuns: number;
  weeksHitTarget: number;
  /** Weighted avg pace across the whole included span; null if no runs. */
  overallAvgPaceSecPerMile: number | null;
}

const WEEKLY_MILEAGE_TARGET_RATIO = 0.85;

/**
 * Canonical weekly mileage-target rule shared by every adherence consumer.
 * This aggregate is intentionally independent from per-entry completion.
 */
export function weekHitsMileageTarget(
  actualMiles: number,
  plannedMiles: number
): boolean {
  return plannedMiles > 0 && actualMiles >= plannedMiles * WEEKLY_MILEAGE_TARGET_RATIO;
}

/** One assignment across all weeks, including weeks beyond a report cutoff.
 * Inputs are the effective recordings (corrections applied, exclusions removed). */
export function planMileageCredits(
  plan: RunningPlan,
  workouts: HealthWorkout[],
  matches: ReadonlyMap<string, PlanMatch | null>,
) {
  const weeks = plan.weeks.map((): HealthWorkout[] => []);
  const assigned = new Set<string>();
  const entryIds = new Set<string>();
  const conflicts = new Set<string>();
  let ambiguous = false;
  for (const [index, week] of plan.weeks.entries()) {
    if (week.weekNumber !== index + 1) ambiguous = true;
    for (const entry of week.entries) {
      if (entryIds.has(entry.id) || entry.weekIndex !== index) conflicts.add(entry.id);
      entryIds.add(entry.id);
    }
  }

  // Reserve even an ambiguous match, so it cannot leak into bonus mileage.
  for (const [index, week] of plan.weeks.entries()) {
    for (const entry of week.entries) {
      if (entry.runType === "rest") continue;
      const run = matches.get(entry.id)?.activity;
      if (!run) continue;
      if (!conflicts.has(entry.id) && !assigned.has(run.workoutId)) weeks[index].push(run);
      assigned.add(run.workoutId);
    }
  }

  const seen = new Set<string>();
  for (const run of workouts) {
    if (!run.isRunLike) continue;
    if (seen.has(run.workoutId)) {
      ambiguous = true;
      continue;
    }
    seen.add(run.workoutId);
    if (assigned.has(run.workoutId)) continue;
    const index = planWeekIndexFor(plan.startDate, run.startDate);
    weeks[index]?.push(run);
  }
  return { weeks, conflicts, ambiguous: ambiguous || conflicts.size > 0 };
}

interface BuildOpts {
  maxHr: number;
  restingHr?: number;
  /** When set, include only weeks whose start is on/before this date (the Plan
   *  Insights "elapsed weeks" cutoff). When omitted, include ALL plan weeks. */
  throughDate?: Date;
}

export function buildPlanAdherence(
  plan: RunningPlan,
  runs: HealthWorkout[],
  opts: BuildOpts
): PlanAdherenceResult {
  const { maxHr, throughDate } = opts;
  // resolveDisplayLoad needs a concrete resting HR; default matches the app.
  const restingHr = opts.restingHr ?? DEFAULT_RESTING_HR;

  // Plan start as LOCAL midnight (invariant #12) via the canonical
  // `parseLocalDate` — the same helper `planActualTable.ts` and
  // `planMatching.ts`'s `planWeekIndexFor` already use. NOT `new Date(...)`,
  // which parses a date-only string as UTC midnight: west of UTC that lands
  // on the SUNDAY EVENING before the plan's Monday, which shifted every
  // per-week window below off the Mon–Sun calendar (see PRD §6 #43).
  const planStart = parseLocalDate(plan.startDate);

  // ±1-day matching engine — applied once across the whole plan.
  const matchMap = matchPlanToActual(plan, runs);
  const credits = planMileageCredits(plan, runs, matchMap);

  const weeks: WeekAdherence[] = [];
  let overallDuration = 0;
  let overallMiles = 0;

  plan.weeks.forEach((week, idx) => {
    // Optional elapsed-week cutoff (preserves Plan Insights behavior).
    if (throughDate) {
      const wsFilter = new Date(planStart);
      wsFilter.setDate(wsFilter.getDate() + idx * 7);
      if (!(wsFilter <= throughDate)) return;
    }

    const runEntries = week.entries.filter((e) => e.runType !== "rest");
    const plannedMiles = runEntries.reduce((s, e) => s + e.distanceMiles, 0);
    const plannedRuns = runEntries.length;

    const actualMiles = credits.weeks[idx].reduce((sum, run) => sum + run.distanceMiles, 0);
    const completedRuns = runEntries.filter(entry =>
      !credits.conflicts.has(entry.id) &&
      isPlanEntryCompleted(statusForRunEntry(plan, entry, matchMap))
    ).length;

    // Week date range (Mon 00:00 → Sun 23:59:59.999 LOCAL), via weekNumber as
    // the page did. `setDate` on a local-midnight date keeps the wall-clock
    // time across a DST transition, so mid-plan weeks stay Monday-aligned.
    const ws = new Date(planStart);
    ws.setDate(ws.getDate() + (week.weekNumber - 1) * 7);
    const we = new Date(ws);
    we.setDate(ws.getDate() + 6);
    we.setHours(23, 59, 59, 999);

    // Per-week run load — every run in range, null-HR runs excluded.
    // Per-week pace — weighted (Σ duration ÷ Σ miles) over the same set.
    let runLoad = 0;
    let weekDuration = 0;
    let weekMiles = 0;
    for (const r of runs) {
      if (!r.isRunLike) continue;
      if (r.startDate < ws || r.startDate > we) continue;
      const score = resolveDisplayLoad(r, maxHr, restingHr);
      if (score != null) runLoad += score;
      if (r.distanceMiles > 0 && isFinite(r.durationSeconds) && r.durationSeconds > 0) {
        weekDuration += r.durationSeconds;
        weekMiles += r.distanceMiles;
      }
    }
    overallDuration += weekDuration;
    overallMiles += weekMiles;

    weeks.push({
      weekNumber: week.weekNumber,
      label: `W${week.weekNumber}`,
      plannedMiles,
      actualMiles,
      runLoad,
      plannedRuns,
      completedRuns,
      avgPaceSecPerMile: weekMiles > 0 ? weekDuration / weekMiles : null,
    });
  });

  const totalPlannedMiles = weeks.reduce((s, w) => s + w.plannedMiles, 0);
  const totalActualMiles = weeks.reduce((s, w) => s + w.actualMiles, 0);
  const totalPlannedRuns = weeks.reduce((s, w) => s + w.plannedRuns, 0);
  const totalCompletedRuns = weeks.reduce((s, w) => s + w.completedRuns, 0);
  const weeksHitTarget = weeks.filter((w) =>
    weekHitsMileageTarget(w.actualMiles, w.plannedMiles)
  ).length;

  return {
    ...(credits.ambiguous && { ambiguousMembership: true as const }),
    weeks,
    totalPlannedMiles,
    totalActualMiles,
    totalPlannedRuns,
    totalCompletedRuns,
    weeksHitTarget,
    overallAvgPaceSecPerMile: overallMiles > 0 ? overallDuration / overallMiles : null,
  };
}
