import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  AppDataProvider, useAppData, type AppDataContextValue,
} from "@/contexts/AppDataContext";
import { APP_DATA_WORKOUTS_LIMIT } from "@/utils/workoutHistoryLimit";
import { resolveReportingCoverage } from "../presentation";

const mocks = vi.hoisted(() => ({ read: vi.fn(), routine: false, revision: 0, join: vi.fn() }));
vi.mock("@/services/routineRuns", () => ({
  routineEnabled: () => mocks.routine,
  routineGeneration: () => mocks.revision,
  watchRuns: () => () => {},
  markRoutineHistoryIncomplete: vi.fn(),
  invalidateRoutineRuns: () => { mocks.revision++; },
  combinedRuns: mocks.join.mockImplementation(async (_uid, rows) => rows),
}));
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
  mocks.routine = false;
  mocks.join.mockClear();
});

async function withProvider(run: (container: HTMLElement) => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => { root.render(<AppDataProvider uid="synthetic-owner"><Probe /></AppDataProvider>); });
    await run(container);
  } finally {
    await act(async () => root.unmount());
  }
}

it("keeps history incomplete when a capped raw snapshot contains a filtered withdrawal", async () => {
  mocks.read.mockResolvedValue({ docs: Array.from({ length: APP_DATA_WORKOUTS_LIMIT }, (_, i) => doc(i, i === 0)) });
  await withProvider(async () => {
    expect(mocks.read).toHaveBeenCalledWith(expect.arrayContaining([{ count: APP_DATA_WORKOUTS_LIMIT }]));
    expect(context.workouts).toHaveLength(999);
    expect(context.workoutsHistoryComplete).toBe(false);
    expect(resolveReportingCoverage(requested, { resolution: "resolved",
      covered: { start: "2026-12-11", end: "2026-12-12" }, exhaustiveness: "truncated",
      source: { kind: "bounded-query", rawCount: 1000, limit: APP_DATA_WORKOUTS_LIMIT } }).status).toBe("partial");
  });
});

it("removes an explicit withdrawal in the same delta that admits another workout", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 12, 10));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  mocks.read.mockResolvedValueOnce({ docs: [doc(0)] }).mockResolvedValueOnce({ docs: [doc(0, true), doc(1)] });
  await withProvider(async () => {
    expect(context.workouts.map(({ workoutId }) => workoutId)).toEqual(["activity-0"]);
    vi.setSystemTime(new Date(2026, 11, 12, 11));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(context.workouts.map(({ workoutId }) => workoutId)).toEqual(["activity-1"]);
    expect(context.withdrawnWorkoutIds.has("activity-0")).toBe(true);
    expect(context.workoutsHistoryComplete).toBe(true);
  });
});

it.each([999, 1000, 1001])("uses raw coverage with %i stored documents before filtering", async count => {
  const docs = Array.from({ length: count }, (_, i) => doc(i, i === 1));
  mocks.read.mockImplementation(async constraints => {
    const { count: limit } = constraints.find((c: { count?: number }) => c?.count);
    expect(limit).toBe(1000);
    return { docs: docs.slice(0, limit) };
  });
  await withProvider(async () => {
    expect(context.workouts).toHaveLength(Math.min(count, 1000) - 1);
    expect(context.workoutsHistoryComplete).toBe(count < 1000);
    expect(mocks.read).toHaveBeenCalledOnce();
    mocks.read.mockResolvedValueOnce({ docs: [doc(0)] });
    await act(async () => context.refreshWorkouts());
    expect(context.workoutsHistoryComplete).toBe(true);
    expect(context.workoutsFullReconciliationVersion).toBe(2);
  });
});

it.each(["fromCache", "hasPendingWrites"])("rejects %s withdrawals on full and delta reads", async flag => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const unconfirmed = { docs: [doc(0, true)], metadata: { [flag]: true } };
  mocks.read.mockResolvedValueOnce({ docs: [doc(0)] }).mockResolvedValue(unconfirmed);
  await withProvider(async () => {
    vi.setSystemTime(+date + 60000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(context.workoutsResolution).toBe("error");
    expect(context.workouts).toHaveLength(1);
    await act(async () => context.refreshWorkouts());
    expect(context.workoutsResolution).toBe("error");
    expect(context.workoutsFullReconciliationVersion).toBe(1);
    expect(context.withdrawnWorkoutIds.size).toBe(0);
    mocks.read.mockResolvedValueOnce({ docs: [doc(0, true)] });
    vi.setSystemTime(+date + 120000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(context.workoutsFullReconciliationVersion).toBe(2);
    expect(context.workouts).toEqual([]);
    expect(mocks.read).toHaveBeenCalledTimes(4);
  });
});

it("keeps a saved edit and removal ahead of a delayed delta, never inferring withdrawals from absence", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
  let finish!: (value: unknown) => void;
  mocks.read.mockResolvedValueOnce({ docs: [doc(0), doc(1), doc(2)] })
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await withProvider(async () => {
    vi.setSystemTime(+date + 60000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    act(() => {
      context.publishWorkout({ ...context.workouts[0], distanceMiles: 8 });
      context.removeWorkout("activity-1");
    });
    await act(async () => finish({ docs: [doc(0, true), doc(1)] }));
    expect(context.workouts.map(w => w.workoutId)).toEqual(["activity-0", "activity-2"]);
    expect(context.workouts[0].distanceMiles).toBe(8);
    expect([...context.withdrawnWorkoutIds]).toEqual(["activity-1"]);
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
});

it("retains the verified routine set through edits at 3200 and fails closed at 3201 raw parents", async () => {
  mocks.routine = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  const docs = Array.from({ length: 3201 }, (_, i) => doc(i, i === 0));
  mocks.read.mockResolvedValueOnce({ docs: docs.slice(0, 3200) });
  await withProvider(async container => {
    expect(mocks.read).toHaveBeenCalledWith(expect.arrayContaining([{ count: 3201 }]));
    expect(context.workouts).toHaveLength(3199);
    expect(context.workoutsHistoryComplete).toBe(true);
    let finish!: (value: unknown) => void;
    mocks.read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await act(async () => { void context.refreshWorkouts(); });
    act(() => context.publishWorkout({ ...context.workouts[0], distanceMiles: 7 }));
    expect(context.workouts).toHaveLength(3199);
    await act(async () => finish({ docs: docs.slice(0, 3200) }));
    expect(context.workouts).toHaveLength(3199);
    expect(context.workouts[0].distanceMiles).toBe(7);
    mocks.read.mockResolvedValueOnce({ docs });
    await act(async () => context.refreshWorkouts());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("incomplete");
    expect(mocks.join).toHaveBeenCalledTimes(2);
    expect(mocks.read).toHaveBeenCalledTimes(3);
  });
});

it("rejects a retired routine generation before joining or invalidating current history", async () => {
  mocks.routine = true;
  mocks.read.mockResolvedValueOnce({ docs: [doc(1)] });
  await withProvider(async () => {
    const generation = mocks.revision;
    mocks.read.mockImplementationOnce(async () => {
      mocks.revision++;
      return { docs: [doc(1, true)] };
    });
    await act(async () => context.refreshWorkouts());
    expect(mocks.revision).toBe(generation + 1);
    expect(mocks.join).toHaveBeenCalledOnce();
    expect(context.workoutsFullReconciliationVersion).toBe(1);
    expect(context.workouts).toHaveLength(1);
  });
});

it("removes a withdrawn run from plan credit, daily load and records without extra reads", async () => {
  const { effectivePRBadges } = await import("@/utils/prComputation");
  const { buildDailyLoadMap } = await import("@/utils/trainingLoadSeries");
  const { buildPlanAdherence } = await import("@/utils/planAdherence");
  const { selectEffectiveWorkouts } = await import("@/utils/selectActiveWorkouts");
  const plan = {
    id: "plan", name: "Synthetic", status: "active", isActive: true,
    startDate: "2026-12-07", createdAt: "", updatedAt: "",
    weeks: [{ weekNumber: 1, entries: [{
      id: "sat", weekIndex: 0, weekday: 6, dayOfWeek: 5, runType: "outdoor", distanceMiles: 5,
    }] }],
  } as import("@/types/plan").RunningPlan;
  const run = { id: "activity-0", data: () => ({
    ...doc(0).data(), isRunLike: true, distanceMiles: 5, durationSeconds: 2700,
    avgHeartRate: 145, activityType: "running",
  }) };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(+date + 3600000);
  mocks.read.mockResolvedValueOnce({ docs: [run] }).mockResolvedValueOnce({ docs: [doc(0, true)] });
  await withProvider(async () => {
    const effective = () => selectEffectiveWorkouts(context.workouts, context.overrides);
    const credit = () => buildPlanAdherence(plan, effective(), { maxHr: 185 }).weeks[0];
    const records = () => effectivePRBadges(effective(), context.workoutsHistoryComplete);
    expect(credit()).toMatchObject({ completedRuns: 1, actualMiles: 5 });
    expect(records().has(run.id)).toBe(true);
    expect(buildDailyLoadMap(effective()).get("2026-12-12")?.runLoad).toBeGreaterThan(0);
    vi.setSystemTime(Date.now() + 60000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(credit()).toMatchObject({ completedRuns: 0, actualMiles: 0, runLoad: 0 });
    expect(records().size).toBe(0);
    expect(buildDailyLoadMap(effective()).size).toBe(0);
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
});
