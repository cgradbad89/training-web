import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RunningVo2Context } from "@/components/insights/RunningVo2Evidence";
import { runningHistory } from "@/lib/garmin/__tests__/runningVo2Fixture";
import { fitnessWorld, SEPTEMBER_RACE } from "@/utils/__tests__/fixtures/currentFitnessFixture";
import { canonicalizePerformanceValue } from "@/utils/performanceEvidence";

// React 19 requires this flag for act() to flush effects/microtasks in tests.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ── Shared, hoisted handles the mocks read/write ──────────────────────────────
const h = vi.hoisted(() => ({
  // URLSearchParams the mocked useSearchParams() returns — swapped per test.
  searchParams: new URLSearchParams(),
  runningSession: false,
  replace: vi.fn(),
  push: vi.fn(),
  aggregationCalls: [] as unknown[][],
  physiologyRequested: [] as boolean[],
  aggregatedStats: {
    loading: false,
    data: {
      vo2History: [] as { date: string; value: number }[],
      hrZoneDistribution: null,
      personalRecordsByYear: { prs: [], specificPrs: [] },
      paceTrends: [],
      fastestMileSegment: null,
    },
  },
  appData: {
    workouts: [] as unknown[],
    overrides: {},
    races: [] as unknown[],
    plans: [] as unknown[],
    maxHr: 190,
    restingHr: 50,
    workoutsLoading: false,
    settingsLoading: false,
    racesLoading: false,
    overridesLoading: false,
    sourceHasLoaded: { workouts: true, overrides: true, races: true, plans: true, settings: true },
  },
  riegelCalls: 0,
  loadScanCalls: 0,
  titleMapCalls: 0,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: h.replace, push: h.push }),
  usePathname: () => "/personal-insights",
  useSearchParams: () => h.searchParams,
}));

// Collapse every next/dynamic section to a synchronous null so the page's
// tab-conditional structure renders without async chunk loading. The tabs we
// assert on use plain inline SectionHeaders (not dynamic), so nulling the
// dynamic charts is safe. NOTE: the "Workout Trends" heading lives INSIDE the
// dynamic WorkoutTrendsSection, so on the workouts tab we assert by the absence
// of the other two tabs' (synchronous) content instead.
vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = () => null;
    return Stub;
  },
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { uid: "u1" }, loading: false, ...(h.runningSession ? { sessionEpoch: 1, isSessionCurrent: () => true } : {}) }),
}));

vi.mock("@/hooks/usePhysiologyEvidence", () => ({
  usePhysiologyEvidence: ({ enabled }: { enabled: boolean }) => {
    h.physiologyRequested.push(enabled);
    return { vo2: { state: "not_requested", entries: undefined, docsRead: 0 },
      streams: { state: "not_requested", summaries: undefined, report: null, eligible: 0, withStream: 0 } };
  },
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => h.appData,
}));

vi.mock("@/hooks/useAggregatedStats", () => ({
  useAggregatedStats: (...args: unknown[]) => {
    h.aggregationCalls.push(args);
    return h.aggregatedStats;
  },
}));

vi.mock("@/utils/riegelFit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/riegelFit")>();
  return {
    ...actual,
    fitRiegel: (...args: Parameters<typeof actual.fitRiegel>) => {
      h.riegelCalls += 1;
      return actual.fitRiegel(...args);
    },
  };
});

vi.mock("@/utils/trainingLoadSeries", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/utils/trainingLoadSeries")
  >();
  return {
    ...actual,
    buildDailyLoadMap: (...args: Parameters<typeof actual.buildDailyLoadMap>) => {
      h.loadScanCalls += 1;
      return actual.buildDailyLoadMap(...args);
    },
  };
});

vi.mock("@/utils/runPlanTitle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/runPlanTitle")>();
  return {
    ...actual,
    buildRunTitleMap: (...args: Parameters<typeof actual.buildRunTitleMap>) => {
      h.titleMapCalls += 1;
      return actual.buildRunTitleMap(...args);
    },
  };
});

// Imported after the mocks are registered.
import PersonalInsightsPage from "../page";

let container: HTMLDivElement;
let root: Root;

function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<PersonalInsightsPage />);
  });
}

function hasText(text: string): boolean {
  return (container.textContent ?? "").includes(text);
}

beforeEach(() => {
  h.searchParams = new URLSearchParams();
  h.runningSession = false;
  h.replace.mockClear();
  h.push.mockClear();
  h.aggregationCalls.length = 0;
  h.physiologyRequested.length = 0;
  h.aggregatedStats.loading = false;
  h.aggregatedStats.data.vo2History = [];
  window.history.replaceState(null, "", "/personal-insights");
  h.appData.workoutsLoading = false;
  h.appData.workouts = [];
  h.appData.overrides = {};
  h.appData.races = [];
  h.riegelCalls = 0;
  h.loadScanCalls = 0;
  h.titleMapCalls = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
});

describe("PersonalInsightsPage tabs", () => {
  it.each(["enabled", "hybrid disabled", "v1.1 disabled", "display disabled"])("keeps the supplementary benchmark within the existing page gates: %s", gate => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-12T17:00:00.000Z"));
    const input = fitnessWorld({ asOfDate: "2026-11-12", races: [SEPTEMBER_RACE()], adapted: false });
    // The page uses the browser's zone; seal this synthetic confirmation for that same zone (including UTC CI hosts).
    for (const revision of Object.values(input.races[0].confirmationHistory!.revisions)) {
      revision.observations.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      revision.snapshotToken = canonicalizePerformanceValue(revision.observations);
    }
    h.appData.workouts = input.workouts; h.appData.races = input.races;
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", gate === "display disabled" ? "preview" : "production");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", undefined);
    if (gate === "hybrid disabled") vi.stubEnv("NEXT_PUBLIC_DISABLE_HYBRID_ESTIMATE", "true");
    if (gate === "v1.1 disabled") vi.stubEnv("NEXT_PUBLIC_DISABLE_HYBRID_V11", "true");
    h.searchParams = new URLSearchParams("tab=performance");
    mount();
    expect(!!container.querySelector("[data-testid='marathon-equivalent']")).toBe(gate === "enabled");
  });
  it.each(["preview", "production"])("replaces the legacy Riegel presentation with ONE Hybrid v1.1 four-distance table without fitting hidden predictions in %s", deployment => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_RACE_PERFORMANCE", deployment === "production" ? undefined : "true");
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", deployment);
    h.searchParams = new URLSearchParams("tab=performance");
    mount();
    expect(hasText("Predicted Race Times")).toBe(true);
    expect(hasText("Experimental — Hybrid Performance Model v1.1")).toBe(true);
    expect(hasText("Numerical race predictions unavailable")).toBe(false);
    expect(container.querySelectorAll("[data-testid='current-fitness-table']").length).toBe(1);
    expect(["5k", "10mi", "half", "marathon"].map(id => !!container.querySelector(`[data-testid='current-fitness-row-${id}']`))).toEqual([true, true, true, true]);
    expect(hasText("Based on last 8 weeks of training")).toBe(false);
    expect(h.riegelCalls).toBe(0);
    expect(hasText("Personal Records by Year")).toBe(true);
  });
  it("keeps the previous unavailable card when the hybrid v1.1 rollback switch is set in production", () => {
    vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_DISABLE_HYBRID_V11", "true");
    h.searchParams = new URLSearchParams("tab=performance");
    mount();
    expect(hasText("Numerical race predictions unavailable")).toBe(true);
    expect(container.querySelector("[data-testid='current-fitness-table']")).toBeNull();
    expect(h.riegelCalls).toBe(0);
  });
  it("defaults to Race Readiness with a shared cardio evidence summary", () => {
    mount();
    expect(hasText("Predicted Race Times")).toBe(true);
    expect(hasText("Personal Records by Year")).toBe(true);
    expect(hasText("Running VO₂ max unavailable")).toBe(true);
    expect(container.querySelector('[aria-label="Cardio fitness evidence"] a')?.getAttribute("href")).toBe("/health");
    expect(hasText("Cardio Fitness (VO₂ max)")).toBe(false);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("keeps 10-mile estimates ahead of the distinct goal race and uses only the recorded target", () => {
    h.appData.races = [{ id: "race/a", raceDate: "2027-01-17", raceDistance: "halfMarathon",
      name: "Harbor Half", isActive: true, targetPaceSecondsPerMile: 540 }];
    mount();
    const predictions = container.querySelector('section[aria-labelledby="race-predictions"]')!;
    const goal = container.querySelector('section[aria-label="Goal race"]')!;
    expect(predictions.compareDocumentPosition(goal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(predictions.textContent).toContain("10 Miler");
    expect(predictions.textContent).toContain("Garmin race predictions unavailable");
    expect(goal.textContent).toContain("9:00 /mi");
    expect(goal.querySelector("a")?.getAttribute("href")).toBe("/races#race-race%2Fa");
    expect(goal.querySelector('a[href="/plan-insights"]')).toBeTruthy();
  });

  it("renders the Race Readiness tab on first render with ?tab=performance", () => {
    h.searchParams = new URLSearchParams("tab=performance");
    mount();
    expect(hasText("Predicted Race Times")).toBe(true);
    expect(hasText("Personal Records by Year")).toBe(true);
    // Fitness content is not mounted.
    expect(hasText("Cardio Fitness (VO₂ max)")).toBe(false);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("renders the Workout Trends tab on first render with ?tab=workouts", () => {
    h.searchParams = new URLSearchParams("tab=workouts");
    mount();
    // Neither Fitness nor Race Readiness content is mounted → workouts tab active.
    expect(hasText("Cardio Fitness (VO₂ max)")).toBe(false);
    expect(hasText("Predicted Race Times")).toBe(false);
    expect(h.aggregationCalls.at(-1)?.at(-1)).toEqual({
      enabled: false,
      activeRaceId: null,
      activeRaceDate: null,
      overrides: {},
    });
    expect(h.riegelCalls).toBe(0);
    expect(h.loadScanCalls).toBe(0);
    expect(h.titleMapCalls).toBe(0);
  });

  it("runs Fitness preprocessing only when the Fitness tab is mounted", () => {
    h.searchParams = new URLSearchParams("tab=fitness");
    mount();
    expect(h.aggregationCalls.at(-1)?.at(-1)).toEqual({
      enabled: true,
      activeRaceId: null,
      activeRaceDate: null,
      overrides: {},
    });
    expect(h.loadScanCalls).toBeGreaterThan(0);
    expect(h.titleMapCalls).toBe(0);
    expect(h.riegelCalls).toBe(0);
  });

  it("runs Riegel fits only when Race Readiness is mounted", () => {
    h.searchParams = new URLSearchParams("tab=performance");
    mount();
    expect(h.riegelCalls).toBe(4);
    expect(h.loadScanCalls).toBe(0);
    expect(h.titleMapCalls).toBe(0);
  });

  it("passes already-loaded active-race and override inputs to cache freshness", () => {
    h.appData.races = [
      { id: "race-1", raceDate: "2026-10-04", isActive: true },
    ];
    h.appData.overrides = {
      workout1: { workoutId: "workout1", updatedAt: "2026-08-20T10:00:00Z" },
    };

    mount();

    expect(h.aggregationCalls.at(-1)?.at(-1)).toEqual({
      enabled: true,
      activeRaceId: "race-1",
      activeRaceDate: "2026-10-04",
      overrides: h.appData.overrides,
    });
  });

  it("keeps existing tab content rendered during a background refresh", () => {
    h.searchParams = new URLSearchParams("tab=fitness");
    mount();
    expect(hasText("Cardio Fitness (VO₂ max)")).toBe(true);

    h.appData.workoutsLoading = true;
    h.aggregatedStats.loading = true;
    act(() => {
      root.render(<PersonalInsightsPage />);
    });

    expect(hasText("Cardio Fitness (VO₂ max)")).toBe(true);
    expect(hasText("Historical Training Web fitness curve")).toBe(true);
  });

  it("falls back to Race Readiness when ?tab= is an invalid value", () => {
    h.searchParams = new URLSearchParams("tab=bogus");
    mount();
    expect(hasText("Predicted Race Times")).toBe(true);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("writes the URL via the integrated History API when a tab is clicked", () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    h.searchParams = new URLSearchParams("tab=fitness");
    mount();
    // The three tab buttons are the segmented pill group rendered by
    // InsightsTabsBar — find them by their labels.
    const tabButton = Array.from(
      container.querySelectorAll("button")
    ).find((b) => b.textContent === "Race Readiness");
    expect(tabButton).toBeTruthy();
    act(() => {
      tabButton!.click();
    });
    expect(replaceState).toHaveBeenCalledWith(
      null,
      "",
      "/personal-insights?tab=performance"
    );
    expect(h.replace).not.toHaveBeenCalled();
    // The clicked tab's content is now shown.
    expect(hasText("Predicted Race Times")).toBe(true);
  });

  it("disables aggregation without running another tab's preprocessing when switching to Workout Trends", () => {
    h.searchParams = new URLSearchParams("tab=fitness");
    mount();
    const loadCalls = h.loadScanCalls;
    const titleCalls = h.titleMapCalls;

    const tabButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Workout Trends"
    );
    expect(tabButton).toBeTruthy();
    act(() => {
      tabButton!.click();
    });

    expect(h.aggregationCalls.at(-1)?.at(-1)).toEqual({
      enabled: false,
      activeRaceId: null,
      activeRaceDate: null,
      overrides: {},
    });
    expect(h.loadScanCalls).toBe(loadCalls);
    expect(h.titleMapCalls).toBe(titleCalls);
    expect(h.riegelCalls).toBe(0);
  });
});

it.each(["fitness", "performance", "workouts"])("labels dated Apple evidence separately from unavailable running VO₂ on %s", tab => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-21T18:00:00Z"));
  h.searchParams = new URLSearchParams(`tab=${tab}`);
  h.aggregatedStats.data.vo2History = [
    { date: "2026-09-15", value: 44 },
    { date: "2026-10-23", value: 52 },
    { date: "2026-10-19", value: 150 },
  ];
  mount();
  const evidence = container.querySelector('[aria-label="Cardio fitness evidence"]')?.textContent;
  expect(evidence).toContain("Running VO₂ max unavailable");
  expect(evidence).toContain("Apple Health cardio fitness · 44.0 mL/kg/min · 2026-09-15");
  expect(evidence).toContain("36 days ago");
  expect(evidence).not.toContain("52.0");
  expect(evidence).not.toContain("150.0");
});

it.each(["performance", "fitness", "workouts"])("shows running evidence independently of Apple and model hydration on %s", tab => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2028, 2, 13, 12));
  h.searchParams = new URLSearchParams("tab=" + tab);
  h.aggregatedStats.data.vo2History = [{ date: "2028-03-12", value: 41.3 }];
  h.runningSession = true;
  const feed = { uid: "u1", epoch: 1, state: "ready", history: runningHistory("u1"), staleAfterDays: null } as const;
  mount();
  const hydration = h.physiologyRequested.at(-1);
  const before = container.querySelector('[data-testid="current-fitness-table"]')?.textContent;
  act(() => root.render(<RunningVo2Context.Provider value={feed}><PersonalInsightsPage /></RunningVo2Context.Provider>));
  const group = container.querySelector('[aria-label="Garmin running VO₂ max"]')!;
  expect(group.textContent).toContain("46.72 mL/kg/min");
  expect(group.textContent).toContain("2028-03-12");
  expect(group.textContent).toContain("1 day before 2028-03-13");
  expect(group.textContent).toContain("Freshness not assessed");
  expect(group.textContent).not.toContain("57 mL/kg/min");
  expect(group.querySelectorAll("li")).toHaveLength(2);
  expect(group.querySelector("summary")?.textContent).toContain("history through 2028-03-13");
  expect(container.textContent).toContain("Apple Health cardio fitness · 41.3 mL/kg/min");
  expect(container.querySelector('[data-testid="current-fitness-table"]')?.textContent).toBe(before);
  expect(h.physiologyRequested.at(-1)).toBe(hydration);
  act(() => root.render(<RunningVo2Context.Provider value={{ ...feed, epoch: 2 }}><PersonalInsightsPage /></RunningVo2Context.Provider>));
  expect(container.textContent).not.toContain("46.72");
});

it("keeps the default Race Readiness route free of optional physiology reads until requested", () => {
  vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
  mount();
  expect(h.physiologyRequested).not.toContain(true);
  const include = [...container.querySelectorAll("button")].find((button) => button.textContent === "Include recorded physiology");
  expect(include).toBeTruthy();
  act(() => include!.click());
  expect(h.physiologyRequested.at(-1)).toBe(true);
});

it("preserves access through the existing explicit Race Readiness deep link", () => {
  vi.stubEnv("NEXT_PUBLIC_RACE_PERFORMANCE_DEPLOYMENT_ENV", "production");
  h.searchParams = new URLSearchParams("tab=performance");
  mount();
  expect(h.physiologyRequested.at(-1)).toBe(true);
  expect(container.textContent).not.toContain("Include recorded physiology");
});
