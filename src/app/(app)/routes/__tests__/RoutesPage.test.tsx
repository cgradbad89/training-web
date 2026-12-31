import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { CreatedRoute } from "@/types/createdRoute";
import type { MatchedRunSummary } from "@/utils/routePerformance";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  workouts: vi.fn(), plans: vi.fn(), races: vi.fn(), overrides: vi.fn(), settings: vi.fn(),
  created: vi.fn(), save: vi.fn(), update: vi.fn(), delete: vi.fn(),
  gps: vi.fn(), start: vi.fn(), push: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "u1" } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("@/services/healthWorkouts", () => ({ fetchHealthWorkouts: h.workouts, fetchHealthWorkoutsInRange: vi.fn() }));
vi.mock("@/services/plans", () => ({ fetchPlans: h.plans }));
vi.mock("@/services/races", () => ({ fetchRaces: h.races }));
vi.mock("@/services/workoutOverrides", () => ({ fetchAllOverrides: h.overrides }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: h.settings }));
vi.mock("@/services/createdRoutes", () => ({
  fetchCreatedRoutes: h.created, saveCreatedRoute: h.save, updateCreatedRoute: h.update, deleteCreatedRoute: h.delete,
}));
vi.mock("@/utils/routeCache", async importOriginal => ({
  ...await importOriginal<typeof import("@/utils/routeCache")>(),
  getRouteStartPoint: h.start, getRoutePoints: h.gps,
}));
vi.mock("@/utils/routeClustering", async importOriginal => {
  const actual = await importOriginal<typeof import("@/utils/routeClustering")>();
  return { ...actual, clusterRoutesGeographic: vi.fn(actual.clusterRoutesGeographic) };
});
vi.mock("@/components/StaticRouteMap", () => ({ StaticRouteMap: () => <div /> }));
vi.mock("@/components/CreatedRouteCanvas", () => ({ CreatedRouteCanvas: () => <div /> }));
vi.mock("@/components/CreatedRouteDetailModal", () => ({ CreatedRouteDetailModal: () => null }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => unknown) => loader.toString().includes("RouteDrawModal")
    ? ({ onSave }: { onSave: (data: object) => void }) => <button onClick={() => onSave({ name: "New loop", waypoints: [], snappedPath: [], distanceMiles: 3 })}>Save fixture route</button>
    : loader.toString().includes("RouteTrendDrawer")
      ? ({ runs, members, weightedPace }: {
          runs: MatchedRunSummary[]; members: HealthWorkout[]; weightedPace: number | null;
        }) => <div data-testid="trend" data-runs={JSON.stringify(runs)}
          data-members={members.map((run) => run.workoutId).join(",")} data-weighted={weightedPace} />
      : () => null,
}));

import RoutesPage from "../page";
import { AppDataProvider } from "@/contexts/AppDataContext";
import { clusterRoutesGeographic, type RouteCluster } from "@/utils/routeClustering";
import { resolveDisplayLoad } from "@/utils/trainingLoad";

let root: Root;
let container: HTMLDivElement;
const fixture = (id: string, partial: Partial<HealthWorkout> = {}): HealthWorkout => ({
  workoutId: id, isRunLike: true, hasRoute: true, startDate: new Date(),
  distanceMiles: 3, durationSeconds: 1800, avgPaceSecPerMile: 600, avgHeartRate: 140,
  ...partial,
} as HealthWorkout);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}
async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await renderRoutes();
}
async function renderRoutes() {
  await act(async () => root.render(<AppDataProvider uid="u1"><RoutesPage /></AppDataProvider>));
  await act(async () => { await new Promise(res => setTimeout(res, 0)); });
}
function click(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent?.includes(text));
  expect(button).toBeTruthy();
  return act(async () => { button!.click(); });
}
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/routes");
  h.push.mockReset().mockImplementation((href: string) => window.history.pushState(null, "", href));
  h.workouts.mockResolvedValue([fixture("r1")]);
  h.plans.mockResolvedValue([]); h.races.mockResolvedValue([]); h.overrides.mockResolvedValue({});
  h.settings.mockResolvedValue(null); h.created.mockResolvedValue([]);
  h.gps.mockResolvedValue([]); h.start.mockResolvedValue({ lat: 38, lng: -77 });
  h.save.mockResolvedValue(undefined); h.delete.mockResolvedValue(undefined);
});
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.restoreAllMocks(); });

describe("Routes canonical metadata and geographic parity", () => {
  it("removes page-owned W500/H reads and keeps created routes and demand GPS", async () => {
    await mount();
    expect(h.workouts).toHaveBeenCalledOnce();
    expect(h.workouts).toHaveBeenCalledWith("u1", { limitCount: 1000, serverOnly: true, onHistory: expect.any(Function) });
    expect(h.settings).toHaveBeenCalledOnce();
    expect(h.created).toHaveBeenCalledOnce();
    expect(h.created).toHaveBeenCalledWith("u1");
    expect(h.gps).not.toHaveBeenCalled();
    await click("View Map");
    expect(h.gps).toHaveBeenCalledOnce();
    expect(h.gps).toHaveBeenCalledWith("u1", "r1");
  });

  it.each([499, 500, 501])("applies the 500-row raw bound to %i candidates before eligibility", async (length) => {
    const raw = [
      ...Array.from({ length: 495 }, (_, i) => fixture(`non-run-${i}`, { isRunLike: false })),
      fixture("no-route", { hasRoute: false }),
      ...Array.from({ length: 4 }, (_, i) => fixture(`eligible-${i}`)),
      fixture("older-routed-run"),
    ].slice(0, length);
    h.workouts.mockResolvedValue(raw);
    h.overrides.mockResolvedValue({ "eligible-0": { isExcluded: true, distanceMilesOverride: 9 } });
    await mount();
    expect(vi.mocked(clusterRoutesGeographic).mock.calls[0][0]).toEqual(raw.slice(496, 500));
    expect(h.start.mock.calls.map(call => call[1])).toEqual(raw.slice(496, 500).map((run) => run.workoutId));
    expect(container.querySelector('[aria-label="Filtered route totals"]')?.textContent)
      .toContain(`${Math.min(length, 500) - 497} runs`);
    expect(container.textContent?.includes("Older runs may be outside its coverage.")).toBe(length >= 500);
  });

  it("preserves pace representatives, distance tolerance, geographic separation and missing-coordinate fallback", async () => {
    h.workouts.mockResolvedValue([
      fixture("near-slow", { distanceMiles: 3.4, avgPaceSecPerMile: 620 }),
      fixture("far", { distanceMiles: 3.2, avgPaceSecPerMile: 610 }),
      fixture("fast", { avgPaceSecPerMile: 500 }),
      fixture("unknown", { distanceMiles: 3.5, avgPaceSecPerMile: 630 }),
      fixture("long", { distanceMiles: 8, avgPaceSecPerMile: 650 }),
      fixture("filtered", { hasRoute: false }),
    ]);
    h.start.mockImplementation(async (_uid, id) => id === "unknown" ? null : {
      lat: id === "far" ? 39 : id === "near-slow" ? 38.001 : 38, lng: -77,
    });
    await mount();
    const groups: RouteCluster[] = await vi.mocked(clusterRoutesGeographic).mock.results[0].value;
    expect(groups.map(group => ({ id: group.id, runs: group.allRuns.map(run => run.workoutId) }))).toEqual([
      { id: "fast", runs: ["fast", "near-slow", "unknown"] },
      { id: "far", runs: ["far"] }, { id: "long", runs: ["long"] },
    ]);
    expect(container.textContent).toContain("3 routes");
  });

  it("uses the same corrected year and distance members for counts, pace, trend, map and return", async () => {
    const at = (year: number, day: number) => new Date(year, 5, day, 9);
    h.workouts.mockResolvedValue([
      fixture("old-anchor", { startDate: at(2025, 5), distanceMiles: 4.8, avgPaceSecPerMile: 410 }),
      fixture("fast-manual", { startDate: at(2026, 8), distanceMiles: 4.7, avgPaceSecPerMile: 480, entrySource: "manual" }),
      fixture("corrected", { startDate: at(2026, 5), distanceMiles: 4.9, durationSeconds: 3060, sourceName: "Apple Watch" }),
      fixture("unpaced", { startDate: at(2026, 6), distanceMiles: 4.8, durationSeconds: 0, avgPaceSecPerMile: null }),
      fixture("excluded", { startDate: at(2026, 7), distanceMiles: 4.9, avgPaceSecPerMile: 430 }),
      fixture("withdrawn", { startDate: at(2026, 9), distanceMiles: 4.8, publicationStatus: "withdrawn" }),
    ]);
    h.overrides.mockResolvedValue({ corrected: { distanceMilesOverride: 5.1 }, excluded: { isExcluded: true } });
    await mount();
    async function selectYear(value: string) {
      const year = container.querySelector<HTMLSelectElement>("select")!;
      await act(async () => {
        year.value = value;
        year.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await selectYear("2026");
    const group = container.querySelector('[data-route-group="old-anchor"]');
    expect(group?.textContent).toContain("3 runs · 14.6 mi total");
    expect(group?.textContent).toContain("9:02 /mi");
    await click("View pace trend and runs");
    const drawer = () => container.querySelector('[data-testid="trend"]');
    expect(drawer()?.getAttribute("data-members")).toBe("fast-manual,corrected,unpaced");
    const rows = JSON.parse(drawer()!.getAttribute("data-runs")!) as MatchedRunSummary[];
    expect(rows.map((row) => row.runId)).toEqual(["fast-manual", "corrected"]);
    expect(rows[1]).toMatchObject({ distanceMiles: 5.1, paceSeconds: 600 });
    expect(Number(drawer()?.getAttribute("data-weighted"))).toBeCloseTo((4.7 * 480 + 5.1 * 600) / 9.8);

    await click("3–5mi");
    expect(group?.textContent).toContain("2 runs · 9.5 mi total");
    expect(drawer()?.getAttribute("data-members")).toBe("fast-manual,unpaced");
    expect(vi.mocked(clusterRoutesGeographic)).toHaveBeenCalledOnce();
    expect(h.gps).not.toHaveBeenCalled();

    await click("View Map");
    expect(h.gps).toHaveBeenCalledExactlyOnceWith("u1", "fast-manual");
    const map = container.querySelector('[aria-label="Route Detail"]');
    expect(map?.textContent).toContain("Manual Entry");
    expect(map?.textContent).toContain("4.80 mi");
    expect(map?.textContent).not.toContain("5.10 mi");
    await click("4.80 mi");
    expect(window.location.pathname).toBe("/runs/unpaced");
    await act(async () => root.render(<div>Run detail</div>));
    window.history.back();
    await renderRoutes();
    expect(window.location.pathname).toBe("/routes");
    expect(container.querySelector<HTMLSelectElement>("select")?.value).toBe("2026");
    expect(container.querySelector('button[aria-pressed="true"]')?.textContent).toBe("Recorded");
    expect(container.querySelector('button[aria-pressed="true"].rounded-full')?.textContent).toBe("3–5mi");
    const restored = container.querySelector('[aria-label="Route Detail"]');
    expect(restored).toBeTruthy();
    expect(document.activeElement).toBe(restored?.querySelector('[data-activity-return="route-map-run:unpaced"]'));
    expect(h.gps).toHaveBeenCalledTimes(2); // This fixture replaces the shared cache with the raw lookup mock.
  });

  it("keeps Created routes reachable with no recorded candidates", async () => {
    h.workouts.mockResolvedValue([]);
    h.created.mockResolvedValue([{ id: "named", name: "Saved loop",
      waypoints: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.029 }, { lat: 0, lng: 0 }], distanceMiles: 4,
      createdAt: new Date(), updatedAt: new Date() } satisfies CreatedRoute]);
    await mount();
    expect(container.textContent).toContain("No recorded routes");
    expect(container.textContent).not.toContain("Saved loop");
    await click("Created");
    expect(container.textContent).toContain("Saved loop");
    expect(container.textContent).toContain("4.00 mi");
    expect(h.save).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.delete).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
    expect(h.gps).not.toHaveBeenCalled();
  });

  it("waits for successfully settled settings before geographic preparation", async () => {
    const settings = deferred<null>();
    h.settings.mockReturnValue(settings.promise);
    await mount();
    expect(clusterRoutesGeographic).not.toHaveBeenCalled();
    settings.resolve(null);
    await act(async () => { await settings.promise; });
    expect(clusterRoutesGeographic).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Routes");
  });

  it("does not silently use default anchors after a settings failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.settings.mockRejectedValue(new Error("unavailable"));
    await mount();
    expect(clusterRoutesGeographic).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Routes unavailable");
  });

  it.each([
    { settings: null, maxHr: 185, restingHr: 60 },
    { settings: { maxHeartRate: 175, restingHeartRate: 65 }, maxHr: 175, restingHr: 65 },
  ])("uses successfully settled canonical anchors in route performance ($maxHr/$restingHr)", async ({ settings, maxHr, restingHr }) => {
    const source = fixture("r1");
    h.settings.mockResolvedValue(settings);
    h.workouts.mockResolvedValue([source]);
    await mount();
    await act(async () => container.querySelector<HTMLDivElement>("div.p-4.cursor-pointer")!.click());
    const rows = JSON.parse(container.querySelector('[data-testid="trend"]')!.getAttribute("data-runs")!) as MatchedRunSummary[];
    expect(rows[0].load).toBe(resolveDisplayLoad(source, maxHr, restingHr));
    expect(h.settings).toHaveBeenCalledOnce();
    expect(h.gps).not.toHaveBeenCalled();
  });

  it("keeps explicit created-route persistence and list refresh behavior", async () => {
    await mount();
    const created = { id: "new", name: "New loop", waypoints: [], distanceMiles: 3, createdAt: new Date(), updatedAt: new Date() } as CreatedRoute;
    h.created.mockResolvedValue([created]);
    await click("Created");
    await click("New Route");
    await click("Save fixture route");
    expect(h.save).toHaveBeenCalledWith("u1", { name: "New loop", waypoints: [], snappedPath: [], distanceMiles: 3 });
    expect(h.created).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("New loop");
    expect(h.gps).not.toHaveBeenCalled();
  });

  it("offers New Route on the Recorded tab and shows Created after saving", async () => {
    await mount();
    const pressed = () => container.querySelector('button[aria-pressed="true"]')?.textContent;
    expect(pressed()).toBe("Recorded");
    const created = { id: "new", name: "New loop", waypoints: [], distanceMiles: 3, createdAt: new Date(), updatedAt: new Date() } as CreatedRoute;
    h.created.mockResolvedValue([created]);
    await click("New Route");
    expect(pressed()).toBe("Recorded");
    await click("Save fixture route");
    expect(h.save).toHaveBeenCalledOnce();
    expect(pressed()).toBe("Created");
    expect(container.textContent).toContain("New loop");
    expect(Array.from(container.querySelectorAll("button")).some(b => b.textContent === "New Route")).toBe(true);
  });

  it("filters by month within the selected year and labels the inclusive period (TW-03B-10)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    try {
      h.workouts.mockResolvedValue([
        fixture("june-a", { startDate: new Date(2026, 5, 2, 9) }),
        fixture("june-b", { startDate: new Date(2026, 5, 30, 9) }),
        fixture("july", { startDate: new Date(2026, 6, 1, 9) }),
        fixture("prior-june", { startDate: new Date(2025, 5, 10, 9) }),
      ]);
      await mount();
      const [year, month] = Array.from(container.querySelectorAll<HTMLSelectElement>("select"));
      const totals = () => container.querySelector('[aria-label="Filtered route totals"]')?.textContent;
      const period = () => container.querySelector('[aria-label="Reporting period"]')?.textContent;
      expect(month.disabled).toBe(true);
      expect(period()).toBe("All recorded years");
      expect(totals()).toContain("4 runs");
      const choose = async (select: HTMLSelectElement, value: string) => act(async () => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await choose(year, "2026");
      expect(month.disabled).toBe(false);
      expect(totals()).toContain("3 runs");
      expect(period()).toBe("Jan 1, 2026 – Jul 15, 2026 · through today");
      await choose(month, "6");
      expect(totals()).toContain("2 runs");
      expect(period()).toBe("Jun 1, 2026 – Jun 30, 2026");
      await choose(month, "7");
      expect(totals()).toContain("1 run");
      expect(period()).toBe("Jul 1, 2026 – Jul 15, 2026 · through today");
      await choose(year, "all");
      expect(month.value).toBe("all");
      expect(totals()).toContain("4 runs");
      expect(vi.mocked(clusterRoutesGeographic)).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("lists a published v1 Garmin run and requests its exact map without changing hasRoute", async () => {
  const run = fixture("direct", { sourceProvider: "garmin", publicationStatus: "published",
    activeGeneration: "a".repeat(64), publicationRevision: 1, displayType: "Run", hasRoute: false });
  h.workouts.mockResolvedValue([run]);
  await mount();
  expect(container.querySelector('[data-route-group="direct"]')).toBeTruthy();
  expect(h.start).toHaveBeenCalledWith("u1", "direct", { workout: run });
  await click("View Map");
  expect(h.gps).toHaveBeenCalledWith("u1", "direct", { workout: expect.objectContaining(run), geometryOnly: true });
  expect(run.hasRoute).toBe(false);
});
