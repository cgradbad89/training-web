import { describe, expect, it } from "vitest";
import type { PlannedWorkoutEntry, WorkoutPlan } from "@/types/plan";
import { applySessionCompletion } from "../workoutPlanCompletion";

const AT = "2026-12-22T12:00:00.000Z";
const entry = (id: string, patch: Partial<PlannedWorkoutEntry> = {}): PlannedWorkoutEntry => ({
  id, weekIndex: 0, weekday: 1, dayOfWeek: 0, type: "workout", label: id, ...patch,
});
const plan = (): WorkoutPlan => ({
  id: "p1", name: "Plan", planType: "workout", startDate: "2026-12-21",
  status: "active", isActive: true, createdAt: "", updatedAt: "",
  weeks: [
    { weekNumber: 1, entries: [entry("e1", { matchedWorkoutId: "auto" }), entry("e2"), entry("off", { type: "rest" })] },
    { weekNumber: 2, entries: [entry("e3", { weekIndex: 1 })] },
  ],
});

describe("applySessionCompletion", () => {
  it("completes the session and clears its automatic match", () => {
    const done = applySessionCompletion(plan(), 0, "e1", AT)!.weeks[0].entries[0];
    expect(done).toMatchObject({ id: "e1", label: "e1", completed: true, completedAt: AT });
    expect(done.matchedWorkoutId).toBeUndefined();
  });

  it("keeps newer edits to other entries, weeks and plan fields", () => {
    const latest = plan();
    latest.name = "Renamed";
    latest.weeks[0].entries[1] = entry("e2", { label: "Edited", completed: true, matchedWorkoutId: "other" });
    latest.weeks[1].entries.push(entry("added", { weekIndex: 1 }));
    const result = applySessionCompletion(latest, 0, "e1", AT)!;
    expect(result.name).toBe("Renamed");
    expect(result.weeks[0].entries.slice(1)).toEqual(latest.weeks[0].entries.slice(1));
    expect(result.weeks[1]).toEqual(latest.weeks[1]);
  });

  it("returns null when the week is not there", () => {
    expect(applySessionCompletion(plan(), 5, "e1", AT)).toBeNull();
  });

  it("returns null when the session is not in that week", () => {
    expect(applySessionCompletion(plan(), 0, "gone", AT)).toBeNull();
    expect(applySessionCompletion(plan(), 0, "e3", AT)).toBeNull();
  });

  it("returns null for an entry that is not a workout", () => {
    expect(applySessionCompletion(plan(), 0, "off", AT)).toBeNull();
  });

  it("does not mutate the input", () => {
    const input = plan();
    const result = applySessionCompletion(input, 0, "e1", AT);
    expect(input).toEqual(plan());
    expect(result).not.toBe(input);
  });
});

it("makes a second finish after a move to another day a no-op", () => {
  const latest = plan();
  latest.weeks[0].entries[0] = entry("e1",{completed:true, completedAt:AT, weekday:5});
  expect(applySessionCompletion(latest,0,"e1","later")).toBe(latest);
});
