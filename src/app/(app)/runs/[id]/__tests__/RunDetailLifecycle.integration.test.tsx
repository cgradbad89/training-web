import { qualifyRun } from "@/utils/effectiveRunHistory";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RoutePoint } from "@/services/routes";
import { improvingNine } from "@/utils/__tests__/fixtures/currentImpactFixture";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  path: "/runs/synthetic-run", epoch: 1, currentEpoch: 1,
  sessionGuard: vi.fn(),
  workout: null as HealthWorkout | null,
  splitRead: vi.fn(), routeRead: vi.fn(), cacheWrite: vi.fn(), splitWrite: vi.fn(),
  bestEfforts: vi.fn(), weather: vi.fn(), cluster: vi.fn(), backfill: vi.fn(),
  hydrate: vi.fn(), impact: vi.fn(), fetchRaces: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: h.workout?.workoutId ?? "synthetic-run" }), usePathname: () => h.path, useRouter: () => ({ back: vi.fn() }) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "synthetic-owner" }, sessionEpoch: h.epoch, isSessionCurrent: h.sessionGuard }) }));
// Stable identities, as the real provider publishes them (the page derives from them in memos).
const appData = vi.hoisted(() => ({
  value: {
    workouts: [] as unknown[], races: [] as unknown[], overrides: {} as Record<string, unknown>, patchOverrides: () => {},
    sourceHasLoaded: { workouts: true, overrides: true, races: true, plans: true, settings: true },
    workoutsHistoryComplete: true, workoutsResolution: "success", racesResolution: "success", overridesResolution: "success",
  },
}));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => appData.value }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => ({ showNavWarning: false, confirmNav: vi.fn(), cancelNav: vi.fn(), guardNavigation: (go: () => void) => go() }) }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({ doc: vi.fn(), getDoc: async () => ({ exists: () => false }) }));
vi.mock("@/services/healthWorkouts", () => ({
  fetchHealthWorkout: async () => h.workout,
  fetchHealthWorkoutsInRange: async () => [], fetchLatestWorkoutId: async () => null,
  fetchWorkoutsByRouteCluster: async () => [],
  saveRunDetailCaches: h.cacheWrite, computeAndStoreBestEfforts: h.bestEfforts, hasAttemptedBestEfforts: () => false, checkBestEffortsRouteGrowth: async () => false,
  saveWeatherForWorkoutIfAbsent: h.weather, saveRouteClusterId: h.cluster, backfillRouteClusterIds: h.backfill,
}));
vi.mock("@/services/shoes", () => ({ fetchShoes: async () => [], fetchManualShoeAssignmentsMap: async () => ({}), saveManualAssignments: vi.fn() }));
vi.mock("@/services/workoutOverrides", () => ({ fetchOverride: async () => null, fetchAllOverrides: async () => ({}), saveOverride: vi.fn(), deleteOverride: vi.fn(), excludeWorkout: vi.fn(), restoreWorkout: vi.fn() }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: async () => null }));
vi.mock("@/services/races", () => ({ fetchRaces: h.fetchRaces }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/services/fastFinishSplits", () => ({ hydrateFastFinishSplits: h.hydrate }));
vi.mock("@/utils/runImpact", async importOriginal => ({ ...await importOriginal<typeof import("@/utils/runImpact")>(), computeRunImpact: h.impact }));
vi.mock("@/utils/routeCache", () => ({ getRoutePoints: h.routeRead, isRouteCached: () => false, evictRoute: vi.fn() }));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: h.splitRead, saveMileSplitCache: h.splitWrite }));
vi.mock("@/utils/bestEfforts", async importOriginal => ({ ...await importOriginal<typeof import("@/utils/bestEfforts")>(), shouldRecomputeBestEfforts: () => false, assessBestEffortsCache: () => ({ state: "valid_current", recompute: false, reasons: [] }) }));
vi.mock("@/lib/weather", () => ({ fetchWeatherForRun: async () => null }));

import RunDetailPage from "../page";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const points: RoutePoint[] = Array.from({ length: 20 }, (_, index) => ({
  index, lat: 38 + index * 0.001, lng: -77, altitude: 10,
  timestamp: new Date(Date.UTC(2026, 9, 14, 12, 0, index * 30)).toISOString(), speed: 3, hr: 140,
}));
let root: Root;
let container: HTMLDivElement;
async function render() { await act(async () => { root.render(<RunDetailPage />); }); }
function tab(name: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === name)!;
}
async function selectTab(name: string) { await act(async () => tab(name).click()); }
beforeEach(() => {
  h.path = "/runs/synthetic-run"; h.epoch = 1; h.currentEpoch = 1;
  h.sessionGuard.mockImplementation((epoch: number) => epoch === h.currentEpoch);
  h.workout = { workoutId: "synthetic-run", name: "Synthetic Run", displayType: "Run", activityType: "running", startDate: new Date("2026-10-14T12:00:00Z"), endDate: new Date("2026-10-14T12:10:00Z"), syncedAt: new Date(), durationSeconds: 600, distanceMiles: 1.3, distanceMeters: 2092, hasRoute: true, routeComplete: true, isRunLike: true, avgHeartRate: 140, avgPaceSecPerMile: 460, avgSpeedMPS: 3.5, calories: 100, sourceName: "Synthetic", hrDriftPct: null, cadenceSPM: null, efficiencyRaw: null, efficiencyScore: null, elevationGainM: 0, routeClusterId: "already-clustered" };
  for (const fn of [h.splitRead, h.routeRead, h.cacheWrite, h.splitWrite, h.bestEfforts, h.weather, h.cluster, h.backfill]) fn.mockReset();
  h.hydrate.mockReset().mockResolvedValue({ runs: [], routeFetches: 0 });
  h.impact.mockReset().mockReturnValue(null);
  h.fetchRaces.mockReset().mockResolvedValue([]);
  h.splitRead.mockResolvedValue([]); h.routeRead.mockResolvedValue(points);
  h.cacheWrite.mockResolvedValue(undefined); h.splitWrite.mockResolvedValue(undefined); h.backfill.mockResolvedValue(0);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("Run Detail operation ownership at page boundaries", () => {
  it.each([
    ["Outdoor Run", 0, "HR drift0.0%"], ["Outdoor Run", -4.25, "HR drift−4.3%"],
    ["Outdoor Run", null, "No valid stored drift"], ["Run", 7, "Outdoor setting unknown"],
  ] as const)("checks native %s drift %s against the same long-run criteria", async (displayType, hrDriftPct, expected) => {
    h.workout = { ...h.workout!, displayType, hrDriftPct, distanceMiles: 6, distanceMeters: 6 * 1609.344,
      durationSeconds: 3600, endDate: new Date("2026-10-14T13:00:00Z") };
    await render();
    await selectTab("Comparisons");
    expect(container.querySelector('[aria-label="Run Durability"]')?.textContent).toContain(expected);
  });

  it("shows verified R1 timer and elapsed on remount, then hides a withdrawn run without native telemetry", async () => {
    vi.stubEnv("NEXT_PUBLIC_GARMIN_R1_FIXTURE", "true");
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
    const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
    const run = qualifyRun({workoutId, activeGeneration: "a".repeat(64), publicationRevision: 1,
      startMs: +new Date(2026, 9, 22, 9), importedMs: +new Date(2026, 9, 22, 10),
      distanceMeters: 1609.344, timerSeconds: 510, elapsedSeconds: 540});
    h.path = "/runs/" + workoutId;
    h.workout = run;
    const prior = appData.value;
    try {
      appData.value = {...prior, workouts: [run]};
      await render();
      expect(container.textContent).toContain("Garmin · Timer");
      expect(container.textContent).toContain("Active energy unavailable");
      await act(async () => root.render(null));
      await render();
      expect(container.textContent).toContain("Elapsed");
      appData.value = {...prior, workouts: []};
      await render();
      expect(container.textContent).not.toContain("Garmin · Timer");
      for (const fn of [h.splitRead, h.routeRead, h.cacheWrite, h.splitWrite, h.bestEfforts, h.weather, h.cluster])
        expect(fn).not.toHaveBeenCalled();
    } finally { appData.value = prior; }
  });
  it("exposes four keyboard-accessible views and keeps exact record evidence in its panel", async () => {
    await render();
    const overview = tab("Overview");
    const performance = tab("Performance");
    const splits = tab("Splits & Laps");
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(container.textContent).toContain("Show route map");
    overview.focus();
    await act(async () => overview.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(document.activeElement).toBe(performance);
    expect(performance.getAttribute("aria-selected")).toBe("true");
    expect(container.textContent).not.toContain("Show route map");
    await selectTab("Splits & Laps");
    expect(container.querySelector('[role="tabpanel"]:not([hidden])')?.id).toBe(splits.getAttribute("aria-controls"));
    expect(container.textContent).toContain("Device lap evidence is unavailable for this recording.");
    await selectTab("Comparisons");
    const comparisons = container.querySelector('[role="tabpanel"]:not([hidden])')!;
    expect(comparisons.querySelector("h2")?.textContent).toBe("Training contribution");
    expect(comparisons.textContent).toContain("Run Durability");
    expect(comparisons.textContent).toContain("Long-run durability requires at least 6 miles");
    expect(comparisons.textContent).not.toContain("Model estimates");
    expect(comparisons.textContent).not.toContain("Current half-marathon estimate");
    expect(h.routeRead).toHaveBeenCalledOnce();
  });
  it.each(["preview", "production"])("restores the current-estimate impact card, with no legacy prediction or hydration, under the gate in %s", async deployment => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", deployment === "production" ? undefined : "true");
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", deployment);
    h.fetchRaces.mockResolvedValue([{ id: "target", name: "Half", raceDate: "2027-03-20", raceDistance: "halfMarathon", isActive: true }]);
    await render();
    // TW-03B-10: Training Effect now has its own disclosure, so select by summary text.
    const estimates = Array.from(container.querySelectorAll("details")).find((candidate) => candidate.querySelector("summary")?.textContent === "Model estimates")!;
    expect(estimates, "Model estimates disclosure").toBeTruthy();
    expect(estimates.querySelector("summary")?.textContent).toBe("Model estimates");
    expect(estimates.hasAttribute("open")).toBe(false);
    expect(estimates.textContent).toContain("Model outputs");
    expect(h.hydrate).not.toHaveBeenCalled();
    expect(h.impact).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Numerical estimate unavailable");
    expect(container.textContent).toContain("Current half-marathon estimate");
    // Shared AppData holds no races here, so only the estimate tile reports why it is unavailable.
    expect(container.querySelector('[data-testid="impact-state"]')?.textContent).toBe("No race result to anchor an estimate");
    // The unrelated visible map/splits flow still works.
    expect(h.routeRead).toHaveBeenCalledOnce();
  });
  it("computes the with/without-run estimate from shared AppData evidence and starts no extra reads", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", undefined);
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-26T16:00:00.000Z"));
    try {
      const fixture = improvingNine();
      // The viewed run is one of the shared (full-history) evidence runs, exactly as in production.
      appData.value = { ...appData.value, races: fixture.races as unknown[], overrides: {},
        workouts: fixture.workouts.map(w => w.workoutId === "cur-3-1" ? { ...w, workoutId: "synthetic-run" } : w) };
      h.fetchRaces.mockResolvedValue([]);
      await render();
      const text = container.textContent ?? "";
      expect(text).toContain("Current half-marathon estimate");
      expect(container.querySelector('[data-testid="impact-with"]')?.textContent).toBe("~2:11");
      expect(container.querySelector('[data-testid="impact-delta"]')?.textContent).toBe("▼ 18 s");
      expect(text).toContain("not a measured fitness gain");
      // Legacy model never runs, and the card adds no telemetry/route reads of its own.
      expect(h.hydrate).not.toHaveBeenCalled(); expect(h.impact).not.toHaveBeenCalled();
      expect(h.routeRead).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      appData.value = { ...appData.value, workouts: [], races: [], overrides: {} };
    }
  });
  it("retains legacy hydration and impact calculation when the gate is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", "false");
    h.fetchRaces.mockResolvedValue([{ id: "target", name: "Half", raceDate: "2027-03-20", raceDistance: "halfMarathon", isActive: true }]);
    await render();
    expect(h.hydrate).toHaveBeenCalled();
    expect(h.impact).toHaveBeenCalled();
    expect(container.textContent).not.toContain("Numerical estimate unavailable");
    expect(container.textContent).not.toContain("Current half-marathon estimate");
  });
  it("does not start a route query when a pending split read fails after unmount", async () => {
    const pending = deferred<never>(); h.splitRead.mockReturnValue(pending.promise);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await render(); expect(h.routeRead).not.toHaveBeenCalled();
    await act(async () => { root.unmount(); pending.reject(new Error("synthetic read failure")); });
    expect(h.routeRead).not.toHaveBeenCalled(); expect(h.cacheWrite).not.toHaveBeenCalled();
  });
  it("does not publish caches when the owner session retires before a route resolves", async () => {
    const pending = deferred<RoutePoint[]>(); h.routeRead.mockReturnValue(pending.promise);
    await render(); expect(h.routeRead).toHaveBeenCalledOnce();
    h.currentEpoch = 2; // Synchronous AuthContext retirement, before React rerenders.
    await act(async () => pending.resolve(points));
    expect(h.cacheWrite).not.toHaveBeenCalled(); expect(h.splitWrite).not.toHaveBeenCalled();
  });
  it("does not let a retained detail page write after navigation to Personal Insights", async () => {
    const pending = deferred<RoutePoint[]>(); h.routeRead.mockReturnValue(pending.promise);
    await render(); h.path = "/personal-insights"; await render();
    await act(async () => pending.resolve(points));
    expect(h.cacheWrite).not.toHaveBeenCalled(); expect(h.splitWrite).not.toHaveBeenCalled();
  });
  it("still creates complete route and mile caches for an active legitimate detail view", async () => {
    await render();
    expect(h.routeRead).toHaveBeenCalledOnce(); expect(h.cacheWrite).toHaveBeenCalledOnce();
    expect(h.cacheWrite.mock.calls[0][2]).toHaveProperty("overlayChartCache");
    expect(h.splitWrite).toHaveBeenCalledOnce();
  });
  it("skips raw acquisition and repeat writes when persisted detail caches are valid", async () => {
    h.cacheWrite.mockImplementation(async (_uid, _id, updates) => { h.workout = { ...h.workout!, ...updates }; });
    h.splitWrite.mockImplementation(async (_uid, _id, writes) => {
      h.splitRead.mockResolvedValue(writes.map((write: { docId: string; data: object }) => ({ id: write.docId, ...write.data })));
    });
    await render();
    expect(h.cacheWrite).toHaveBeenCalledOnce(); expect(h.splitWrite).toHaveBeenCalledOnce();
    await act(async () => root.unmount()); root = createRoot(container); await render();
    expect(h.routeRead).toHaveBeenCalledOnce(); expect(h.cacheWrite).toHaveBeenCalledOnce(); expect(h.splitWrite).toHaveBeenCalledOnce();
  });
  it("makes no telemetry reads or back-fills for a manual run and shows honest no-GPS copy", async () => {
    h.workout = { ...h.workout!, entrySource: "manual", sourceName: "Manual Entry", hasRoute: false, routeComplete: undefined, routeClusterId: undefined, elevationGainM: null, notes: "Felt strong", customTitle: "Birthday run" };
    await render();
    expect(h.routeRead).not.toHaveBeenCalled(); expect(h.splitRead).not.toHaveBeenCalled();
    expect(h.cacheWrite).not.toHaveBeenCalled(); expect(h.splitWrite).not.toHaveBeenCalled();
    expect(h.bestEfforts).not.toHaveBeenCalled(); expect(h.weather).not.toHaveBeenCalled(); expect(h.cluster).not.toHaveBeenCalled();
    const text = container.textContent ?? "";
    expect(text).toContain("Birthday run"); expect(text).toContain("Manual"); expect(text).toContain("Felt strong");
    expect(text).toContain("no GPS route, splits, or elevation");
    expect(text).not.toContain("Route still syncing"); expect(text).not.toContain("Route data not yet synced");
    expect(text).not.toContain("Mile Splits");
    expect(text).toContain("Delete");
  });
  it("keeps Apple Health runs on the override workflow with no Delete action", async () => {
    await render();
    expect(container.textContent).toContain("Exclude");
    expect([...container.querySelectorAll("button")].some(button => button.textContent?.trim() === "Delete")).toBe(false);
    expect(container.querySelector('[title="Edit workout"]')).not.toBeNull();
    expect(container.querySelector('[title="Edit activity"]')).toBeNull();
  });
  it("shows acquisition failure without publishing an incomplete route cache", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.routeRead.mockRejectedValue(new Error("The route exceeds the 25,000-document detail limit."));
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("No partial route cache was saved");
    expect(h.cacheWrite).not.toHaveBeenCalled(); expect(h.splitWrite).not.toHaveBeenCalled();
  });
});

it.each([{distanceMiles:2},{customTitle:"New title"},{durationSeconds:700}])("warns when refreshed history has a different detail %j",async patch => {
  const prior = appData.value;
  try {
    appData.value = {...prior,workouts:[h.workout!]};
    await render();
    appData.value = {...prior,workouts:[{...h.workout!,...patch}]};
    await render();
    expect(container.textContent).toContain("This run has changed");
    const reload = [...container.querySelectorAll("button")].find(b=>b.textContent === "Retry");
    h.workout = {...h.workout!, ...patch};
    await act(async () => reload!.click());
    expect(container.textContent).not.toContain("This run has changed");
  } finally { appData.value = prior; }
});
