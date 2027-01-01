import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RunningVo2Context } from "@/components/insights/RunningVo2Evidence";
import { runningHistory } from "@/lib/garmin/__tests__/runningVo2Fixture";
import HealthPage from "../page";
import * as healthMetricsService from "@/services/healthMetrics";
import * as authHook from "@/hooks/useAuth";
import { HealthDataProvider } from "@/contexts/HealthDataContext";
import { fetchHealthGoals as fetchRingGoals } from "@/services/healthGoals";
import type { HealthGoalDoc } from "@/types/healthGoal";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sessionCurrent = () => true;
function PageTree() {
  return <HealthDataProvider uid="test-user-123" sessionEpoch={1} isSessionCurrent={sessionCurrent} healthActive><HealthPage /></HealthDataProvider>;
}
const rangeData = vi.hoisted(() => ({ rolling: vi.fn(), extension: vi.fn(), search: "" }));

const localStorageValues = new Map<string, string>();
const focus = vi.hoisted(() => ({
  refetch: null as null | (() => Promise<void> | void),
}));
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => localStorageValues.get(key) ?? null,
    setItem: (key: string, value: string) => localStorageValues.set(key, value),
    removeItem: (key: string) => localStorageValues.delete(key),
    clear: () => localStorageValues.clear(),
  },
});

// Mocks
vi.mock("@/services/healthMetrics", async () => {
  const actual = await vi.importActual("@/services/healthMetrics");
  return {
    ...actual,
    fetchHealthMetrics: vi.fn(),
    fetchHourlyHeartRate: vi.fn(),
    fetchHealthGoals: vi.fn(),
    fetchAllHealthMetrics: vi.fn(),
    fetchHealthMetricsRange: vi.fn(),
    fetchHealthMetricsRangeWithStatus: vi.fn(async (uid: string, start: string, end: string) =>
      ({ metrics: await healthMetricsService.fetchHealthMetricsRange(uid, start, end), garminStatus: "ok" })),
    fetchAllHealthMetricsWithStatus: async (uid: string) =>
      ({ metrics: await healthMetricsService.fetchAllHealthMetrics(uid), garminStatus: "ok" }),
  };
});

vi.mock("@/services/healthGoals", () => ({
  fetchHealthGoals: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: vi.fn(),
}));

vi.mock("@/hooks/useRefetchOnFocus", () => ({
  useRefetchOnFocus: (refetch: () => Promise<void> | void) => {
    focus.refetch = refetch;
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(rangeData.search),
}));

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));

const flushPromises = () => new Promise(resolve => setTimeout(resolve, 0));
const flushPage = async () => {
  await flushPromises();
  await flushPromises();
  await flushPromises();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function localIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftIsoDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return localIsoDate(new Date(year, month - 1, day + days));
}

function buttonWithText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text
  );
  if (!button) {
    throw new Error(
      `Button not found: ${text}\n${container.innerHTML.slice(0, 500)}`
    );
  }
  return button;
}

async function renderPage(root: Root) {
  await act(async () => {
    root.render(<PageTree />);
  });
  await act(async () => {
    await flushPage();
  });
}

async function clickButton(container: HTMLElement, text: string) {
  await act(async () => {
    buttonWithText(container, text).click();
  });
  await act(async () => {
    await flushPage();
  });
}

async function clickAriaLabel(container: HTMLElement, label: string) {
  const button = container.querySelector<HTMLButtonElement>(
    `button[aria-label='${label}']`
  );
  if (!button) throw new Error(`Button not found: ${label}`);
  await act(async () => button.click());
  await act(async () => flushPage());
}

describe("Health Dashboard Page", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    // Keep calendar/cache expectations tied to an explicit local calendar day
    // instead of whichever date the test process happens to run. Local noon
    // represents the same intended day in every host timezone.
    vi.setSystemTime(new Date(2026, 7, 29, 12));
    vi.clearAllMocks();
    focus.refetch = null;
    rangeData.search = "";
    vi.mocked(fetchRingGoals).mockReset().mockResolvedValue([]);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    vi.mocked(authHook.useAuth).mockReturnValue({
      user: { uid: "test-user-123" } as NonNullable<authHook.AuthState["user"]>,
      authorizationStatus: "authorized", authorizationError: null, loading: false,
      sessionEpoch: 1, isSessionCurrent: sessionCurrent,
    });
    rangeData.rolling.mockReset().mockResolvedValue([{ date: "2026-07-17", weight_lbs: 160 }]);
    vi.mocked(healthMetricsService.fetchHourlyHeartRate).mockResolvedValue(null);
    vi.mocked(healthMetricsService.fetchHealthGoals).mockResolvedValue(null);
    vi.mocked(healthMetricsService.fetchAllHealthMetrics).mockResolvedValue([]);
    rangeData.extension.mockReset().mockResolvedValue([]);
    vi.mocked(healthMetricsService.fetchHealthMetricsRange).mockImplementation((uid, start, end) =>
      start === healthMetricsService.healthMetricsCutoffISO(90) && end === localIsoDate(new Date())
        ? rangeData.rolling(uid, start, end) : rangeData.extension(uid, start, end)
    );
    window.localStorage.clear();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("uses dated Garmin running evidence in overview and Trends while Apple remains independent", async () => {
    vi.setSystemTime(new Date(2028, 2, 13, 12));
    const uid = "test-user-123";
    const feed = { uid, epoch: 1, state: "ready", history: runningHistory(uid), staleAfterDays: 0 } as const;
    rangeData.rolling.mockResolvedValue([{ date: "2028-03-12", vo2_max: 41.3 }]);
    await act(async () => root.render(<RunningVo2Context.Provider value={feed}><PageTree /></RunningVo2Context.Provider>));
    await act(async () => { await flushPage(); });
    const panel = () => container.querySelector('[aria-label="Garmin running VO₂ max"]')!;
    expect(panel().textContent).toContain("Stale estimate");
    expect(panel().textContent).toContain("46.72 mL/kg/min");
    expect(container.textContent).toContain("Apple VO₂ max · 41.3 mL/kg/min");
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);
    await clickButton(container, "Today");
    expect(panel().textContent).toContain("2028-03-12");
    await clickButton(container, "Trends");
    expect(panel().querySelectorAll("li")).toHaveLength(2);
    expect(panel().textContent).not.toContain("57 mL/kg/min");
    expect(container.textContent).toContain("Apple Health VO₂ max");
  });

  it("scopes empty daily summaries separately when only the Garmin running estimate is available", async () => {
    vi.setSystemTime(new Date(2028, 2, 13, 12));
    const uid = "test-user-123";
    const feed = { uid, epoch: 1, state: "ready", history: runningHistory(uid), staleAfterDays: null } as const;
    rangeData.rolling.mockResolvedValue([]);
    await act(async () => root.render(<RunningVo2Context.Provider value={feed}><PageTree /></RunningVo2Context.Provider>));
    await act(async () => { await flushPage(); });
    expect(container.textContent).toContain("46.72 mL/kg/min");
    expect(container.textContent).toContain("No daily summary measurements");
    expect(container.textContent).not.toContain("No health data yet");
    expect(container.textContent).not.toContain("Apple VO₂ max ·");
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);
  });

  it("calls the inclusive bounded range once on mount", async () => {
    await act(async () => {
      root.render(<PageTree />);
    });
    await act(async () => { await flushPromises(); await flushPromises(); await flushPromises(); });
    
    expect(rangeData.rolling).toHaveBeenCalledWith("test-user-123", healthMetricsService.healthMetricsCutoffISO(90), localIsoDate(new Date()));
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);
  });

  it("uses one Apple date ledger for overview, recovery, calendar and trends without expanding reads", async () => {
    const day = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 7, sat: 8, sun: 8 };
    const metrics = { steps: day, exercise_mins: day, move_calories: day, stand_hours: day, sleep_total_hours: day };
    const versions: HealthGoalDoc[] = [
      { effectiveFrom: "2026-08-01", createdAt: 1, metrics },
      { effectiveFrom: "2026-08-29", createdAt: 2, metrics },
      { effectiveFrom: "2026-08-29", createdAt: 3, metrics: { ...metrics, sleep_total_hours: { ...day, sat: 9 } } },
    ];
    vi.mocked(fetchRingGoals).mockResolvedValue(versions);
    rangeData.rolling.mockResolvedValue([
      { date: "2026-08-27", sleep_total_hours: 6.5, resting_hr: 53, vo2_max: 45 },
      { date: "2026-08-28", sleep_total_hours: 7.25, sleep_awake_mins: 0, weight_lbs: 164, bmi: 23.2,
        sleep_start: "2026-08-28T03:30:00Z", sleep_end: "2026-08-28T10:45:00Z", vo2_max: 47 },
      { date: "2026-08-29", sleep_awake_mins: 4 },
      { date: "2026-08-30", sleep_total_hours: 8, vo2_max: 99 },
    ]);
    await renderPage(root);

    await clickButton(container, "Today");
    const overview = container.querySelector('section[aria-label="Health overview"]');
    expect(overview?.textContent).toContain("2026-08-29");
    expect(overview?.textContent).not.toContain("47.0");
    await clickButton(container, "This Week");
    expect(overview?.textContent).toContain("47.0 mL/kg/min");
    expect(overview?.textContent).toContain("Sport unavailable");
    expect(overview?.textContent).toContain("164.0 lb");
    expect(overview?.textContent).toContain("BMI 23.2");
    expect(overview?.textContent).not.toContain("99.0");
    await clickButton(container, "Daily Avg");

    await clickButton(container, "Calendar");
    const calendarDay = [...container.querySelectorAll<HTMLButtonElement>("button[aria-label]")]
      .find((button) => button.getAttribute("aria-label")?.includes("Aug 28"));
    expect(calendarDay).toBeTruthy();
    await act(async () => calendarDay!.click());
    await clickButton(container, "Inspect wake date");

    const recovery = container.querySelector('section[aria-label="Recovery"]');
    const input = recovery?.querySelector<HTMLInputElement>('input[type="date"]');
    expect(input?.value).toBe("2026-08-28");
    expect(document.activeElement).toBe(input);
    expect(recovery?.textContent).toContain("Sleep duration7h 15m");
    expect(recovery?.textContent).toContain("Awake time0 min");
    expect(recovery?.textContent).toContain("Sleep goal for this wake date · 7h 00m");
    expect(recovery?.textContent).toContain("Unavailable in this history · Nightly HRV");
    expect(recovery?.textContent).toContain("sleep stages and Body Battery");

    await clickAriaLabel(container, "Next wake date");
    expect(input?.value).toBe("2026-08-29");
    expect(recovery?.textContent).toContain("Sleep durationUnavailable");
    expect(recovery?.textContent).toContain("Awake time4 min");
    expect(recovery?.textContent).toContain("Sleep goal for this wake date · 9h 00m");

    await clickButton(container, "View sleep trends");
    expect(container.textContent).toContain("2 of 30 wake dates recorded");
    expect(container.textContent).toContain("goal on each wake date");
    await clickButton(container, "Inspect sleep by wake date");
    const returnedDate = container.querySelector<HTMLInputElement>('section[aria-label="Recovery"] input');
    expect(returnedDate?.value).toBe("2026-08-29");
    expect(document.activeElement).toBe(returnedDate);
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);
    expect(healthMetricsService.fetchAllHealthMetrics).not.toHaveBeenCalled();
  });

  it("counts recorded zero sleep in Overview, Recovery and Trends, including weekday goal changes", async () => {
    const dailyGoal = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 8, sun: 8 };
    const metrics = { steps: dailyGoal, exercise_mins: dailyGoal, move_calories: dailyGoal,
      stand_hours: dailyGoal, sleep_total_hours: dailyGoal };
    vi.mocked(fetchRingGoals).mockResolvedValue([
      { effectiveFrom: "2026-08-01", createdAt: 1, metrics },
      { effectiveFrom: "2026-08-29", createdAt: 2,
        metrics: { ...metrics, sleep_total_hours: { ...dailyGoal, sat: 9 } } },
    ]);
    rangeData.rolling.mockResolvedValue([
      { date: "2026-08-15", sleep_awake_mins: 3 },
      { date: "2026-08-22", sleep_total_hours: 8 },
      { date: "2026-08-27", sleep_total_hours: 6 },
      { date: "2026-08-28", sleep_awake_mins: 4 },
      { date: "2026-08-29", sleep_total_hours: 0, sleep_awake_mins: 0 },
    ]);
    await renderPage(root);

    await clickButton(container, "Today");
    const summary = container.querySelector('section[aria-label="Health overview"]');
    expect(summary?.textContent).toContain("Sleep0h 00m");
    const leadMetrics = summary?.querySelector('[aria-label="Health measurements"]');
    expect(leadMetrics?.textContent).toContain("Wake date · 2026-08-29");
    expect(leadMetrics?.textContent).toContain("Resting heart rateUnavailable");
    const goals = container.querySelector('[aria-label="Edit ring goals"]');
    expect(summary && goals && (summary.compareDocumentPosition(goals) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    await clickButton(container, "This Week");
    expect(summary?.textContent).toContain("Average recorded sleep3h 00m");
    await clickButton(container, "30D");
    expect(summary?.textContent).toContain("Average recorded sleep4h 40m");
    await clickButton(container, "Today");
    await clickButton(container, "Inspect wake date");

    const recovery = container.querySelector('section[aria-label="Recovery"]');
    expect(recovery?.textContent).toContain("Sleep duration0h 00m");
    expect(recovery?.textContent).toContain("Sleep goal for this wake date · 9h 00m");
    await clickAriaLabel(container, "Previous wake date");
    expect(recovery?.textContent).toContain("Sleep durationUnavailable");
    expect(recovery?.textContent).toContain("Awake time4 min");
    await clickButton(container, "View sleep trends");

    const sleepKpi = [...container.querySelectorAll('[role="button"]')].find((element) =>
      [...element.querySelectorAll("p")].some((label) => label.textContent === "Total Sleep"));
    expect(sleepKpi?.textContent).toContain("Total Sleep0h");
    expect(sleepKpi?.textContent).toContain("7-day avg3h");
    expect(sleepKpi?.textContent).toContain("30-day avg4h 40m");
    const duration = [...container.querySelectorAll("p")].find((label) => label.textContent === "Avg Duration");
    expect(duration?.previousElementSibling?.textContent).toBe("4h 40m");
    const weekday = (label: string) => [...container.querySelectorAll("tr")]
      .find((row) => row.cells[0]?.textContent === label)?.cells[3];
    expect(weekday("Fri")?.textContent).toBe("—");
    expect(weekday("Sat")?.textContent).toBe("4.0 hrs");
    expect(weekday("Sat")?.classList.contains("text-textPrimary")).toBe(true);
    expect(container.textContent).toContain("3 of 30 wake dates recorded");
  });

  it("distinguishes a covered empty wake date from an unavailable goal read", async () => {
    rangeData.search = "tab=recovery&date=2026-08-28";
    vi.mocked(fetchRingGoals).mockRejectedValueOnce(new Error("synthetic unavailable goals"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderPage(root);
    expect(container.querySelector<HTMLInputElement>('section[aria-label="Recovery"] input')?.value).toBe("2026-08-28");
    expect(container.textContent).toContain("No health record for this wake date.");
    expect(container.textContent).toContain("Sleep goal unavailable");
    expect(container.textContent).not.toContain("Sleep goal for this wake date · 8h 00m");
  });

  it("authoritatively requests the rolling range again on manual Refresh", async () => {
    await act(async () => {
      root.render(<PageTree />);
    });
    await act(async () => { await flushPromises(); await flushPromises(); await flushPromises(); });
    
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);

    const refreshButton = container.querySelector("button[aria-label='Refresh metrics']");
    expect(refreshButton).toBeTruthy();

    await act(async () => {
      refreshButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    
    await act(async () => { await flushPromises(); await flushPromises(); await flushPromises(); });

    expect(rangeData.rolling).toHaveBeenCalledTimes(2);
  });

  it("shows the skeleton only for the initial load and preserves content during a background refresh", async () => {
    const initial = deferred<healthMetricsService.HealthMetric[]>();
    rangeData.rolling.mockReturnValueOnce(
      initial.promise
    );

    await act(async () => root.render(<PageTree />));
    expect(container.querySelector("[aria-label='Loading health']")).toBeTruthy();

    initial.resolve([{ date: "2026-07-17", weight_lbs: 160 }]);
    await act(async () => flushPage());
    expect(container.textContent).toContain("Health");
    expect(container.querySelector("[aria-label='Loading health']")).toBeNull();

    vi.setSystemTime(new Date(2026, 7, 29, 12, 1));
    const background = deferred<healthMetricsService.HealthMetric[]>();
    rangeData.rolling.mockReturnValueOnce(
      background.promise
    );
    act(() => {
      void focus.refetch?.();
    });

    expect(container.textContent).toContain("Health");
    expect(container.querySelector("[aria-label='Loading health']")).toBeNull();
    background.resolve([{ date: "2026-07-18", weight_lbs: 161 }]);
    await act(async () => flushPage());
  });

  it("reuses the in-flight Health metrics promise for overlapping focus refreshes", async () => {
    await renderPage(root);
    vi.setSystemTime(new Date(2026, 7, 29, 12, 1));
    const background = deferred<healthMetricsService.HealthMetric[]>();
    rangeData.rolling.mockReturnValueOnce(
      background.promise
    );

    let first!: Promise<void> | void;
    let second!: Promise<void> | void;
    act(() => {
      first = focus.refetch?.();
      second = focus.refetch?.();
    });

    expect(first).toBe(second);
    await act(async () => { await Promise.resolve(); });
    expect(rangeData.rolling).toHaveBeenCalledTimes(2);
    background.resolve([]);
    await act(async () => first);
  });

  it("keeps existing Health content when a background refresh fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await renderPage(root);
    vi.setSystemTime(new Date(2026, 7, 29, 12, 1));
    const background = deferred<healthMetricsService.HealthMetric[]>();
    rangeData.rolling.mockReturnValueOnce(
      background.promise
    );

    act(() => {
      void focus.refetch?.();
    });
    background.reject(new Error("temporary refresh failure"));
    await act(async () => flushPage());

    expect(container.textContent).toContain("Health");
    expect(container.textContent).not.toContain("Error loading health data");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Retained measurements may be stale");
    expect(container.textContent).not.toContain("temporary refresh failure");
    expect(container.querySelector('[role="alert"] button')?.textContent).toBe("Retry");
  });

  it("does not fetch a persisted YTD Trends range before Trends is active", async () => {
    window.localStorage.setItem("health_time_range", "ytd");
    await renderPage(root);

    expect(rangeData.extension).not.toHaveBeenCalled();
    expect(healthMetricsService.fetchAllHealthMetrics).not.toHaveBeenCalled();
  });

  it("fetches YTD with a January 1 through local-today range on Trends", async () => {
    window.localStorage.setItem("health_time_range", "ytd");
    const today = localIsoDate(new Date());
    await renderPage(root);
    await clickButton(container, "Trends");

    const cutoff = healthMetricsService.healthMetricsCutoffISO(90);
    expect(rangeData.extension).toHaveBeenCalledWith(
      "test-user-123",
      `${today.slice(0, 4)}-01-01`,
      shiftIsoDate(cutoff, -1)
    );
    expect(healthMetricsService.fetchAllHealthMetrics).not.toHaveBeenCalled();
  });

  it("keeps All on the existing full-history query and waits for Trends", async () => {
    window.localStorage.setItem("health_time_range", "all");
    await renderPage(root);
    expect(healthMetricsService.fetchAllHealthMetrics).not.toHaveBeenCalled();
    await clickButton(container, "Trends");

    expect(healthMetricsService.fetchAllHealthMetrics).toHaveBeenCalledWith(
      "test-user-123"
    );
    expect(rangeData.extension).not.toHaveBeenCalled();
  });

  it("retries a failed YTD fetch when Trends is selected again", async () => {
    window.localStorage.setItem("health_time_range", "ytd");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    rangeData.extension
      .mockRejectedValueOnce(new Error("temporary failure"))
      .mockResolvedValueOnce([]);
    await renderPage(root);
    await clickButton(container, "Trends");
    await clickButton(container, "Overview");
    await clickButton(container, "Trends");

    expect(rangeData.extension).toHaveBeenCalledTimes(2);
  });

  it("does not repeat a successful YTD fetch when revisiting Trends", async () => {
    window.localStorage.setItem("health_time_range", "ytd");
    await renderPage(root);
    await clickButton(container, "Trends");
    await clickButton(container, "Overview");
    await clickButton(container, "Trends");

    expect(rangeData.extension).toHaveBeenCalledTimes(1);
  });

  it("retries a failed All fetch and stops after success", async () => {
    window.localStorage.setItem("health_time_range", "all");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(healthMetricsService.fetchAllHealthMetrics)
      .mockRejectedValueOnce(new Error("temporary failure"))
      .mockResolvedValueOnce([]);
    await renderPage(root);
    await clickButton(container, "Trends");
    await clickButton(container, "Overview");
    await clickButton(container, "Trends");
    await clickButton(container, "Overview");
    await clickButton(container, "Trends");

    expect(healthMetricsService.fetchAllHealthMetrics).toHaveBeenCalledTimes(2);
  });

  it("does not fetch Calendar dates already covered by the rolling metrics query", async () => {
    await renderPage(root);
    await clickButton(container, "Calendar");
    await clickButton(container, "Month");

    expect(rangeData.extension).not.toHaveBeenCalled();
  });

  it.each([
    {
      localDate: new Date(2026, 7, 30, 12),
      cutoff: "2026-06-01",
      expectedGap: null,
    },
    {
      localDate: new Date(2026, 7, 31, 12),
      cutoff: "2026-06-02",
      expectedGap: ["2026-06-01", "2026-06-01"],
    },
    {
      localDate: new Date(2026, 8, 1, 12),
      cutoff: "2026-06-03",
      expectedGap: ["2026-06-01", "2026-06-02"],
    },
  ])(
    "requests only the uncovered cutoff-month gap on $cutoff",
    async ({ localDate, cutoff, expectedGap }) => {
      vi.setSystemTime(localDate);
      await renderPage(root);
      await clickButton(container, "Calendar");
      await clickButton(container, "Month");

      expect(healthMetricsService.healthMetricsCutoffISO(90)).toBe(cutoff);
      const now = new Date();
      const [cutoffYear, cutoffMonth] = cutoff.split("-").map(Number);
      const monthsBack =
        now.getFullYear() * 12 + now.getMonth() -
        (cutoffYear * 12 + cutoffMonth - 1);
      for (let index = 0; index < monthsBack; index += 1) {
        await clickAriaLabel(container, "Previous month");
      }

      if (expectedGap === null) {
        expect(rangeData.extension).not.toHaveBeenCalled();
      } else {
        expect(rangeData.extension).toHaveBeenLastCalledWith(
          "test-user-123",
          ...expectedGap
        );
      }
    }
  );

  it("fetches a fully uncovered Calendar month as one whole-month gap", async () => {
    await renderPage(root);
    await clickButton(container, "Calendar");
    await clickButton(container, "Month");

    const now = new Date();
    const cutoff = healthMetricsService.healthMetricsCutoffISO(90);
    const [cutoffYear, cutoffMonth] = cutoff.split("-").map(Number);
    const monthsBack =
      now.getFullYear() * 12 + now.getMonth() -
      (cutoffYear * 12 + cutoffMonth - 1);
    for (let index = 0; index < monthsBack; index += 1) {
      await clickAriaLabel(container, "Previous month");
    }
    rangeData.extension.mockClear();

    await clickAriaLabel(container, "Previous month");
    const previousMonth = new Date(cutoffYear, cutoffMonth - 2, 1);
    const previousMonthStart = localIsoDate(previousMonth);
    const previousMonthEnd = localIsoDate(
      new Date(previousMonth.getFullYear(), previousMonth.getMonth() + 1, 0)
    );
    expect(rangeData.extension).toHaveBeenCalledWith(
      "test-user-123",
      previousMonthStart,
      previousMonthEnd
    );
  });

  it("opens with 30 aligned dates, inspects one day across both panels and exposes a table", async () => {
    rangeData.rolling.mockResolvedValue([
      { date: "2026-08-28", sleep_total_hours: 7, resting_hr: 53 },
      { date: "2026-08-29", sleep_total_hours: 8, resting_hr: 57 },
    ]);
    await renderPage(root);
    const sliders = [...container.querySelectorAll<HTMLElement>('[role="slider"]')];
    expect(sliders).toHaveLength(2);
    expect(sliders[0].getAttribute("aria-valuemax")).toBe("30");
    await act(async () => { sliders[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    expect(sliders.map(el => el.getAttribute("aria-valuetext"))).toEqual(["2026-08-28 · 7h 00m", "2026-08-28 · 53 bpm"]);
    const details = container.querySelector("details")!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    expect(details.querySelectorAll("tbody tr")).toHaveLength(30);
    await clickButton(container, "Inspect wake date");
    expect(container.querySelector<HTMLInputElement>("input[type=date]")?.value).toBe("2026-08-28");
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);
  });

  it("withholds future days and follows historical calendar weeks back to Today", async () => {
    await renderPage(root);
    await clickButton(container, "Calendar");
    expect(container.querySelector<HTMLButtonElement>("#health-day-2026-08-30")?.disabled).toBe(true);
    await clickButton(container, "Week");
    await clickAriaLabel(container, "Previous week");
    expect(container.querySelector("#health-day-2026-08-17")).toBeTruthy();
    await clickButton(container, "Today");
    expect(container.querySelector("#health-day-2026-08-29")?.getAttribute("aria-pressed")).toBe("true");
    expect(rangeData.extension).not.toHaveBeenCalled();
  });

  it("opens a metric deep link without borrowing an old or future weight", async () => {
    rangeData.search = "tab=trends&metric=weight_lbs";
    window.localStorage.setItem("health_time_range", "7d");
    rangeData.rolling.mockResolvedValue([
      { date: "2026-08-22", weight_lbs: 177, bmi: 25 },
      { date: "2026-08-30", weight_lbs: 166, bmi: 22 },
    ]);
    await renderPage(root);
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Health measurement"]')?.value).toBe("weight_lbs");
    expect(container.querySelector("#metric-explorer")?.textContent).toContain("No recorded measurements");
    expect(container.textContent).not.toContain("177.0 lb");
    expect(container.textContent).not.toContain("166.0 lb");
  });

  it("keeps identical historical membership in the three 30D analyses and keeps inspection independent", async () => {
    rangeData.rolling.mockResolvedValue([
      {date:"2026-07-30",sleep_total_hours:12},
      {date:"2026-07-31",sleep_total_hours:8},
      {date:"2026-08-29",sleep_total_hours:6},
      {date:"2026-08-30",sleep_total_hours:11},
    ]);
    await renderPage(root);
    for (const tab of ["Overview","Recovery","Trends"]) {
      await clickButton(container,tab);
      expect(container.textContent).toContain("2026-07-31 – 2026-08-29");
      expect(container.textContent).toContain("7h 00m");
      expect(container.querySelector('[role="slider"]')?.getAttribute("aria-valuemax")).toBe("30");
      if (tab === "Recovery") {
        await clickAriaLabel(container,"Previous wake date");
        expect(container.querySelector("#sleep-analysis")?.textContent).toContain("2026-07-31 – 2026-08-29");
        await clickButton(container,"End on wake date");
        expect(container.querySelector("#sleep-analysis")?.textContent).toContain("2026-07-30 – 2026-08-28");
      }
    }
    expect(rangeData.rolling).toHaveBeenCalledTimes(1);
    expect(healthMetricsService.fetchAllHealthMetrics).not.toHaveBeenCalled();
  });

  it("uses measured goal averages, retains historical percentages and restores the explicit scope", async () => {
    rangeData.rolling.mockResolvedValue([{date:"2026-08-29",sleep_total_hours:8,steps:0}]);
    await renderPage(root);
    const rings = container.querySelector("[data-rings]")!;
    expect(buttonWithText(container,"Full period").getAttribute("aria-pressed")).toBe("true");
    await clickButton(container,"Daily Avg");
    expect(rings.textContent).toContain("Historical 3%");
    expect(rings.textContent).toContain("8h 00m");
    expect(rings.textContent).toContain("Goal met 1/1");
    await clickButton(container,"End day");
    await clickAriaLabel(container,"Sleep — open trends");
    await clickButton(container,"← Back to Overview");
    expect(buttonWithText(container,"End day").getAttribute("aria-pressed")).toBe("true");
    await clickButton(container,"Today");
    expect(container.querySelector("[data-rings]")?.textContent).not.toContain("Full period");
  });

  it("defaults to Month, navigates YTD, restores a selected day and withholds future dates", async () => {
    rangeData.rolling.mockResolvedValue([{date:"2026-08-28",sleep_total_hours:0,resting_hr:57}]);
    await renderPage(root);
    await clickButton(container,"Calendar");
    expect(buttonWithText(container,"Month").getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("#health-day-2026-08-29")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll("[id^=health-day-]")).toHaveLength(31);
    expect(rangeData.extension).not.toHaveBeenCalled();
    await clickButton(container,"YTD");
    expect(container.querySelector("[data-calendar=ytd]")?.textContent).toContain("August");
    const month = [...container.querySelectorAll<HTMLButtonElement>("[data-calendar=ytd] button")].at(-1)!;
    await act(async () => month.click());
    await act(async () => container.querySelector<HTMLButtonElement>("#health-day-2026-08-28")!.click());
    await clickButton(container,"Inspect wake date");
    await clickButton(container,"← Back to Calendar");
    expect(container.querySelector("[data-detail]")?.textContent).toContain("Main sleep · 0h 00m");
    expect(healthMetricsService.fetchAllHealthMetrics).not.toHaveBeenCalled();
  });

  it("preserves saved metric choices and reveals a linked historical chart", async () => {
    window.localStorage.setItem("health_selected_kpis",JSON.stringify(["steps"]));
    rangeData.search = "tab=trends&metric=bmi";
    await renderPage(root);
    expect(container.querySelectorAll("#health-details details")).toHaveLength(7);
    expect(container.querySelector("#trend-steps")).toBeTruthy();
    expect(container.querySelector("#trend-bmi")).toBeTruthy();
    expect(container.querySelector("#trend-brush_count")).toBeNull();
    expect(container.querySelector<HTMLSelectElement>("[aria-label='Health measurement']")?.value).toBe("bmi");
    expect(container.textContent).toContain("independent of chart dates");
  });

  it("offers a safe retry and one empty result with no empty ring cards", async () => {
    vi.spyOn(console,"error").mockImplementation(() => {});
    rangeData.rolling.mockRejectedValueOnce(new Error("private transport detail")).mockResolvedValue([]);
    await renderPage(root);
    expect(container.textContent).not.toContain("private transport detail");
    expect(container.querySelector('[role="alert"] button')?.textContent).toBe("Retry");
    await clickButton(container,"Retry");
    expect(container.textContent).toContain("No health data yet");
    expect(container.querySelector("[data-summary]")).toBeNull();
    expect(container.querySelectorAll("[data-rings] [aria-label$='open trends']")).toHaveLength(0);
  });

  it("opens the requested historical disclosure with keyboard focus", async () => {
    window.location.hash = "#trend-brush_count";
    try {
      rangeData.search = "tab=trends&metric=brush_count";
      await renderPage(root);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      const chart = container.querySelector("#trend-brush_count");
      expect(chart?.closest("details")?.open).toBe(true);
      expect(container.querySelector<HTMLDetailsElement>("#health-details")?.open).toBe(true);
      expect(document.activeElement).toBe(chart);
      expect(container.querySelector<HTMLSelectElement>("[aria-label='Health measurement']")?.value).toBe("brush_count");
    } finally {
      window.location.hash = "";
    }
  });

  it("shows a Garmin failure without a mixed partial total and retries just the failed dates", async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    vi.mocked(healthMetricsService.fetchHealthMetricsRangeWithStatus).mockResolvedValueOnce({
      garminStatus: "failed", metrics: [{ date: "2026-11-29", steps: 5000 }, { date: "2026-12-01", weight_lbs: 170 }],
    });
    rangeData.extension.mockResolvedValue([{ date: "2026-12-01", steps: 1234 }]);
    await renderPage(root);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("Garmin health");
    expect(container.textContent).toContain("170.0 lb");
    expect(container.querySelector("[data-rings]")?.textContent).toContain("Couldn't load");
    expect(container.querySelector("#ring-info-steps")?.textContent).not.toContain("5,000");
    await clickButton(container, "Retry");
    expect(rangeData.extension).toHaveBeenCalledWith("test-user-123", "2026-11-30", "2026-12-01");
    expect(container.querySelector("[data-rings]")?.textContent).toContain("6,234");
    expect(container.querySelector("[role=alert]")).toBeNull();
  });

  it("uses the previous month’s Monday in today, week, average and calendar views", async () => {
    vi.setSystemTime(new Date(2026, 11, 1, 12));
    vi.mocked(fetchRingGoals).mockResolvedValue([{ effectiveFrom: "2026-11-30", createdAt: 1,
      metrics: {} as HealthGoalDoc["metrics"], intensity_minutes_weekly: 150 }]);
    rangeData.rolling.mockResolvedValue([
      { date: "2026-11-30", intensity_moderate_mins: 20, intensity_vigorous_mins: 10 },
      { date: "2026-12-01", intensity_moderate_mins: 10, intensity_vigorous_mins: 5 },
    ]);
    await renderPage(root);
    for (const option of ["Today", "This Week", "Daily Avg"]) {
      await clickButton(container, option);
      const rings = container.querySelector("[data-rings]")!;
      expect(rings.textContent).toContain("60 min");
      expect(rings.textContent).toContain("150 min");
      expect(rings.querySelectorAll("[aria-label$='open trends']")).toHaveLength(3);
    }
    await clickButton(container, "Calendar");
    const detail = container.querySelector("[data-detail]")!;
    expect(detail.textContent).toContain("60 / 150 min · 40%");
    expect(detail.querySelectorAll("button[aria-label*=Intensity]")).toHaveLength(0);
    expect(rangeData.extension).not.toHaveBeenCalled();
  });

  it.each([["7d", false], ["30d", true]] as const)("applies the trend cutover to %s", async (range, visible) => {
    vi.setSystemTime(new Date(2026, 11, 12, 12));
    window.localStorage.setItem("health_time_range", range);
    rangeData.search = "tab=trends";
    await renderPage(root);
    expect(!!container.querySelector('option[value="stand_hours"]')).toBe(visible);
    expect(!!container.querySelector('option[value="exercise_mins"]')).toBe(visible);
    expect(container.textContent?.includes("Exercise Mins")).toBe(visible);
    expect(container.textContent?.includes("Stand Hours")).toBe(visible);
  });

  it("keeps an explicit legacy trend destination available", async () => {
    vi.setSystemTime(new Date(2026, 11, 12, 12));
    window.localStorage.setItem("health_time_range", "7d");
    rangeData.search = "tab=trends&metric=stand_hours";
    await renderPage(root);
    expect(container.querySelector<HTMLSelectElement>("[aria-label='Health measurement']")?.value).toBe("stand_hours");
    expect(container.querySelector("#trend-stand_hours")).toBeTruthy();
    expect(container.querySelector("#metric-explorer")?.textContent).toContain("Apple Health");
  });

  it("keeps the weight history label Apple-only", async () => {
    vi.setSystemTime(new Date(2026, 11, 12, 12));
    rangeData.search = "tab=trends&metric=weight_lbs";
    await renderPage(root);
    expect(container.querySelector("#metric-explorer")?.textContent).toContain("Apple Health ·");
  });

  describe("Garmin recovery navigation", () => {
    const date = "2026-12-27";
    const complete = { date, sleep_total_hours: 7.7, sleep_score: 86, sleep_awake_mins: 24,
      sleep_start: date + "T03:30:00Z", sleep_end: date + "T11:36:00Z", resting_hr: 57,
      sleep_deep_mins: 78, sleep_light_mins: 290, sleep_rem_mins: 94, stress_avg: 31, stress_max: 82,
      body_battery_latest: 43, body_battery_charged: 60, body_battery_drained: 64 };
    beforeEach(() => {
      vi.setSystemTime(new Date(2026, 11, 28, 12));
      rangeData.rolling.mockResolvedValue([complete]);
    });
    async function activate(selector: string) {
      const button = container.querySelector<HTMLButtonElement>(selector)!;
      button.focus();
      await act(async () => button.click());
      await act(async () => flushPage());
    }
    async function back(tab: string) {
      await clickButton(container, "← Back to " + tab);
      await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    }

    it("places the snapshot after rings, opens one main night and restores focus and period", async () => {
      await renderPage(root);
      await clickButton(container, "7D");
      const selector = '[data-rings] + [aria-label="Recovery snapshot"] [data-recovery="sleep"]';
      await activate(selector);
      expect(document.activeElement?.id).toBe("recovery-sleep");
      expect(container.querySelectorAll("#recovery-sleep")).toHaveLength(1);
      const panel = container.querySelector("#recovery-sleep")!;
      expect(panel.textContent).toContain("Sleep score86 / 100Sleep duration7h 42m");
      expect(panel.textContent).toContain("Awake time24 min");
      expect(panel.textContent).toContain("Resting HR · 57 bpm");
      expect(panel.querySelector('[role="img"]')?.getAttribute("aria-label"))
        .toContain("Deep 1h 18m, Light 4h 50m, REM 1h 34m");
      expect(container.querySelector("#recovery-stress")?.textContent).toContain("Average score31 / 100Maximum score82 / 100");
      expect(container.querySelector("#recovery-battery")?.textContent).toContain("Latest recorded43 / 100Charged60 ptsDrained64 pts");
      expect(container.querySelector("#sleep-analysis")?.textContent).toContain("2026-12-22 – 2026-12-28");
      await back("Overview");
      expect(document.activeElement).toBe(container.querySelector(selector));
      expect(buttonWithText(container, "7D").getAttribute("aria-pressed")).toBe("true");
      expect(rangeData.rolling).toHaveBeenCalledTimes(1);
      expect(rangeData.extension).not.toHaveBeenCalled();
    });

    it("keeps a partial night without score or REM on a wake-date deep link", async () => {
      rangeData.search = "tab=recovery&date=" + date;
      rangeData.rolling.mockResolvedValue([{ ...complete, sleep_score: undefined, sleep_rem_mins: undefined }]);
      await renderPage(root);
      const panel = container.querySelector("#recovery-sleep")!;
      expect(panel.textContent).toContain("Sleep scoreUnavailableSleep duration7h 42m");
      expect(panel.textContent).toContain("Sleep stages · Partial");
      expect(panel.textContent).toContain("REMUnavailable");
      expect(panel.querySelector('[role="img"]')).toBeNull();
    });

    it("preserves Calendar selection, week view and ring links without new range requests", async () => {
      rangeData.search = "tab=calendar&view=week&date=" + date;
      await renderPage(root);
      expect(container.querySelector('[aria-label="Calendar dates"] [data-recovery]')).toBeNull();
      const selector = '[data-calendar="week"] [data-detail] [data-recovery="battery"]';
      await activate(selector);
      expect(document.activeElement?.id).toBe("recovery-battery");
      await clickAriaLabel(container, "Next wake date");
      await back("Calendar");
      expect(document.activeElement).toBe(container.querySelector(selector));
      expect(container.querySelector("#health-day-" + date)?.getAttribute("aria-pressed")).toBe("true");
      expect(container.querySelector("[data-detail]")?.textContent).toContain("Intensity Minutes · Week to date");
      expect(rangeData.rolling).toHaveBeenCalledTimes(1);
      expect(rangeData.extension).not.toHaveBeenCalled();
    });

    it("restores an expanded dated list, stress focus and closed interval, then clears origin on a direct tab", async () => {
      window.localStorage.setItem("health_time_range", "7d");
      rangeData.rolling.mockResolvedValue(Array.from({ length: 14 }, (_, i) => ({ ...complete, date: shiftIsoDate(date, -i) })));
      await renderPage(root);
      await clickAriaLabel(container, "Previous day");
      await clickButton(container, "Trends");
      const trend = '[aria-label="Garmin trends"]';
      expect(container.querySelector(trend)?.textContent?.match(/Prior 7 days/g)).toHaveLength(2);
      container.querySelector<HTMLDetailsElement>(trend + " details")!.open = true;
      const selector = trend + ' [aria-label="2026-12-22 · Daily stress · 31"]';
      await activate(selector);
      expect(document.activeElement?.id).toBe("recovery-stress");
      expect(container.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe("2026-12-22");
      expect(container.querySelector("#sleep-analysis")?.textContent).toContain("2026-12-21 – 2026-12-27");
      await back("Trends");
      expect(container.querySelector<HTMLDetailsElement>(trend + " details")?.open).toBe(true);
      expect(document.activeElement).toBe(container.querySelector(selector));
      await activate(selector);
      await clickButton(container, "Overview");
      expect(container.textContent).not.toContain("Back to Trends");
      expect(rangeData.rolling).toHaveBeenCalledTimes(1);
    });

    it("shows a pending Calendar extension without claiming an empty Garmin date", async () => {
      vi.setSystemTime(new Date(2027, 4, 10, 12));
      rangeData.search = "tab=calendar&date=" + date;
      const extension = deferred<healthMetricsService.HealthMetric[]>();
      rangeData.rolling.mockResolvedValue([]);
      rangeData.extension.mockReturnValue(extension.promise);
      await renderPage(root);
      const snapshot = () => container.querySelector('[data-detail] [aria-label="Recovery snapshot"]')!.textContent;
      expect(snapshot()).toContain("Loading Garmin readings");
      expect(snapshot()).not.toContain("No Garmin readings");
      await act(async () => { extension.resolve([complete]); await flushPage(); });
      expect(snapshot()).toContain("86 / 100");
      expect(rangeData.extension).toHaveBeenCalledTimes(1);
    });

    it("keeps the Apple date history and withholds Garmin additions while the reader is disabled", async () => {
      vi.stubEnv("NEXT_PUBLIC_GARMIN_DAILY_HEALTH", "off");
      try {
        rangeData.search = "tab=recovery&date=" + date;
        await renderPage(root);
        expect(container.querySelector("#recovery-sleep")?.textContent).toContain("Apple Health");
        expect(container.querySelector("#recovery-sleep")?.textContent).toContain("7h 42m");
        expect(container.querySelector("#recovery-sleep")?.textContent).not.toContain("86 / 100");
        expect(container.querySelector("#recovery-battery")?.textContent).toContain("disabled");
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("labels retained readings during refresh and clears values on an authoritative empty response", async () => {
      await renderPage(root);
      const next = deferred<healthMetricsService.HealthMetric[]>();
      rangeData.rolling.mockReturnValueOnce(next.promise);
      await activate('[aria-label="Refresh metrics"]');
      const snapshot = () => container.querySelector('[aria-label="Recovery snapshot"]')!.textContent;
      expect(snapshot()).toContain("Retained readings may be stale");
      expect(snapshot()).toContain("86 / 100");
      await act(async () => { next.resolve([]); await flushPage(); });
      expect(snapshot()).toContain("No Garmin readings");
      expect(snapshot()).not.toContain("86 / 100");
    });
  });
});
