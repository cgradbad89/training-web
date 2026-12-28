// Shared by the bounded FIT thread and offline fixtures. Never accept a caller's
// environment as evidence. Only the observed path is used for classification.
import { fitDecoder, fitLimits } from "./fitLimits.mjs";
import { normalizeAddedKind, normalizeFitProjection, normalizeRunKind, type FitActivityProjection } from "./fitNormalization.ts";
import { garminRunKinds, type GarminRunKind, type GarminAddedKind } from "./activityKinds.ts";
import { runLimits } from "./runLimits.ts";
import type { DistanceSource, RouteEvidence } from "@/utils/garminWorkout";
import type { NormalizedDetail } from "@/types/workoutDetail";
import type { FitIntakeEvidence } from "./fitIntake";
import type { GarminNormalizedResult } from "./stagingCodec";

export type Observation = {
  start: number;
  elapsed: number;
  timer: number;
  meters: number;
};
/** Garmin's own totals for an added activity. */
export type AddedObservation = Omit<Observation, "meters"> & { kind: GarminAddedKind; meters?: number };
type SessionComponents = { energy?: import("../../utils/garminMetrics").SessionEnergy };
export type AddedOutcome =
  | SessionComponents & { state: "verified"; detail: NormalizedDetail }
  | { state: "unverified"; reason: "manual" | "original" | "identity" | "conflict" | "clock" };
export type Outcome =
  | SessionComponents & { state: "eligible"; fit: GarminNormalizedResult }
  | { state: "ineligible"; reason: "manual" | "structured" | "multisport" | "unsupported" }
  | { state: "uncertain"; reason: "identity" | "clock" | "route" | "conflict" | "original" };
type Point = { lat: number; lon: number; time: number };
const radians = Math.PI / 2 ** 31;
function meters(a: Point, b: Point) {
  const h =
    Math.sin((b.lat - a.lat) / 2) ** 2 +
    Math.cos(a.lat) * Math.cos(b.lat) * Math.sin((b.lon - a.lon) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function routeSupported(
  points: number,
  movements: number,
  radius: number,
  path: number,
  recorded: number,
) {
  return (
    points >= 12 &&
    movements >= 8 &&
    radius >= 40 &&
    path >= 100 &&
    path >= recorded * 0.6 &&
    path <= recorded * 1.4
  );
}
export const distinctPosition = (distance: number) => distance >= 3;
export function plausibleLeg(seconds: number, distance: number) {
  return seconds > 0 && seconds <= 30 && distance <= 12 + 10 * seconds;
}
const epoch = Date.UTC(1989, 11, 31);
type Pauses = readonly { fromMs: number; toMs: number }[];
function route(rows: FitActivityProjection["records"], start: number, end: number, distance: number, pauses: Pauses = []) {
  // The normalizer emits ordered, nonoverlapping stop/resume intervals only
  // when the session timer corroborates them. Count just their intersection.
  function movingGap(from: number, to: number) {
    let gap = to - from;
    if (gap > 30_000) for (const p of pauses)
      gap -= Math.max(0, Math.min(to, p.toMs) - Math.max(from, p.fromMs));
    return gap;
  }
  let first: Point | undefined, last: Point | undefined;
  const anchors: Point[] = [];
  let count = 0,
    radius = 0,
    path = 0;
  for (const r of rows) {
    if (r.positionLat === undefined && r.positionLong === undefined) continue;
    const { positionLat: lat, positionLong: lon, timestamp } = r;
    if (
      lat === undefined ||
      lon === undefined ||
      timestamp === undefined ||
      !Number.isInteger(lat) ||
      !Number.isInteger(lon) ||
      !Number.isInteger(timestamp) ||
      Math.abs(lat) > 2 ** 30 ||
      lon < -(2 ** 31) ||
      lon >= 0x7fffffff
    )
      return false;
    const time = epoch + timestamp * 1000 + (r.timestampMs ?? 0);
    if (!Number.isSafeInteger(time) || time < start - 1000 || time > end + 1000) return false;
    const point = { lat: lat * radians, lon: lon * radians, time };
    first ??= point;
    // Cap the comparison set. Returning to the same two points is not progress.
    if (anchors.length < 9 && anchors.every((p) => distinctPosition(meters(p, point)))) anchors.push(point);
    if (last) {
      const length = meters(last, point);
      const gap = movingGap(last.time, time);
      if (gap === 0 && time > last.time ? length > 12 : !plausibleLeg(gap / 1000, length)) return false;
      path += length;
      radius = Math.max(radius, meters(first, point));
    }
    last = point;
    count++;
  }
  return (
    !!first &&
    !!last &&
    movingGap(start, first.time) <= 30000 &&
    movingGap(last.time, end) <= 30000 &&
    routeSupported(count, anchors.length - 1, radius, path, distance)
  );
}

export function assessProjection(
  input: Omit<FitActivityProjection, "environment">,
  structured: boolean,
  observed: Observation,
  intake: FitIntakeEvidence,
): Outcome {
  const uncertain = (reason: Extract<Outcome, { state: "uncertain" }>["reason"]): Outcome => ({
    state: "uncertain",
    reason,
  });
  if (input.manual) return { state: "ineligible", reason: "manual" };
  if (structured) return { state: "ineligible", reason: "structured" };
  if (
    input.reportedSessions !== input.sessions.length ||
    intake.counts.sessions !== input.sessions.length ||
    !input.sessions.length ||
    intake.counts.records !== input.records.length ||
    input.records.length > fitLimits.records
  )
    return uncertain("original");
  if (input.sessions.length > 1) return { state: "ineligible", reason: "multisport" };
  const s = input.sessions[0];
  if (s.sport !== 1) return uncertain("conflict");
  if (![undefined, 0, 2].includes(s.subSport)) return { state: "ineligible", reason: "unsupported" };
  const { start, elapsed, timer, meters: distance } = observed;
  if (s.startTime === undefined || epoch + s.startTime * 1000 !== start) return uncertain("identity");
  if (
    ![elapsed, timer, distance].every((n) => Number.isFinite(n) && n > 0) ||
    s.elapsedSeconds === undefined ||
    s.timerSeconds === undefined ||
    s.distanceM === undefined ||
    timer > elapsed ||
    elapsed > fitLimits.elapsedSeconds ||
    Math.abs(s.elapsedSeconds - elapsed) > 0.001000001 ||
    Math.abs(s.timerSeconds - timer) > 0.001000001 ||
    Math.abs(s.distanceM - distance) > 0.010000001
  )
    return uncertain("clock");
  if (
    s.distanceM > 10 * s.timerSeconds ||
    !route(input.records, start, start + Math.round(s.elapsedSeconds * 1000), s.distanceM)
  )
    return uncertain("route");
  const normalized = normalizeFitProjection({ ...input, environment: "outdoor" });
  // V1 staging requires one retained lap per wire message. Let the all-runs
  // decoder reuse this projection for v3 if the device list was incomplete.
  if (normalized.status !== "normalized" || normalized.detail.laps.length !== input.laps.length ||
      normalized.detail.laps.length !== intake.counts.laps ||
      (s.numLaps !== undefined && normalized.detail.laps.length !== s.numLaps)) return uncertain("original");
  return {
    state: "eligible",
    fit: {
      ...normalized,
      evidence: {
        ...normalized.evidence,
        ...intake,
        parserVersion: fitDecoder.parserVersion,
        decoderProfileVersion: fitDecoder.profileVersion,
        decoderCommit: fitDecoder.commit,
      },
    },
  };
}

/**
 * Check that an original file is the one activity Garmin described. These kinds
 * have no route to prove, so the file's sport, start, clocks and (for a
 * treadmill) distance have to agree with Garmin's totals. A linked workout does
 * not disqualify them. Any position is dropped before the detail is stored.
 */
export function assessAddedKind(
  input: Omit<FitActivityProjection, "environment">,
  observed: AddedObservation,
  intake: FitIntakeEvidence,
): AddedOutcome {
  const unverified = (reason: Extract<AddedOutcome, { state: "unverified" }>["reason"]): AddedOutcome =>
    ({ state: "unverified", reason });
  if (input.manual) return unverified("manual");
  if (input.reportedSessions !== 1 || input.sessions.length !== 1 || intake.counts.sessions !== 1 ||
    intake.counts.records !== input.records.length) return unverified("original");
  const { kind, start, elapsed, timer, meters: distance } = observed;
  const s = input.sessions[0];
  if (s.startTime === undefined || epoch + s.startTime * 1000 !== start) return unverified("identity");
  const agrees = (recorded: number | undefined, reported: number | undefined, tolerance: number) =>
    recorded !== undefined && reported !== undefined && Number.isFinite(reported) && reported > 0 &&
    Math.abs(recorded - reported) <= tolerance;
  if (!agrees(s.elapsedSeconds, elapsed, 0.001000001) || !agrees(s.timerSeconds, timer, 0.001000001) ||
    timer > elapsed || elapsed > fitLimits.elapsedSeconds) return unverified("clock");
  if (kind === "treadmill_run" && (!agrees(s.distanceM, distance, 0.010000001) || s.distanceM! > 10 * timer))
    return unverified("clock");
  // A stationary ride can lack distance. Only the recorded FIT total is published.
  if (kind === "cycling" && s.distanceM !== undefined && (!Number.isFinite(s.distanceM) || s.distanceM < 0))
    return unverified("original");
  const normalized = normalizeAddedKind({
    ...input, records: input.records.map(row => ({ ...row, positionLat: undefined, positionLong: undefined })),
  }, kind);
  if (normalized.status === "held") return unverified(normalized.code === "activity" ? "conflict" : "original");
  return { state: "verified", detail: normalized.detail };
}

export type RunObservation = Observation & { kind: GarminRunKind };
export type RunRefusal = "identity" | "multisport" | "not_running" | "clock" | "distance" | "speed" | "file" | "limit";
export type RunOutcome =
  | SessionComponents & { state: "verified"; detail: NormalizedDetail; structured: boolean; route: RouteEvidence; distanceSource: DistanceSource }
  | { state: "refused"; reason: RunRefusal };

export function routeEvidence(records: FitActivityProjection["records"], pauses: Pauses,
  startMs: number, endMs: number, distanceM: number): RouteEvidence {
  return route(records, startMs, endMs, distanceM, pauses) ? "verified" : "unverified";
}

export function assessRun(
  input: Omit<FitActivityProjection, "environment">, structured: boolean,
  observed: RunObservation, intake: FitIntakeEvidence,
): RunOutcome {
  const refuse = (reason: RunRefusal): RunOutcome => ({ state: "refused", reason });
  if (input.manual || intake.counts.records !== input.records.length) return refuse("file");
  if (input.reportedSessions !== 1 || input.sessions.length !== 1 || intake.counts.sessions !== 1)
    return refuse("multisport");
  const s = input.sessions[0];
  const { start, elapsed, timer, meters: distance, kind } = observed;
  if (s.sport !== 1) return refuse("not_running");
  if (s.startTime === undefined || epoch + s.startTime * 1000 !== start) return refuse("identity");
  if (s.elapsedSeconds === undefined || s.timerSeconds === undefined ||
      ![elapsed, timer, s.elapsedSeconds, s.timerSeconds].every(n => Number.isFinite(n) && n > 0) ||
      timer > elapsed || Math.abs(s.elapsedSeconds - elapsed) > 0.001000001 ||
      Math.abs(s.timerSeconds - timer) > 0.001000001) return refuse("clock");
  if (s.distanceM === undefined || ![distance, s.distanceM].every(n => Number.isFinite(n) && n > 0))
    return refuse("distance");
  if (elapsed > runLimits.elapsedSeconds || Math.max(distance, s.distanceM) > runLimits.distanceMeters)
    return refuse("limit");
  if (distance > 10 * s.timerSeconds) return refuse("speed");
  const mapped = normalizeRunKind(input, kind);
  if (mapped.status === "held") return refuse(mapped.code === "limit" || mapped.code === "clock" ? mapped.code : "file");
  const { detail } = mapped;
  return {
    state: "verified", detail, structured,
    route: garminRunKinds[kind].route === "never" ? "none" :
      routeEvidence(input.records, detail.pauseIntervals, start, start + Math.round(s.elapsedSeconds * 1000), distance),
    distanceSource: Math.abs(s.distanceM - distance) > 0.010000001 ? "corrected" : "file",
  };
}
