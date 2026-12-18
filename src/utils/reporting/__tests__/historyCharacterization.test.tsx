import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  AppDataProvider, useAppData, type AppDataContextValue,
} from "@/contexts/AppDataContext";
import { APP_DATA_WORKOUTS_LIMIT } from "@/utils/workoutHistoryLimit";
import { resolveReportingCoverage } from "../presentation";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(), orderBy: vi.fn(), limit: (count: number) => ({ count }), where: vi.fn(),
  query: (_collection: unknown, ...constraints: unknown[]) => constraints,
  getDocsFromServer: mocks.read,
}));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/workoutOverrides", () => ({ fetchAllOverrides: async () => ({}) }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: async () => null }));

const date = new Date(2026, 11, 12, 8);
const requested = { start: "2026-01-01", end: "2026-12-12" };

function doc(index: number, withdrawn = false) {
  return {
    id: `activity-${index}`,
    data: () => ({
      startDate: new Date(date.getTime() - index * 60_000), endDate: date, syncedAt: date,
      publicationStatus: withdrawn ? "withdrawn" : undefined,
    }),
  };
}

let context: AppDataContextValue;
function Probe() {
  const value = useAppData();
  useEffect(() => { context = value; }, [value]);
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  mocks.read.mockReset();
});

async function withProvider(run: () => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => { root.render(<AppDataProvider uid="synthetic-owner"><Probe /></AppDataProvider>); });
    await run();
  } finally {
    await act(async () => root.unmount());
  }
}

it("reproduces false completeness when a capped raw snapshot contains a filtered withdrawal", async () => {
  mocks.read.mockResolvedValue({ docs: Array.from({ length: APP_DATA_WORKOUTS_LIMIT }, (_, i) => doc(i, i === 0)) });
  await withProvider(async () => {
    expect(mocks.read).toHaveBeenCalledWith(expect.arrayContaining([{ count: APP_DATA_WORKOUTS_LIMIT }]));
    expect(context.workouts).toHaveLength(999);
    expect(context.workoutsHistoryComplete).toBe(true);
    expect(resolveReportingCoverage(requested, { resolution: "resolved",
      covered: { start: "2026-12-11", end: "2026-12-12" }, exhaustiveness: "truncated",
      source: { kind: "bounded-query", rawCount: 1000, limit: APP_DATA_WORKOUTS_LIMIT } }).status).toBe("partial");
  });
});

it("reproduces stale membership after a same-day delta filters a withdrawal before merging", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 12, 10));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  mocks.read.mockResolvedValueOnce({ docs: [doc(0)] }).mockResolvedValueOnce({ docs: [doc(0, true), doc(1)] });
  await withProvider(async () => {
    expect(context.workouts.map(({ workoutId }) => workoutId)).toEqual(["activity-0"]);
    vi.setSystemTime(new Date(2026, 11, 12, 11));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(context.workouts.map(({ workoutId }) => workoutId)).toEqual(["activity-0", "activity-1"]);
    expect(context.workoutsHistoryComplete).toBe(true);
  });
});
