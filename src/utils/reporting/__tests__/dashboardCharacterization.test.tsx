import type { HealthMetric } from "@/services/healthMetrics";
import { act, type AnchorHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Dashboard from "@/app/(app)/dashboard/page";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan, WorkoutPlan } from "@/types/plan";
import { computeWeekScore } from "@/utils/weekScore";
import { activity } from "./fixtures";

const mocks = vi.hoisted(() => ({
  health: [] as HealthMetric[],
  garminStatus: "ok",
  workouts: [] as HealthWorkout[],
  plans: [] as (RunningPlan | WorkoutPlan)[],
  workoutsLoading: false,
  settingsLoading: false,
  plansResolution: "success",
  workoutsResolution: "success",
  settingsResolution: "success",
  overridesLoading: false,
  overridesResolution: "success",
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ onNavigate, ...link }: AnchorHTMLAttributes<HTMLAnchorElement> & { onNavigate?: () => void }) => (
    <a {...link} onClick={(event) => { event.preventDefault(); onNavigate?.(); }} />
  ),
}));
vi.mock("@/hooks/useAuth", () => {
  const isSessionCurrent = () => true;
  return { useAuth: () => ({ user: { uid: "fixture" }, sessionEpoch: 1, isSessionCurrent }) };
});
vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    ...mocks, overrides: {}, maxHr: 185, restingHr: 60, plansLoading: false,
    patchOverrides: vi.fn(), refreshWorkouts: vi.fn(),
  }),
}));
vi.mock("@/utils/routeCache", () => ({ getRoutePoints: async () => [] }));
vi.mock("@/services/healthMetrics", () => ({ fetchHealthMetricsRangeWithStatus: async () => ({ metrics: mocks.health, garminStatus: mocks.garminStatus }) }));
vi.mock("@/services/healthGoals", () => ({ fetchHealthGoals: async () => [] }));
vi.mock("@/components/WorkoutDetailModal", () => ({ WorkoutDetailModal: () => null }));
vi.mock("@/components/manualActivity/AddActivityButton", () => ({ AddActivityButton: () => null }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 7, 12));
  Object.assign(mocks, {
    health: [], workouts: [], plans: [], workoutsLoading: false, settingsLoading: false, plansResolution: "success",
    workoutsResolution: "success", settingsResolution: "success", overridesLoading: false, overridesResolution: "success",
  });
  window.history.replaceState(null, "", "/dashboard");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  mocks.garminStatus = "ok";
  vi.useRealTimers();
});

const render = () => act(async () => root.render(<Dashboard />));
const scoreCard = () => container.querySelector('section[aria-label="Week Score"]');
const scoreNumber = () => scoreCard()?.querySelector("svg text")?.textContent;
const findButton = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);

it("withholds an upcoming score with the original positive rolling baseline that earned 100", async () => {
  mocks.workouts = [activity("recent", new Date(2026, 11, 6, 8), { trainingLoadV2: 90 })];
  expect(computeWeekScore({
    weekHasPlan: false,
    actualMiles: 0, plannedMiles: 0, thisWeekTotalLoad: 0, avgWeeklyLoad: 90 / 4,
    sessionsCompleted: 0, sessionsPlanned: 0, daysElapsed: 0,
  }).total).toBe(100);

  await render();
  const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next week"]');
  expect(next?.disabled).toBe(false);
  await act(async () => next!.click());
  expect(scoreCard()?.textContent).toContain("Week Score will be available when this week starts.");
  expect(scoreNumber()).toBeUndefined();
});

it("keeps retained records from displaying a score until every source resolves successfully", async () => {
  mocks.workouts = [activity("retained", new Date(2026, 11, 7, 8), { trainingLoadV2: 25 })];
  mocks.workoutsResolution = "error";
  mocks.settingsResolution = "error";
  mocks.overridesLoading = true;
  mocks.overridesResolution = "loading";
  mocks.plansResolution = "error";
  await render();
  expect(scoreCard()?.textContent).toContain("Week Score is unavailable");
  expect(scoreNumber()).toBeUndefined();

  mocks.plansResolution = "success";
  await render();
  expect(scoreCard()?.textContent).toContain("Week Score is unavailable");
  expect(scoreNumber()).toBeUndefined();

  mocks.workoutsResolution = "success";
  mocks.settingsResolution = "success";
  await render();
  expect(scoreCard()?.textContent).toContain("Loading week score");
  expect(scoreNumber()).toBeUndefined();

  mocks.overridesLoading = false;
  mocks.overridesResolution = "success";
  await render();
  expect(scoreCard()?.textContent).toContain("Excellent week");
  expect(scoreNumber()).toBe("100");
});

it("counts through-today prescriptions, persisted completion, and only eligible effort while counting shorter running miles", async () => {
  const date = new Date(2026, 11, 7, 8);
  mocks.workouts = [
    activity("short-run", date, { distanceMiles: 0.99, trainingLoadV2: 80 }),
    activity("eligible-run", date, { distanceMiles: 1, trainingLoadV2: 20 }),
    activity("short-strength", date, { isRunLike: false, durationSeconds: 899, trainingLoadV2: 80 }),
    activity("eligible-strength", date, { isRunLike: false, durationSeconds: 900, trainingLoadV2: 20 }),
  ];
  const common = { name: "Fixture", startDate: "2026-12-07", status: "active", isActive: true,
    createdAt: "", updatedAt: "" } as const;
  mocks.plans = [
    { ...common, id: "running", planType: "running", weeks: [{ weekNumber: 1, entries: [
      { id: "mon", weekIndex: 0, dayOfWeek: 0, weekday: 1, runType: "outdoor", distanceMiles: 2 },
      { id: "tue", weekIndex: 0, dayOfWeek: 1, weekday: 2, runType: "outdoor", distanceMiles: 8 },
    ] }] },
    { ...common, id: "strength", planType: "workout", weeks: [{ weekNumber: 1, entries: [
      { id: "first", weekIndex: 0, dayOfWeek: 0, weekday: 1, type: "workout", completed: true },
      { id: "second", weekIndex: 0, dayOfWeek: 1, weekday: 2, type: "workout", completed: true },
    ] }] },
  ];
  await render();
  await act(async () => findButton("How is this calculated?")!.click());
  expect(container.textContent).toContain("2.0 / 2.0 mi");
  expect(container.textContent).toContain("Compared with the existing 28-day baseline · 35/35 pts");
  expect(container.textContent).not.toContain("40 / 7 load");
  expect(container.textContent).toContain("1 / 1 sessions");
});

it("reproduces the through-day memo remaining on Monday until the view is remounted", async () => {
  mocks.plans = [{
    id: "base", name: "Base", planType: "running", startDate: "2026-12-07", status: "active", isActive: true,
    createdAt: "", updatedAt: "", weeks: [{ weekNumber: 1, entries: [
      { id: "run-1", weekIndex: 0, dayOfWeek: 2, weekday: 3, runType: "outdoor", distanceMiles: 4 },
    ] }],
  }];
  mocks.workouts = [activity("mon", new Date(2026, 11, 7, 8), { trainingLoadV2: 25 })];
  await render();
  expect(container.textContent).toContain("vs plan through Mon");
  vi.setSystemTime(new Date(2026, 11, 8, 0, 1));
  await render();
  expect(container.textContent).toContain("vs plan through Mon");
  await act(async () => root.render(null));
  await render();
  expect(container.textContent).toContain("vs plan through Tue");
});

it("keeps measured zero distinct from missing ring data and withholds future recovery", async () => {
  mocks.health = [{ date: "2026-12-07", steps: 0, sleep_total_hours: 0, resting_hr: 58 }];
  await render();
  expect(container.textContent).toContain("0.0 h · Dec 7");
  const ring = (label: string) => [...container.querySelectorAll("button")]
    .find((button) => button.querySelector("strong")?.textContent === label);
  expect(ring("Steps")?.textContent).toContain("0 / ");
  expect(ring("Active Calories")?.textContent).toContain("No data");
  expect(ring("Active Calories")?.textContent).not.toContain("0%");
  expect(container.querySelector('a[href="/health?tab=recovery&date=2026-12-07"]')).toBeTruthy();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Next week"]')!.click());
  expect(container.textContent).toContain("Recovery is unavailable for a future week.");
  expect(container.textContent).not.toContain("58 bpm");
  expect(ring("Steps")?.textContent).toContain("Upcoming week");
  expect(container.querySelector('a[href*="tab=recovery"]')).toBeNull();
});

it("preserves additional runs, source and detail links without inventing mileage in a plan-free week", async () => {
  mocks.workouts = [activity("absent", new Date(2026, 11, 7, 8), {
    distanceMiles: 0, distanceMeters: null, distanceMilesRecorded: false,
  })];
  await render();
  const run = container.querySelector('a[href="/runs/absent"]');
  expect(run?.textContent).toContain("Synthetic watch");
  expect(run?.textContent).toContain("Distance unavailable");
  expect(container.textContent).not.toContain("0.00 mi");
  expect(container.textContent).toContain("No sessions planned this week.");
  expect(container.querySelector('[data-activity-return="actual-run-absent"]')?.textContent).toContain("Additional activity");
  expect(container.querySelector('a[href="/plans?calendar=2026-12-07"]')).toBeTruthy();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Previous week"]')!.click());
  expect(container.querySelector("#dashboard-week")?.textContent).toBe("Last Week");
  expect(container.textContent).toContain("No runs this week");
  expect(container.textContent).toContain("No sleep or resting heart rate observations");
  expect(container.querySelector('a[href="/runs/absent"]')).toBeNull();
});

it("shows every next-day prescription with exact targets and a separate opener per session", async () => {
  const notes = "Warm up.\n2 × 1 mi @ 8:00/mi.\nRecover 2 min.\n".repeat(8);
  const plan = { name: "December", startDate: "2026-12-07", status: "active", isActive: true,
    createdAt: "", updatedAt: "" } as const;
  mocks.plans = [
    { ...plan, id: "run", planType: "running", weeks: [{ weekNumber: 1, entries: [
      { id: "tempo", weekIndex: 0, dayOfWeek: 1, weekday: 2, runType: "outdoor",
        distanceMiles: 5, description: "Tempo", notes, paceTarget: "8:00/mi", targetHeartRate: 150 },
    ] }] },
    { ...plan, id: "work", planType: "workout", weeks: [{ weekNumber: 1, entries: [
      { id: "core", weekIndex: 0, dayOfWeek: 1, weekday: 2, type: "workout", label: "Core", duration_mins: 25 },
    ] }] },
  ];
  await render();
  const sessions = container.querySelectorAll('button[data-activity-return^="session:"]');
  expect(sessions).toHaveLength(2);
  expect(sessions[0].closest("li")?.textContent).toContain(notes);
  expect(sessions[0].closest("li")?.textContent).toContain("5.00 mi · 8:00/mi");
  expect(sessions[0].closest("li")?.textContent).toContain("150 bpm");
  expect(sessions[1].closest("li")?.textContent).toContain("25 min");
  expect(container.querySelector("[data-week-review]")).toBeNull();
  expect(container.querySelector('a[href="/workout/work/0/2/0"]')).toBeTruthy();
});

it("restores a historical review opener inside its disclosure and retains the calendar match", async () => {
  const date = new Date(2026, 10, 30, 8);
  mocks.workouts = [activity("matched", date), activity("extra", new Date(2026, 11, 6, 9))];
  mocks.plans = [{
    id: "base", name: "Base", planType: "running", startDate: "2026-11-30", status: "active",
    isActive: true, createdAt: "", updatedAt: "",
    weeks: [{ weekNumber: 1, entries: [
      { id: "mon", weekIndex: 0, dayOfWeek: 0, weekday: 1, runType: "outdoor", distanceMiles: 4 },
      { id: "thu", weekIndex: 0, dayOfWeek: 3, weekday: 4, runType: "outdoor", distanceMiles: 10 },
    ] }],
  }];
  window.history.replaceState({ dashboardRunReturn: {
    weekStart: "2026-11-30", documentTimeOrigin: window.performance.timeOrigin,
    position: { scrollTop: 0, focusKey: "review:session:base:thu" },
  } }, "", "/dashboard");
  await render();
  expect(container.querySelector("#dashboard-week")?.textContent).toBe("Last Week");
  expect(container.querySelector<HTMLDetailsElement>("details[data-week-review]")?.open).toBe(true);
  expect(document.activeElement?.getAttribute("data-activity-return")).toBe("review:session:base:thu");
  expect(container.querySelector('[data-activity-return="planned-running-base-mon"]')).toBeTruthy();
  expect(container.querySelector('[data-activity-return="actual-run-matched"]')).toBeNull();
  expect(container.querySelector('[data-activity-return="actual-run-extra"]')).toBeTruthy();
  const planRow = container.querySelector<HTMLElement>('[data-activity-return="plan-run:mon"]')!;
  planRow.focus();
  await act(async () => { planRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(document.querySelector('[role="dialog"] a[href="/runs/matched"]')).toBeTruthy();
});

it("preserves all five Apple definitions and the period denominator with a missing day", async () => {
  vi.stubEnv("NEXT_PUBLIC_GARMIN_DAILY_HEALTH", "off");
  vi.setSystemTime(new Date(2026, 11, 8, 12));
  mocks.health = [{ date: "2026-12-08", steps: 8000, move_calories: 350, sleep_total_hours: 7, stand_hours: 9, exercise_mins: 20 }];
  await render();
  const labels = [...container.querySelectorAll("button strong")].map(label => label.textContent);
  expect(labels).toEqual(["Steps", "Exercise", "Move", "Stand", "Sleep"]);
  const steps = () => [...container.querySelectorAll("button")].find(button => button.querySelector("strong")?.textContent === "Steps")!;
  expect(steps().textContent).toContain("8,000 / 20,000");
  expect(steps().textContent).toContain("Partial · 1/2 days");
  await act(async () => findButton("Daily average")!.click());
  expect(steps().textContent).toContain("avg 4,000 / 10,000");
  await act(async () => findButton("Today")!.click());
  expect(steps().textContent).toContain("8,000 / 10,000");
  expect(findButton("Daily average")).toBeUndefined();
  expect(container.textContent).not.toContain("Intensity Minutes");
});

it("keeps totals, average denominators and week-scoped destinations together", async () => {
  const date = new Date(2026, 11, 7, 8);
  mocks.workouts = [
    activity("river", date, { avgHeartRate: 145 }),
    activity("short", date, { isRunLike: false, durationSeconds: 300, avgHeartRate: 110 }),
    activity("long", date, { isRunLike: false, durationSeconds: 1200, avgHeartRate: 120 }),
  ];
  await render();
  const running = container.querySelector('section[aria-label="Running"]')!;
  const workouts = container.querySelector('section[aria-label="Workouts"]')!;
  expect(running.textContent).toContain("Runs1Average pace7:30 /miAverage HR145 bpm");
  expect(workouts.textContent).toContain("Workouts2Average duration20:00Average HR115 bpm");
  expect(running.querySelector('a[href="/runs?week=2026-12-07"]')).toBeTruthy();
  expect(running.querySelector('[data-activity-return="run:river"]')).toBeTruthy();
  expect(workouts.querySelector('a[href="/workouts?week=2026-12-07"]')).toBeTruthy();
  expect(workouts.querySelectorAll('[data-activity-return^="workout:"]')).toHaveLength(2);
});

it("opens the plan before restoring focus to the matched session", async () => {
  mocks.plans = [{
    id: "base", name: "Base", planType: "running", startDate: "2026-12-07", status: "active", isActive: true,
    createdAt: "", updatedAt: "", weeks: [{ weekNumber: 1, entries: [
      { id: "run-1", weekIndex: 0, dayOfWeek: 0, weekday: 1, runType: "outdoor", distanceMiles: 4 },
    ] }],
  }];
  window.history.replaceState({ dashboardRunReturn: {
    weekStart: "2026-12-07", documentTimeOrigin: window.performance.timeOrigin,
    position: { scrollTop: 0, focusKey: "plan-run:run-1" },
  } }, "", "/dashboard");
  await render();
  expect(container.querySelector<HTMLDetailsElement>('details[data-week-plan="running"]')?.open).toBe(true);
  expect(document.activeElement?.getAttribute("data-activity-return")).toBe("plan-run:run-1");
  expect(container.querySelector('section[aria-label="Running"]')?.textContent).toContain("of 4.0 mi");
});

it("identifies a plan-free week with recorded activity", async () => {
  mocks.workouts = [activity("run", new Date(2026, 11, 7, 8), { trainingLoadV2: 25 })];
  await render();
  expect(scoreCard()?.textContent).toContain("vs 28-day load baseline");
  await act(async () => findButton("How is this calculated?")!.click());
  expect(scoreCard()?.textContent).toContain("No plan this week");
});

it("preserves Garmin Monday-to-date minutes across all three presentations", async () => {
  vi.setSystemTime(new Date(2026, 11, 8, 12));
  mocks.health = [
    { date: "2026-12-07", intensity_moderate_mins: 20, intensity_vigorous_mins: 10 },
    { date: "2026-12-08", intensity_moderate_mins: 10, intensity_vigorous_mins: 0 },
  ];
  await render();
  for (const control of ["Total", "Daily average", "Today"]) {
    await act(async () => findButton(control)!.click());
    expect(container.textContent).toContain("50 min · Goal unavailable");
    expect([...container.querySelectorAll("button")].some(b => b.textContent?.includes("Intensity Minutes"))).toBe(false);
  }
});

it("retries a denied Garmin week without hiding the score or displaying a measured zero", async () => {
  mocks.workouts = [activity("run", new Date(2026, 11, 7, 8), { trainingLoadV2: 25 })];
  mocks.garminStatus = "failed";
  await render();
  expect(container.textContent).toContain("Garmin health");
  expect(container.textContent).toContain("Couldn't load sleep and resting HR");
  expect(scoreNumber()).toBe("100");
  const steps = () => [...container.querySelectorAll("button")].find(b => b.querySelector("strong")?.textContent === "Steps")!;
  expect(steps().textContent).toContain("Couldn't load");
  expect(steps().textContent).not.toContain("0%");
  mocks.garminStatus = "ok";
  mocks.health = [{ date: "2026-12-07", steps: 0 }];
  await act(async () => findButton("Retry")!.click());
  expect(steps().textContent).toContain("0%");
  expect(container.textContent).not.toContain("Couldn't load");
});
