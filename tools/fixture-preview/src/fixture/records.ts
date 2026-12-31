import { computeHRZones, HR_ZONE_MODEL_VERSION } from "@/utils/zones";

export const fixtureUid = "tw-generated-reviewer";
export const fixtureEmail = "reviewer@training-web-fixture.invalid";
export const appleRunIds = ["fixture-apple-river-a", "fixture-apple-river-b", "fixture-apple-river-c"] as const;
export const manualActivityId = "fixture-manual-strength";
export const fixtureWorkoutIds = [...appleRunIds, manualActivityId];
export const planId = "fixture-running-plan";
export const workoutPlanId = "fixture-strength-plan";
export const unavailable = "This action is unavailable in the generated-data review.";

const heartRateAnchors = { maxHr: 185, restingHr: 59 };

function shift(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 9);
}

function day(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

export const garminRunId = "00000000-0000-4000-8000-000000000003";

export function generateRecords(now = new Date(), mixed = false) {
  const today = shift(now, 0);
  const monday = shift(today, -((today.getDay() + 6) % 7));
  const root = `users/${fixtureUid}`;
  const records = new Map<string, Record<string, unknown>>();
  function add(path: string, fields: Record<string, unknown>) {
    records.set(`${root}/${path}`, fields);
  }

  const runs = appleRunIds.map((id, index) => {
    const date = shift(monday, -7 * index);
    const distanceMiles = 4 + index * 0.5;
    const durationSeconds = 2240 + index * 210;
    const startDate = date.toISOString();
    add(`healthWorkouts/${id}`, {
      workoutId: id, activityType: "running", displayType: "Outdoor Run", isRunLike: true,
      sourceProvider: "apple", sourceName: "Apple Watch", sourceBundle: "com.apple.health",
      startDate, endDate: new Date(+date + durationSeconds * 1000).toISOString(),
      syncedAt: startDate, durationSeconds, distanceMiles, distanceMeters: distanceMiles * 1609.344,
      avgPaceSecPerMile: durationSeconds / distanceMiles, avgHeartRate: 142 + index,
      calories: 375, elevationGainM: 26, hasRoute: true, routeComplete: true,
      routeClusterId: "fixture-river-loop", trainingLoadV2: 37 + index,
      trainingLoadMethod: "avg-hr-fallback", trainingLoadBasisComplete: true,
      bestEfforts: {}, prBadges: [],
      ...(index === 0 && {
        // A generated time series exercises the normal stored zone view without a GPS trace.
        zoneBreakdown: {
          ...heartRateAnchors,
          hrZoneModelVersion: HR_ZONE_MODEL_VERSION,
          hrZones: computeHRZones([116, 134, 143, 151, 166].map((bpm) => ({
            bpm, seconds: durationSeconds / 5,
          })), heartRateAnchors),
          paceZones: [],
          thresholdPaceSecPerMile: null,
          computedAt: Date.parse(startDate) + durationSeconds * 1000,
        },
      }),
    });
    return startDate;
  });
  const startDate = new Date(+monday + 3_600_000).toISOString();
  add(`healthWorkouts/${manualActivityId}`, {
    workoutId: manualActivityId, activityType: "traditionalStrengthTraining",
    entrySource: "manual", customTitle: "Fixture strength session", displayType: "Strength Training",
    sourceName: "Manual", startDate, endDate: new Date(+monday + 6_000_000).toISOString(),
    updatedAt: startDate, durationSeconds: 2400, calories: 0, isRunLike: false,
  });
  const appleStrength = shift(monday, -3);
  add("healthWorkouts/fixture-apple-strength", {
    workoutId: "fixture-apple-strength", activityType: "traditionalStrengthTraining",
    displayType: "Strength Training", sourceProvider: "apple", sourceName: "Apple Watch",
    sourceBundle: "com.apple.health", startDate: appleStrength.toISOString(),
    endDate: new Date(+appleStrength + 2_700_000).toISOString(), syncedAt: appleStrength.toISOString(),
    durationSeconds: 2700, avgHeartRate: 111, calories: 205, isRunLike: false,
  });
  add("goals/fixture-monthly-mileage", {
    label: today.toLocaleDateString("en-US", { month: "long" }) + " distance", metric: "distance", target: 24,
    startDate: day(new Date(today.getFullYear(), today.getMonth(), 1)),
    endDate: day(new Date(today.getFullYear(), today.getMonth() + 1, 0)),
    isActive: true, createdAt: appleStrength, updatedAt: appleStrength,
  });
  add("goals/fixture-weekly-runs", {
    label: "Weekly consistency", metric: "count", target: 3,
    startDate: day(monday), endDate: day(shift(monday, 6)),
    isActive: true, createdAt: appleStrength, updatedAt: appleStrength,
  });
  // Past event with no claimed result, recording or plan association.
  add("halfMarathonRaces/fixture-park-race", {
    name: "Fixture Park Half", raceDate: day(shift(today, -19)), raceDistance: "halfMarathon",
    isActive: false, createdAt: shift(today, -35).toISOString(),
  });
  add("halfMarathonRaces/fixture-harbor-race", {
    name: "Fixture Harbor Half", raceDate: day(shift(today, 36)), raceDistance: "halfMarathon",
    isActive: true, createdAt: runs[2], linkedPlanId: planId,
  });
  add("settings/prefs", {
    uid: fixtureUid, displayName: "Generated reviewer", email: fixtureEmail,
    maxHeartRate: heartRateAnchors.maxHr, restingHeartRate: heartRateAnchors.restingHr,
    defaultTargetPaceSecPerMile: 565,
  });
  add("shoes/fixture-river-shoes", {
    id: "fixture-river-shoes", name: "Fixture Daily Trainer", brand: "Fixture",
    model: "Daily Trainer", purchaseDate: day(shift(today, -45)), isRetired: false,
    retirementMileageTarget: 400, startMileageOffset: 0, addedAt: day(shift(today, -45)),
  });
  add("shoeAssignments/manual", { [appleRunIds[0]]: "fixture-river-shoes", [appleRunIds[1]]: null });
  const weekIndex = mixed ? 1 : 0;
  const priorWeeks = mixed ? [{
    weekNumber: 1, entries: [1, 3].map((weekday, index) => ({
      id: "fixture-closed-" + weekday, weekIndex: 0, weekday, dayOfWeek: weekday - 1,
      distanceMiles: index ? 3 : 5, runType: "outdoor", targetPaceSecondsPerMile: 600,
    })),
  }] : [];
  add(`plans/${planId}`, {
    id: planId, type: "running", name: "Fixture base week", status: "active",
    startDate: day(shift(monday, -7 * weekIndex)), createdAt: runs[2], updatedAt: runs[0],
    weeks: [...priorWeeks, { weekNumber: weekIndex + 1, entries: [
      { id: "fixture-monday-easy", weekIndex, weekday: 1, dayOfWeek: 0, distanceMiles: 4, workoutType: "easy" },
      { id: "fixture-friday-easy", weekIndex, weekday: 5, dayOfWeek: 4, distanceMiles: 4, workoutType: "easy" },
    ] }],
  });
  add(`plans/${workoutPlanId}`, {
    id: workoutPlanId, planType: "workout", name: "Fixture strength week", status: "active",
    startDate: day(monday), createdAt: runs[2], updatedAt: runs[0],
    weeks: [{ weekNumber: 1, entries: [
      { id: "fixture-strength-entry", weekIndex: 0, weekday: 1, dayOfWeek: 0, type: "workout",
        category: "strength", label: "Fixture strength plan session", duration_mins: 40, completed: true,
        completedAt: startDate, matchedWorkoutId: manualActivityId },
      { id: "fixture-lower-body", weekIndex: 0, weekday: 7, dayOfWeek: 6, type: "workout",
        category: "strength", label: "Lower body", completed: false, exercises: [
          { id: "fixture-warmup", kind: "section", title: "Warm-up" },
          { id: "fixture-squat", kind: "exercise", name: "Bodyweight squat", sets: 1, reps: 12, weight_lbs: 0 },
          { id: "fixture-main-set", kind: "section", title: "Main set" },
          { id: "fixture-goblet", kind: "exercise", name: "Goblet squat", sets: 3, reps: 10, weight_lbs: 25 },
          { id: "fixture-row", kind: "exercise", name: "Dumbbell row", sets: 3, reps: 10, weight_lbs: 25 },
          { id: "fixture-bridge", kind: "exercise", name: "Glute bridge", sets: 3, reps: 10, weight_lbs: 0 },
        ] },
    ] }],
  });
  if (mixed) {
    // Last Monday's corrected Apple run and Wednesday's published Garmin
    // summary exercise the normal closed-week matcher and weighted pace.
    const start = shift(monday, -5);
    const end = new Date(+start + 1_800_000);
    const identity = { workoutId: garminRunId, activeGeneration: "a".repeat(64), publicationRevision: 1 };
    add(`healthWorkouts/${garminRunId}`, {
      ...identity, sourceProvider: "garmin", sourceName: "Garmin", publicationStatus: "published",
      activityType: "running", displayType: "Run", isRunLike: true,
      startDate: start.toISOString(), endDate: end.toISOString(),
      d27Summary: { ...identity, startMs: +start, importedMs: +end, elapsedSeconds: 1800,
        timerSeconds: 1800, distanceMeters: 3 * 1609.344 },
    });
    add(`workoutOverrides/${appleRunIds[1]}`, {
      workoutId: appleRunIds[1], userId: fixtureUid, distanceMilesOverride: 5, durationSecondsOverride: 2400,
      runTypeOverride: null, isExcluded: false, excludedAt: null, excludedReason: null, updatedAt: runs[0],
    });
    const saved = { shoeId: "fixture-river-shoes", ruleId: "fixture-easy" };
    // Monday's explicit manual null still wins over a saved automatic assignment.
    add("shoeAssignments/automatic", { assignments: { [garminRunId]: saved, [appleRunIds[1]]: saved } });
  }
  const allDays = (value: number) => ({ mon: value, tue: value, wed: value, thu: value, fri: value, sat: value, sun: value });
  for (const [name, offset, sleep] of [["previous", -34, 7], ["recent", -12, 8]] as const) {
    const date = shift(today, offset);
    add(`healthGoals/fixture-${name}-goal`, {
      effectiveFrom: day(date), createdAt: +date,
      metrics: {
        sleep_total_hours: allDays(sleep), move_calories: allDays(500), stand_hours: allDays(10),
        exercise_mins: allDays(30), steps: allDays(8000),
      },
    });
  }
  // Keep both event dates and the full 30-day sleep view inside the 50-record cap.
  for (let offset = 0; offset < (mixed ? 31 : 34); offset += 1) {
    const wake = shift(today, -offset);
    wake.setHours(6, 45);
    const bedtime = shift(wake, -1);
    bedtime.setHours(23, 20);
    add(`healthMetrics/${day(wake)}`, {
      date: day(wake), resting_hr: 58 + offset % 3, steps: 8200 + 100 * (offset % 4),
      exercise_mins: 32, move_calories: 580, stand_hours: 11,
      sleep_total_hours: offset === 2 ? 0 : offset === 3 ? undefined : 7 + offset % 4 / 4,
      sleep_awake_mins: offset === 2 ? 0 : offset === 3 ? undefined : 24,
      ...(offset < 2 ? { sleep_start: bedtime.toISOString(), sleep_end: wake.toISOString() } : {}),
      ...(offset % 7 === 0 ? { vo2_max: 46, weight_lbs: 164 + offset / 10 } : {}),
    });
  }
  return records;
}
