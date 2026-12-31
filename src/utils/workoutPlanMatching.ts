import type { HealthWorkout } from "@/types/healthWorkout";
import {
  type PlannedWorkoutEntry,
  type WorkoutPlan,
  isDurationOnlyEntry,
  WORKOUT_CATEGORY_HK_TYPES,
} from "@/types/plan";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";

const PILATES_ACTIVITY_TYPES = new Set([
  "yoga", "mindandbody", "mind_and_body", "pilates", "flexibility", "cooldown",
]);

type WorkoutPlanActivity = Pick<HealthWorkout, "workoutId" | "activityType" | "isRunLike" | "startDate">;

export function isPilatesActivity(workout: Pick<WorkoutPlanActivity, "activityType">): boolean {
  return PILATES_ACTIVITY_TYPES.has(workout.activityType.toLowerCase().trim());
}

export function isStrengthLikeActivity(workout: WorkoutPlanActivity): boolean {
  return !workout.isRunLike && !isPilatesActivity(workout);
}

function matchesEntry(entry: PlannedWorkoutEntry, workout: WorkoutPlanActivity): boolean {
  if (entry.category === "orangetheory") return !workout.isRunLike;
  if (entry.category) {
    return !workout.isRunLike && WORKOUT_CATEGORY_HK_TYPES[entry.category].some(
      (type) => type.toLowerCase() === workout.activityType.toLowerCase().trim()
    );
  }
  return isDurationOnlyEntry(entry)
    ? isPilatesActivity(workout)
    : isStrengthLikeActivity(workout);
}

function sessionDate(plan: WorkoutPlan, entry: PlannedWorkoutEntry): Date {
  const date = parseLocalDate(plan.startDate);
  date.setDate(date.getDate() + entry.weekIndex * 7 + entry.weekday - 1);
  return date;
}

export interface WorkoutPlanMatchAssignment<W extends WorkoutPlanActivity = HealthWorkout> {
  planId: string;
  entryId: string;
  workout: W;
}

/** Pure candidate assignment; the caller filters exclusions before calling. */
export function matchWorkoutPlanSessions<W extends WorkoutPlanActivity>(
  plans: WorkoutPlan[],
  workouts: W[],
  today: Date = new Date(),
): WorkoutPlanMatchAssignment<W>[] {
  const todayStart = new Date(today);
  todayStart.setHours(0, 0, 0, 0);
  // Reserve durable links across the whole snapshot before either pass.
  // Calendar also knows about unique exact legacy completions. Respect those
  // without persisting an inferred ID or claiming a manual timestamp by date.
  const unique = Array.from(new Map(workouts.map(w => [w.workoutId, w])).values());
  const reserved = resolveCalendarWorkoutAssociations(plans, unique).matchedWorkoutIds;
  const ambiguous = new Set<PlannedWorkoutEntry>();
  for (const plan of plans) {
    // Persistence addresses entries by ID within one plan. An ambiguous ID
    // would fan a single assignment out to multiple stored sessions.
    const seen = new Map<string, PlannedWorkoutEntry>();
    for (const week of plan.weeks) {
      for (const entry of week.entries) {
        if (entry.matchedWorkoutId) reserved.add(entry.matchedWorkoutId);
        const prior = seen.get(entry.id);
        if (prior) {
          ambiguous.add(prior);
          ambiguous.add(entry);
        }
        seen.set(entry.id, entry);
      }
    }
  }

  const byDate = new Map<string, W[]>();
  for (const workout of unique) {
    if (reserved.has(workout.workoutId)) continue;
    const key = toLocalIsoDate(workout.startDate);
    const bucket = byDate.get(key) ?? [];
    bucket.push(workout);
    byDate.set(key, bucket);
  }
  for (const bucket of byDate.values()) {
    bucket.sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  }

  const assignments: WorkoutPlanMatchAssignment<W>[] = [];
  for (const otfPass of [false, true]) {
    for (const plan of plans) {
      if (plan.status !== "active") continue;
      for (const week of plan.weeks) {
        for (const entry of week.entries) {
          if (entry.type !== "workout" || entry.completed === true || entry.matchedWorkoutId || ambiguous.has(entry)) continue;
          if ((entry.category === "orangetheory") !== otfPass) continue;
          const date = sessionDate(plan, entry);
          if (date > todayStart) continue;
          const candidates = byDate.get(toLocalIsoDate(date));
          const index = candidates?.findIndex((workout) => matchesEntry(entry, workout)) ?? -1;
          if (index < 0 || !candidates) continue;
          assignments.push({ planId: plan.id, entryId: entry.id, workout: candidates.splice(index, 1)[0] });
        }
      }
    }
  }
  return assignments;
}

export interface CalendarWorkoutAssociations<W extends WorkoutPlanActivity = HealthWorkout> {
  matchedWorkoutIds: Set<string>;
  matchedByEntryId: Map<string, W>;
  /** Includes resolved assignments overwritten by a duplicate entry ID. */
  recordingClaimCounts: Map<string, number>;
  unresolvedEntryIds: Set<string>;
}

/** Read-only association: legacy completions require exact, unique evidence. */
export function resolveCalendarWorkoutAssociations<W extends WorkoutPlanActivity>(
  plans: WorkoutPlan[],
  workouts: W[],
): CalendarWorkoutAssociations<W> {
  const matchedWorkoutIds = new Set<string>();
  const matchedByEntryId = new Map<string, W>();
  const recordingClaimCounts = new Map<string, number>();
  const unresolvedEntryIds = new Set<string>();
  const effectiveWorkouts = workouts.filter((workout) => !workout.isRunLike);
  const byId = new Map(effectiveWorkouts.map((workout) => [workout.workoutId, workout]));
  const legacy: { plan: WorkoutPlan; entry: PlannedWorkoutEntry }[] = [];

  function recordAssociation(entryId: string, workout: W) {
    const id = workout.workoutId;
    matchedWorkoutIds.add(id);
    matchedByEntryId.set(entryId, workout);
    recordingClaimCounts.set(id, (recordingClaimCounts.get(id) ?? 0) + 1);
  }

  for (const plan of plans) {
    if (plan.status !== "active") continue;
    for (const week of plan.weeks) {
      for (const entry of week.entries) {
        if (entry.type !== "workout" || entry.completed !== true) continue;
        if (entry.matchedWorkoutId) {
          const workout = byId.get(entry.matchedWorkoutId);
          if (workout) {
            recordAssociation(entry.id, workout);
          } else {
            unresolvedEntryIds.add(entry.id);
          }
        } else {
          legacy.push({ plan, entry });
        }
      }
    }
  }

  const candidates = new Map<PlannedWorkoutEntry, W[]>();
  const claims = new Map<string, number>();
  for (const { plan, entry } of legacy) {
    if (!entry.completedAt) {
      unresolvedEntryIds.add(entry.id);
      continue;
    }
    const completedDate = new Date(entry.completedAt);
    if (Number.isNaN(completedDate.getTime())) {
      unresolvedEntryIds.add(entry.id);
      continue;
    }
    const eligible = effectiveWorkouts.filter((workout) =>
      !matchedWorkoutIds.has(workout.workoutId) &&
      toLocalIsoDate(workout.startDate) === toLocalIsoDate(sessionDate(plan, entry)) &&
      matchesEntry(entry, workout) &&
      workout.startDate.toISOString() === entry.completedAt
    );
    candidates.set(entry, eligible);
    for (const workout of eligible) {
      claims.set(workout.workoutId, (claims.get(workout.workoutId) ?? 0) + 1);
    }
  }
  for (const { entry } of legacy) {
    const eligible = candidates.get(entry) ?? [];
    if (eligible.length === 1 && claims.get(eligible[0].workoutId) === 1) {
      recordAssociation(entry.id, eligible[0]);
    } else {
      unresolvedEntryIds.add(entry.id);
    }
  }
  return { matchedWorkoutIds, matchedByEntryId, recordingClaimCounts, unresolvedEntryIds };
}
