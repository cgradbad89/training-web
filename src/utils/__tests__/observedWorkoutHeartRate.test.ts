import { describe, expect, it } from "vitest";
import type { DetailIdentity, NormalizedDetail } from "@/types/workoutDetail";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import {
  calculateObservedHeartRateDrift, calculateObservedMileHeartRate,
  HR_DRIFT_CANDIDATE_METHOD, MILE_HR_CANDIDATE_METHOD,
  sphericalRouteDistance, type WorkoutHeartRateBasis,
} from "@/utils/observedWorkoutHeartRate";

const mile = 1609.344;
const startMs = Date.UTC(2026, 11, 10, 12);
const iso = (seconds: number) => new Date(startMs + seconds * 1_000).toISOString();
const point = (seconds: number, lng = 0, lat = 0) => ({ timestamp: iso(seconds), lat, lng });
const heartRate = (rows: [number, number][], complete = true) => ({
  complete, samples: rows.map(([seconds, hr]) => ({ timestamp: iso(seconds), hr })),
});
const route = (...points: ReturnType<typeof point>[]) => ({ complete: true, points });
const basis = (durationSeconds: number, distanceMiles: number | null, elapsed = durationSeconds): WorkoutHeartRateBasis => ({
  workoutId: "synthetic-run",
  publicationRevision: 3,
  activeGeneration: "fixture-generation",
  startMs,
  endMs: startMs + elapsed * 1_000,
  durationSeconds,
  recordedDistanceMeters: distanceMiles === null ? null : distanceMiles * mile,
});

describe("provider-neutral mile heart-rate candidate", () => {
  it("uses the next bucket at an exact crossing and keeps samples outside the route but inside the workout", () => {
    const input = basis(110, 1);
    const result = calculateObservedMileHeartRate(input, route(point(100, 1), point(10)), heartRate([
      [5, 130], [99.5, 131.1], [100, 160], [105, 170], [111, 240], [-1, 240],
    ]), () => mile);
    expect(result).toEqual({
      method: MILE_HR_CANDIDATE_METHOD, status: "available", basis: input,
      coverage: { routePoints: 2, routeMeters: mile, observedSamples: 6, eligibleSamples: 4 },
      value: [
        { mile: 1, avgBpm: 130.6, sampleCount: 2, distanceMiles: 1, isPartialMile: false },
        { mile: 2, avgBpm: 165, sampleCount: 2, distanceMiles: 0, isPartialMile: true },
      ],
    });
  });

  it("interpolates multiple mile crossings in one segment and assigns the whole segment at its ending timestamp", () => {
    const result = calculateObservedMileHeartRate(basis(100, 2.5), route(point(0), point(100, 1)), heartRate([
      [0, 100], [39.999, 110], [40, 120], [70, 130], [80, 140], [100, 160],
    ]), () => mile * 2.5);
    expect(result).toMatchObject({
      status: "available",
      value: [
        { mile: 1, avgBpm: 105, sampleCount: 2, distanceMiles: 0, isPartialMile: false },
        { mile: 2, avgBpm: 125, sampleCount: 2, distanceMiles: 0, isPartialMile: false },
        { mile: 3, avgBpm: 150, sampleCount: 2, distanceMiles: 2.5, isPartialMile: false },
      ],
    });
  });

  it("rounds partial distance to three decimals, skips empty buckets and applies the existing two-sample Web gate", async () => {
    const input = basis(100, 2.4444);
    const result = calculateObservedMileHeartRate(input, route(point(0), point(80, 2), point(100, 2.4444)), heartRate([
      [1, 120], [4, 130], [10, 151], [95, 180],
    ]), (from, to) => (to.lng - from.lng) * mile);
    expect(result).toMatchObject({
      status: "available",
      value: [
        { mile: 1, avgBpm: 133.7, sampleCount: 3, distanceMiles: 0, isPartialMile: false },
        { mile: 3, avgBpm: 180, sampleCount: 1, distanceMiles: 0.444, isPartialMile: true },
      ],
    });
    if (result.status !== "available") throw new Error("Missing candidate fixture");
    const identity: DetailIdentity = {
      workoutId: input.workoutId, publicationRevision: 3, activeGeneration: "fixture-generation",
    };
    const blank = { validCount: 0, eligibleRecordCount: 0, availability: "missing" } as const;
    const envelope: NormalizedDetail = {
      schemaVersion: 1, records: [], laps: [], events: [], pauseIntervals: [],
      sessions: [{ sessionIndex: 0, startMs, timerSeconds: 100, elapsedSeconds: 100, sport: "running" }],
      coverage: { gps: blank, hr: blank, pauseState: "resolved" },
    };
    const reader = createFixtureDetailReader(() => ({ ...identity, publicationStatus: "published" }), async () => ({
      layout: "object", identity, activityScope: "single-session-outdoor-run", complete: true,
      expectedRecords: 0, envelope, mileHR: result.value,
    }));
    expect(await reader.read(identity)).toMatchObject({
      status: "complete", projection: { mileHR: { status: "available", values: [
        { mile: 1, avgBpm: 133.7, sampleCount: 3 },
      ] } },
    });
  });

  it("uses arithmetic means for unequal density without inventing HR during a pause", () => {
    const result = calculateObservedMileHeartRate(basis(1000, 0.6), route(point(0), point(1000, 1)), heartRate([
      [5, 100], [7, 160], [999, 180], [6, 0], [9, Number.NaN],
    ]), () => mile * 0.6);
    expect(result).toMatchObject({
      status: "available",
      value: [{ mile: 1, sampleCount: 3, avgBpm: 146.7, distanceMiles: 0.6, isPartialMile: true }],
      coverage: { observedSamples: 5, eligibleSamples: 3 },
    });
  });

  it("preserves distance and sample eligibility, and distinguishes unavailable geometry from a partial final mile", () => {
    const validRoute = route(point(0), point(100, 1));
    const validHr = heartRate([[10, 120], [20, 140]]);
    expect(calculateObservedMileHeartRate(basis(100, 0.4999), validRoute, validHr, () => mile / 2))
      .toMatchObject({ status: "unavailable", reason: "distance" });
    expect(calculateObservedMileHeartRate(basis(100, 0.5), validRoute, validHr, () => mile / 2))
      .toMatchObject({ status: "available", value: [{ distanceMiles: 0.5, isPartialMile: true }] });
    expect(calculateObservedMileHeartRate(basis(100, null), validRoute, validHr))
      .toMatchObject({ status: "unavailable", reason: "distance" });
    expect(calculateObservedMileHeartRate(basis(100, 1), validRoute, heartRate([[10, 120]])))
      .toMatchObject({ status: "unavailable", reason: "heart-rate" });
    expect(calculateObservedMileHeartRate(basis(100, 1), route(point(0)), validHr))
      .toMatchObject({ status: "unavailable", reason: "route" });
    expect(calculateObservedMileHeartRate(basis(100, 1), route(point(0), point(100, 200)), validHr))
      .toMatchObject({ status: "unavailable", reason: "route" });
    expect(calculateObservedMileHeartRate(basis(100, 1), { ...validRoute, complete: false }, validHr))
      .toMatchObject({ status: "unavailable", reason: "route" });
  });

  it("requires the native temporal or distance coverage criterion for a sparse route", () => {
    const validHr = heartRate([[10, 120], [20, 130]]);
    expect(calculateObservedMileHeartRate(basis(100, 1), route(point(0), point(94)), validHr, () => mile * 0.949))
      .toMatchObject({ status: "unavailable", reason: "route-coverage" });
    expect(calculateObservedMileHeartRate(basis(100, 1), route(point(0), point(95)), validHr, () => mile * 0.7))
      .toMatchObject({ status: "available" });
    expect(calculateObservedMileHeartRate(basis(100, 1), route(point(0), point(60)), validHr, () => mile * 0.95))
      .toMatchObject({ status: "available" });
  });

  it("uses the named spherical kernel with finite antipodal distance", () => {
    expect(sphericalRouteDistance(point(0), point(10, 1))).toBeCloseTo(111194.9266, 3);
    expect(sphericalRouteDistance(point(0), point(10, 180))).toBeCloseTo(Math.PI * 6_371_000, 3);
  });
});

describe("observed HR drift candidate", () => {
  it("uses the duration midpoint and actual workout end, placing equality in the second window", () => {
    const input = basis(1200, 1, 1800);
    const result = calculateObservedHeartRateDrift(input, heartRate([
      [-1, 240], [0, 100], [599.999, 120], [600, 130], [720, 140], [1800, 150], [1801, 240],
    ]));
    expect(result).toEqual({
      status: "available", method: HR_DRIFT_CANDIDATE_METHOD, basis: input,
      coverage: { observedSamples: 7, eligibleSamples: 5, firstCount: 2, secondCount: 3, midpointMs: startMs + 600_000 },
      value: { firstAvgBpm: 110, secondAvgBpm: 140, driftPct: 30 / 110 * 100 },
    });
  });

  it("preserves the duration-or-distance eligibility and accepts one valid sample in each half", () => {
    const samples = heartRate([[0, 120], [500, 108]]);
    expect(calculateObservedHeartRateDrift(basis(1000, 2), samples))
      .toMatchObject({ status: "available", value: { driftPct: -10 } });
    expect(calculateObservedHeartRateDrift(basis(1000, 1.9999), samples))
      .toMatchObject({ status: "unavailable", reason: "duration-and-distance" });
    expect(calculateObservedHeartRateDrift(basis(1200, null), heartRate([[10, 100], [1200, 125]])))
      .toMatchObject({ status: "available", value: { driftPct: 25 } });
  });

  it("requires positive measured HR in both windows and never fills unknown data", () => {
    const input = basis(1200, 2);
    expect(calculateObservedHeartRateDrift(input, heartRate([[1, 130], [600, 0], [777, Number.NaN]])))
      .toMatchObject({ status: "unavailable", reason: "heart-rate", coverage: { firstCount: 1, secondCount: 0 } });
    expect(calculateObservedHeartRateDrift(input, heartRate([[1, 130], [777, 150]], false)))
      .toMatchObject({ status: "unavailable", reason: "heart-rate", coverage: { eligibleSamples: 0 } });
    expect(calculateObservedHeartRateDrift(basis(1200, 2, 1199), heartRate([[1, 130], [777, 150]])))
      .toMatchObject({ status: "unavailable", reason: "clock" });
  });
});
