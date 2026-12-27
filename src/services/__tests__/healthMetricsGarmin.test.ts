import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GarminDailyHealth } from "@/types/garminDailyHealth";

type Doc = { date: string } & Record<string, unknown>;
const h = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]>, denied: false, reads: [] as string[] }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: (_db: unknown, path: string) => path,
  where: (_field: string, op: string, value: string) => ({ op, value }),
  orderBy: (_field: string, direction: string) => ({ direction }),
  query: (path: string, ...parts: object[]) => ({ path, parts }),
  getDocs: async ({ path, parts }: { path: string; parts: { op?: string; value?: string; direction?: string }[] }) => {
    const name = path.split("/").at(-1)!;
    h.reads.push(name);
    if (name === "garminDailyHealth" && h.denied) throw Error("permission-denied");
    const rows = ((h.rows[name] ?? []) as Doc[]).filter(row => parts.every(part =>
      part.op === ">=" ? row.date >= part.value! : part.op === "<=" ? row.date <= part.value! : true))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (parts.some(part => part.direction === "desc")) rows.reverse();
    return { docs: rows.map(row => ({ id: row.date, data: () => row })) };
  },
}));

import { fetchAllHealthMetrics, fetchHealthMetrics, fetchHealthMetricsRange, fetchHealthMetricsRangeWithStatus, fetchAllHealthMetricsWithStatus } from "../healthMetrics";
import { HealthMetricsStore } from "@/utils/healthMetricsStore";
import { getUncoveredGaps, healthDateStatus } from "@/utils/healthMetricsCache";
import { mergeDailyHealth } from "@/utils/garminDailyHealthMerge";

const cutover = "2026-11-30";
const apple = (date: string) => ({ date, steps: 1000, resting_hr: 60, move_calories: 300, sleep_total_hours: 6,
  sleep_awake_mins: 9, sleep_start: "a", sleep_end: "b", exercise_mins: 31, weight_lbs: 150, bmi: 22, brush_count: 2,
  stand_hours: 11, vo2_max: 44, syncedAt: "s" });
const garmin = (date: string, values: Partial<GarminDailyHealth> = { steps: 9000, resting_hr: 50 }): GarminDailyHealth =>
  ({ date, ...values, source: "garmin", fetchedAt: "2026-12-24T14:07:00.000Z" });
const passThrough = { exercise_mins: 31, weight_lbs: 150, bmi: 22, brush_count: 2, stand_hours: 11, vo2_max: 44, syncedAt: "s" };

beforeEach(() => {
  h.rows = { healthMetrics: [apple("2026-11-29"), apple("2026-11-30"), apple("2026-12-01")],
    garminDailyHealth: [garmin("2026-11-30"), garmin("2026-12-02", { steps: 7000, intensity_moderate_mins: 5, intensity_vigorous_mins: 0 })] };
  h.denied = false;
  h.reads = [];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 3, 12) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("mergeDailyHealth", () => {
  it("leaves dates before the cutover unchanged, even when Garmin has them", () => {
    const before = apple("2026-11-29");
    expect(mergeDailyHealth([before], [garmin("2026-11-29")], cutover)).toEqual([apple("2026-11-29")]);
  });

  it("takes in-scope fields only from Garmin from the cutover date on", () => {
    expect(mergeDailyHealth([apple("2026-11-30")], [garmin("2026-11-30")], cutover))
      .toEqual([{ date: "2026-11-30", ...passThrough, steps: 9000, resting_hr: 50 }]);
  });

  it("shows no in-scope value when Garmin has nothing, and keeps the pass-through fields", () => {
    expect(mergeDailyHealth([apple("2026-12-01")], [], cutover)).toEqual([{ date: "2026-12-01", ...passThrough }]);
  });

  it("keeps a Garmin-only day, a reported zero, and calendar order, without changing its input", () => {
    const input = [apple("2026-12-01")];
    const merged = mergeDailyHealth(input, [garmin("2026-12-02", { steps: 0 }), garmin("2026-11-30")], cutover);
    expect(merged.map(day => day.date)).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
    expect(merged[2]).toEqual({ date: "2026-12-02", steps: 0 });
    expect(input).toEqual([apple("2026-12-01")]);
  });
});

describe("daily readers", () => {
  it("gives every fetcher the same merged days in its own order", async () => {
    const range = await fetchHealthMetricsRange("owner", "2026-11-29", "2026-12-03");
    expect(range.map(day => [day.date, day.steps])).toEqual([
      ["2026-11-29", 1000], ["2026-11-30", 9000], ["2026-12-01", undefined], ["2026-12-02", 7000],
    ]);
    expect(await fetchAllHealthMetrics("owner")).toEqual(range);
    expect(await fetchHealthMetrics("owner", 90)).toEqual([...range].reverse());
  });

  it("does not read Garmin for a range that ends before the cutover", async () => {
    await fetchHealthMetricsRange("owner", "2026-11-01", "2026-11-29");
    expect(h.reads).toEqual(["healthMetrics"]);
  });

  it("still returns the pass-through fields when the Garmin path is denied", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.denied = true;
    const days = await fetchHealthMetricsRange("owner", "2026-11-29", "2026-12-03");
    expect(days).toEqual([apple("2026-11-29"), { date: "2026-11-30", ...passThrough }, { date: "2026-12-01", ...passThrough }]);
  });

  it("returns the stored healthMetrics values when the merge is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_GARMIN_DAILY_HEALTH", "off");
    expect(await fetchHealthMetricsRange("owner", "2026-11-30", "2026-12-03")).toEqual([apple("2026-11-30"), apple("2026-12-01")]);
    expect(h.reads).toEqual(["healthMetrics"]);
  });
});

describe("Garmin read status", () => {
  it("distinguishes an empty successful read", async () => {
    expect(await fetchHealthMetricsRangeWithStatus("owner", "2026-12-03", "2026-12-03"))
      .toEqual({ metrics: [], garminStatus: "ok" });
  });
  it("marks earlier days not applicable", async () => {
    expect((await fetchHealthMetricsRangeWithStatus("owner", "2026-11-01", "2026-11-29")).garminStatus).toBe("not_applicable");
  });
  it("marks disabled reads not applicable", async () => {
    vi.stubEnv("NEXT_PUBLIC_GARMIN_DAILY_HEALTH", "off");
    expect((await fetchHealthMetricsRangeWithStatus("owner", cutover, cutover)).garminStatus).toBe("not_applicable");
  });
  it("reports denial on all-time history while keeping Apple fields", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.denied = true;
    const read = await fetchAllHealthMetricsWithStatus("owner");
    expect(read.garminStatus).toBe("failed");
    expect(read.metrics[1]).toEqual({ date: cutover, ...passThrough });
  });
  it.each([true, false])("retries failed Garmin dates only, warm cache=%s", async warm => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const loader = vi.fn(fetchHealthMetricsRangeWithStatus);
    const store = new HealthMetricsStore("owner", loader, () => true);
    store.activate(true);
    const range = { start: "2026-11-29", end: "2026-12-03" };
    if (warm) await store.ensureRange(range);
    h.denied = true;
    await store.ensureRange(range, true);
    const cache = store.getSnapshot().cache!;
    expect(cache.entries.get(cutover)?.metrics).toEqual({ date: cutover, ...passThrough });
    expect(healthDateStatus(cache, cutover, Date.now())).toBe("error");
    expect(getUncoveredGaps(cache, range)).toEqual([{ start: cutover, end: range.end }]);
    h.denied = false;
    await store.ensureRange(range);
    expect(loader).toHaveBeenLastCalledWith("owner", cutover, range.end);
    expect(store.getSnapshot().cache?.entries.get(cutover)?.metrics.steps).toBe(9000);
    expect(getUncoveredGaps(store.getSnapshot().cache!, range)).toEqual([]);
  });
});
