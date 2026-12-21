// Shared by the bounded FIT thread and offline fixtures. Never accept a caller's
// environment as evidence. Only the observed path is used for classification.
import { fitDecoder, fitLimits } from "./fitLimits.mjs";
import { normalizeFitProjection, type FitActivityProjection } from "./fitNormalization.ts";
import type { FitIntakeEvidence } from "./fitIntake";
import type { GarminNormalizedResult } from "./stagingCodec";

export type Observation = {
  start: number;
  elapsed: number;
  timer: number;
  meters: number;
};
export type Outcome =
  | { state: "eligible"; fit: GarminNormalizedResult }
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
function route(rows: FitActivityProjection["records"], start: number, end: number, distance: number) {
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
      if (!plausibleLeg((time - last.time) / 1000, length)) return false;
      path += length;
      radius = Math.max(radius, meters(first, point));
    }
    last = point;
    count++;
  }
  return (
    !!first &&
    !!last &&
    first.time - start <= 30000 &&
    end - last.time <= 30000 &&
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
  if (normalized.status !== "normalized") return uncertain("original");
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
