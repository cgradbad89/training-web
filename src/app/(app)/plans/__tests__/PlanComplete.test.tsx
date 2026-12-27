import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan, RunningPlan, WorkoutPlan } from "@/types/plan";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * "Complete Plan" outside edit mode. The page, both detail views and the plans
 * service are real; only Firestore is an in-memory stand-in.
 */
const h = vi.hoisted(() => ({
  user: { uid: "u1" },
  plans: [] as unknown[],
  store: new Map<string, Record<string, unknown>>(),
  setDoc: vi.fn(),
  patchPlan: vi.fn(),
  refreshPlans: vi.fn(async () => {}),
}));

vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({
  doc: (_db: unknown, ...parts: string[]) => ({ path: parts.join("/") }),
  collection: (_db: unknown, ...parts: string[]) => ({ path: parts.join("/") }),
  getDoc: async ({ path }: { path: string }) => {
    const data = h.store.get(path);
    return { id: path.split("/").pop(), exists: () => data !== undefined, data: () => data };
  },
  setDoc: h.setDoc,
  runTransaction: async (_db: unknown, run: (tx: unknown) => Promise<unknown>) => {
    const writes: Promise<void>[] = [];
    const result = await run({
      get: async ({path}: {path: string}) => {
        const data = h.store.get(path);
        return {id:path.split("/").pop(), exists:()=>data !== undefined, data:()=>data};
      },
      set: (ref: unknown, value: unknown) => writes.push(h.setDoc(ref,value)),
    });
    await Promise.all(writes);
    return result;
  },
  getDocs: vi.fn(), deleteDoc: vi.fn(), writeBatch: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: h.user, loading: false }) }));
vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    plans: h.plans, plansLoading: false, plansResolution: "success",
    workouts: NONE, workoutsLoading: false, workoutsResolution: "success",
    overrides: NO_OVERRIDES, overridesResolution: "success",
    maxHr: 185, restingHr: 60, races: NONE, racesResolution: "success",
    refreshPlans: h.refreshPlans, patchPlan: h.patchPlan, patchOverrides: vi.fn(),
  }),
}));
const NONE: never[] = [];
const NO_OVERRIDES = {};
vi.mock("@/hooks/useGoals", () => ({ useGoals: () => ({ goals: [], loading: false, refresh: vi.fn() }) }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/PlanExportModal", () => ({ PlanExportModal: () => null }));
vi.mock("@/components/CalendarView", () => ({ CalendarView: () => null }));
vi.mock("@/components/GoalsTab", () => ({ GoalsTab: () => null }));

import PlansPage from "../page";
import { PlanDraftProvider } from "@/contexts/PlanDraftContext";
import { SAVE_UNCONFIRMED } from "@/hooks/useSaveWithFeedback";

const base = {
  id: "p1", name: "Loaded name", startDate: "2026-09-07", status: "active" as const, isActive: true,
  createdAt: "2026-09-01T00:00:00.000Z", updatedAt: "2026-09-01T00:00:00.000Z",
};
const running: RunningPlan = {
  ...base, planType: "running",
  weeks: [{ weekNumber: 1, entries: [{ id: "e1", weekIndex: 0, weekday: 1, dayOfWeek: 0, runType: "outdoor", distanceMiles: 3 }] }],
};
const workout: WorkoutPlan = {
  ...base, planType: "workout",
  weeks: [{ weekNumber: 1, entries: [{ id: "s1", weekIndex: 0, weekday: 1, dayOfWeek: 0, type: "workout", category: "strength", label: "Upper body", exercises: [] }] }],
};
const PATH = "users/u1/plans/p1";

let root: Root;
let container: HTMLDivElement;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function mount(plan: Plan) {
  h.plans = [plan];
  if (!h.store.has(PATH)) h.store.set(PATH, structuredClone(plan) as unknown as Record<string, unknown>);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(
    <PlanDraftProvider plans={[plan]} resolved><PlansPage /></PlanDraftProvider>,
  ));
  await flush();
}
const button = (text: string) => Array.from(container.querySelectorAll("button"))
  .find(candidate => candidate.textContent?.trim() === text);
async function click(text: string) {
  const target = button(text);
  expect(target, text).toBeTruthy();
  await act(async () => { target!.click(); });
  await flush();
}

beforeEach(() => {
  h.store.clear();
  h.setDoc.mockReset().mockImplementation(async ({ path }: { path: string }, data: Record<string, unknown>) => {
    h.store.set(path, data);
  });
  h.patchPlan.mockReset();
  h.refreshPlans.mockClear();
});
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.restoreAllMocks(); });

describe.each([
  { type: "running", plan: running as Plan },
  { type: "workout", plan: workout as Plan },
])("Complete Plan outside edit mode ($type plan)", ({ plan }) => {
  it("is offered without Edit and writes nothing until confirmed", async () => {
    await mount(plan);
    expect(button("Done")).toBeUndefined();
    await click("Complete Plan");
    expect(container.textContent).toContain("Mark plan as completed?");
    expect(container.textContent).toContain("This moves the plan to Completed and clears its active status. You can Reopen it later.");
    await click("Cancel");
    expect(h.setDoc).not.toHaveBeenCalled();
    expect(h.patchPlan).not.toHaveBeenCalled();
  });

  it("is hidden for a completed plan", async () => {
    await mount({ ...plan, status: "completed", isActive: false });
    expect(button("Edit")).toBeTruthy();
    expect(button("Complete Plan")).toBeUndefined();
  });

  it("completes the latest stored plan, keeping changes made after the page loaded", async () => {
    const newer = structuredClone(plan);
    newer.name = "Renamed on another device";
    newer.weeks.push({ weekNumber: 2, entries: [] });
    h.store.set(PATH, newer as unknown as Record<string, unknown>);
    await mount(plan);
    await click("Complete Plan");
    await click("Mark Completed");

    expect(h.setDoc).toHaveBeenCalledOnce();
    const written = h.setDoc.mock.calls[0][1];
    expect(written).toMatchObject({ name: "Renamed on another device", status: "completed", isActive: false });
    expect(written.weeks).toHaveLength(2);
    expect(written.completedAt).toEqual(expect.any(String));
    expect(h.patchPlan).toHaveBeenCalledWith(expect.objectContaining({ name: "Renamed on another device", status: "completed" }), plan);
  });

  it("does not recreate a plan that was deleted in the meantime", async () => {
    await mount(plan);
    h.store.delete(PATH);
    await click("Complete Plan");
    await click("Mark Completed");

    expect(h.setDoc).not.toHaveBeenCalled();
    expect(h.store.has(PATH)).toBe(false);
    expect(h.patchPlan).not.toHaveBeenCalled();
    expect(h.refreshPlans).toHaveBeenCalledWith({ afterMutation: true });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('"Loaded name" no longer exists, so it was not completed.');
  });

  it("is disabled while saving, reports an unconfirmed save and allows a retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: (error: Error) => void;
    h.setDoc.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await mount(plan);
    await click("Complete Plan");
    await click("Mark Completed");
    expect(button("Completing…")?.disabled).toBe(true);
    expect(button("Edit")?.disabled).toBe(true);

    await act(async () => fail(new Error("unavailable")));
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(SAVE_UNCONFIRMED);
    expect(container.textContent).not.toMatch(/nothing was saved/i);
    expect(h.patchPlan).not.toHaveBeenCalled();

    await click("Complete Plan");
    await click("Mark Completed");
    expect(h.setDoc).toHaveBeenCalledTimes(2);
    expect(h.patchPlan).toHaveBeenCalledWith(expect.objectContaining({ status: "completed" }), plan);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("Complete Plan and the pending-save guard", () => {
  it("waits for an earlier view-mode save of the same plan", async () => {
    let finish!: () => void;
    h.setDoc.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await mount(workout);
    await click("✓ Mark Complete");
    expect(button("Complete Plan")?.disabled).toBe(true);
    await act(async () => finish());
    await flush();
    expect(button("Complete Plan")?.disabled).toBe(false);
  });
});
