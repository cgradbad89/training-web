import { describe, expect, it } from "vitest";
import { docToHealthWorkout } from "@/services/healthWorkouts";
import type { RunningShoe } from "@/types/shoe";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { detectDuplicatePairs, detectGarminMirrorGroups } from "@/utils/duplicateDetection";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { resolvePersistedShoeAssignments } from "@/utils/shoeAutoAssign";
import { totalShoeMileage } from "@/utils/shoeMileage";
import { resolveDisplayLoad } from "@/utils/trainingLoad";

const GARMIN_BUNDLE = "com.garmin.connect.mobile";

function mirror(workoutId: string, data: Record<string, unknown> = {}) {
  return docToHealthWorkout(workoutId, {
    workoutId, source: "healthkit", sourceBundle: GARMIN_BUNDLE, sourceName: "Connect",
    activityType: "running", displayType: "Run", isRunLike: true,
    startDate: new Date("2025-06-01T10:00:00Z"), endDate: new Date("2025-06-01T10:40:00Z"),
    durationSeconds: 2400, distanceMeters: 6400, distanceMiles: 4,
    avgHeartRate: 142, calories: 340, trainingLoadV2: 60,
    ...data,
  });
}

function shortRun(workoutId: string) {
  return mirror(workoutId, {
    startDate: new Date("2025-06-02T10:00:00Z"), endDate: new Date("2025-06-02T10:10:00Z"),
    durationSeconds: 600, distanceMeters: 1600, distanceMiles: 1,
    avgHeartRate: 151, calories: 80, trainingLoadV2: 24,
  });
}

function incident() {
  return [
    ...Array.from({ length: 4 }, (_, i) => mirror(`long-${i}`)),
    ...Array.from({ length: 8 }, (_, i) => shortRun(`short-${i}`)),
    mirror("separate", {
      startDate: new Date("2025-06-03T09:00:00Z"), endDate: new Date("2025-06-03T09:30:00Z"),
      durationSeconds: 1800, distanceMeters: 4800, distanceMiles: 3, trainingLoadV2: 45,
    }),
  ];
}

describe("Garmin mirror review", () => {
  it("finds all four and eight copies and leaves the third workout separate", () => {
    const workouts = incident();
    expect(detectDuplicatePairs(workouts)).toEqual([]);
    expect(detectGarminMirrorGroups(workouts).map(group => group.map(w => w.workoutId))).toEqual([
      ["long-0", "long-1", "long-2", "long-3"], Array.from({ length: 8 }, (_, i) => `short-${i}`),
    ]);
    expect(selectEffectiveWorkouts(workouts, {})).toHaveLength(13);
  });

  it("counts one UUID once and notices an equivalent replacement UUID", () => {
    const original = mirror("first");
    expect(detectGarminMirrorGroups([original, mirror("first")])).toEqual([]);
    const replacement = mirror("replacement");
    expect(detectGarminMirrorGroups([original, mirror("first"), replacement])).toEqual([[original, replacement]]);
  });

  it("offers a heart-rate revision for review without removing any version from totals", () => {
    const original = mirror("first");
    const replay = mirror("replay");
    const revision = mirror("revised-hr", { avgHeartRate: 148 });
    const workouts = [original, replay, revision];
    expect(detectGarminMirrorGroups(workouts)).toEqual([workouts]);
    expect(selectEffectiveWorkouts(workouts, {})).toEqual(workouts);
  });

  it.each([
    ["a distance correction", { distanceMeters: 6600 }],
    ["a duration correction", { durationSeconds: 2300 }],
    ["an energy correction", { calories: 372 }],
    ["a different activity", { activityType: "cycling" }],
    ["the same measurements later", { startDate: new Date("2025-06-01T11:00:00Z"), endDate: new Date("2025-06-01T11:40:00Z") }],
    ["an independent Apple Watch recording", { sourceBundle: "com.apple.workout", startDate: new Date("2025-06-01T10:00:01Z") }],
    ["missing Connect provenance", { sourceBundle: undefined }],
    ["a different Connect-like source", { sourceBundle: "com.garmin.connect.mobile.other" }],
    ["an unknown direct provider", { sourceProvider: "another-provider" }],
    ["a manual entry", { entrySource: "manual" }],
    ["missing recorded meters", { distanceMeters: null }],
    ["missing recorded HR", { avgHeartRate: null }],
    ["an invalid time window", { endDate: new Date("2025-06-01T09:59:00Z") }],
  ])("holds %s outside the review group", (_, data) => {
    expect(detectGarminMirrorGroups([mirror("first"), mirror("other", data)])).toEqual([]);
  });

  it("preserves existing OrangeTheory and HIIT overlap behavior", () => {
    const manual = mirror("manual", { entrySource: "manual", sourceBundle: undefined });
    for (const data of [{ displayType: "OrangeTheory" }, { activityType: "high_intensity_interval_training" }]) {
      const otf = mirror("otf", { ...data, sourceBundle: undefined });
      expect(detectDuplicatePairs([manual, otf])).toMatchObject([
        { otfWorkoutId: "otf", manualWorkoutId: "manual" },
      ]);
      expect(detectGarminMirrorGroups([manual, otf])).toEqual([]);
    }
  });

  it("uses original measurements for review and reprojects totals after exclusion and restore", () => {
    const workouts = incident();
    const shoes = resolvePersistedShoeAssignments(
      Object.fromEntries(workouts.map(w => [w.workoutId, { shoeId: "shoe", ruleId: "rule" }])),
      { separate: null },
    );
    const shoe = { id: "shoe", startMileageOffset: 15 } as RunningShoe;
    const plan = { matchedWorkoutId: "long-0" };
    const race = { actualRunId: "short-7" };
    const overrides: Record<string, WorkoutOverride> = Object.fromEntries(
      workouts.filter(w => !["long-0", "short-7", "separate"].includes(w.workoutId)).map(w => [
        w.workoutId, {
          workoutId: w.workoutId, userId: "owner", isExcluded: true, excludedAt: "t", excludedReason: "reviewed",
          distanceMilesOverride: w.workoutId === "short-0" ? 2 : null,
          durationSecondsOverride: null, runTypeOverride: null, updatedAt: "t",
        },
      ]),
    );
    const current = selectEffectiveWorkouts(workouts, overrides);
    expect(current.map(w => w.workoutId)).toEqual([plan.matchedWorkoutId, race.actualRunId, "separate"]);
    expect(current.reduce((sum, w) => sum + w.distanceMiles, 0)).toBe(8);
    expect(current.reduce((sum, w) => sum + (resolveDisplayLoad(w, 188, 57) ?? 0), 0)).toBe(129);
    expect(totalShoeMileage(shoe, current, shoes)).toBe(20);
    expect(shoes["short-0"]).toBe("shoe");
    expect(shoes.separate).toBeNull();

    const restored = selectEffectiveWorkouts(workouts, {
      ...overrides, "short-0": { ...overrides["short-0"], isExcluded: false },
    });
    expect(restored.find(w => w.workoutId === "short-0")?.distanceMiles).toBe(2);
    expect(totalShoeMileage(shoe, restored, shoes)).toBe(22);
    const visibleIds = new Set(restored.map(w => w.workoutId));
    expect(detectGarminMirrorGroups(workouts.filter(w => visibleIds.has(w.workoutId)))).toEqual([
      [workouts[4], workouts[11]],
    ]);
    expect(workouts).toHaveLength(13);
  });
});
