import type { RunningPlan, WorkoutPlan, WorkoutCategory } from "@/types/plan";
import {
  matchPlanToActual,
  statusForRunEntry,
  isPlanEntryCompleted,
  type RunEntryStatus,
} from "@/utils/planMatching";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { plannedSessionsForPlan } from "@/utils/plannedSessions";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { resolveCalendarWorkoutAssociations } from "@/utils/workoutPlanMatching";

export interface PlannedCalendarEventBase {
  date: Date;
  entryId: string;
  planId: string;
  planName: string;
  weekIndex: number;
  dayIndex: number;
  weekday: number;
  sessionIndex: number;
  label: string;
  completed: boolean;
  isRestDay: false;
}

export interface PlannedRunningCalendarEvent extends PlannedCalendarEventBase {
  kind: "planned-running";
  planType: "running";
  distanceMiles?: number;
  status: RunEntryStatus;
  activity: HealthWorkout | null;
}

export interface PlannedWorkoutCalendarEvent extends PlannedCalendarEventBase {
  kind: "planned-workout";
  planType: "workout";
  category?: WorkoutCategory;
  activity?: HealthWorkout;
}

export interface ActualRunCalendarEvent {
  kind: "actual-run";
  date: Date;
  label: string;
  activity: HealthWorkout;
  distanceMiles?: number;
}

export interface ActualWorkoutCalendarEvent {
  kind: "actual-workout";
  date: Date;
  label: string;
  activity: HealthWorkout;
}

export type CalendarEvent =
  | PlannedRunningCalendarEvent
  | PlannedWorkoutCalendarEvent
  | ActualRunCalendarEvent
  | ActualWorkoutCalendarEvent;

export interface BuildCalendarEventsOptions {
  includeActualOnly?: boolean;
  includeWorkoutRecordings?: boolean;
  /** Display window for a week view. Plan matching still uses the full input. */
  actualWeek?: { start: Date; end: Date };
}

/** Planned events retain plan/entry order. Actual-only events follow in local-time order. */
export function buildCalendarEvents(
  plans: (RunningPlan | WorkoutPlan)[],
  actualWorkouts: HealthWorkout[] = [],
  overrides?: Record<string, WorkoutOverride>,
  options: BuildCalendarEventsOptions = {},
): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  const matchedRunIds = new Set<string>();
  const activeWorkoutPlans: WorkoutPlan[] = [];
  const { actualWeek } = options;
  const inActualWeek = (date: Date) => !actualWeek || (date >= actualWeek.start && date <= actualWeek.end);

  for (const plan of plans) {
    if (plan.status !== "active") continue;
    if (plan.planType === "workout") {
      activeWorkoutPlans.push(plan);
      for (const session of plannedSessionsForPlan(plan)) {
        events.push({
          kind: "planned-workout",
          date: session.date,
          entryId: session.entryId, planId: session.planId, planName: session.planName,
          planType: "workout", weekIndex: session.weekIndex, dayIndex: session.dayIndex,
          weekday: session.weekday, sessionIndex: session.sessionIndex,
          label: session.label, category: session.category,
          completed: session.completed, isRestDay: false,
        });
      }
    } else {
      const matchMap = matchPlanToActual(plan, actualWorkouts, overrides);
      if (!actualWeek) {
        for (const match of matchMap.values()) {
          if (match?.activity.workoutId) matchedRunIds.add(match.activity.workoutId);
        }
      }
      for (const session of plannedSessionsForPlan(plan)) {
        const match = matchMap.get(session.entryId) ?? null;
        const status = statusForRunEntry(plan, session.entry, matchMap);
        if (actualWeek && inActualWeek(session.date) && match) matchedRunIds.add(match.activity.workoutId);
        events.push({
          kind: "planned-running",
          date: session.date,
          entryId: session.entryId, planId: session.planId, planName: session.planName,
          planType: "running", weekIndex: session.weekIndex, dayIndex: session.dayIndex,
          weekday: session.weekday, sessionIndex: session.sessionIndex,
          label: session.label,
          distanceMiles: session.distanceMiles,
          completed: isPlanEntryCompleted(status), isRestDay: false,
          status, activity: match?.activity ?? null,
        });
      }
    }
  }

  if (!options.includeActualOnly) return events;

  const workoutAssociations = resolveCalendarWorkoutAssociations(activeWorkoutPlans, actualWorkouts);
  let plannedEvents = events;
  let matchedWorkoutIds = workoutAssociations.matchedWorkoutIds;
  if (options.includeWorkoutRecordings) {
    const entryCounts = new Map<string, number>();
    for (const event of events) {
      if (event.kind === "planned-workout") {
        entryCounts.set(event.entryId, (entryCounts.get(event.entryId) ?? 0) + 1);
      }
    }

    // Only hide an actual row when one visible session has its recording link.
    // Count across the full plan input before checking the selected week.
    matchedWorkoutIds = new Set<string>();
    plannedEvents = events.map((event) => {
      if (event.kind !== "planned-workout" || !event.completed || entryCounts.get(event.entryId) !== 1) return event;
      const activity = workoutAssociations.matchedByEntryId.get(event.entryId);
      if (!activity || workoutAssociations.recordingClaimCounts.get(activity.workoutId) !== 1) return event;
      if (inActualWeek(event.date)) matchedWorkoutIds.add(activity.workoutId);
      return { ...event, activity };
    });
  } else if (actualWeek) {
    matchedWorkoutIds = new Set(events.flatMap((event) => {
      if (event.kind !== "planned-workout" || !inActualWeek(event.date)) return [];
      const workout = workoutAssociations.matchedByEntryId.get(event.entryId);
      return workout ? [workout.workoutId] : [];
    }));
  }
  const emitted = new Set<string>();
  const actualEvents: (ActualRunCalendarEvent | ActualWorkoutCalendarEvent)[] = [];
  for (const workout of actualWorkouts) {
    if (!inActualWeek(workout.startDate) || emitted.has(workout.workoutId)) continue;
    emitted.add(workout.workoutId);
    if (workout.isRunLike) {
      if (matchedRunIds.has(workout.workoutId)) continue;
      actualEvents.push({
        kind: "actual-run", date: workout.startDate, activity: workout,
        label: resolveActivityTitle({
          customTitle: workout.customTitle,
          activityType: workout.displayType,
          distanceMiles: workout.distanceMiles,
        }),
        distanceMiles: workout.distanceMiles,
      });
    } else {
      if (matchedWorkoutIds.has(workout.workoutId)) continue;
      actualEvents.push({
        kind: "actual-workout", date: workout.startDate, activity: workout,
        label: resolveActivityTitle({
          customTitle: workout.customTitle,
          activityType: workout.displayType,
          rawActivityType: workout.activityType,
          distanceMiles: workout.distanceMiles,
        }),
      });
    }
  }
  actualEvents.sort((a, b) => {
    return a.date.getTime() - b.date.getTime() ||
      a.activity.workoutId.localeCompare(b.activity.workoutId);
  });
  return [...plannedEvents, ...actualEvents];
}
