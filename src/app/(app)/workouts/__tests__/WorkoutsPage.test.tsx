import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type WorkoutOverride } from "@/types/workoutOverride";
import { type UserSettings } from "@/types/userSettings";
import { type AppDataResolution } from "@/contexts/AppDataContext";

// React 19 requires this flag for act() to flush effects/microtasks in tests.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Regression coverage for the Workouts-page ↔ Dashboard override desync
 * (PRD.md §6): workouts/page.tsx used to keep its own page-local `overrides`
 * state (a separate fetchAllOverrides(uid) call), so excluding/restoring a
 * workout there — or excluding via the duplicate-suggestion banner — never
 * reached AppDataContext's shared `overrides`, leaving Dashboard showing a
 * workout the user had just excluded. The fix routes the page through
 * useAppData()'s `overrides` + `patchOverrides` (the same mechanism
 * dashboard/page.tsx and runs/page.tsx already use), so every write is
 * visible everywhere. These tests assert patchOverrides is actually called
 * — the previous local-state bug would still pass a "workout disappears from
 * this page" test, which is why that alone isn't a sufficient regression
 * guard.
 */

// ── Shared, hoisted handles the mocks read/write ──────────────────────────────
const h = vi.hoisted(() => ({
  generateCsv: vi.fn(() => ""),
  patchOverrides: vi.fn(),
  refreshWorkouts: vi.fn(),
  patchTrainingLoad: vi.fn(),
  enrichTrainingLoads: vi.fn(),
  useAppDataReturn: {
    workouts: [] as HealthWorkout[],
    overrides: {} as Record<string, WorkoutOverride>,
    workoutsLoading: false,
    overridesLoading: false,
    settingsLoading: false,
    settingsResolution: "success" as AppDataResolution,
    userSettings: null as UserSettings | null,
    maxHr: 185,
    restingHr: 60,
  },
  excludeWorkout: vi.fn(),
  restoreWorkout: vi.fn(),
  fetchUserSettings: vi.fn(),
  fetchDismissedDuplicates: vi.fn(),
  dismissDuplicate: vi.fn(),
  fetchHRStream: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { uid: "u1" }, loading: false }),
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    workouts: h.useAppDataReturn.workouts,
    overrides: h.useAppDataReturn.overrides,
    workoutsLoading: h.useAppDataReturn.workoutsLoading,
    overridesLoading: h.useAppDataReturn.overridesLoading,
    settingsLoading: h.useAppDataReturn.settingsLoading,
    settingsResolution: h.useAppDataReturn.settingsResolution,
    userSettings: h.useAppDataReturn.userSettings,
    maxHr: h.useAppDataReturn.maxHr,
    restingHr: h.useAppDataReturn.restingHr,
    patchOverrides: h.patchOverrides,
    refreshWorkouts: h.refreshWorkouts,
    patchTrainingLoad: h.patchTrainingLoad,
  }),
}));

vi.mock("@/services/healthWorkouts", () => ({
  enrichTrainingLoads: h.enrichTrainingLoads,
}));

vi.mock("@/services/userSettings", () => ({
  fetchUserSettings: h.fetchUserSettings,
}));

vi.mock("@/services/workoutOverrides", () => ({
  excludeWorkout: h.excludeWorkout,
  restoreWorkout: h.restoreWorkout,
}));

vi.mock("@/services/dismissedDuplicates", async () => {
  const actual = await vi.importActual<typeof import("@/services/dismissedDuplicates")>(
    "@/services/dismissedDuplicates"
  );
  return {
    ...actual,
    fetchDismissedDuplicates: h.fetchDismissedDuplicates,
    dismissDuplicate: h.dismissDuplicate,
  };
});

vi.mock("@/services/hrStream", () => ({
  fetchHRStream: h.fetchHRStream,
}));

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => "/workouts" }));

// Imported after the mocks are registered.
import WorkoutsPage from "../page";
vi.mock("@/utils/exportCsv", async importOriginal => ({
  ...await importOriginal<typeof import("@/utils/exportCsv")>(),
  generateWorkoutsCsv: h.generateCsv,
  downloadCsv: vi.fn(),
}));

function buildWorkout(overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: "w1",
    name: "Strength",
    activityType: "traditional_strength_training",
    displayType: "Strength",
    startDate: new Date("2026-08-15T09:00:00"),
    endDate: new Date("2026-08-15T10:00:00"),
    durationSeconds: 3600,
    sourceName: "Apple Watch",
    isRunLike: false,
    hasRoute: false,
    hasHRStream: false,
    syncedAt: new Date("2026-08-15T10:05:00"),
    calories: 400,
    avgHeartRate: 130,
    distanceMiles: 0,
    distanceMeters: null,
    avgPaceSecPerMile: null,
    avgSpeedMPS: null,
    hrDriftPct: null,
    cadenceSPM: null,
    efficiencyRaw: null,
    efficiencyScore: null,
    elevationGainM: null,
    trainingLoadV2: 119,
    trainingLoadMethod: "avg-hr-fallback",
    ...overrides,
  } as HealthWorkout;
}

function buildOverride(workoutId: string, isExcluded: boolean): WorkoutOverride {
  return {
    workoutId,
    userId: "u1",
    isExcluded,
    excludedAt: isExcluded ? new Date().toISOString() : null,
    excludedReason: null,
    distanceMilesOverride: null,
    durationSecondsOverride: null,
    runTypeOverride: null,
    updatedAt: new Date().toISOString(),
  };
}

let container: HTMLDivElement;
let root: Root;

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<WorkoutsPage />);
  });
  await flush();
  await flush();
}

function clickWorkoutRow() {
  // MiniCalendar's day cells also use "cursor-pointer" (on <button>s in the
  // sidebar, rendered before the list), so scope to the WorkoutRow's root
  // <div> specifically rather than the first "cursor-pointer" match overall.
  const row = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[data-activity-return^="workout:"]')
  )[0];
  expect(row).toBeTruthy();
  act(() => { row!.click(); });
}

function clickButtonByText(text: string) {
  const btn = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === text
  );
  expect(btn).toBeTruthy();
  act(() => { btn!.click(); });
}

beforeEach(() => {
  // The fixtures are dated 2026 and the page defaults its year filter to the
  // current local year, so the test owns its clock instead of depending on today.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00"));
  h.patchOverrides.mockClear();
  h.refreshWorkouts.mockClear();
  h.patchTrainingLoad.mockClear();
  h.enrichTrainingLoads.mockReset().mockResolvedValue([]);
  h.excludeWorkout.mockReset().mockImplementation(async (_uid, id, reason) => ({ ...buildOverride(id, true), excludedReason: reason ?? null }));
  h.restoreWorkout.mockReset().mockImplementation(async (_uid, id) => buildOverride(id, false));
  h.fetchUserSettings.mockReset().mockResolvedValue(null);
  h.fetchDismissedDuplicates.mockReset().mockResolvedValue(new Set<string>());
  h.dismissDuplicate.mockReset().mockResolvedValue(undefined);
  h.fetchHRStream.mockReset().mockResolvedValue([]);
  h.useAppDataReturn.workouts = [];
  h.useAppDataReturn.overrides = {};
  h.useAppDataReturn.workoutsLoading = false;
  h.useAppDataReturn.overridesLoading = false;
  h.useAppDataReturn.settingsLoading = false;
  h.useAppDataReturn.settingsResolution = "success";
  h.useAppDataReturn.userSettings = null;
  h.useAppDataReturn.maxHr = 185;
  h.useAppDataReturn.restingHr = 60;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
});

describe("WorkoutsPage — shared overrides wiring", () => {
  it.each(["loading", "error"] as const)("does not enrich when settings resolution is %s", async (resolution) => {
    h.useAppDataReturn.workouts = [buildWorkout({ trainingLoadV2: undefined })];
    h.useAppDataReturn.settingsResolution = resolution;
    await mount();
    expect(h.enrichTrainingLoads).not.toHaveBeenCalled();
  });

  it("enriches with intentional defaults only after settings successfully resolve missing", async () => {
    const source = buildWorkout({ trainingLoadV2: undefined });
    h.useAppDataReturn.workouts = [source];
    h.useAppDataReturn.settingsResolution = "loading";
    await mount();
    expect(h.enrichTrainingLoads).not.toHaveBeenCalled();
    h.useAppDataReturn.settingsResolution = "success";
    await act(async () => root.render(<WorkoutsPage />));
    await flush();
    expect(h.enrichTrainingLoads).toHaveBeenCalledOnce();
    expect(h.enrichTrainingLoads).toHaveBeenCalledWith("u1", [source], null, { isCurrent: expect.any(Function) });
  });

  it("enriches raw non-run inputs with stored settings while displaying effective overrides", async () => {
    const source = buildWorkout({ trainingLoadV2: undefined, durationSeconds: 3600 });
    h.useAppDataReturn.workouts = [source, buildWorkout({ workoutId: "run", isRunLike: true })];
    const settings = { maxHeartRate: 190, restingHeartRate: 70 } as UserSettings;
    h.useAppDataReturn.userSettings = settings;
    h.useAppDataReturn.maxHr = 190;
    h.useAppDataReturn.restingHr = 70;
    h.useAppDataReturn.overrides = {
      w1: { ...buildOverride("w1", false), durationSecondsOverride: 7200 },
    };
    await mount();
    expect(h.enrichTrainingLoads).toHaveBeenCalledWith("u1", [source], settings, { isCurrent: expect.any(Function) });
    expect(h.enrichTrainingLoads.mock.calls[0][1][0]).toBe(source);
    // The writer uses 60 minutes, while the activity row still shows the
    // persisted 120-minute override through the existing effective selector.
    expect(container.textContent).toContain("2:00:00");
    expect(source.durationSeconds).toBe(3600);
  });

  it("uses shared settings anchors without a redundant page-local settings read", async () => {
    const workout = buildWorkout({
      trainingLoadV2: undefined,
      trainingLoadMethod: undefined,
      avgHeartRate: 160,
    });
    h.useAppDataReturn.workouts = [workout];
    function exportSelection() {
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="Export Workouts"]')!.click());
      clickButtonByText("Export CSV");
    }
    await mount();

    expect(h.fetchUserSettings).not.toHaveBeenCalled();
    exportSelection();
    expect(h.generateCsv).toHaveBeenLastCalledWith([workout], 185, 60, false);

    h.useAppDataReturn.maxHr = 210;

    await act(async () => {
      root.render(<WorkoutsPage />);
    });
    await flush();
    exportSelection();
    expect(h.generateCsv).toHaveBeenLastCalledWith([workout], 210, 60, false);
  });

  it("reads overrides from the shared AppDataContext, not a page-local fetch", async () => {
    // A workout excluded in the SHARED context's overrides must be hidden
    // here without this page ever calling fetchAllOverrides itself — there
    // is no page-local override fetch left to race or diverge from Dashboard.
    h.useAppDataReturn.workouts = [buildWorkout({ workoutId: "w1" })];
    h.useAppDataReturn.overrides = { w1: buildOverride("w1", true) };
    await mount();

    // "Strength" itself is ambiguous — it's also a category-tab label — so
    // assert on the empty state that only appears when allWorkouts is empty,
    // i.e. the excluded workout was actually filtered out of the "All" list.
    expect(container.textContent).toContain("No workouts in 2026");
    expect(container.querySelector("div.cursor-pointer")).toBeNull();
  });

  it("filters category, month and source together and reviews excluded records without exporting them", async () => {
    h.useAppDataReturn.workouts = [
      buildWorkout(), buildWorkout({ workoutId: "yoga", activityType: "yoga" }),
      buildWorkout({ workoutId: "manual", entrySource: "manual" }),
      buildWorkout({ workoutId: "old", startDate: new Date("2026-06-15T10:00:00") }),
      buildWorkout({ workoutId: "hidden" }),
    ];
    h.useAppDataReturn.overrides = { hidden: buildOverride("hidden", true) };
    await mount();
    const rows = () => Array.from(container.querySelectorAll<HTMLElement>("[data-activity-return]"), n => n.dataset.activityReturn);
    const change = (selector: string, value: string) => {
      const el = container.querySelector<HTMLSelectElement>(selector)!;
      act(() => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); });
    };
    change('[aria-label="Month"]', "1");
    expect(container.textContent).toContain("No workouts in January 2026");
    clickButtonByText("Excluded · 0");
    expect(container.textContent).toContain("No excluded workouts in January 2026");
    clickButtonByText("Excluded · 0");
    change('[aria-label="Month"]', "8");
    change('[aria-label="Category"]', "strength");
    expect(rows().sort()).toEqual(["workout:manual", "workout:w1"]);
    change("label select", "Manual Entry");
    expect(rows()).toEqual(["workout:manual"]);
    expect(buttonWithTitle("Export Workouts")).toBeTruthy();
    clickButtonByText("Excluded · 0");
    expect(rows()).toEqual([]);
    expect(buttonWithTitle("Export Workouts")).toBeNull();
    clickButtonByText("Clear filters");
    expect(rows()).toHaveLength(4);
    const dialog = container.querySelector("dialog")!;
    dialog.showModal = vi.fn();
    dialog.close = vi.fn();
    act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click());
    expect(dialog.showModal).toHaveBeenCalledOnce();
    clickButtonByText("View excluded workouts · 1");
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(rows()).toEqual(["workout:hidden"]);
    function buttonWithTitle(title: string) {
      return container.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
    }
  });

  it("excluding a workout via WorkoutDetailModal calls the shared patchOverrides with isExcluded: true", async () => {
    h.useAppDataReturn.workouts = [buildWorkout({ workoutId: "w1" })];
    await mount();

    clickWorkoutRow();
    await flush();
    clickButtonByText("Exclude Workout");
    await flush();
    clickButtonByText("Exclude");
    await flush();

    expect(h.excludeWorkout).toHaveBeenCalledWith("u1", "w1");
    expect(h.patchOverrides).toHaveBeenCalledTimes(1);

    const updater = h.patchOverrides.mock.calls[0][0] as (
      prev: Record<string, WorkoutOverride>
    ) => Record<string, WorkoutOverride>;
    const result = updater({});
    expect(result.w1).toMatchObject({ workoutId: "w1", isExcluded: true });
  });

  it("restoring an excluded workout via WorkoutDetailModal calls the shared patchOverrides with isExcluded: false", async () => {
    h.useAppDataReturn.workouts = [buildWorkout({ workoutId: "w1" })];
    h.useAppDataReturn.overrides = { w1: buildOverride("w1", true) };
    await mount();

    // The excluded workout only shows under the "Excluded" tab.
    clickButtonByText("Excluded · 1");
    await flush();
    clickWorkoutRow();
    await flush();
    clickButtonByText("Restore Workout");
    await flush();

    expect(h.restoreWorkout).toHaveBeenCalledWith("u1", "w1");
    expect(h.patchOverrides).toHaveBeenCalledTimes(1);

    const updater = h.patchOverrides.mock.calls[0][0] as (
      prev: Record<string, WorkoutOverride>
    ) => Record<string, WorkoutOverride>;
    const result = updater({ w1: buildOverride("w1", true) });
    expect(result.w1).toMatchObject({ workoutId: "w1", isExcluded: false });
  });

  it("excluding via the duplicate-suggestion banner calls the shared patchOverrides with isExcluded: true", async () => {
    const otf = buildWorkout({
      workoutId: "otf1",
      displayType: "HIIT",
      activityType: "high_intensity_interval_training",
      startDate: new Date("2026-08-15T09:00:00"),
      durationSeconds: 3600,
    });
    const manual = buildWorkout({
      workoutId: "manual1",
      displayType: "Strength",
      activityType: "traditional_strength_training",
      startDate: new Date("2026-08-15T09:10:00"),
      durationSeconds: 3300,
    });
    h.useAppDataReturn.workouts = [otf, manual];
    await mount();

    clickButtonByText("Exclude HIIT");
    await flush();

    expect(h.excludeWorkout).toHaveBeenCalledWith("u1", "otf1", "auto-suggested duplicate");
    expect(h.patchOverrides).toHaveBeenCalledTimes(1);

    const updater = h.patchOverrides.mock.calls[0][0] as (
      prev: Record<string, WorkoutOverride>
    ) => Record<string, WorkoutOverride>;
    const result = updater({});
    expect(result.otf1).toMatchObject({
      workoutId: "otf1",
      isExcluded: true,
      excludedReason: "auto-suggested duplicate",
    });
  });
});

describe("WorkoutsPage — duplicate banner save feedback", () => {
  const UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    h.useAppDataReturn.workouts = [
      buildWorkout({ workoutId: "otf1", displayType: "HIIT", activityType: "high_intensity_interval_training" }),
      buildWorkout({ workoutId: "manual1", startDate: new Date("2026-08-15T09:10:00") }),
    ];
    await mount();
  });
  afterEach(() => logged.mockRestore());

  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);
  const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label);

  it("shows a failed exclusion and enables the button again", async () => {
    h.excludeWorkout.mockRejectedValueOnce(new Error("offline"));
    clickButtonByText("Exclude HIIT");
    await flush();
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(button("Exclude HIIT")!.disabled).toBe(false);
    expect(h.patchOverrides).not.toHaveBeenCalled();
  });

  it("excludes on retry and clears the error", async () => {
    h.excludeWorkout.mockRejectedValueOnce(new Error("offline"));
    clickButtonByText("Exclude HIIT");
    await flush();
    clickButtonByText("Exclude HIIT");
    await flush();
    expect(h.excludeWorkout).toHaveBeenCalledTimes(2);
    expect(h.patchOverrides).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([]);
  });

  it("puts the suggestion back, still open, after a failed dismissal and dismisses on retry", async () => {
    let fail!: (cause: Error) => void;
    h.dismissDuplicate.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const review = () => container.querySelector<HTMLDetailsElement>('details[data-part="review"]');
    await act(async () => { review()!.open = true; review()!.dispatchEvent(new Event("toggle")); });
    clickButtonByText("Dismiss");
    await flush();
    expect(button("Dismiss")).toBeUndefined();

    await act(async () => fail(new Error("offline")));
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(review()!.open).toBe(true);

    clickButtonByText("Dismiss");
    await flush();
    expect(h.dismissDuplicate.mock.calls).toEqual(Array(2).fill(["u1", "otf1", "manual1"]));
    expect(button("Dismiss")).toBeUndefined();
    expect(alerts()).toEqual([]);
  });
});
