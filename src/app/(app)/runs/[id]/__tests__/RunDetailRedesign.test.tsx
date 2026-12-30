import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qualifyRun } from "@/utils/effectiveRunHistory";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RoutePoint } from "@/services/routes";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { RunOverlayChart } from "@/components/RunOverlayChart";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  path: "/runs/apple-outdoor",
  user: { uid: "owner-1" },
  isSessionCurrent: vi.fn(() => true),
  routerBack: vi.fn(),
  routerReplace: vi.fn(),
  workout: null as HealthWorkout | null,
  override: null as WorkoutOverride | null,
  splitRead: vi.fn(),
  routeRead: vi.fn(),
  cacheWrite: vi.fn(),
  splitWrite: vi.fn(),
  restoreWorkout: vi.fn(),
  excludeWorkout: vi.fn(),
  resetOverrideFields: vi.fn(),
  plans: [] as unknown[],
  clusterWorkouts: [] as HealthWorkout[],
}));

const appData = vi.hoisted(() => ({
  value: {
    workouts: [] as HealthWorkout[],
    races: [] as unknown[],
    overrides: {} as Record<string, WorkoutOverride>,
    patchOverrides: vi.fn(),
    sourceHasLoaded: { workouts: true, overrides: true, races: true, plans: true, settings: true },
    workoutsHistoryComplete: true,
    workoutsResolution: "success" as const,
    racesResolution: "success" as const,
    overridesResolution: "success" as const,
  },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: h.workout?.workoutId ?? "apple-outdoor" }),
  usePathname: () => h.path,
  useRouter: () => ({ back: h.routerBack, replace: h.routerReplace }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="dynamic-map" /> }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: h.user, sessionEpoch: 1, isSessionCurrent: h.isSessionCurrent }),
}));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => appData.value }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: () => ({ showNavWarning: false, confirmNav: vi.fn(), cancelNav: vi.fn(), guardNavigation: (go: () => void) => go() }) }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({ doc: vi.fn(), getDoc: async () => ({ exists: () => false }) }));
vi.mock("@/services/healthWorkouts", () => ({
  fetchHealthWorkout: async () => h.workout,
  fetchHealthWorkoutsInRange: async () => h.plans.length ? [h.workout] : [],
  fetchLatestWorkoutId: async () => null,
  fetchWorkoutsByRouteCluster: async () => h.clusterWorkouts,
  saveRunDetailCaches: h.cacheWrite,
  computeAndStoreBestEfforts: vi.fn().mockResolvedValue(undefined),
  hasAttemptedBestEfforts: () => true,
  checkBestEffortsRouteGrowth: async () => false,
  saveWeatherForWorkoutIfAbsent: vi.fn().mockResolvedValue("saved"),
  saveRouteClusterId: vi.fn().mockResolvedValue(undefined),
  backfillRouteClusterIds: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/contexts/ShoeDataContext", () => ({
  useShoeData: () => ({
    shoes: [{ id: "shoe-1", name: "Speed 4", brand: "Saucony", model: "Speed 4", isRetired: false }],
    assignments: { "apple-outdoor": "shoe-1", "treadmill-1": null },
  }),
}));
vi.mock("@/services/shoes", () => ({
  fetchShoes: async () => [],
  fetchManualShoeAssignmentsMap: async () => ({}),
  saveManualAssignments: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/services/workoutOverrides", () => ({
  fetchOverride: async () => h.override,
  fetchAllOverrides: async () => appData.value.overrides,
  saveOverrideFields: vi.fn(),
  resetOverrideFields: h.resetOverrideFields,
  excludeWorkout: h.excludeWorkout,
  restoreWorkout: h.restoreWorkout,
}));
vi.mock("@/services/userSettings", () => ({
  fetchUserSettings: async () => ({ maxHeartRate: 185, restingHeartRate: 56, thresholdPaceSecPerMile: 465 }),
}));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => h.plans }));
vi.mock("@/services/fastFinishSplits", () => ({ hydrateFastFinishSplits: async () => ({ runs: [], routeFetches: 0 }) }));
vi.mock("@/utils/routeCache", () => ({ getRoutePoints: h.routeRead, isRouteCached: () => false, evictRoute: vi.fn() }));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: h.splitRead, saveMileSplitCache: h.splitWrite }));
vi.mock("@/lib/weather", () => ({ fetchWeatherForRun: async () => null, wmoCodeToEmoji: () => "⛅" }));

import RunDetailPage from "../page";

const ROUTE_POINTS: RoutePoint[] = Array.from({ length: 24 }, (_, i) => ({
  index: i,
  lat: 38.9 + i * 0.001,
  lng: -77.04,
  altitude: 25 + i * 0.4,
  timestamp: new Date(Date.UTC(2026, 11, 7, 12, 0, i * 35)).toISOString(),
  speed: 3.3,
  hr: 142 + (i % 6),
}));

function makeAppleRun(overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: "apple-outdoor",
    name: "Outdoor Run",
    displayType: "Outdoor Run",
    activityType: "running",
    sourceProvider: "apple",
    sourceName: "Apple Watch",
    startDate: new Date("2026-12-07T12:15:00Z"),
    endDate: new Date("2026-12-07T12:53:14Z"),
    syncedAt: new Date("2026-12-07T12:55:00Z"),
    durationSeconds: 2294,
    distanceMiles: 4.82,
    distanceMeters: 4.82 * 1609.344,
    avgPaceSecPerMile: 476,
    avgSpeedMPS: 3.38,
    avgHeartRate: 144,
    calories: 412,
    cadenceSPM: 172,
    hrDriftPct: 4.2,
    elevationGainM: 38,
    efficiencyRaw: null,
    efficiencyScore: null,
    isRunLike: true,
    hasRoute: true,
    routeComplete: true,
    routeClusterId: "river-loop",
    trainingLoadV2: 58,
    trainingLoadMethod: "streamed",
    prBadges: ["5K PR"],
    bestEfforts: { "1mi": 456, "5k": 1468, "10k": null, "10mi": null, half: null },
    weather: { tempF: 52, feelsLikeF: 50, conditionCode: 2, conditionText: "Partly cloudy", windMph: 6, humidity: 58, dewPointF: 38, fetchedAt: "2026-12-07T12:55:00Z" },
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function renderPage() {
  await act(async () => {
    root.render(<RunDetailPage />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

function getTab(name: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (b) => b.textContent?.trim() === name
  )!;
}

async function clickTab(name: string) {
  await act(async () => {
    getTab(name).click();
  });
}

beforeEach(() => {
  h.path = "/runs/apple-outdoor";
  h.workout = makeAppleRun();
  h.override = null;
  h.plans = [];
  h.clusterWorkouts = [];
  h.routerBack.mockReset();
  h.routerReplace.mockReset();
  h.splitRead.mockReset().mockResolvedValue([]);
  h.routeRead.mockReset().mockResolvedValue(ROUTE_POINTS);
  h.cacheWrite.mockReset().mockResolvedValue(undefined);
  h.splitWrite.mockReset().mockResolvedValue(undefined);
  h.restoreWorkout.mockReset().mockResolvedValue({
    workoutId: "apple-outdoor", userId: "owner-1", isExcluded: false, excludedAt: null,
    excludedReason: null, distanceMilesOverride: null, durationSecondsOverride: null, runTypeOverride: null, updatedAt: "2026-12-08T00:00:00Z",
  });
  h.excludeWorkout.mockReset();
  h.resetOverrideFields.mockReset();
  appData.value = {
    workouts: [h.workout],
    races: [],
    overrides: {},
    patchOverrides: vi.fn(),
    sourceHasLoaded: { workouts: true, overrides: true, races: true, plans: true, settings: true },
    workoutsHistoryComplete: true,
    workoutsResolution: "success",
    racesResolution: "success",
    overridesResolution: "success",
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});

describe("Run Detail redesign — TW-03B-07 scenarios", () => {
  it("reserves content width for clocks, units and unavailable values at enlarged text sizes", async () => {
    h.workout = makeAppleRun({ durationSeconds: 3600, avgHeartRate: 147 });
    await renderPage();
    const summary = container.querySelector('[aria-label="Run summary"]')!;
    expect(summary.textContent).toContain("Duration1:00:00");
    expect(summary.textContent).toContain("Avg HR147bpm");
    await clickTab("Performance");
    expect(container.querySelector('[aria-label="Running dynamics"]')?.textContent).toContain("Step lengthUnavailable");
    // jsdom has no layout engine. Guard the intrinsic sizing contract here,
    // then measure rendered text ranges in the sealed browser matrix.
    const css = readFileSync("src/components/detail/detail.module.css", "utf8");
    const metric = css.match(/\.metric\s*\{([^}]+)}/)?.[1];
    expect(metric).toContain("flex: 1 1 max-content");
    expect(metric).toContain("max-width: 100%");
    expect(css.match(/\.metrics\s*\{([^}]+)}/)?.[1]).toContain("flex-wrap: wrap");
    expect(css.match(/\.metricValue\s*\{([^}]+)}/)?.[1]).not.toMatch(/ellipsis|hidden/);
  });

  it.each([true, false])("separates corrected time from the source for matched=%s", async (matched) => {
    const workoutId = "apple-outdoor";
    h.workout = makeAppleRun({ distanceMiles: 3, distanceMeters: 4828.032, durationSeconds: 1800 });
    h.override = { workoutId, userId: "owner-1", isExcluded: false, excludedAt: null,
      excludedReason: null, distanceMilesOverride: 5.25, durationSecondsOverride: 2520,
      runTypeOverride: null, updatedAt: "2026-12-08T00:00:00Z" };
    appData.value = { ...appData.value, workouts: [h.workout], overrides: { [workoutId]: h.override } };
    if (matched) h.plans = [{ id: "plan", name: "Winter plan", type: "running", status: "active",
      startDate: "2026-12-07", weeks: [{ weekNumber: 1, entries: [
        { id: "easy", weekIndex: 0, weekday: 1, dayOfWeek: 0, workoutType: "easy", distanceMiles: 5 },
      ] }] }];
    await renderPage();
    const plan = container.querySelector('[aria-label="Plan & Actual"]')!.textContent;
    expect(plan).toContain(matched ? "Actual5.25 mi · 8:00 /mi" : "Additional run");
    expect(plan).toContain("Corrected duration42:00");
    expect(plan).not.toContain("Recorded42:00");
    expect(container.textContent).toContain("Before your edit3.00 mi · 30:00");
    expect(container.textContent).toContain("Recorded duration30:00");
  });

  it("keeps a manual duration separate from device evidence", async () => {
    h.workout = makeAppleRun({ entrySource: "manual", hasRoute: false, durationSeconds: 1800 });
    await renderPage();
    expect(container.textContent).toContain("Manual duration30:00");
    expect(container.textContent).not.toContain("Recorded duration");
  });

  it("renders historical Apple outdoor run across all four tabs with qualified metrics, best efforts, similar runs, and route rankings", async () => {
    const peer = makeAppleRun({
      workoutId: "apple-peer",
      startDate: new Date("2026-12-01T12:00:00Z"),
      distanceMiles: 4.9,
      durationSeconds: 2390,
      avgPaceSecPerMile: 488,
    });
    h.clusterWorkouts = [h.workout!, peer];
    appData.value = { ...appData.value, workouts: [h.workout!, peer] };
    await renderPage();

    // Persistent summary & header
    expect(container.querySelector("h1")?.textContent).toContain("Outdoor Run");
    expect(container.textContent).toContain("4.82");
    expect(container.textContent).toContain("58");
    expect(container.textContent).toContain("Streamed HR");
    expect(container.textContent).toContain("Speed 4");
    expect(container.textContent).toContain("5K PR");
    expect(container.textContent).toContain("Best efforts");
    expect(container.textContent).toContain("Partly cloudy");
    expect(container.textContent).toContain("Show route map");

    // Back button works
    const backBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!;
    await act(async () => backBtn.click());
    expect(h.routerBack).toHaveBeenCalledOnce();

    // Performance tab
    await clickTab("Performance");
    expect(container.textContent).toContain("Running dynamics");
    expect(container.textContent).toContain("172");
    expect(container.textContent).toContain("Power avg / max");
    expect(container.textContent).toContain("W/kg, and power zones remain deferred");
    expect(container.textContent).toContain("HR reserve zones");

    // Splits & Laps tab
    await clickTab("Splits & Laps");
    expect(container.textContent).toContain("App mile splits");
    expect(container.textContent).toContain("Device laps");
    expect(container.textContent).toContain("Device lap evidence is unavailable for this recording.");

    // Comparisons tab
    await clickTab("Comparisons");
    expect(container.textContent).toContain("Training contribution");
    expect(container.textContent).toContain("Run Durability");
    expect(container.textContent).toContain("Similar distance & setting");
    expect(container.querySelector('a[href="/runs/apple-peer"]')).not.toBeNull();
    expect(container.textContent).toContain("Route rankings");
    expect(container.textContent).toContain("approximate route similarity");
  });

  it("renders qualified Garmin outdoor run with distinct timer/elapsed clocks, corrected vs recorded distance, structured device laps, and zero native writes", async () => {
    vi.stubEnv("NEXT_PUBLIC_GARMIN_R1_FIXTURE", "true");
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
    const garminId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
    const garminRun = qualifyRun({
      workoutId: garminId,
      activeGeneration: "b".repeat(64),
      publicationRevision: 2,
      startMs: Date.parse("2026-12-09T12:15:00Z"),
      importedMs: Date.parse("2026-12-09T13:10:00Z"),
      timerSeconds: 2705,
      elapsedSeconds: 2740,
      distanceMeters: 9849.185,
      avgHeartRate: 159,
      cadenceSPM: 169,
      laps: [
        { lapIndex: 0, distanceM: 1689.81, timerSeconds: 501, elapsedSeconds: 501, avgHeartRate: 146 },
        { lapIndex: 1, distanceM: 6501.75, timerSeconds: 1700, elapsedSeconds: 1735, avgHeartRate: 164 },
      ],
      projection: {
        geometry: { status: "available", values: ROUTE_POINTS.map(({ lat, lng, timestamp, index, speed, hr }) => ({ lat, lng, timestamp, index, speed, hr })) },
        altitudeRoute: { status: "available", values: ROUTE_POINTS },
        hrStream: { status: "available", values: [{ timestamp: "2026-12-09T12:15:00Z", hr: 155 }, { timestamp: "2026-12-09T12:16:00Z", hr: 161 }] },
        mileHR: { status: "unavailable" },
        distanceBreaks: [],
      },
    });
    const distOverride: WorkoutOverride = {
      workoutId: garminId,
      userId: "owner-1",
      isExcluded: false,
      excludedAt: null,
      excludedReason: null,
      distanceMilesOverride: 6.2,
      durationSecondsOverride: null,
      runTypeOverride: null,
      updatedAt: "2026-12-09T14:00:00Z",
    };
    h.path = `/runs/${garminId}`;
    h.workout = garminRun;
    h.override = distOverride;
    appData.value = { ...appData.value, workouts: [garminRun], overrides: { [garminId]: distOverride } };
    await renderPage();

    // Distinct clocks & corrected vs recorded distance
    expect(container.textContent).toContain("Garmin · Timer 45:05 · Elapsed 45:40 · Active energy unavailable");
    expect(container.textContent).toContain("6.20");
    expect(container.textContent).toContain("Corrected distance");
    expect(container.textContent).toContain("Before your edit6.12 mi · 45:05");
    expect(container.textContent).toContain("With enough GPS coverage");
    expect(container.textContent).not.toContain("Corrected duration");
    expect(container.textContent).toContain("Edited");

    // Device laps rendered cleanly in Splits & Laps table
    await clickTab("Splits & Laps");
    expect(container.textContent).toContain("Lap 1");
    expect(container.textContent).toContain("1.05 mi");
    expect(container.textContent).toContain("8:21");
    expect(container.textContent).toContain("Lap 2");
    expect(container.textContent).toContain("28:20");
    expect(container.textContent).toContain("28:55");
    expect(container.textContent).toContain("164 bpm");

    // Zero native reads or cache writebacks
    expect(h.routeRead).not.toHaveBeenCalled();
    expect(h.splitRead).not.toHaveBeenCalled();
    expect(h.cacheWrite).not.toHaveBeenCalled();
    expect(h.splitWrite).not.toHaveBeenCalled();
  });

  it("handles treadmill / summary-only runs without GPS, missing HR, authentic zero load, and explicit no-shoe state", async () => {
    h.path = "/runs/treadmill-1";
    h.routeRead.mockResolvedValue([]);
    h.workout = makeAppleRun({
      workoutId: "treadmill-1",
      displayType: "Treadmill Run",
      hasRoute: false,
      routeComplete: undefined,
      routeClusterId: undefined,
      avgHeartRate: null,
      calories: null,
      cadenceSPM: null,
      elevationGainM: null,
      hrDriftPct: null,
      prBadges: [],
      bestEfforts: undefined,
      weather: null,
      trainingLoadV2: undefined,
      trainingLoadMethod: undefined,
    });
    appData.value = { ...appData.value, workouts: [h.workout] };
    await renderPage();

    expect(container.textContent).toContain("No GPS route available for this run");
    expect(container.textContent).toContain("No shoe selected");
    expect(container.textContent).toContain("Unavailable");

    await clickTab("Performance");
    expect(container.textContent).toContain("Route-based performance charts are unavailable for this recording.");

    await clickTab("Splits & Laps");
    expect(container.textContent).toContain("no GPS data for this run");
  });

  it("renders excluded state and restores through existing callback", async () => {
    const excludedOverride: WorkoutOverride = {
      workoutId: "apple-outdoor",
      userId: "owner-1",
      isExcluded: true,
      excludedAt: "2026-12-08T00:00:00Z",
      excludedReason: null,
      distanceMilesOverride: null,
      durationSecondsOverride: null,
      runTypeOverride: null,
      updatedAt: "2026-12-08T00:00:00Z",
    };
    h.override = excludedOverride;
    appData.value = { ...appData.value, overrides: { "apple-outdoor": excludedOverride } };
    await renderPage();

    expect(container.textContent).toContain("Excluded");
    await clickTab("Comparisons");
    expect(container.textContent).toContain("Excluded from training totals.");

    const restoreBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Restore"
    )!;
    await act(async () => restoreBtn.click());
    expect(h.restoreWorkout).toHaveBeenCalledWith("owner-1", "apple-outdoor");
    expect(appData.value.patchOverrides).toHaveBeenCalledOnce();
  });

  it("renders RunOverlayChart time/distance switcher only when measured timestamps exist, never from distance-only cache", async () => {
    // 1. Distance-only cache → no Time button
    const cacheOnly = {
      distancesMiles: [0, 0.5, 1.0],
      elevationFt: [100, 105, 110],
      paceSecPerMile: [480, 475, 470],
      gapSecPerMile: [478, 472, 468],
      heartRateBpm: [140, 145, 148],
      sourcePointCount: 3,
      computedAt: "2026-12-07T12:55:00Z",
    };
    await act(async () => {
      root.render(<RunOverlayChart points={[]} perPointGap={[]} cache={cacheOnly} />);
    });
    expect(container.querySelector('[aria-label="Chart x-axis"]')).toBeNull();
    expect(container.textContent).toContain("recorded GPS distance");

    // 2. Live measured points → Distance / Time switcher works
    await act(async () => {
      root.render(<RunOverlayChart points={ROUTE_POINTS} perPointGap={[]} />);
    });
    const axisGroup = container.querySelector('[aria-label="Chart x-axis"]');
    expect(axisGroup).not.toBeNull();
    const timeBtn = [...axisGroup!.querySelectorAll("button")].find((b) => b.textContent === "Time")!;
    expect(timeBtn.getAttribute("aria-pressed")).toBe("false");
    await act(async () => timeBtn.click());
    expect(timeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("elapsed sample timestamps");
  });
});
