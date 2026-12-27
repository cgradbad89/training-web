import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan, WorkoutPlan } from "@/types/plan";
import DashboardPage from "../page";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  fetchHealth: vi.fn(),
  plans: [] as (RunningPlan | WorkoutPlan)[],
  plansResolution: "success",
  workouts: [] as HealthWorkout[],
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("next/link", () => ({
  default: ({ onNavigate, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: () => void;
  }) => (
    <a {...props} onClick={(event) => {
      event.preventDefault();
      onNavigate?.();
    }} />
  ),
}));
vi.mock("@/hooks/useAuth", () => {
  const isSessionCurrent = () => true;
  return { useAuth: () => ({ user: { uid: "fixture" }, sessionEpoch: 1, isSessionCurrent }) };
});
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  workouts: mocks.workouts, plans: mocks.plans, overrides: {}, maxHr: 185, restingHr: 60,
  workoutsLoading: false, plansLoading: mocks.plansResolution === "loading",
  plansResolution: mocks.plansResolution, settingsLoading: false,
  patchOverrides: vi.fn(), refreshWorkouts: vi.fn(),
}) }));
vi.mock("@/services/healthMetrics", () => ({ fetchHealthMetricsRangeWithStatus: async (...args: string[]) => ({ metrics: await mocks.fetchHealth(...args), garminStatus: "ok" }) }));
vi.mock("@/services/healthGoals", () => ({ fetchHealthGoals: async () => [] }));
vi.mock("@/utils/routeCache", () => ({ getRoutePoints: async () => [] }));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: async () => [] }));
vi.mock("@/components/WorkoutDetailModal", () => ({ WorkoutDetailModal: () => null }));
vi.mock("@/components/manualActivity/AddActivityButton", () => ({ AddActivityButton: () => null }));

function activity(workoutId: string, startDate: Date, distanceMiles: number): HealthWorkout {
  const isRunLike = distanceMiles > 0;
  const displayType = isRunLike ? "Outdoor Run" : "Strength Training";
  return {
    workoutId, startDate, endDate: new Date(startDate.getTime() + 1_800_000), syncedAt: startDate,
    activityType: isRunLike ? "running" : "traditionalStrengthTraining", displayType, name: displayType,
    distanceMiles, isRunLike, durationSeconds: 1800, sourceName: "Fixture", hasRoute: false, calories: 0,
    avgHeartRate: null, distanceMeters: null, avgPaceSecPerMile: null, avgSpeedMPS: null,
    hrDriftPct: null, cadenceSPM: null, efficiencyRaw: null, efficiencyScore: null, elevationGainM: null,
  };
}

const existingHistory = { __NA: true, unrelated: { visit: [3, 5] } };
const historicalTitle = "11/16 - 11/22";
const historicalRun = 'a[href="/runs/historical-run"]';
const previousWeek = 'button[aria-label="Previous week"]';
let root: Root;
let container: HTMLElement;
const originalScrollElement = Object.getOwnPropertyDescriptor(document, "scrollingElement");

async function renderDashboard() {
  await act(async () => root.render(<DashboardPage />));
}

async function click(selector: string) {
  const target = container.querySelector<HTMLElement>(selector);
  expect(target).toBeTruthy();
  target!.focus();
  await act(async () => target!.click());
}

async function selectHistoricalWeek() {
  await renderDashboard();
  await click(previousWeek);
  await click(previousWeek);
  expect(container.querySelector("#dashboard-week")?.textContent).toBe(historicalTitle);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 4, 12));
  mocks.push.mockReset();
  mocks.fetchHealth.mockReset().mockResolvedValue([]);
  mocks.plans = [];
  mocks.plansResolution = "success";
  mocks.workouts = [
    activity("historical-run", new Date(2026, 10, 17, 12), 4),
    activity("historical-strength", new Date(2026, 10, 19, 12), 0),
    activity("current-run", new Date(2026, 11, 2, 12), 3),
  ];
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  window.history.replaceState(existingHistory, "", "/dashboard");
  container = document.createElement("main");
  container.className = "overflow-y-auto";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.documentElement.scrollTop = 0;
  if (originalScrollElement) Object.defineProperty(document, "scrollingElement", originalScrollElement);
  else Reflect.deleteProperty(document, "scrollingElement");
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Dashboard Run Detail return", () => {
  it.each([
    ["actual-run calendar pill", 'section button:has(svg[aria-label="Actual run"])'],
    ["weekly run link", historicalRun],
  ])("keeps the absolute week and workout membership across rollover from the %s", async (entry, selector) => {
    await selectHistoricalWeek();
    expect(window.history.state).toEqual(existingHistory);
    const historyLength = window.history.length;
    const savedHistory = {
      ...existingHistory,
      dashboardRunReturn: {
        weekStart: "2026-11-16", documentTimeOrigin: window.performance.timeOrigin,
        position: { scrollTop: 0, focusKey: entry === "actual-run calendar pill" ? "actual-run-historical-run" : "run:historical-run" },
      },
    };
    if (entry === "actual-run calendar pill") {
      mocks.push.mockImplementation(() => expect(window.history.state).toEqual(savedHistory));
    }
    await click(selector);
    if (entry === "actual-run calendar pill") expect(mocks.push).toHaveBeenCalledWith("/runs/historical-run");
    expect(window.history.state).toEqual(savedHistory);
    expect(window.history.length).toBe(historyLength);
    expect(window.location.pathname).toBe("/dashboard");

    await act(async () => root.render(null));
    vi.setSystemTime(new Date(2026, 11, 7, 12));
    await renderDashboard();
    expect(container.querySelector("#dashboard-week")?.textContent).toBe(historicalTitle);
    expect(container.querySelector(historicalRun)?.textContent).toContain("4.00 mi");
    expect(document.activeElement).toBe(container.querySelector(selector));
    expect(container.querySelector('a[href="/runs/current-run"]')).toBeNull();
    expect(container.querySelector('button:has(svg[aria-label="Actual workout"])')?.textContent).toContain("Strength Training");
  });

  it.each(["calendar", "Running Plan tile"])("remembers the week through the matched-run modal from the %s", async (source) => {
    mocks.plans = [{
      id: "fixture-plan", name: "Fixture plan", planType: "running", startDate: "2026-11-16",
      status: "active", isActive: true, createdAt: "", updatedAt: "",
      weeks: [{ weekNumber: 1, entries: [{
        id: "fixture-entry", weekIndex: 0, weekday: 2, dayOfWeek: 1,
        distanceMiles: 4, runType: "outdoor", workoutType: "easy",
      }] }],
    }];
    await selectHistoricalWeek();
    await click(source === "calendar" ? "section button" : '[role="button"][tabindex="0"]');
    expect(window.history.state).toEqual(existingHistory);
    const link = Array.from(container.querySelectorAll<HTMLAnchorElement>(historicalRun))
      .find((anchor) => anchor.textContent?.includes("View Full Run"));
    expect(link).toBeTruthy();
    await act(async () => link!.click());
    expect(window.history.state).toEqual({
      ...existingHistory,
      dashboardRunReturn: expect.objectContaining({ weekStart: "2026-11-16", documentTimeOrigin: window.performance.timeOrigin }),
    });
  });

  it.each([
    ["fresh history entry", null],
    ["another document", { weekStart: "2026-11-16", timeOriginOffset: -10 }],
    ["invalid calendar date", { weekStart: "2026-10-40", timeOriginOffset: 0 }],
  ])("defaults to This Week for a %s", async (_case, saved) => {
    if (saved) {
      window.history.replaceState({ ...existingHistory, dashboardRunReturn: {
        weekStart: saved.weekStart, documentTimeOrigin: window.performance.timeOrigin + saved.timeOriginOffset,
      } }, "");
    }
    await renderDashboard();
    expect(container.querySelector("#dashboard-week")?.textContent).toBe("This Week");
  });

  it("retains the selected week and opener after returning on mobile", async () => {
    vi.mocked(window.matchMedia).mockReturnValue({ matches: false } as MediaQueryList);
    await selectHistoricalWeek();
    await click(historicalRun);
    expect(window.history.state.dashboardRunReturn.weekStart).toBe("2026-11-16");
    await act(async () => root.render(null));
    await renderDashboard();
    expect(container.querySelector("#dashboard-week")?.textContent).toBe(historicalTitle);
    expect(document.activeElement).toBe(container.querySelector(historicalRun));
  });

  it.each([
    ["desktop", true, "success", true],
    ["narrow", false, "success", true],
    ["desktop", true, "success", false],
    ["narrow", false, "error", false],
  ])("restores the exact planned workout after plan resolution on %s (%s, %s, origin %s)",
    async (_layout, desktop, resolution, originAvailable) => {
      vi.mocked(window.matchMedia).mockReturnValue({ matches: desktop } as MediaQueryList);
      const plan: WorkoutPlan = {
        id: "fixture-strength-plan", name: "Fixture strength week", planType: "workout",
        startDate: "2026-11-16", status: "active", isActive: true, createdAt: "", updatedAt: "",
        weeks: [{ weekNumber: 1, entries: [
          { id: "first", weekIndex: 0, weekday: 2, dayOfWeek: 1, type: "workout", category: "strength", label: "First" },
          { id: "second", weekIndex: 0, weekday: 2, dayOfWeek: 1, type: "workout", category: "strength", label: "Second" },
        ] }],
      };
      const exactWorkout = 'a[href="/workout/fixture-strength-plan/0/2/1"]';
      mocks.plans = [plan];
      await selectHistoricalWeek();
      await click(historicalRun);
      expect(window.history.state.dashboardRunReturn.position.focusKey).toBe("run:historical-run");
      Object.defineProperty(document, "scrollingElement", { configurable: true, value: document.documentElement });
      document.documentElement.scrollTop = 720;
      container.scrollTop = 480;
      await click(exactWorkout);
      expect(window.history.state).toEqual({
        ...existingHistory,
        dashboardRunReturn: {
          weekStart: "2026-11-16",
          documentTimeOrigin: window.performance.timeOrigin,
          position: { scrollTop: 480, focusKey: "workout-plan:fixture-strength-plan:0:second" },
          documentScrollTop: 720,
        },
      });

      await act(async () => root.render(null));
      mocks.plans = [];
      mocks.plansResolution = "loading";
      let finishRecovery: () => void = () => {};
      const recovery = new Promise<[]>(resolve => { finishRecovery = () => resolve([]); });
      mocks.fetchHealth.mockImplementation((_uid, from) => from === "2026-11-16" ? recovery : Promise.resolve([]));
      container.scrollTop = 0;
      document.documentElement.scrollTop = 0;
      await renderDashboard();

      const heading = container.querySelector("h1")!;
      const showFallback = vi.fn();
      Object.defineProperty(heading, "scrollIntoView", { value: showFallback });
      expect(heading.getAttribute("aria-describedby")).toBe("dashboard-week");
      expect(container.querySelector("#dashboard-week")?.textContent).toBe(historicalTitle);
      expect(container.querySelector(exactWorkout)).toBeNull();
      expect(container.scrollTop).toBe(0);
      expect(document.documentElement.scrollTop).toBe(0);
      expect(document.activeElement).toBe(document.body);

      mocks.plansResolution = resolution;
      mocks.plans = originAvailable ? [plan] : [];
      await renderDashboard();
      expect(container.scrollTop).toBe(0);
      expect(document.activeElement).toBe(document.body);
      await act(async () => finishRecovery());
      expect(container.scrollTop).toBe(480);
      expect(document.documentElement.scrollTop).toBe(originAvailable ? 720 : 0);
      expect(document.activeElement).toBe(originAvailable ? container.querySelector(exactWorkout) : heading);
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      expect(showFallback).toHaveBeenCalledTimes(originAvailable ? 0 : 1);
    });

  it("clears a previous handoff when the user selects another week", async () => {
    await selectHistoricalWeek();
    await click(historicalRun);
    await click(previousWeek);
    expect(window.history.state).toEqual(existingHistory);
    expect(container.querySelector("#dashboard-week")?.textContent).toBe("11/09 - 11/15");
  });
});
