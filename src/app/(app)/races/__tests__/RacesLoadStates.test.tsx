import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A failed race read must not read as "you have no races" (TW-03B-FIX-1, A-02). */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ app: {} as Record<string, unknown>, refreshRaces: vi.fn(), refreshWorkouts: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "u1" }, sessionEpoch: 1, isSessionCurrent: () => true }) }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => h.app }));
vi.mock("@/services/raceConfirmations", () => ({ saveRaceConfirmation: vi.fn() }));
vi.mock("@/services/races", () => ({
  createRace: vi.fn(), updateRace: vi.fn(), deleteRace: vi.fn(), setActiveRace: vi.fn(),
  associateRunWithRace: vi.fn(), disassociateRunFromRace: vi.fn(),
}));
import RacesPage from "../page";

function appData(overrides: Record<string, unknown> = {}) {
  return {
    races: [], workouts: [], plans: [], overrides: {}, patchRaces: vi.fn(),
    racesLoading: false, workoutsLoading: false, plansLoading: false, overridesLoading: false,
    racesResolution: "success", workoutsResolution: "success", plansResolution: "success", overridesResolution: "success",
    refreshRaces: h.refreshRaces, refreshWorkouts: h.refreshWorkouts, refreshPlans: vi.fn(),
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;
const render = () => act(async () => root.render(<RacesPage />));
const text = () => container.textContent ?? "";
const alerts = () => Array.from(container.querySelectorAll('[role="alert"]'), (node) => node.textContent ?? "");

beforeEach(() => {
  h.refreshRaces.mockReset(); h.refreshWorkouts.mockReset();
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe("Races load states", () => {
  it("shows a failed read as failed, with no zero count or add prompt", async () => {
    h.app = appData({ racesResolution: "error" });
    await render();
    expect(alerts().join(" ")).toContain("Could not load: races. Your races are not shown.");
    expect(text()).not.toContain("Upcoming · 0");
    expect(text()).not.toContain("Past · 0");
    expect(text()).not.toContain("Add one");
    expect(text()).not.toContain("Past races will appear here.");
    const retry = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Retry")!;
    await act(async () => retry.click());
    expect(h.refreshRaces).toHaveBeenCalledOnce();
    expect(h.refreshWorkouts).not.toHaveBeenCalled();
  });

  it("shows the zero count and add prompt once loaded and empty", async () => {
    h.app = appData();
    await render();
    expect(text()).toContain("Upcoming · 0");
    expect(text()).toContain("No upcoming races. Add one to start tracking your goal.");
    expect(alerts()).toEqual([]);
  });

  it("shows neither a failure nor the add prompt while loading", async () => {
    h.app = appData({ racesLoading: true, racesResolution: "loading" });
    await render();
    expect(text()).not.toContain("Add one");
    expect(text()).not.toContain("Upcoming · 0");
    expect(alerts()).toEqual([]);
  });
});
