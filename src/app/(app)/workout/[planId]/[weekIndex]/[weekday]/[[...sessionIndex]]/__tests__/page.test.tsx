import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WorkoutPlan } from "@/types/plan";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ fetchPlan: vi.fn(), updatePlan: vi.fn(), refreshPlans: vi.fn(), back: vi.fn(), search: "" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ planId: "p1", weekIndex: "0", weekday: "1" }), useRouter: () => ({ back: h.back }), useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "u1" } }) }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({ refreshPlans: h.refreshPlans }) }));
vi.mock("@/services/plans", () => ({ fetchPlan: h.fetchPlan, updatePlan: h.updatePlan }));
import WorkoutDetailPage from "../page";

const plan: WorkoutPlan = {
  id: "p1", name: "Plan", planType: "workout", startDate: "2026-09-21",
  status: "active", isActive: true, createdAt: "", updatedAt: "",
  weeks: [{ weekNumber: 1, entries: [{ id: "e1", weekIndex: 0, weekday: 1,
    dayOfWeek: 0, type: "workout", label: "Strength", completed: false,
    matchedWorkoutId: "old-auto-match", exercises: [{ id: "exercise", kind: "exercise",
      name: "Squat", sets: 1, reps: 5, weight_lbs: 0 }],
  }] }],
};
let root: Root;
let container: HTMLDivElement;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function click(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === text);
  expect(button).toBeTruthy();
  await act(async () => { button!.click(); });
}
afterEach(() => {
  act(() => root?.unmount()); container?.remove();
  vi.clearAllMocks();
  h.search = "";
});

async function mount() {
  container = document.createElement("div"); document.body.appendChild(container);
  await act(async () => { root = createRoot(container); root.render(<WorkoutDetailPage />); });
  await flush();
}

describe("Workout session manual Finish", () => {
  it("clears old automatic match evidence while preserving completion and timestamp", async () => {
    h.fetchPlan.mockResolvedValue(plan);
    h.updatePlan.mockResolvedValue(undefined);
    h.refreshPlans.mockResolvedValue(undefined);
    h.updatePlan.mockClear();
    await mount();
    await click("Start Workout");
    await click("Finish Workout");
    expect(h.updatePlan).toHaveBeenCalledTimes(1);
    const saved = (h.updatePlan.mock.calls[0][1] as WorkoutPlan).weeks[0].entries[0];
    expect(saved.completed).toBe(true);
    expect(new Date(saved.completedAt!).getTime()).toBeGreaterThan(0);
    expect(saved.matchedWorkoutId).toBeUndefined();
    expect(h.refreshPlans).toHaveBeenCalled();
  });
});

describe("Calendar workout session links", () => {
  it("uses the canonical entry ID on a multi-session day even when its position changed", async () => {
    const second = { ...plan.weeks[0].entries[0], id: "second", label: "Evening Pilates", duration_mins: 25, exercises: [] };
    h.fetchPlan.mockResolvedValue({ ...plan, weeks: [{ weekNumber: 1, entries: [...plan.weeks[0].entries, second] }] });
    h.search = "entry=second";
    await mount();
    expect(container.querySelector("h1")?.textContent).toContain("Evening Pilates");
    expect(h.updatePlan).not.toHaveBeenCalled();
  });

  it("does not open a different session when the linked entry was removed", async () => {
    h.fetchPlan.mockResolvedValue(plan);
    h.search = "entry=deleted";
    await mount();
    expect(container.textContent).not.toContain("Squat");
    expect(container.textContent).not.toContain("Start Workout");
    expect(h.updatePlan).not.toHaveBeenCalled();
  });

  it("discloses local-only set entries and keeps follow-along open on a save failure", async () => {
    h.fetchPlan.mockResolvedValue(plan);
    h.updatePlan.mockRejectedValueOnce(new Error("synthetic save failure"));
    await mount();
    await click("Start Workout");
    expect(container.textContent).toContain("Prescribed: 1 sets × 5 reps");
    expect(container.textContent).toContain("Set entries are for this follow-along session only.");
    await click("Finish Workout");
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Try again.");
    expect(container.querySelector('[aria-label="Set 1 reps"]')).not.toBeNull();
    expect(h.back).not.toHaveBeenCalled();
  });
});

describe("Active workout exercise index", () => {
  it("switches the shared current step from the index and retains in-memory edits across navigation", async () => {
    const entry = plan.weeks[0].entries[0];
    const row = { id: "row", kind: "exercise" as const, name: "Dumbbell row", sets: 1, reps: 8, weight_lbs: 25 };
    h.fetchPlan.mockResolvedValue({ ...plan, weeks: [{ weekNumber: 1, entries: [
      { ...entry, exercises: [...entry.exercises!, row] },
    ] }] });
    await mount();
    await click("Start Workout");
    const index = container.querySelector('[aria-label="Exercise index"]')!;
    const disclosure = index.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    const [squat, dumbbellRow] = [...index.querySelectorAll<HTMLButtonElement>("li button")];
    expect(squat.getAttribute("aria-current")).toBe("step");
    const complete = container.querySelector<HTMLButtonElement>('button[aria-label="Set 1 complete"]')!;
    await act(async () => complete.click());
    dumbbellRow.focus();
    await act(async () => dumbbellRow.click());
    expect(document.activeElement).toBe(dumbbellRow);
    expect(dumbbellRow.getAttribute("aria-current")).toBe("step");
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Set 1 reps"]')?.value).toBe("8");
    await click("Previous");
    expect(squat.getAttribute("aria-current")).toBe("step");
    expect(container.querySelector('button[aria-label="Set 1 complete"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(squat.textContent).toContain("1/1");
    await click("Next");
    expect(dumbbellRow.getAttribute("aria-current")).toBe("step");
    expect(h.updatePlan).not.toHaveBeenCalled();
  });
});
