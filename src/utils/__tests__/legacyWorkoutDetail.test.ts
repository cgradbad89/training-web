import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRoutePoints, RouteReadLimitExceededError } from "@/services/routes";
import { fetchHRStream } from "@/services/hrStream";
import { getMileSplits } from "../mileSplitsCache";
import { splitsFromCachedDocs } from "../mileSplitDocs";
import { legacyWorkoutDetail } from "../legacyWorkoutDetail";

const db = vi.hoisted(() => ({ server: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: (_: unknown, ...parts: string[]) => parts.join("/"),
  orderBy: (field: string, direction: string) => ({ field, direction }),
  limit: (limit: number) => ({ limit }),
  query: (path: string, ...constraints: unknown[]) => ({ path, constraints }),
  startAfter: (cursor: unknown) => ({ cursor }),
  getDocsFromServer: db.server, getDocs: db.get,
}));
const parent = { workoutId: "legacy-example" };
const reads = { route: fetchRoutePoints, hr: fetchHRStream, miles: getMileSplits };
const legacy = (overrides: Partial<Parameters<typeof legacyWorkoutDetail>[1]> = {}) =>
  legacyWorkoutDetail("invented-owner", { ...parent, ...overrides }, reads);
const timestamp = { toDate: () => new Date(Date.UTC(2041, 1, 3)) };
const doc = (data: object, id = "opaque") => ({ id, data: () => data });
const routeDoc = doc({ index: 4, lat: 0, lng: -2, altitude: 0, timestamp });
afterEach(() => { vi.resetAllMocks(); });

describe("T05 native reader compatibility", () => {
  it("retains native timestamp/default conversion and an absent completion marker", async () => {
    db.server.mockResolvedValue({ docs: [routeDoc] });
    expect(await legacy().route()).toEqual({ status: "available", values: [{
      index: 4, lat: 0, lng: -2, altitude: 0, timestamp: "2041-02-03T00:00:00.000Z", speed: null, hr: null,
    }] });
    expect(db.server.mock.calls[0][0].constraints).toEqual([{ field: "index", direction: "asc" }, { limit: 250 }]);
  });

  it.each([{ routeComplete: false }, { routeComplete: true, routePointCount: 2 }])(
    "marks an incomplete native read as display-only (%o)", async overrides => {
      db.server.mockResolvedValue({ docs: [routeDoc] });
      expect(await legacy(overrides).route()).toMatchObject({ status: "partial", displayGeometry: [{ index: 4 }] });
    });

  it("propagates the native overflow, retirement and underlying error", async () => {
    db.server.mockResolvedValueOnce({ docs: [routeDoc, routeDoc] });
    await expect(legacy().route({ maxDocuments: 1 })).rejects.toBeInstanceOf(RouteReadLimitExceededError);
    let active = true;
    db.server.mockImplementationOnce(async () => { active = false; return { docs: [] }; });
    await expect(legacy().route({ isCurrent: () => active })).rejects.toMatchObject({ name: "AbortError" });
    db.server.mockRejectedValueOnce(new Error("invented read failure"));
    await expect(legacy().route()).rejects.toThrow("invented read failure");
  });

  it("requests native HR chunks in index order independently of the route", async () => {
    db.get.mockResolvedValue({ docs: [doc({ samples: [{ t: timestamp, hr: 110 }, { t: timestamp, hr: 114 }] }),
      doc({ samples: [{ t: timestamp, hr: 116 }] })] });
    expect(await legacy({ hasHRStream: true }).hr()).toEqual({ status: "available",
      values: [110, 114, 116].map(hr => ({ hr, timestamp: timestamp.toDate().toISOString() })) });
    expect(db.get.mock.calls[0][0].constraints).toEqual([{ field: "chunkIndex", direction: "asc" }]);
    expect(db.server).not.toHaveBeenCalled();
  });

  it("keeps native HR-only rows and Web split extensions mergeable by mile with their original freshness gates", async () => {
    db.get.mockResolvedValue({ docs: [
      doc({ mile: 1, avgBpm: 123, sampleCount: 2 }, "device-row"),
      doc({ mile: 1, distanceMiles: 1, paceSecPerMile: 495, basisTotalMiles: 1, basisRoutePointCount: 30 }, "mile_1"),
    ] });
    const result = await legacy().miles();
    if (result.status !== "available") throw new Error("missing rows");
    expect(result.values.map(d => d.id)).toEqual(["device-row", "mile_1"]);
    expect(splitsFromCachedDocs(result.values, 1)).toEqual([{ mile: 1, avgBpm: 123, segmentMiles: 1,
      paceSecPerMile: 495, isPartial: false }]);
    expect(splitsFromCachedDocs(result.values, 2)).toBeNull();
    expect(splitsFromCachedDocs(result.values, 1, { routePointCount: 31 })).toBeNull();
  });

  it("distinguishes absent native channels and empty reads from failure", async () => {
    expect(await legacy().hr()).toEqual({ status: "unavailable" });
    expect(db.get).not.toHaveBeenCalled();
    db.server.mockResolvedValue({ docs: [] });
    db.get.mockResolvedValue({ docs: [] });
    expect(await legacy().route()).toEqual({ status: "unavailable" });
    expect(await legacy({ hasHRStream: true }).hr()).toEqual({ status: "unavailable" });
  });

  it.each([{ entrySource: "manual" as const }, { sourceProvider: "garmin" }, { activeGeneration: "linked-detail" },
    { publicationStatus: "withdrawn" as const }])("avoids native reads for %o", async overrides => {
    const reader = legacy({ ...overrides, hasHRStream: true });
    for (const result of await Promise.all([reader.route(), reader.hr(), reader.miles()])) expect(result.status).toBe("unavailable");
    expect(db.get).not.toHaveBeenCalled();
    expect(db.server).not.toHaveBeenCalled();
  });
});
