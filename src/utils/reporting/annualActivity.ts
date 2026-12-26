import type { HealthWorkout } from "@/types/healthWorkout";
import type { Race } from "@/types/race";
import { isManualActivity } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { localDateCutoff, toLocalIsoDate } from "@/utils/dates";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { activityDayKey, sumRunMiles } from "@/utils/weekActivitySummary";
import type { DateRange } from "./contracts";
import { reportingDateCount } from "./presentation";

export function annualCalendarRange(year: string, month: string): DateRange {
  if (!month) return { start: `${year}-01-01`, end: `${year}-12-31` };
  const endDay = new Date(Number(year), Number(month), 0).getDate();
  return { start: `${year}-${month}-01`, end: `${year}-${month}-${endDay}` };
}

export function completedAnnualRange(calendar: DateRange, today: Date): DateRange | null {
  const lastDay = localDateCutoff(1, today);
  if (calendar.start > lastDay) return null;
  return { start: calendar.start, end: calendar.end < lastDay ? calendar.end : lastDay };
}

function inRange(day: string, range: DateRange): boolean {
  return day >= range.start && day <= range.end;
}

export function annualWorkoutRecords(workouts: HealthWorkout[], overrides: Record<string, WorkoutOverride>) {
  const effective = selectEffectiveWorkouts(workouts, overrides).filter((record) =>
    (record.sourceProvider !== "garmin" || (record.publicationStatus==="published"&&
      /^[a-f0-9]{64}$/.test(record.activeGeneration??"")&&record.publicationRevision===1&&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(record.workoutId)&&
      "availability" in record&&record.durationSeconds>0&&(!record.isRunLike||record.distanceMiles>0))) && Number.isFinite(record.startDate.getTime()));
  const counts = new Map<string, number>();
  for (const record of effective) counts.set(record.workoutId, (counts.get(record.workoutId) ?? 0) + 1);
  const duplicates = effective.filter((record) => counts.get(record.workoutId) !== 1);
  const records = effective.filter((record) => counts.get(record.workoutId) === 1);
  records.sort((a, b) => b.startDate.getTime() - a.startDate.getTime() || a.workoutId.localeCompare(b.workoutId));
  return { records, duplicates };
}

export function annualRaceRecords(races: Race[]) {
  return races.filter((race) => reportingDateCount({ start: race.raceDate, end: race.raceDate }) === 1)
    .sort((a, b) => a.raceDate.localeCompare(b.raceDate) || a.id.localeCompare(b.id));
}

export function observedAnnualYears(now: Date, workouts: HealthWorkout[], races: Race[]) {
  const currentYear = toLocalIsoDate(now).slice(0, 4);
  return [...new Set([
    currentYear,
    ...workouts.map((record) => activityDayKey(record.startDate).slice(0, 4)),
    // A race scheduled in a later year does not offer that year yet.
    ...races.map((race) => race.raceDate.slice(0, 4)).filter((year) => year <= currentYear),
  ])].sort((a, b) => b.localeCompare(a));
}

export function workoutsWithinAnnualRange(workouts: HealthWorkout[], range: DateRange | null) {
  return range ? workouts.filter((record) => inRange(activityDayKey(record.startDate), range)) : [];
}

export function racesWithinAnnualRange(races: Race[], range: DateRange) {
  return races.filter((race) => inRange(race.raceDate, range));
}

function positive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function observedDuration(workouts: HealthWorkout[]) {
  const measured = workouts.filter((workout) => positive(workout.durationSeconds));
  return { seconds: measured.reduce((sum, workout) => sum + workout.durationSeconds, 0), count: measured.length };
}

export function observedRunningStats(runs: HealthWorkout[]) {
  const distance = runs.filter((run) => positive(run.distanceMiles));
  const paced = distance.filter((run) => positive(run.durationSeconds));
  const paceMiles = sumRunMiles(paced);
  const duration = observedDuration(runs);
  return {
    count: runs.length,
    distanceCount: distance.length,
    miles: distance.length ? sumRunMiles(distance) : null,
    longestMiles: distance.length ? Math.max(...distance.map((run) => run.distanceMiles)) : null,
    duration,
    paceCount: paced.length,
    pace: paceMiles > 0 ? observedDuration(paced).seconds / paceMiles : null,
  };
}

export function annualSourceCounts(workouts: HealthWorkout[]) {
  const manual = workouts.filter(isManualActivity).length;
  return { manual, synced: workouts.length - manual };
}
