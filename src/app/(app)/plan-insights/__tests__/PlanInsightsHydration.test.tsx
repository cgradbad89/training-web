import React, { act } from "react";
vi.mock("@/components/insights/PerformanceEvidenceStatus", () => ({ PerformanceEvidenceStatus: () => null, PerformanceEvidenceNotice: () => null }));
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { Race } from "@/types/race";
import type { PlannedRunEntry, RunningPlan } from "@/types/plan";
import type { UserSettings } from "@/types/userSettings";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  workouts: vi.fn(), plans: vi.fn(), races: vi.fn(), overrides: vi.fn(), settings: vi.fn(), hydrate: vi.fn(),
  sessionEpoch: 1,
  pathname: "/plan-insights",
  isSessionCurrent: vi.fn((epoch: number) => epoch === 1),
  rawRoute: vi.fn(), mileSplits: vi.fn(), delta: vi.fn(), physiology: vi.fn(),
  vo2: vi.fn(async () => ({ entries: [], docsRead: 0 })),
  stream: vi.fn(async () => ({ samples: [], chunks: 0 })),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "u1" }, sessionEpoch: h.sessionEpoch, isSessionCurrent: h.isSessionCurrent }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => null, useRouter: () => ({ push: vi.fn() }), usePathname: () => h.pathname }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => unknown) => loader.toString().includes("PlanAdherenceChart")
    ? function ObservedMileageChart({ data }: { data: { planned: number; actual: number | null }[] }) {
        return <output aria-label="Weekly chart input">{JSON.stringify(data)}</output>;
      }
    : () => null,
}));
vi.mock("next/link", () => ({
  default: ({ href, onNavigate, children, className, "data-activity-return": returnKey }: React.ComponentProps<"a"> & {
    onNavigate?: () => void; "data-activity-return"?: string;
  }) => <a href={href} className={className} data-activity-return={returnKey} onClick={(event) => {
    event.preventDefault();
    onNavigate?.();
    if (href) window.history.pushState(null, "", href);
  }}>{children}</a>,
}));
vi.mock("@/services/healthWorkouts", () => ({ fetchHealthWorkouts: h.workouts, fetchHealthWorkoutsInRange: h.delta }));
vi.mock("@/services/plans", () => ({ fetchPlans: h.plans }));
vi.mock("@/services/races", () => ({ fetchRaces: h.races }));
vi.mock("@/services/workoutOverrides", () => ({ fetchAllOverrides: h.overrides }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: h.settings }));
// Keep the real hydration hook, but never initialize a Firestore read for optional evidence.
vi.mock("@/services/physiologyEvidenceFirestore", () => ({
  fetchVo2EvidenceWindow: h.vo2,
  fetchHrStreamBounded: h.stream,
}));
vi.mock("@/hooks/usePhysiologyEvidence", async importOriginal => {
  const actual = await importOriginal<typeof import("@/hooks/usePhysiologyEvidence")>();
  return { ...actual, usePhysiologyEvidence(args: Parameters<typeof actual.usePhysiologyEvidence>[0]) {
    h.physiology(args.enabled);
    return actual.usePhysiologyEvidence(args);
  } };
});
vi.mock("@/services/fastFinishSplits", () => ({ hydrateFastFinishSplits: h.hydrate }));
vi.mock("@/utils/routeCache", () => ({ getRouteCacheEpoch: () => 0, getRoutePoints: h.rawRoute }));
vi.mock("@/utils/mileSplitsCache", () => ({ getMileSplits: h.mileSplits }));
vi.mock("@/utils/bestEffortExtraction", async importOriginal => {
  const actual = await importOriginal<typeof import("@/utils/bestEffortExtraction")>();
  return { ...actual, buildBestEffortSegments: vi.fn(actual.buildBestEffortSegments) };
});

import { PlanCompletionSummary } from "@/components/PlanCompletionSummary";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import PlanInsightsPage from "../page";
import { currentFixture } from "@/utils/__tests__/fixtures/currentPerformanceFixture";
import { AppDataProvider, useAppData, type AppDataContextValue } from "@/contexts/AppDataContext";
import { buildBestEffortSegments } from "@/utils/bestEffortExtraction";
import { buildPlanAdherence } from "@/utils/planAdherence";
import { DEFAULT_MAX_HR, DEFAULT_RESTING_HR } from "@/utils/trainingLoad";

let root: Root;
let container: HTMLDivElement;
let appData: AppDataContextValue;
function Page() {
  const value = useAppData();
  React.useEffect(() => { appData = value; }, [value]);
  return <PlanInsightsPage />;
}
const run = (): HealthWorkout => ({
  workoutId: "run", isRunLike: true, hasRoute: true, startDate: new Date(),
  distanceMiles: 6, durationSeconds: 3600, avgPaceSecPerMile: 600,
  avgHeartRate: 150, displayType: "Run", activityType: "running",
} as HealthWorkout);
const race = (partial: Partial<Race> = {}): Race => ({
  id: "half", name: "Half", raceDate: "2099-01-01", raceDistance: "halfMarathon",
  isActive: true, createdAt: "", ...partial,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}
async function flush() { await act(async () => { await new Promise(res => setTimeout(res, 0)); }); }
async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
  await flush();
}
beforeEach(() => {
  vi.clearAllMocks();
  h.workouts.mockReset(); h.overrides.mockReset();
  window.history.replaceState(null, "", "/plan-insights");
  h.isSessionCurrent.mockImplementation(epoch => epoch === h.sessionEpoch);
  h.pathname = "/plan-insights";
  h.workouts.mockResolvedValue([run()]); h.plans.mockResolvedValue([]);
  h.races.mockResolvedValue([race()]); h.overrides.mockResolvedValue({}); h.settings.mockResolvedValue(null);
  h.hydrate.mockImplementation(async (_uid, runs) => ({ runs, routeFetches: 0 }));
});
afterEach(() => { act(() => root?.unmount()); container?.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("Plan Insights demand-gated fast-finish hydration", () => {
  it.each(["preview", "production"])("renders the summary panel with no legacy child hydration in %s", async deployment => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", "true");
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", deployment);
    await mount();
    expect(container.textContent).toContain("Current Half-Marathon Performance");
    expect(container.textContent).toContain("Training Progress");
    expect(container.textContent).toContain("Race-Day Forecast");
    expect(container.textContent).toContain("Historical Performance Timeline");
    expect(container.textContent).not.toContain("Race Predictions");
    expect(container.textContent).not.toContain("Pace Readiness");
    expect(h.hydrate).not.toHaveBeenCalled();
    expect(h.rawRoute).not.toHaveBeenCalled();
    expect(h.mileSplits).not.toHaveBeenCalled();
    expect(buildBestEffortSegments).not.toHaveBeenCalled();
  });

  it("enables Production display without an environment opt-in", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", undefined);
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    await mount();
    expect(container.textContent).not.toContain("Race Predictions");
    expect(container.textContent).toContain("Current Half-Marathon Performance");
    expect(h.hydrate).not.toHaveBeenCalled();
  });
  it("renders stored race evidence, canonical completed training and the goal without numerical forecasts in Production", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-25T16:00:00Z"));
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", undefined);
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    const completed = (id: string, date: string, miles: number, seconds = miles * 600): HealthWorkout => ({
      ...run(), workoutId: id, startDate: new Date(date + "T12:00:00Z"),
      endDate: new Date(Date.parse(date + "T12:00:00Z") + seconds * 1000),
      syncedAt: new Date(Date.parse(date + "T12:00:00Z") + seconds * 1000 + 1000),
      durationSeconds: seconds, distanceMiles: miles, distanceMeters: miles * 1609.344,
    });
    const april = completed("april-run", "2026-04-26", 13.2, 8130);
    april.endDate = new Date("2026-04-26T14:25:59Z");
    h.workouts.mockResolvedValue([april, completed("september-run", "2026-09-20", 13.2, 7871),
      completed("planned", "2026-10-19", 6), completed("unplanned", "2026-10-23", 4),
      completed("excluded", "2026-10-22", 11), completed("future", "2026-11-01", 50),
      { ...completed("unknown-distance", "2025-06-09", 1), distanceMiles: undefined },
      { ...completed("unknown-distance-older", "2019-08-10", 1), distanceMiles: 0 }]);
    h.overrides.mockResolvedValue({
      unplanned: { workoutId: "unplanned", isExcluded: false, distanceMilesOverride: 5, updatedAt: "2026-10-24T12:00:00Z" },
      excluded: { workoutId: "excluded", isExcluded: true, updatedAt: "2026-10-24T12:00:00Z" },
    });
    h.races.mockResolvedValue([
      race({ id: "april", name: "PNC Half Marathon", raceDate: "2026-04-26", isActive: false, createdAt: "2026-04-27T00:00:00Z", actualRunId: "april-run" }),
      race({ id: "september", name: "DC Half Marathon", raceDate: "2026-09-20", isActive: false, createdAt: "2026-09-21T00:00:00Z", actualRunId: "september-run" }),
      race({ id: "goal", name: "Rock and Roll Half Marathon", raceDate: "2027-03-20", linkedPlanId: "stored-plan", targetPaceSecondsPerMile: 600 }),
    ]);
    h.plans.mockResolvedValue([{ id: "stored-plan", name: "Stored plan", startDate: "2026-10-19", status: "active", isActive: true,
      weeks: [{ weekNumber: 1, entries: [{ id: "completed", weekIndex: 0, weekday: 1, dayOfWeek: 0, distanceMiles: 6, runType: "outdoor" }] },
        { weekNumber: 2, entries: [{ id: "future-plan", weekIndex: 1, weekday: 1, dayOfWeek: 0, distanceMiles: 100, runType: "outdoor" }] }] }]);
    await mount();
    const panel = container.querySelector('[data-testid="race-performance-experience"]')!;
    expect(panel).toBeTruthy();
    const text = panel.textContent;
    expect(text).toContain("PNC Half Marathon"); expect(text).toContain("Apr 26, 2026");
    expect(text).toContain("Recorded duration 2:15:30; elapsed 2:25:59");
    expect(text).toContain("DC Half Marathon"); expect(text).toContain("2:11:11");
    expect(text).toContain("Recorded, unverified"); expect(text).toContain("Official v2ExperimentalCurrent baseline estimateInsufficient evidence");
    expect(text).toContain("Race-day forecastWithheld"); expect(text).toContain("Rock and Roll Half Marathon");
    expect(text).toContain("Recent 4 weeks11.0"); expect(text).toContain("Completed sessions · 4 weeks2");
    expect(text).toContain("Longest recent run6.0 mi"); expect(text).toContain("Plan adherence: 1 of 1");
    expect(container.textContent).not.toContain("Race Predictions"); expect(container.textContent).not.toContain("Race-Day Projection");
    expect(container.textContent).not.toContain("Pace Readiness"); expect(container.textContent).not.toContain("R²");
    expect(h.hydrate).not.toHaveBeenCalled(); expect(h.rawRoute).not.toHaveBeenCalled(); expect(h.mileSplits).not.toHaveBeenCalled();
    expect(buildBestEffortSegments).not.toHaveBeenCalled();
  });

  it("selects the working numerical experiment from parent collections in actual Production Plan Insights", async () => {
    const input = currentFixture(1.5, 4, 9);
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(input.asOf));
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", undefined);
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    h.workouts.mockResolvedValue(input.workouts); h.races.mockResolvedValue(input.races);
    await mount();
    expect(container.querySelector('[data-testid="experimental-current-estimate"]')?.textContent).toContain("~2:09");
    expect(container.querySelector('[data-testid="experimental-current-estimate"]')?.textContent).toContain("~9:50/mi");
    expect(container.querySelector('[data-testid="experimental-current-estimate"]')?.textContent).toContain("(2:11:11, recorded, unverified)");
    expect(container.querySelector('[data-testid="experimental-current-estimate"]')?.textContent).toContain("Calculated as of:Oct 26, 2026");
    expect(container.textContent).toContain("2:11:11"); expect(container.textContent).not.toContain("Performance Evidence");
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="view-estimate-details"]')!.click());
    const dialog = document.querySelector('[data-testid="estimate-details-dialog"]')!;
    expect(dialog.querySelector('[data-testid="estimate-breakdown"]')?.textContent).toContain("Historical raceRecorded, unverified2:11:11");
    // The adjustment rounds independently; subtracting the rounded finish times would incorrectly give −2.
    expect(dialog.querySelector('[data-testid="training-adjustment"]')?.textContent).toContain("−3 minEstimated faster");
    expect(dialog.querySelector('[data-testid="adjustment-reason"]')?.textContent).toContain("Sustained volume and frequency");
    expect(dialog.textContent).toContain("Estimate methodology"); expect(dialog.textContent).not.toContain("Saved Performance Evidence");
    expect(container.textContent).toContain("Race-day forecastWithheld");
    expect(h.hydrate).not.toHaveBeenCalled(); expect(h.rawRoute).not.toHaveBeenCalled(); expect(h.mileSplits).not.toHaveBeenCalled();
    expect(buildBestEffortSegments).not.toHaveBeenCalled();
  });

  it.each([
    { races: [] },
    { races: [race({ raceDistance: "5k" })] },
    { races: [race({ raceDistance: "custom", customDistanceMiles: 10 })] },
  ])(
    "does no child hydration without a half-or-longer consumer ($races)", async ({ races }) => {
      h.races.mockResolvedValue(races);
      await mount();
      expect(h.hydrate).not.toHaveBeenCalled();
    }
  );

  it.each(["halfMarathon", "marathon"] as const)("hydrates a settled %s prediction with deliberate default anchors", async raceDistance => {
    h.races.mockResolvedValue([race({ raceDistance })]);
    await mount();
    expect(h.hydrate).toHaveBeenCalledOnce();
    expect(h.hydrate).toHaveBeenCalledWith("u1", [expect.objectContaining({ workoutId: "run" })], {
      maxHr: DEFAULT_MAX_HR, restingHr: DEFAULT_RESTING_HR,
      isCurrent: expect.any(Function),
    });
  });

  it("waits for settings and then hydrates with authoritative anchors", async () => {
    const settings = deferred<UserSettings>();
    h.settings.mockReturnValue(settings.promise);
    await mount();
    expect(h.hydrate).not.toHaveBeenCalled();
    settings.resolve({ maxHeartRate: 175, restingHeartRate: 65 } as UserSettings);
    await flush();
    expect(h.hydrate).toHaveBeenCalledWith("u1", expect.any(Array), { maxHr: 175, restingHr: 65, isCurrent: expect.any(Function) });
  });

  it("blocks hydration after failed settings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.settings.mockRejectedValue(new Error("unavailable"));
    await mount();
    expect(h.hydrate).not.toHaveBeenCalled();
  });

  it.each(["plans", "races", "overrides", "workouts"] as const)("waits while required %s remain unresolved", async source => {
    const pending = deferred<never[]>();
    h[source].mockReturnValue(pending.promise);
    await mount();
    expect(h.hydrate).not.toHaveBeenCalled();
    pending.resolve([]);
  });

  it("rejects in-flight and already-settled hydration from a previous race selection", async () => {
    h.races.mockResolvedValue([race(), race({ id: "other", name: "Other half", raceDate: "2099-02-01", isActive: false })]);
    const old = deferred<{ runs: HealthWorkout[] }>();
    h.hydrate.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ runs: [{ ...run(), workoutId: "new-result" }] });
    await mount();
    await act(async () => {
      const picker = container.querySelector<HTMLSelectElement>("#race-picker")!;
      picker.value = "other";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(h.hydrate).toHaveBeenCalledTimes(2);
    expect(vi.mocked(buildBestEffortSegments).mock.lastCall?.[0][0].workoutId).toBe("new-result");
    old.resolve({ runs: [{ ...run(), workoutId: "retired-result" }] });
    await flush();
    expect(vi.mocked(buildBestEffortSegments).mock.lastCall?.[0][0].workoutId).toBe("new-result");
    // Moving to a short race stops hydration and does not reuse half evidence.
    await act(async () => appData.patchRaces(prev => prev.map(r => r.id === "other" ? { ...r, raceDistance: "5k" } : r)));
    await flush();
    expect(h.hydrate).toHaveBeenCalledTimes(2);
  });

  it("rejects prior anchor/input hydration while the latest request is still pending", async () => {
    const old = deferred<{ runs: HealthWorkout[] }>();
    const current = deferred<{ runs: HealthWorkout[] }>();
    h.hydrate.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    await mount();
    h.settings.mockResolvedValue({ maxHeartRate: 175, restingHeartRate: 65 });
    await act(async () => appData.refreshSettings());
    expect(h.hydrate).toHaveBeenCalledTimes(2);
    old.resolve({ runs: [{ ...run(), workoutId: "retired" }] });
    await flush();
    expect(vi.mocked(buildBestEffortSegments).mock.lastCall?.[0][0].workoutId).toBe("run");
    current.resolve({ runs: [{ ...run(), workoutId: "current" }] });
    await flush();
    expect(vi.mocked(buildBestEffortSegments).mock.lastCall?.[0][0].workoutId).toBe("current");
  });

  it("retires child acquisition on navigation and synchronous auth invalidation", async () => {
    await mount();
    const isCurrent = h.hydrate.mock.calls[0][2].isCurrent as () => boolean;
    expect(isCurrent()).toBe(true);
    h.isSessionCurrent.mockReturnValue(false);
    expect(isCurrent()).toBe(false);
    h.isSessionCurrent.mockReturnValue(true);
    await act(async () => root.unmount());
    expect(isCurrent()).toBe(false);
  });

  it.each(["navigation", "auth session", "retained route"])("does not initiate raw GPS when %s retires a mounted page's real pending hydration", async retirement => {
    const actual = await vi.importActual<typeof import("@/services/fastFinishSplits")>("@/services/fastFinishSplits");
    h.hydrate.mockImplementation(actual.hydrateFastFinishSplits);
    const prefilter = deferred<{ id: string; mile: number; avgBpm: number; sampleCount: number }[]>();
    h.mileSplits.mockReturnValue(prefilter.promise);
    await mount();
    expect(h.mileSplits).toHaveBeenCalledOnce();
    expect(h.rawRoute).not.toHaveBeenCalled();
    if (retirement === "navigation") await act(async () => root.unmount());
    else if (retirement === "retained route") {
      h.pathname = "/personal-insights";
      await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    }
    else h.isSessionCurrent.mockReturnValue(false);
    prefilter.resolve([{ id: "0", mile: 1, avgBpm: 190, sampleCount: 10 }]);
    await flush();
    expect(h.rawRoute).not.toHaveBeenCalled();
  });

  it("does not begin hydration while Plan Insights is retained under another pathname", async () => {
    h.pathname = "/personal-insights";
    await mount();
    expect(h.hydrate).not.toHaveBeenCalled();
  });
});

describe("Plan Insights plan start warning", () => {
  const WARNING = "Plan Insights: could not resolve plan start date, falling back to 30-day window";
  const linked = (startDate: string): RunningPlan => ({
    id: "linked", name: "Linked plan", planType: "running", status: "active", isActive: true,
    startDate, createdAt: "", updatedAt: "", weeks: [],
  });

  it("stays quiet while the plan is loading and once it loads with a start date", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plans = deferred<RunningPlan[]>();
    h.plans.mockReturnValue(plans.promise);
    h.races.mockResolvedValue([race({ linkedPlanId: "linked" })]);
    await mount();
    expect(warn).not.toHaveBeenCalledWith(WARNING);
    plans.resolve([linked("2026-10-12")]);
    await flush();
    expect(warn).not.toHaveBeenCalledWith(WARNING);
  });

  it("still warns for a loaded plan whose start date cannot be resolved", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.plans.mockResolvedValue([linked("")]);
    h.races.mockResolvedValue([race({ linkedPlanId: "linked" })]);
    await mount();
    expect(warn).toHaveBeenCalledWith(WARNING);
  });
});

describe("Plan Insights session review entry point", () => {
  function fixtures() {
    const entry = (id: string, weekIndex: number, weekday: number, extra: Partial<PlannedRunEntry> = {}): PlannedRunEntry => ({
      id, weekIndex, weekday, dayOfWeek: weekday - 1, runType: "outdoor",
      description: id, distanceMiles: 5, targetHeartRate: 135, targetPaceSecondsPerMile: 600, ...extra,
    });
    const plan: RunningPlan = {
      id: "linked", name: "October plan", status: "active", isActive: true,
      startDate: "2026-10-12", createdAt: "", updatedAt: "",
      weeks: [{ weekNumber: 1, entries: [
        entry("Within grace", 0, 1), entry("Past partial", 0, 3), entry("Past missed", 0, 5),
      ] }, { weekNumber: 2, entries: [
        entry("Current HR", 1, 1), entry("Pending workout", 1, 3), entry("Scheduled long", 1, 6, { runType: "longRun" }),
      ] }],
    };
    const recorded = (id: string, date: string, miles: number, seconds: number, hr: number): HealthWorkout => ({
      ...run(), workoutId: id, startDate: new Date(date + "T12:00:00Z"),
      distanceMiles: miles, durationSeconds: seconds, avgPaceSecPerMile: seconds / miles,
      avgHeartRate: hr, sourceName: "Synthetic Apple Watch",
    });
    h.plans.mockResolvedValue([plan]);
    h.races.mockResolvedValue([
      race({ id: "default", name: "Other race" }),
      race({ id: "report", name: "Review race", raceDate: "2026-11-01", linkedPlanId: plan.id, isActive: false }),
    ]);
    h.workouts.mockResolvedValue([
      recorded("grace", "2026-10-12", 5, 3000, 137),
      recorded("prior/run", "2026-10-14", 4, 2520, 138),
      recorded("current", "2026-10-19", 5, 3000, 138),
      recorded("excluded", "2026-10-16", 5, 3000, 150),
    ]);
    h.overrides.mockResolvedValue({
      excluded: { workoutId: "excluded", isExcluded: true, updatedAt: "2026-10-17T12:00:00Z" },
    });
  }

  it("shows exact current and earlier exceptions, selects the row, and restores its recording link on Back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-21T16:00:00Z"));
    fixtures();
    await mount();
    const picker = () => container.querySelector<HTMLSelectElement>("#race-picker")!;
    await act(async () => {
      picker().value = "report";
      picker().dispatchEvent(new Event("change", { bubbles: true }));
    });
    const review = () => container.querySelector<HTMLElement>('[aria-labelledby="sessions-to-review"]')!;
    expect(review().textContent).toContain("Current HR");
    expect(review().textContent).toContain("Avg 138");
    expect(review().textContent).toContain("Pending today");
    expect(review().textContent).toContain("Scheduled long");
    expect(review().textContent).not.toContain("Within grace");
    const earlier = review().querySelector("details")!;
    expect(earlier.open).toBe(false);
    expect(earlier.textContent).toContain("Past partial");
    expect(earlier.textContent).toContain("Slower than target pace");
    expect(earlier.textContent).toContain("Past missed");
    expect(earlier.textContent).not.toContain("excluded");
    await act(async () => { earlier.open = true; earlier.dispatchEvent(new Event("toggle", { bubbles: true })); });
    const prior = Array.from(earlier.querySelectorAll("button")).find((button) => button.textContent?.includes("Past partial"))!;
    await act(async () => prior.click());
    const row = () => container.querySelector<HTMLElement>('[data-activity-return="plan-session:0:Past partial"]')!;
    const link = () => row().querySelector<HTMLAnchorElement>("a")!;
    expect(document.activeElement).toBe(row());
    expect(link().getAttribute("href")).toBe("/runs/prior%2Frun");
    expect(link().textContent).toContain("Synthetic Apple Watch");
    await act(async () => link().click());
    expect(window.location.pathname).toBe("/runs/prior%2Frun");
    await act(async () => root.render(<div>Synthetic Run Detail</div>));
    window.history.back();
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    await flush();
    expect(picker().value).toBe("report");
    expect(review().querySelector("details")?.open).toBe(true);
    expect(document.activeElement).toBe(link());
  });
});


describe("Plan Insights verified mileage", () => {
  const planEntry = (id: string, weekIndex: number, weekday: number, distanceMiles: number): PlannedRunEntry => ({
    id, weekIndex, weekday, dayOfWeek: weekday - 1, runType: "outdoor", distanceMiles,
    description: `Session ${weekIndex + 1}`, targetPaceSecondsPerMile: 600,
  });
  const observed = (id: string, date: string, distanceMiles: number, extra: Partial<HealthWorkout> = {}): HealthWorkout => ({
    ...run(), workoutId: id, startDate: new Date(`${date}T12:00:00Z`), endDate: new Date(`${date}T13:00:00Z`),
    distanceMiles, durationSeconds: distanceMiles * 600, ...extra,
  });

  function setReport({
    workouts = [], raceDate = "2026-11-08",
    entries = [planEntry("first", 0, 1, 5), planEntry("second", 1, 1, 7)],
  }: { workouts?: HealthWorkout[]; raceDate?: string; entries?: PlannedRunEntry[] } = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-21T16:00:00Z"));
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    const plan: RunningPlan = {
      id: "mileage-plan", name: "Synthetic mileage plan", status: "active", isActive: true,
      startDate: "2026-10-12", createdAt: "", updatedAt: "",
      weeks: [0, 1].map((weekIndex) => ({ weekNumber: weekIndex + 1, entries: entries.filter((entry) => entry.weekIndex === weekIndex) })),
    };
    h.plans.mockResolvedValue([plan]);
    h.races.mockResolvedValue([race({ id: "mileage-race", name: "Synthetic mileage race", raceDate, linkedPlanId: plan.id })]);
    h.workouts.mockResolvedValue(workouts);
    return plan;
  }

  const report = () => container.querySelector<HTMLElement>('[aria-label="Linked plan report"]')!;
  const chart = () => JSON.parse(report().querySelector('[aria-label="Weekly chart input"]')!.textContent!) as { planned: number; actual: number | null }[];
  const week = (number: number) => [...report().querySelectorAll<HTMLButtonElement>("tbody button")]
    .find((button) => button.textContent?.startsWith(`Week ${number}`))!.closest("tr")!;
  function mileageCell(number: number) {
    return week(number).cells[1].textContent?.trim();
  }
  const currentProgress = () => [...report().querySelectorAll("p")].find((item) => item.textContent?.includes("This Week to Date"))!.parentElement!.textContent;

  const retryActuals = () => [...container.querySelectorAll("button")].find(b => b.textContent === "Retry actuals");
  async function focusOverlap() {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.setSystemTime(Date.now() + 31_000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  }

  it("labels the last verified week during a same-day overlap and retires it on withdrawal", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    const pending = deferred<HealthWorkout[]>();
    h.delta.mockImplementationOnce((_uid, _start, _end, options) => {
      options.onHistory({ rawCount: 1, withdrawnIds: ["apple"] });
      return pending.promise;
    });
    await focusOverlap();
    expect(h.delta).toHaveBeenCalledOnce();
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(week(1).textContent).toContain("1/1 matched");
    expect(report().querySelector("#weekly-actuals-notice")?.textContent).toMatch(/refreshing/i);
    await act(async () => pending.resolve([]));
    expect(mileageCell(1)).toContain("5.0 / 0.0");
    expect(week(1).textContent).toContain("0/1 matched");
    expect(report().querySelector("#weekly-actuals-notice")).toBeNull();
  });

  it("keeps the pending Plan display exception out of Training quality and retires it on return", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    const pending = deferred<HealthWorkout[]>();
    h.delta.mockReturnValueOnce(pending.promise);
    await focusOverlap();
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    const views = container.querySelectorAll<HTMLButtonElement>('[aria-label="Plan Insights view"] button');
    await act(async () => views[1].click());
    expect(container.textContent).toContain("Loading workout history");
    expect(container.textContent).not.toContain("Zone coverage");
    await act(async () => views[0].click());
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => pending.resolve([]));
    expect(mileageCell(1)).toContain("5.0 / 5.0");
  });

  it("never carries verified credit across a correction during a pending overlap", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    const pending = deferred<HealthWorkout[]>();
    h.delta.mockReturnValueOnce(pending.promise);
    await focusOverlap();
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    await act(async () => appData.patchOverrides(() => ({ apple: { isExcluded: true } })));
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => pending.resolve([]));
    expect(mileageCell(1)).toContain("5.0 / 0.0");
  });

  it.each(["workouts", "overrides"] as const)("bounds a hung %s read, retries in place and ignores the retired result", async source => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    const pending = deferred<unknown>();
    h[source].mockReturnValueOnce(pending.promise);
    const now = Date.now();
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    await act(async () => vi.advanceTimersByTimeAsync(30_001));
    expect(retryActuals()).toBeDefined();
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => retryActuals()!.click());
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    await act(async () => pending.resolve(source === "workouts" ? [] : { apple: { isExcluded: true } }));
    await act(async () => vi.advanceTimersByTimeAsync(90_000));
    expect(h[source]).toHaveBeenCalledTimes(2);
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(retryActuals()).toBeUndefined();
  });

  it("drops the last verified snapshot after a failed overlap and refuses an offline manual retry", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    h.delta.mockRejectedValueOnce(Error("failed overlap"));
    await focusOverlap();
    expect(mileageCell(1)).toBe("5.0 / —");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await act(async () => retryActuals()!.click());
    expect(report().textContent).toContain("offline");
    expect(h.workouts).toHaveBeenCalledOnce();
    online.mockReturnValue(true);
    await act(async () => retryActuals()!.click());
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(document.activeElement?.id).toBe("actuals-heading");
    expect(h.workouts).toHaveBeenCalledTimes(2);
  });

  it.each(["plans", "races"] as const)("retires unverified %s scope and restores it on a targeted retry", async source => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    h[source].mockRejectedValueOnce(Error("unconfirmed scope"));
    await act(async () => source === "plans" ? appData.refreshPlans() : appData.refreshRaces());
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => retryActuals()!.click());
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(h.workouts).toHaveBeenCalledOnce();
    expect(h.overrides).toHaveBeenCalledOnce();
    expect(h[source]).toHaveBeenLastCalledWith("u1", { serverOnly: true });
  });

  it("invalidates pending overlap credit as soon as a mutation queues a full read", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    const delta = deferred<HealthWorkout[]>();
    const full = deferred<HealthWorkout[]>();
    h.delta.mockReturnValueOnce(delta.promise);
    h.workouts.mockReturnValueOnce(full.promise);
    await focusOverlap();
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    let queued!: Promise<void>;
    act(() => { queued = appData.refreshWorkouts({ afterMutation: true }); });
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => delta.resolve([observed("stale", "2026-10-13", 9)]));
    expect(appData.workouts.map(w => w.workoutId)).not.toContain("stale");
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => { full.resolve([]); await queued; });
    expect(week(1).textContent).toContain("0/1 matched");
  });

  it("does not lend a retained result to a remounted page with an overlap still pending", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    await mount();
    const delta = deferred<HealthWorkout[]>();
    h.delta.mockReturnValueOnce(delta.promise);
    await focusOverlap();
    await act(async () => root.render(<AppDataProvider uid="u1"><div /></AppDataProvider>));
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => delta.resolve([]));
    expect(mileageCell(1)).toContain("5.0 / 5.0");
  });


  it("keeps manual retry focus and the mounted weekly schedule while recovering a failed cold workout read", async () => {
    setReport();
    h.workouts.mockRejectedValueOnce(Error("cold start"));
    await mount();
    const recovery = deferred<HealthWorkout[]>();
    h.workouts.mockReturnValueOnce(recovery.promise);
    await act(async () => retryActuals()!.click());
    expect(document.activeElement?.id).toBe("actuals-heading");
    expect(retryActuals()).toBeUndefined();
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => recovery.resolve([observed("apple", "2026-10-12", 5)]));
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(document.activeElement?.id).toBe("actuals-heading");
  });

  it("offers a full retry for capped history without treating it as zero or polling", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    h.workouts.mockImplementationOnce((_uid, options) => {
      options.onHistory({ rawCount: 1000, withdrawnIds: [] });
      return Promise.resolve([]);
    });
    await mount();
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(retryActuals()).toBeDefined();
    await act(async () => retryActuals()!.click());
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(h.workouts).toHaveBeenCalledTimes(2);
    expect(h.overrides).toHaveBeenCalledOnce();
  });


  it.each(["workouts", "overrides"] as const)("shows the plan and withholds actuals when the %s fetch fails", async (source) => {
    setReport({ workouts: [observed("stale", "2026-10-12", 5)] });
    h[source].mockRejectedValue(new Error("synthetic read failure"));
    await mount();
    expect(report().textContent).toContain("Actual mileage and comparisons are unavailable");
    expect(currentProgress()).toContain("7.0 mi scheduled · actual unavailable");
    expect(chart().map(({ planned, actual }) => [planned, actual])).toEqual([[5, null], [7, null]]);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(mileageCell(2)).toBe("7.0 / —");
    expect(report().textContent).not.toContain("· Missed");
    expect(container.textContent).not.toContain("Recorded mileage change:");
    expect(container.textContent).not.toContain("Completed sessions · 4 weeks0");
  });

  it("bounds consecutive failures, skips offline and hidden resumes and cleans up the retained route", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const docAdd = vi.spyOn(document, "addEventListener");
    const docRemove = vi.spyOn(document, "removeEventListener");
    h.overrides.mockRejectedValue(Error("offline"));
    await mount();
    const resume = () => act(async () => { window.dispatchEvent(new Event("online")); });
    await resume();
    online.mockReturnValue(true);
    visible.mockReturnValue("hidden");
    await resume();
    visible.mockReturnValue("visible");
    await act(async () => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false })); });
    expect(h.overrides).toHaveBeenCalledOnce();
    await resume();
    await resume();
    await resume();
    expect(h.overrides).toHaveBeenCalledTimes(2);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(week(1).textContent).not.toContain("0/1 matched");
    const listeners = add.mock.calls.filter(([event]) => event === "online");
    expect(listeners).toHaveLength(1);
    const retry = listeners[0][1];
    expect(add).toHaveBeenCalledWith("pageshow", retry);
    expect(docAdd).toHaveBeenCalledWith("visibilitychange", retry);
    h.pathname = "/runs";
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    expect(remove).toHaveBeenCalledWith("online", retry);
    expect(remove).toHaveBeenCalledWith("pageshow", retry);
    expect(docRemove).toHaveBeenCalledWith("visibilitychange", retry);
    vi.setSystemTime(Date.now() + 31_000);
    await resume();
    expect(h.overrides).toHaveBeenCalledTimes(2);
    h.overrides.mockResolvedValue({});
    h.pathname = "/plan-insights";
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(h.overrides).toHaveBeenCalledTimes(3);
    for (const source of [h.workouts, h.plans, h.races, h.settings]) expect(source).toHaveBeenCalledOnce();
  });

  it("shares the recovery floor across rapid route remounts and rejects a retired owner's pending retry", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    h.overrides.mockRejectedValue(Error("offline"));
    await mount();
    for (let i = 0; i < 3; i++) {
      await act(async () => root.render(<AppDataProvider uid="u1"><div /></AppDataProvider>));
      await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    }
    expect(h.overrides).toHaveBeenCalledTimes(2);
    expect(h.workouts).toHaveBeenCalledOnce();
    vi.setSystemTime(Date.now() + 31000);
    const old = deferred<Record<string, unknown>>();
    h.overrides.mockReturnValueOnce(old.promise);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(h.overrides).toHaveBeenCalledTimes(3);
    h.overrides.mockResolvedValue({});
    await act(async () => root.render(<AppDataProvider uid="u2"><Page /></AppDataProvider>));
    await act(async () => old.resolve({ apple: { isExcluded: true } }));
    expect(h.overrides).toHaveBeenLastCalledWith("u2");
    expect(appData.overrides).toEqual({});
    expect(mileageCell(1)).toContain("5.0 / 5.0");
  });

  it("retries a late startup failure once after reconnect without polling or a second event", async () => {
    setReport({ workouts: [observed("apple", "2026-10-12", 5)] });
    let fail!: () => void;
    h.overrides.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(Error("late")); }));
    h.overrides.mockRejectedValueOnce(Error("still offline"));
    await mount();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(h.overrides).toHaveBeenCalledOnce();
    const now = Date.now();
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
    await act(async () => fail());
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(h.overrides).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(120000));
    expect(h.overrides).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(h.overrides).toHaveBeenCalledTimes(3);
    expect(mileageCell(1)).toContain("5.0 / 5.0");
  });

  it("retries only a failed overlap on a visible return and restores confirmed zero matches", async () => {
    setReport({});
    await mount();
    h.delta.mockRejectedValueOnce(Error("interrupted")).mockResolvedValue([]);
    for (const count of [1, 2]) {
      vi.setSystemTime(Date.now() + 31000);
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(h.delta).toHaveBeenCalledTimes(count);
      expect(mileageCell(1)).toContain(count === 1 ? "5.0 / —" : "5.0 / 0.0");
    }
    expect(week(1).textContent).toContain("0/1 matched");
    expect(h.workouts).toHaveBeenCalledOnce();
    expect(h.overrides).toHaveBeenCalledOnce();
  });

  it("reconciles a pre-Garmin week and a corrected mixed week with Calendar by exact ID", async () => {
    const plan = setReport({ entries: [
      planEntry("first", 0, 1, 4), planEntry("second", 1, 1, 5), planEntry("third", 1, 3, 3),
    ], workouts: [
      observed("old", "2026-10-12", 4, { sourceName: "Apple Watch" }),
      observed("bonus", "2026-10-16", 2),
      observed("a", "2026-10-19", 4), observed("copy", "2026-10-19", 4),
      observed("g", "2026-10-21", 3, { sourceProvider: "garmin", sourceName: "Garmin" }),
    ] });
    h.overrides.mockResolvedValue({ a: { distanceMilesOverride: 5 }, copy: { isExcluded: true } });
    await mount();
    const { buildCalendarEvents } = await import("@/utils/planCalendar");
    const { selectEffectiveWorkouts } = await import("@/utils/selectActiveWorkouts");
    const events = buildCalendarEvents([plan], selectEffectiveWorkouts(appData.workouts, appData.overrides))
      .filter(e => e.kind === "planned-running" && e.activity);
    expect(events.map(e => e.activity?.workoutId)).toEqual(["old", "a", "g"]);
    expect(events.map(e => e.activity?.distanceMiles)).toEqual([4, 5, 3]);
    expect(mileageCell(1)).toContain("4.0 / 4.0");
    expect(week(1).textContent).toContain("1/1 matched");
    expect(week(1).cells[2].textContent).toContain("10:00");
    expect(mileageCell(2)).toContain("8.0 / 8.0");
    expect(week(2).cells[2].textContent).toContain("8:45");
    expect(week(2).textContent).toContain("2/2 matched");
    expect(chart().map(row => row.actual)).toEqual([6, 8]);
    expect(h.workouts).toHaveBeenCalledOnce();
    expect(h.delta).not.toHaveBeenCalled();
  });

  it.each(["online", "pageshow", "visibilitychange"])("recovers failed corrections on %s without a reload", async event => {
    setReport({ workouts: [observed("apple", "2026-10-12", 4)] });
    h.overrides.mockRejectedValueOnce(new Error("interrupted"));
    await mount();
    expect(mileageCell(1)).toBe("5.0 / —");
    const pending = deferred<Record<string, unknown>>();
    h.overrides.mockReturnValueOnce(pending.promise);
    const resume = () => event === "visibilitychange" ? document.dispatchEvent(new Event(event))
      : window.dispatchEvent(event === "pageshow" ? Object.assign(new Event(event), { persisted: true }) : new Event(event));
    await act(async () => { resume(); resume(); });
    expect(h.overrides).toHaveBeenCalledTimes(2);
    expect(report().querySelector("#weekly-actuals-notice")?.textContent).toContain("Waiting for workout records");
    expect(report().querySelector("table")?.getAttribute("aria-describedby")).toBe("weekly-actuals-notice");
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => pending.resolve({ apple: { distanceMilesOverride: 5 } }));
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(report().querySelector("#weekly-actuals-notice")).toBeNull();
    await act(async () => { resume(); });
    expect(h.overrides).toHaveBeenCalledTimes(2);
    expect(h.workouts).toHaveBeenCalledTimes(1);
  });

  it("recovers on return to the same provider and recomputes a revised schedule", async () => {
    const plan = setReport({ workouts: [observed("early", "2026-10-12", 5)] });
    h.overrides.mockRejectedValueOnce(new Error("connection lost"));
    await mount();
    expect(mileageCell(1)).toBe("5.0 / —");
    await act(async () => root.render(<AppDataProvider uid="u1"><div /></AppDataProvider>));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(h.overrides).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    expect(mileageCell(1)).toContain("5.0 / 5.0");
    expect(h.workouts).toHaveBeenCalledTimes(1);
    const revised = { ...plan.weeks[0], entries: [planEntry("changed", 0, 5, 6)] };
    h.plans.mockResolvedValue([{ ...plan, weeks: [revised, plan.weeks[1]] }]);
    await act(async () => appData.refreshPlans());
    expect(mileageCell(1)).toContain("6.0 / 0.0");
    expect(week(1).textContent).toContain("0/1 matched");
    expect(chart()[0].actual).toBe(5);
    act(() => week(1).querySelector("button")!.click());
    expect(report().querySelector('#actual-planned a[href="/runs/early"]')).toBeNull();
  });

  it("restores a closed mixed-source week after interrupted startup and a delayed full read", async () => {
    setReport({ entries: [planEntry("a", 0, 1, 5), planEntry("g", 0, 3, 3), planEntry("next", 1, 1, 7)] });
    h.workouts.mockRejectedValueOnce(new Error("offline"));
    h.overrides.mockResolvedValue({ apple: { distanceMilesOverride: 5 }, duplicate: { isExcluded: true } });
    await mount();
    expect(mileageCell(1)).toBe("8.0 / —");
    const pending = deferred<HealthWorkout[]>();
    h.workouts.mockReturnValueOnce(pending.promise);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(container.querySelector("#actual-planned")).toBeNull();
    await act(async () => pending.resolve([
      observed("garmin", "2026-10-14", 3, { sourceProvider: "garmin", sourceName: "Garmin" }),
      observed("apple", "2026-10-12", 4, { sourceName: "Apple Health" }),
      observed("duplicate", "2026-10-12", 4),
    ]));
    expect(mileageCell(1)).toContain("8.0 / 8.0");
    expect(week(1).cells[2].textContent).toContain("8:45");
    expect(week(1).textContent).toContain("2/2 matched");
    expect(chart().map(row => row.actual)).toEqual([8, 0]);
    act(() => week(1).querySelector("button")!.click());
    for (const id of ["apple", "garmin"]) expect(report().querySelectorAll(`#actual-planned a[href="/runs/${id}"]`)).toHaveLength(1);
    expect(report().querySelector('a[href="/runs/duplicate"]')).toBeNull();
  });

  it("keeps partial-history observations separate from current and closed-week totals", async () => {
    const workouts = [observed("recorded", "2026-10-19", 7),
      ...Array.from({ length: 999 }, (_, i) => observed(`other-${i}`, "2026-10-18", 0, {
        isRunLike: false, durationSeconds: 600, activityType: "yoga",
      }))];
    setReport({ workouts });
    await mount();
    expect(appData.workoutsHistoryComplete).toBe(false);
    expect(report().textContent).toContain("loaded workout history is incomplete");
    expect(report().textContent).toContain("Observed match");
    expect(report().querySelector('a[href="/runs/recorded"]')).toBeTruthy();
    expect(report().textContent).not.toContain("· Missed");
    expect(chart().map((row) => row.actual)).toEqual([null, null]);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(mileageCell(2)).toBe("7.0 / —");
    expect(currentProgress()).toContain("actual unavailable");
    expect(container.textContent).not.toContain("Recorded mileage change:");
    h.workouts.mockResolvedValue([workouts[0], observed("older", "2026-10-12", 5)]);
    await act(async () => appData.refreshWorkouts());
    expect(chart().map(row => row.actual)).toEqual([5, 7]);
    expect(week(1).textContent).toContain("1/1 matched");
    expect(week(2).textContent).toContain("1/1 matched");
  });

  it("retains scheduled values for a week cut short by a past race and weeks beyond it", async () => {
    setReport({ raceDate: "2026-10-14", workouts: [observed("race-period", "2026-10-12", 5)] });
    await mount();
    expect(appData.workoutsHistoryComplete).toBe(true);
    expect(chart().map(({ planned, actual }) => [planned, actual])).toEqual([[5, null], [7, null]]);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(mileageCell(2)).toBe("7.0 / —");
    expect(report().textContent).toContain("Outside race report");
  });

  it("withholds totals when the same raw match reaches two weeks through a duplicate entry ID", async () => {
    const sunday = observed("shared", "2026-10-18", 5);
    const plan = setReport({ workouts: [sunday], entries: [planEntry("duplicate", 0, 1, 5), planEntry("duplicate", 1, 1, 7)] });
    expect(buildPlanAdherence(plan, [sunday], { maxHr: 185 }).weeks.map((row) => row.actualMiles)).toEqual([0, 0]);
    await mount();
    expect(report().textContent).toContain("assignments across plan weeks need review");
    expect(chart().map((row) => row.actual)).toEqual([null, null]);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(mileageCell(2)).toBe("7.0 / —");
    expect(report().querySelector('a[href="/runs/shared"]')).toBeNull();
    await showCompletion(plan);
    expect(container.textContent).toContain("assignments need review");
    expect(container.querySelector('[aria-label="Weekly chart input"]')).toBeNull();
  });

  it("reports the same corrected cross-week credit and genuine bonus in Plan Insights and completion", async () => {
    const primary = observed("sunday", "2026-10-18", 2, { sourceProvider: "apple" });
    const plan = setReport({ entries: [planEntry("monday", 1, 1, 5)], workouts: [
      primary, observed("garmin-extra", "2026-10-15", 3, { sourceProvider: "garmin" }),
      observed("gone", "2026-10-19", 8, { publicationStatus: "withdrawn" }),
      observed("excluded", "2026-10-19", 6),
    ] });
    h.overrides.mockResolvedValue({
      sunday: { workoutId: "sunday", distanceMilesOverride: 4, durationSecondsOverride: 2400 },
      excluded: { workoutId: "excluded", isExcluded: true },
    });
    await mount();
    expect(chart().map(row => row.actual)).toEqual([3, 4]);
    expect(mileageCell(2)).toContain("5.0 / 4.0");
    expect(currentProgress()).toContain("4.0 / 5.0 mi");
    expect(report().textContent).toContain("7.0 / 5.0 mi");
    expect(report().querySelector('a[href="/runs/sunday"]')).toBeTruthy();
    expect(primary.distanceMiles).toBe(2);
    await showCompletion(plan);
    expect(container.textContent).toContain("Mileage7.0 / 5.0");
    expect(container.textContent).toContain("Runs1 / 1");
    expect(completionChart()).toEqual([3, 4]);
  });

  const completionChart = () => JSON.parse(container.querySelector('[aria-label="Weekly chart input"]')!.textContent!)
    .map((point: { actual: number }) => point.actual);
  async function showCompletion(plan: RunningPlan) {
    const completed: RunningPlan = { ...plan, status: "completed", isActive: false };
    const rows = selectEffectiveWorkouts(appData.workouts, appData.overrides);
    await act(async () => root.render(<AppDataProvider uid="u1">
      <PlanCompletionSummary plan={completed} activities={rows} />
    </AppDataProvider>));
  }

  it("reports the Sunday recording as four miles only in Monday's week across both views", async () => {
    const plan = setReport({ workouts: [observed("early", "2026-10-18", 4)] });
    await mount();
    expect(chart().map(row => row.actual)).toEqual([0, 4]);
    expect(currentProgress()).toContain("4.0 / 7.0 mi");
    await showCompletion(plan);
    expect(completionChart()).toEqual([0, 4]);
    expect(container.textContent).toContain("Mileage4.0 / 12.0");
  });

  it("withholds incomplete completed-plan totals even with an observed match", async () => {
    const plan = setReport({ workouts: [observed("early", "2026-10-18", 4),
      ...Array.from({ length: 999 }, (_, i) => observed("other-" + i, "2026-10-12", 0, { isRunLike: false }))] });
    await mount();
    await showCompletion(plan);
    expect(container.textContent).toContain("Completion totals are unavailable");
    expect(container.querySelector('[aria-label="Weekly chart input"]')).toBeNull();
  });

  it("withholds duplicate recording identities from both summary charts", async () => {
    const run = observed("repeat", "2026-10-18", 4);
    const plan = setReport({ workouts: [run, { ...run }] });
    await mount();
    expect(chart().map(row => row.actual)).toEqual([null, null]);
    await showCompletion(plan);
    expect(container.textContent).toContain("assignments need review");
  });

  it("withholds a cross-week match when the matched entry is outside the race report", async () => {
    const sunday = observed("boundary", "2026-10-18", 5);
    const plan = setReport({ raceDate: "2026-10-18", workouts: [sunday] });
    expect(buildPlanAdherence(plan, [sunday], { maxHr: 185 }).weeks.map((row) => row.actualMiles)).toEqual([0, 5]);
    await mount();
    expect(report().textContent).toContain("assignments across plan weeks need review");
    expect(chart().map((row) => row.actual)).toEqual([null, null]);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(report().textContent).toContain("Outside race report");
  });

  it("preserves healthy matched and bonus mileage and an actual zero, then withholds retained data on a failed refresh", async () => {
    setReport({ workouts: [observed("matched", "2026-10-12", 6), observed("bonus", "2026-10-16", 2)] });
    await mount();
    expect(chart().map(({ planned, actual }) => [planned, actual])).toEqual([[5, 8], [7, 0]]);
    expect(mileageCell(1)).toMatch(/5\.0 \/ 6\.0\s*\+1\.0/);
    expect(mileageCell(2)).toBe("7.0 / 0.0");
    expect(report().textContent).toContain("1 / 1");
    expect(currentProgress()).toContain("0.0 / 7.0 mi");
    h.workouts.mockRejectedValueOnce(new Error("synthetic refresh failure"));
    await act(async () => appData.refreshWorkouts());
    expect(appData.sourceHasLoaded.workouts).toBe(true);
    expect(chart().map((row) => row.actual)).toEqual([null, null]);
    expect(mileageCell(1)).toBe("5.0 / —");
    expect(currentProgress()).toContain("actual unavailable");
  });
});

it("defaults to Plan and switches to quality without extra reads or race cutoff", async () => {
  h.races.mockResolvedValue([race({raceDate:"2020-01-01"})]);
  await mount();
  const group = container.querySelector('[aria-label="Plan Insights view"]')!;
  const [plan,quality] = group.querySelectorAll("button");
  expect(plan.getAttribute("aria-pressed")).toBe("true");
  const reads = () => [h.workouts,h.overrides,h.settings,h.rawRoute,h.mileSplits,h.hydrate].map(fn=>fn.mock.calls.length);
  const before = reads();
  await act(async () => quality.click());
  expect(quality.getAttribute("aria-pressed")).toBe("true");
  expect(container.textContent).toContain("0 of 1 runs");
  expect(container.textContent).toContain("in progress");
  expect(container.textContent).toContain("Zone coverage");
  expect(reads()).toEqual(before);
  await act(async () => plan.click());
  expect(container.querySelector('[aria-label="Training quality"]')).toBeNull();
});

describe("Training quality activity return and readiness", () => {
  const views = () => container.querySelectorAll<HTMLButtonElement>('[aria-label="Plan Insights view"] button');
  const quality = () => act(async () => views()[1].click());
  const card = () => container.querySelector<HTMLElement>('[data-kind="durability"]')!;
  const latest = () => card().querySelector<HTMLAnchorElement>("a")!;
  const readings = () => card().querySelectorAll<HTMLButtonElement>('[role="group"] button');
  function recorded(id: string, day: number, hrDriftPct: number) {
    return { ...run(), workoutId: id, displayType: "Outdoor Run", sourceName: "Synthetic Watch",
      startDate: new Date(2026, 9, day, 10), endDate: new Date(2026, 9, day, 11), hrDriftPct };
  }
  const rows = [recorded("new", 20, 1.5), recorded("old/id", 19, 0)];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 21, 12));
    h.workouts.mockResolvedValue(rows);
  });
  async function back(link: HTMLAnchorElement, change?: () => void) {
    await act(async () => link.click());
    await act(async () => root.render(<div>Run Detail</div>));
    window.history.back();
    change?.();
    await act(async () => root.render(<AppDataProvider uid="u1"><Page /></AppDataProvider>));
    await flush();
  }

  it("keeps reads and provider versions fixed on point, disclosure, focus and coverage changes", async () => {
    await mount();
    const snapshot = () => [...[h.workouts, h.plans, h.races, h.overrides, h.settings, h.delta, h.hydrate, h.rawRoute,
      h.mileSplits, h.vo2, h.stream].map(fn => fn.mock.calls.length),
      appData.workoutsMutationVersion, appData.workoutsFullReconciliationVersion];
    const before = snapshot();
    const original = appData.workouts;
    await quality();
    await act(async () => { readings()[0].focus(); readings()[0].click(); card().querySelector("summary")!.click(); });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
    const filter = container.querySelector("dialog select") as HTMLSelectElement;
    await act(async () => { filter.value = "missing"; filter.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(snapshot()).toEqual(before);
    expect(appData.workouts).toBe(original);
    expect(window.history.state?.activityReportReturn).toBeUndefined();
  });

  it("restores the selected recording, focus, disclosures and Plan scope without enabling physiology", async () => {
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    h.plans.mockResolvedValue([{ id: "linked", name: "Test", isActive: true, status: "active", startDate: "2026-10-12",
      weeks: [1, 2].map(weekNumber => ({ weekNumber, entries: [] })) }]);
    h.races.mockResolvedValue([race(), race({ id: "other", isActive: false, raceDate: "2026-10-18", linkedPlanId: "linked" })]);
    await mount();
    const picker = () => container.querySelector<HTMLSelectElement>("#race-picker")!;
    await act(async () => { picker().value = "other"; picker().dispatchEvent(new Event("change", { bubbles: true })); });
    const filters = () => container.querySelectorAll<HTMLSelectElement>("#intensity select");
    const week = () => container.querySelector<HTMLButtonElement>('[data-activity-return="week-0"]')!;
    await act(async () => { filters()[2].value = "Duration"; filters()[2].dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => week().click());
    const expanded = week().getAttribute("aria-expanded");
    await quality();
    expect(readings()).toHaveLength(2);
    await act(async () => { readings()[0].click(); card().querySelector("details")!.open = true; });
    expect(latest().getAttribute("href")).toBe("/runs/old%2Fid");
    await back(latest(), () => { h.physiology.mockClear(); h.hydrate.mockClear(); });
    expect(h.physiology.mock.calls.every(([enabled]) => !enabled)).toBe(true);
    expect(h.hydrate).not.toHaveBeenCalled();
    expect(views()[1].getAttribute("aria-pressed")).toBe("true");
    expect(readings()[0].getAttribute("aria-pressed")).toBe("true");
    expect(card().querySelector("details")!.open).toBe(true);
    expect(document.activeElement).toBe(latest());
    await act(async () => views()[0].click());
    expect(picker().value).toBe("other");
    expect(filters()[2].value).toBe("Duration");
    expect(week().getAttribute("aria-expanded")).toBe(expanded);
  });

  it("restores a coverage filter and its scroll panel without a transient fast-finish request", async () => {
    await mount();
    await quality();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
    const select = () => container.querySelector<HTMLSelectElement>("dialog select")!;
    await act(async () => { select().value = "missing"; select().dispatchEvent(new Event("change", { bubbles: true })); });
    const panel = () => container.querySelector<HTMLElement>("[data-activity-report-scroll]")!;
    panel().scrollTop = 70;
    await back(panel().querySelector("a")!, () => h.hydrate.mockClear());
    expect(select().value).toBe("missing");
    expect(panel().scrollTop).toBe(70);
    expect(document.activeElement).toBe(panel().querySelector("a"));
    expect(h.hydrate).not.toHaveBeenCalled();
  });

  it.each(["uid", "epoch", "fresh"])("does not restore a retired %s scope", async mode => {
    await mount();
    await quality();
    await back(latest(), () => {
      const saved = window.history.state.activityReportReturn;
      if (mode === "uid") saved.uid = "retired";
      if (mode === "epoch") saved.scope.sessionEpoch = -1;
      window.history.replaceState(mode === "fresh" ? null : { activityReportReturn: saved }, "", "/plan-insights");
    });
    expect(views()[0].getAttribute("aria-pressed")).toBe("true");
    expect(card()).toBeNull();
  });

  it.each(["workouts", "settings", "overrides"] as const)("hides retained evidence during a pending and failed %s refresh", async source => {
    await mount();
    await quality();
    expect(card().textContent).toContain("+1.5%");
    let reject!: (reason: Error) => void;
    h[source].mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
    const refresh = { workouts: appData.refreshWorkouts, settings: appData.refreshSettings, overrides: appData.refreshOverrides }[source];
    let result!: Promise<void>;
    await act(async () => { result = refresh(); });
    expect(card()).toBeNull();
    expect(container.textContent).not.toContain("Zone coverage");
    await act(async () => { reject(new Error("synthetic unavailable")); await result.catch(() => {}); });
    expect(container.textContent).toContain("Check the connection");
    expect(container.textContent).not.toContain("+1.5%");
    expect(container.textContent).not.toContain("Zone coverage");
  });

  it("withholds all three correction types supplied by AppData while retaining their recorded membership", async () => {
    h.workouts.mockResolvedValue([...rows, recorded("third", 18, 2)]);
    h.overrides.mockResolvedValue({ new: { distanceMilesOverride: 7 }, "old/id": { durationSecondsOverride: 3500 },
      third: { runTypeOverride: "Outdoor Run" } });
    await mount();
    await quality();
    expect(readings()).toHaveLength(0);
    expect(card().querySelectorAll("li")).toHaveLength(3);
    expect([...card().querySelectorAll("li")].every(row => row.textContent?.includes("Corrected run"))).toBe(true);
  });
});
