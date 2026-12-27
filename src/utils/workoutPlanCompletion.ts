import type { WorkoutPlan } from "@/types/plan";

/**
 * Marks one planned session complete and leaves everything else as it was.
 * Returns null when the week, or a "workout" entry with that id, is not there.
 * Clears `matchedWorkoutId` because the completion is now a manual one.
 */
export function applySessionCompletion(
  plan: WorkoutPlan,
  weekIndex: number,
  sessionId: string,
  completedAt: string
): WorkoutPlan | null {
  const isTarget = (entry: WorkoutPlan["weeks"][number]["entries"][number]) =>
    entry.id === sessionId && entry.type === "workout";
  const target = plan.weeks[weekIndex]?.entries.find(isTarget);
  if (!target) return null;
  if (target.completed) return plan;
  return {
    ...plan,
    weeks: plan.weeks.map((week, index) =>
      index !== weekIndex
        ? week
        : {
            ...week,
            entries: week.entries.map((entry) =>
              isTarget(entry)
                ? { ...entry, completed: true, completedAt, matchedWorkoutId: undefined }
                : entry
            ),
          }
    ),
  };
}
