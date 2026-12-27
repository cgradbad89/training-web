import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan } from "@/types/plan";

/** A failed source must not read as an empty one (TW-03B-FIX-1, A-01). */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  app: {} as Record<string, unknown>,
  refreshWorkouts: vi.fn(), refreshPlans: vi.fn(), refreshRaces: vi.fn(),
  current: () => true,
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "A" }, sessionEpoch: 1, isSessionCurrent: h.current }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => h.app }));
vi.mock("@/services/healthMetrics", () => ({ fetchHealthMetricsRangeWithStatus: vi.fn().mockResolvedValue({ metrics: [], garminStatus: "ok" }) }));
vi.mock("@/services/healthGoals", () => ({ fetchHealthGoals: vi.fn().mockResolvedValue([]) }));
vi.mock("@/components/manualActivity/AddActivityButton", () => ({ AddActivityButton: () => null }));
vi.mock("@/components/WorkoutDetailModal", () => ({ WorkoutDetailModal: () => null }));
vi.mock("@/components/runs/RunActivityModal", () => ({ RunActivityModal: () => null }));
vi.mock("@/components/layout/WeekNavigator", () => ({ WeekNavigator: () => null }));
import DashboardPage from "../page";

const EMPTY_TEXT = ["No sessions", "No runs this week", "No workouts this week", "No active running plan", "No active workout plan"];

const plan: RunningPlan = {
  id: "p1", name: "Half Plan", planType: "running", startDate: "2026-10-05", status: "active", isActive: true,
  createdAt: "", updatedAt: "",
  weeks: [{ weekNumber: 1, entries: [{ id: "e1", weekIndex: 0, dayOfWeek: 0, weekday: 1, distanceMiles: 4, runType: "outdoor" }] }],
};
const run = {
  workoutId: "w1", displayType: "Outdoor Run", activityType: "running", isRunLike: true,
  startDate: new Date(2026, 9, 6, 7), distanceMiles: 3.1, durationSeconds: 1800, avgPaceSecPerMile: 580, avgHeartRate: 140,
} as HealthWorkout;

function appData(overrides: Record<string, unknown> = {}) {
  return {
    workouts: [], overrides: {}, plans: [], races: [], maxHr: 185, restingHr: 60,
    workoutsLoading: false, plansLoading: false, overridesLoading: false, settingsLoading: false,
    workoutsResolution: "success", plansResolution: "success", racesResolution: "success",
    overridesResolution: "success", settingsResolution: "success",
    patchOverrides: vi.fn(), refreshWorkouts: h.refreshWorkouts, refreshPlans: h.refreshPlans,
    refreshRaces: h.refreshRaces, refreshOverrides: vi.fn(), refreshSettings: vi.fn(),
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;
async function render() {
  await act(async () => root.render(<DashboardPage />));
  await act(async () => {});
}
const text = () => container.textContent ?? "";
const weekScore = () => container.querySelector('section[aria-label="Week Score"]')?.textContent ?? "";
const alerts = () => Array.from(container.querySelectorAll('[role="alert"]'), (node) => node.textContent ?? "");
const retry = () => Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Retry");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 9, 8, 12));
  h.refreshWorkouts.mockReset(); h.refreshPlans.mockReset(); h.refreshRaces.mockReset();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); });

describe("Dashboard load states", () => {
  it("shows failed activities, plans and races as failed, with no empty-week text or score", async () => {
    h.app = appData({ workoutsResolution: "error", plansResolution: "error", racesResolution: "error" });
    await render();
    for (const phrase of EMPTY_TEXT) expect(text()).not.toContain(phrase);
    expect(alerts().join(" ")).toContain("Could not load: recorded activities, training plans, race goals.");
    for (const failed of ["Runs could not be loaded.", "Workouts could not be loaded.",
      "Running plan could not be loaded.", "Workout plan could not be loaded.", "Not loaded", "Race goals not loaded"]) {
      expect(text()).toContain(failed);
    }
    expect(weekScore()).toContain("unavailable because some training data could not be loaded");
    expect(weekScore()).not.toContain("/100");
    await act(async () => retry()!.click());
    expect(h.refreshWorkouts).toHaveBeenCalledOnce();
    expect(h.refreshPlans).toHaveBeenCalledOnce();
    expect(h.refreshRaces).toHaveBeenCalledOnce();
  });

  it("keeps the loaded plan when only activities fail, and calls no run missed", async () => {
    h.app = appData({ plans: [plan], workoutsResolution: "error" });
    await render();
    expect(text()).toContain("Half Plan");
    expect(text()).toContain("Completion is not shown because recorded runs could not be loaded.");
    expect(text()).not.toContain("Sessions to review");
    expect(container.querySelector(".lucide-circle-x")).toBeNull();
    expect(text()).not.toContain("No runs this week");
    expect(alerts().join(" ")).toContain("Could not load: recorded activities.");
    await act(async () => retry()!.click());
    expect(h.refreshPlans).not.toHaveBeenCalled();
  });

  it("keeps loaded runs when only plans fail, without a score", async () => {
    h.app = appData({ workouts: [run], plansResolution: "error" });
    await render();
    expect(container.querySelector('a[href="/runs/w1"]')).not.toBeNull();
    expect(text()).toContain("Running plan could not be loaded.");
    expect(text()).not.toContain("No active running plan");
    expect(text()).not.toContain("No sessions");
    expect(weekScore()).not.toContain("/100");
  });

  it("uses the empty-week text only when every source loaded and is empty", async () => {
    h.app = appData();
    await render();
    for (const phrase of EMPTY_TEXT) expect(text()).toContain(phrase);
    expect(alerts()).toEqual([]);
  });

  it("shows no empty-week text while activities or plans are loading", async () => {
    h.app = appData({ workoutsLoading: true, workoutsResolution: "loading" });
    await render();
    for (const phrase of EMPTY_TEXT) expect(text()).not.toContain(phrase);

    h.app = appData({ plansLoading: true, plansResolution: "loading" });
    await render();
    for (const phrase of ["No sessions", "No active running plan", "No active workout plan"]) expect(text()).not.toContain(phrase);
    expect(text()).toContain("Loading running plan…");
    expect(alerts()).toEqual([]);
  });
});

describe("Week Score context", () => {
  const activity = (workoutId: string, startDate: Date, distanceMiles: number) =>
    ({ ...run, workoutId, startDate, distanceMiles });
  const original = () => window.history.replaceState(null, "", "/dashboard");
  beforeEach(original);
  afterEach(original);

  it("shows the selected run count and no invented mileage with no prior runs", async () => {
    h.app = appData({ workouts: [run] });
    await render();
    expect(weekScore()).toContain("1 run · — mi/wk prior 30d");
  });

  it("includes the first local midnight and last millisecond before Monday, excluding the current week", async () => {
    h.app = appData({ workouts: [
      activity("too-old", new Date(2026, 8, 4, 23, 59, 59, 999), 60),
      activity("first", new Date(2026, 8, 5), 10),
      activity("last", new Date(2026, 9, 4, 23, 59, 59, 999), 15),
      activity("monday", new Date(2026, 9, 5), 12), run,
    ] });
    await render();
    expect(weekScore()).toContain("2 runs · 5.8 mi/wk prior 30d");
  });

  it("applies corrections and exclusions to the same history and skips cycling", async () => {
    h.app = appData({ workouts: [run, activity("hidden", new Date(2026, 9, 7), 4),
      activity("prior", new Date(2026, 8, 28), 12), activity("excluded", new Date(2026, 8, 25), 8),
      { ...activity("ride", new Date(2026, 8, 18), 40), activityType: "cycling", displayType: "Cycling", isRunLike: false }],
      overrides: { excluded: { isExcluded: true }, hidden: { isExcluded: true }, prior: { distanceMilesOverride: 30 } },
    });
    await render();
    expect(weekScore()).toContain("1 run · 7.0 mi/wk prior 30d");
  });

  it("uses the selected past week across the spring daylight-saving change", async () => {
    window.history.replaceState(null, "", "/dashboard?week=2026-03-16");
    h.app = appData({ workouts: [
      activity("before", new Date(2026, 1, 13, 23, 30), 30),
      activity("first", new Date(2026, 1, 14), 15),
      activity("in-week", new Date(2026, 2, 17), 4), run,
    ] });
    await render();
    expect(weekScore()).toContain("1 run · 3.5 mi/wk prior 30d");
  });

  it("counts zero runs for a scored plan week and treats missing prior mileage as unknown", async () => {
    h.app = appData({ plans: [plan], workouts: [{ ...activity("unknown", new Date(2026, 8, 20), 0),
      distanceMeters: null, distanceMilesRecorded: false }] });
    await render();
    expect(weekScore()).toContain("0 runs · — mi/wk prior 30d");
  });

  it.each([{}, { plansResolution: "error" }, { workoutsLoading: true, workoutsResolution: "loading" }])(
    "hides context without a score (%j)", async input => {
      h.app = appData(input);
      await render();
      expect(weekScore()).not.toContain("mi/wk prior 30d");
    });
});
