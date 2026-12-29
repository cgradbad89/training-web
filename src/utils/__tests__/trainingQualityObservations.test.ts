import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { buildEfficiencyBaseline, computeEfficiencyScore } from "../efficiencyScore";
import { buildQualityObservations } from "../trainingQualityObservations";
import { selectEffectiveWorkouts } from "../selectActiveWorkouts";
import { buildTrainingQuality } from "../trainingQuality";
import { HR_ZONE_MODEL_VERSION } from "../zones";
import { researchRun } from "./fixtures/workoutRaceResearchFixture";

const anchors = { maxHr: 185, restingHr: 60 };
const now = new Date(2026, 10, 4, 12);
const cache = (measured = 900, easy = 810) => ({
  ...anchors, hrZoneModelVersion: HR_ZONE_MODEL_VERSION, thresholdPaceSecPerMile: null, computedAt: 1, paceZones: [],
  hrZones: [0, easy, measured - easy, 0, 0].map((seconds, i) => ({ zone: i + 1, seconds, label: "", pct: 0 })),
});
const run = (changes: Partial<HealthWorkout> = {}) => researchRun("current", "2026-11-02", 500, {
  distanceMiles: 2, durationSeconds: 1000, zoneBreakdown: cache(), ...changes,
});
const day = 86400000;
const prior = [60, 59, 58, 57, 56].map((days, i) => run({
  workoutId: "prior" + i, startDate: new Date(run().startDate.getTime() - days * day), avgHeartRate: 120 + 10 * i,
  avgPaceSecPerMile: 620 - i * 10, zoneBreakdown: undefined, cadenceSPM: 158,
  displayType: "Treadmill Run", activityType: "treadmill_running",
}));
function project(workouts: HealthWorkout[], options: Partial<Parameters<typeof buildQualityObservations>[0]> = {}) {
  return buildQualityObservations({ workouts, anchors, complete: true, now, correctedIds: new Set(), ...options });
}
const observe = (changes: Partial<HealthWorkout> = {}) => project([run(changes), ...prior])[0];

describe("predominantly easy display cohort", () => {
  it.each([[900, 810], [901, 811], [1000, 1000]])("includes %i measured and %i easy seconds of 1000", (m, e) => {
    const row = observe({ zoneBreakdown: cache(m, e) });
    expect(row).toMatchObject({ measured: m, easy: e, efficiency: { candidate: true, reason: null, priorCount: 5 } });
    expect(row.efficiency.valuePct).toBeGreaterThan(0);
  });
  it.each([
    [899.999, 899.999, "Below 90% coverage"],
    [900, 809.999, "Below 90% in Z1–2"],
    [1000, 0, "Below 90% in Z1–2"],
    [1000.001, 1000, "Zone time exceeds recorded time"],
    [0, 0, "No matching zones"],
    [Infinity, 1000, "No matching zones"],
  ] as const)("rejects unrounded %s / %s", (m, e, reason) => {
    expect(observe({ zoneBreakdown: cache(m, e) })).toMatchObject({ screen: reason, efficiency: { candidate: false, valuePct: null } });
  });
  it("rejects invalid clocks, HR basis, malformed zones and known truncated evidence", () => {
    for (const durationSeconds of [0, -1, NaN, Infinity]) expect(observe({ durationSeconds }).efficiency.candidate).toBe(false);
    const invalid = cache();
    invalid.hrZones[4].zone = 1;
    expect(observe({ zoneBreakdown: invalid }).efficiency.candidate).toBe(false);
    expect(observe({ elapsedSeconds: 990 }).efficiency.reason).toBe("Check recording times");
    expect(observe({ endDate: run().startDate }).efficiency.valuePct).toBeNull();
    expect(observe({ zoneBreakdown: { ...cache(), maxHr: 181 } }).screen).toBe("HR settings changed");
    expect(observe({ routePointCount: 200, routeCacheBasisPointCount: 150 }).efficiency.reason).toBe("Stale zone evidence");
    expect(project([run(), ...prior], { anchors: { maxHr: 60, restingHr: 60 } })[0].screen).toBe("Invalid HR settings");
  });
  it("cannot infer zones from average HR, name, route or stream flags", () => {
    expect(observe({ zoneBreakdown: undefined, hasRoute: true, hasHRStream: true, name: "Easy", avgHeartRate: 123 }))
      .toMatchObject({ measured: null, separateScore: true, efficiency: { candidate: false, valuePct: null } });
  });
  it("keeps ambiguous, conflicting, indoor, structured and edited evidence outside the comparison", () => {
    for (const change of [
      { displayType: "Run", name: "Outdoor Run", hasRoute: true },
      { displayType: "Treadmill Run", activityType: "treadmill_running" },
      { activityType: "treadmill_running" }, { sourceName: "Garmin" }, { structured: true }, { sourceProvider: "unknown" },
      { distanceSource: "corrected" }, { entrySource: "manual" }, { garminRunKind: "outdoor_run" },
    ] as const) {
      expect(observe(change)).toMatchObject({ separateScore: true, efficiency: { candidate: true, valuePct: null } });
    }
    expect(project([run(), ...prior], { correctedIds: new Set(["current"]) })[0].efficiency.reason).toBe("Corrected run");
  });
  it("uses the exact 60-day bound, all efforts, and pre-period indoor and corrected history", () => {
    const current = run({ cadenceSPM: 195, avgHeartRate: 172 });
    const history = [...prior, run({ workoutId: "too old", startDate: new Date(prior[0].startDate.getTime() - 1) }),
      { ...prior[1], workoutId: current.workoutId }, run({ workoutId: "simultaneous" }),
      run({ workoutId: "later", startDate: new Date(now.getTime() + day) })];
    const baseline = buildEfficiencyBaseline(prior, current.startDate, 60, 185);
    const exact = computeEfficiencyScore({ avgPaceSecPerMile: 500, avgHeartRate: 172, cadenceSPM: 195, ...anchors, baseline });
    const row = project([current, ...history], { correctedIds: new Set(["prior0"]) })[0];
    expect(row.efficiency.priorCount).toBe(5);
    expect(row.efficiency.valuePct).toBe(exact.percentDeltaVsBaseline! * 100);
    expect(row.efficiency.valuePct).not.toBe(exact.score);
    expect(observe({ avgHeartRate: 172, cadenceSPM: null }).efficiency.valuePct).toBe(row.efficiency.valuePct);
  });
  it("retains genuine zero and negative percent differences", () => {
    const history = prior.map(r => ({ ...r, avgPaceSecPerMile: 72000 / r.avgHeartRate! }));
    expect(project([run({ avgHeartRate: 144 }), ...history])[0].efficiency.valuePct).toBeCloseTo(0, 10);
    expect(observe({ avgPaceSecPerMile: 900 }).efficiency.valuePct).toBeLessThan(0);
  });
  it("explains invalid inputs, short history and the scored flat alternative", () => {
    expect(project([run(), ...prior.slice(1)])[0].efficiency).toMatchObject({ priorCount: 4, reason: "Building baseline", valuePct: null });
    for (const n of [0, Infinity, -1, null]) {
      expect(observe({ avgPaceSecPerMile: n }).efficiency.valuePct).toBeNull();
      expect(observe({ avgHeartRate: n }).efficiency.valuePct).toBeNull();
    }
    expect(project([run(), ...prior.map(r => ({ ...r, avgHeartRate: 140 }))])[0])
      .toMatchObject({ separateScore: true, efficiency: { reason: "Flat baseline", valuePct: null } });
  });
});

describe("signed stored HR drift", () => {
  it.each([0, -1.2, 2.8])("keeps %s percent at exactly six miles even with stale zones or incomplete history", hrDriftPct => {
    const r = run({ distanceMiles: 6, hrDriftPct });
    for (const options of [{ complete: false }, { anchors: { ...anchors, maxHr: 189 } }]) {
      expect(project([r, ...prior], options)[0]).toMatchObject({
        efficiency: { valuePct: null }, durability: { candidate: true, valuePct: hrDriftPct },
      });
    }
  });
  it("requires finite 6+ miles and a source-qualified finite measurement", () => {
    for (const distanceMiles of [5.999, NaN, Infinity]) expect(observe({ distanceMiles }).durability.candidate).toBe(false);
    for (const hrDriftPct of [null, undefined, NaN, Infinity]) {
      expect(observe({ distanceMiles: 6, hrDriftPct }).durability).toMatchObject({ candidate: true, valuePct: null });
    }
    for (const changes of [{ publicationRevision: 2 }, { distanceSource: "corrected" }, { sourceProvider: "other" }] as const) {
      expect(observe({ distanceMiles: 7, hrDriftPct: 1, ...changes }).durability.nativeDrift).toBeNull();
    }
  });
  it("separates native indoor and unknown drift and ignores unverified Garmin scalars", () => {
    for (const changes of [{ displayType: "Treadmill Run", activityType: "treadmill_running" }, { displayType: "Run" }]) {
      expect(observe({ ...changes, distanceMiles: 6, hrDriftPct: 2 }).durability)
        .toMatchObject({ candidate: true, nativeDrift: 2, valuePct: null });
    }
    const direct = run({ distanceMiles: 6, displayType: "Run", sourceProvider: "garmin", garminRunKind: "outdoor_run",
      publicationStatus: "published", publicationRevision: 1, activeGeneration: "a", zoneBreakdown: undefined });
    for (const hrDriftPct of [null, 2]) expect(observe({ ...direct, hrDriftPct })).toMatchObject({
      setting: "outdoor", durability: { candidate: true, reason: "No published drift", valuePct: null },
    });
    expect(observe({ ...direct, activeGeneration: "b" }).key).not.toBe(observe(direct).key);
  });
  it("shares effective membership with the report across local Mondays and DST", () => {
    const first = new Date(2026, 8, 14);
    const rows = [new Date(first.getTime() - 1), first, new Date(2026, 10, 1, 23, 59), new Date(2026, 10, 2),
      new Date(NaN), new Date(now.getTime() + 1)].map((startDate, i) => run({ workoutId: String(i), startDate }));
    const effective = selectEffectiveWorkouts([...rows, run({ isRunLike: false }), run({ publicationStatus: "withdrawn" }),
      run({ workoutId: "duplicate" }), run({ workoutId: "suppressed" })],
      { duplicate: { isExcluded: true } as WorkoutOverride }, new Set(["suppressed"]));
    expect(project(effective).map(o => o.day)).toEqual([49, 48, 0]);
    expect(buildTrainingQuality(effective, anchors, now).eligibleRuns).toBe(3);
  });
  it("retains multiple same-day observations and withholds known unfinished runs from both cards", () => {
    const rows = [run({ workoutId: "b" }), run(), run({ workoutId: "unfinished", distanceMiles: 6, endDate: new Date(+now + 1) })];
    const result = project(rows);
    expect(result).toEqual(project(rows));
    expect(new Set(result.map(o => o.sequence)).size).toBe(3);
    expect(result.map(o => o.run.workoutId)).toEqual(["b", "current", "unfinished"]);
    expect(result[2]).toMatchObject({ unfinished: true, durability: { candidate: false }, efficiency: { candidate: false } });
  });
});
