import type { GarminDailyFields } from "@/types/garminDailyHealth";
import { garminCivilDayCoverage, localClock, metricNumber, qualifiedGarminValue, sameCoverage, validHealthClocks, validHealthInstant, weightedIntensity } from "../dailyHealthQualification";
import { garminDailyMetrics, type DailyHealthClocks, type DailyHealthCompleteness, type DailyHealthMetric,
  type DailyHealthWindow } from "@/types/dailyHealth";
import { garminDailyPath, type GarminDailyEndpoint, type GarminDailyResponse } from "./dailyHealthEndpoints";
import { GarminFailure } from "./execution";
import { day } from "./providerResponses";

type RecordValue = Readonly<Record<string, unknown>>;
type Evidence = Readonly<{
  value: number;
  window: DailyHealthWindow;
  completeness: DailyHealthCompleteness;
  qualification?: "precise" | "rounded";
}>;
type EvidenceValue = Evidence | "invalid" | undefined;
export type GarminDailyMeasurement = Readonly<{
  metric: DailyHealthMetric;
  sourceDate: string;
  civilDay: "open" | "closed" | "unknown";
  observedAt: number;
  endpoints: readonly GarminDailyEndpoint[];
  sourceUpdatedAt?: number;
}> & (Readonly<{ state: "measured" | "measuredZero" }> & Evidence |
  Readonly<{ state: "missing" | "pending" | "failed" }>);

const dayMs = 86_400_000;
const wellness = ["steps", "activeKcal", "restingKcal", "totalKcal", "moderateMinutes", "vigorousMinutes", "restingHr"] as const;
const sleep = ["sleepHours", "awakeMinutes", "sleepStart", "sleepEnd", "deepSleepSeconds", "lightSleepSeconds",
  "remSleepSeconds", "sleepScore"] as const;
const metricsByEndpoint = {
  wellnessV1: [...wellness, "weightedMinutes"],
  wellnessV2: [...wellness, "weightedMinutes"],
  stepsRange: ["steps"],
  sleepDay: sleep,
  sleepRange: sleep,
  hrvDay: ["overnightHrv"],
  hrvRange: ["overnightHrv"],
  runningVo2: ["vo2Max"],
} as const satisfies Record<GarminDailyEndpoint, readonly DailyHealthMetric[]>;
export function garminEndpointSupportsMetric(endpoint: GarminDailyEndpoint, metric: DailyHealthMetric) {
  return (metricsByEndpoint[endpoint] as readonly DailyHealthMetric[]).includes(metric);
}

const record = (value: unknown): RecordValue | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : undefined;

function number(value: unknown, max: number, min = 0, integer = true): number | "invalid" | undefined {
  if (value == null) return undefined;
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max &&
    (!integer || Number.isSafeInteger(value)) ? value : "invalid";
}

function isoClock(value: unknown): number {
  if (typeof value !== "string" || !day(value.slice(0, 10)) ||
      !/^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?$/.test(value.slice(10))) return NaN;
  // Only endpoint GMT fields are actual UTC instants. A local clock decoded
  // on this scale is used solely to recover its own offset and civil date.
  return Date.parse(value + "Z");
}

function clocks(
  fields: readonly unknown[], encoding: "iso" | "milliseconds", observedAt: number, maxDuration: number,
): DailyHealthClocks | undefined | "invalid" {
  if (fields.every(value => value == null)) return undefined;
  const [startAt, startLocal, endAt, endLocal] = encoding === "iso" ? fields.map(isoClock) : fields;
  if (!validHealthInstant(startAt) || !validHealthInstant(startLocal) || !validHealthInstant(endAt) ||
      !validHealthInstant(endLocal) || endAt - startAt > maxDuration) return "invalid";
  const clock = { startAt, endAt, startOffsetMinutes: (startLocal - startAt) / 60_000,
    endOffsetMinutes: (endLocal - endAt) / 60_000 };
  return validHealthClocks(clock, observedAt) ? clock : "invalid";
}

function evidence(value: number | "invalid" | undefined, window: DailyHealthWindow,
  completeness: DailyHealthCompleteness): EvidenceValue {
  return typeof value === "number" ? { value, window, completeness } : value;
}

function wellnessRow(row: RecordValue, v2: boolean, date: string, observedAt: number) {
  const chronology = record(row.wellnessChronology);
  const clock = clocks(v2 ? [
    chronology?.startTimestampGmt, chronology?.startTimestampLocal, chronology?.endTimestampGmt, chronology?.endTimestampLocal,
  ] : [row.wellnessStartTimeGmt, row.wellnessStartTimeLocal, row.wellnessEndTimeGmt, row.wellnessEndTimeLocal],
  "iso", observedAt, 2 * dayMs);
  const duration = v2 ? chronology?.totalDurationInMillis : row.durationInMilliseconds;
  if (clock === "invalid" || (v2 && row.wellnessChronology != null && !chronology) ||
      (duration != null && (!clock || duration !== clock.endAt - clock.startAt))) throw new GarminFailure("response");
  const window: DailyHealthWindow = { kind: "civil-day", clocks: clock };
  const completeness = garminCivilDayCoverage(clock, date);
  if (completeness === "invalid") throw new GarminFailure("response");
  const calories = record(row.calories);
  const intensity = record(row.intensityMinutes);
  const heartRate = record(row.heartRate);
  const movement = record(row.movement);
  const stepTotal = record(movement?.steps);
  if (v2 && [[row.calories, calories], [row.intensityMinutes, intensity], [row.heartRate, heartRate],
    [row.movement, movement], [movement?.steps, stepTotal]].some(([raw, parsed]) => raw != null && !parsed)) {
    throw new GarminFailure("response");
  }
  const values = {
    steps: metricNumber("steps", v2 ? stepTotal?.value : row.totalSteps),
    activeKcal: metricNumber("activeKcal", v2 ? calories?.burnedActive : row.activeKilocalories),
    restingKcal: metricNumber("restingKcal", v2 ? calories?.burnedResting : row.bmrKilocalories),
    totalKcal: metricNumber("totalKcal", v2 ? calories?.burnedTotal : row.totalKilocalories),
    moderateMinutes: metricNumber("moderateMinutes", v2 ? intensity?.moderate : row.moderateIntensityMinutes),
    vigorousMinutes: metricNumber("vigorousMinutes", v2 ? intensity?.vigorous : row.vigorousIntensityMinutes),
    restingHr: metricNumber("restingHr", v2 ? heartRate?.restingValue : row.restingHeartRate),
  };
  const { activeKcal, restingKcal, totalKcal } = values;
  if (typeof activeKcal === "number" && typeof restingKcal === "number" && typeof totalKcal === "number" &&
      Math.abs(activeKcal + restingKcal - totalKcal) > 1e-8) values.totalKcal = "invalid";
  const { moderateMinutes, vigorousMinutes } = values;
  const weighted = typeof moderateMinutes === "number" && typeof vigorousMinutes === "number"
    ? weightedIntensity(moderateMinutes, vigorousMinutes)
    : moderateMinutes === "invalid" || vigorousMinutes === "invalid" ? "invalid" : undefined;
  return {
    ...Object.fromEntries(wellness.map(metric => [metric, evidence(values[metric], window, completeness)])),
    weightedMinutes: evidence(weighted, window, completeness),
  };
}

function sleepRow(row: RecordValue, date: string, observedAt: number): Partial<Record<DailyHealthMetric, EvidenceValue>> {
  const night = record(row.dailySleepDTO);
  if (!night) throw new GarminFailure("response");
  if (night.sleepFromDevice === false || night.sleepWindowConfirmed === false) {
    return Object.fromEntries(sleep.map(metric => [metric, "invalid"]));
  }
  if (night.sleepFromDevice !== true || night.sleepWindowConfirmed !== true) return {};
  const clock = clocks([
    night.sleepStartTimestampGMT, night.sleepStartTimestampLocal, night.sleepEndTimestampGMT, night.sleepEndTimestampLocal,
  ], "milliseconds", observedAt, dayMs);
  if (!clock || clock === "invalid") return { sleepHours: "invalid" };
  const elapsed = (clock.endAt - clock.startAt) / 1_000;
  const main = number(night.sleepTimeSeconds, elapsed, 1);
  if (typeof main !== "number" || localClock(clock.endAt, clock.endOffsetMinutes).slice(0, 10) !== date) {
    return { sleepHours: "invalid" };
  }
  const awake = number(night.awakeSleepSeconds, elapsed);
  const unmeasurable = number(night.unmeasurableSleepSeconds, elapsed);
  const stageValues = [night.deepSleepSeconds, night.lightSleepSeconds, night.remSleepSeconds].map(value => number(value, main));
  const knownStages = stageValues.filter((value): value is number => typeof value === "number");
  const stageSum = knownStages.reduce((sum, seconds) => sum + seconds, 0);
  const coherentStages = stageSum <= main && (knownStages.length < 3 || stageSum === main);
  const window = { kind: "main-sleep", clocks: clock } as const;
  const value = (value: number | "invalid" | undefined) => evidence(value, window, "complete");
  const dtoScore = record(record(night.sleepScores)?.overall)?.value;
  const envelopeScore = record(record(row.sleepScores)?.overall)?.value;
  const score = dtoScore != null && envelopeScore != null && dtoScore !== envelopeScore
    ? "invalid" : dtoScore ?? envelopeScore;
  return {
    sleepHours: value(main / 3_600),
    sleepStart: value(clock.startAt),
    sleepEnd: value(clock.endAt),
    awakeMinutes: value(typeof awake === "number"
      ? main + awake === elapsed && (unmeasurable == null || unmeasurable === 0) ? awake / 60 : "invalid"
      : awake),
    deepSleepSeconds: value(coherentStages ? stageValues[0] : "invalid"),
    lightSleepSeconds: value(coherentStages ? stageValues[1] : "invalid"),
    remSleepSeconds: value(coherentStages ? stageValues[2] : "invalid"),
    sleepScore: value(metricNumber("sleepScore", score)),
  };
}

function hrvRow(row: RecordValue, endpoint: GarminDailyEndpoint, date: string, observedAt: number): EvidenceValue {
  const single = endpoint === "hrvDay";
  const summary = single ? record(row.hrvSummary) : row;
  const chart = single ? record(row.hrvChart) ?? row : row;
  const clock = clocks([
    chart.sleepStartTimestampGMT, chart.sleepStartTimestampLocal, chart.sleepEndTimestampGMT, chart.sleepEndTimestampLocal,
  ], "iso", observedAt, dayMs);
  if (clock === "invalid" || (clock && localClock(clock.endAt, clock.endOffsetMinutes).slice(0, 10) !== date)) return "invalid";
  return evidence(metricNumber("overnightHrv", summary?.lastNightAvg), { kind: "nightly-hrv", clocks: clock }, "complete");
}

function vo2Row(row: RecordValue): EvidenceValue {
  const generic = record(row.generic);
  if (row.sport != null && row.sport !== "RUNNING") return "invalid";
  if (generic?.sport != null && generic.sport !== "RUNNING") return "invalid";
  const precise = generic?.vo2MaxPreciseValue != null;
  const value = metricNumber("vo2Max", precise ? generic?.vo2MaxPreciseValue : generic?.vo2MaxValue);
  return typeof value === "number" ? { value, window: { kind: "source-date" }, completeness: "complete",
    qualification: precise ? "precise" : "rounded" } : value;
}

function responseDate(row: RecordValue, endpoint: GarminDailyEndpoint) {
  switch (endpoint) {
    case "sleepDay":
    case "sleepRange": {
      const night = record(row.dailySleepDTO);
      if (!night) throw new GarminFailure("response");
      if (night.calendarDate == null && night.sleepTimeSeconds == null && night.sleepStartTimestampGMT == null &&
          night.sleepEndTimestampGMT == null && night.sleepWindowConfirmed !== true) return null;
      return night.calendarDate;
    }
    case "hrvDay": return record(row.hrvSummary)?.calendarDate;
    case "runningVo2": return record(row.generic)?.calendarDate ?? row.calendarDate;
    default: return row.calendarDate;
  }
}

function normalizeRow(row: RecordValue, endpoint: GarminDailyEndpoint, date: string, observedAt: number)
  : Partial<Record<DailyHealthMetric, EvidenceValue>> {
  switch (endpoint) {
    case "wellnessV1": return wellnessRow(row, false, date, observedAt);
    case "wellnessV2": return wellnessRow(row, true, date, observedAt);
    case "stepsRange": return { steps: evidence(metricNumber("steps", row.totalSteps), { kind: "civil-day" }, "unknown") };
    case "sleepDay":
    case "sleepRange": return sleepRow(row, date, observedAt);
    case "hrvDay":
    case "hrvRange": return { overnightHrv: hrvRow(row, endpoint, date, observedAt) };
    case "runningVo2": return { vo2Max: vo2Row(row) };
  }
}

function sameClock(a: DailyHealthClocks | undefined, b: DailyHealthClocks | undefined): boolean {
  return !a || !b || (a.startAt === b.startAt && a.endAt === b.endAt &&
    a.startOffsetMinutes === b.startOffsetMinutes && a.endOffsetMinutes === b.endOffsetMinutes);
}

function reconcile(readings: readonly EvidenceValue[]): EvidenceValue {
  const measured = readings.filter((item): item is Evidence => typeof item === "object");
  const knownWindow = measured.find(item => item.window.clocks) ?? measured[0];
  if (readings.includes("invalid") || measured.some(item => item.value !== knownWindow.value ||
      item.qualification !== knownWindow.qualification || !sameClock(item.window.clocks, knownWindow.window.clocks))) return "invalid";
  return knownWindow;
}

/** Normalize one source date from one bounded acquisition. Conflicting evidence is withheld per metric. */
export function normalizeGarminHealthDay(input: {
  sourceDate: string;
  civilDay: GarminDailyMeasurement["civilDay"];
  observedAt: number;
  responses: readonly GarminDailyResponse[];
}): GarminDailyMeasurement[] {
  const { sourceDate, observedAt, civilDay, responses } = input;
  if (!day(sourceDate) || !validHealthInstant(observedAt) || !["open", "closed", "unknown"].includes(civilDay) ||
      responses.length > 24) throw new GarminFailure("input");
  const candidates = new Map<DailyHealthMetric, { endpoint: GarminDailyEndpoint; evidence: EvidenceValue }[]>();
  for (const { query, rows } of responses) {
    const { endpoint, startDate, endDate } = query;
    garminDailyPath(query, 31);
    const single = endpoint === "wellnessV1" || endpoint === "sleepDay" || endpoint === "hrvDay";
    if (!Array.isArray(rows) || rows.length > (single ? 1 : 2 * ((Date.parse(endDate) - Date.parse(startDate)) / dayMs + 1))) {
      throw new GarminFailure("response");
    }
    if (sourceDate < startDate || sourceDate > endDate) continue;
    const relevant = rows.filter(row => {
      if (!record(row)) throw new GarminFailure("response");
      const night = record(row.dailySleepDTO);
      if (night?.calendarDate == null && (night?.sleepWindowConfirmed === false || night?.sleepFromDevice === false)) {
        // The validated single-day request is the only date authority for a dateless negative.
        const clock = clocks([night.sleepStartTimestampGMT, night.sleepStartTimestampLocal, night.sleepEndTimestampGMT,
          night.sleepEndTimestampLocal], "milliseconds", observedAt, dayMs);
        if (endpoint !== "sleepDay" || (row.calendarDate != null && row.calendarDate !== sourceDate) ||
            clock === "invalid" || (clock && localClock(clock.endAt, clock.endOffsetMinutes).slice(0, 10) !== sourceDate)) {
          throw new GarminFailure("response");
        }
        return true;
      }
      const date = responseDate(row, endpoint);
      if (date === null) return false;
      if (!day(date) || date < startDate || date > endDate) throw new GarminFailure("response");
      return date === sourceDate;
    });
    const normalized = relevant.map(row => normalizeRow(row, endpoint, sourceDate, observedAt));
    for (const metric of metricsByEndpoint[endpoint]) {
      const entries = candidates.get(metric) ?? [];
      entries.push({ endpoint, evidence: reconcile(normalized.map(row => row[metric])) });
      candidates.set(metric, entries);
    }
  }
  const resolution = new Map([...candidates].map(([metric, rows]) => [metric, reconcile(rows.map(row => row.evidence))]));
  // A conflicting component invalidates the derived result even if another
  // endpoint provided a complete pair. Components from separate rows are
  // never added to create a new observation.
  const weighted = resolution.get("weightedMinutes");
  const moderate = resolution.get("moderateMinutes");
  const vigorous = resolution.get("vigorousMinutes");
  if (moderate === "invalid" || vigorous === "invalid" || (typeof weighted === "object" &&
      (typeof moderate !== "object" || typeof vigorous !== "object" || !sameCoverage(weighted, moderate) ||
        !sameCoverage(weighted, vigorous) || weighted.value !== weightedIntensity(moderate.value, vigorous.value)))) {
    resolution.set("weightedMinutes", "invalid");
  }
  if (resolution.get("sleepHours") === "invalid") {
    for (const metric of sleep) resolution.set(metric, "invalid");
  }
  return [...resolution].map(([metric, result]) => {
    const rows = candidates.get(metric) ?? [];
    const contributors = typeof result === "object" ? rows.filter(item => typeof item.evidence === "object") : rows;
    const endpoints = [...new Set(contributors.map(item => item.endpoint))].sort();
    const base = { metric, sourceDate, observedAt, civilDay, endpoints };
    if (typeof result === "object" && qualifiedGarminValue(metric, result.value, result.window, result.completeness, sourceDate, result.qualification)) return { ...base, ...result, state: result.value === 0 ? "measuredZero" : "measured" };
    return { ...base, state: result !== undefined ? "failed" : civilDay === "closed" ? "missing" : "pending" };
  });
}

export function isDailyHealthMetric(value: string): value is DailyHealthMetric {
  return Object.hasOwn(garminDailyMetrics, value);
}


// Numeric limits are shared by the extraction and publication boundaries.
// Charge and drain are daily point totals, not a sampled 0–100 level.
const limits = {
  sleep_score: 100, sleep_deep_mins: 1440, sleep_light_mins: 1440, sleep_rem_mins: 1440,
  nap_total_mins: 1440, sleep_awakenings: 1440, sleep_avg_hr: 250, sleep_stress_avg: 100,
  sleep_respiration_avg: 100, stress_avg: 100, stress_max: 100,
  stress_rest_mins: 1440, stress_low_mins: 1440, stress_medium_mins: 1440, stress_high_mins: 1440,
  body_battery_latest: 100, body_battery_charged: 1440, body_battery_drained: 1440,
  resting_kcal: 50000, total_kcal: 50000,
} satisfies Record<keyof GarminDailyFields, number>;

export function validDailyField(key: string, value: unknown): value is number {
  if (!Object.hasOwn(limits, key) || typeof value !== "number") return false;
  return number(value, limits[key as keyof GarminDailyFields], 0,
    key === "sleep_score" || key === "sleep_awakenings") === value;
}

function minutes(value: unknown, divisor: number) {
  const duration = number(value, divisor * 1440);
  return typeof duration === "number" ? duration / divisor : undefined;
}

// Preserve the existing qualification and conflict checks for core metrics.
// No unconfirmed night can contribute even an optional field.
export function optionalDailyFields(rows: readonly RecordValue[], endpoint: "wellnessV2" | "sleepRange",
  measured: ReadonlyMap<DailyHealthMetric, number>, date: string): GarminDailyFields {
  const values: GarminDailyFields = {};
  const conflicts = new Set<keyof GarminDailyFields>();
  function add(key: keyof GarminDailyFields, value: unknown) {
    if (!validDailyField(key, value) || conflicts.has(key)) return;
    if (values[key] !== undefined && values[key] !== value) {
      conflicts.add(key);
      delete values[key];
    } else values[key] = value;
  }
  if (endpoint === "sleepRange") {
    if (!measured.has("sleepHours")) return {};
    add("sleep_score", measured.get("sleepScore"));
    add("sleep_deep_mins", minutes(measured.get("deepSleepSeconds"), 60));
    add("sleep_light_mins", minutes(measured.get("lightSleepSeconds"), 60));
    add("sleep_rem_mins", minutes(measured.get("remSleepSeconds"), 60));
    for (const row of rows) {
      const night = record(row.dailySleepDTO);
      if (!night || typeof sleepRow(row, date, Date.now()).sleepHours !== "object") continue;
      add("sleep_awakenings", night.awakeCount);
      add("sleep_avg_hr", night.avgHeartRate);
      add("sleep_stress_avg", night.avgSleepStress);
      add("sleep_respiration_avg", night.averageRespirationValue);
      add("nap_total_mins", minutes(night.napTimeSeconds, 60));
    }
  } else {
    add("resting_kcal", measured.get("restingKcal"));
    add("total_kcal", measured.get("totalKcal"));
    for (const row of rows) {
      const stress = record(row.stress);
      add("stress_avg", stress?.avgLevel);
      add("stress_max", stress?.maxLevel);
      add("stress_rest_mins", minutes(stress?.restDurationInMillis, 60000));
      add("stress_low_mins", minutes(stress?.lowDurationInMillis, 60000));
      add("stress_medium_mins", minutes(stress?.mediumDurationInMillis, 60000));
      add("stress_high_mins", minutes(stress?.highDurationInMillis, 60000));
      const battery = record(row.bodyBattery);
      add("body_battery_latest", battery?.latestValue);
      add("body_battery_charged", battery?.chargedValue ?? battery?.charged);
      add("body_battery_drained", battery?.drainedValue ?? battery?.drained);
    }
  }
  return values;
}
