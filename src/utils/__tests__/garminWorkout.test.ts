import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import { classifyGarminActivity, classifyGarminRunKind, garminAddedKinds, garminRunKinds, isAddedKind, isRunKind } from "@/lib/garmin/activityKinds";
import { addedKinds, addedWires, kindStart, outdoorWire, storedParent, virtualWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import { qualifyRun } from "../effectiveRunHistory";
import { garminParentWorkout, qualifyGarminWorkout, qualifyRunKind, type AddedWire, type GarminWire } from "../garminWorkout";
import { computeGoalProgress } from "../goalProgress";
import { computeAllPRs } from "../prComputation";
import { annualWorkoutRecords, observedRunningStats } from "../reporting/annualActivity";
import { buildQualifyingEfforts } from "../riegelFit";
import { selectRuns } from "../runSelection";
import { resolveDisplayLoad } from "../trainingLoad";
import { sumRunMiles } from "../weekActivitySummary";

const all: HealthWorkout[] = [outdoorWire, ...addedKinds.map(kind => addedWires[kind])]
  .map(wire => garminParentWorkout(wire.workoutId, storedParent(wire)));

describe("Garmin activity kinds", () => {
  it.each([
    ["running", "outdoor_run"], ["treadmill_running", "treadmill_run"], ["strength_training", "strength"], ["pilates", "pilates"],
    ["indoor_cycling", "cycling"], ["hiit", "hiit"],
  ])("classifies %s", (key, kind) => expect(classifyGarminActivity(key)).toBe(kind));
  it.each(["yoga", "trail_running", "track_running", "motorcycling", "", "Running", "constructor"])(
    "keeps %j skipped", key => expect(classifyGarminActivity(key)).toBeNull());
});

describe("schema 3 runs", () => {
  it.each([
    ["running", "outdoor_run", "expected"], ["street_running", "outdoor_run", "expected"],
    ["trail_running", "trail_run", "expected"], ["track_running", "track_run", "expected"],
    ["ultra_run", "ultra_run", "expected"], ["obstacle_run", "other_run", "expected"],
    ["virtual_run", "virtual_run", "never"], ["treadmill_running", "treadmill_run", "never"],
    ["indoor_running", "indoor_run", "never"],
  ] as const)("classifies and reads %s", (key, kind, policy) => {
    expect(classifyGarminRunKind(key)).toBe(kind);
    expect(isRunKind(kind)).toBe(true);
    expect(garminRunKinds[kind].route).toBe(policy);
    const route = policy === "never" ? "none" : "verified";
    const run = qualifyGarminWorkout({ ...virtualWire, kind, route });
    expect(run).toMatchObject({
      garminRunKind: kind, structured: true, routeEvidence: route, hasRoute: route === "verified",
      activityType: policy === "never" ? "treadmill_running" : "running",
      displayType: policy === "never" ? "Treadmill Run" : "Run", isRunLike: true,
    });
  });

  it("recognizes only run suffixes and keeps the existing worker map closed", () => {
    for (const key of ["new_run", "new_running"]) expect(classifyGarminRunKind(key)).toBe("other_run");
    for (const key of ["walking", "cycling", "overrun"]) expect(classifyGarminRunKind(key)).toBeNull();
    for (const key of ["trail_running", "virtual_run"]) expect(classifyGarminActivity(key)).toBeNull();
    expect(Object.keys(garminAddedKinds).sort()).toEqual([...addedKinds, "hiit", "cycling"].sort());
    expect(isAddedKind("trail_run")).toBe(false);
    expect(isRunKind("constructor")).toBe(false);
  });

  it("counts corrected virtual miles, preserving the source clock and absent measurements", () => {
    const run = garminParentWorkout(virtualWire.workoutId, storedParent(virtualWire));
    expect(run).toMatchObject({
      sourceDate: "2027-01-05", sourceTime: "12:00:00", sourceTimeZone: "Asia/Tokyo",
      distanceSource: "corrected", distanceMiles: 3, avgPaceSecPerMile: 600, distanceMeters: 4828.032,
      avgHeartRate: null, cadenceSPM: null, elevationGainM: null, availability: { avgHeartRate: "unavailable" },
    });
    expect(sumRunMiles(selectRuns([run]))).toBeCloseTo(3);
    expect(annualWorkoutRecords([run], {}).records).toEqual([run]);
  });

  it("keeps local fields without guessing a conflicting or missing time zone", () => {
    for (const sourceTimeZone of ["America/New_York", "Unknown/City", undefined]) {
      const run = qualifyRunKind({ ...virtualWire, sourceTimeZone });
      expect(run).toMatchObject({ sourceDate: "2027-01-05", sourceTime: "12:00:00" });
      expect(run).not.toHaveProperty("sourceTimeZone");
    }
  });

  it("never downgrades a bad schema or kind to a legacy run", () => {
    for (const change of [
      { schema: 4, kind: "treadmill_run" }, { schema: 2, kind: undefined }, { kind: undefined },
      { kind: "constructor" }, { kind: "strength" }, { route: "verified" }, { route: "maybe" },
      { structured: 1 }, { distanceSource: "estimated" }, { sourceDate: "2027-02-29" }, { sourceTime: "24:00:00" },
      { projection: {} }, { laps: [] }, { distanceMeters: undefined },
    ]) expect(() => qualifyGarminWorkout({ ...virtualWire, ...change } as GarminWire)).toThrow();
  });

  it("still caps runs at six hours and 150 km", () => {
    const limit = { ...virtualWire, elapsedSeconds: 21600, distanceMeters: 150000, importedMs: virtualWire.startMs + 21601000 };
    expect(qualifyRunKind(limit).distanceMeters).toBe(150000);
    expect(() => qualifyRunKind({ ...limit, distanceMeters: 150001 })).toThrow();
    expect(() => qualifyRunKind({ ...limit, elapsedSeconds: 21601 })).toThrow();
  });
});

describe("stored Garmin summaries", () => {
  it("leaves an outdoor summary exactly as qualifyRun reads it", () => {
    expect(qualifyGarminWorkout(outdoorWire)).toEqual(qualifyRun(outdoorWire));
  });

  it("maps a treadmill run with its recorded distance and no route", () => {
    expect(qualifyGarminWorkout(addedWires.treadmill_run)).toMatchObject({
      activityType: "treadmill_running", displayType: "Treadmill Run", isRunLike: true, hasRoute: false,
      distanceMeters: 4828.032, distanceMiles: 4828.032 / 1609.344, avgPaceSecPerMile: 1800 / (4828.032 / 1609.344),
      durationSeconds: 1800, elapsedSeconds: 1860, avgHeartRate: 138, calories: null, sourceName: "Garmin",
    });
  });

  it.each([["strength", "traditional_strength_training", "Workout"], ["pilates", "pilates", "Pilates"]] as const)(
    "maps %s without a distance, pace or route", (kind, activityType, displayType) => {
      expect(qualifyGarminWorkout(addedWires[kind])).toMatchObject({
        activityType, displayType, isRunLike: false, hasRoute: false, distanceMeters: null, distanceMiles: 0,
        distanceMilesRecorded: false, avgPaceSecPerMile: null, durationSeconds: 1800,
      });
    });

  it.each([...addedKinds, "hiit", "cycling"] as const)("keeps a missing heart rate missing for %s", kind => {
    const { avgHeartRate, ...wire } = addedWires[kind];
    expect(avgHeartRate).toBeGreaterThan(0);
    const workout = qualifyGarminWorkout(wire);
    expect(workout.avgHeartRate).toBeNull();
    expect(resolveDisplayLoad(workout as HealthWorkout, 190, 50)).toBeNull();
  });

  it.each<[string, Partial<AddedWire> & { kind: AddedWire["kind"] }]>([
    ["a treadmill run without a distance", { kind: "treadmill_run", distanceMeters: undefined }],
    ["a treadmill run with a zero distance", { kind: "treadmill_run", distanceMeters: 0 }],
    ["a strength session with a distance", { kind: "strength", distanceMeters: 10 }],
    ["a zero heart rate", { kind: "pilates", avgHeartRate: 0 }],
    ["a timer longer than the elapsed time", { kind: "strength", timerSeconds: 1861 }],
    ["an import before the end", { kind: "pilates", importedMs: kindStart }],
    ["an unknown kind", { kind: "yoga" as "pilates" }],
  ])("rejects %s", (_name, change) => {
    const wire = { ...(addedWires[change.kind] ?? addedWires.pilates), ...change };
    expect(() => qualifyGarminWorkout(wire)).toThrow();
  });

  it("rejects a parent whose summary belongs to another revision or a withdrawn record", () => {
    const parent = storedParent(addedWires.strength);
    expect(() => garminParentWorkout(addedWires.strength.workoutId, { ...parent, publicationRevision: 2 })).toThrow();
    expect(() => garminParentWorkout(addedWires.pilates.workoutId, parent)).toThrow();
    expect(() => garminParentWorkout(addedWires.strength.workoutId, { ...parent, publicationStatus: "withdrawn" })).toThrow();
  });
});

describe("what the app counts", () => {
  it("loads each kind from average heart rate with the existing activity factors", () => {
    // Same heart rate and time, so only the activity factor differs.
    const load = (kind: AddedWire["kind"]) =>
      resolveDisplayLoad(qualifyGarminWorkout({ ...addedWires[kind], avgHeartRate: 140, timerSeconds: 3600, elapsedSeconds: 3600 }) as HealthWorkout, 190, 50)!;
    const run = resolveDisplayLoad(qualifyRun({ ...outdoorWire, avgHeartRate: 140, timerSeconds: 3600, elapsedSeconds: 3600 }), 190, 50)!;
    expect(run).toBeGreaterThan(40);
    expect(load("treadmill_run")).toBe(run);
    expect(Math.abs(load("strength") - run * 0.25)).toBeLessThanOrEqual(0.75);
    expect(Math.abs(load("pilates") - run * 0.2)).toBeLessThanOrEqual(0.75);
  });

  it("counts a treadmill run in run miles, goals, PRs and race inputs", () => {
    const [treadmill] = all.filter(row => row.displayType === "Treadmill Run");
    expect(sumRunMiles(selectRuns(all))).toBeCloseTo(6, 6);
    expect(computeAllPRs([treadmill]).length).toBeGreaterThan(0);
    expect(buildQualifyingEfforts([treadmill], { asOf: kindStart + 86_400_000 })).toHaveLength(1);
    const goal = { startDate: "2027-01-01", endDate: "2027-01-31", target: 20, metric: "distance" } as Parameters<typeof computeGoalProgress>[0];
    expect(computeGoalProgress(goal, selectRuns(all), new Date("2027-01-10T12:00:00Z")).actual).toBeCloseTo(6, 6);
  });

  it("never lets strength or Pilates reach PRs, race inputs or run goals", () => {
    const others = all.filter(row => !row.isRunLike);
    expect(others).toHaveLength(2);
    expect(selectRuns(others)).toEqual([]);
    expect(computeAllPRs(others)).toEqual([]);
    expect(buildQualifyingEfforts(others, { asOf: kindStart + 86_400_000 })).toEqual([]);
    expect(computeAllPRs(all)).toEqual(computeAllPRs(selectRuns(all)));
  });

  it("keeps every kind in the annual report without adding distance to non-runs", () => {
    const { records, duplicates } = annualWorkoutRecords(all, {});
    expect(duplicates).toEqual([]);
    expect(records).toHaveLength(4);
    expect(observedRunningStats(selectRuns(records))).toMatchObject({ count: 2, distanceCount: 2 });
    const unpublished = { ...all[2], publicationStatus: "withdrawn" as const };
    expect(annualWorkoutRecords([unpublished], {}).records).toEqual([]);
  });
});

it("never adopts extra energy fields from v1, v2 or v3 parents or summaries", () => {
  const versions = [outdoorWire, ...Object.values(addedWires),
    ...Object.keys(garminRunKinds).map(kind => ({ ...virtualWire, kind, route: "none" } as GarminWire))];
  for (const wire of versions) {
    const energy = { calories: 496, bmrCalories: 62, activeKcal: 434, move_calories: 777 };
    const parent = { ...storedParent(wire), ...energy, d27Summary: { ...wire, ...energy } };
    expect(garminParentWorkout(wire.workoutId, parent)).toMatchObject({
      workoutId: wire.workoutId, calories: null, availability: { calories: "unsupported" },
    });
  }
});
