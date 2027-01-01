import { createHash } from "node:crypto";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { mergeDailyHealth } from "@/utils/garminDailyHealthMerge";
import { GARMIN_DAILY_HEALTH_CUTOVER } from "@/types/garminDailyHealth";
import { normalizeAddedKind, normalizeRunKind } from "../../fitNormalization";
import { encodeAddedDetail, encodeRunDetail, parseStoredDetail, workoutSummary } from "../../d27Detail.server";
import { combineDailyHealth, parseGarminDailySleep, parseGarminDailySummary, readDailyHealthBatch } from "../../dailyHealthSync";
import { fitDecoder } from "../../fitLimits.mjs";
import type { OriginalFixture, SessionSelection } from "../session.server";
import type { DailySelection } from "../daily";

export const date = "2026-12-08";
export const startMs = Date.parse(date + "T15:00:00Z");
export const fitStart = (startMs - Date.UTC(1989, 11, 31)) / 1000;

export function dayFixture(overrides: Record<string, unknown> = {}): DailySelection {
  const end = startMs - 3 * 3600000, start = end - 8 * 3600000;
  const summary = parseGarminDailySummary({ data: [{ calendarDate: date,
    calories: { burnedResting: 1345, burnedTotal: 1721.5, burnedActive: 376.5 },
    heartRate: { restingValue: 52 }, bodyBattery: { latestValue: 56, chargedValue: 48, drainedValue: 31 },
    stress: { avgLevel: 21, maxLevel: 61 }, intensityMinutes: { moderate: 22, vigorous: 15 } }] });
  const sleep = parseGarminDailySleep([{ calendarDate: date, sleepWindowConfirmed: true, sleepFromDevice: true,
    sleepTimeSeconds: 27000, awakeSleepSeconds: 1800, sleepStartTimestampGMT: start, sleepEndTimestampGMT: end,
    sleepStartTimestampLocal: start - 18000000, sleepEndTimestampLocal: end - 18000000,
    deepSleepSeconds: 5400, lightSleepSeconds: 14400, remSleepSeconds: 7200,
    sleepScores: { overall: { value: 81 } }, awakeCount: 3, avgHeartRate: 54, avgSleepStress: 14.5,
    averageRespirationValue: 13.5, napTimeSeconds: 1350, ...overrides }]);
  const days = readDailyHealthBatch(combineDailyHealth(summary, sleep,
    { startDate: date, endDate: date }, new Date(startMs).toISOString()));
  const [row] = mergeDailyHealth([{ date, weight_lbs: 158, sleep_avg_hr: 99, resting_hr: 79, move_calories: 996 }],
    days, GARMIN_DAILY_HEALTH_CUTOVER);
  return { records: new Map([[date, row]]), garminEnabled: true, date, today: date, dayStatus: () => "loaded" };
}

export function sessionFixture(kind: "strength" | "pilates" | "outdoor_run" = "strength") {
  const running = kind === "outdoor_run", strength = kind === "strength";
  const sport = running ? 1 : strength ? 10 : 4, subSport = running ? 0 : strength ? 20 : 44;
  const summary = { sport, subSport, startTime: fitStart, timerSeconds: 600, elapsedSeconds: 600, avgHeartRate: 123,
    ...(running ? { avgPowerW: 210, maxPowerW: 301, distanceM: 1680, avgCadenceRpm: 81, avgFractionalCadenceRpm: 0.5 } : {}) };
  const input = { manual: false, reportedSessions: 1, sessions: [summary], events: [], laps: [],
    records: [0, 10, 600].map((t, ordinal) => ({ ordinal, timestamp: fitStart + t, heartRate: 120 + ordinal,
      ...(running && t !== 10 ? { cadenceRpm: 82, powerW: t ? 255 : 0 } : {}) })) };
  const mapped = running ? normalizeRunKind(input, kind) : normalizeAddedKind(input, kind);
  if (mapped.status !== "mapped") throw Error("Invalid synthetic recording");
  const raw = running ? encodeRunDetail({ kind, sourceDate: date, sourceTime: "10:00:00",
    sourceTimeZone: "America/New_York", structured: false, route: "none", distanceSource: "file" }, mapped.detail)
    : encodeAddedDetail(kind, mapped.detail);
  const objectText = raw.toString();
  const providerId = "1207", owner = "demo-owner", workoutId = "6e28869f-a899-48de-a1e7-5519d6319dca";
  const activeGeneration = createHash("sha256").update(raw).digest("hex");
  const selected = { workoutId, publicationRevision: 1, activeGeneration };
  const parsed = parseStoredDetail(objectText, { id: providerId, startMs });
  const parent = workoutSummary(parsed, workoutId, activeGeneration, 1, startMs + 720000, true);
  const current = qualifyGarminWorkout(parent);
  const fitSha256 = "f".repeat(64);
  const selection: SessionSelection = { mode: "synthetic", owner, selected, current, override: null,
    snapshot: { owner, fresh: true, published: true, parent, receipt: { ...parent }, providerId,
      objectText, originalSha256: fitSha256 } };
  const row = { sport, subSport, startTime: fitStart, messageIndex: 0, totalTimerTime: 600, totalElapsedTime: 600,
    totalCalories: 112, metabolicCalories: 18,
    ...(running ? { totalDistance: 1680, avgPower: 210, totalTrainingEffect: 2.4, totalAnaerobicTrainingEffect: 0,
      trainingLoadPeak: 42.25, maxCadence: 91, maxFractionalCadence: 0.5 } : {}) };
  const original: OriginalFixture = { owner, providerId, identity: { ...selected }, original: true, manual: false,
    parserVersion: fitDecoder.parserVersion, fitSha256, fitProfileVersion: 21222, energyVerified: true,
    messages: { activityMesgs: [{ numSessions: 1 }], fileIdMesgs: [{ type: 4 }], sessionMesgs: [row],
      timeInZoneMesgs: [{ referenceMesg: 18, referenceIndex: 0, pwrCalcType: 1, functionalThresholdPower: 230,
        powerZoneHighBoundary: [129, 160, 190, 210, 250], timeInPowerZone: [23.5, 50, 120, 302, 99, 0] }],
      setMesgs: [
        { messageIndex: 0, setType: 1, startTime: fitStart, duration: 45.5, weight: 12.5,
          repetitions: 8, category: [0], categorySubtype: [4] },
        { messageIndex: 1, setType: 0, startTime: fitStart + 46, duration: 60 },
        { messageIndex: 2, setType: 1, startTime: fitStart + 106, duration: 48, repetitions: 0, weight: 0 },
      ],
      exerciseTitleMesgs: [{ exerciseCategory: 0, exerciseName: 4, wktStepName: "Chest press" }] } };
  return { selection, original, row };
}
