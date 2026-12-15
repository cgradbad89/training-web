import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type Plan, type WorkoutPlan } from "@/types/plan";
import type { HealthWorkout } from "@/types/healthWorkout";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  plans: [] as Plan[],
  plansLoading: false,
  plansResolution: "success" as "loading" | "success" | "error",
  fetchPlans: vi.fn(),
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    plans: h.plans,
    plansLoading: h.plansLoading,
    plansResolution: h.plansResolution,
  }),
}));

vi.mock("@/services/plans", () => ({
  fetchPlans: h.fetchPlans,
}));

vi.mock("recharts", () => {
  const Stub = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  return {
    BarChart: Stub,
    Bar: Stub,
    LineChart: Stub,
    Line: Stub,
    XAxis: Stub,
    YAxis: Stub,
    Tooltip: Stub,
    CartesianGrid: Stub,
    ResponsiveContainer: Stub,
    Legend: Stub,
  };
});

import { WorkoutTrendsSection } from "../WorkoutTrendsSection";

function workoutPlan(): WorkoutPlan {
  return {
    id: "plan-1",
    name: "Strength",
    planType: "workout",
    startDate: "2026-08-03",
    status: "active",
    isActive: true,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-20T00:00:00.000Z",
    weeks: [
      {
        weekNumber: 1,
        entries: [
          {
            id: "entry-1",
            weekIndex: 0,
            weekday: 1,
            dayOfWeek: 0,
            type: "workout",
            completed: true,
            completedAt: "2026-08-04T12:00:00.000Z",
            exercises: [
              {
                id: "exercise-1",
                kind: "exercise",
                name: "Bench Press",
                sets: 3,
                reps: 8,
                weight_lbs: 100,
              },
            ],
          },
          {
            id: "entry-2",
            weekIndex: 0,
            weekday: 3,
            dayOfWeek: 2,
            type: "workout",
            completed: true,
            completedAt: "2026-08-06T12:00:00.000Z",
            exercises: [
              {
                id: "exercise-2",
                kind: "exercise",
                name: "Bench Press",
                sets: 3,
                reps: 8,
                weight_lbs: 105,
              },
            ],
          },
        ],
      },
    ],
  };
}

let container: HTMLDivElement;
let root: Root;

function render(show = true, props: Partial<React.ComponentProps<typeof WorkoutTrendsSection>> = {}): void {
  act(() => {
    root.render(
      show ? <WorkoutTrendsSection workouts={[]} {...props} /> : <div>Other tab</div>
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-21T17:00:00Z"));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  h.plans = [];
  h.plansLoading = false;
  h.plansResolution = "success";
  h.fetchPlans.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("Workout Trends evidence", () => {
  it("does not present completed prescriptions as performed strength progression", () => {
    h.plans = [workoutPlan()];
    render();
    expect(container.textContent).toContain("unavailable without verified performed sets");
    expect(container.textContent).not.toContain("Bench Press");
    expect(h.fetchPlans).not.toHaveBeenCalled();
  });

  it("unavailable recordings are distinct from a verified empty interval", () => {
    render(true, { activityReady: false });
    expect(container.textContent).toContain("Workout recordings or corrections are unavailable.");
    render(true, { completeHistory: true });
    expect(container.textContent).toContain("No non-running workouts logged in the last 8 weeks.");
    render();
    expect(container.textContent).toContain("No workouts in the loaded history for these weeks.");
  });

  it("links the displayed week and reports duration coverage for the same recordings", () => {
    const recording = (id: string, options: Partial<HealthWorkout> = {}) => ({
      workoutId: id, startDate: new Date("2026-10-20T13:00:00Z"), isRunLike: false,
      activityType: "traditional_strength_training", durationSeconds: 1800, ...options,
    }) as HealthWorkout;
    render(true, { workouts: [
      recording("apple"),
      recording("manual", { activityType: "pilates", durationSeconds: undefined }),
      recording("running", { isRunLike: true }),
      recording("future", { startDate: new Date("2026-10-22T13:00:00Z") }),
    ] });
    expect(container.querySelector('a')?.getAttribute("href")).toBe("/workouts?week=2026-10-19");
    expect(container.textContent).toContain("2 workouts · 30 min recorded (1/2)");
    expect(h.fetchPlans).not.toHaveBeenCalled();
  });

  it("keeps observed zero, partial duration, missing duration and unavailable inputs distinct", () => {
    const sample = (durationSeconds?: number) => ({
      startDate: new Date("2026-10-20T13:00:00Z"), isRunLike: false,
      activityType: "pilates", durationSeconds,
    }) as HealthWorkout;
    const totals = () => container.querySelector('[aria-label="Workout totals"]')?.textContent;
    render(true, { workouts: [sample(0), sample()] });
    expect(totals()).toContain("Duration0 minSessions2");
    expect(container.textContent).toContain("1 of 2 with recorded duration");
    render(true, { workouts: [sample(0), sample(4200), sample(-2), sample(NaN)] });
    expect(totals()).toContain("Duration1 h 10 minSessions4");
    expect(container.textContent).toContain("2 of 4 with recorded duration");
    render(true, { workouts: [sample()] });
    expect(totals()).toContain("DurationUnavailableSessions1");
    render(true, { workouts: [sample(0)], activityReady: false });
    expect(totals()).toBeUndefined();
  });

  it("does not fetch plans on repeated mounting", () => {
    h.plans = [workoutPlan()];
    render();
    render(false);
    render();
    expect(h.fetchPlans).not.toHaveBeenCalled();
  });
});
