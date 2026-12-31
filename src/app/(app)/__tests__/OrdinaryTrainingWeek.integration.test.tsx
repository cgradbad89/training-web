import { act, type AnchorHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppDataResolution } from "@/contexts/AppDataContext";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan, WorkoutPlan } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { activity } from "@/utils/reporting/__tests__/fixtures";
import { computeWeekScore, daysElapsedInWeek, isWeekEmpty } from "@/utils/weekScore";
import Dashboard from "../dashboard/page";
import RunsPage from "../runs/page";
import RunDetail from "../runs/[id]/page";
import WorkoutsPage from "../workouts/page";
import WorkoutSession from "../workout/[planId]/[weekIndex]/[weekday]/[[...sessionIndex]]/page";

const scoreSources = ["workouts", "plans", "overrides", "settings"] as const;
type ScoreSource = (typeof scoreSources)[number];

const state = vi.hoisted(() => ({
  workouts: [] as HealthWorkout[],
  overrides: {} as Record<string, WorkoutOverride>,
  plans: [] as (RunningPlan | WorkoutPlan)[],
  resolution: {} as Record<ScoreSource, AppDataResolution>,
  push: (url: string) => window.history.pushState({ __NA: true }, "", url),
  back: vi.fn(),
  isCurrent: () => true,
  getWorkout: vi.fn<(uid: string, id: string) => Promise<HealthWorkout | null>>(),
  hrStream: vi.fn(async () => []),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push, back: state.back }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
  useParams: () => {
    const [, route, id, weekIndex, weekday, session] = window.location.pathname.split("/");
    return route === "workout" ? { planId: id, weekIndex, weekday, sessionIndex: [session] }
      : { id: decodeURIComponent(id ?? "") };
  },
}));
vi.mock("next/link", () => ({
  default: ({
    href, onNavigate, onClick, children, className, "data-activity-return": focusKey,
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    onNavigate?: () => void;
    "data-activity-return"?: string;
  }) => (
    <a href={href} className={className} data-activity-return={focusKey} onClick={(event) => {
      event.preventDefault();
      onClick?.(event);
      onNavigate?.();
      if (href) state.push(href);
    }}>
      {children}
    </a>
  ),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { uid: "synthetic-owner" }, sessionEpoch: 1, isSessionCurrent: state.isCurrent }),
}));
vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    workoutsHistoryComplete: true, workouts: state.workouts, overrides: state.overrides, plans: state.plans,
    races: [], userSettings: null, maxHr: 185, restingHr: 60,
    workoutsLoading: state.resolution.workouts === "loading",
    plansLoading: state.resolution.plans === "loading",
    overridesLoading: state.resolution.overrides === "loading",
    settingsLoading: state.resolution.settings === "loading",
    workoutsResolution: state.resolution.workouts, plansResolution: state.resolution.plans,
    overridesResolution: state.resolution.overrides, settingsResolution: state.resolution.settings,
    racesResolution: "success",
    sourceHasLoaded: { workouts: true, overrides: true, plans: true, races: true, settings: true },
    patchOverrides: vi.fn(), patchTrainingLoad: vi.fn(), refreshWorkouts: state.refresh,
  }),
}));
vi.mock("@/contexts/ShoeDataContext", () => ({
  useShoeData: () => ({ shoes: [], assignments: { "apple-corrected": null }, loading: false }),
}));
vi.mock("@/hooks/useEnrichTrainingLoads", () => ({ useEnrichTrainingLoads: vi.fn() }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => ({ showNavWarning: false, confirmNav: vi.fn(), cancelNav: vi.fn(), guardNavigation: (go: () => void) => go() }) }));
vi.mock("@/components/manualActivity/AddActivityButton", () => ({ AddActivityButton: () => null }));
vi.mock("@/services/healthMetrics", () => ({ fetchHealthMetricsRangeWithStatus: async () => ({ metrics: [], garminStatus: "ok" }) }));
vi.mock("@/services/healthGoals", () => ({ fetchHealthGoals: async () => [] }));
vi.mock("@/services/dismissedDuplicates", () => ({
  fetchDismissedDuplicates: async () => new Set(), dismissDuplicate: vi.fn(), dismissedPairKey: String,
}));
vi.mock("@/services/healthWorkouts", async (load) => ({
  ...(await load<typeof import("@/services/healthWorkouts")>()),
  fetchHealthWorkout: state.getWorkout,
  fetchHealthWorkoutsInRange: async (_: string, start: Date, end?: Date) =>
    state.workouts.filter((row) => row.startDate >= start && (!end || row.startDate < end)),
  backfillRouteClusterIds: vi.fn(async () => {}), computeAndStoreBestEfforts: vi.fn(), checkBestEffortsRouteGrowth: async () => false,
}));
vi.mock("@/services/hrStream", () => ({ fetchHRStream: state.hrStream }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: async () => null }));
vi.mock("@/services/plans", () => ({
  fetchPlans: async () => state.plans,
  fetchPlan: async (_: string, planId: string) => state.plans.find((plan) => plan.id === planId) ?? null,
  updatePlan: vi.fn(),
}));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/workoutOverrides", () => ({
  fetchOverride: async (_: string, id: string) => state.overrides[id] ?? null,
  fetchAllOverrides: async () => state.overrides,
  saveOverrideFields: vi.fn(), resetOverrideFields: vi.fn(), excludeWorkout: vi.fn(), restoreWorkout: vi.fn(),
}));
vi.mock("@/services/fastFinishSplits", () => ({ hydrateFastFinishSplits: async () => ({ runs: [] }) }));
vi.mock("@/lib/weather", async (load) => ({
  ...(await load<typeof import("@/lib/weather")>()), fetchWeatherForRun: async () => null,
}));
vi.mock("@/utils/routeCache", async (load) => ({
  ...(await load<typeof import("@/utils/routeCache")>()), getRoutePoints: async () => [],
}));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: async () => [], saveMileSplitCache: vi.fn() }));
vi.mock("firebase/firestore", async (load) => ({
  ...(await load<typeof import("firebase/firestore")>()), getDoc: async () => ({ exists: () => false }),
}));

const week = "2026-12-07";
const origin = `/dashboard?week=${week}`;
const at = (day: number) => new Date(2026, 11, day, 9);
const apple = activity("apple-corrected", at(8), {
  distanceMiles: 4.75, durationSeconds: 2700, sourceName: "Apple Watch", sourceBundle: "com.apple.workout",
});
const extra = activity("manual-extra", at(11), { distanceMiles: 2, entrySource: "manual", customTitle: "Manual recovery" });
const strength = activity("apple-strength", at(10), {
  isRunLike: false, activityType: "traditionalStrengthTraining", displayType: "Strength Training",
  distanceMiles: 0, durationSeconds: 2460, sourceName: "Apple Watch",
});
const excluded = activity("excluded-run", at(10));
const withdrawn = activity("withdrawn-run", at(12), { publicationStatus: "withdrawn" });
const nextWeek = activity("next-week", at(14));
const appleOverride: WorkoutOverride = {
  workoutId: apple.workoutId, userId: "synthetic-owner", isExcluded: false, excludedAt: null,
  excludedReason: null, distanceMilesOverride: 5, durationSecondsOverride: null,
  runTypeOverride: null, updatedAt: at(9).toISOString(),
};
const metadata = { startDate: week, status: "active", isActive: true, createdAt: "", updatedAt: "" } as const;
const running: RunningPlan = { ...metadata, name: "Run plan", id: "run-plan", planType: "running", weeks: [{
  weekNumber: 1, entries: [
    { id: "matched", weekIndex: 0, weekday: 2, dayOfWeek: 1, distanceMiles: 5, runType: "outdoor", description: "Tuesday easy" },
    { id: "missed", weekIndex: 0, weekday: 3, dayOfWeek: 2, distanceMiles: 4, runType: "outdoor", description: "Wednesday tempo" },
    { id: "next-run", weekIndex: 0, weekday: 7, dayOfWeek: 6, distanceMiles: 8, runType: "longRun",
      description: "Sunday long run", targetPaceSecondsPerMile: 570, targetHeartRate: 150, notes: "Bring water." },
  ],
}] };
const workouts: WorkoutPlan = { ...metadata, name: "Strength plan", id: "strength-plan", planType: "workout", weeks: [{
  weekNumber: 1, entries: [
    { id: "strength-entry", weekIndex: 0, weekday: 4, dayOfWeek: 3, type: "workout", category: "strength",
      label: "Thursday strength", completed: true, matchedWorkoutId: strength.workoutId },
    { id: "next-workout", weekIndex: 0, weekday: 7, dayOfWeek: 6, type: "workout", category: "pilates",
      label: "Sunday Pilates", duration_mins: 40, notes: "Use a mat." },
  ],
}] };

let host: HTMLElement;
let root: Root;
const byKey = (key: string) => host.querySelector<HTMLElement>(`[data-activity-return="${key}"]`);
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
const links = () => [...host.querySelectorAll<HTMLAnchorElement>('a[href^="/runs/"]')].map((link) => link.getAttribute("href"));
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');

async function click(element: HTMLElement | null | undefined) {
  expect(element).toBeTruthy();
  element!.focus({ preventScroll: true });
  await act(async () => element!.click());
}

async function showCurrentPage() {
  const path = window.location.pathname;
  const page = path === "/runs" ? <RunsPage /> : path === "/workouts" ? <WorkoutsPage />
    : path.startsWith("/runs/") ? <RunDetail /> : path.startsWith("/workout/") ? <WorkoutSession /> : <Dashboard />;
  await act(async () => root.render(page));
}

async function goBack() {
  window.history.back();
  await showCurrentPage();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 12, 12));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network access"); }));
  state.workouts = [apple, strength, extra, excluded, withdrawn, nextWeek];
  state.overrides = {
    [apple.workoutId]: appleOverride,
    [excluded.workoutId]: { ...appleOverride, workoutId: excluded.workoutId, distanceMilesOverride: null, isExcluded: true },
  };
  state.plans = [running, workouts];
  state.resolution = { workouts: "success", plans: "success", overrides: "success", settings: "success" };
  state.getWorkout.mockReset().mockImplementation(async (_, id) => state.workouts.find((row) => row.workoutId === id) ?? null);
  state.back.mockReset().mockImplementation(() => window.history.back());
  state.hrStream.mockClear();
  window.history.replaceState({ __NA: true }, "", origin);
  host = document.createElement("main");
  host.className = "overflow-y-auto";
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("opens the actual run from the selected week, preserves corrected and original miles, and returns to the same row", async () => {
  await showCurrentPage();
  expect(links()).toEqual(["/runs/apple-corrected", "/runs/manual-extra"]);
  expect(byKey("run:apple-corrected")?.textContent).toContain("5.00 mi");
  expect(byKey("planned-running-run-plan-matched")).toBeTruthy();
  expect(byKey("actual-run-apple-corrected")).toBeNull();
  expect(byKey("actual-run-manual-extra")).toBeTruthy();
  host.scrollTop = 180;
  await click(byKey("run:apple-corrected"));
  await showCurrentPage();
  expect(window.location.pathname).toBe("/runs/apple-corrected");
  expect(host.textContent).toContain("Corrected distance5.00mi");
  expect(host.textContent).toContain("Before your edit4.75 mi · 45:00");
  expect(host.textContent).toContain("Apple Watch");
  expect(host.textContent).toContain("No shoe selected");
  await click(button("Comparisons"));
  expect(host.querySelector('[aria-label="Training contribution"]')?.textContent).toContain("5.00 mi in weekly mileage");
  expect(host.querySelector('[aria-label="Training contribution"]')?.textContent).toContain("Matched plan session");
  host.scrollTop = 0;
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="Back"]'));
  await showCurrentPage();
  expect(window.location.pathname + window.location.search).toBe(origin);
  expect(document.activeElement).toBe(byKey("run:apple-corrected"));
  expect(host.scrollTop).toBe(180);

  await click(byKey("planned-running-run-plan-matched"));
  await click(dialog()?.querySelector('a[href="/runs/apple-corrected"]'));
  await showCurrentPage();
  expect(host.textContent).toContain("Corrected distance5.00mi");
  expect(host.textContent).toContain("Before your edit4.75 mi · 45:00");
  await goBack();
  expect(document.activeElement).toBe(byKey("planned-running-run-plan-matched"));
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps week membership and filters when going from Dashboard through Runs detail and back", async () => {
  await showCurrentPage();
  await click(byKey("week-runs"));
  await showCurrentPage();
  expect(window.location.href).toContain(`/runs?week=${week}`);
  expect(links()).toEqual(["/runs/manual-extra", "/runs/apple-corrected"]);
  const distance = host.querySelector<HTMLSelectElement>('select[aria-label="Distance"]')!;
  await act(async () => {
    distance.value = "1-3";
    distance.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(distance.selectedOptions[0]?.textContent).toBe("1–2.9 mi");
  expect(links()).toEqual(["/runs/manual-extra"]);
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="Export Runs"]'));
  expect(host.textContent).toContain(`Export 1 run from the week of ${week}.`);
  expect(host.querySelector('[name="timeRange"]')).toBeNull();
  await click(host.querySelector<HTMLButtonElement>('button[aria-label="Close export"]'));
  await click(byKey("run:manual-extra"));
  await showCurrentPage();
  expect(host.textContent).toContain("Manual recovery");
  await goBack();
  expect(window.location.pathname + window.location.search).toBe(`/runs?week=${week}`);
  expect(document.activeElement).toBe(byKey("run:manual-extra"));
  expect(links()).toEqual(["/runs/manual-extra"]);
  await goBack();
  expect(document.activeElement).toBe(byKey("week-runs"));
  expect(links()).toEqual(["/runs/apple-corrected", "/runs/manual-extra"]);
});

it("opens the same actual strength recording from its calendar match and the weekly workouts list", async () => {
  await showCurrentPage();
  expect(byKey("actual-workout-apple-strength")).toBeNull();
  const calendarWorkout = byKey("planned-workout-strength-plan-strength-entry");
  await click(calendarWorkout);
  expect(dialog()?.textContent).toContain("41:00");
  expect(dialog()?.textContent).toContain("Apple Watch");
  expect(dialog()?.textContent).toContain("A verified exercise log is unavailable");
  const facts = dialog()?.textContent;
  await act(async () => { dialog()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(calendarWorkout);
  await click(byKey("week-workouts"));
  await showCurrentPage();
  expect(window.location.pathname + window.location.search).toBe(`/workouts?week=${week}`);
  expect([...host.querySelectorAll('[data-activity-return^="workout:"]')].map((el) => el.getAttribute("data-activity-return")))
    .toEqual(["workout:apple-strength"]);
  await click(byKey("workout:apple-strength"));
  expect(dialog()?.textContent).toBe(facts);
  await click(dialog()?.querySelector('button[aria-label="Close workout details"]'));
  expect(document.activeElement).toBe(byKey("workout:apple-strength"));
  await goBack();
  expect(document.activeElement).toBe(byKey("week-workouts"));
  expect(state.hrStream).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("shows both next-day prescriptions and a missed session with its existing detail destination", async () => {
  await showCurrentPage();
  expect(host.textContent).toContain("Sunday long run");
  expect(host.textContent).toContain("8.00 mi · 9:30/mi ·");
  expect(host.textContent).toContain("Bring water.");
  expect(host.textContent).toContain("Sunday Pilates");
  expect(host.textContent).toContain("40 min");
  expect(host.textContent).toContain("Use a mat.");
  const missed = byKey("review:session:run-plan:missed");
  await click(missed);
  expect(dialog()?.textContent).toContain("Missed");
  await click(dialog()?.querySelector('button[aria-label="Close run details"]'));
  expect(document.activeElement).toBe(missed);
  await click(byKey("session:strength-plan:next-workout"));
  expect(window.location.pathname).toBe("/workout/strength-plan/0/7/0");
});

it.each(["success", "error"] as const)("restores the planned-session return when plans settle with %s", async (resolution) => {
  await showCurrentPage();
  const sessionKey = "session:strength-plan:next-workout";
  host.scrollTop = 260;
  await click(byKey(sessionKey));
  expect(window.location.pathname).toBe("/workout/strength-plan/0/7/0");
  await showCurrentPage();
  expect(host.querySelector("h1")?.textContent).toBe("Strength plan · Sunday Pilates");

  host.scrollTop = 0;
  state.plans = [];
  state.resolution.plans = "loading";
  await goBack();
  expect(window.location.pathname + window.location.search).toBe(origin);
  expect(byKey(sessionKey)).toBeNull();
  expect(document.activeElement).toBe(document.body);
  expect(host.scrollTop).toBe(0);

  state.plans = resolution === "success" ? [running, workouts] : [];
  state.resolution.plans = resolution;
  await showCurrentPage();
  const target = resolution === "success" ? byKey(sessionKey) : host.querySelector("h1");
  expect(target).toBeTruthy();
  expect(document.activeElement).toBe(target);
  expect(host.scrollTop).toBe(260);
  expect(fetch).not.toHaveBeenCalled();
});

const scoreCard = () => host.querySelector('section[aria-label="Week Score"]');
const scoreNumber = () => scoreCard()?.querySelector("svg text")?.textContent;

it.each(scoreSources)("withholds Week Score while %s is pending or failed, then shows it after success", async (source) => {
  state.resolution[source] = "loading";
  await showCurrentPage();
  if (source === "workouts") {
    expect(host.querySelector('[aria-label="Loading dashboard"]')).toBeTruthy();
  } else {
    expect(scoreCard()?.textContent).toContain("Loading week score");
  }
  expect(scoreNumber()).toBeUndefined();

  state.resolution[source] = "error";
  await showCurrentPage();
  expect(scoreCard()?.textContent).toContain("Week Score is unavailable");
  expect(scoreNumber()).toBeUndefined();
  expect(button("How is this calculated?")).toBeUndefined();

  state.resolution[source] = "success";
  await showCurrentPage();
  expect(scoreNumber()).toBe("91");
});

function addSyntheticLoad() {
  const baseline = activity("apple-baseline", new Date(2026, 11, 1, 9), { trainingLoadV2: 420 });
  state.workouts = [...state.workouts.filter((row) => row !== extra), { ...extra, trainingLoadV2: 60 }, baseline];
}

it.each([
  { today: 12, expected: "73", basis: "vs plan through Sat" },
  { today: 14, expected: "44", basis: "vs full-week plan" },
])("preserves valid score $expected with $basis", async ({ today, expected, basis }) => {
  addSyntheticLoad();
  vi.setSystemTime(at(today));
  await showCurrentPage();
  expect(scoreNumber()).toBe(expected);
  expect(scoreCard()?.textContent).toContain(basis);
  await click(button("How is this calculated?"));
  expect(scoreCard()?.textContent).toContain(`${expected}/100 pts`);
});

it("withholds a zero-elapsed future score even when the existing scorer would display 100", async () => {
  addSyntheticLoad();
  state.workouts = state.workouts.filter((row) => row !== nextWeek);
  const future = at(14);
  const originalInput = {
    weekHasPlan: false,
    actualMiles: 0, plannedMiles: 0, thisWeekTotalLoad: 0, avgWeeklyLoad: 120,
    sessionsCompleted: 0, sessionsPlanned: 0, daysElapsed: daysElapsedInWeek(future, at(12)),
  };
  expect(originalInput.daysElapsed).toBe(0);
  expect(isWeekEmpty(originalInput)).toBe(false);
  expect(computeWeekScore(originalInput).total).toBe(100);

  window.history.replaceState(null, "", "/dashboard?week=2026-12-14");
  await showCurrentPage();
  expect(host.querySelector("#dashboard-week")?.textContent).toBe("Next Week");
  expect(scoreCard()?.textContent).toContain("Week Score will be available when this week starts.");
  expect(scoreNumber()).toBeUndefined();
  expect(button("How is this calculated?")).toBeUndefined();
});

it("shows the same activity membership when the week has no plan", async () => {
  state.plans = [];
  await showCurrentPage();
  expect(host.textContent).toContain("No sessions planned this week.");
  expect(byKey("actual-run-apple-corrected")).toBeTruthy();
  expect(byKey("actual-workout-apple-strength")).toBeTruthy();
  expect(links()).toEqual(["/runs/apple-corrected", "/runs/manual-extra"]);
});

it("keeps a Sunday recording in its activity week when the existing plan matcher credits Monday", async () => {
  const sunday = activity("sunday-cross-week", at(13), { distanceMiles: 6 });
  state.workouts = [sunday];
  state.overrides = {};
  state.plans = [{ ...running, weeks: [
    { weekNumber: 1, entries: [] },
    { weekNumber: 2, entries: [{ id: "monday", weekIndex: 1, weekday: 1, dayOfWeek: 0,
      distanceMiles: 6, runType: "outdoor", description: "Monday session" }] },
  ] }];
  await showCurrentPage();
  expect(byKey("actual-run-sunday-cross-week")).toBeTruthy();
  expect(links()).toEqual(["/runs/sunday-cross-week"]);
  await click(byKey("week-runs"));
  await showCurrentPage();
  expect(links()).toEqual(["/runs/sunday-cross-week"]);

  window.history.replaceState(null, "", "/dashboard?week=2026-12-14");
  await showCurrentPage();
  expect(byKey("planned-running-run-plan-monday")).toBeTruthy();
  expect(byKey("actual-run-sunday-cross-week")).toBeNull();
  expect(links()).toEqual([]);
});

it("credits Monday once while the corrected Sunday run stays in the recorded week", async () => {
  vi.setSystemTime(new Date(2026, 11, 16, 12));
  const sunday = activity("sunday", at(13), { distanceMiles: 2, sourceProvider: "apple" });
  state.workouts = [sunday, excluded, withdrawn];
  state.overrides.sunday = { ...appleOverride, workoutId: "sunday", distanceMilesOverride: 4 };
  state.plans = [{ ...running, weeks: [
    { weekNumber: 1, entries: [{ ...running.weeks[0].entries[0], distanceMiles: 5 }] },
    { weekNumber: 2, entries: [{ id: "mon", weekIndex: 1, weekday: 1, dayOfWeek: 0,
      distanceMiles: 7, runType: "outdoor", description: "Monday session" }] },
  ] }];
  await showCurrentPage();
  expect(links()).toEqual(["/runs/sunday"]);
  expect(byKey("run:sunday")?.textContent).toContain("4.00 mi");
  expect(host.textContent).toContain("Plan mileage0.0 of 5.0 mi");
  await click(host.querySelector('button[aria-label="Next week"]'));
  expect(host.textContent).toContain("Plan mileage4.0 of 7.0 mi");
  expect(byKey("planned-running-run-plan-mon")).toBeTruthy();
  expect(links()).toEqual([]);
});
