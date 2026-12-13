import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  saveUserSettings: vi.fn(),
  recomputeAllTrainingLoad: vi.fn(),
  refreshSettings: vi.fn(),
  refreshWorkouts: vi.fn(),
  user: { uid: "u1", email: "owner@example.com", displayName: "Owner", emailVerified: false, getIdToken: vi.fn() },
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: h.user,
  }),
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    userSettings: { maxHeartRate: 185, restingHeartRate: 60 },
    workouts: [],
    races: [],
    settingsLoading: false,
    workoutsLoading: false,
    racesLoading: false,
    refreshSettings: h.refreshSettings,
    refreshWorkouts: h.refreshWorkouts,
  }),
}));

vi.mock("@/services/userSettings", () => ({
  saveUserSettings: h.saveUserSettings,
  saveUserSettingsSuggestions: vi.fn(),
  gatherRecentRunHr: vi.fn(),
}));

vi.mock("@/services/healthWorkouts", () => ({
  recomputeAllTrainingLoad: h.recomputeAllTrainingLoad,
}));

import SettingsPage from "../page";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(async () => {
  h.saveUserSettings.mockReset().mockResolvedValue(undefined);
  h.recomputeAllTrainingLoad.mockReset();
  h.refreshSettings.mockReset().mockResolvedValue(undefined);
  h.refreshWorkouts.mockReset().mockResolvedValue(undefined);
  h.user.email = "owner@example.com";
  h.user.emailVerified = false;
  h.user.getIdToken.mockReset().mockResolvedValue("fixture-owner-token");
  container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<SettingsPage />);
  });
  await flush();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  act(() => root.unmount());
  container.remove();
});

describe("SettingsPage recompute concurrency", () => {
  it.each(["preview", "production"])("withholds a prediction-derived threshold while keeping manual pace entry editable in %s", async deployment => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", deployment === "production" ? undefined : "true");
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", deployment);
    await act(async () => root.unmount());
    await act(async () => { root = createRoot(container); root.render(<SettingsPage />); });
    await flush();
    expect(container.textContent).toContain("A numerical threshold suggestion is withheld");
    const threshold = container.querySelector<HTMLInputElement>("#threshold-pace")!;
    expect(threshold.disabled).toBe(false);
    expect(threshold.readOnly).toBe(false);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(threshold, "9:30");
      threshold.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(threshold.value).toBe("9:30");
  });
  it("does not start overlapping recomputations on repeated Save actions", async () => {
    let finish!: (value: {
      processed: number;
      streamed: number;
      fallback: number;
      skipped: number;
    }) => void;
    h.recomputeAllTrainingLoad.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );

    const input = container.querySelector<HTMLInputElement>("#max-heart-rate")!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(input, "190");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Save Settings")
    )!;

    act(() => {
      save.click();
      save.click();
    });
    await flush();

    expect(h.saveUserSettings).toHaveBeenCalledTimes(1);
    expect(h.recomputeAllTrainingLoad).toHaveBeenCalledTimes(1);

    finish({ processed: 2, streamed: 1, fallback: 1, skipped: 0 });
    await flush();
    expect(h.refreshSettings).toHaveBeenCalledTimes(1);
    expect(h.refreshWorkouts).toHaveBeenCalledTimes(1);
  });
});

describe("SettingsPage production one-time Garmin card", () => {
  const renderAgain = async () => {
    await act(async () => root.unmount());
    await act(async () => { root = createRoot(container); root.render(<SettingsPage />); });
    await flush();
  };

  it.each([["other@example.com", true], [TRAINING_WEB_OWNER_EMAIL, false]])(
    "does not mount the production controls for an unverified owner or a different verified account", async (email, verified) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXT_PUBLIC_GARMIN_SETTINGS_PREVIEW", "true");
      const request = vi.fn(() => { throw new Error("Should not fetch Garmin status"); });
      vi.stubGlobal("fetch", request);
      h.user.email = email;
      h.user.emailVerified = verified;
      await renderAgain();
      expect(container.textContent).not.toContain("One-time workout import");
      expect(h.user.getIdToken).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    }
  );

  it("mounts for the verified owner only but shows no actionable button by default", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const request = vi.fn(async () => Response.json({ state: "disabled" }));
    vi.stubGlobal("fetch", request);
    h.user.email = TRAINING_WEB_OWNER_EMAIL;
    h.user.emailVerified = true;
    await renderAgain();
    expect(container.textContent).toContain("One-time workout import");
    expect(container.textContent).toContain("Sync is disabled.");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/api/garmin/workouts", expect.objectContaining({ method: "GET" }));
    const buttons = Array.from(container.querySelectorAll("button")).map(button => button.textContent);
    for (const name of ["Sync Now", "Pause", "Resume", "Refresh status"]) expect(buttons).not.toContain(name);
  });
});
