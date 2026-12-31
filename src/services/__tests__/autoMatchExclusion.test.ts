import { describe, it, expect, beforeEach, vi } from "vitest";
import { autoMatchCrossTrainingSessions } from "@/services/autoMatch";
import { type Plan, type WorkoutPlan } from "@/types/plan";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type WorkoutOverride } from "@/types/workoutOverride";

const h = vi.hoisted(() => ({ updatePlan: vi.fn() }));
vi.mock("@/services/plans", () => ({ updatePlan: h.updatePlan }));

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** Yesterday, so the session date is never in the future (matcher skips those). */
function yesterday(): Date {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

/** A one-week workout plan whose only session lands on `date`'s weekday. */
function workoutPlan(date: Date): WorkoutPlan {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  // startDate === the session date, weekIndex 0 / weekday 1 → offset 0 days.
  return {
    id: "wp1",
    name: "Strength Block",
    planType: "workout",
    startDate: `${y}-${m}-${d}`,
    status: "active",
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    weeks: [
      {
        weekNumber: 1,
        entries: [
          {
            id: "s1",
            weekIndex: 0,
            weekday: 1,
            dayOfWeek: 0,
            type: "workout",
            label: "Upper Body",
            category: "strength",
            exercises: [],
          },
        ],
      },
    ],
  };
}

function strengthWorkout(date: Date, id: string): HealthWorkout {
  return {
    workoutId: id,
    isRunLike: false,
    activityType: "traditionalStrengthTraining",
    startDate: date,
    distanceMiles: 0,
    durationSeconds: 2400,
  } as unknown as HealthWorkout;
}

function excluded(workoutId: string): WorkoutOverride {
  return {
    workoutId,
    userId: "u1",
    isExcluded: true,
    excludedAt: "2026-01-20T00:00:00.000Z",
    excludedReason: "duplicate",
    distanceMilesOverride: null,
    durationSecondsOverride: null,
    runTypeOverride: null,
    updatedAt: "2026-01-20T00:00:00.000Z",
  };
}

function sessionOf(plans: Plan[]) {
  const plan = plans[0] as WorkoutPlan;
  return plan.weeks[0].entries[0];
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("autoMatchCrossTrainingSessions — excluded workouts never write completion", () => {
  beforeEach(() => {
    h.updatePlan.mockReset();
    h.updatePlan.mockResolvedValue(undefined);
  });

  it("marks the session completed when the workout is NOT excluded (control)", async () => {
    const date = yesterday();
    const { plans, result } = await autoMatchCrossTrainingSessions(
      "u1",
      [workoutPlan(date)],
      [strengthWorkout(date, "w1")],
      {}
    );

    expect(result.matched).toBe(1);
    expect(result.updatedPlanIds).toEqual(["wp1"]);
    expect(sessionOf(plans).completed).toBe(true);
    expect(sessionOf(plans).matchedWorkoutId).toBe("w1");
    expect(h.updatePlan).toHaveBeenCalledTimes(1);
  });

  it("does NOT mark completed — and writes nothing — when the workout is excluded", async () => {
    const date = yesterday();
    const { plans, result } = await autoMatchCrossTrainingSessions(
      "u1",
      [workoutPlan(date)],
      [strengthWorkout(date, "w1")],
      { w1: excluded("w1") }
    );

    expect(result.matched).toBe(0);
    expect(result.updatedPlanIds).toEqual([]);
    expect(sessionOf(plans).completed).toBeUndefined();
    expect(sessionOf(plans).matchedWorkoutId).toBeUndefined();
    expect(h.updatePlan).not.toHaveBeenCalled();
  });

  it("falls through to a non-excluded same-day workout instead of writing nothing", async () => {
    const date = yesterday();
    const later = new Date(date.getTime() + 60 * 60 * 1000);
    const { plans, result } = await autoMatchCrossTrainingSessions(
      "u1",
      [workoutPlan(date)],
      [strengthWorkout(date, "w1"), strengthWorkout(later, "w2")],
      { w1: excluded("w1") }
    );

    expect(result.matched).toBe(1);
    expect(sessionOf(plans).completed).toBe(true);
    // completedAt comes from the surviving (non-excluded) workout.
    expect(sessionOf(plans).completedAt).toBe(later.toISOString());
    expect(sessionOf(plans).matchedWorkoutId).toBe("w2");
  });

  it("omitting the overrides argument preserves the pre-existing behaviour", async () => {
    const date = yesterday();
    const { result } = await autoMatchCrossTrainingSessions(
      "u1",
      [workoutPlan(date)],
      [strengthWorkout(date, "w1")]
    );
    expect(result.matched).toBe(1);
  });

  it("preserves category matching and does not complete strength from yoga", async () => {
    const date = yesterday();
    const yoga = {
      ...strengthWorkout(date, "yoga-1"),
      activityType: "yoga",
    };

    const { plans, result } = await autoMatchCrossTrainingSessions(
      "u1",
      [workoutPlan(date)],
      [yoga]
    );

    expect(result.matched).toBe(0);
    expect(sessionOf(plans).completed).toBeUndefined();
    expect(h.updatePlan).not.toHaveBeenCalled();
  });
  it("a retired runner cannot initiate matching persistence", async () => {
    const date = yesterday();
    const { result } = await autoMatchCrossTrainingSessions(
      "u1", [workoutPlan(date)], [strengthWorkout(date, "w1")], {}, () => false
    );
    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(result.updatedPlanIds).toEqual([]);
  });

  it("pause during a plan write prevents later plan writes from starting", async () => {
    const date = yesterday();
    const nextDay = new Date(date); nextDay.setDate(nextDay.getDate() - 1);
    const first = workoutPlan(date);
    const second = { ...workoutPlan(nextDay), id: "wp2" };
    let current = true;
    h.updatePlan.mockImplementationOnce(async () => { current = false; });
    const { result } = await autoMatchCrossTrainingSessions(
      "u1", [first, second], [strengthWorkout(date, "w1"), strengthWorkout(nextDay, "w2")], {}, () => current
    );
    expect(h.updatePlan).toHaveBeenCalledTimes(1);
    expect(result.updatedPlanIds).toEqual(["wp1"]);
  });

});

it("ignores inactive targets and keeps historical claims across competing plans", async () => {
  const date = yesterday();
  const plans = (["draft", "completed", "active", "active"] as const).map((status, i) => ({
    ...workoutPlan(date), status, id: "plan-" + i, isActive: status === "active",
  }));
  plans[1].weeks[0].entries[0] = { ...plans[1].weeks[0].entries[0], completed: true, matchedWorkoutId: "old" };
  const pool = ["old", "withdrawn", "fresh"].map(id => strengthWorkout(date, id));
  pool[1].publicationStatus = "withdrawn";
  h.updatePlan.mockReset();
  const first = await autoMatchCrossTrainingSessions("fixture", plans, pool);
  expect(first.result).toEqual({ matched: 1, updatedPlanIds: ["plan-2"] });
  expect(sessionOf(first.plans.slice(2)).matchedWorkoutId).toBe("fresh");
  const next = await autoMatchCrossTrainingSessions("fixture", structuredClone(first.plans), pool);
  expect(next.result.matched).toBe(0);
  expect(h.updatePlan).toHaveBeenCalledTimes(1);
});

it("does not reuse the saved recording after a lost write acknowledgement and reload", async () => {
  const plan = workoutPlan(yesterday());
  plan.weeks[0].entries.push({ ...plan.weeks[0].entries[0], id: "s2" });
  const pool = [strengthWorkout(yesterday(), "persisted")];
  let stored = plan;
  h.updatePlan.mockReset().mockImplementationOnce(async (_, value) => {
    stored = structuredClone(value);
    throw Error("synthetic lost response");
  });
  await autoMatchCrossTrainingSessions("fixture", [plan], pool);
  expect(stored.weeks[0].entries[0].matchedWorkoutId).toBe("persisted");
  const retry = await autoMatchCrossTrainingSessions("fixture", [stored], pool);
  expect(retry.result.matched).toBe(0);
  expect(h.updatePlan).toHaveBeenCalledTimes(1);
});
