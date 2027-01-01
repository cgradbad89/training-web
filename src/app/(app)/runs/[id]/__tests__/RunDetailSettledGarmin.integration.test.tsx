import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { qualifyRun, type QualifiedRun } from "@/utils/effectiveRunHistory";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RoutePoint } from "@/services/routes";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { garminZoneBasis, zoneMethod, type GarminHrZones } from "@/utils/garminHrZones";
import * as splitGate from "@/utils/garminSplitHrGate";
import { reviewActiveMiles } from "@/lib/garmin/garminActiveMileReview.server";
import { splitRecording } from "@/lib/garmin/__tests__/splitRecording";
import { addedWires } from "@/lib/garmin/__tests__/addedKindFixtures";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
const h = vi.hoisted(() => ({
  path: "", currentEpoch: 1, workout: null as unknown,
  user: { uid: "synthetic-owner" }, settings: vi.fn(), override: vi.fn(), parent: vi.fn(), settled: vi.fn(), native: vi.fn(),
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
    workouts: [] as unknown[], withdrawnWorkoutIds: new Set<string>(), races: [], overrides: {}, patchOverrides: () => {},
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
  fetchHealthWorkout: h.parent, fetchHealthWorkoutsInRange: async () => [], fetchLatestWorkoutId: async () => null,
  fetchWorkoutsByRouteCluster: async () => [], saveRunDetailCaches: h.native, computeAndStoreBestEfforts: h.native,
  hasAttemptedBestEfforts: () => false, checkBestEffortsRouteGrowth: async () => false,
  saveWeatherForWorkoutIfAbsent: h.native, saveRouteClusterId: h.native,
  // Page-wide upkeep over the recent-runs list, not a reader or writer for this run.
  backfillRouteClusterIds: async () => {},
}));
vi.mock("@/services/shoes", () => ({ fetchShoes: async () => [], fetchManualShoeAssignmentsMap: async () => ({}), saveManualAssignments: vi.fn() }));
vi.mock("@/services/workoutOverrides", () => ({
  fetchOverride: h.override, fetchAllOverrides: async () => ({}), saveOverride: vi.fn(), deleteOverride: vi.fn(),
  excludeWorkout: vi.fn(), restoreWorkout: vi.fn(),
}));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: h.settings }));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/utils/routeCache", () => ({
  getRoutePoints: h.native, isRouteCached: () => false, evictRoute: vi.fn(), getRouteCacheEpoch: () => 0,
}));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: h.native, saveMileSplitCache: h.native }));
vi.mock("@/lib/weather", () => ({ fetchWeatherForRun: async () => null }));

import RunDetailPage from "../page";
import { garminDriftBasis, driftMethod } from "@/utils/garminHrDrift";
import { buildQualityObservations } from "@/utils/trainingQualityObservations";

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
  appData.value.overrides = {};
  appData.value.overridesResolution = "success";
  appData.value.withdrawnWorkoutIds = new Set();
  h.parent.mockReset().mockImplementation(async () => h.workout);
  h.settings.mockReset().mockResolvedValue(null);
  h.override.mockReset().mockResolvedValue(null);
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
  it("shows the settled session maximum without HR samples and retires it on withdrawal", async () => {
    const row = detail();
    row.avgHeartRate = 141;
    row.projection!.maxHeartRate = 179;
    h.settled.mockResolvedValue(row);
    await render();
    expect(container.textContent).toContain("Avg HR141bpm");
    expect(container.textContent).toContain("Recorded max HR179bpm");
    appData.value.withdrawnWorkoutIds = new Set([workoutId]);
    appData.value.workouts = [];
    await render();
    expect(container.textContent).not.toContain("Recorded max HR");
    expect(h.settled).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  });

  it.each([undefined, NaN, 0, 140])("does not substitute a sample, lap or profile for a missing or invalid maximum %s", async max => {
    const row = detail();
    row.avgHeartRate = 141;
    row.projection!.maxHeartRate = max;
    row.projection!.hrStream = { status: "available", values: [{ timestamp: new Date(start).toISOString(), hr: 182 }] };
    h.settled.mockResolvedValue(row);
    await render();
    expect(container.textContent).toContain("Avg HR141bpm");
    expect(container.textContent).toContain("Recorded max HRUnavailable");
    expect(container.textContent).not.toContain("Unavailablebpm");
    expect(h.settled).toHaveBeenCalledOnce();
  });

  it("renders session fields independently, preserving zero and cadence without extra reads", async () => {
    const row = detail();
    row.cadenceSPM = 165;
    row.projection!.runningDynamics = {
      avgPowerW: 0, maxPowerW: 350, stepLengthM: 1.135, groundContactMs: 233.4, verticalOscillationCm: 8.6, verticalRatioPct: 7.4,
    };
    h.settled.mockResolvedValue(row);
    await render();
    await press("Performance");
    const dynamics = container.querySelector('[aria-label="Running dynamics"]')!.textContent;
    for (const expected of ["Average power0W", "Max power350W", "Cadence165spm", "Step length1.14m",
      "Ground contact233.4ms", "Vertical oscillation8.6cm", "Vertical ratio7.4%"]) expect(dynamics).toContain(expected);
    await press("Comparisons");
    await press("Performance");
    expect(h.settled).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  });

  it.each([
    [{ maxPowerW: 0 }, "Not recorded", "0W"],
    [{ avgPowerW: 0 }, "0W", "Not recorded"],
    [{ avgPowerW: 500, maxPowerW: 200 }, "Unavailable", "Unavailable"],
    [{ avgPowerW: -1, maxPowerW: 300 }, "Unavailable", "300W"],
    [{}, "Not recorded", "Not recorded"],
    [undefined, "Unavailable", "Unavailable"],
  ] as const)("handles partial, malformed or legacy power %j", async (fields, average, peak) => {
    const row = detail();
    row.projection!.runningDynamics = fields;
    h.settled.mockResolvedValue(row);
    await render();
    await press("Performance");
    const text = container.querySelector('[aria-label="Running dynamics"]')!.textContent;
    expect(text).toContain("Average power" + average);
    expect(text).toContain("Max power" + peak);
    expect(h.settled).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  });

  it("keeps a failed read distinct from a missing field", async () => {
    h.settled.mockRejectedValue(Error("Garmin workout changed"));
    await render();
    expect(container.textContent).toContain("Recorded max HRUnavailable");
    await press("Performance");
    expect(container.textContent).toContain("Average powerDetail unavailable");
    expect(h.native).not.toHaveBeenCalled();
  });

  it.each([140, 154, 126])("matches Training Quality signed drift for a six-mile outdoor recording (%i bpm)", async bpm => {
    const run: HealthWorkout = qualifyRun({ workoutId, activeGeneration: "a".repeat(64), publicationRevision: 1,
      startMs: start, importedMs: start + 7200000, timerSeconds: 3600, elapsedSeconds: 3600, distanceMeters: 6 * 1609.344 });
    run.garminHrDrift = {
      basis: garminDriftBasis(run)!, method: driftMethod, maxGapMs: 5000,
      first: { samples: 360, records: 360, avgBpm: 140, coveredMs: 1800000 },
      second: { samples: 361, records: 361, avgBpm: bpm, coveredMs: 1800000 },
      driftPct: (bpm - 140) / 140 * 100,
    };
    const decision = buildQualityObservations({ workouts: [run], correctedIds: new Set(), complete: false,
      anchors: { restingHr: 60, maxHr: 185 }, now: new Date(start + 7200000) })[0].durability;
    expect(decision).toMatchObject({ candidate: true, valuePct: run.garminHrDrift.driftPct, reason: null });
    h.workout = run;
    appData.value.workouts = [run];
    h.settled.mockResolvedValue(run);
    await render();
    const signed = bpm === 140 ? "0.0%" : bpm > 140 ? "+10.0%" : "−10.0%";
    expect(container.textContent).toContain("Drift" + signed);
    await press("Comparisons");
    const card = () => container.querySelector('[aria-label="Run Durability"]')!.textContent;
    expect(card()).toContain("HR drift" + signed);
    // Follow the effective parent as Training Quality does. Do not retain an
    // earlier observation or substitute the native scalar when it disappears.
    appData.value.workouts = [{ ...run, garminHrDrift: undefined, hrDriftPct: 24 }];
    await render();
    expect(card()).toContain("No published drift");
    appData.value.workouts = [{ ...run, garminHrDrift: { basis: garminDriftBasis(run)!, method: driftMethod, reason: "timing" } }];
    await render();
    expect(card()).toContain("Check recording times");
    appData.value.workouts = [run];
    appData.value.overrides = { [workoutId]: { durationSecondsOverride: 3700 } };
    await render();
    expect(card()).toContain("Corrected run");
    appData.value.overrides = { [workoutId]: { isExcluded: true } };
    await render();
    expect(card()).toContain("Excluded");
    appData.value.overridesResolution = "error";
    await render();
    expect(card()).toContain("could not be loaded");
    expect(h.settled).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  });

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
    expect(zones.textContent).toContain("Detail only");
    expect(zones.textContent).toContain("max HR 185 bpm, resting 60 bpm");
    expect(container.querySelector('[aria-label="Pace Zones"]')).toBeNull();
    expect(h.native).not.toHaveBeenCalled();
  });

  it("uses verified parent time even without optional detail and makes no native cache request", async () => {
    h.workout = { ...summary, garminHrZones: { basis: garminZoneBasis(summary), method: zoneMethod,
      maxHr: 185, restingHr: 60, hrZoneModelVersion: 2, milliseconds: [0, 300000, 0, 0, 0], coveredMs: 300000, intervals: 6 } };
    appData.value.workouts = [h.workout];
    h.settled.mockRejectedValue(Error("Optional detail unavailable"));
    await render();
    await press("Performance");
    const zones = container.querySelector('[aria-label="Heart Rate Zones"]')!;
    expect(zones.textContent).toContain("5:00 covered");
    expect(zones.textContent).not.toContain("Detail only");
    expect(h.settled).toHaveBeenCalledTimes(1);
    expect(h.native).not.toHaveBeenCalled();
  });

  it("updates zone and drift evidence independently on one mounted detail without re-reading", async () => {
    const run = qualifyRun({ workoutId, activeGeneration: "a".repeat(64), publicationRevision: 1,
      startMs: start, importedMs: start + 7200000, timerSeconds: 3600, elapsedSeconds: 3600, distanceMeters: 6 * 1609.344 });
    const zones: GarminHrZones = { basis: garminZoneBasis(run)!, method: zoneMethod, maxHr: 185, restingHr: 60,
      hrZoneModelVersion: 2, milliseconds: [0, 3600000, 0, 0, 0], coveredMs: 3600000, intervals: 720 };
    const drift = (bpm: number) => ({
      basis: garminDriftBasis(run)!, method: driftMethod, maxGapMs: 5000,
      first: { samples: 360, records: 360, avgBpm: 140, coveredMs: 1800000 },
      second: { samples: 361, records: 361, avgBpm: bpm, coveredMs: 1800000 },
      driftPct: (bpm - 140) / 140 * 100,
    } as const);
    const parent = { ...run, garminHrDrift: drift(154), garminHrZones: zones };
    h.workout = parent;
    appData.value.workouts = [parent];
    h.settled.mockResolvedValue({ ...detail(), ...parent });
    await render();
    expect(container.textContent).toContain("Drift+10.0%");
    const update = async (row: HealthWorkout) => {
      appData.value.workouts = [row];
      await render();
      return buildQualityObservations({ workouts: [row], correctedIds: new Set(), complete: true,
        anchors: { restingHr: 60, maxHr: 185 }, now: new Date(start + 7200000) })[0];
    };
    const zoneCard = () => container.querySelector('[aria-label="Heart Rate Zones"]')?.textContent;
    await press("Performance");
    const noZones = await update({ ...run, garminHrDrift: drift(126) });
    expect(noZones.measured).toBeNull();
    expect(noZones.durability.valuePct).toBe(-10);
    expect(zoneCard()).toContain("unavailable");
    await press("Comparisons");
    expect(container.textContent).toContain("HR drift−10.0%");
    const noDrift = await update({ ...run, garminHrZones: zones, hrDriftPct: 99 });
    expect(noDrift.measured).toBe(3600);
    expect(noDrift.screen).toBeNull();
    expect(noDrift.durability.valuePct).toBeNull();
    expect(container.textContent).not.toContain("HR drift−10.0%");
    await press("Performance");
    expect(zoneCard()).toContain("covered");
    await press("Splits & Laps");
    expect(container.textContent).toContain("Lap 1");
    appData.value.withdrawnWorkoutIds = new Set([workoutId]);
    appData.value.workouts = [];
    await render();
    expect(container.textContent).toContain("Workout not found");
    for (const read of [h.parent, h.settled, h.settings, h.override]) expect(read).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  });


  it("follows only the current parent zones while mounted, then retires a withdrawn run", async () => {
    const zones: GarminHrZones = { basis: garminZoneBasis(summary)!, method: zoneMethod, maxHr: 185, restingHr: 60,
      hrZoneModelVersion: 2, milliseconds: [0, 300000, 0, 0, 0], coveredMs: 300000, intervals: 6 };
    const text = () => container.querySelector('[aria-label="Heart Rate Zones"]')?.textContent;
    const update = async (garminHrZones: GarminHrZones | null | undefined) => {
      appData.value.workouts = [garminHrZones === undefined ? summary : { ...summary, garminHrZones }];
      await render();
    };
    // Keep a different, older value on the local detail to catch both stale
    // snapshots and accidental nullish fallback after removal or rejection.
    const old = { ...zones, milliseconds: [0, 60000, 0, 0, 0], coveredMs: 60000 };
    h.workout = { ...summary, garminHrZones: old };
    appData.value.workouts = [h.workout];
    h.settled.mockResolvedValue({ ...detail(), garminHrZones: old });
    await render();
    await press("Performance");
    expect(text()).toContain("1:00 covered");
    await update(undefined);
    expect(text()).toContain("unavailable");
    await update(zones);
    expect(text()).toContain("5:00 covered");
    await update(null);
    expect(text()).toContain("Zones do not match");
    await update({ ...zones, basis: garminZoneBasis({ ...summary, publicationRevision: 2 })! });
    expect(text()).toContain("Zones do not match");
    await update(zones);
    expect(text()).toContain("5:00 covered");
    await press("Splits & Laps");
    expect(container.querySelector('[aria-label="Device laps"]')?.textContent).toContain("Lap 1");
    await press("Performance");
    appData.value.withdrawnWorkoutIds = new Set([workoutId]);
    appData.value.workouts = [];
    await render();
    expect(text()).toBeUndefined();
    expect(container.textContent).toContain("Workout not found");
    expect(h.parent).toHaveBeenCalledOnce();
    expect(h.settled).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  });

  it("does not replace a published timing hold with the lossy detail projection", async () => {
    const row = { ...detail(), garminHrZones: { basis: garminZoneBasis(summary), method: zoneMethod, reason: "timing" } };
    row.projection!.hrStream = { status: "available", values: [0, 60].map(t =>
      ({ timestamp: new Date(start + t * 1000).toISOString(), hr: 140 })) };
    h.workout = row;
    appData.value.workouts = [row];
    h.settled.mockResolvedValue(row);
    await render();
    await press("Performance");
    const zones = container.querySelector('[aria-label="Heart Rate Zones"]')!;
    expect(zones.textContent).toContain("HR timestamps conflict");
    expect(zones.textContent).not.toContain("covered");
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
    await press("Performance");
    expect(container.textContent).toContain("Average powerLoading…");
    await retire();
    const late = detail();
    late.projection!.runningDynamics = { avgPowerW: 432 };
    await act(async () => arrive(late));
    expect(container.textContent).not.toContain("432W");
    await press("Overview");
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

it("compares rollback with ten active-time miles without reading native documents", async () => {
  const f = splitRecording({ workoutId });
  f.projection.splitHeartRate = reviewActiveMiles(f.summary, f.summary, f.detail, f.projection, false, 95);
  h.workout = f.run;
  appData.value.workouts = [f.run];
  h.settled.mockResolvedValue({ ...f.run, projection: f.projection, laps: f.detail.laps });
  const gate = vi.spyOn(splitGate, "garminSplitHrEnabled").mockReturnValue(false);
  const table = () => container.querySelector('[aria-label="App mile splits"]')!;
  const values = () => [...table().querySelectorAll("tbody tr")].map(row => row.lastElementChild!.textContent);
  try {
    await render();
    await press("Splits & Laps");
    expect(values()).toEqual(Array(10).fill("—"));
    gate.mockReset();
    expect(splitGate.garminSplitHrEnabled()).toBe(true);
    await render();
    expect(values()).toEqual(Array.from({ length: 10 }, (_, i) => (120 + i * 3) + " bpm"));
    expect(container.querySelectorAll('[aria-label="Device laps"] tbody tr')).toHaveLength(11);
    expect(table().textContent).not.toContain("175 bpm");
    for (const edit of [{ durationSecondsOverride: 5700 }, { distanceMilesOverride: 9 }, { runTypeOverride: "Indoor" }]) {
      appData.value.overrides = { [workoutId]: edit };
      await render();
      expect(table().textContent).toContain("after a correction");
      expect(table().textContent).not.toContain("120 bpm");
    }
    appData.value.overrides = { [workoutId]: { isExcluded: true } };
    await render();
    expect(table().textContent).toContain("excluded run");
    appData.value.overrides = {};
    appData.value.workouts = [f.run, f.run];
    await render();
    expect(table().textContent).toContain("could not be verified");
    appData.value.workouts = [f.run];
    await render();
    expect(values()[0]).toBe("120 bpm");
    appData.value.withdrawnWorkoutIds = new Set([workoutId]);
    await render();
    expect(container.querySelector('[aria-label="App mile splits"]')).toBeNull();
    expect(h.settled).toHaveBeenCalledOnce();
    expect(h.native).not.toHaveBeenCalled();
  } finally {
    gate.mockRestore();
  }
});
