/**
 * The Run Detail edit panel warns before the user leaves with unsaved changes.
 * Real app shell, real PlanNavigationContext ref and real usePlanNavigation; synthetic data only.
 */
import React, { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryTraversalProvider } from "@/hooks/useHistoryTraversal";
import { PlanNavigationContext, type PlanLeaveGuard } from "@/contexts/PlanNavigationContext";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride, WorkoutOverrideFields } from "@/types/workoutOverride";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  user: { uid: "owner-1" },
  isSessionCurrent: () => true,
  push: vi.fn(),
  back: vi.fn(),
  readRun: vi.fn(),
  saveOverrideFields: vi.fn(),
  saveManualAssignments: vi.fn(),
  assignments: {} as Record<string, string | null>,
  workouts: [] as HealthWorkout[],
  guardRef: null as { current: unknown } | null,
}));

const appData = vi.hoisted(() => ({
  value: null as unknown,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "run-1" }),
  usePathname: () => "/runs/run-1",
  useRouter: () => ({ push: h.push, back: h.back, replace: vi.fn() }),
}));
// Mirrors next/link: onNavigate may cancel the client-side navigation.
vi.mock("next/link", () => ({
  default: ({ children, href, onNavigate, className, "aria-current": current }: {
    children: React.ReactNode; href: string; className?: string; "aria-current"?: "page" | "location";
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a href={href} className={className} aria-current={current} onClick={(event) => {
      event.preventDefault();
      let cancelled = false;
      onNavigate?.({ preventDefault: () => { cancelled = true; } });
      if (!cancelled) h.push(href);
    }}>{children}</a>
  ),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/layout/AuthGuard", () => ({
  AuthGuard: ({ children }: { children: (auth: unknown) => React.ReactNode }) =>
    <>{children({ user: h.user, sessionEpoch: 1, isSessionCurrent: h.isSessionCurrent })}</>,
}));
vi.mock("@/components/layout/HubBanner", () => ({ HubBanner: () => null }));
vi.mock("@/components/AutoMatchRunner", () => ({ default: () => null }));
vi.mock("@/components/PRComputerRunner", () => ({ default: () => null }));
vi.mock("@/components/WeatherBackfillRunner", () => ({ default: () => null }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: h.user, sessionEpoch: 1, isSessionCurrent: h.isSessionCurrent }),
}));
vi.mock("@/contexts/AppDataContext", () => ({
  AppDataProvider: ({ children }: { children: React.ReactNode }) => children,
  useAppData: () => appData.value,
}));
vi.mock("@/contexts/ShoeDataContext", () => ({
  ShoeDataProvider: ({ children }: { children: React.ReactNode }) => children,
  useShoeData: () => ({
    shoes: [
      { id: "shoe-1", name: "Speed 4", brand: "Saucony", model: "Speed 4", isRetired: false },
      { id: "shoe-2", name: "Boston 12", brand: "Adidas", model: "Boston 12", isRetired: false },
    ],
    assignments: h.assignments,
  }),
}));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("firebase/firestore", () => ({ doc: vi.fn(), getDoc: async () => ({ exists: () => false }) }));
vi.mock("@/services/healthWorkouts", () => ({
  fetchHealthWorkout: h.readRun,
  fetchHealthWorkoutsInRange: async () => [],
  fetchWorkoutsByRouteCluster: async () => h.workouts,
  saveRunDetailCaches: vi.fn().mockResolvedValue(undefined),
  computeAndStoreBestEfforts: vi.fn().mockResolvedValue(undefined),
  hasAttemptedBestEfforts: () => true,
  checkBestEffortsRouteGrowth: async () => false,
  saveWeatherForWorkoutIfAbsent: vi.fn().mockResolvedValue("saved"),
  saveRouteClusterId: vi.fn().mockResolvedValue(undefined),
  backfillRouteClusterIds: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/services/shoes", () => ({ saveManualAssignments: h.saveManualAssignments }));
vi.mock("@/services/workoutOverrides", () => ({
  fetchOverride: async () => null,
  saveOverrideFields: h.saveOverrideFields,
  resetOverrideFields: vi.fn(),
  excludeWorkout: vi.fn(),
  restoreWorkout: vi.fn(),
}));
vi.mock("@/services/userSettings", () => ({
  fetchUserSettings: async () => ({ maxHeartRate: 185, restingHeartRate: 56 }),
}));
vi.mock("@/services/races", () => ({ fetchRaces: async () => [] }));
vi.mock("@/services/plans", () => ({ fetchPlans: async () => [] }));
vi.mock("@/services/fastFinishSplits", () => ({ hydrateFastFinishSplits: async () => ({ runs: [], routeFetches: 0 }) }));
vi.mock("@/utils/routeCache", () => ({ getRoutePoints: async () => [], isRouteCached: () => false, evictRoute: vi.fn() }));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: async () => [], saveMileSplitCache: vi.fn() }));
vi.mock("@/lib/weather", () => ({ fetchWeatherForRun: async () => null, wmoCodeToEmoji: () => "" }));

import AppLayout from "../../../layout";
import RunDetailPage from "../page";

const PEER_LINK = 'a[href="/runs/run-2"]';
const SHELL_SHOES_LINK = 'nav a[href="/shoes"]';

function makeRun(workoutId: string, day: number): HealthWorkout {
  return {
    workoutId,
    displayType: "Run",
    activityType: "running",
    sourceProvider: "apple",
    sourceName: "Apple Watch",
    startDate: new Date(Date.UTC(2026, 11, day, 12)),
    endDate: new Date(Date.UTC(2026, 11, day, 12, 40)),
    syncedAt: new Date(Date.UTC(2026, 11, day, 13)),
    durationSeconds: 2400,
    distanceMiles: 5,
    distanceMeters: 5 * 1609.344,
    avgPaceSecPerMile: 480,
    avgHeartRate: 145,
    calories: 400,
    isRunLike: true,
    hasRoute: false,
    routeClusterId: "river-loop",
    bestEfforts: { "1mi": 470, "5k": 1500, "10k": null, "10mi": null, half: null },
  } as unknown as HealthWorkout;
}

function savedOverride(changes: Partial<WorkoutOverrideFields>): WorkoutOverride {
  return {
    workoutId: "run-1", userId: "owner-1", isExcluded: false, excludedAt: null, excludedReason: null,
    distanceMilesOverride: null, durationSecondsOverride: null, runTypeOverride: null,
    updatedAt: "2026-12-08T00:00:00Z", ...changes,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let container: HTMLDivElement;
let root: Root;

function GuardProbe() {
  const ref = useContext(PlanNavigationContext);
  useEffect(() => { h.guardRef = ref; }, [ref]);
  return null;
}
const registeredGuard = () => h.guardRef!.current as PlanLeaveGuard | null;

async function renderPage() {
  await act(async () => {
    root.render(<HistoryTraversalProvider><AppLayout><RunDetailPage /><GuardProbe /></AppLayout></HistoryTraversalProvider>);
  });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
}

async function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => { (element as HTMLElement).click(); });
}

const button = (label: string, scope: ParentNode = container) =>
  [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const panel = () => container.querySelector<HTMLElement>('section[aria-label="Edit Workout Data"]')!;
const distanceInput = () => panel().querySelector<HTMLInputElement>('input[type="number"]')!;
const dialog = () => container.querySelector<HTMLDialogElement>('dialog[aria-label="Leave without saving?"]');

async function openEditPanel() {
  await click(button("Correct"));
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function chooseShoe(id: string) {
  const select = panel().querySelector("select")!;
  await act(async () => {
    select.value = id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function unloadPrevented() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

// The page re-reads the run when the shared record's publication revision changes.
async function shareRevision(publicationRevision: number) {
  appData.value = { ...(appData.value as object), workouts: [{ ...h.workouts[0], publicationRevision }, h.workouts[1]] };
  await renderPage();
}

async function expectGuardInView(enterView: () => Promise<void>, returnToRun: () => Promise<void>) {
  h.workouts[0] = { ...h.workouts[0], publicationRevision: 1 };
  await renderPage();
  await openEditPanel();
  await enterView();
  await click(container.querySelector(SHELL_SHOES_LINK));
  expect(dialog()).toBeNull();
  expect(h.push).toHaveBeenCalledExactlyOnceWith("/shoes");

  h.push.mockReset();
  await returnToRun();
  await type(distanceInput(), "5.2");
  await enterView();
  await click(container.querySelector(SHELL_SHOES_LINK));
  expect(dialog()).not.toBeNull();
  expect(h.push).not.toHaveBeenCalled();
  await click(button("Cancel", dialog()!));
  expect(dialog()).toBeNull();
  expect(h.push).not.toHaveBeenCalled();
  await click(container.querySelector(SHELL_SHOES_LINK));
  await click(button("Leave", dialog()!));
  expect(h.push).toHaveBeenCalledExactlyOnceWith("/shoes");
}

beforeEach(async () => {
  h.push.mockReset();
  h.back.mockReset();
  h.readRun.mockReset().mockImplementation(async () => h.workouts[0]);
  h.saveOverrideFields.mockReset().mockImplementation(async (_uid, _id, changes) => savedOverride(changes));
  h.saveManualAssignments.mockReset().mockResolvedValue(undefined);
  h.assignments = { "run-1": "shoe-1" };
  h.workouts = [makeRun("run-1", 7), makeRun("run-2", 1)];
  appData.value = {
    workouts: h.workouts,
    overrides: {},
    patchOverrides: vi.fn(),
    sourceHasLoaded: { workouts: true, overrides: true },
    workoutsHistoryComplete: true,
    workoutsResolution: "success",
    overridesResolution: "success",
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("Run Detail unsaved-changes guard", () => {
  it("stays off when the panel is open and nothing changed", async () => {
    await renderPage();
    await openEditPanel();

    expect(registeredGuard()).toBeNull();
    expect(unloadPrevented()).toBe(false);
    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).toBeNull();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/shoes");
  });

  it("rejects invalid corrections before writing and accepts a corrected retry", async () => {
    h.saveOverrideFields.mockReset().mockResolvedValue(savedOverride({ distanceMilesOverride: 5.2 }));
    await renderPage();
    await openEditPanel();
    const duration = panel().querySelector<HTMLInputElement>("#edit-run-duration")!;
    await type(distanceInput(), "-2");
    for (const value of ["-1:00", "1:70", "1::20"]) {
      await type(duration, value);
      await click(button("Save Changes"));
      expect(distanceInput().getAttribute("aria-invalid")).toBe("true");
      expect(duration.getAttribute("aria-invalid")).toBe("true");
      expect(h.saveOverrideFields).not.toHaveBeenCalled();
    }
    await type(distanceInput(), "5.2");
    await type(duration, "");
    await click(button("Save Changes"));
    expect(h.saveOverrideFields).toHaveBeenCalledOnce();
  });

  it("holds a shell link, a peer run link and a matched-run row once a distance is typed", async () => {
    await renderPage();
    await openEditPanel();
    await type(distanceInput(), "5.2");
    expect(unloadPrevented()).toBe(true);

    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Cancel", dialog()!));

    await click([...container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Comparisons"));
    await click(container.querySelector(PEER_LINK));
    expect(dialog()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Cancel", dialog()!));

    await click(button("View all 2 matched runs →"));
    const flyout = () => container.querySelector('[role="dialog"]');
    await click([...flyout()!.querySelectorAll("button")].find((b) => b.textContent?.includes("Dec 1")));
    expect(dialog()).not.toBeNull();
    expect(flyout()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Leave", dialog()!));
    expect(flyout()).toBeNull();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/runs/run-2");
  });

  it("keeps the user on the run with the typed value after Cancel", async () => {
    await renderPage();
    await openEditPanel();
    await type(distanceInput(), "5.2");
    await click(container.querySelector(SHELL_SHOES_LINK));
    await click(button("Cancel", dialog()!));

    expect(dialog()).toBeNull();
    expect(distanceInput().value).toBe("5.2");
    expect(h.push).not.toHaveBeenCalled();
    expect(registeredGuard()).not.toBeNull();
  });

  it("navigates exactly once after Leave", async () => {
    await renderPage();
    await openEditPanel();
    await type(distanceInput(), "5.2");
    await click(container.querySelector(SHELL_SHOES_LINK));
    await click(button("Leave", dialog()!));

    expect(dialog()).toBeNull();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/shoes");
  });

  it("turns off again when the value is typed back to the original", async () => {
    await renderPage();
    await openEditPanel();
    await type(distanceInput(), "5.2");
    expect(registeredGuard()).not.toBeNull();
    await type(distanceInput(), "");

    expect(registeredGuard()).toBeNull();
    expect(unloadPrevented()).toBe(false);
    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).toBeNull();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/shoes");
  });

  it("guards a shoe change on its own", async () => {
    await renderPage();
    await openEditPanel();
    await chooseShoe("shoe-2");

    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Cancel", dialog()!));
    await chooseShoe("shoe-1");
    expect(registeredGuard()).toBeNull();
  });

  it("guards a run-type change on its own", async () => {
    await renderPage();
    await openEditPanel();
    await click(button("Long Run", panel()));

    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Cancel", dialog()!));
    await click(button("Run", panel()));
    expect(registeredGuard()).toBeNull();
  });

  it("ignores links while a save is in flight, then compares with the saved values", async () => {
    const details = deferred<WorkoutOverride>();
    const shoe = deferred<void>();
    h.saveOverrideFields.mockReset().mockReturnValue(details.promise);
    h.saveManualAssignments.mockReset().mockImplementation(async () => {
      await shoe.promise;
      h.assignments = { "run-1": "shoe-2" };
    });
    await renderPage();
    await openEditPanel();
    await type(distanceInput(), "5.2");
    await chooseShoe("shoe-2");
    await click(button("Save Changes"));

    const expectHeld = async () => {
      await click(container.querySelector(SHELL_SHOES_LINK));
      await click(container.querySelector('button[aria-label="Back"]'));
      expect(dialog()).toBeNull();
      expect(h.push).not.toHaveBeenCalled();
      expect(h.back).not.toHaveBeenCalled();
    };
    await expectHeld();
    await act(async () => { details.resolve(savedOverride({ distanceMilesOverride: 5.2 })); });
    expect(h.saveManualAssignments).toHaveBeenCalledOnce();
    await expectHeld();

    // Typed during the shoe write: the pre-save value now differs from what was saved.
    await type(distanceInput(), "");
    await act(async () => { shoe.resolve(); });
    expect(panel()).not.toBeNull();
    expect(registeredGuard()).not.toBeNull();
    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("keeps the input, the error and the guard after a failed save", async () => {
    h.saveOverrideFields.mockReset().mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async (_uid, _id, changes) => savedOverride(changes));
    h.saveManualAssignments.mockReset().mockRejectedValue(new Error("offline"));
    await renderPage();
    await openEditPanel();
    await type(distanceInput(), "5.2");
    await click(button("Save Changes"));

    const alertText = () => panel().querySelector('[role="alert"]')?.textContent ?? "";
    expect(alertText()).toContain("This change wasn't confirmed.");
    expect(distanceInput().value).toBe("5.2");
    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).not.toBeNull();
    expect(alertText()).toContain("Your entries are still here.");
    await click(button("Cancel", dialog()!));

    // Only the shoe write is unconfirmed: still guarded after the shoe is put back.
    await chooseShoe("shoe-2");
    await click(button("Save Changes"));
    expect(alertText()).toContain("the shoe change wasn't confirmed");
    await chooseShoe("shoe-1");
    await click(container.querySelector(SHELL_SHOES_LINK));
    expect(dialog()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("goes back at once when clean and asks first when dirty", async () => {
    await renderPage();
    await openEditPanel();
    const back = () => container.querySelector('button[aria-label="Back"]');
    await click(back());
    expect(h.back).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();

    h.back.mockReset();
    await type(distanceInput(), "5.2");
    await click(back());
    expect(dialog()).not.toBeNull();
    expect(h.back).not.toHaveBeenCalled();
    await click(button("Leave", dialog()!));
    expect(h.back).toHaveBeenCalledOnce();
  });

  it("still asks from the \"Workout not found\" view", async () => {
    await expectGuardInView(async () => {
      await shareRevision(2); // the re-read still returns revision 1
      expect(container.textContent).toContain("Workout not found");
    }, () => shareRevision(1));
  });

  it("still asks from the loading view", async () => {
    await expectGuardInView(async () => {
      h.readRun.mockReturnValue(new Promise(() => {}));
      await shareRevision(2);
      expect(panel()).toBeNull();
      expect(container.textContent).not.toContain("Workout not found");
    }, async () => {
      h.readRun.mockImplementation(async () => h.workouts[0]);
      await shareRevision(1);
    });
  });

  it("protects the exact browser traversal, keeps edits on Cancel and resumes only on Leave", async () => {
    const traverseTo = vi.fn(() => ({ finished: Promise.resolve() }));
    const nav = Object.assign(new EventTarget(), { traverseTo });
    vi.stubGlobal("navigation", nav);
    const back = async (sameDocument = true) => {
      const event = Object.assign(new Event("navigate", { cancelable: true }), {
        navigationType: "traverse", destination: { key: "runs-entry", sameDocument },
      });
      await act(async () => { nav.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    try {
      await renderPage();
      await openEditPanel();
      expect(await back()).toBe(false);
      await type(distanceInput(), "5.25");
      expect(await back(false)).toBe(false);
      expect(await back()).toBe(true);
      await click(button("Cancel", dialog()!));
      expect(distanceInput().value).toBe("5.25");
      expect(traverseTo).not.toHaveBeenCalled();
      expect(await back()).toBe(true);
      await click(button("Leave", dialog()!));
      expect(traverseTo).toHaveBeenCalledExactlyOnceWith("runs-entry");
      expect(await back()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("restores the editor URL and state before a legacy popstate can discard it", async () => {
    const original = location.href;
    const originalState = history.state;
    try {
      history.replaceState({ editor: true }, "", "/runs/run-1");
      await renderPage();
      await openEditPanel();
      await type(distanceInput(), "5.25");
      const back = vi.spyOn(history, "back").mockImplementation(() => {});
      const pop = async () => {
        history.replaceState({}, "", "/runs");
        await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
      };
      await pop();
      expect(location.pathname).toBe("/runs/run-1");
      expect(history.state).toEqual({ editor: true });
      await click(button("Cancel", dialog()!));
      expect(distanceInput().value).toBe("5.25");
      expect(back).not.toHaveBeenCalled();
      await pop();
      await click(button("Leave", dialog()!));
      expect(back).toHaveBeenCalledOnce();
    } finally {
      history.replaceState(originalState, "", original);
    }
  });

  it("never replaces history.pushState (stuck-address regression)", async () => {
    const original = window.history.pushState;
    await renderPage();
    await openEditPanel();
    expect(window.history.pushState).toBe(original);
    await type(distanceInput(), "5.2");
    expect(window.history.pushState).toBe(original);
    await click(button("Cancel", panel()));
    expect(window.history.pushState).toBe(original);
  });
});

// TW-03B-FIX-1, A-05: a read that throws is not a missing run.
describe("Run Detail load states", () => {
  const alert = () => container.querySelector('[role="alert"]')?.textContent ?? "";

  it("says a failed read could not be loaded, not that the run is missing, and retries", async () => {
    h.readRun.mockRejectedValueOnce(new Error("offline"));
    await renderPage();
    expect(alert()).toContain("This workout could not be loaded.");
    expect(container.textContent).not.toContain("Workout not found");

    await click(button("Retry"));
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(h.readRun).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("could not be loaded");
    expect(button("Correct")).toBeTruthy();
  });

  it("keeps the real not-found view for a run that does not exist", async () => {
    appData.value = { ...(appData.value as object), workouts: [h.workouts[1]] };
    h.readRun.mockResolvedValue(null);
    await renderPage();
    expect(container.textContent).toContain("Workout not found");
    expect(container.textContent).not.toContain("could not be loaded");
  });

  it("shows neither while the read is still pending", async () => {
    h.readRun.mockReturnValue(new Promise(() => {}));
    await renderPage();
    expect(container.textContent).not.toContain("Workout not found");
    expect(container.textContent).not.toContain("could not be loaded");
  });

  it("still asks from the failed view", async () => {
    // The routine path drops the on-screen copy when its re-read throws.
    vi.stubEnv("NEXT_PUBLIC_GARMIN_R1_FIXTURE", "true");
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "demo-training");
    try {
      await expectGuardInView(async () => {
        h.readRun.mockRejectedValue(new Error("offline"));
        await shareRevision(2);
        expect(alert()).toContain("This workout could not be loaded.");
      }, async () => {
        h.readRun.mockImplementation(async () => h.workouts[0]);
        await shareRevision(1);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
