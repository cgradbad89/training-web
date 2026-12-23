import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { Plan, WorkoutPlan } from "@/types/plan";
import {
  classifyWorkoutDetailCategory,
  computeHrZonesFromStream,
  computeRunWeeklyContribution,
  computeWorkoutWeeklyContribution,
  extractValidBestEfforts,
  resolveDetailTrainingLoad,
  resolveWorkoutPlanAssociation,
  selectSimilarRuns,
} from "../detailHelpers";

function makeWorkout(overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: "w-1",
    name: "Outdoor Run",
    activityType: "running",
    displayType: "Outdoor Run",
    startDate: new Date("2026-12-09T12:00:00Z"),
    endDate: new Date("2026-12-09T12:40:00Z"),
    syncedAt: new Date("2026-12-09T12:45:00Z"),
    durationSeconds: 2400,
    sourceName: "Apple Watch",
    isRunLike: true,
    hasRoute: true,
    calories: 400,
    avgHeartRate: 145,
    distanceMiles: 5.0,
    distanceMeters: 8046.72,
    avgPaceSecPerMile: 480,
    avgSpeedMPS: 3.35,
    hrDriftPct: 3.2,
    cadenceSPM: 170,
    efficiencyRaw: null,
    efficiencyScore: null,
    elevationGainM: 40,
    ...overrides,
  };
}

describe("detailHelpers — analytical & presentation integrity", () => {
  it("preserves authentic measured zero load while keeping unavailable, collapsed, and withdrawn loads null", () => {
    const authenticZero = makeWorkout({
      trainingLoadV2: 0,
      trainingLoadMethod: "avg-hr-fallback",
    });
    expect(resolveDetailTrainingLoad(authenticZero, 185, 58)).toEqual({
      score: 0,
      methodLabel: "Avg HR estimate",
    });

    const streamed = makeWorkout({
      trainingLoadV2: 64,
      trainingLoadMethod: "streamed",
    });
    expect(resolveDetailTrainingLoad(streamed, 185, 58)).toEqual({
      score: 64,
      methodLabel: "Streamed HR",
    });

    const collapsed = makeWorkout({
      trainingLoadV2: 0,
      trainingLoadMethod: "none",
    });
    expect(resolveDetailTrainingLoad(collapsed, 185, 58)).toBeNull();

    const missingHr = makeWorkout({
      avgHeartRate: null,
      trainingLoadV2: undefined,
      trainingLoadMethod: undefined,
    });
    expect(resolveDetailTrainingLoad(missingHr, 185, 58)).toBeNull();

    const withdrawn = makeWorkout({
      publicationStatus: "withdrawn",
      trainingLoadV2: 55,
      trainingLoadMethod: "streamed",
    });
    expect(resolveDetailTrainingLoad(withdrawn, 185, 58)).toBeNull();
  });

  it("extracts only valid stored best efforts and drops null or invalid values", () => {
    expect(extractValidBestEfforts(undefined)).toEqual([]);
    expect(
      extractValidBestEfforts({
        "1mi": 450,
        "5k": 1440,
        "10k": null,
        "10mi": null,
        half: null,
        invalidStoredValues: true,
      })
    ).toEqual([]);

    const rows = extractValidBestEfforts({
      "1mi": 450,
      "5k": 1450,
      "10k": null,
      "10mi": 0,
      half: null,
    });
    expect(rows.map((r) => r.label)).toEqual(["1 mi", "5K"]);
    expect(rows[0].timeSeconds).toBe(450);
    expect(Math.round(rows[0].paceSecPerMile)).toBe(450);
  });

  it("selects comparable runs by matching setting and ±1 mi distance without duplicating the viewed run", () => {
    const current = makeWorkout({ workoutId: "cur", distanceMiles: 5.0, displayType: "Outdoor Run" });
    const peers = [
      current,
      makeWorkout({ workoutId: "near", distanceMiles: 5.4, startDate: new Date("2026-12-01T12:00:00Z") }),
      makeWorkout({ workoutId: "far", distanceMiles: 9.0 }),
      makeWorkout({ workoutId: "treadmill", distanceMiles: 5.0, displayType: "Treadmill Run", hasRoute: false }),
      makeWorkout({ workoutId: "non-run", isRunLike: false, distanceMiles: 5.0 }),
    ];
    expect(selectSimilarRuns(current, peers).map((w) => w.workoutId)).toEqual(["near"]);
  });

  it("computes weekly run contribution from Eastern Monday–Sunday effective runs", () => {
    const wed = makeWorkout({ workoutId: "wed", startDate: new Date("2026-12-09T12:00:00Z"), distanceMiles: 6.0 });
    const mon = makeWorkout({ workoutId: "mon", startDate: new Date("2026-12-07T12:00:00Z"), distanceMiles: 4.5 });
    const prevSun = makeWorkout({ workoutId: "prev", startDate: new Date("2026-12-06T12:00:00Z"), distanceMiles: 8.0 });
    const result = computeRunWeeklyContribution(wed, [wed, mon, prevSun]);
    expect(result.weekRunCount).toBe(2);
    expect(result.weekTotalMiles).toBeCloseTo(10.5, 2);
  });

  it("classifies workout categories without auto-promoting generic workout to HIIT", () => {
    expect(classifyWorkoutDetailCategory({ activityType: "traditionalStrengthTraining", displayType: "Workout", isRunLike: false })).toBe("strength");
    expect(classifyWorkoutDetailCategory({ activityType: "pilates", displayType: "Workout", isRunLike: false })).toBe("pilates");
    expect(classifyWorkoutDetailCategory({ activityType: "highIntensityIntervalTraining", displayType: "Workout", isRunLike: false })).toBe("hiit");
    expect(classifyWorkoutDetailCategory({ activityType: "workout", displayType: "Workout", isRunLike: false })).toBe("other");
    expect(classifyWorkoutDetailCategory({ activityType: "cycling", displayType: "Workout", isRunLike: false })).toBe("cycling");
    expect(classifyWorkoutDetailCategory({ activityType: "walking", displayType: "Walking", isRunLike: false })).toBe("walking");
    expect(classifyWorkoutDetailCategory({ activityType: "hiking", displayType: "Hiking", isRunLike: false })).toBe("hiking");
  });

  it("withholds ambiguous workout plan associations and matches unique active entries", () => {
    const strength = makeWorkout({
      workoutId: "str-1",
      isRunLike: false,
      activityType: "traditionalStrengthTraining",
      displayType: "Strength Training",
      startDate: new Date("2026-12-08T13:00:00Z"),
    });
    const plan: WorkoutPlan = {
      id: "wp-1",
      planType: "workout",
      name: "Winter Strength",
      status: "active",
      isActive: true,
      startDate: "2026-12-07",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-08T13:00:00Z",
      weeks: [
        {
          weekNumber: 1,
          entries: [
            {
              id: "e-1",
              weekIndex: 0,
              weekday: 2,
              dayOfWeek: 1,
              type: "workout",
              category: "strength",
              label: "Lower Body",
              duration_mins: 45,
              completed: true,
              completedAt: "2026-12-08T13:00:00Z",
              matchedWorkoutId: "str-1",
            },
          ],
        },
      ],
    };
    const matched = resolveWorkoutPlanAssociation(strength, [plan as Plan], [strength]);
    expect(matched.status).toBe("matched");
    if (matched.status === "matched") {
      expect(matched.match.entry.label).toBe("Lower Body");
    }

    // Ambiguous duplicate claim on the same recording
    const ambiguousPlan: WorkoutPlan = {
      ...plan,
      weeks: [
        {
          weekNumber: 1,
          entries: [
            plan.weeks[0].entries[0],
            { ...plan.weeks[0].entries[0], id: "e-2", label: "Upper Body" },
          ],
        },
      ],
    };
    expect(resolveWorkoutPlanAssociation(strength, [ambiguousPlan as Plan], [strength])).toEqual({
      status: "ambiguous",
    });
  });

  it("computes workout weekly contribution strictly from the effective non-run pool", () => {
    const w1 = makeWorkout({
      workoutId: "p-1",
      isRunLike: false,
      activityType: "pilates",
      displayType: "Pilates",
      startDate: new Date("2026-12-08T13:00:00Z"),
      durationSeconds: 2400,
      avgHeartRate: 98,
      trainingLoadV2: 10,
      trainingLoadMethod: "avg-hr-fallback",
    });
    const w2 = makeWorkout({
      workoutId: "p-2",
      isRunLike: false,
      activityType: "pilates",
      displayType: "Pilates",
      startDate: new Date("2026-12-10T13:00:00Z"),
      durationSeconds: 1800,
      avgHeartRate: null,
      trainingLoadV2: undefined,
    });
    const run = makeWorkout({ workoutId: "r-1", isRunLike: true, startDate: new Date("2026-12-09T13:00:00Z") });
    const contrib = computeWorkoutWeeklyContribution(w1, [w1, w2, run], 185, 58);
    expect(contrib).toEqual({
      weekSessionCount: 2,
      categorySessionCount: 2,
      weekDurationSeconds: 4200,
      categoryDurationSeconds: 4200,
      weekQualifiedLoad: 10,
      measuredLoadCount: 1,
    });
  });

  it("buckets HR stream samples into HR-reserve zones without bridging long gaps", () => {
    const stream = [
      { timestamp: "2026-12-08T13:00:00Z", hr: 155 },
      { timestamp: "2026-12-08T13:01:00Z", hr: 158 },
      // 10-minute pause gap (> 120s) — must NOT be bridged
      { timestamp: "2026-12-08T13:11:00Z", hr: 120 },
      { timestamp: "2026-12-08T13:12:00Z", hr: 122 },
    ];
    const result = computeHrZonesFromStream(stream, 185, 55);
    expect(result).not.toBeNull();
    expect(result!.observedSeconds).toBe(120);
    expect(result!.validSampleCount).toBe(4);
    expect(result!.zones.reduce((sum, z) => sum + z.seconds, 0)).toBe(120);
  });

  it("keeps dormant qualified-summary UI readers unwired from live detail pages", () => {
    const repoRoot = process.cwd();
    const runDetailSrc = fs.readFileSync(
      path.join(repoRoot, "src/app/(app)/runs/[id]/page.tsx"),
      "utf8"
    );
    const workoutModalSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/WorkoutDetailModal.tsx"),
      "utf8"
    );
    for (const dormant of [
      "useQualifiedWorkoutDetail",
      "readQualifiedWorkoutSummary",
      "QualifiedWorkoutFacts",
    ]) {
      expect(runDetailSrc).not.toContain(dormant);
      expect(workoutModalSrc).not.toContain(dormant);
    }
  });
});
