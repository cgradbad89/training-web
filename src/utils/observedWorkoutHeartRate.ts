import type { HRStreamSample } from "@/services/hrStream";
import type { GeometryPoint, MileHR } from "@/types/workoutDetail";

const METERS_PER_MILE = 1609.344;
const ROUTE_COVERAGE_TOLERANCE = 0.05;
const EARTH_RADIUS_METERS = 6_371_000;

export const MILE_HR_CANDIDATE_METHOD = "observed-mile-hr-spherical-v1";
export const HR_DRIFT_CANDIDATE_METHOD = "observed-half-window-hr-drift-v1";

export interface WorkoutHeartRateBasis {
  workoutId: string;
  publicationRevision?: number;
  activeGeneration?: string;
  startMs: number;
  endMs: number;
  durationSeconds: number;
  recordedDistanceMeters: number | null;
}

type RoutePoint = Pick<GeometryPoint, "lat" | "lng" | "timestamp">;
type DistanceKernel = (from: RoutePoint, to: RoutePoint) => number;

type SampleEvidence = Readonly<{
  complete: boolean;
  samples: readonly HRStreamSample[];
}>;

type RouteEvidence = Readonly<{
  complete: boolean;
  points: readonly RoutePoint[];
}>;

export interface ObservedMileHeartRate extends MileHR {
  distanceMiles: number;
  isPartialMile: boolean;
}

type Coverage = { observedSamples: number; eligibleSamples: number };
type UnavailableReason = "clock" | "distance" | "duration-and-distance" | "route" | "route-coverage" | "heart-rate";

type Candidate<V, C extends Coverage> = {
  method: string;
  basis: WorkoutHeartRateBasis;
  coverage: C;
} & (
  | { status: "available"; value: V }
  | { status: "unavailable"; reason: UnavailableReason }
);

/** Spherical geometry without altitude. Core Location supplies a different
 * kernel in MEA, so crossing times are candidate values pending comparison. */
export function sphericalRouteDistance(from: RoutePoint, to: RoutePoint): number {
  const radians = Math.PI / 180;
  const dLat = (to.lat - from.lat) * radians;
  const dLon = (to.lng - from.lng) * radians;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(from.lat * radians) * Math.cos(to.lat * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, h)));
}

function hasValidWindow(basis: WorkoutHeartRateBasis) {
  return Number.isFinite(basis.startMs) && Number.isFinite(basis.endMs) && basis.endMs > basis.startMs;
}

function observedSamples(basis: WorkoutHeartRateBasis, evidence: SampleEvidence) {
  if (!evidence.complete) return [];
  return evidence.samples.flatMap(({ timestamp, hr }) => {
    const time = Date.parse(timestamp);
    return time >= basis.startMs && time <= basis.endMs && Number.isFinite(hr) && hr > 0
      ? [{ time, hr }]
      : [];
  });
}

function routeSegments(
  basis: WorkoutHeartRateBasis, route: RouteEvidence, distance: DistanceKernel,
) {
  if (!route.complete || route.points.length < 2) return;
  const points = route.points.map(point => ({ point, time: Date.parse(point.timestamp) }));
  if (points.some(({ point, time }) => !(time >= basis.startMs && time <= basis.endMs) ||
      !Number.isFinite(point.lat) || Math.abs(point.lat) > 90 ||
      !Number.isFinite(point.lng) || Math.abs(point.lng) > 180)) return;
  points.sort((a, b) => a.time - b.time);

  const boundaries: number[] = [];
  const segments: { endTime: number; meters: number }[] = [];
  let totalMeters = 0;
  let nextMile = METERS_PER_MILE;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];
    const meters = distance(from.point, to.point);
    if (!Number.isFinite(meters) || meters < 0 || meters > Math.PI * EARTH_RADIUS_METERS) return;
    const previousMeters = totalMeters;
    totalMeters += meters;
    if (!Number.isFinite(totalMeters)) return;
    segments.push({ endTime: to.time, meters });
    while (totalMeters >= nextMile) {
      const fraction = (nextMile - previousMeters) / meters;
      boundaries.push(from.time + fraction * (to.time - from.time));
      nextMile += METERS_PER_MILE;
    }
  }
  // MEA always appends the final route time, even after an exact crossing.
  const lastTime = points[points.length - 1].time;
  boundaries.push(lastTime);
  return { boundaries, segments, lastTime, totalMeters };
}

/** Disabled calculation candidate. Uses sample start instants, native mile
 * crossing ownership and native per-bucket whole-segment distance. */
export function calculateObservedMileHeartRate(
  basis: WorkoutHeartRateBasis, route: RouteEvidence, hr: SampleEvidence,
  distance: DistanceKernel = sphericalRouteDistance,
): Candidate<ObservedMileHeartRate[], Coverage & { routePoints: number; routeMeters: number | null }> {
  const method = MILE_HR_CANDIDATE_METHOD;
  const samples = observedSamples(basis, hr);
  const coverage = {
    routePoints: route.points.length, routeMeters: null as number | null,
    observedSamples: hr.samples.length, eligibleSamples: samples.length,
  };
  const unavailable = (reason: UnavailableReason) =>
    ({ method, basis: { ...basis }, coverage, status: "unavailable", reason } as const);
  if (!hasValidWindow(basis)) return unavailable("clock");
  const recordedMeters = basis.recordedDistanceMeters;
  if (recordedMeters === null || !Number.isFinite(recordedMeters) || recordedMeters < METERS_PER_MILE / 2) {
    return unavailable("distance");
  }
  const geometry = routeSegments(basis, route, distance);
  if (!geometry) return unavailable("route");
  const { boundaries, segments, lastTime, totalMeters } = geometry;
  coverage.routeMeters = totalMeters;
  const allowedGap = (basis.endMs - basis.startMs) * ROUTE_COVERAGE_TOLERANCE;
  if (lastTime < basis.endMs - allowedGap && totalMeters < recordedMeters * (1 - ROUTE_COVERAGE_TOLERANCE)) {
    return unavailable("route-coverage");
  }
  if (samples.length < 2) return unavailable("heart-rate");

  const buckets = boundaries.map(() => ({ samples: 0, total: 0 }));
  let mileIndex = 0;
  for (const sample of samples.sort((a, b) => a.time - b.time)) {
    // Equality belongs to the next bucket. Samples after the route end
    // default to the last bucket if they still belong to the workout.
    while (mileIndex < buckets.length - 1 && sample.time >= boundaries[mileIndex]) mileIndex++;
    const bucket = buckets[mileIndex];
    bucket.samples++;
    bucket.total += sample.hr;
  }
  const value: ObservedMileHeartRate[] = [];
  let segmentIndex = 0;
  for (let index = 0; index < buckets.length; index++) {
    let meters = 0;
    while (segmentIndex < segments.length && segments[segmentIndex].endTime <= boundaries[index]) {
      meters += segments[segmentIndex].meters;
      segmentIndex++;
    }
    const bucket = buckets[index];
    if (bucket.samples === 0) continue;
    const miles = meters / METERS_PER_MILE;
    const avgBpm = Math.round(bucket.total / bucket.samples * 10) / 10;
    if (!Number.isFinite(avgBpm)) return unavailable("heart-rate");
    value.push({
      mile: index + 1, sampleCount: bucket.samples, avgBpm,
      distanceMiles: Math.round(miles * 1000) / 1000,
      isPartialMile: index === buckets.length - 1 && miles < 0.9,
    });
  }
  return { method, basis: { ...basis }, coverage, status: "available", value };
}

/** Proposed sample-mean equivalent. This is independent of GPS and pauses.
 * The midpoint is halfway through workout.duration, even if elapsed is longer. */
export function calculateObservedHeartRateDrift(
  basis: WorkoutHeartRateBasis, hr: SampleEvidence,
): Candidate<{ driftPct: number; firstAvgBpm: number; secondAvgBpm: number },
  Coverage & { firstCount: number; secondCount: number; midpointMs: number | null }> {
  const method = HR_DRIFT_CANDIDATE_METHOD;
  const samples = observedSamples(basis, hr);
  const coverage = {
    observedSamples: hr.samples.length, eligibleSamples: samples.length,
    firstCount: 0, secondCount: 0, midpointMs: null as number | null,
  };
  const unavailable = (reason: UnavailableReason) =>
    ({ method, basis: { ...basis }, coverage, status: "unavailable", reason } as const);
  const duration = basis.durationSeconds;
  const meters = basis.recordedDistanceMeters;
  if (!hasValidWindow(basis) || !Number.isFinite(duration) || duration <= 0 || duration * 1000 > basis.endMs - basis.startMs) {
    return unavailable("clock");
  }
  if (duration < 1_200 && (meters === null || !Number.isFinite(meters) || meters < 2 * METERS_PER_MILE)) {
    return unavailable("duration-and-distance");
  }
  const midpointMs = basis.startMs + duration * 500;
  coverage.midpointMs = midpointMs;
  let firstTotal = 0;
  let secondTotal = 0;
  for (const { time, hr: bpm } of samples) {
    if (time < midpointMs) {
      coverage.firstCount++;
      firstTotal += bpm;
    } else {
      coverage.secondCount++;
      secondTotal += bpm;
    }
  }
  if (!coverage.firstCount || !coverage.secondCount) return unavailable("heart-rate");
  const firstAvgBpm = firstTotal / coverage.firstCount;
  const secondAvgBpm = secondTotal / coverage.secondCount;
  const driftPct = (secondAvgBpm - firstAvgBpm) / firstAvgBpm * 100;
  if (!Number.isFinite(driftPct) || firstAvgBpm <= 0 || secondAvgBpm <= 0) return unavailable("heart-rate");
  return { method, basis: { ...basis }, coverage, status: "available", value: { driftPct, firstAvgBpm, secondAvgBpm } };
}
