import {
  createRacePredictionEvidenceReader, genericPredictionDistances, type RacePredictionRead, type SyntheticRacePredictionReader,
} from "@/lib/garmin/racePredictionEvidence";
import { isRacePerformanceDisplayEnabled } from "@/lib/racePerformanceGate";
import type { RaceDayForecast } from "@/types/hybridPerformance";
import type { RunningPlan } from "@/types/plan";
import type { Race } from "@/types/race";
import type { RacePerformanceResult } from "@/types/racePerformance";
import { isPerformanceDate, performanceLocalDate } from "@/utils/performanceEvidence";
import type { CurrentFitness } from "@/utils/performance/hybridCurrentFitness";
import { nominalRaceDistanceMeters } from "@/utils/racePerformance";
import type { LoadEwmaPoint } from "@/utils/trainingLoadSeries";
import type { ExerciseLoadReport } from "./exerciseLoadReporting";

type Snapshot = Readonly<{
  ownerUid: string;
  asOf: string;
  timeZone: string;
  /** The caller supplies only results allowed by each existing feature and evidence gate. */
  currentFitness: CurrentFitness | null;
  historicalRaceReports: readonly RacePerformanceResult[];
  futureRaceDayForecast: RaceDayForecast | null;
  legacyLoadTrend: readonly LoadEwmaPoint[] | null;
  plan: RunningPlan | null;
  upcomingRace: Pick<Race, "id" | "name" | "raceDate" | "raceDistance" | "customDistanceMiles"> | null;
  raceCourse: { raceId: string; courseRef: string; courseRevision: string } | null;
  load: ExerciseLoadReport | null;
}>;

export function createGarminTrainingInsights(fixtures?: SyntheticRacePredictionReader) {
  const readPrediction = createRacePredictionEvidenceReader(fixtures);
  return async (snapshot: Snapshot) => {
    const asOfDate = performanceLocalDate(snapshot.asOf, snapshot.timeZone);
    const load = snapshot.load;
    if (load && (load.ownerUid !== snapshot.ownerUid || load.timeZone !== snapshot.timeZone || Date.parse(load.asOf) !== Date.parse(snapshot.asOf))) {
      throw new TypeError("Exercise Load report and insights snapshot must share an owner, time zone and cutoff");
    }
    const upcomingRace = snapshot.upcomingRace && isPerformanceDate(snapshot.upcomingRace.raceDate) && snapshot.upcomingRace.raceDate >= asOfDate
      ? snapshot.upcomingRace : null;
    const predictionDisplayEnabled = isRacePerformanceDisplayEnabled();
    const fitnessRows = snapshot.currentFitness?.rows ?? [];
    const generic = new Map<number, RacePredictionRead>();
    if (predictionDisplayEnabled && fixtures?.mode === "synthetic") {
      for (const distanceMeters of genericPredictionDistances) {
        generic.set(distanceMeters, await readPrediction({
          ownerUid: snapshot.ownerUid, asOf: snapshot.asOf, target: { kind: "generic-current-fitness", distanceMeters },
        }));
      }
    }
    const distances = [...new Set([...fitnessRows.map(row => row.distanceMeters), ...generic.keys()])].sort((a, b) => a - b);
    const currentFitness = distances.map(distanceMeters => {
      const legacy = fitnessRows.find(row => row.distanceMeters === distanceMeters) ?? null;
      const garmin = generic.get(distanceMeters) ?? null;
      const primary = garmin?.state === "synthetic-primary" ? "synthetic-garmin" as const
        : legacy?.finishSeconds != null ? "training-web" as const : null;
      return { distanceMeters, legacy, garmin, primary };
    });

    const distanceMeters = upcomingRace && nominalRaceDistanceMeters(upcomingRace);
    const course = snapshot.raceCourse;
    const currentCoursePrediction = predictionDisplayEnabled && upcomingRace && distanceMeters && course?.raceId === upcomingRace.id
      ? await readPrediction({
        ownerUid: snapshot.ownerUid, asOf: snapshot.asOf,
        target: { kind: "course-current-prediction", distanceMeters, ...course },
      })
      : null;

    return {
      health: { trainingLoad: load },
      weeklyDashboard: { trainingLoad: load, upcomingRace },
      personalInsights: { currentFitness, legacyCurrentFitness: snapshot.currentFitness,
        historicalRaceReports: snapshot.historicalRaceReports, legacyLoadTrend: snapshot.legacyLoadTrend },
      planInsights: { plan: snapshot.plan, upcomingRace, currentCoursePrediction, futureRaceDayForecast: snapshot.futureRaceDayForecast },
    };
  };
}
