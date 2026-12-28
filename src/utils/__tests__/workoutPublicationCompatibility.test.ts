import { describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { GeometryPoint, DetailIdentity, DetailParent, NormalizedDetail } from "@/types/workoutDetail";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { deriveTrainingWeek, toHubWorkout } from "@/lib/hubTrainingWeek";
import { computeWorkoutAggregationRevision } from "@/utils/aggregatedStats";
import { computeBestEfforts } from "@/utils/bestEfforts";
import { currentRevisionedMileSplits } from "@/utils/mileSplitDocs";
import { computeMileSplits } from "@/utils/mileSplits";
import { routeCachesComplete } from "@/utils/runDetailCacheGate";
import { createRevisionedWorkoutDetailReader } from "@/utils/revisionedWorkoutDetail";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { shoeAssignedRuns } from "@/utils/shoeMileage";
import { computeHrZonesFromStream, computeWorkoutWeeklyContribution, resolveDetailTrainingLoad } from "@/components/detail/detailHelpers";
import { loadObservation } from "@/components/insights/personalReport";
import { addedWires } from "@/lib/garmin/__tests__/addedKindFixtures";
import { normalizeFitWorkoutCandidate } from "@/lib/garmin/fitNormalization";
import { evaluateFitWorkoutCandidateLoad } from "@/lib/garmin/workoutMeasurement";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { projectComplete } from "@/utils/normalizedWorkoutDetail";
import { buildWeeklyLoadModel } from "@/utils/weeklyLoad";
import { activityLoadFactor, resolveMaxHr, resolveRestingHr, calculatePublishedTrainingLoad, computeStreamedTrainingLoad, resolveDisplayLoad } from "@/utils/trainingLoad";
import { buildDailyLoadMap, buildLoadEwmaSeries, recomputeLoadEwmaWindow } from "@/utils/trainingLoadSeries";
import {
  calculateAtWorkoutRevision, currentWorkoutCalculation, workoutAnalysisWindows,
  workoutCalculationBasis, type RevisionedCalculation, type WorkoutCalculationInputs,
} from "@/utils/workoutCalculationCache";
import { withoutUnverifiedWorkoutCaches } from "@/utils/workoutAnalysisRevision";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";

const start = new Date("2026-12-07T14:00:00Z");
const now = new Date("2026-12-09T14:00:00Z");
const startMs = start.getTime();
const id = "canonical-run";
const revision = (number: number): DetailIdentity => ({
  workoutId: id, publicationRevision: number, activeGeneration: `generation-${number}`,
});
const parentAt = (number: number): DetailParent => ({ ...revision(number), publicationStatus: "published" });
const legacy: HealthWorkout = {
  workoutId: id, activityType: "running", displayType: "Run", name: "Run", isRunLike: true,
  startDate: start, endDate: new Date(startMs + 900_000), syncedAt: start, durationSeconds: 900,
  sourceName: "Apple Watch", calories: 70, distanceMiles: 1.4, distanceMeters: 2253.0816,
  avgHeartRate: 142, avgPaceSecPerMile: 900 / 1.4, avgSpeedMPS: null,
  hasRoute: true, routePointCount: 5, hrDriftPct: 2, cadenceSPM: null,
  elevationGainM: null, efficiencyRaw: null, efficiencyScore: null,
};

function envelope(count: number, hr: number): NormalizedDetail {
  const coverage = { validCount: count, eligibleRecordCount: count, availability: "measured" } as const;
  return {
    schemaVersion: 1,
    records: Array.from({ length: count }, (_, ordinal) => ({
      ordinal, tMs: startMs + ordinal * 225_000, latDeg: 0, lonDeg: 0.005 * ordinal, hrBpm: hr,
    })),
    sessions: [{ sessionIndex: 0, startMs, timerSeconds: 900, elapsedSeconds: 900, sport: "running", recordedDistanceM: 2253.0816 }],
    laps: [], events: [], pauseIntervals: [],
    coverage: { gps: coverage, hr: coverage, pauseState: "resolved" },
  };
}

describe("versioned workout compatibility and invalidation", () => {
  it("parses exact P06b generations, dedupes warm and in-flight reads, and rejects a late same-count correction", async () => {
    let active = parentAt(1);
    let epoch = 1;
    let release: () => void = () => undefined;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const fixtures = vi.fn(async (identity: DetailIdentity) => {
      if (identity.publicationRevision === 1) await delayed;
      const detail = envelope(5, identity.publicationRevision === 1 ? 142 : 158);
      return {
        layout: "object" as const, activityScope: "single-session-outdoor-run" as const,
        identity, complete: true, expectedRecords: detail.records.length, envelope: detail,
      };
    });
    const reader = createRevisionedWorkoutDetailReader(
      createFixtureDetailReader(() => active, fixtures), () => active, () => epoch,
    );
    const old = reader.read(revision(1));
    const alsoOld = reader.read(revision(1));
    await vi.waitFor(() => expect(fixtures).toHaveBeenCalledTimes(1));
    active = parentAt(2);
    const second = await reader.read(revision(2));
    expect(second).toMatchObject({ status: "complete", detail: { coverage: { hr: { validCount: 5 } } } });
    release();
    expect(await old).toMatchObject({ status: "stale" });
    expect(await alsoOld).toMatchObject({ status: "stale" });
    expect(await reader.read(revision(2))).toEqual(second);
    expect(fixtures).toHaveBeenCalledTimes(2);
    epoch++;
    expect(await reader.read(revision(2))).toEqual(second);
    expect(fixtures).toHaveBeenCalledTimes(3);
  });

  it("keeps GPS pace, HR load and best-effort methods on the same observed inputs without fabricating altitude", async () => {
    const active = parentAt(1);
    const detail = envelope(5, 142);
    const reader = createRevisionedWorkoutDetailReader(
      createFixtureDetailReader(() => active, async identity => ({
        layout: "object", activityScope: "single-session-outdoor-run", identity,
        complete: true, expectedRecords: detail.records.length, envelope: detail,
      })),
      () => active, () => 1,
    );
    const result = await reader.read(revision(1));
    if (result.status !== "complete" || result.projection.geometry.status !== "available") {
      throw new Error("invalid fixture");
    }
    const appleRoute: GeometryPoint[] = detail.records.map(record => ({
      index: record.ordinal, timestamp: new Date(record.tMs).toISOString(),
      lat: record.latDeg!, lng: record.lonDeg!, altitude: 0, hr: 142, speed: null,
    }));
    expect(result.projection.altitudeRoute.status).toBe("unavailable");
    expect(result.projection.mileHR.status).toBe("unavailable");
    expect(computeMileSplits(result.projection.geometry.values, 142, 1.4)).toEqual(computeMileSplits(appleRoute, 142, 1.4));
    expect(computeBestEfforts(result.projection.geometry.values)).toEqual(computeBestEfforts(appleRoute));
    const expectedLoad = computeStreamedTrainingLoad(appleRoute, 900, 142, 185, 60, "running", id);
    const versioned = { ...legacy, ...active, sourceProvider: "garmin" };
    expect(calculatePublishedTrainingLoad(versioned, result.projection, 185, 60)).toMatchObject(expectedLoad);
    const calculated = calculatePublishedTrainingLoad(versioned, result.projection, 185, 60)!;
    const stamped = { ...versioned, trainingLoadV2: 500, trainingLoadPublicationBasis: calculated.basis };
    expect(resolveDisplayLoad(stamped, 185, 60)).toBe(500);
    expect(resolveDisplayLoad(stamped, 195, 60)).not.toBe(500);
    expect(resolveDisplayLoad({ ...stamped, ...parentAt(2) }, 185, 60)).not.toBe(500);
  });

  it("writes only current calculation bases and replaces the whole split set when a stream shortens", async () => {
    let input: WorkoutCalculationInputs = {
      workout: { ...parentAt(1), workoutId: id },
      algorithm: "splits-v1", overrides: "owner-v1", settings: "setting-v1", membership: "member-v1", coverage: "full",
    };
    const mile = { mile: 1, segmentMiles: 1, paceSecPerMile: 600, isPartial: false };
    let saved: RevisionedCalculation<typeof mile[]> | undefined;
    const store = {
      async commitIfCurrent(workoutId: string, result: RevisionedCalculation<typeof mile[]>) {
        if (workoutId !== id || !currentWorkoutCalculation(result, input)) return false;
        saved = result;
        return true;
      },
    };
    await calculateAtWorkoutRevision(input, async () => [mile, { ...mile, mile: 2 }], store);
    const old = saved;
    expect(currentRevisionedMileSplits(old, input)).toHaveLength(2);
    let complete: (values: typeof mile[]) => void = () => undefined;
    const delayed = calculateAtWorkoutRevision(input, () => new Promise(resolve => { complete = resolve; }), store);
    input = { ...input, workout: { ...parentAt(2), workoutId: id }, coverage: "shorter", overrides: "owner-v2" };
    expect(currentRevisionedMileSplits(old, input)).toBeNull();
    const next = await calculateAtWorkoutRevision(input, async () => [mile], store);
    complete([{ ...mile, paceSecPerMile: 800 }]);
    await expect(delayed).resolves.toBeUndefined();
    expect(saved).toEqual(next);
    expect(currentRevisionedMileSplits(saved, input)).toEqual([mile]);
    expect(currentRevisionedMileSplits(saved, { ...input, algorithm: "new-version" })).toBeNull();
    expect(currentRevisionedMileSplits(saved, { ...input, settings: "setting-v2" })).toBeNull();
    expect(currentRevisionedMileSplits(saved, { ...input, membership: "member-v2" })).toBeNull();
    expect(workoutCalculationBasis({ ...input, workout: { ...input.workout, publicationStatus: "withdrawn" } })).toBeUndefined();
  });

  it("projects effective membership for downstream summaries without exposing guarded direct parents", () => {
    const versioned = { ...legacy, ...parentAt(1), routeClusterId: "stale-cluster", trainingLoadV2: 450 };
    const manual = { ...legacy, workoutId: "manual", entrySource: "manual" as const };
    const oldMirror = { ...legacy, workoutId: "mirror" };
    const effective = selectEffectiveWorkouts([versioned, manual, oldMirror], {}, new Set(["mirror"]));
    expect(effective.map(row => row.workoutId)).toEqual([id, "manual"]);
    expect(deriveTrainingWeek({ plans: [], workouts: effective, overrides: {}, now }).data.totals.miles).toBe(2.8);
    expect(shoeAssignedRuns({ id: "shoe" } as Parameters<typeof shoeAssignedRuns>[0], effective, { [id]: "shoe", mirror: "shoe", manual: null }))
      .toHaveLength(1);
    const legacyRevision = computeWorkoutAggregationRevision([legacy]);
    const first = computeWorkoutAggregationRevision([versioned]);
    expect(first).not.toBe(legacyRevision);
    expect(computeWorkoutAggregationRevision([{ ...versioned, ...parentAt(2) }])).not.toBe(first);
    expect(withoutUnverifiedWorkoutCaches(versioned)).toMatchObject({
      trainingLoadV2: undefined, routeClusterId: undefined, hrDriftPct: null,
    });
    expect(withoutUnverifiedWorkoutCaches(legacy)).toBe(legacy);
    expect(routeCachesComplete(versioned, { maxHr: 185, restingHr: 60, thresholdPace: null, splitsHaveGap: true })).toBe(false);
    expect(() => toHubWorkout(id, { ...versioned, sourceProvider: "garmin" })).toThrow(/provider-aware/);
  });

  it("withdraws, restores and moves just the effective dates, retaining owner exclusions", () => {
    const workout = { ...legacy, ...parentAt(1) };
    const withdrawn = { ...workout, ...revision(2), publicationStatus: "withdrawn" as const };
    const restored = { ...workout, ...parentAt(3), startDate: new Date("2026-12-09T14:00:00Z") };
    expect(buildDailyLoadMap(selectEffectiveWorkouts([withdrawn], {})).size).toBe(0);
    expect([...buildDailyLoadMap(selectEffectiveWorkouts([restored], {})).keys()]).toEqual(["2026-12-09"]);
    expect(selectEffectiveWorkouts([restored], { [id]: { isExcluded: true } as WorkoutOverride })).toEqual([]);
    expect(workoutAnalysisWindows(workout.startDate, restored.startDate, "America/New_York"))
      .toEqual({ dates: ["2026-12-07", "2026-12-09"], loadFrom: "2026-12-07" });
    expect(workoutAnalysisWindows(workout.startDate, null, "America/New_York"))
      .toEqual({ dates: ["2026-12-07"], loadFrom: "2026-12-07" });
  });
  it("recomputes only the corrected workout's dependent EWMA tail and matches a cold calculation", () => {
    const seed = new Date(2026, 11, 1);
    const prior = { ...legacy, ...parentAt(1) };
    const newer = { ...prior, ...parentAt(2), startDate: new Date("2026-12-09T14:00:00Z"), avgHeartRate: 150 };
    const before = buildLoadEwmaSeries(buildDailyLoadMap([prior]), seed, now);
    const freshDaily = buildDailyLoadMap([newer]);
    const { loadFrom } = workoutAnalysisWindows(prior.startDate, newer.startDate, "America/New_York");
    const reused = recomputeLoadEwmaWindow(freshDaily, before, seed, now, loadFrom!);
    expect(reused).toEqual(buildLoadEwmaSeries(freshDaily, seed, now));
    expect(reused[5]).toBe(before[5]);
    expect(reused[6]).not.toBe(before[6]);
  });

});

describe("Garmin non-run Training Web Load", () => {
  const settings = {
    uid: "owner", maxHeartRate: 190, restingHeartRate: 70, weightThresholdGreen: 173,
    weightThresholdYellow: 180, defaultTargetPaceSecPerMile: 600, createdAt: start.toISOString(), updatedAt: start.toISOString(),
  };
  const max = resolveMaxHr(settings), rest = resolveRestingHr(settings);
  const workout = qualifyGarminWorkout({ ...addedWires.hiit, avgHeartRate: 130, elapsedSeconds: 1800 });
  function intervals(gap = false) {
    const startTime = (+workout.startDate - Date.UTC(1989, 11, 31)) / 1000;
    const candidate = normalizeFitWorkoutCandidate({
      environment: "indoor", manual: false, reportedSessions: 1, structured: false,
      sessions: [{ sport: 62, subSport: 0, startTime, timerSeconds: 1800, elapsedSeconds: 1800, avgHeartRate: 130 }],
      events: [{ ordinal: 0, timestamp: startTime, event: 0, eventType: 0 },
        { ordinal: 1802, timestamp: startTime + 1800, event: 0, eventType: 1 }],
      laps: [],
      records: Array.from({ length: 1801 }, (_, i) => ({
        ordinal: i + 1, timestamp: startTime + i, heartRate: (i % 120 < 60) ? 70 : 190,
      })).filter((_, i) => !gap || i < 500 || i > 530),
    });
    if (candidate.status !== "candidate") throw Error("Invalid synthetic intervals");
    return candidate;
  }

  it("keeps the qualified interval integral distinct from the real summary-only path", () => {
    const candidate = intervals();
    const calculated = calculatePublishedTrainingLoad(workout, projectComplete(candidate.detail, []), max, rest)!;
    expect(evaluateFitWorkoutCandidateLoad(candidate, max, rest)).toMatchObject({ method: "streamed", load: 37 });
    expect(calculated).toMatchObject({ load: 37, method: "streamed", hrCoverage: 1 });
    const stamped = { ...workout, trainingLoadV2: calculated.load, trainingLoadMethod: calculated.method,
      trainingLoadPublicationBasis: calculated.basis };
    for (const [row, score, streamed] of [[workout, 14, false], [stamped, 37, true],
      [{ ...stamped, publicationRevision: 2 }, 14, false], [withoutUnverifiedWorkoutCaches(stamped), 14, false]] as const) {
      expect(resolveDetailTrainingLoad(row, max, rest)).toEqual({ score, methodLabel: streamed ? "Streamed HR" : "Avg HR estimate" });
      expect(loadObservation(row, max, rest)).toEqual({ value: score, method: streamed ? "HR stream · stored" : "Average HR · calculated" });
      expect(computeWorkoutWeeklyContribution(row, [row], max, rest)?.weekQualifiedLoad).toBe(score);
      expect(buildWeeklyLoadModel([row], max, rest, row.startDate).weeks.at(-1)?.total).toBe(score);
    }
    expect(resolveDetailTrainingLoad(stamped, 185, rest)?.methodLabel).toBe("Avg HR estimate");
    expect(loadObservation({ ...stamped, publicationStatus: "withdrawn" }, max, rest)).toBeNull();
  });

  it("keeps average HR for incomplete timer coverage and no estimate for absent HR", () => {
    expect(evaluateFitWorkoutCandidateLoad(intervals(true), max, rest)).toMatchObject({ method: "avg-hr-fallback", load: 14 });
    expect(loadObservation({ ...workout, avgHeartRate: null }, max, rest)).toBeNull();
    expect(loadObservation({ ...workout, activeGeneration: "bad" }, max, rest)).toBeNull();
    expect(loadObservation({ ...workout, trainingLoadV2: 14, trainingLoadMethod: "streamed" }, max, rest))
      .toEqual({ value: 14, method: "Average HR · calculated" });
  });

  it("preserves Garmin factors and the independent HR reserve cuts across a recording break", () => {
    expect([addedWires.pilates, addedWires.strength, addedWires.hiit, addedWires.cycling]
      .map(w => activityLoadFactor(qualifyGarminWorkout(w).activityType, 0.5))).toEqual([0.2, 0.25, 0.5, 1]);
    expect(activityLoadFactor(workout.activityType)).toBe(0.75);
    const points = [141, 142, 154, 166, 178, 190, 190].map((hr, i) => ({
      hr, timestamp: new Date(startMs + (i === 6 ? 126 : i) * 1000).toISOString(),
    }));
    const zones = computeHrZonesFromStream(points, max, rest)!;
    expect(zones.observedSeconds).toBe(5);
    expect(zones.zones.map(z => z.seconds)).toEqual([1, 1, 1, 1, 1]);
  });
});
