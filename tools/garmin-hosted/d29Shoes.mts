import { isDeepStrictEqual } from "node:util";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import type { RunningShoe, ShoeAutoAssignRule } from "../../src/types/shoe";
import { applyOverride, type WorkoutOverride } from "../../src/types/workoutOverride";
import { isHiddenCopy, type RemovedRun } from "../../src/utils/appleRunReplacement";
import { garminParentWorkout } from "../../src/utils/garminWorkout";
import { belongsToShoeRule, planShoeAssignments, validateShoeRule } from "../../src/utils/shoeAutoAssign";

type Fields = Record<string, unknown>;
type Reviewed = RemovedRun & { sourceRule?: ShoeAutoAssignRule };

export function shoeSelection(id: string, manual: Record<string, unknown>, automatic: Record<string, unknown>) {
  const selection = manual[id];
  const { assignments = {}, removedAt = {} } = automatic;
  requireR1(assignments && removedAt && Object.getPrototypeOf(assignments) === Object.prototype &&
    Object.getPrototypeOf(removedAt) === Object.prototype);
  const auto = Object.hasOwn(assignments, id)
    ? (assignments as Record<string, NonNullable<RemovedRun["automaticShoe"]>>)[id] : null;
  const removed = Object.hasOwn(removedAt, id) ? (removedAt as Record<string, string>)[id] : null;
  requireR1((!Object.hasOwn(manual, id) || selection === null || (typeof selection === "string" && selection)) &&
    (!Object.hasOwn(assignments, id) || (auto && typeof auto.shoeId === "string" && auto.shoeId &&
      typeof auto.ruleId === "string" && auto.ruleId)) &&
    (!Object.hasOwn(removedAt, id) || (typeof removed === "string" && Number.isFinite(Date.parse(removed)))));
  return { manualShoe: { present: Object.hasOwn(manual, id), shoeId: typeof selection === "string" ? selection : null },
    automaticShoe: auto, automaticRemovedAt: removed };
}

function decision(run: RemovedRun) {
  const { manualShoe, automaticShoe, automaticRemovedAt } = run;
  return { manualShoe, automaticShoe: manualShoe.present ? null : automaticShoe,
    automaticRemovedAt: automaticRemovedAt ?? null };
}

// The same visible-first policy as planLinks, with provenance and removal
// intent compared as well as the effective shoe.
export function checkDecisions(primary: RemovedRun, runs: RemovedRun[]) {
  const expected = decision(primary);
  // selectEffectiveWorkouts omits excluded runs before rule evaluation.
  requireR1(!isHiddenCopy(primary) || !expected.automaticShoe);
  for (const run of runs) {
    if (isHiddenCopy(run) && !isHiddenCopy(primary)) continue;
    requireR1(!(run.automaticShoe && run.automaticRemovedAt) && isDeepStrictEqual(decision(run), expected));
  }
}

export function sourceRule(run: RemovedRun, shoes: RunningShoe[]) {
  const key = decision(run).automaticShoe;
  if (!key) return {};
  const shoe = shoes.find(s => s.id === key.shoeId);
  const rules = shoe?.autoAssignRules?.filter(r => r.id === key.ruleId);
  requireR1(shoe?.isRetired === false && rules?.length === 1);
  const [rule] = rules;
  requireR1(rule.shoeId === key.shoeId && rule.isEnabled === true && ["any", "outdoor", "treadmill"].includes(rule.scope));
  validateShoeRule(rule);
  return { sourceRule: rule };
}

const empty = (s: ReturnType<typeof shoeSelection>) => !s.manualShoe.present && !s.automaticShoe && !s.automaticRemovedAt;

export function moveShoe(runs: Reviewed[], target: string, parent: Fields, edit: Fields | undefined,
  shoes: RunningShoe[], manual: Fields, auto: Fields) {
  const [primary] = runs;
  checkDecisions(primary, runs);
  const expected = decision(primary);
  const { manualShoe, automaticShoe, automaticRemovedAt } = expected;
  const run = garminParentWorkout(target, parent);
  const original = primary.override?.publicationStatus === "withdrawn" ? null : primary.override;
  const existing = edit?.publicationStatus === "withdrawn" ? null : edit;
  requireR1(!existing || ((!existing.isExcluded || (original?.isExcluded &&
    (existing.excludedReason ?? null) === (original.excludedReason ?? null))) &&
    (existing.runTypeOverride == null || existing.runTypeOverride === original?.runTypeOverride) &&
    existing.distanceMilesOverride == null && existing.durationSecondsOverride == null));
  if (automaticShoe) {
    const rule = sourceRule(primary, shoes).sourceRule;
    requireR1(rule && isDeepStrictEqual(rule, primary.sourceRule));
    const effective = applyOverride(run, { runTypeOverride: original?.runTypeOverride } as WorkoutOverride);
    requireR1((rule.minDistance == null && rule.maxDistance == null) || (effective.distanceMiles ?? 0) > 0);
    const { additions } = planShoeAssignments([effective], shoes, {}, {}, {
      overrides: existing ? { [target]: existing as unknown as WorkoutOverride } : {},
    });
    requireR1(belongsToShoeRule(additions[target], automaticShoe));
  }

  const destination = shoeSelection(target, manual, auto);
  const sources = runs.map(r => shoeSelection(r.workoutId, manual, auto));
  if (sources.every(empty)) {
    requireR1(isDeepStrictEqual(destination, expected));
    return;
  }
  requireR1(empty(destination) || isDeepStrictEqual(destination, expected));
  const next = { ...manual };
  const assignments = { ...auto.assignments as Fields }, removedAt = { ...auto.removedAt as Fields };
  for (const [index, r] of runs.entries()) {
    requireR1(isDeepStrictEqual(sources[index], { manualShoe: r.manualShoe,
      automaticShoe: r.automaticShoe, automaticRemovedAt: r.automaticRemovedAt ?? null }));
    delete next[r.workoutId];
    delete assignments[r.workoutId];
    delete removedAt[r.workoutId];
  }
  if (manualShoe.present) next[target] = manualShoe.shoeId;
  if (automaticShoe) assignments[target] = automaticShoe;
  if (automaticRemovedAt) removedAt[target] = automaticRemovedAt;
  return { manual: runs.some(r => r.manualShoe.present) ? next : null,
    auto: runs.some(r => r.automaticShoe || r.automaticRemovedAt) ? { ...auto, assignments, removedAt } : null };
}
