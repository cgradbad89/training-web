import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  gather: vi.fn(),
  saveUserSettings: vi.fn(),
  recomputeAllTrainingLoad: vi.fn(),
  refreshSettings: vi.fn(),
  refreshWorkouts: vi.fn(),
  user: { uid: "u1", email: "owner@example.com", displayName: "Owner", emailVerified: false, getIdToken: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("next/link", () => ({
  default: ({ href, className, children, "aria-current": current }: React.ComponentProps<"a">) => (
    <a href={href} className={className} aria-current={current} onClick={(event) => {
      event.preventDefault();
      if (href) window.history.pushState(null, "", href);
    }}>{children}</a>
  ),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: h.user,
  }),
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    userSettings: { maxHeartRate: 185, restingHeartRate: 60 },
    workouts: [{workoutId: "fast", isRunLike: true}, {workoutId: "slow", isRunLike: true, durationSeconds: 1200, startDate: new Date(), distanceMiles: 1}],
    workoutsResolution: "success", overridesResolution: "success",
    overrides: {fast: {isExcluded: true}, slow: {distanceMilesOverride: 2}},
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
  gatherRecentRunHr: h.gather,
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
  window.history.replaceState(null, "", "/settings");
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

async function rerender() {
  await act(async () => root.render(<SettingsPage />));
  await flush();
}

async function selectSection(label: string) {
  const link = [...container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Settings sections"] a')]
    .find((item) => item.textContent === label)!;
  await act(async () => link.click());
  await rerender();
}

function changeInput(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Settings sections", () => {
  it("preserves the unsaved draft across section navigation and Back", async () => {
    expect(container.querySelector("nav a[aria-current=page]")?.textContent).toBe("Integrations");
    expect(container.querySelector("#max-heart-rate")?.closest("[hidden]")).toBeTruthy();
    await selectSection("Athlete Profile");
    await act(async () => changeInput("#max-heart-rate", "192"));
    await selectSection("Preferences");
    expect(container.querySelector("#display-name")?.closest("[hidden]")).toBeNull();
    await selectSection("Data & Privacy");
    expect(container.querySelector("nav a[aria-current=page]")?.textContent).toBe("Data & Privacy");
    expect(container.querySelector('a[href="/runs"]')?.textContent).toBe("Run exports");
    expect(container.querySelector('a[href="/workouts"]')?.textContent).toBe("Workout exports");
    window.history.back();
    await rerender();
    expect(container.querySelector("nav a[aria-current=page]")?.textContent).toBe("Preferences");
    await selectSection("Athlete Profile");
    expect(container.querySelector<HTMLInputElement>("#max-heart-rate")?.value).toBe("192");
    expect(h.saveUserSettings).not.toHaveBeenCalled();
    expect(h.recomputeAllTrainingLoad).not.toHaveBeenCalled();
  });

  it("keeps the existing Training 265 mount and unsent code during tab changes", async () => {
    vi.stubEnv("NEXT_PUBLIC_TRAINING_265_SETTINGS", "true");
    const fetchInstallations = vi.fn(async () => Response.json({ installations: [] }));
    vi.stubGlobal("fetch", fetchInstallations);
    await rerender();
    const code = container.querySelector<HTMLInputElement>("#training-265-code")!;
    expect(code.closest("[hidden]")).toBeNull();
    await act(async () => changeInput("#training-265-code", "Z9AB3M5N"));
    await selectSection("Athlete Profile");
    expect(code.closest("[hidden]")).toBeTruthy();
    await selectSection("Integrations");
    expect(container.querySelector("#training-265-code")).toBe(code);
    expect(code.value).toBe("Z9AB3M5N");
    expect(fetchInstallations).toHaveBeenCalledExactlyOnceWith("/api/training-265/installations",
      expect.objectContaining({ method: "GET" }));
    expect(h.saveUserSettings).not.toHaveBeenCalled();
  });
});

describe("SettingsPage recompute concurrency", () => {
  it.each(["preview", "production"])("withholds a prediction-derived threshold while keeping manual pace entry editable in %s", async deployment => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", deployment === "production" ? undefined : "true");
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", deployment);
    await act(async () => root.unmount());
    await act(async () => { root = createRoot(container); root.render(<SettingsPage />); });
    await flush();
    expect(container.textContent).toContain("A numerical threshold suggestion is withheld");
    await selectSection("Athlete Profile");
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

    await selectSection("Athlete Profile");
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

it.each(["true","false"])("suggests only from effective history with performance flag %s", async flag => {
  vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "preview");
  vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", flag);
  window.history.replaceState(null, "", "/settings?tab=athlete-profile");
  h.gather.mockResolvedValue([]);
  await rerender();
  const button = Array.from(container.querySelectorAll("button")).find(b => b.textContent?.includes("Suggest from my runs"));
  await act(async () => button!.click());
  expect(h.gather.mock.lastCall?.[2]).toMatchObject([{workoutId:"slow", distanceMiles:2}]);
  expect(container.textContent?.includes("A numerical threshold suggestion is withheld")).toBe(flag === "true");
});
