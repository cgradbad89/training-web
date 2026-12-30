import React, { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningShoe, RuleShoeAssignments } from "@/types/shoe";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  uid: "A", epoch: 1, currentEpoch: 1, current: (epoch: number): boolean => h.currentEpoch === epoch,
  overrides: {}, plans: [], overridesResolution: "success" as "loading" | "success",
  workouts: [] as HealthWorkout[], shoes: [] as RunningShoe[], persisted: {} as Record<string, string | null>,
  save: vi.fn(), subscribe: vi.fn(), refresh: vi.fn(), autoSave: vi.fn(), change: vi.fn(),
  archive: vi.fn(), complete: true, withdrawn: new Set<string>(),
  automatic: {} as RuleShoeAssignments,
  publish: () => {},

}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: h.uid }, sessionEpoch: h.epoch, isSessionCurrent: h.current }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ push: vi.fn() }), usePathname: () => "/runs" }));
vi.mock("next/link", () => ({
  default: ({ href, onNavigate, children, className, "data-activity-return": returnKey }: {
    href: string; onNavigate?: () => void; children: React.ReactNode; className?: string; "data-activity-return"?: string;
  }) => (
    <a href={href} className={className} data-activity-return={returnKey} onClick={(event) => {
      event.preventDefault();
      onNavigate?.();
      window.history.pushState(null, "", href);
    }}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  workouts: h.workouts, overrides: h.overrides, plans: h.plans, maxHr: 185, restingHr: 60,
  workoutsLoading: false, workoutsHistoryComplete: h.complete, withdrawnWorkoutIds: h.withdrawn, workoutsResolution: "success", overridesResolution: h.overridesResolution, settingsResolution: "success", userSettings: null,
  patchTrainingLoad: vi.fn(), patchOverrides: vi.fn(), refreshWorkouts: h.refresh,
}) }));
vi.mock("@/hooks/useEnrichTrainingLoads", () => ({ useEnrichTrainingLoads: vi.fn() }));
vi.mock("@/utils/routeCache", () => ({ prefetchRoutes: vi.fn() }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("@/services/healthWorkouts", () => ({ fetchHealthWorkouts: h.archive }));
vi.mock("@/services/shoes", () => ({
  subscribeShoes: h.subscribe, persistNewShoeAssignments: h.autoSave, changeShoeRule: h.change, saveShoeRule: vi.fn(),
  saveManualAssignments: h.save, createShoe: vi.fn(), updateShoe: vi.fn(), deleteShoe: vi.fn(),
}));
import { ShoeDataProvider } from "@/contexts/ShoeDataContext";
import RunsPage from "../../runs/page";
import ShoesPage from "../page";

let container: HTMLElement;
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
  window.history.replaceState(null, "", "/");
  h.overridesResolution = "success";
  h.complete = true; h.withdrawn = new Set(); h.archive.mockReset();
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
  container = document.createElement("main");
  container.className = "overflow-y-auto";
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("persisted shoe assignment publication", () => {
  it.each([undefined, NaN, -1, Infinity])("withholds invalid mileage for offset %s", async (startMileageOffset) => {
    h.shoes[0] = { ...h.shoes[0], startMileageOffset: startMileageOffset as number, retirementMileageTarget: 400 };
    await render("shoes");
    expect(cardText("Shoe A")).toContain("Mileage unavailable");
    expect(container.textContent).not.toMatch(/NaN|Infinity|mi left/);
  });

  it("keeps measured zero, offsets and an unset limit distinct from progress", async () => {
    h.shoes[0] = { ...h.shoes[0], startMileageOffset: 5, retirementMileageTarget: 400 };
    await render("shoes");
    expect(cardText("Shoe A")).toContain("8.0 mi");
    expect(shoeCard("Shoe A").querySelector('[style*="width: 2%"]')).toBeTruthy();
    expect(cardText("Shoe B")).toContain("0.0 miNo limit");
    expect(shoeCard("Shoe B").querySelector('[style*="width: 60%"]')).toBeNull();
  });

  it("keeps shoe lifetime and replacement independent of usage year and preserves explicit no-shoe history", async () => {
    window.history.replaceState(null, "", "/shoes");
    h.shoes[0] = { ...h.shoes[0], startMileageOffset: 10, retirementMileageTarget: 200 };
    h.shoes[1] = { ...h.shoes[1], isRetired: true };
    const fixture = h.workouts[0];
    const on = (day: number) => new Date(2026, 8, day, 8);
    h.workouts = [
      { ...fixture, workoutId: "one", sourceName: "Apple Watch", distanceMiles: 3 },
      { ...fixture, workoutId: "boundary", sourceName: "Apple Watch", startDate: on(8), distanceMiles: 4 },
      { ...fixture, workoutId: "outside", sourceName: "Apple Watch", startDate: on(7), distanceMiles: 50 },
      { ...fixture, workoutId: "old", sourceName: "Apple Watch", startDate: new Date(2025, 6, 2), distanceMiles: 7 },
      { ...fixture, workoutId: "null", entrySource: "manual", startDate: on(10), distanceMiles: 2 },
      { ...fixture, workoutId: "retired", sourceName: "Apple Watch", startDate: on(12), distanceMiles: 1 },
      { ...fixture, workoutId: "unknown", sourceName: "Apple Watch", distanceMiles: 0, startDate: on(11) },
      { ...fixture, workoutId: "future", distanceMiles: 20, startDate: new Date(2026, 9, 6) },
    ];
    h.persisted = { one: "A", boundary: "A", outside: "A", old: "A", null: null, retired: "B" };
    await render("shoes");
    const rotation = container.querySelector('[aria-label="Shoe rotation"]')!;
    expect(rotation.textContent).toContain("2026-09-08 through 2026-10-05");
    expect(rotation.textContent).toContain("Share of 8.0 assigned mi");
    expect(rotation.textContent).toContain("Shoe A7.0 mi · 88%");
    expect(rotation.textContent).toContain("Unassigned · 2.0 mi of 10.0 mi");
    const initial = cardText("Shoe A");
    expect(initial).toContain("74.0 mi");
    expect(initial).toContain("2026 usage · 57.0 mi · 3 runs");

    const year = container.querySelector<HTMLSelectElement>("select")!;
    await act(async () => { year.value = "2025"; year.dispatchEvent(new Event("change", { bubbles: true })); });
    const current = cardText("Shoe A");
    expect(current).toContain("74.0 mi");
    expect(current).toContain("2025 usage · 7.0 mi · 1 run");
    const projection = (text: string) => text.match(/~\d+ mi left · ~[^]+?at current pace/)?.[0];
    expect(projection(initial)).toBeTruthy();
    expect(projection(current)).toBe(projection(initial));
    const historyButton = shoeCard("Shoe A").querySelector<HTMLButtonElement>('button[aria-label="Usage history for Shoe A"]')!;
    await act(async () => historyButton.click());
    const origin = shoeCard("Shoe A").querySelector<HTMLAnchorElement>('a[href="/runs/old"]');
    expect(origin?.textContent).toContain("Apple Watch");
    expect(shoeCard("Shoe A").querySelector('a[href="/runs/one"]')).toBeNull();
    await act(async () => origin!.click());
    expect(window.location.pathname).toBe("/runs/old");
    await act(async () => root.render(<div>Run detail</div>));
    window.history.back();
    await render("shoes");
    expect(window.location.pathname).toBe("/shoes");
    const returnedYear = container.querySelector<HTMLSelectElement>("select")!;
    expect(returnedYear.value).toBe("2025");
    expect(document.activeElement).toBe(shoeCard("Shoe A").querySelector('a[href="/runs/old"]'));

    await act(async () => { returnedYear.value = "2026"; returnedYear.dispatchEvent(new Event("change", { bubbles: true })); });
    await click("Unassigned runs in 2026 · 2");
    const unassigned = container.querySelector('[aria-label="Unassigned shoe history"]')!;
    expect(unassigned.querySelector('a[href="/runs/null"]')?.textContent).toContain("Manual Entry · No shoe selected");
    const source = unassigned.querySelector<HTMLSelectElement>("select")!;
    await act(async () => { source.value = "Manual Entry"; source.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(unassigned.querySelector('a[href="/runs/future"]')).toBeNull();
    expect(unassigned.querySelector('a[href="/runs/unknown"]')).toBeNull();
    expect(unassigned.querySelector('a[href="/runs/null"]')).toBeTruthy();
    await click("Retired");
    expect(container.querySelector('[data-shoe-id="A"]')).toBeNull();
    expect(container.querySelector('[data-shoe-id="B"]')).toBeTruthy();
    expect(h.save).not.toHaveBeenCalled();
    expect(h.persisted.null).toBeNull();
  });

  it("restores the source-filtered shoe row and both scroll positions after a delayed Back", async () => {
    window.history.replaceState(null, "", "/shoes");
    const fixture = h.workouts[0];
    h.workouts = Array.from({ length: 40 }, (_, index) => ({
      ...fixture, workoutId: `long-${index}`, startDate: new Date(2026, 9, 5 - index, 8),
      sourceName: index % 4 === 0 ? "Synthetic import" : "Apple Watch",
    }));
    h.persisted = Object.fromEntries(h.workouts.map((run) => [run.workoutId, "A"]));
    await render("shoes");
    const card = () => shoeCard("Shoe A");
    await act(async () => card().querySelector<HTMLButtonElement>('button[aria-label="Usage history for Shoe A"]')!.click());
    const selectSource = card().querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      selectSource.value = "Apple Watch";
      selectSource.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const row = () => card().querySelector<HTMLAnchorElement>('a[href="/runs/long-25"]')!;
    const panel = () => card().querySelector<HTMLElement>("[data-activity-report-scroll]")!;
    container.scrollTop = 360;
    panel().scrollTop = 480;
    await act(async () => row().click());
    expect(window.location.pathname).toBe("/runs/long-25");

    await act(async () => root.render(<div>Run detail</div>));
    container.scrollTop = 0;
    h.overridesResolution = "loading";
    window.history.back();
    await render("shoes");
    expect(card().querySelector("[data-activity-report-scroll]")).toBeNull();
    expect(container.scrollTop).toBe(0);

    const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
      // Happy DOM does not lay out rows. Verify the inset at the reveal boundary using 32px fixture rows.
      const list = this.closest<HTMLElement>("[data-activity-report-scroll]")!;
      const rows = [...list.querySelectorAll("[data-activity-return]")];
      const offset = rows.indexOf(this) * 32 - list.scrollTop;
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset + 32).toBeLessThanOrEqual(240);
      expect(container.scrollTop).toBe(360);
    });
    h.overridesResolution = "success";
    await render("shoes");
    expect(card().querySelector<HTMLSelectElement>("select")?.value).toBe("Apple Watch");
    expect(panel().scrollTop).toBe(480);
    expect(container.scrollTop).toBe(360);
    expect(document.activeElement).toBe(row());
    expect(reveal.mock.contexts).toContain(row());
    expect(h.save).not.toHaveBeenCalled();
  });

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

describe("shoe assignment save feedback", () => {
  const UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);
  const dropdown = () => container.querySelector("[data-shoe-dropdown] > div");
  const chosen = () => dropdown()?.querySelector('[aria-current="true"]')?.textContent;
  const panelRemove = () => container.querySelector<HTMLButtonElement>('[aria-label="Remove assignment"]');
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("Runs keeps the dropdown open with the error and the chosen shoe, and saves on retry", async () => {
    h.save.mockRejectedValueOnce(new Error("offline"));
    await render("runs"); await click("Shoe A"); await click("Shoe B");
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(chosen()).toBe("Shoe B");
    expect(runShoe()).toBe("Shoe A");

    await click("Shoe B", dropdown()!);
    expect(h.save.mock.calls).toEqual(Array(2).fill(["A", { run: "B" }]));
    expect(dropdown()).toBeNull();
    expect(runShoe()).toBe("Shoe B");
  });

  it("Runs reports a write that never settles after its time limit", async () => {
    h.save.mockReturnValue(new Promise(() => {}));
    await render("runs"); await click("Shoe A");
    vi.useFakeTimers({ now: Date.now() });
    await click("Shoe B");
    expect([...dropdown()!.querySelectorAll("button")].every((item) => item.disabled)).toBe(true);
    await act(async () => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(dropdown()).not.toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect([...dropdown()!.querySelectorAll("button")].some((item) => item.disabled)).toBe(false);
    await act(async () => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(dropdown()).toBeNull();
    await click("Shoe A");
    expect(alerts()).toEqual([]);
  });

  it("Shoes names the run whose assignment failed", async () => {
    h.save.mockRejectedValueOnce(new Error("offline"));
    await render("shoes"); await click("Manage Runs →", shoeCard("Shoe A"));
    await act(async () => panelRemove()!.click());
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toContain("Oct 5");
    expect(alerts()[0]).toContain(UNCONFIRMED);
    expect(panelRemove()!.disabled).toBe(false);
  });

  it("Shoes tries the same choice again", async () => {
    h.save.mockRejectedValueOnce(new Error("offline"));
    await render("shoes"); await click("Manage Runs →", shoeCard("Shoe A"));
    await act(async () => panelRemove()!.click());
    await click("Try again");
    expect(h.save.mock.calls).toEqual(Array(2).fill(["A", { run: null }]));
    expect(alerts()).toEqual([]);
    expect(panelRemove()).toBeNull();
  });
});

it("retries automatic assignment immediately after a failed write",async () => {
  vi.spyOn(console,"error").mockImplementation(()=>{});
  h.persisted = {};
  h.shoes[1].autoAssignRules = [{ id:"rule", shoeId:"B", isEnabled:true, scope:"any" }];
  h.autoSave.mockRejectedValueOnce(Error("offline"));
  await render("shoes");
  expect(h.autoSave).toHaveBeenCalledOnce();
  const retry = [...container.querySelectorAll("button")].find(b=>b.textContent === "Retry");
  expect(retry).toBeTruthy();
  await act(async () => retry!.click());
  expect(h.autoSave).toHaveBeenCalledTimes(2);
});

it("does not restore withdrawn or fully reconciled runs from the Shoes archive", async () => {
  h.complete = false;
  h.persisted.older = "A";
  h.archive.mockResolvedValue([h.workouts[0], { ...h.workouts[0], workoutId: "older", distanceMiles: 4 }]);
  await render("shoes");
  expect(cardText("Shoe A")).toContain("7.0 mi");
  h.workouts = [];
  h.withdrawn = new Set(["run"]);
  await render("shoes");
  expect(cardText("Shoe A")).toContain("4.0 mi");
  h.complete = true;
  h.withdrawn = new Set();
  await render("shoes");
  expect(cardText("Shoe A")).toContain("0.0 mi");
  expect(h.archive).toHaveBeenCalledExactlyOnceWith("A", { serverOnly: true });
});
