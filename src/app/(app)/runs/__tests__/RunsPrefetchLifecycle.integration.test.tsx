import "@/lib/__tests__/productionDeployment";
import { qualifyRun, joinRuns } from "@/utils/effectiveRunHistory";
import { PilotRunSource } from "@/components/runs/PilotRun";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import type { RoutePoint } from "@/services/routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  epoch: 1, currentEpoch: 1,
  user: { uid: "synthetic-owner", getIdToken: async () => "fixture" },
  pathname: "/runs",
  isSessionCurrent: (epoch: number): boolean => epoch === h.currentEpoch,
  workouts: [] as HealthWorkout[], routes: vi.fn(),
  prefetch: vi.fn(), push: vi.fn(), enrich: vi.fn(),
  overrides: {} as Record<string, WorkoutOverride>, plans: [], patch: vi.fn(), refresh: vi.fn(),
  exclude: vi.fn(), restore: vi.fn(), refreshOverrides: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({
  user: h.user, sessionEpoch: h.epoch, isSessionCurrent: h.isSessionCurrent,
}) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ push: h.push }), usePathname: () => h.pathname }));
vi.mock("@/services/workoutOverrides", () => ({ excludeWorkout: h.exclude, restoreWorkout: h.restore }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  workouts: h.workouts, overrides: h.overrides, plans: h.plans, maxHr: 185, restingHr: 60,
  workoutsHistoryComplete: true, workoutsLoading: false, workoutsResolution: "success", settingsResolution: "success",
  overridesResolution: "success", userSettings: null,
  patchTrainingLoad: h.patch, patchOverrides: h.patch, refreshWorkouts: h.refresh, refreshOverrides: h.refreshOverrides,
}) }));
// Isolate the removed initiator: enrichment is independently allowed to read GPS.
vi.mock("@/hooks/useEnrichTrainingLoads", () => ({ useEnrichTrainingLoads: h.enrich }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("@/services/routes", () => ({ fetchRoutePoints: h.routes }));
vi.mock("@/utils/routeCache", async importOriginal => ({
  ...await importOriginal<typeof import("@/utils/routeCache")>(),
  prefetchRoutes: h.prefetch,
}));
vi.mock("@/services/shoes", () => ({
  fetchShoes: async () => [], fetchManualShoeAssignmentsMap: async () => ({}),
  saveManualAssignments: vi.fn(),
}));

import RunsPage from "../page";
import { clearRouteCache, getRoutePoints, setRouteCacheSession } from "@/utils/routeCache";

let root: Root;
let container: HTMLDivElement;
async function mount() { await act(async () => root.render(<RunsPage />)); }
async function waitPastPrefetch() { await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); }
async function click(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent?.includes(text));
  expect(button).toBeTruthy();
  await act(async () => button!.click());
}
function expectNoPrefetch() {
  expect(h.prefetch).not.toHaveBeenCalled();
  expect(h.routes).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 27, 12));
  vi.clearAllMocks();
  h.epoch = h.currentEpoch = 1;
  h.user.uid = "synthetic-owner";
  h.pathname = "/runs";
  h.overrides = {};
  localStorage.removeItem("dismissedDuplicatePairs");
  setRouteCacheSession("synthetic-owner"); clearRouteCache();
  h.routes.mockReset().mockResolvedValue([]);
  h.workouts = Array.from({ length: 9 }, (_, i) => ({
    workoutId: `synthetic-${i}`, isRunLike: true, hasRoute: true,
    activityType: "running", displayType: "Outdoor Run", startDate: new Date(2026, 9, 14 - i, 8),
    distanceMiles: 4, durationSeconds: 2400, avgPaceSecPerMile: 600, avgHeartRate: 140,
  } as HealthWorkout));
  container = document.createElement("div"); document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount()); container.remove(); clearRouteCache(); vi.useRealTimers();
});

describe("Runs page without automatic full-route prefetch", () => {
  it("renders runs without invoking prefetch on load or beyond the former 500ms delay", async () => {
    await mount();
    expect(container.querySelector('[aria-label="Recorded runs"]')?.textContent).toContain("9 runs · 36.0 miles");
    expectNoPrefetch();
    await waitPastPrefetch();
    expectNoPrefetch();
    expect(h.enrich).toHaveBeenLastCalledWith("synthetic-owner", h.workouts, null, h.patch, "/runs");
  });

  it("does not prefetch after list updates, date sorting, filters, scrolling or refresh", async () => {
    await mount();
    // The list's existing sort is newest first; it has no user-selectable sort.
    h.workouts = [h.workouts[8], ...h.workouts.slice(0, 8)];
    await mount();
    const rows = container.querySelectorAll('[aria-label="Recorded runs"] div.group.cursor-pointer');
    expect(rows).toHaveLength(9);
    expect(rows[0].querySelector("div.select-none span:last-child")?.textContent).toBe("14");
    const distance = container.querySelector<HTMLSelectElement>('select[aria-label="Distance"]')!;
    async function filter(value: string) {
      await act(async () => { distance.value = value; distance.dispatchEvent(new Event("change", { bubbles: true })); });
    }
    await filter("1-3");
    expect(container.textContent).toContain("No runs match your filters");
    await filter("3-5");
    expect(container.querySelectorAll('[aria-label="Recorded runs"] div.group.cursor-pointer')).toHaveLength(9);
    await click("PRs only");
    expect(container.querySelectorAll('[aria-label="Recorded runs"] div.group.cursor-pointer')).toHaveLength(0);
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      container.dispatchEvent(new Event("scroll", { bubbles: true }));
      container.querySelector<HTMLButtonElement>('[title="Refresh runs"]')!.click();
    });
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(h.refreshOverrides).toHaveBeenCalledOnce();
    await waitPastPrefetch();
    expectNoPrefetch();
  });

  it.each([0, 1000])("does not prefetch after leaving and returning at %sms", async delay => {
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    await act(async () => root.render(<div>Personal Insights</div>));
    await waitPastPrefetch();
    await mount();
    await waitPastPrefetch();
    expectNoPrefetch();
  });

  it("does not prefetch across retained pathname and auth-session changes", async () => {
    await mount();
    h.pathname = "/personal-insights";
    await mount(); await waitPastPrefetch();
    h.pathname = "/runs";
    h.epoch = ++h.currentEpoch;
    setRouteCacheSession(null); setRouteCacheSession("synthetic-owner");
    await mount(); await waitPastPrefetch();
    expectNoPrefetch();
  });

  it("preserves run navigation and explicit shared route acquisition/reuse", async () => {
    await mount();
    await act(async () => container.querySelector<HTMLDivElement>('[aria-label="Recorded runs"] div.group.cursor-pointer')!.click());
    expect(h.push).toHaveBeenCalledWith("/runs/synthetic-0");
    expectNoPrefetch();
    const points = [{ index: 0, lat: 38, lng: -77 }] as RoutePoint[];
    h.routes.mockResolvedValue(points);
    expect(await getRoutePoints("synthetic-owner", "synthetic-0")).toEqual(points);
    expect(await getRoutePoints("synthetic-owner", "synthetic-0")).toEqual(points);
    expect(h.routes).toHaveBeenCalledOnce();
    expect(h.routes).toHaveBeenCalledWith("synthetic-owner", "synthetic-0", expect.any(Object));
    expect(h.prefetch).not.toHaveBeenCalled();
  });
});

describe("R1 shared membership on Runs", () => {
  it("counts and navigates a qualified run once, then drops it on replacement without a pilot fetch", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    try {
      const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
      const run = qualifyRun({ workoutId, activeGeneration: "a".repeat(64), publicationRevision: 1,
        startMs: +new Date(2026, 9, 22, 9), importedMs: +new Date(2026, 9, 22, 10),
        distanceMeters: 1609.344, timerSeconds: 510, elapsedSeconds: 540 });
      const native = h.workouts.map(w => ({ ...w, endDate: new Date(+w.startDate + 2400000) }));
      h.workouts = joinRuns(native, [run]);
      const list = () => container.querySelector('[aria-label="Recorded runs"]')!;
      await mount();
      expect(list().textContent).toContain("10 runs · 37.0 miles");
      expect(list().querySelector("div.group.cursor-pointer")?.textContent).toContain("1 Mile PR");
      await act(async () => list().querySelector<HTMLElement>("div.group.cursor-pointer")!.click());
      expect(h.push).toHaveBeenCalledWith("/runs/" + workoutId);
      await act(async () => root.render(null));
      await mount();
      expect(list().textContent).toContain("10 runs · 37.0 miles");
      h.workouts = native;
      await mount();
      expect(list().textContent).toContain("9 runs · 36.0 miles");
      expect(request).not.toHaveBeenCalled();
      expectNoPrefetch();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("Garmin mirror review on Runs", () => {
  function mirrorPair(): HealthWorkout[] {
    const run: HealthWorkout = {
      ...h.workouts[0],
      endDate: new Date(2026, 9, 14, 8, 40),
      syncedAt: new Date(2026, 9, 14, 9),
      sourceBundle: "com.garmin.connect.mobile",
      distanceMeters: 6400,
      calories: 320,
    };
    return [run, { ...run, workoutId: "replacement" }];
  }

  function reviewLinks() {
    const heading = Array.from(container.querySelectorAll("h2")).find(h => h.textContent?.includes("Possible Garmin duplicates"));
    return Array.from(heading?.parentElement?.querySelectorAll("a") ?? []);
  }

  it("links each matching copy to Run Detail and leaves exclusion to the owner", async () => {
    h.workouts = mirrorPair();
    await mount();

    const heading = Array.from(container.querySelectorAll("h2")).find(h => h.textContent?.includes("Possible Garmin duplicates"));
    expect(heading?.parentElement?.textContent).toContain("2 matching runs");
    expect(reviewLinks().map(link => link.getAttribute("href")))
      .toEqual(["/runs/synthetic-0", "/runs/replacement"]);
    expect(reviewLinks().map(link => link.textContent)).toEqual([
      expect.stringContaining("Review run 1"), expect.stringContaining("Review run 2"),
    ]);
    expect(container.querySelector('[aria-label="Recorded runs"]')?.textContent).toContain("2 runs · 8.0 miles");
    expect(h.exclude).not.toHaveBeenCalled();

    h.overrides = { replacement: { isExcluded: true } as WorkoutOverride };
    await mount();
    expect(container.textContent).not.toContain("Possible Garmin duplicates");
    expect(container.querySelector('[aria-label="Recorded runs"]')?.textContent).toContain("1 run · 4.0 miles");
    expect(h.exclude).not.toHaveBeenCalled();
  });

  it("waits for both refreshes, then shows a new copy despite a legacy dismissal", async () => {
    h.workouts = mirrorPair();
    h.overrides = { replacement: { isExcluded: true } as WorkoutOverride };
    localStorage.setItem("dismissedDuplicatePairs", JSON.stringify(["synthetic-0", "new-copy"]));
    await mount();
    expect(reviewLinks()).toHaveLength(0);
    let resolveOverrides!: () => void;
    h.refreshOverrides.mockImplementationOnce(() => new Promise<void>(resolve => { resolveOverrides = resolve; }));
    h.refresh.mockImplementationOnce(async () => {
      h.workouts = [...h.workouts, { ...h.workouts[0], workoutId: "new-copy", avgHeartRate: 142 }];
    });
    const refresh = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh runs"]')!;
    await act(async () => refresh.click());
    await mount();
    expect(refresh.disabled).toBe(true);
    expect(reviewLinks()).toHaveLength(0);

    await act(async () => resolveOverrides());
    expect(refresh.disabled).toBe(false);
    expect(reviewLinks().map(link => link.getAttribute("href"))).toEqual(["/runs/synthetic-0", "/runs/new-copy"]);
    expect(container.textContent).toContain("Recorded average heart rate differs");
    expect(container.querySelector('[aria-label="Recorded runs"]')?.textContent).toContain("2 runs · 8.0 miles");
    expect(h.exclude).not.toHaveBeenCalled();
  });

  it("restores a copy into review using its original match and its edited display mileage", async () => {
    h.workouts = mirrorPair();
    const restored = { workoutId: "replacement", isExcluded: false, distanceMilesOverride: 5 } as WorkoutOverride;
    h.overrides = { replacement: { ...restored, isExcluded: true } };
    h.restore.mockResolvedValueOnce(restored);
    h.patch.mockImplementationOnce((update: (prev: typeof h.overrides) => typeof h.overrides) => {
      h.overrides = update(h.overrides);
    });
    await mount();
    expect(reviewLinks()).toHaveLength(0);

    await click("1 Excluded");
    await click("Restore");
    await mount();
    expect(h.restore).toHaveBeenCalledWith("synthetic-owner", "replacement");
    expect(reviewLinks()).toHaveLength(2);
    expect(container.querySelector('[aria-label="Recorded runs"]')?.textContent).toContain("2 runs · 9.0 miles");
    expect(h.exclude).not.toHaveBeenCalled();
  });
});

describe("receipt-backed display-only Garmin run", () => {
  const id = "a107bf24-dc2c-4e7c-8611-1a61651fbca5";
  const start = new Date(2026, 9, 22, 9);
  const ok = () => Response.json({ workoutId: id, revision: 1, summary: { source: "Garmin", sport: "outdoor-running",
    startUtc: start.toISOString(), recordedDistanceM: 1500, timerSeconds: 479, elapsedSeconds: 500 } },
    { headers: { "cache-control": "private, no-store" } });
  const row = () => container.querySelector('article[aria-label="Garmin run"]');
  const show = async (source: React.ContextType<typeof PilotRunSource>) => {
    await act(async () => root.render(<PilotRunSource.Provider value={source}><RunsPage /></PilotRunSource.Provider>));
  };
  const grant = (request: typeof fetch) => ({ owner: "synthetic-owner", request, until: Date.now() + 90000 });
  beforeEach(() => {
    h.workouts = h.workouts.map(w => ({ ...w, endDate: new Date(w.startDate.getTime() + 2400000) }));
  });
  it("isolates display from the actual list totals, enrichment inputs, navigation and writes on remount", async () => {
    await show(null);
    const native = container.textContent;
    const inputs = h.enrich.mock.calls.at(-1)?.[1];
    expect(inputs).toEqual(h.workouts);
    const baseline = structuredClone(h.workouts);
    const request = vi.fn<typeof fetch>(async () => ok());
    const source = grant(request);
    await show(source);
    expect(row()?.getAttribute("data-workout-id")).toBe(id);
    expect(row()?.textContent).toContain("0.93 mi");
    expect(row()?.textContent).toContain("7:59");
    expect(row()?.textContent).toContain("8:20");
    expect(row()?.querySelector("a,button")).toBeNull();
    expect(container.textContent?.replace(row()!.textContent!, "")).toBe(native);
    const first = row()?.outerHTML;
    await act(async () => root.render(null));
    await show(source);
    expect(row()?.outerHTML).toBe(first);
    expect(request).toHaveBeenCalledTimes(2);
    expect(h.workouts).toEqual(baseline);
    expect(h.enrich.mock.calls.at(-1)?.[1]).toEqual(inputs);
    for (const write of [h.patch, h.exclude, h.restore, h.push]) expect(write).not.toHaveBeenCalled();
  });
  it("rejects a held response across a different-ID MEA refresh and keeps only the native copy", async () => {
    let finish!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockImplementation(async () => ok());
    const source = grant(request);
    await show(source);
    h.workouts = [{ ...h.workouts[0], workoutId: "other-native-id", startDate: start, endDate: new Date(+start + 500000) }];
    await show(source);
    await act(async () => finish(ok()));
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(row()).toBeNull();
    expect(container.querySelector('[aria-label="Recorded runs"]')?.textContent).toContain("1 run · 4.0 miles");
    expect(h.patch).not.toHaveBeenCalled();
  });
  it.each(["session", "owner", "withdrawal"])("discards stale bytes after %s", async change => {
    let finish!: (response: Response) => void;
    const request = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockImplementation(async () => new Response(null, { status: 404 }));
    const source = grant(request);
    await show(source);
    if (change === "session") h.epoch = h.currentEpoch = 2;
    if (change === "owner") h.user.uid = "other-owner";
    await show(change === "withdrawal" ? null : source);
    await act(async () => finish(ok()));
    expect(row()).toBeNull();
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    if (change === "withdrawal") {
      await act(async () => root.render(null));
      await show(source);
      expect(row()).toBeNull();
    }
  });
});

it("uses the real Runs layout and exact GET when composed, with no fetch in the default build or Detail", async () => {
  const { default: RunsLayout } = await import("../layout");
  const release = await import("@/lib/garmin/runsPilotRelease.server");
  const auth = await import("@/lib/hubOwnerAuth");
  const { GET } = await import("@/app/api/garmin/workouts/runs-pilot/route");
  const id = "a107bf24-dc2c-4e7c-8611-1a61651fbca5";
  const cutoff = Date.now() + 30000;
  const read = vi.fn(async () => ({ workoutId: id, revision: 1 as const,
    summary: { source: "Garmin" as const, sport: "outdoor-running" as const,
      startUtc: new Date(2026, 9, 22, 9).toISOString(), recordedDistanceM: 1500, timerSeconds: 479, elapsedSeconds: 500 } }));
  const request = vi.fn<typeof fetch>(async (url, init) => GET(new Request("https://fixture.invalid" + String(url), init)));
  const verify = vi.spyOn(auth, "verifyHubOwner").mockResolvedValue({ ok: true, uid: h.user.uid });
  const show = () => act(async () => root.render(<RunsLayout><RunsPage /></RunsLayout>));
  h.workouts = [];
  vi.stubGlobal("fetch", request);
  const display = release.currentDisplay({ cutoff, observeUntil: cutoff + 60000, read });
  const pin = vi.spyOn(release, "currentDisplay");
  try {
    await show();
    expect(container.querySelector('article[aria-label="Garmin run"]')).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    pin.mockReturnValue(display);
    await show();
    expect(container.querySelector("article[data-workout-id]")?.getAttribute("data-workout-id")).toBe(id);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe("/api/garmin/workouts/runs-pilot");
    expect(read).toHaveBeenCalledWith(h.user.uid, expect.anything());
    h.pathname = "/runs/" + id;
    await show();
    expect(request).toHaveBeenCalledTimes(1);
    expect(container.querySelector("article[data-workout-id]")).toBeNull();
  } finally { vi.unstubAllGlobals(); verify.mockRestore(); pin.mockRestore(); }
});
