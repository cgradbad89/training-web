import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  standing: false, routine: false, refreshWorkouts: vi.fn(), controls: vi.fn(),
  user: { uid: "synthetic-owner", email: "", emailVerified: true, displayName: "Owner" },
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: h.user, sessionEpoch: 1 }) }));
vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    userSettings: {}, workouts: [], races: [], settingsLoading: false, workoutsLoading: false, racesLoading: false,
    refreshSettings: vi.fn(), refreshWorkouts: h.refreshWorkouts,
  }),
}));
vi.mock("@/services/userSettings", () => ({ saveUserSettings: vi.fn(), saveUserSettingsSuggestions: vi.fn(), gatherRecentRunHr: vi.fn() }));
vi.mock("@/services/healthWorkouts", () => ({ recomputeAllTrainingLoad: vi.fn() }));
vi.mock("@/services/workoutAuthorityMode", () => ({ standingWorkoutWrites: () => h.standing }));
vi.mock("@/services/routineRuns", () => ({ routineEnabled: () => h.routine }));
// A function declaration, so the hoisted mock factories below can reach it.
function control(name: string) {
  return function Control(props: object) {
    h.controls(name, props);
    return <div data-control={name} />;
  };
}
vi.mock("../ScheduledGarminControls", () => ({ ScheduledGarminControls: control("scheduled") }));
vi.mock("../RoutineGarminControls", () => ({ RoutineGarminControls: control("routine") }));
vi.mock("../GarminWorkoutControls", () => ({ GarminWorkoutControls: control("one-time") }));

import SettingsPage from "../page";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.controls.mockClear();
  Object.assign(h.user, { email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true });
  vi.stubEnv("NODE_ENV", "production");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});
async function show(standing: boolean, routine: boolean) {
  h.standing = standing;
  h.routine = routine;
  await act(async () => root.render(<SettingsPage />));
  return [...container.querySelectorAll("[data-control]")].map(item => item.getAttribute("data-control"));
}

describe("Settings Garmin control selection", () => {
  it.each([[true, false], [true, true]])("shows only the scheduled controls under standing writes (routine %s)", async (standing, routine) => {
    expect(await show(standing, routine)).toEqual(["scheduled"]);
    expect(container.textContent).toContain("Workout synchronization");
    expect(h.controls).toHaveBeenCalledWith("scheduled", { user: h.user, refresh: h.refreshWorkouts });
  });
  it("shows the routine controls when only routine sync is enabled", async () => {
    expect(await show(false, true)).toEqual(["routine"]);
    expect(container.textContent).toContain("Workout synchronization");
  });
  it("falls back to the one-time import when neither is enabled", async () => {
    expect(await show(false, false)).toEqual(["one-time"]);
    expect(container.textContent).toContain("One-time workout import");
  });
  it.each([
    ["a different verified account", { email: "other@example.com", emailVerified: true }],
    ["an unverified owner email", { emailVerified: false }],
  ])("shows no Garmin controls to %s", async (_name, identity) => {
    Object.assign(h.user, identity);
    expect(await show(true, true)).toEqual([]);
    expect(container.textContent).not.toContain("Workout synchronization");
  });
});
