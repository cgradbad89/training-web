import { act, type AnchorHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Dashboard from "@/app/(app)/dashboard/page";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan, WorkoutPlan } from "@/types/plan";
import { computeWeekScore } from "@/utils/weekScore";
import { activity } from "./fixtures";

const mocks = vi.hoisted(() => ({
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
vi.mock("@/services/healthMetrics", () => ({ fetchHealthMetricsRange: async () => [] }));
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
    workouts: [], plans: [], workoutsLoading: false, settingsLoading: false, plansResolution: "success",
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
  vi.useRealTimers();
});

const render = () => act(async () => root.render(<Dashboard />));
const scoreCard = () => container.querySelector('section[aria-label="Week Score"]');
const scoreNumber = () => scoreCard()?.querySelector("svg text")?.textContent;
const findButton = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);

it("withholds an upcoming score with the original positive rolling baseline that earned 100", async () => {
  mocks.workouts = [activity("recent", new Date(2026, 11, 6, 8), { trainingLoadV2: 90 })];
  expect(computeWeekScore({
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
