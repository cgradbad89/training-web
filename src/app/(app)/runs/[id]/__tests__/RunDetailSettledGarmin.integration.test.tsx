import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qualifyRun, type QualifiedRun } from "@/utils/effectiveRunHistory";
import type { RoutePoint } from "@/services/routes";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { addedWires } from "@/lib/garmin/__tests__/addedKindFixtures";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
const h = vi.hoisted(() => ({
  path: "", currentEpoch: 1, workout: null as unknown,
  user: { uid: "synthetic-owner" }, settled: vi.fn(), native: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "230b44e4-1fbc-4785-9603-85ae0df3b500" }), usePathname: () => h.path, useRouter: () => ({ back: vi.fn() }),
}));
// The map is the visible consumer of the projection's route points.
vi.mock("next/dynamic", () => ({ default: () => ({ points }: { points?: unknown[] }) => <i data-points={points?.length} /> }));
vi.mock("@/hooks/useAuth", () => {
  // Stable identity, as AuthContext provides: the detail effect depends on it.
  const isSessionCurrent = (epoch: number) => epoch === h.currentEpoch;
  return { useAuth: () => ({ user: h.user, sessionEpoch: 1, isSessionCurrent }) };
});
const appData = vi.hoisted(() => ({
  value: {
    workouts: [] as unknown[], races: [], overrides: {}, patchOverrides: () => {},
    sourceHasLoaded: { workouts: true, overrides: true, races: true, plans: true, settings: true },
    workoutsHistoryComplete: true, workoutsResolution: "success", racesResolution: "success", overridesResolution: "success",
  },
}));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => appData.value }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => ({ showNavWarning: false, confirmNav: vi.fn(), cancelNav: vi.fn(), guardNavigation: (go: () => void) => go() }) }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({ doc: vi.fn(), getDoc: async () => ({ exists: () => false }) }));
vi.mock("@/services/workoutAuthorityMode", () => ({ standingWorkoutWrites: () => true }));
vi.mock("@/services/garminSyncClient", () => ({ garminSettledDetail: h.settled }));
vi.mock("@/services/healthWorkouts", () => ({
  fetchHealthWorkout: async () => h.workout, fetchHealthWorkoutsInRange: async () => [], fetchLatestWorkoutId: async () => null,
  fetchWorkoutsByRouteCluster: async () => [], saveRunDetailCaches: h.native, computeAndStoreBestEfforts: h.native,
  hasAttemptedBestEfforts: () => false, checkBestEffortsRouteGrowth: async () => false,
  saveWeatherForWorkoutIfAbsent: h.native, saveRouteClusterId: h.native,
  // Page-wide upkeep over the recent-runs list, not a reader or writer for this run.
  backfillRouteClusterIds: async () => {},
}));
vi.mock("@/services/shoes", () => ({ fetchShoes: async () => [], fetchManualShoeAssignmentsMap: async () => ({}), saveManualAssignments: vi.fn() }));
vi.mock("@/services/workoutOverrides", () => ({
  fetchOverride: async () => null, fetchAllOverrides: async () => ({}), saveOverride: vi.fn(), deleteOverride: vi.fn(),
  excludeWorkout: vi.fn(), restoreWorkout: vi.fn(),
}));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: async () => null }));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/utils/routeCache", () => ({
  getRoutePoints: h.native, isRouteCached: () => false, evictRoute: vi.fn(), getRouteCacheEpoch: () => 0,
}));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: h.native, saveMileSplitCache: h.native }));
vi.mock("@/lib/weather", () => ({ fetchWeatherForRun: async () => null }));

import RunDetailPage from "../page";

const start = Date.UTC(2026, 11, 22, 13);
const summary = qualifyRun({
  workoutId, activeGeneration: "a".repeat(64), publicationRevision: 1, startMs: start, importedMs: start + 3_600_000,
  distanceMeters: 1609.344, timerSeconds: 510, elapsedSeconds: 540,
});
const points: RoutePoint[] = Array.from({ length: 20 }, (_, index) => ({
  index, lat: 38 + index * 0.0007, lng: -77, altitude: 10, timestamp: new Date(start + index * 27_000).toISOString(), speed: 3, hr: 140,
}));
function detail(distanceBreaks: { ordinal: number; reset: boolean; afterMissing: boolean }[] = []): QualifiedRun {
  return {
    ...summary,
    laps: [{ lapIndex: 0, distanceM: 1609.344, timerSeconds: 511, elapsedSeconds: 541, avgHeartRate: 143 }],
    projection: {
      geometry: { status: "unavailable" }, altitudeRoute: { status: "available", values: points },
      hrStream: { status: "unavailable" }, mileHR: { status: "unavailable" }, distanceBreaks,
    },
  };
}

let root: Root;
let container: HTMLDivElement;
const render = () => act(async () => root.render(<RunDetailPage />));
const press = (name: string) => act(async () =>
  [...container.querySelectorAll<HTMLElement>("button")].find(item => item.textContent === name)!.click());
beforeEach(() => {
  h.path = "/runs/" + workoutId;
  h.currentEpoch = 1;
  h.workout = summary;
  appData.value.workouts = [summary];
  h.settled.mockReset();
  h.native.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("Run Detail settled Garmin detail under standing writes", () => {
  it("requests the owner's detail once and shows its laps and route points", async () => {
    h.settled.mockResolvedValue(detail());
    await render();
    expect(h.settled).toHaveBeenCalledExactlyOnceWith(h.user, summary, expect.any(AbortSignal));
    await press("Show route map");
    expect(container.querySelector('[data-points="20"]')).toBeTruthy();
    await press("Splits & Laps");
    const laps = container.querySelector('[aria-label="Device laps"]')!;
    expect(laps.textContent).toContain("Lap 1");
    expect(laps.textContent).toContain("143 bpm");
    // Garmin detail never falls through to the native readers or cache writers.
    expect(h.native).not.toHaveBeenCalled();
  });

  it("derives the Garmin holder from complete effective history and retires it on exclusion or truncation", async () => {
    h.settled.mockResolvedValue(detail());
    const badges = () => container.querySelector('[aria-label="Personal records"]');
    try {
      await render();
      expect(badges()?.textContent).toContain("1 Mile PR");
      appData.value.overrides = { [workoutId]: { isExcluded: true } };
      await render();
      expect(badges()).toBeNull();
      appData.value.overrides = {};
      appData.value.workoutsHistoryComplete = false;
      await render();
      expect(badges()).toBeNull();
      expect(h.native).not.toHaveBeenCalled();
    } finally {
      appData.value.overrides = {};
      appData.value.workoutsHistoryComplete = true;
    }
  });

  it("uses recorded positions for the map and splits without inventing altitude or mile HR", async () => {
    const row = detail();
    row.projection!.geometry = { status: "available", values: points.map(({ index, lat, lng, timestamp, speed, hr }) =>
      ({ index, lat, lng, timestamp, speed, hr })) };
    row.projection!.altitudeRoute = { status: "unavailable" };
    h.settled.mockResolvedValue(row);
    await render();
    await press("Show route map");
    expect(container.querySelector('[data-points="20"]')).toBeTruthy();
    await press("Splits & Laps");
    expect(container.querySelector('[aria-label="Device laps"]')?.textContent).toContain("143 bpm");
    const splits = container.querySelector('[aria-label="App mile splits"]')!;
    expect(splits.querySelector("tbody tr")).toBeTruthy();
    expect(splits.textContent).not.toMatch(/140 bpm|143 bpm/);
    expect(h.native).not.toHaveBeenCalled();
  });

  it("uses the independent HR stream without GPS and skips long gaps", async () => {
    const row = detail();
    row.projection!.altitudeRoute = { status: "unavailable" };
    row.projection!.hrStream = { status: "available", values: [0, 60, 300, 360].map(seconds =>
      ({ timestamp: new Date(start + seconds * 1000).toISOString(), hr: 140 })) };
    h.settled.mockResolvedValue(row);
    await render();
    await press("Performance");
    const zones = container.querySelector('[aria-label="Heart Rate Zones"]')!;
    expect(zones.textContent).toContain("2:00 covered");
    expect(zones.textContent).toContain("max HR 185 bpm, resting 60 bpm");
    expect(container.querySelector('[aria-label="Pace Zones"]')).toBeNull();
    expect(h.native).not.toHaveBeenCalled();
  });

  it("withholds route points when the projection reports a distance break", async () => {
    h.settled.mockResolvedValue(detail([{ ordinal: 4, reset: true, afterMissing: false }]));
    await render();
    expect(container.textContent).not.toContain("Show route map");
    await press("Splits & Laps");
    expect(container.querySelector('[aria-label="Device laps"]')?.textContent).toContain("Lap 1");
  });

  it.each([0, 434])("updates %i active kcal without refetching immutable detail", async calories => {
    h.settled.mockResolvedValue(detail());
    await render();
    appData.value.workouts = [{ ...summary, calories }];
    await render();
    expect(container.textContent).toContain("Active calories " + calories + " kcal");
    expect(container.textContent).not.toContain("Active energy unavailable");
    expect(h.settled).toHaveBeenCalledOnce();
  });

  it("keeps the verified summary when the detail request fails", async () => {
    h.settled.mockRejectedValue(new Error("synthetic outage"));
    await render();
    expect(h.settled).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Garmin · Timer");
    expect(container.textContent).not.toContain("Show route map");
    await press("Splits & Laps");
    expect(container.querySelector('[aria-label="Device laps"]')?.textContent).not.toContain("Lap 1");
    expect(h.native).not.toHaveBeenCalled();
  });

  it.each([
    ["the page has left this run", async () => { h.path = "/personal-insights"; await render(); }],
    ["the session has retired", async () => { h.currentEpoch = 2; }],
  ])("applies nothing when %s before the detail arrives", async (_name, retire) => {
    let arrive!: (run: QualifiedRun) => void;
    h.settled.mockReturnValue(new Promise<QualifiedRun>(resolve => { arrive = resolve; }));
    await render();
    await retire();
    await act(async () => arrive(detail()));
    expect(h.settled).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Garmin · Timer");
    expect(container.textContent).not.toContain("Show route map");
    await press("Splits & Laps");
    expect(container.querySelector('[aria-label="Device laps"]')?.textContent).not.toContain("Lap 1");
  });
});

describe("Run Detail for an imported treadmill run", () => {
  const treadmill = qualifyGarminWorkout({ ...addedWires.treadmill_run, workoutId }) as QualifiedRun;
  const unavailable = { status: "unavailable" } as const;
  beforeEach(() => { h.workout = treadmill; appData.value.workouts = [treadmill]; });

  it.each([
    ["its stored detail", async () => ({ ...treadmill, laps: [], projection: {
      geometry: unavailable, altitudeRoute: unavailable, mileHR: unavailable, distanceBreaks: [],
      hrStream: { status: "available" as const, values: [{ timestamp: new Date(start).toISOString(), hr: 138 }] },
    } })],
    ["no stored detail", async () => { throw Error("synthetic outage"); }],
  ])("shows the summary with no map, route or splits given %s", async (_name, settled) => {
    h.settled.mockImplementation(settled);
    await render();
    const text = container.textContent!;
    expect(text).toContain("Treadmill Run");
    expect(text).toContain("3.00");
    expect(text).toContain("138");
    expect(container.querySelector('[aria-label="Route"]')?.textContent).toContain("No GPS route available for this run");
    expect(text).not.toContain("Show route map");
    expect(text).not.toContain("not yet synced");
    expect(container.querySelector("[data-points]")).toBeNull();
    await press("Splits & Laps");
    expect(container.textContent).toContain("Mile split data unavailable");
    expect(h.native).not.toHaveBeenCalled();
  });
});
