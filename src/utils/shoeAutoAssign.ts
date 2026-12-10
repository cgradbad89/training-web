import { workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningShoe, RuleShoeAssignments, ShoeAutoAssignRule } from "@/types/shoe";
import type { WorkoutOverride } from "@/types/workoutOverride";

export const LEGACY_SHOE_RULE_TIME_ZONE = "America/New_York";

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

export function validateShoeRule(rule: ShoeAutoAssignRule) {
  const { startDate, endDate, minDistance, maxDistance } = rule;
  if ([startDate, endDate].some((date) => date != null && !validDate(date))) {
    throw new Error("Enter valid calendar dates.");
  }
  if (startDate && endDate && startDate > endDate) {
    throw new Error("Start date must be on or before the end date.");
  }
  if ([minDistance, maxDistance].some((miles) => miles != null && (!Number.isFinite(miles) || miles < 0))) {
    throw new Error("Enter valid, nonnegative distances.");
  }
  if (minDistance != null && maxDistance != null && minDistance > maxDistance) {
    throw new Error("Min distance must be at or below max distance.");
  }
  dateFormatter(rule.timeZone ?? LEGACY_SHOE_RULE_TIME_ZONE);
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(timeZone: string) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function ruleSpecificity(rule: ShoeAutoAssignRule): number {
  let score = 0;
  if (rule.scope !== "any") score += 10;
  if (rule.minDistance != null) score += 5;
  if (rule.maxDistance != null) score += 5;
  if (rule.startDate != null) score += 3;
  if (rule.endDate != null) score += 3;
  return score;
}

export function ruleMatchesRun(rule: ShoeAutoAssignRule, run: HealthWorkout): boolean {
  if (!run.isRunLike) return false;
  const isTreadmill = run.displayType.toLowerCase().includes("treadmill");
  if (rule.scope === "treadmill" && !isTreadmill) return false;
  if (rule.scope === "outdoor" && isTreadmill) return false;

  const miles = run.distanceMiles ?? 0;
  if (!Number.isFinite(miles) || miles < 0) return false;
  if (rule.minDistance != null && miles < rule.minDistance) return false;
  if (rule.maxDistance != null && miles > rule.maxDistance) return false;

  const start = new Date(run.startDate);
  if (!Number.isFinite(start.getTime())) return false;
  if (rule.startDate || rule.endDate) {
    try {
      const parts = dateFormatter(rule.timeZone ?? LEGACY_SHOE_RULE_TIME_ZONE).formatToParts(start);
      const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
      const day = `${values.year.padStart(4, "0")}-${values.month}-${values.day}`;
      if (rule.startDate && day < rule.startDate) return false;
      if (rule.endDate && day > rule.endDate) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export interface ShoeRuleKey {
  shoeId: string;
  ruleId: string;
}

export function belongsToShoeRule(assignment: ShoeRuleKey | undefined, key: ShoeRuleKey): boolean {
  return assignment?.shoeId === key.shoeId && assignment.ruleId === key.ruleId;
}

export function resolvePersistedShoeAssignments(
  automatic: RuleShoeAssignments,
  manual: Record<string, string | null>,
): Record<string, string | null> {
  return {
    ...Object.fromEntries(Object.entries(automatic).map(([id, entry]) => [id, entry.shoeId])),
    ...manual,
  };
}

export interface ShoeAssignmentConflict {
  workoutId: string;
  date: Date;
  distanceMiles: number;
  shoeId: string | null;
  source: "manual" | "automatic" | "precedence";
}

export function planShoeAssignments(
  workouts: HealthWorkout[],
  shoes: RunningShoe[],
  manual: Record<string, string | null>,
  automatic: RuleShoeAssignments,
  options: {
    retroactive?: ShoeRuleKey;
    overrides?: Record<string, WorkoutOverride>;
    removedAt?: Record<string, string>;
  } = {},
) {
  const rules = shoes.flatMap((shoe) => (shoe.autoAssignRules ?? [])
    .filter((rule) => rule.isEnabled)
    .map((rule) => ({ rule, shoeId: shoe.id, ruleId: rule.id })))
    .sort((a, b) => ruleSpecificity(b.rule) - ruleSpecificity(a.rule));
  const additions: RuleShoeAssignments = {};
  const conflicts: ShoeAssignmentConflict[] = [];
  const target = options.retroactive;
  const targetRule = target && rules.find((rule) => belongsToShoeRule(rule, target));

  for (const run of workouts) {
    if (target && (!targetRule || !ruleMatchesRun(targetRule.rule, run))) continue;
    const id = run.workoutId;
    const existing = automatic[id];
    if (Object.hasOwn(manual, id) || existing) {
      if (target) {
        const isManual = Object.hasOwn(manual, id);
        const shoeId = isManual ? manual[id] : existing.shoeId;
        if (shoeId !== target.shoeId) {
          conflicts.push({ workoutId: id, date: run.startDate, distanceMiles: run.distanceMiles, shoeId, source: isManual ? "manual" : "automatic" });
        }
      }
      continue;
    }
    const processedAt = Math.max(
      (workoutPublicationBasis(run) === undefined ? run.syncedAt : run.startDate)?.getTime() || 0,
      Date.parse(options.overrides?.[id]?.updatedAt ?? "") || 0,
    );
    if (!target && processedAt <= Date.parse(options.removedAt?.[id] ?? "")) continue;
    const winner = rules.find(({ rule, shoeId, ruleId }) =>
      ((!rule.assignFrom || processedAt >= Date.parse(rule.assignFrom)) ||
        (target && belongsToShoeRule({ shoeId, ruleId }, target))) && ruleMatchesRun(rule, run),
    );
    if (!winner) continue;
    if (target && !belongsToShoeRule(winner, target)) {
      conflicts.push({ workoutId: id, date: run.startDate, distanceMiles: run.distanceMiles, shoeId: winner.shoeId, source: "precedence" });
      continue;
    }
    additions[id] = { shoeId: winner.shoeId, ruleId: winner.ruleId };
  }
  return { additions, conflicts };
}
