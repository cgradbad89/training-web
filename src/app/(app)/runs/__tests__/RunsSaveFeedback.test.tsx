import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  workouts: [] as HealthWorkout[], patchOverrides: vi.fn(), exclude: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "u1" }, sessionEpoch: 1, isSessionCurrent: () => true }) }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }), usePathname: () => "/runs",
}));
vi.mock("@/lib/firebase", () => ({ db: {} }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  workouts: h.workouts, overrides: {}, plans: [], maxHr: 185, restingHr: 60,
  workoutsLoading: false, workoutsResolution: "success", settingsResolution: "success", overridesResolution: "success",
  userSettings: null, patchTrainingLoad: vi.fn(), patchOverrides: h.patchOverrides, refreshWorkouts: vi.fn(),
}) }));
vi.mock("@/hooks/useEnrichTrainingLoads", () => ({ useEnrichTrainingLoads: vi.fn() }));
vi.mock("@/hooks/useUnsavedChanges", () => ({ useUnsavedChanges: vi.fn() }));
vi.mock("@/utils/routeCache", () => ({ prefetchRoutes: vi.fn() }));
vi.mock("@/services/shoes", () => ({ saveManualAssignments: vi.fn() }));
vi.mock("@/services/workoutOverrides", () => ({ excludeWorkout: h.exclude, restoreWorkout: vi.fn() }));

import RunsPage from "../page";

const UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
const run = (workoutId: string, displayType: string, minute: number) => ({
  workoutId, displayType, activityType: "running", isRunLike: true, hasRoute: false,
  startDate: new Date(2026, 9, 5, 8, minute), distanceMiles: 3, durationSeconds: 1800,
  avgPaceSecPerMile: 600, avgHeartRate: 140,
} as HealthWorkout);

describe("Runs duplicate banner save feedback", () => {
  let container: HTMLDivElement;
  let root: Root;
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 6, 12));
    localStorage.removeItem("dismissedDuplicatePairs");
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
    h.patchOverrides.mockReset();
    h.exclude.mockReset().mockRejectedValueOnce(new Error("offline"));
    h.workouts = [run("otf", "OTF Run", 0), run("manual", "Outdoor Run", 10)];
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<RunsPage />));
    await act(async () => exclude().click());
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    logged.mockRestore();
    vi.useRealTimers();
  });

  const exclude = () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Exclude OTF Run")!;
  const alerts = () => [...container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);

  it("shows a failed exclusion and enables the button again", () => {
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(exclude().disabled).toBe(false);
    expect(h.patchOverrides).not.toHaveBeenCalled();
  });

  it("excludes on retry and clears the error", async () => {
    const persisted = { workoutId: "otf", isExcluded: true } as WorkoutOverride;
    h.exclude.mockResolvedValueOnce(persisted);
    await act(async () => exclude().click());
    expect(h.exclude.mock.calls).toEqual(Array(2).fill(["u1", "otf", "auto-suggested duplicate"]));
    expect(h.patchOverrides).toHaveBeenCalledTimes(1);
    expect(h.patchOverrides.mock.calls[0][0]({})).toEqual({ otf: persisted });
    expect(alerts()).toEqual([]);
  });
});
