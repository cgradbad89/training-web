import {
  HUB_TIME_ZONE, addDaysToKey, mondayOfKey, todayInZone, zonedMidnightInstant,
} from "@/lib/hubWeek";
import { selectHubRace } from "@/lib/hubTrainingWeek";
import type { WorkoutSourceFields } from "@/types/healthWorkout";
import { WORKOUT_CATEGORY_LABELS, type PlannedRunEntry } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { selectActiveRunningPlan, selectActiveWorkoutPlan } from "@/utils/activePlans";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import { normalizePlanDocument } from "@/utils/planDocument";
import {
  isPlanEntryCompleted, matchPlanToActual, planWeekIndexFor, statusForRunEntry, type PlanMatchingWorkout,
} from "@/utils/planMatching";
import { plannedSessionsForPlan, type PlannedSessionBase } from "@/utils/plannedSessions";
import { plannedRunningWeek } from "@/utils/plannedWeekTotals";
import { normalizeRaceDocument } from "@/utils/raceDocument";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";

export const MAX_SAME_DAY_SESSIONS = 32;
// Exact UTF-8 size of the largest successful hardware fixture in TW265-004C.
export const MAX_SUMMARY_BYTES = 2509;

const runSubtypes = ["easy", "tempo", "long", "race"] as const;
const legacyRunTypes = ["outdoor", "treadmill", "otf", "longRun"] as const;
type RunType = typeof runSubtypes[number] | typeof legacyRunTypes[number] | "run";
type CrossTrainingType = keyof typeof WORKOUT_CATEGORY_LABELS | "workout";

type ScheduledWorkout =
  | { kind: "run"; type: RunType; distanceMeters: number; status: "planned" | "completed" | "completed_partial" }
  | { kind: "cross_training"; type: CrossTrainingType; distanceMeters: null; status: "planned" | "completed" };

export interface Training265Summary {
  schemaVersion: 1;
  generatedAt: string;
  expiresAt: string;
  timeZone: typeof HUB_TIME_ZONE;
  localDate: string;
  weekStart: string;
  planStatus: "available" | "no_active_plan" | "unavailable";
  weeklyPlannedMeters: number | null;
  today: ScheduledWorkout[] | null;
  nextRun: { date: string; type: RunType; distanceMeters: number } | null;
  race: { name: string; date: string } | null;
}

interface Document {
  id: string;
  data: Record<string, unknown>;
}

export interface Training265Reader {
  readPlans(uid: string, signal: AbortSignal): Promise<Document[]>;
  /** Complete, ordered canonical matcher inputs. Preserve the activity window and raw fields. */
  readMatchingInputs(uid: string, signal: AbortSignal): Promise<{
    workouts: (PlanMatchingWorkout & WorkoutSourceFields)[];
    overrides: Record<string, WorkoutOverride>;
  }>;
  readRaces(uid: string, signal: AbortSignal): Promise<Document[]>;
}

export function unavailableSummary(now: Date): Training265Summary {
  const localDate = todayInZone(now);
  const generatedAt = now.toISOString();
  return {
    schemaVersion: 1, generatedAt, expiresAt: generatedAt, timeZone: HUB_TIME_ZONE,
    localDate, weekStart: mondayOfKey(localDate), planStatus: "unavailable",
    weeklyPlannedMeters: null, today: null, nextRun: null, race: null,
  };
}

function meters(miles: number): number {
  const distance = Math.round(miles * 1609.344);
  if (!Number.isFinite(miles) || miles < 0 || distance > 2_147_483_647) {
    throw new RangeError("Planned distance is outside the supported range");
  }
  return distance;
}

function runType(entry: PlannedRunEntry): RunType {
  return runSubtypes.find((type) => type === entry.workoutType)
    ?? legacyRunTypes.find((type) => type === entry.runType)
    ?? "run";
}

function compareSessions(a: PlannedSessionBase, b: PlannedSessionBase): number {
  return a.date.getTime() - b.date.getTime() ||
    a.sessionIndex - b.sessionIndex || a.entryId.localeCompare(b.entryId);
}

async function readSelectedRace(
  reader: Training265Reader, uid: string, localDate: string, signal: AbortSignal,
): Promise<Training265Summary["race"]> {
  const optional = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        optional.abort();
        reject(new Error("Training 265 race deadline"));
      }, 800);
    });
    const docs = await Promise.race([
      reader.readRaces(uid, AbortSignal.any([signal, optional.signal])),
      deadline,
    ]);
    const selected = docs.filter(({ data }) => data.isActive === true)
      .map(({ id, data }) => normalizeRaceDocument(id, data));
    const race = selectHubRace(selected, localDate);
    if (!race) return null;
    const displayName = race.name.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
    return { name: Array.from(displayName).slice(0, 48).join("") || "Race", date: race.date };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function readTraining265Summary(
  reader: Training265Reader, uid: string, now: Date, signal: AbortSignal,
): Promise<Training265Summary> {
  const baseline = unavailableSummary(now);
  const { localDate, weekStart } = baseline;
  const documents = await reader.readPlans(uid, signal);
  const plans = documents.map(({ id, data }) => normalizePlanDocument(id, data));
  const running = selectActiveRunningPlan(plans);
  const crossTraining = selectActiveWorkoutPlan(plans);
  for (const active of [running, crossTraining]) {
    if (!active) continue;
    if (active.weeks.length > 260 ||
        active.weeks.reduce((count, week) => count + week.entries.length, 0) > 2048) {
      throw new RangeError("Training 265 plan capacity");
    }
  }
  const localToday = parseLocalDate(localDate);
  const monday = parseLocalDate(weekStart);
  const today: ScheduledWorkout[] = [];
  let weeklyPlannedMeters: number | null = null;
  let nextRun: Training265Summary["nextRun"] = null;

  if (running) {
    const weekIndex = planWeekIndexFor(running.startDate, monday);
    if (weekIndex >= 0 && weekIndex < running.weeks.length) {
      weeklyPlannedMeters = meters(plannedRunningWeek(running, monday).miles);
    }

    const { workouts, overrides } = await reader.readMatchingInputs(uid, signal);
    // Use the matcher's run eligibility before converting dates. The matcher
    // reads host-local date fields, so supply Eastern civil dates in input order.
    const effective = selectEffectiveWorkouts(workouts, overrides)
      .filter((workout) => workout.isRunLike)
      .map((workout) => ({
        ...workout,
        startDate: parseLocalDate(todayInZone(workout.startDate)),
      }));
    const matches = matchPlanToActual(running, effective);
    for (const session of plannedSessionsForPlan(running).sort(compareSessions)) {
      const date = toLocalIsoDate(session.date);
      if (date < localDate) continue;
      const status = statusForRunEntry(running, session.entry, matches, localToday);
      if (date === localDate) {
        today.push({
          kind: "run", type: runType(session.entry), distanceMeters: meters(session.distanceMiles),
          status: status === "met" ? "completed" : status === "partial" ? "completed_partial" : "planned",
        });
      } else if (!isPlanEntryCompleted(status)) {
        nextRun = { date, type: runType(session.entry), distanceMeters: meters(session.distanceMiles) };
        break;
      }
    }
  }

  if (crossTraining) {
    for (const session of plannedSessionsForPlan(crossTraining).sort(compareSessions)) {
      if (toLocalIsoDate(session.date) !== localDate) continue;
      const { category } = session;
      today.push({
        kind: "cross_training",
        type: category && Object.hasOwn(WORKOUT_CATEGORY_LABELS, category) ? category : "workout",
        distanceMeters: null, status: session.completed === true ? "completed" : "planned",
      });
    }
  }

  if (today.length > MAX_SAME_DAY_SESSIONS) throw new RangeError("Training 265 session overflow");

  const expiresAt = new Date(Math.min(
    now.getTime() + 2 * 60 * 60 * 1000,
    zonedMidnightInstant(addDaysToKey(localDate, 1)).getTime(),
  )).toISOString();
  return {
    ...baseline, expiresAt, planStatus: running || crossTraining ? "available" : "no_active_plan",
    weeklyPlannedMeters, today, nextRun, race: await readSelectedRace(reader, uid, localDate, signal),
  };
}
