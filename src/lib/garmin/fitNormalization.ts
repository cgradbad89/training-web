import { createHash } from "node:crypto";
import type { DetailChannel, DetailEvent, DetailRecord, DetailSession, DeviceLap, NormalizedDetail } from "@/types/workoutDetail";
import {
  coverageIssue, DETAIL_CLOCK_TOLERANCE_MS, deviceLapsIssue, isWithinSessionPause, pauseDurationAgrees, recordIssue, structureIssue,
} from "../../utils/normalizedWorkoutDetail.ts";
import { garminRunKinds, type GarminRunKind, type GarminAddedKind } from "./activityKinds.ts";
import { fitLimits, fitNonRun } from "./fitLimits.mjs";

type FitClock = {
  /** FIT epoch seconds. UTC-only, with FIT invalid sentinels already removed. */
  timestamp?: number;
  /** Optional separately verified millisecond component of timestamp. */
  timestampMs?: number;
};

type FitRecord = FitClock & {
  ordinal: number;
  positionLat?: number;
  positionLong?: number;
  distanceM?: number;
  speedMps?: number;
  enhancedSpeedMps?: number;
  altitudeM?: number;
  enhancedAltitudeM?: number;
  heartRate?: number;
  cadenceRpm?: number;
  fractionalCadenceRpm?: number;
  powerW?: number;
  stepLengthMm?: number;
  stanceTimeMs?: number;
  verticalOscillationMm?: number;
  verticalRatioPct?: number;
};

type FitSummary = FitClock & {
  startTime?: number;
  elapsedSeconds?: number;
  timerSeconds?: number;
  distanceM?: number;
  avgHeartRate?: number;
  maxHeartRate?: number;
  avgCadenceRpm?: number;
  avgFractionalCadenceRpm?: number;
  avgSpeedMps?: number;
  enhancedAvgSpeedMps?: number;
  totalAscentM?: number;
  totalDescentM?: number;
  avgPowerW?: number;
  maxPowerW?: number;
  avgStepLengthMm?: number;
  avgStanceTimeMs?: number;
  avgVerticalOscillationMm?: number;
  avgVerticalRatioPct?: number;
};

/**
 * Allowlisted, scaled projection for local fixture verification. A future
 * approved decoder must remove sentinels, apply FIT profile scales and offsets,
 * and count wire messages before materializing this projection in isolation.
 */
export type FitActivityProjection = Readonly<{
  environment: "outdoor" | "indoor" | "unknown";
  manual: boolean;
  reportedSessions?: number;
  records: readonly FitRecord[];
  sessions: readonly (FitSummary & { index?: number; sport: number; subSport?: number; firstLapIndex?: number; numLaps?: number })[];
  laps: readonly (FitSummary & { index?: number })[];
  events: readonly (FitClock & { ordinal: number; event: number; eventType: number; group?: number })[];
}>;

export type FitSourceEvidence = Pick<FitActivityProjection, "environment" | "manual"> & { structured: boolean };

type NonRun = Exclude<GarminAddedKind, "treadmill_run">;
export type FitWorkoutClass = "outdoor-running" | "structured-running" | "treadmill" | NonRun;
export type DeviceWorkoutStep = Readonly<{
  stepIndex: number;
  prescribedDuration?: Readonly<{ unit: "s" | "m"; value: number }>;
}>;
type FitWorkoutCandidateInput = FitActivityProjection & Readonly<{
  structured: boolean;
  workoutSteps?: readonly DeviceWorkoutStep[];
}>;
export type NormalizedFitWorkoutCandidate = Readonly<{
  status: "candidate";
  activityClass: FitWorkoutClass;
  environment: FitActivityProjection["environment"];
  sourceProvider: "garmin";
  detail: NormalizedDetail;
  workoutSteps: readonly DeviceWorkoutStep[];
}>;

export const fitNormalizationPolicy = Object.freeze({
  normalizerVersion: "garmin-fit-detail-v1",
  classificationVersion: "garmin-outdoor-run-v1",
  clockPolicyVersion: "garmin-session-elapsed-v1",
});
type FitNormalizationEvidence = typeof fitNormalizationPolicy & {
  normalizedSha256: string;
  normalizedBytes: number;
};

export type FitActivityHoldReason = NonRun | "structured-running" | "treadmill" | "multisession";
type Failure = { status: "held"; code: "activity"; reason?: FitActivityHoldReason } |
  { status: "held"; code: "clock" | "measurements" | "limit" };
export type FitNormalizationResult =
  | { status: "normalized"; detail: NormalizedDetail; evidence: FitNormalizationEvidence }
  | Failure;

const held = (code: Failure["code"]): Failure => ({ status: "held", code });
const fitEpochMs = Date.UTC(1989, 11, 31);
const semicircleDegrees = 180 / 2 ** 31;

function utcMs(seconds?: number, fraction = 0): number | undefined {
  // Smaller FIT values represent relative device times, not absolute UTC.
  if (seconds === undefined || !Number.isInteger(seconds) || seconds < 0x10000000 || seconds >= 0xffffffff ||
      !Number.isInteger(fraction) || fraction < 0 || fraction > 999) return undefined;
  return fitEpochMs + seconds * 1_000 + fraction;
}

function durationMs(seconds?: number): number | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0 || seconds > 0xfffffffe / 1_000) {
    return undefined;
  }
  // The scaled FIT field is in seconds with unsigned-millisecond precision.
  const ms = Math.round(seconds * 1_000);
  return Math.abs(seconds * 1_000 - ms) <= 0.000001 ? ms : undefined;
}

function withoutMissing<T extends object>(row: T): T {
  for (const key of Object.keys(row) as (keyof T)[]) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

function scale(value: number | undefined, divisor: number) {
  return value === undefined ? undefined : value / divisor;
}

function cadence(rpm?: number, fraction = 0) {
  if (rpm === undefined) return undefined;
  if (!Number.isInteger(rpm) || rpm < 0 || !Number.isFinite(fraction) || fraction < 0 || fraction >= 1) return NaN;
  return (rpm + fraction) * 2;
}

function mapRecord(row: FitRecord, tMs: number, running: boolean): DetailRecord {
  const pair = row.positionLat !== undefined && row.positionLong !== undefined;
  return withoutMissing({
    ordinal: row.ordinal,
    tMs,
    latDeg: pair ? row.positionLat! * semicircleDegrees : undefined,
    lonDeg: pair ? row.positionLong! * semicircleDegrees : undefined,
    distanceM: row.distanceM,
    speedMps: row.enhancedSpeedMps ?? row.speedMps,
    altitudeM: row.enhancedAltitudeM ?? row.altitudeM,
    hrBpm: row.heartRate === 0 ? undefined : row.heartRate,
    cadenceSpm: running ? cadence(row.cadenceRpm, row.fractionalCadenceRpm) : undefined,
    powerW: row.powerW,
    stepLengthM: running ? scale(row.stepLengthMm, 1_000) : undefined,
    groundContactMs: running ? row.stanceTimeMs : undefined,
    verticalOscillationCm: running ? scale(row.verticalOscillationMm, 10) : undefined,
    verticalRatioPct: running ? row.verticalRatioPct : undefined,
  });
}

function mapSummary(row: FitSummary, running: boolean) {
  const startMs = utcMs(row.startTime);
  const summaryTimestampMs = utcMs(row.timestamp, row.timestampMs);
  const timer = durationMs(row.timerSeconds);
  const elapsed = durationMs(row.elapsedSeconds);
  if (startMs === undefined || timer === undefined || elapsed === undefined || timer > elapsed ||
      ((row.timestamp !== undefined || row.timestampMs !== undefined) && summaryTimestampMs === undefined)) return;
  return withoutMissing({
    startMs,
    summaryTimestampMs,
    timerSeconds: timer / 1_000,
    elapsedSeconds: elapsed / 1_000,
    avgHeartRate: row.avgHeartRate === 0 ? undefined : row.avgHeartRate,
    maxHeartRate: row.maxHeartRate === 0 ? undefined : row.maxHeartRate,
    cadenceSPM: running ? cadence(row.avgCadenceRpm, row.avgFractionalCadenceRpm) : undefined,
    reportedSpeedMps: row.enhancedAvgSpeedMps ?? row.avgSpeedMps,
    elevationGainM: row.totalAscentM,
    elevationLossM: row.totalDescentM,
    avgPowerW: row.avgPowerW,
    maxPowerW: row.maxPowerW,
    stepLengthM: running ? scale(row.avgStepLengthMm, 1_000) : undefined,
    groundContactMs: running ? row.avgStanceTimeMs : undefined,
    verticalOscillationCm: running ? scale(row.avgVerticalOscillationMm, 10) : undefined,
    verticalRatioPct: running ? row.avgVerticalRatioPct : undefined,
  });
}

const timerEventTypes = new Map([[0, "start"], [1, "stop"], [4, "stopAll"]]);
const stopEvent = (event: DetailEvent) => event.eventType === "stop" || event.eventType === "stopAll";
function enumValue(value: number) {
  return Number.isInteger(value) && value >= 0 && value < 255;
}

function resolvePauses(session: DetailSession, endMs: number, timers: DetailEvent[]): NormalizedDetail["pauseIntervals"] | undefined {
  const start = timers[0];
  const end = timers.at(-1);
  if (timers.length < 2 || !end || start.eventType !== "start" || !stopEvent(end) ||
      timers.some(event => event.sessionIndex === undefined) ||
      Math.abs(start.tMs - session.startMs) > DETAIL_CLOCK_TOLERANCE_MS ||
      Math.abs(end.tMs - endMs) > DETAIL_CLOCK_TOLERANCE_MS) return;

  const pairs: NormalizedDetail["pauseIntervals"] = [];
  let pausedMs = 0;
  for (let i = 1; i < timers.length - 1; i += 2) {
    const stop = timers[i];
    const resume = timers[i + 1];
    if (i + 1 >= timers.length - 1 || !stopEvent(stop) || resume.eventType !== "start" ||
        !isWithinSessionPause(session, stop.tMs, resume.tMs)) return;
    pairs.push({ fromMs: stop.tMs, toMs: resume.tMs, fromEventOrdinal: stop.ordinal, toEventOrdinal: resume.ordinal });
    pausedMs += resume.tMs - stop.tMs;
  }
  if (!pauseDurationAgrees(session, pausedMs, true)) return;
  return pairs;
}

const channels = {
  gps: "latDeg", hr: "hrBpm", distance: "distanceM", speed: "speedMps", altitude: "altitudeM",
  cadence: "cadenceSpm", power: "powerW", stepLength: "stepLengthM", groundContact: "groundContactMs",
  verticalOscillation: "verticalOscillationCm", verticalRatio: "verticalRatioPct",
} as const satisfies Record<DetailChannel, keyof DetailRecord>;

function channelCoverage(records: DetailRecord[], field: keyof DetailRecord) {
  const validCount = records.reduce((count, record) => count + Number(record[field] !== undefined), 0);
  return { validCount, eligibleRecordCount: records.length, availability: validCount ? "measured" : "missing" } as const;
}

/** Canonical UTF-8 JSON of a validated v1 envelope, independent of chunk layout. */
export function serializeNormalizedFitDetail(detail: NormalizedDetail): string {
  return JSON.stringify(detail, (_key, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
      : value);
}

function exceedsSectionLimits(input: FitActivityProjection) {
  return (["records", "sessions", "laps", "events"] as const).some(section => input[section].length > fitLimits[section]);
}

/** Maps a bounded SDK projection or an independently constructed test fixture. */
export function normalizeFitProjection(input: FitActivityProjection): FitNormalizationResult {
  if (exceedsSectionLimits(input)) return held("limit");
  const source = input.sessions[0];
  if (input.manual || input.environment !== "outdoor" || input.sessions.length !== 1 ||
      (input.reportedSessions !== undefined && input.reportedSessions !== 1) || source.sport !== 1 ||
      ![undefined, 0, 2].includes(source.subSport) || !input.records.length) return held("activity");
  const result = normalizeSingleSession(input, "running", outdoorSubtype(source.subSport));
  if (result.status === "held") return result;
  const { detail } = result;
  const json = serializeNormalizedFitDetail(detail);
  return {
    status: "normalized",
    detail,
    evidence: { ...fitNormalizationPolicy, normalizedBytes: Buffer.byteLength(json),
      normalizedSha256: createHash("sha256").update(json).digest("hex") },
  };
}

function outdoorSubtype(subSport: number | undefined) {
  return subSport === 2 ? "street" : subSport === 0 ? "generic" : undefined;
}

/** A session stands on its own. Preserve a complete device list or discard it as a unit. */
function mapDeviceLaps(input: FitActivityProjection, session: DetailSession, running: boolean): DeviceLap[] {
  const { firstLapIndex, numLaps } = input.sessions[0];
  if (numLaps !== undefined && numLaps !== input.laps.length) return [];
  const hasLapRange = firstLapIndex !== undefined && numLaps !== undefined;
  const laps: DeviceLap[] = [];
  for (const [i, lap] of input.laps.entries()) {
    if (lap.index === undefined || (firstLapIndex !== undefined && lap.index !== firstLapIndex + i)) return [];
    const fields = mapSummary(lap, running);
    if (!fields) return [];
    laps.push(withoutMissing({
      ...fields,
      lapIndex: lap.index,
      sessionIndex: hasLapRange ? session.sessionIndex : undefined,
      distanceM: lap.distanceM,
      derivedEndMs: fields.startMs + durationMs(fields.elapsedSeconds)!,
    }));
  }
  return deviceLapsIssue(laps, session.sessionIndex) ? [] : laps;
}

function normalizeSingleSession(input: FitActivityProjection, sport: "running" | NonRun, subtype?: string):
  { status: "mapped"; detail: NormalizedDetail } | Failure {
  const source = input.sessions[0];
  const running = sport === "running";
  const summary = mapSummary(source, running);
  if (!summary || summary.elapsedSeconds === 0) return held("clock");
  if (summary.elapsedSeconds > fitLimits.elapsedSeconds) return held("limit");
  const session: DetailSession = withoutMissing({
    ...summary,
    sessionIndex: source.index ?? 0,
    sport,
    subtype,
    recordedDistanceM: source.distanceM,
  });
  const endMs = session.startMs + durationMs(session.elapsedSeconds)!;
  const inSession = (tMs: number) => tMs >= session.startMs - DETAIL_CLOCK_TOLERANCE_MS && tMs <= endMs + DETAIL_CLOCK_TOLERANCE_MS;

  const laps = mapDeviceLaps(input, session, running);

  const events: DetailEvent[] = [];
  const sessionTimerGroup = input.events.every(event => event.event !== 0 || (event.group ?? 0) === 0);
  const ordinals = new Set<number>();
  for (const row of input.events) {
    const tMs = utcMs(row.timestamp, row.timestampMs);
    if (tMs === undefined) return held("clock");
    if (!enumValue(row.event) || !enumValue(row.eventType)) return held("measurements");
    const timer = row.event === 0;
    events.push(withoutMissing({
      ordinal: row.ordinal,
      tMs,
      type: timer ? "timer" : `fit-event-${row.event}`,
      eventType: (timer ? timerEventTypes.get(row.eventType) : undefined) ?? `fit-type-${row.eventType}`,
      sessionIndex: timer && sessionTimerGroup && inSession(tMs) ? session.sessionIndex : undefined,
    }));
    ordinals.add(row.ordinal);
  }

  let recordBytes = 0;
  const records: DetailRecord[] = [];
  for (const row of input.records) {
    const tMs = utcMs(row.timestamp, row.timestampMs);
    if (tMs === undefined || !inSession(tMs)) return held("clock");
    if (ordinals.has(row.ordinal) ||
        (row.positionLat !== undefined && !Number.isInteger(row.positionLat)) ||
        (row.positionLong !== undefined && !Number.isInteger(row.positionLong))) return held("measurements");
    const record = mapRecord(row, tMs, running);
    // Account for each serialized row before assembling the full envelope.
    recordBytes += Buffer.byteLength(JSON.stringify(record)) + 1;
    if (recordBytes > fitLimits.normalizedBytes) return held("limit");
    records.push(record);
  }

  const pauses = resolvePauses(session, endMs, events.filter(event => event.type === "timer"));
  const coverage: NormalizedDetail["coverage"] = {
    gps: channelCoverage(records, channels.gps),
    hr: channelCoverage(records, channels.hr),
    pauseState: pauses === undefined ? "unresolved" : "resolved",
  };
  for (const channel of Object.keys(channels) as DetailChannel[]) {
    if (channel !== "gps" && channel !== "hr") coverage[channel] = channelCoverage(records, channels[channel]);
  }
  const detail: NormalizedDetail = {
    schemaVersion: 1, records, laps, sessions: [session], events, pauseIntervals: pauses ?? [], coverage,
  };
  if (recordIssue(records) || structureIssue(detail) || coverageIssue(records, coverage, records.length, true)) {
    return held("measurements");
  }
  const sectionBytes = Buffer.byteLength(JSON.stringify({ ...detail, records: [] }));
  if (sectionBytes + Math.max(0, recordBytes - 1) > fitLimits.normalizedBytes) return held("limit");
  return { status: "mapped", detail };
}

/** The discovery type supplies the label. Only the FIT sport identifies a run. */
export function normalizeRunKind(input: Omit<FitActivityProjection, "environment">, kind: GarminRunKind):
  { status: "mapped"; detail: NormalizedDetail } | Failure {
  const indoor = garminRunKinds[kind].route === "never";
  const projection: FitActivityProjection = { ...input, environment: indoor ? "indoor" : "outdoor" };
  if (exceedsSectionLimits(projection)) return held("limit");
  if (input.manual || input.sessions.length !== 1 || input.reportedSessions !== 1 || input.sessions[0].sport !== 1)
    return held("activity");
  const records = input.records.map(row => {
    const { positionLat: lat, positionLong: lon } = row;
    if (!indoor && lat !== undefined && lon !== undefined && Number.isInteger(lat) && Number.isInteger(lon) &&
        Math.abs(lat) <= 2 ** 30 && lon >= -(2 ** 31) && lon < 0x7fffffff) return row;
    return { ...row, positionLat: undefined, positionLong: undefined };
  });
  return normalizeSingleSession({ ...projection, records }, "running",
    kind === "treadmill_run" ? "treadmill" : outdoorSubtype(input.sessions[0].subSport));
}

/** Limit the stored v2 detail to clocks, heart rate, and optional ride measurements.
 * Filter before computing coverage or serializing sessions, laps and samples. */
function nonRunProjection(input: FitActivityProjection, kind: "hiit" | "cycling"): FitActivityProjection {
  const ride = kind === "cycling";
  const summary = (row: FitSummary) => ({
    startTime: row.startTime, timestamp: row.timestamp, timestampMs: row.timestampMs,
    elapsedSeconds: row.elapsedSeconds, timerSeconds: row.timerSeconds,
    avgHeartRate: row.avgHeartRate, maxHeartRate: row.maxHeartRate,
    distanceM: ride && row.distanceM !== 0 ? row.distanceM : undefined,
    avgSpeedMps: ride ? row.avgSpeedMps : undefined, enhancedAvgSpeedMps: ride ? row.enhancedAvgSpeedMps : undefined,
  });
  return {
    ...input,
    sessions: input.sessions.map(row => ({
      ...summary(row), index: row.index, sport: row.sport, subSport: row.subSport,
      firstLapIndex: row.firstLapIndex, numLaps: row.numLaps,
    })),
    laps: input.laps.map(row => ({ ...summary(row), index: row.index })),
    records: input.records.map(row => ({
      ordinal: row.ordinal, timestamp: row.timestamp, timestampMs: row.timestampMs, heartRate: row.heartRate,
      distanceM: ride ? row.distanceM : undefined, speedMps: ride ? row.speedMps : undefined,
      enhancedSpeedMps: ride ? row.enhancedSpeedMps : undefined,
    })),
  };
}

/** Production mapping for an added activity. The
 * caller has already matched the file to Garmin's own totals. */
export function normalizeAddedKind(input: Omit<FitActivityProjection, "environment">, kind: GarminAddedKind) {
  const projection = { ...input, environment: "indoor" } as const;
  if (exceedsSectionLimits(projection)) return held("limit");
  if (input.manual || input.sessions.length !== 1 || input.reportedSessions !== 1) return held("activity");
  const { sport, subSport } = projection.sessions[0];
  const matches = kind === "treadmill_run" ? sport === 1 && subSport === 1 : fitNonRun(sport, subSport) === kind;
  if (!matches) return held("activity");
  if (kind === "hiit" || kind === "cycling") return normalizeSingleSession(nonRunProjection(projection, kind), kind);
  return normalizeSingleSession(projection, kind === "treadmill_run" ? "running" : kind,
    kind === "treadmill_run" ? "treadmill" : undefined);
}

function candidateActivityClass(input: FitWorkoutCandidateInput): FitWorkoutClass | undefined {
  const { sport, subSport } = input.sessions[0];
  const nonRun = fitNonRun(sport, subSport);
  if (nonRun) return nonRun;
  if (sport !== 1) return;
  if (subSport === 1 && input.environment === "indoor") return "treadmill";
  if (input.environment === "outdoor" && [undefined, 0, 2].includes(subSport)) {
    return input.structured || input.workoutSteps?.length ? "structured-running" : "outdoor-running";
  }
}

const maxWorkoutSteps = 1_024;

/** Fixture-only measurement path. It has no staging evidence or publication caller. */
export function normalizeFitWorkoutCandidate(input: FitWorkoutCandidateInput): NormalizedFitWorkoutCandidate | Failure {
  const steps = input.workoutSteps ?? [];
  if (exceedsSectionLimits(input) || steps.length > maxWorkoutSteps) return held("limit");
  if (input.manual !== false || input.sessions.length !== 1 || input.reportedSessions !== 1 ||
      typeof input.structured !== "boolean" || !["outdoor", "indoor", "unknown"].includes(input.environment)) return held("activity");
  const activityClass = candidateActivityClass(input);
  if (!activityClass) return held("activity");
  const workoutSteps: DeviceWorkoutStep[] = [];
  for (const step of steps) {
    const { stepIndex, prescribedDuration } = step;
    if (!Number.isSafeInteger(stepIndex) || stepIndex < 0 || stepIndex >= 0xffff ||
        (workoutSteps.length && stepIndex <= workoutSteps[workoutSteps.length - 1].stepIndex)) return held("measurements");
    if (prescribedDuration) {
      const { unit, value } = prescribedDuration;
      if (!["s", "m"].includes(unit) || !Number.isFinite(value) || value <= 0) return held("measurements");
      workoutSteps.push({ stepIndex, prescribedDuration: { unit, value } });
    } else {
      workoutSteps.push({ stepIndex });
    }
  }
  const sport = activityClass === "outdoor-running" || activityClass === "structured-running" || activityClass === "treadmill"
    ? "running" : activityClass;
  const subtype = activityClass === "treadmill" ? "treadmill" :
    sport === "running" ? outdoorSubtype(input.sessions[0].subSport) : undefined;
  const result = sport === "hiit" || sport === "cycling"
    ? normalizeAddedKind(input, sport) : normalizeSingleSession(input, sport, subtype);
  if (result.status === "held") return result;
  return { status: "candidate", activityClass, environment: input.environment, sourceProvider: "garmin",
    detail: result.detail, workoutSteps };
}
