import type { RoutePoint } from "@/services/routes";
import type {
  DetailChannel, DetailProjection, DetailRecord, DeviceLap, DetailSession, GeometryPoint,
  MileHR, NormalizedDetail, Observations,
} from "@/types/workoutDetail";
import { isRoutePresent } from "./routeAvailability.ts";

const channels = {
  gps: "latDeg", distance: "distanceM", speed: "speedMps", altitude: "altitudeM",
  hr: "hrBpm", cadence: "cadenceSpm", power: "powerW", stepLength: "stepLengthM",
  groundContact: "groundContactMs", verticalOscillation: "verticalOscillationCm", verticalRatio: "verticalRatioPct",
} as const satisfies Record<DetailChannel, keyof DetailRecord>;
const channelNames = Object.keys(channels) as DetailChannel[];
export const DETAIL_CLOCK_TOLERANCE_MS = 1_000;

function onlyFields(row: object, allowed: readonly string[]) {
  return Object.keys(row).every(key => allowed.includes(key));
}

const recordFields = ["ordinal", "tMs", "lonDeg", ...Object.values(channels)];
const summaryFields = ["startMs", "summaryTimestampMs", "timerSeconds", "elapsedSeconds", "avgHeartRate",
  "maxHeartRate", "cadenceSPM", "reportedSpeedMps", "elevationGainM", "elevationLossM", "avgPowerW",
  "maxPowerW", "stepLengthM", "groundContactMs", "verticalOscillationCm", "verticalRatioPct"];

export function validCount(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}
function instant(ms: number) {
  return Number.isSafeInteger(ms) && Number.isFinite(new Date(ms).getTime());
}
function nonnegative(n: number) {
  return Number.isFinite(n) && n >= 0;
}
function label(s: string) {
  return typeof s === "string" && s.trim().length > 0;
}

function ordered(rows: { ordinal: number; tMs: number }[]) {
  return rows.every((r, i) => validCount(r.ordinal) && instant(r.tMs) &&
    (!i || (r.ordinal > rows[i - 1].ordinal && r.tMs >= rows[i - 1].tMs)));
}

/** Keep source order, including equal-time records. Never repair malformed observations. */
export function recordIssue(records: DetailRecord[]): string | undefined {
  if (!ordered(records)) return "record timestamp or ordinal order";
  for (const r of records) {
    if (!onlyFields(r, recordFields)) return "unexpected record field";
    if ((r.latDeg === undefined) !== (r.lonDeg === undefined)) return "incomplete coordinate pair";
    if (r.lonDeg !== undefined && (!Number.isFinite(r.lonDeg) || Math.abs(r.lonDeg) > 180)) return "longitude";
    if (r.latDeg !== undefined && (!Number.isFinite(r.latDeg) || Math.abs(r.latDeg) > 90)) return "latitude";
    for (const channel of channelNames) {
      const n = r[channels[channel]];
      if (n === undefined) continue;
      if (!Number.isFinite(n)) return "non-finite " + channel;
      if (channel === "hr" && n <= 0) return "nonpositive HR";
      if (channel !== "altitude" && channel !== "gps" && n < 0) return "negative " + channel;
    }
  }
}

function validSummary(row: DeviceLap | DetailSession) {
  const measures = [row.cadenceSPM, row.reportedSpeedMps, row.elevationGainM, row.elevationLossM, row.avgPowerW, row.maxPowerW, row.stepLengthM, row.groundContactMs,
    row.verticalOscillationCm, row.verticalRatioPct];
  return instant(row.startMs) && (row.summaryTimestampMs === undefined || instant(row.summaryTimestampMs)) &&
    nonnegative(row.timerSeconds) && nonnegative(row.elapsedSeconds) && row.timerSeconds <= row.elapsedSeconds &&
    [row.avgHeartRate, row.maxHeartRate].every(value => value === undefined || (Number.isFinite(value) && value > 0)) &&
    (row.avgHeartRate === undefined || row.maxHeartRate === undefined || row.avgHeartRate <= row.maxHeartRate) &&
    measures.every(value => value === undefined || nonnegative(value)) &&
    (row.avgPowerW === undefined || row.maxPowerW === undefined || row.avgPowerW <= row.maxPowerW);
}

export function isWithinSessionPause(session: DetailSession, fromMs: number, toMs: number) {
  return fromMs >= session.startMs && toMs > fromMs && (toMs - session.startMs) / 1_000 <= session.elapsedSeconds;
}

export function pauseDurationAgrees(session: DetailSession, pairedMs: number, resolved: boolean) {
  const reportedMs = Math.round(session.elapsedSeconds * 1_000) - Math.round(session.timerSeconds * 1_000);
  if (reportedMs === 0) return pairedMs === 0;
  return resolved
    ? pairedMs > 0 && Math.abs(pairedMs - reportedMs) <= DETAIL_CLOCK_TOLERANCE_MS
    : pairedMs <= reportedMs + DETAIL_CLOCK_TOLERANCE_MS;
}

/** Shared by FIT ingestion and strict stored-detail validation. */
export function deviceLapsIssue(laps: readonly DeviceLap[], sessionIndex?: number): string | undefined {
  const indices = new Set<number>();
  for (const lap of laps) {
    if (!onlyFields(lap, [...summaryFields, "lapIndex", "sessionIndex", "distanceM", "derivedEndMs"])) return "lap fields";
    if (!validSummary(lap) || !validCount(lap.lapIndex) || indices.has(lap.lapIndex) ||
        (lap.sessionIndex !== undefined && lap.sessionIndex !== sessionIndex) ||
        (lap.distanceM !== undefined && !nonnegative(lap.distanceM)) ||
        (lap.derivedEndMs !== undefined && (!instant(lap.derivedEndMs) || lap.derivedEndMs < lap.startMs))) return "lap";
    indices.add(lap.lapIndex);
  }
}

/** Validate references and reported boundaries without assigning any record to a lap or pause. */
export function structureIssue(detail: Omit<NormalizedDetail, "records">): string | undefined {
  const { sessions, laps, events, pauseIntervals, coverage } = detail;
  if (!onlyFields(coverage, ["pauseState", ...channelNames])) return "unexpected coverage field";
  if (coverage.pauseState !== "resolved" && coverage.pauseState !== "unresolved") return "pause state";
  const sessionForPauses = sessions[0];
  const knownSession = (index?: number) => index === undefined || index === sessionForPauses?.sessionIndex;
  for (const session of sessions) {
    if (!onlyFields(session, [...summaryFields, "sessionIndex", "sport", "subtype", "recordedDistanceM", "zones"]) ||
        (session.subtype !== undefined && !label(session.subtype))) return "session fields";
    if (!validSummary(session) || !validCount(session.sessionIndex) || !label(session.sport) ||
        (session.recordedDistanceM !== undefined && !nonnegative(session.recordedDistanceM))) return "session";
    const zones = session.zones;
    if (zones !== undefined && (!onlyFields(zones, ["mode", "thresholds", "secondsByBin"]) ||
      !Array.isArray(zones.thresholds) || !Array.isArray(zones.secondsByBin) || !label(zones.mode) || zones.thresholds.length > 100 || zones.secondsByBin.length !== zones.thresholds.length + 1 ||
      !zones.thresholds.every((n, i, a) => nonnegative(n) && (!i || n > a[i - 1])) ||
      !zones.secondsByBin.every(nonnegative))) return "session zones";
  }
  const lapIssue = deviceLapsIssue(laps, sessionForPauses?.sessionIndex);
  if (lapIssue) return lapIssue;
  if (!ordered(events) || events.some(e =>
    !onlyFields(e, ["ordinal", "tMs", "type", "eventType", "sessionIndex"]) || !label(e.type) || !label(e.eventType) || !knownSession(e.sessionIndex))) return "event";
  const byOrdinal = new Map(events.map(event => [event.ordinal, event]));
  const timers = events.filter(event => event.type === "timer");
  const timerPositions = new Map(timers.map((event, i) => [event.ordinal, i]));
  const paired = new Set<number>();
  let lastEnd = -Infinity;
  let pairedMs = 0;
  for (const pause of pauseIntervals) {
    const from = byOrdinal.get(pause.fromEventOrdinal);
    const to = byOrdinal.get(pause.toEventOrdinal);
    if (!onlyFields(pause, ["fromMs", "toMs", "fromEventOrdinal", "toEventOrdinal"])) return "pause fields";
    if (!sessionForPauses || !from || !to || from.sessionIndex === undefined || from.sessionIndex !== to.sessionIndex ||
      from.type !== "timer" || to.type !== "timer" || !["stop", "stopAll"].includes(from.eventType) || to.eventType !== "start" ||
      from.ordinal >= to.ordinal || from.tMs !== pause.fromMs || to.tMs !== pause.toMs || pause.fromMs < lastEnd ||
      !isWithinSessionPause(sessionForPauses, pause.fromMs, pause.toMs)) return "pause interval";
    if (timerPositions.get(to.ordinal) !== timerPositions.get(from.ordinal)! + 1 ||
        paired.has(from.ordinal) || paired.has(to.ordinal)) return "ambiguous pause interval";
    paired.add(from.ordinal);
    paired.add(to.ordinal);
    lastEnd = pause.toMs;
    pairedMs += pause.toMs - pause.fromMs;
  }
  if (coverage.pauseState === "resolved") {
    // A claimed resolution may retain the recording's opening start and terminal stop.
    // Other timer transitions need explicit, same-session evidence from the fixture.
    const ambiguous = timers.some((event, i) => {
      if (event.sessionIndex === undefined) return true;
      if (paired.has(event.ordinal)) return false;
      if (i === 0 && event.eventType === "start") return false;
      return i !== timers.length - 1 || !["stop", "stopAll"].includes(event.eventType);
    });
    if (ambiguous) return "unresolved timer events";
  }
  if (sessionForPauses && !pauseDurationAgrees(sessionForPauses, pairedMs, coverage.pauseState === "resolved")) {
    return "pause clock";
  }
}

export function coverageIssue(
  records: DetailRecord[], coverage: NormalizedDetail["coverage"], expectedRecords: number, exhausted: boolean,
) {
  for (const channel of channelNames) {
    const field = channels[channel];
    const count = records.reduce((total, r) => total + Number(r[field] !== undefined), 0);
    const evidence = coverage[channel];
    if (evidence === undefined && !count && channel !== "gps" && channel !== "hr") continue;
    if (!evidence || !onlyFields(evidence, ["validCount", "eligibleRecordCount", "availability", "source", "sensorRole"]) ||
        (evidence.source !== undefined && !label(evidence.source)) ||
        (evidence.sensorRole !== undefined && !label(evidence.sensorRole)) ||
        !validCount(evidence.validCount) || evidence.validCount < count || (exhausted && evidence.validCount !== count) ||
        !validCount(evidence.eligibleRecordCount) ||
        evidence.eligibleRecordCount < evidence.validCount || evidence.eligibleRecordCount > expectedRecords ||
        evidence.availability !== (evidence.validCount ? "measured" : "missing")) return "coverage: " + channel;
  }
}

export function displayGeometry(records: DetailRecord[]): GeometryPoint[] {
  return records.flatMap(r => r.latDeg === undefined || r.lonDeg === undefined ? [] : [{
    index: r.ordinal, timestamp: new Date(r.tMs).toISOString(), lat: r.latDeg, lng: r.lonDeg,
    ...(r.altitudeM === undefined ? {} : { altitude: r.altitudeM }), speed: r.speedMps ?? null, hr: r.hrBpm ?? null,
  }]);
}

export function observations<T>(values: T[]): Observations<T> {
  return values.length ? { status: "available", values } : { status: "unavailable" };
}

function distanceBreaks(records: DetailRecord[]): DetailProjection["distanceBreaks"] {
  const breaks: DetailProjection["distanceBreaks"] = [];
  let previous: number | undefined;
  let afterMissing = false;
  for (const { ordinal, distanceM } of records) {
    if (distanceM === undefined) {
      afterMissing = previous !== undefined;
      continue;
    }
    const reset = previous !== undefined && distanceM < previous;
    if (reset || afterMissing) breaks.push({ ordinal, reset, afterMissing });
    previous = distanceM;
    afterMissing = false;
  }
  return breaks;
}

/** Called only after the whole generation passes validation. No sampling or per-mile derivation. */
export function projectComplete(detail: NormalizedDetail, mileHR: MileHR[]): DetailProjection {
  const points = displayGeometry(detail.records);
  const withAltitude = (point: GeometryPoint): point is RoutePoint => point.altitude !== undefined;
  return {
    geometry: observations(points),
    distanceBreaks: distanceBreaks(detail.records),
    altitudeRoute: isRoutePresent(points.length) && points.every(withAltitude) ? observations(points) : { status: "unavailable" },
    hrStream: observations(detail.records.flatMap(r => r.hrBpm === undefined ? [] : [{
      timestamp: new Date(r.tMs).toISOString(), hr: r.hrBpm,
    }])),
    mileHR: observations(mileHR.filter(row => row.sampleCount >= 2).map(({ mile, avgBpm, sampleCount }) => ({ mile, avgBpm, sampleCount }))),
  };
}
