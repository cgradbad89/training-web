import type { HealthWorkout } from "@/types/healthWorkout";
import { addWeeks, toLocalIsoDate, weekStart } from "./dates";
import { selectRuns } from "./runSelection";
import { resolveDisplayLoad } from "./trainingLoad";
import { zoneBreakdownMatchesHrModel } from "./zoneBreakdown";

export interface TrainingQualityWeek {
  weekStart: string;
  load: number | null;
  runs: number;
  runsWithLoad: number;
  easySeconds: number;
  moderateSeconds: number;
  hardSeconds: number;
  measuredRuns: number;
}

export interface TrainingQuality {
  weeks: TrainingQualityWeek[];
  totalLoad: number | null;
  easyShare: number | null;
  measuredRuns: number;
  eligibleRuns: number;
  measuredSeconds: number;
  eligibleSeconds: number;
}

/** Validate stored five-zone evidence without reading routes or calculating zones. */
export function storedZoneSeconds(run: HealthWorkout, anchors: { maxHr: number; restingHr: number }) {
  const cache = run.zoneBreakdown;
  if (!zoneBreakdownMatchesHrModel(cache, anchors) || !Array.isArray(cache?.hrZones) || cache.hrZones.length !== 5) return null;
  const zones = [...cache.hrZones].sort((a, b) => a?.zone - b?.zone);
  if (!zones.every((z, i) => z?.zone === i + 1 && Number.isFinite(z.seconds) && z.seconds >= 0)) return null;
  const seconds = zones.map(z => z.seconds);
  return seconds.some(n => n > 0) ? seconds : null;
}

/** Input is effective history, independent of any selected plan or race. */
export function buildTrainingQuality(
  runs: HealthWorkout[], anchors: { maxHr: number; restingHr: number }, today: Date
): TrainingQuality {
  const monday = weekStart(today);
  const weeks = Array.from({ length: 8 }, (_, i): TrainingQualityWeek => ({
    weekStart: toLocalIsoDate(addWeeks(monday, i - 7)),
    runs: 0, runsWithLoad: 0, load: null, measuredRuns: 0,
    easySeconds: 0, moderateSeconds: 0, hardSeconds: 0,
  }));
  const byMonday = new Map(weeks.map(week => [week.weekStart, week]));
  let eligibleSeconds = 0;
  for (const run of selectRuns(runs)) {
    if (run.publicationStatus === "withdrawn" || !(run.startDate <= today)) continue;
    const week = byMonday.get(toLocalIsoDate(weekStart(run.startDate)));
    if (!week) continue;
    week.runs++;
    if (Number.isFinite(run.durationSeconds) && run.durationSeconds > 0) eligibleSeconds += run.durationSeconds;
    const load = resolveDisplayLoad(run, anchors.maxHr, anchors.restingHr);
    if (load !== null) {
      week.load = week.load === null ? load : week.load + load;
      week.runsWithLoad++;
    }

    const seconds = storedZoneSeconds(run, anchors);
    if (!seconds) continue;
    const [z1, z2, z3, z4, z5] = seconds;
    week.measuredRuns++;
    week.easySeconds += z1 + z2;
    week.moderateSeconds += z3;
    week.hardSeconds += z4 + z5;
  }
  const loads = weeks.flatMap(week => week.load === null ? [] : [week.load]);
  const measuredSeconds = weeks.reduce((sum, w) => sum + w.easySeconds + w.moderateSeconds + w.hardSeconds, 0);
  const easy = weeks.reduce((sum, w) => sum + w.easySeconds, 0);
  return {
    weeks,
    totalLoad: loads.length ? loads.reduce((a, b) => a + b) : null,
    easyShare: measuredSeconds > 0 ? easy / measuredSeconds : null,
    measuredRuns: weeks.reduce((sum, w) => sum + w.measuredRuns, 0),
    eligibleRuns: weeks.reduce((sum, w) => sum + w.runs, 0),
    measuredSeconds, eligibleSeconds,
  };
}
