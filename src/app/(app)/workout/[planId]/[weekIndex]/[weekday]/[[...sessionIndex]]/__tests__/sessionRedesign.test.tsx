/** TW-03B-08: phone-friendly follow-along session hierarchy and controls. */
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WorkoutPlan } from "@/types/plan";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ fetchPlan: vi.fn(), updatePlan: vi.fn(), refreshPlans: vi.fn(), back: vi.fn() }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ planId: "p1", weekIndex: "0", weekday: "2" }),
  useRouter: () => ({ back: h.back }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "u1" } }) }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({ refreshPlans: h.refreshPlans }) }));
vi.mock("@/services/plans", () => ({ fetchPlan: h.fetchPlan, updatePlan: h.updatePlan,
  mutatePlanInTransaction: async (uid: string, id: string, mutate: (latest: WorkoutPlan) => WorkoutPlan | null) => {
    const latest = await h.fetchPlan(uid, id);
    if (!latest) return { status: "missing" };
    const plan = mutate(latest);
    if (!plan) return { status: "rejected" };
    if (plan !== latest) await h.updatePlan(uid, plan);
    return { status: "saved", plan };
  } }));
import WorkoutDetailPage from "../page";

const plan: WorkoutPlan = {
  id: "p1", name: "Strength & mobility", planType: "workout", startDate: "2026-12-21",
  status: "active", isActive: true, createdAt: "", updatedAt: "",
  weeks: [{ weekNumber: 1, entries: [{ id: "e1", weekIndex: 0, weekday: 2, dayOfWeek: 1, type: "workout",
    label: "Lower body", completed: false, exercises: [
      { id: "s1", kind: "section", title: "Main" },
      { id: "x1", kind: "exercise", name: "Goblet squat", sets: 2, reps: 10, weight_lbs: 35 },
      { id: "x2", kind: "exercise", name: "Split squat", sets: 1, reps: 8, weight_lbs: 0 },
    ] }] }],
};
let root: Root;
let container: HTMLDivElement;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
function button(text: string) {
  const match = Array.from(container.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === text);
  expect(match, `button "${text}"`).toBeTruthy();
  return match as HTMLButtonElement;
}
async function click(element: HTMLElement) { await act(async () => { element.click(); }); await flush(); }
async function mount() {
  h.fetchPlan.mockResolvedValue(plan);
  container = document.createElement("div"); document.body.appendChild(container);
  await act(async () => { root = createRoot(container); root.render(<WorkoutDetailPage />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.clearAllMocks(); });

describe("workout session redesign", () => {
  it("shows the planned exercises with a consistent session date before starting", async () => {
    await mount();
    expect(container.textContent).toContain("Tuesday, Dec 22, 2026 · Week 1");
    const planned = container.querySelector('section[aria-labelledby="planned-exercises"]');
    expect(planned?.textContent).toContain("Planned exercises");
    expect(planned?.textContent).toContain("set entries are not saved");
    expect(planned?.textContent).toContain("2 × 10 @ 35 lbs");
    expect(h.updatePlan).not.toHaveBeenCalled();
  });

  it("keeps prescription and actual entry distinct and exits without writing", async () => {
    await mount();
    await click(button("Start Workout"));
    expect(container.textContent).toContain("Prescribed: 2 sets × 10 reps @ 35 lbs");
    expect(container.textContent).toContain("Actual sets");
    expect(container.textContent).toContain("never filled in from Garmin or Apple recordings");
    expect(container.textContent).toContain("Exercise 1 of 2");
    expect(container.textContent).toContain("Tuesday, Dec 22, 2026");
    const reps = container.querySelector<HTMLInputElement>('input[aria-label="Set 1 reps"]')!;
    expect(reps.value).toBe("10");
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Set 1 complete"]')!);
    expect(container.querySelector('button[aria-label="Set 1 complete"]')?.getAttribute("aria-pressed")).toBe("true");
    await click(button("Next"));
    expect(container.textContent).toContain("Exercise 2 of 2");
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Exit follow-along"]')!);
    expect(button("Start Workout")).toBeTruthy();
    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(h.back).not.toHaveBeenCalled();
  });

  it("finishes the session with a single write after the last exercise", async () => {
    h.updatePlan.mockResolvedValue(undefined);
    h.refreshPlans.mockResolvedValue(undefined);
    await mount();
    await click(button("Start Workout"));
    await click(button("Next"));
    await click(button("Finish Workout"));
    expect(h.updatePlan).toHaveBeenCalledTimes(1);
    const saved = (h.updatePlan.mock.calls[0][1] as WorkoutPlan).weeks[0].entries[0];
    expect(saved.completed).toBe(true);
    // Set entries never enter the plan document.
    expect(JSON.stringify(saved)).not.toContain("\"done\"");
  });
});
