import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The layout and the AppDataContext history gate are real. Reads, runners and Garmin controls are not.
const h = vi.hoisted(() => ({ pathname: "/dashboard", routine: true, history: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => h.pathname, useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock("@/components/layout/AuthGuard", () => ({
  AuthGuard: ({ children }: { children: (auth: object) => React.ReactNode }) =>
    children({ user: { uid: "synthetic-owner" }, sessionEpoch: 1, isSessionCurrent: () => true }),
}));
vi.mock("@/components/layout/HubBanner", () => ({ HubBanner: () => null }));
vi.mock("@/components/AutoMatchRunner", () => ({ default: () => null }));
vi.mock("@/components/PRComputerRunner", () => ({ default: () => null }));
vi.mock("@/components/WeatherBackfillRunner", () => ({ default: () => null }));
vi.mock("@/contexts/HealthDataContext", () => ({ HealthDataProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/contexts/ShoeDataContext", () => ({ ShoeDataProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/services/healthWorkouts", () => ({ fetchHealthWorkouts: h.history, fetchHealthWorkoutsInRange: vi.fn() }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/workoutOverrides", () => ({ fetchAllOverrides: async () => ({}) }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: async () => null }));
vi.mock("@/services/routineRuns", () => ({
  routineEnabled: () => h.routine, routineGeneration: () => 0, incompleteRuns: () => false,
  invalidateRoutineRuns: vi.fn(), watchRuns: () => () => {},
}));
vi.mock("../settings/RoutineGarminControls", () => ({
  RoutineGarminControls: ({ historyUnavailable }: { historyUnavailable?: boolean }) =>
    <div data-testid="garmin-controls" data-history-unavailable={String(historyUnavailable)} />,
}));

import AppLayout from "../layout";

let container: HTMLDivElement;
let root: Root;
let arrive: (history: HealthWorkout[]) => void;
beforeEach(() => {
  h.routine = true;
  h.history.mockReset().mockReturnValue(new Promise<HealthWorkout[]>(resolve => { arrive = resolve; }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
async function open(pathname: string) {
  h.pathname = pathname;
  await act(async () => root.render(<AppLayout><div data-testid="page" /></AppLayout>));
}
const find = (id: string) => container.querySelector(`[data-testid="${id}"]`);

describe("routine history withheld", () => {
  it("replaces a training page with only a Garmin settings link until history is verified", async () => {
    await open("/dashboard");
    expect(find("page")).toBeNull();
    expect([...container.querySelectorAll("a")].map(link => [link.textContent, link.getAttribute("href")]))
      .toEqual([["Garmin settings", "/settings"]]);
    expect(find("garmin-controls")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Verifying workout history…");
    await act(async () => arrive([]));
    expect(find("page")).toBeTruthy();
    expect(container.textContent).not.toContain("Garmin settings");
  });

  it("keeps the Garmin controls reachable on Settings without a history", async () => {
    await open("/settings");
    expect(find("page")).toBeNull();
    expect(find("garmin-controls")?.getAttribute("data-history-unavailable")).toBe("true");
    expect(container.textContent).not.toContain("Garmin settings");
    await act(async () => arrive([]));
    expect(find("garmin-controls")).toBeNull();
    expect(find("page")).toBeTruthy();
  });

  it("does not withhold pages when routine mode is off", async () => {
    h.routine = false;
    await open("/dashboard");
    expect(find("page")).toBeTruthy();
    expect(container.textContent).not.toContain("Garmin settings");
  });
});
