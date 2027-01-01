import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoutePoint } from "@/services/routes";
import type { HealthWorkout } from "@/types/healthWorkout";
import { clusterRoutesGeographic } from "@/utils/routeClustering";

const h = vi.hoisted(() => ({ fetch: vi.fn(), getDocs: vi.fn() }));
vi.mock("@/services/routes", () => ({ fetchRoutePoints: h.fetch }));
vi.mock("@/lib/firestore", () => ({ COLLECTIONS: {} }));
vi.mock("@/lib/firebase", () => ({ db: {}, auth: { currentUser: { uid: "owner", getIdToken: async () => "fixture" } } }));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, path: string) => path,
  query: (ref: unknown) => ref,
  where: vi.fn(), orderBy: vi.fn(), limit: vi.fn(), getDocs: h.getDocs,
}));

import {
  clearRouteCache, setRouteCacheSession, getRoutePoints, getRouteStartPoint,
  isRouteCached, prefetchRoutes,
} from "@/utils/routeCache";

const points = (lat: number): RoutePoint[] => [{
  index: 0, lat, lng: -77, altitude: 0, timestamp: "", speed: null, hr: null,
}];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  setRouteCacheSession(null);
  clearRouteCache();
  h.fetch.mockReset();
  h.getDocs.mockReset().mockResolvedValue({ empty: true });
});
afterEach(() => { vi.unstubAllGlobals(); clearRouteCache(); vi.useRealTimers(); });

describe("stale in-memory route (iOS still uploading when it was cached)", () => {
  const route = (n: number): RoutePoint[] =>
    Array.from({ length: n }, (_, i) => ({ index: i, lat: 38, lng: -77, altitude: 0, timestamp: "", speed: null, hr: null }));

  it("refetches once when the cached copy has fewer points than expected", async () => {
    h.fetch.mockResolvedValueOnce(route(400)).mockResolvedValueOnce(route(5411));
    expect((await getRoutePoints("A", "X")).length).toBe(400);
    expect((await getRoutePoints("A", "X", { expectedPointCount: 5411 })).length).toBe(5411);
    // The fresh, complete copy is now cached and reused.
    expect((await getRoutePoints("A", "X", { expectedPointCount: 5411 })).length).toBe(5411);
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps a complete (or larger) cached copy and ignores an unknown count", async () => {
    h.fetch.mockResolvedValueOnce(route(5411));
    await getRoutePoints("A", "X");
    await getRoutePoints("A", "X", { expectedPointCount: 5411 });
    await getRoutePoints("A", "X", { expectedPointCount: 100 });
    await getRoutePoints("A", "X", { expectedPointCount: null });
    expect(h.fetch).toHaveBeenCalledOnce();
  });

  it("does not loop when a still-uploading route is shorter than expected", async () => {
    h.fetch.mockResolvedValue(route(400));
    await getRoutePoints("A", "X", { expectedPointCount: 5411 });
    await getRoutePoints("A", "X", { expectedPointCount: 5411 });
    // One refetch per request while the upload is genuinely incomplete — never an unbounded loop within a call.
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });
});

describe("GPS memory identity and session ownership", () => {
  it("reuses resolved GPS for the same UID/workout", async () => {
    h.fetch.mockResolvedValue(points(38));
    expect(await getRoutePoints("A", "X")).toEqual(points(38));
    expect(await getRoutePoints("A", "X")).toEqual(points(38));
    expect(h.fetch).toHaveBeenCalledOnce();
    expect(isRouteCached("A", "X")).toBe(true);
    expect(isRouteCached("B", "X")).toBe(false);
  });

  it("deduplicates concurrent requests only within a UID/workout key", async () => {
    const pending = deferred<RoutePoint[]>();
    h.fetch.mockReturnValue(pending.promise);
    const first = getRoutePoints("A", "X");
    const second = getRoutePoints("A", "X");
    expect(h.fetch).toHaveBeenCalledOnce();
    pending.resolve(points(38));
    expect(await first).toEqual(await second);
  });

  it("never returns A's cached workout X to B", async () => {
    h.fetch.mockResolvedValueOnce(points(38)).mockResolvedValueOnce(points(42));
    await getRoutePoints("A", "X");
    expect(await getRoutePoints("B", "X")).toEqual(points(42));
    expect(h.fetch.mock.calls).toEqual([
      ["A", "X", { isCurrent: expect.any(Function) }],
      ["B", "X", { isCurrent: expect.any(Function) }],
    ]);
  });

  it("never deduplicates B into A's pending request for workout X", async () => {
    const a = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(a.promise).mockResolvedValueOnce(points(42));
    const old = getRoutePoints("A", "X");
    expect(await getRoutePoints("B", "X")).toEqual(points(42));
    a.resolve(points(38));
    await old;
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("logout clears usable memory and same-UID login starts a fresh session", async () => {
    setRouteCacheSession("A");
    h.fetch.mockResolvedValueOnce(points(38)).mockResolvedValueOnce(points(39));
    await getRoutePoints("A", "X");
    setRouteCacheSession("A"); // token refresh / duplicate auth observation
    expect(isRouteCached("A", "X")).toBe(true);
    setRouteCacheSession(null);
    expect(isRouteCached("A", "X")).toBe(false);
    setRouteCacheSession("A");
    expect(await getRoutePoints("A", "X")).toEqual(points(39));
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("direct UID replacement retires A's pending cache owner before B resolves", async () => {
    setRouteCacheSession("A");
    const a = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(a.promise).mockResolvedValueOnce(points(42));
    const old = getRoutePoints("A", "X");
    setRouteCacheSession("B");
    expect(await getRoutePoints("B", "X")).toEqual(points(42));
    a.resolve(points(38));
    await old;
    expect(isRouteCached("A", "X")).toBe(false);
    expect(isRouteCached("B", "X")).toBe(true);
  });

  it("an old session cannot repopulate memory or remove a fresh same-key in-flight request", async () => {
    setRouteCacheSession("A");
    const old = deferred<RoutePoint[]>();
    const fresh = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const oldRead = getRoutePoints("A", "X");
    setRouteCacheSession(null);
    setRouteCacheSession("A");
    const freshRead = getRoutePoints("A", "X");
    old.resolve(points(38));
    await oldRead;
    expect(isRouteCached("A", "X")).toBe(false);
    const reusedFresh = getRoutePoints("A", "X");
    expect(h.fetch).toHaveBeenCalledTimes(2);
    fresh.resolve(points(39));
    expect(await freshRead).toEqual(points(39));
    expect(await reusedFresh).toEqual(points(39));
    expect(await getRoutePoints("A", "X")).toEqual(points(39));
  });

  it("clear remains effective when a late old promise resolves with no replacement", async () => {
    const pending = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(points(40));
    const read = getRoutePoints("A", "X");
    clearRouteCache();
    pending.resolve(points(38));
    await read;
    expect(isRouteCached("A", "X")).toBe(false);
    expect(await getRoutePoints("A", "X")).toEqual(points(40));
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("an old rejected promise cannot remove the new session's request", async () => {
    const old = deferred<RoutePoint[]>();
    const fresh = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const read = getRoutePoints("A", "X").catch(() => {});
    clearRouteCache();
    const newRead = getRoutePoints("A", "X");
    old.reject(new Error("retired failure"));
    await read;
    const deduplicated = getRoutePoints("A", "X");
    expect(h.fetch).toHaveBeenCalledTimes(2);
    fresh.resolve(points(40));
    await Promise.all([newRead, deduplicated]);
  });

  it("route start points reuse only the requesting UID's full GPS cache", async () => {
    h.fetch.mockResolvedValue(points(38));
    await getRoutePoints("A", "X");
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 38, lng: -77 });
    h.getDocs.mockResolvedValue({ empty: false, docs: [{ data: () => ({ lat: 42, lng: -71 }) }] });
    expect(await getRouteStartPoint("B", "X")).toEqual({ lat: 42, lng: -71 });
    expect(h.getDocs).toHaveBeenCalledWith("users/B/healthWorkouts/X/route");
  });

  it("preserves prefetch/detail reuse and prevents retired prefetch batches from starting", async () => {
    vi.useFakeTimers();
    const pending = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(pending.promise);
    const prefetch = prefetchRoutes("A", ["X", "Y"], 1);
    clearRouteCache();
    pending.resolve(points(38));
    await vi.runAllTimersAsync();
    await prefetch;
    expect(h.fetch).toHaveBeenCalledTimes(1);
    h.fetch.mockResolvedValue(points(40));
    await prefetchRoutes("A", ["X"]);
    expect(await getRoutePoints("A", "X")).toEqual(points(40));
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("stops subsequent prefetch batches when their page navigates away", async () => {
    vi.useFakeTimers();
    let current = true;
    const pending = deferred<RoutePoint[]>();
    h.fetch.mockReturnValueOnce(pending.promise);
    const prefetch = prefetchRoutes("A", ["X", "Y"], 1, { isCurrent: () => current });
    expect(h.fetch).toHaveBeenCalledOnce();
    current = false;
    pending.resolve(points(38));
    await vi.runAllTimersAsync();
    await prefetch;
    expect(h.fetch).toHaveBeenCalledOnce();
    // Already-started shared work remains reusable by another current consumer.
    expect(await getRoutePoints("A", "X")).toEqual(points(38));
    expect(h.fetch).toHaveBeenCalledOnce();
  });

  it("does not begin prefetch for a retired page", async () => {
    await prefetchRoutes("A", ["X"], 3, { isCurrent: () => false });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("passes synchronous auth retirement into an in-progress route acquisition", async () => {
    setRouteCacheSession("A");
    const pending = deferred<RoutePoint[]>();
    h.fetch.mockReturnValue(pending.promise);
    const read = getRoutePoints("A", "X");
    const options = h.fetch.mock.calls[0][2];
    expect(options.isCurrent()).toBe(true);
    setRouteCacheSession(null);
    expect(options.isCurrent()).toBe(false);
    pending.resolve(points(38));
    await read;
    expect(isRouteCached("A", "X")).toBe(false);
  });
});

describe("bounded session route-start cache", () => {
  const snapshot = (lat = 38) => ({ empty: false, docs: [{ data: () => ({ lat, lng: -77 }) }] });

  it("queries once then reuses a successful same-session start", async () => {
    setRouteCacheSession("A"); h.getDocs.mockResolvedValue(snapshot());
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 38, lng: -77 });
    setRouteCacheSession("A");
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 38, lng: -77 });
    expect(h.getDocs).toHaveBeenCalledOnce(); expect(h.fetch).not.toHaveBeenCalled();
    expect(isRouteCached("A", "X")).toBe(false);
  });

  it("shares one underlying query between 50 concurrent consumers", async () => {
    const pending = deferred<ReturnType<typeof snapshot>>(); h.getDocs.mockReturnValue(pending.promise);
    const reads = Array.from({ length: 50 }, () => getRouteStartPoint("A", "X"));
    await vi.waitFor(() => expect(h.getDocs).toHaveBeenCalledOnce());
    pending.resolve(snapshot());
    expect(await Promise.all(reads)).toEqual(Array.from({ length: 50 }, () => ({ lat: 38, lng: -77 })));
  });

  it.each(["empty", "failure", "invalid coordinates"])("does not retain %s and retries incomplete GPS", async kind => {
    if (kind === "failure") h.getDocs.mockRejectedValueOnce(new Error("offline"));
    else if (kind === "empty") h.getDocs.mockResolvedValueOnce({ empty: true });
    else h.getDocs.mockResolvedValueOnce(snapshot(NaN));
    h.getDocs.mockResolvedValueOnce(snapshot(39));
    expect(await getRouteStartPoint("A", "X")).toBeNull();
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 39, lng: -77 });
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 39, lng: -77 });
    expect(h.getDocs).toHaveBeenCalledTimes(2);
  });

  it("scopes identical workout IDs by UID", async () => {
    h.getDocs.mockResolvedValueOnce(snapshot(38)).mockResolvedValueOnce(snapshot(42));
    await getRouteStartPoint("A", "X");
    expect(await getRouteStartPoint("B", "X")).toEqual({ lat: 42, lng: -77 });
    expect(h.getDocs.mock.calls).toEqual([["users/A/healthWorkouts/X/route"], ["users/B/healthWorkouts/X/route"]]);
  });

  it.each(["UID change", "same UID new session", "explicit epoch clear"])("retires resolved starts at %s", async kind => {
    setRouteCacheSession("A"); h.getDocs.mockResolvedValueOnce(snapshot(38)).mockResolvedValueOnce(snapshot(39));
    await getRouteStartPoint("A", "X");
    if (kind === "UID change") setRouteCacheSession("B");
    else if (kind === "explicit epoch clear") clearRouteCache();
    else { setRouteCacheSession(null); setRouteCacheSession("A"); }
    expect(await getRouteStartPoint(kind === "UID change" ? "B" : "A", "X")).toEqual({ lat: 39, lng: -77 });
    expect(h.getDocs).toHaveBeenCalledTimes(2);
  });

  it.each(["success", "failure"])("late retired %s cannot publish or remove replacement work", async kind => {
    setRouteCacheSession("A");
    const old = deferred<ReturnType<typeof snapshot>>(); const fresh = deferred<ReturnType<typeof snapshot>>();
    h.getDocs.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const oldRead = getRouteStartPoint("A", "X"); await vi.waitFor(() => expect(h.getDocs).toHaveBeenCalledTimes(1));
    setRouteCacheSession(null); setRouteCacheSession("A");
    const freshRead = getRouteStartPoint("A", "X"); await vi.waitFor(() => expect(h.getDocs).toHaveBeenCalledTimes(2));
    if (kind === "success") old.resolve(snapshot(38)); else old.reject(new Error("retired failure"));
    expect(await oldRead).toBeNull();
    const reused = getRouteStartPoint("A", "X"); fresh.resolve(snapshot(39));
    expect(await freshRead).toEqual({ lat: 39, lng: -77 }); expect(await reused).toEqual({ lat: 39, lng: -77 });
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 39, lng: -77 }); expect(h.getDocs).toHaveBeenCalledTimes(2);
  });

  it("retirement before async imports finish prevents the old query starting", async () => {
    const read = getRouteStartPoint("A", "X"); clearRouteCache();
    expect(await read).toBeNull(); expect(h.getDocs).not.toHaveBeenCalled();
  });

  it("full GPS remains a separate demand read and takes precedence afterward", async () => {
    h.getDocs.mockResolvedValue(snapshot(38)); await getRouteStartPoint("A", "X");
    h.fetch.mockResolvedValue(points(39)); expect(await getRoutePoints("A", "X")).toEqual(points(39));
    expect(await getRouteStartPoint("A", "X")).toEqual({ lat: 39, lng: -77 });
    expect(h.fetch).toHaveBeenCalledOnce(); expect(h.getDocs).toHaveBeenCalledOnce();
  });

  it("empty full GPS preserves its existing contract without a separate start query", async () => {
    h.fetch.mockResolvedValue([]); await getRoutePoints("A", "X");
    expect(await getRouteStartPoint("A", "X")).toBeNull(); expect(h.getDocs).not.toHaveBeenCalled();
  });

  it.each(["UID change", "same UID new session"])("stops retired geographic batches after %s", async kind => {
    setRouteCacheSession("A");
    const pending = deferred<ReturnType<typeof snapshot>>(); h.getDocs.mockReturnValue(pending.promise);
    const runs = Array.from({ length: 50 }, (_, i) => ({ workoutId: String(i), distanceMiles: 3 } as HealthWorkout));
    const preparation = clusterRoutesGeographic(runs, "A");
    await vi.waitFor(() => expect(h.getDocs).toHaveBeenCalledTimes(10));
    if (kind === "UID change") setRouteCacheSession("B");
    else { setRouteCacheSession(null); setRouteCacheSession("A"); }
    pending.resolve(snapshot()); expect(await preparation).toEqual([]);
    expect(h.getDocs).toHaveBeenCalledTimes(10);
    h.getDocs.mockResolvedValue(snapshot(39));
    expect(await getRouteStartPoint(kind === "UID change" ? "B" : "A", "49")).toEqual({ lat: 39, lng: -77 });
    expect(h.getDocs).toHaveBeenCalledTimes(11);
  });

  it("requests distinct workout starts independently in parallel", async () => {
    h.getDocs.mockResolvedValue(snapshot());
    await Promise.all(Array.from({ length: 50 }, (_, i) => getRouteStartPoint("A", String(i))));
    expect(h.getDocs).toHaveBeenCalledTimes(50);
  });

  it("retains at most 500 starts, evicting the least recently used", async () => {
    h.getDocs.mockResolvedValue(snapshot());
    for (let i = 0; i < 500; i++) await getRouteStartPoint("A", String(i));
    await getRouteStartPoint("A", "0"); await getRouteStartPoint("A", "500");
    await getRouteStartPoint("A", "0"); expect(h.getDocs).toHaveBeenCalledTimes(501);
    await getRouteStartPoint("A", "1"); expect(h.getDocs).toHaveBeenCalledTimes(502);
  });
});

it.each([undefined, "trail_run"] as const)("reads exact Garmin starts and geometry for %s without native data", async garminRunKind => {
  setRouteCacheSession("owner");
  const identity = { activeGeneration: "a".repeat(64), publicationRevision: 1 };
  const workout = { ...identity, sourceProvider: "garmin", publicationStatus: "published" as const,
    garminRunKind, routeEvidence: garminRunKind ? "verified" : undefined };
  const values = [{ lat: 38, lng: -77 }, { lat: 39, lng: -78 }];
  const projection = { geometry: { status: "available", values }, altitudeRoute: { status: "unavailable" } };
  const reply = vi.fn(async () => Response.json({ ...identity, projection }));
  vi.stubGlobal("fetch", reply);
  expect(await getRouteStartPoint("owner", "id", { workout })).toEqual(values[0]);
  expect(reply).toHaveBeenCalledWith("/api/garmin/workouts/settled-detail?id=id&start=1", expect.anything());
  expect(await getRoutePoints("owner", "id", { workout, geometryOnly: true })).toEqual(values);
  expect(await getRoutePoints("owner", "id", { workout })).toEqual([]);
  reply.mockResolvedValueOnce(Response.json({ ...identity, publicationRevision: 2, projection }));
  await expect(getRoutePoints("owner", "id", { workout })).rejects.toThrow(/changed/);
  expect(h.fetch).not.toHaveBeenCalled();
  expect(h.getDocs).not.toHaveBeenCalled();
});

it("uses published geometry for Garmin HR gathering and CSV splits without querying native subcollections", async () => {
  setRouteCacheSession("owner");
  const identity = { activeGeneration: "b".repeat(64), publicationRevision: 1 };
  const workout = { ...identity, workoutId: "id", sourceProvider: "garmin", publicationStatus: "published",
    hasRoute: true, displayType: "Run", isRunLike: true, distanceMiles: 1, routeEvidence: "verified", garminRunKind: "track_run" } as HealthWorkout;
  const values = [
    { lat: 38, lng: -77, timestamp: "2026-12-10T16:00:00Z", hr: 137, speed: 3 },
    { lat: 38.015, lng: -77, timestamp: "2026-12-10T16:09:00Z", hr: 143, speed: 3 },
  ];
  const projection = { geometry: { status: "available", values } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...identity, projection })));
  const { gatherRecentRunHr } = await import("@/services/userSettings");
  const { fetchSplitsForRuns } = await import("@/services/bulkExport");
  h.getDocs.mockResolvedValueOnce({ docs: [{ id: "id", data: () => workout }] });
  expect(await gatherRecentRunHr("owner")).toEqual([137, 143]);
  expect((await fetchSplitsForRuns([workout], "owner")).id).toHaveLength(1);
  const legacy = { ...workout, garminRunKind: undefined, hasRoute: false, routeEvidence: undefined };
  expect((await fetchSplitsForRuns([legacy], "owner")).id).toHaveLength(1);
  expect(await fetchSplitsForRuns([{ ...workout, routeEvidence: "unverified" }], "owner")).toEqual({});
  expect(h.getDocs).toHaveBeenCalledOnce();
  expect(h.fetch).not.toHaveBeenCalled();
});

describe("effective history before limits", () => {
  const rows = [300,400,500,600,700].map((pace,i) => ({
    workoutId:String(i), isRunLike:true, hasRoute:true, startDate:new Date(2026,1,6-i),
    avgPaceSecPerMile:pace, durationSeconds:pace, distanceMiles:1,
  } as HealthWorkout));
  async function history(exclude:boolean) {
    const { selectEffectiveWorkouts } = await import("../selectActiveWorkouts");
    return selectEffectiveWorkouts(rows, {
      "0": {isExcluded:exclude} as import("@/types/workoutOverride").WorkoutOverride,
      "4": {distanceMilesOverride:2} as import("@/types/workoutOverride").WorkoutOverride,
    });
  }
  it("never reads excluded highest HR and fills the limited slot", async () => {
    const { gatherRecentRunHr } = await import("@/services/userSettings");
    h.fetch.mockImplementation(async (_, id) => [{hr:id === "0" ? 210 : 160}]);
    expect(await gatherRecentRunHr("owner",1,await history(true))).toEqual([160]);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.fetch).toHaveBeenCalledWith("owner","1");
  });
  it.each([true,false])("ranks after removing or restoring fastest (hidden %s)", async hidden => {
    const {toMatchedRunSummaries,computeRoutePerformance} = await import("../routePerformance");
    const result = computeRoutePerformance("1",toMatchedRunSummaries(await history(hidden),180,55));
    expect(result?.bestEfforts.map(w=>w.runId)).toEqual(hidden ? ["4","1","2"] : ["0","4","1"]);
    expect(result?.rank).toBe(hidden ? 2 : 3);
  });
  it("uses corrected distance without mutating stored pace", async () => {
    expect((await history(true)).at(-1)?.avgPaceSecPerMile).toBe(350);
    expect(rows[4].avgPaceSecPerMile).toBe(700);
  });
});

it("delivers the optional projection once and never after retirement", async () => {
  setRouteCacheSession("owner");
  const identity = { workoutId: "id", activeGeneration: "a".repeat(64), publicationRevision: 1 };
  const workout = { ...identity, publicationStatus: "published" as const, sourceProvider: "garmin" as const };
  const projection = { altitudeRoute: { status: "available", values: points(38) } };
  const onPublishedProjection = vi.fn();
  const pending = deferred<Response>();
  const transport = vi.fn().mockResolvedValueOnce(Response.json({ ...identity, projection })).mockReturnValueOnce(pending.promise);
  vi.stubGlobal("fetch", transport);
  const read = () => getRoutePoints("owner", "id", { workout, onPublishedProjection });
  expect(await read()).toEqual(points(38));
  expect(onPublishedProjection).toHaveBeenCalledExactlyOnceWith(projection);
  expect(transport).toHaveBeenCalledOnce();
  const next = read();
  await Promise.resolve();
  clearRouteCache();
  pending.resolve(Response.json({ ...identity, projection }));
  expect(await next).toEqual([]);
  expect(onPublishedProjection).toHaveBeenCalledOnce();
  expect(h.fetch).not.toHaveBeenCalled();
});
