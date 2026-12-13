import React, { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningShoe, RuleShoeAssignments } from "@/types/shoe";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  uid: "A", epoch: 1, currentEpoch: 1, current: (epoch: number): boolean => h.currentEpoch === epoch,
  overrides: {}, plans: [],
  workouts: [] as HealthWorkout[], shoes: [] as RunningShoe[], persisted: {} as Record<string, string | null>,
  save: vi.fn(), subscribe: vi.fn(), refresh: vi.fn(), autoSave: vi.fn(), change: vi.fn(),
  automatic: {} as RuleShoeAssignments,
  publish: () => {},

}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: h.uid }, sessionEpoch: h.epoch, isSessionCurrent: h.current }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ push: vi.fn() }), usePathname: () => "/runs" }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  workouts: h.workouts, overrides: h.overrides, plans: h.plans, maxHr: 185, restingHr: 60,
  workoutsLoading: false, workoutsHistoryComplete: true, workoutsResolution: "success", overridesResolution: "success", settingsResolution: "success", userSettings: null,
  patchTrainingLoad: vi.fn(), patchOverrides: vi.fn(), refreshWorkouts: h.refresh,
}) }));
vi.mock("@/hooks/useEnrichTrainingLoads", () => ({ useEnrichTrainingLoads: vi.fn() }));
vi.mock("@/utils/routeCache", () => ({ prefetchRoutes: vi.fn() }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("@/services/shoes", () => ({
  subscribeShoes: h.subscribe, persistNewShoeAssignments: h.autoSave, changeShoeRule: h.change, saveShoeRule: vi.fn(),
  saveManualAssignments: h.save, createShoe: vi.fn(), updateShoe: vi.fn(), deleteShoe: vi.fn(),
}));
import { ShoeDataProvider } from "@/contexts/ShoeDataContext";
import RunsPage from "../../runs/page";
import ShoesPage from "../page";

let container: HTMLDivElement;
let root: Root;
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(res => { resolve = res; }); return { promise, resolve };
}
async function render(surface: "runs" | "shoes", strict = false) {
  const page = <ShoeDataProvider key={`${h.uid}:${h.epoch}`} uid={h.uid} active>
    {surface === "runs" ? <RunsPage /> : <ShoesPage />}
  </ShoeDataProvider>;
  await act(async () => root.render(strict ? <StrictMode>{page}</StrictMode> : page));
}
async function click(text: string, scope: Element = container) {
  const b = Array.from(scope.querySelectorAll("button")).find(b => b.textContent?.trim() === text);
  expect(b, text).toBeTruthy(); await act(async () => b!.click());
}
function runShoe() { return container.querySelector('[data-shoe-dropdown] > button')?.textContent?.trim(); }
function shoeCard(name: string) { return Array.from(container.querySelectorAll("h3")).find(h => h.textContent === name)!.closest("div.bg-card")!; }
function cardText(name: string) { return shoeCard(name).textContent!; }
async function rederive(surface: "runs" | "shoes") {
  h.workouts = h.workouts.map(w => ({ ...w })); await render(surface);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 9, 5, 12));
  h.uid = "A"; h.epoch = h.currentEpoch = 1;
  h.workouts = [{ workoutId: "run", isRunLike: true, hasRoute: false, activityType: "HKWorkoutActivityTypeRunning", displayType: "Outdoor Run", startDate: new Date(2026, 9, 5, 8), distanceMiles: 3, durationSeconds: 1800, avgPaceSecPerMile: 600, avgHeartRate: 140 } as HealthWorkout];
  h.shoes = ["A", "B"].map(id => ({ id, name: `Shoe ${id}`, brand: "", model: "", startMileageOffset: 0, isRetired: false, addedAt: "2026-01-01" }));
  h.persisted = { run: "A" };
  h.automatic = {};
  h.subscribe.mockReset().mockImplementation((_uid, onShoes, onAssignments) => {
    h.publish = () => {
      onShoes([...h.shoes]);
      onAssignments({ manual: { ...h.persisted }, automatic: { assignments: { ...h.automatic } } });
    };
    h.publish();
    return vi.fn();
  });
  h.save.mockReset().mockImplementation(async (_uid, patch) => {
    Object.assign(h.persisted, patch);
    h.publish();
  });
  h.autoSave.mockReset().mockResolvedValue({ count: 0, conflicts: [] });
  h.change.mockReset().mockResolvedValue({ count: 0, conflicts: [] });
  h.refresh.mockReset().mockResolvedValue(undefined);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("persisted shoe assignment publication", () => {
  it("Runs keeps Shoe B canonical across six workout re-derivations", async () => {
    await render("runs"); expect(runShoe()).toBe("Shoe A");
    await click("Shoe A"); await click("Shoe B");
    expect(h.persisted.run).toBe("B"); expect(runShoe()).toBe("Shoe B");
    for (let i = 0; i < 6; i++) await rederive("runs");
    expect(runShoe()).toBe("Shoe B"); expect(h.subscribe).toHaveBeenCalledOnce();
  });

  it("Runs publishes only after persistence succeeds", async () => {
    const save = deferred(); h.save.mockImplementation(async (_uid, patch) => {
      await save.promise;
      Object.assign(h.persisted, patch);
      h.publish();
    });
    await render("runs"); await click("Shoe A"); await click("Shoe B");
    expect(runShoe()).toBe("Shoe A"); await rederive("runs"); expect(runShoe()).toBe("Shoe A");
    await act(async () => save.resolve()); expect(runShoe()).toBe("Shoe B");
  });

  it("Runs preserves explicit removal against an auto-rule after refresh", async () => {
    h.shoes[0].autoAssignRules = [{ id: "rule", shoeId: "A", isEnabled: true, scope: "any" }];
    await render("runs"); await click("Shoe A"); await click("Unassigned");
    expect(h.persisted.run).toBeNull(); await rederive("runs"); expect(runShoe()).toBe("— assign");
  });

  it("Runs keeps the persisted assignment on failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); h.save.mockRejectedValue(new Error("offline"));
    await render("runs"); await click("Shoe A"); await click("Shoe B");
    expect(h.persisted.run).toBe("A"); expect(runShoe()).toBe("Shoe A"); await rederive("runs"); expect(runShoe()).toBe("Shoe A");
  });

  it("Shoes removal updates the canonical source and stays removed", async () => {
    await render("shoes"); await click("Manage Runs →", shoeCard("Shoe A"));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remove assignment"]')!.click());
    expect(h.persisted.run).toBeNull(); await rederive("shoes");
    expect(container.querySelector('[aria-label="Remove assignment"]')).toBeNull(); expect(cardText("Shoe A")).toContain("0.0");
  });

  it("Shoes failed removal retains the prior persisted assignment", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); h.save.mockRejectedValue(new Error("offline"));
    await render("shoes"); await click("Manage Runs →", shoeCard("Shoe A"));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remove assignment"]')!.click());
    expect(h.persisted.run).toBe("A"); await rederive("shoes"); expect(container.querySelector('[aria-label="Remove assignment"]')).toBeTruthy();
  });

  it("counts automatic mileage only after the persisted assignment is published", async () => {
    h.persisted = {};
    h.shoes[1].autoAssignRules = [{ id: "rule", shoeId: "B", isEnabled: true, scope: "any" }];
    const pending = deferred();
    h.autoSave.mockImplementation(async () => {
      await pending.promise;
      h.automatic = { run: { shoeId: "B", ruleId: "rule" } };
      h.publish();
    });
    await render("shoes");
    expect(h.autoSave).toHaveBeenCalled();
    expect(cardText("Shoe B")).toContain("0.0 mi");
    await act(async () => pending.resolve());
    expect(cardText("Shoe B")).toContain("3.0 mi");
    await render("runs");
    expect(runShoe()).toBe("Shoe B");
    await act(async () => root.render(null));
    await render("shoes");
    expect(cardText("Shoe B")).toContain("3.0 mi");
  });

  it("displays a saved retired shoe in Runs while offering active shoes for reassignment", async () => {
    h.shoes[1].isRetired = true;
    h.persisted = {};
    h.automatic = { run: { shoeId: "B", ruleId: "old-rule" } };
    await render("runs");
    expect(runShoe()).toBe("Shoe B");
    await click("Shoe B");
    const choices = container.querySelector('[data-shoe-dropdown] > div')!;
    expect(choices.textContent).toContain("Shoe A");
    expect(choices.textContent).not.toContain("Shoe B");
    await click("Unassigned", choices);
    expect(runShoe()).toBe("— assign");
  });

  it.each([{ label: "Keep existing assignments", expected: "keep" },
    { label: "Remove existing rule-based assignments", expected: "remove" }])(
    "asks before disabling and submits $expected only on confirmation", async ({ label, expected }) => {
      h.persisted = {};
      h.automatic = { run: { shoeId: "B", ruleId: "rule" } };
      h.shoes[1].autoAssignRules = [{ id: "rule", shoeId: "B", isEnabled: true, scope: "any" }];
      await render("shoes");
      const toggle = () => container.querySelector<HTMLButtonElement>('[aria-label="Disable rule"]')!.click();
      await act(async () => toggle());
      const modal = container.querySelector('[role="dialog"]')!;
      expect(modal.textContent).toContain("1 activity assigned by this rule · 3.0 mi");
      expect(modal.querySelector<HTMLInputElement>('input[type="radio"]')?.checked).toBe(true);
      expect(h.change).not.toHaveBeenCalled();
      await click("Cancel", modal);
      expect(h.change).not.toHaveBeenCalled();
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => toggle());
      const open = container.querySelector('[role="dialog"]')!;
      const option = [...open.querySelectorAll("label")].find(node => node.textContent?.includes(label))!;
      await act(async () => option.querySelector("input")!.click());
      await click("Disable Rule", open);
      expect(h.change).toHaveBeenCalledWith("A", { shoeId: "B", ruleId: "rule" }, expected);
    },
  );

  it.each(["future", "retroactive"])("offers %s reactivation", async (mode) => {
    h.shoes[1].autoAssignRules = [{ id: "rule", shoeId: "B", isEnabled: false, scope: "any" }];
    await render("shoes");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Enable rule"]')!.click());
    const modal = container.querySelector('[role="dialog"]')!;
    const choices = modal.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(choices[0].checked).toBe(true);
    if (mode === "retroactive") await act(async () => choices[1].click());
    await click("Enable Rule", modal);
    expect(h.change).toHaveBeenCalledWith("A", { shoeId: "B", ruleId: "rule" }, mode);
  });

  it("a persisted Runs change is consistent on subsequent Shoes and Runs mounts", async () => {
    await render("runs"); await click("Shoe A"); await click("Shoe B");
    await render("shoes"); expect(cardText("Shoe A")).toContain("0.0"); expect(cardText("Shoe B")).toContain("3.0");
    await render("runs"); expect(runShoe()).toBe("Shoe B");
  });

  it.each(["uid", "same-uid epoch", "unmount"])("retired Runs writes cannot publish after %s", async kind => {
    const save = deferred(); h.save.mockReturnValue(save.promise);
    await render("runs"); await click("Shoe A"); await click("Shoe B");
    if (kind === "unmount") { await act(async () => root.render(null)); await render("runs"); }
    else { h.currentEpoch = h.epoch = 2; if (kind === "uid") h.uid = "B"; await render("runs"); }
    await act(async () => save.resolve()); await rederive("runs"); expect(runShoe()).toBe("Shoe A");
  });

  it.each(["uid", "same-uid epoch", "unmount"])("retired Shoes removals cannot publish after %s", async kind => {
    const save = deferred(); h.save.mockReturnValue(save.promise);
    await render("shoes"); await click("Manage Runs →", shoeCard("Shoe A"));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remove assignment"]')!.click());
    if (kind === "unmount") { await act(async () => root.render(null)); await render("shoes"); }
    else { h.currentEpoch = h.epoch = 2; if (kind === "uid") h.uid = "B"; await render("shoes"); }
    await act(async () => save.resolve()); await rederive("shoes"); expect(cardText("Shoe A")).toContain("3.0");
  });

  it("Runs Strict Mode saves remain canonical", async () => {
    await render("runs", true); await click("Shoe A"); await click("Shoe B");
    await rederive("runs"); expect(runShoe()).toBe("Shoe B");
  });
});
