import type { ActivityReportPosition } from "./activityReportReturn";
import type { HealthWorkout } from "@/types/healthWorkout";
import {
  WORKOUT_CATEGORY_HK_TYPES,
  WORKOUT_CATEGORY_LABELS,
  type RunningPlan,
  type WorkoutCategory,
  type WorkoutPlan,
} from "@/types/plan";
import type { Race } from "@/types/race";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import { buildCalendarEvents, type CalendarEvent } from "@/utils/planCalendar";

export const CALENDAR_CATEGORIES = {
  all: "All categories",
  running: "Running",
  ...WORKOUT_CATEGORY_LABELS,
  other: "Other workouts",
  race: "Races",
} as const;

export type CalendarCategory = keyof typeof CALENDAR_CATEGORIES;
export type CalendarReturnScope = {
  view: "week" | "month";
  anchor: string;
  category: CalendarCategory;
  day?: string;
  dayTrigger?: string;
  gridScrollTop?: number;
  dayScrollTop?: number;
};
export type CalendarReturn = { scope: CalendarReturnScope; position: ActivityReportPosition };

export type CalendarItem =
  | { kind: "activity"; event: CalendarEvent; date: Date; category: Exclude<CalendarCategory, "all" | "race"> }
  | { kind: "race"; race: Race; date: Date; category: "race" };

const recordingCategories = new Map(
  (Object.entries(WORKOUT_CATEGORY_HK_TYPES) as [WorkoutCategory, string[]][])
    .flatMap(([category, activityTypes]) => activityTypes.map((type) => [type.toLowerCase(), category] as const)),
);

export function trainingCalendarItems(
  plans: (RunningPlan | WorkoutPlan)[],
  workouts: HealthWorkout[],
  races: Race[],
): CalendarItem[] {
  const items: CalendarItem[] = buildCalendarEvents(plans, workouts, undefined, {
    includeActualOnly: true,
    includeWorkoutRecordings: true,
  }).map((event) => ({
    kind: "activity",
    event,
    date: event.date,
    category: event.kind === "planned-workout" ? event.category ?? "other"
      : event.kind === "actual-workout" ? recordingCategories.get(event.activity.activityType?.trim().toLowerCase() ?? "") ?? "other"
      : "running",
  }));
  for (const race of races) {
    const date = parseLocalDate(race.raceDate);
    if (Number.isFinite(date.getTime()) && toLocalIsoDate(date) === race.raceDate) {
      items.push({ kind: "race", race, date, category: "race" });
    }
  }
  return items;
}

export function calendarStatusLabel(event: CalendarEvent, today: string, actualsUnavailable: boolean): string {
  if (event.kind === "actual-run" || event.kind === "actual-workout") return "Additional activity";
  const date = toLocalIsoDate(event.date);
  if (event.kind === "planned-workout" && event.completed) {
    return event.activity ? "Matched workout" : "Completed · recording unavailable";
  }
  if (event.kind === "planned-running" && event.activity) {
    if (event.status === "met") return "Matched run";
    if (event.status === "partial") return "Partial match";
  }
  if (date > today) return "Upcoming";
  if (actualsUnavailable) return "Recordings unavailable";
  return date === today ? "Pending" : "Missed";
}
