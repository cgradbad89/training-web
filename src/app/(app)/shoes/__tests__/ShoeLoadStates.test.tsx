import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunningShoe } from "@/types/shoe";

/** A failed shoe read must not read as "no shoes" or "0 mi" (TW-03B-FIX-1, A-04). */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type OnShoes = (shoes: RunningShoe[]) => void;
type OnAssignments = (data: { manual: Record<string, string>; automatic: { assignments: Record<string, string> } }) => void;
const h = vi.hoisted(() => ({
  subscribe: vi.fn(),
  current: () => true,
  plans: [] as never[],
  workouts: [] as never[],
  overrides: {},
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "A" }, sessionEpoch: 1, isSessionCurrent: h.current }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }), usePathname: () => "/shoes" }));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  workouts: h.workouts, overrides: h.overrides, plans: h.plans, workoutsLoading: false, workoutsHistoryComplete: true,
  workoutsResolution: "success", overridesResolution: "success", refreshWorkouts: vi.fn(), refreshOverrides: vi.fn(),
}) }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("@/services/shoes", () => ({
  subscribeShoes: h.subscribe, persistNewShoeAssignments: vi.fn(), changeShoeRule: vi.fn(), saveShoeRule: vi.fn(),
  saveManualAssignments: vi.fn(), createShoe: vi.fn(), updateShoe: vi.fn(), deleteShoe: vi.fn(),
}));
import { ShoeDataProvider } from "@/contexts/ShoeDataContext";
import ShoesPage from "../page";

const shoe: RunningShoe = { id: "A", name: "Shoe A", brand: "", model: "", startMileageOffset: 0, isRetired: false, addedAt: "2026-01-01" };

let root: Root;
let container: HTMLDivElement;
const render = () => act(async () => root.render(<ShoeDataProvider uid="A" active><ShoesPage /></ShoeDataProvider>));
const text = () => container.textContent ?? "";
const alerts = () => Array.from(container.querySelectorAll('[role="alert"]'), (node) => node.textContent ?? "");
const subscription = (run: (onShoes: OnShoes, onAssignments: OnAssignments, onError: (error: Error) => void) => void) =>
  h.subscribe.mockImplementation((_uid: string, onShoes: OnShoes, onAssignments: OnAssignments, onError: (error: Error) => void) => {
    run(onShoes, onAssignments, onError);
    return vi.fn();
  });

beforeEach(() => {
  h.subscribe.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

describe("Shoes load states", () => {
  it("shows a failed read as failed, with no empty shoes, empty rules or add-rule prompt", async () => {
    subscription((_onShoes, _onAssignments, onError) => onError(new Error("offline")));
    await render();
    expect(alerts().join(" ")).toContain("Shoes and rules could not be loaded.");
    expect(text()).toContain("Rules could not be loaded.");
    for (const phrase of ["No shoes yet", "No rules yet", "Add Rule"]) expect(text()).not.toContain(phrase);
  });

  it("does not show zero miles or runs when only the assignments failed", async () => {
    subscription((onShoes, _onAssignments, onError) => { onShoes([shoe]); onError(new Error("offline")); });
    await render();
    expect(text()).toContain("Shoe A");
    expect(text()).toContain("Mileage unavailable");
    expect(text()).not.toContain("0.0 mi");
    expect(text()).not.toContain("Manage Runs");
  });

  it("shows the empty states once loaded and empty", async () => {
    subscription((onShoes, onAssignments) => { onShoes([]); onAssignments({ manual: {}, automatic: { assignments: {} } }); });
    await render();
    expect(text()).toContain("No shoes yet");
    expect(text()).toContain("No rules yet");
    expect(alerts()).toEqual([]);
  });

  it("shows neither a failure nor an empty state while loading", async () => {
    subscription(() => {});
    await render();
    expect(text()).not.toContain("No shoes yet");
    expect(text()).not.toContain("No rules yet");
    expect(alerts()).toEqual([]);
  });
});

it.each([false,true])("restarts a failed shoe subscription (shoes received %s)",async partial => {
  subscription((onShoes,_,fail)=>{if(partial) onShoes([shoe]); fail(Error("offline"));});
  await render();
  subscription((onShoes,onData)=>{ onShoes([shoe]); onData({manual:{},automatic:{assignments:{}}}); });
  const retry = [...container.querySelectorAll("button")].find(b=>b.textContent === "Retry");
  expect(retry).toBeTruthy();
  await act(async () => retry!.click());
  expect(h.subscribe).toHaveBeenCalledTimes(2);
  expect(alerts()).toEqual([]);
  expect(text()).toContain("Shoe A");
});
