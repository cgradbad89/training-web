import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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

    (authHook.useAuth as any).mockReturnValue({ user: { uid: "test-user-123" }, loading: false, sessionEpoch: 1, isSessionCurrent: sessionCurrent });
    rangeData.rolling.mockReset().mockResolvedValue([{ date: "2026-07-17", weight_lbs: 160 }]);
    (healthMetricsService.fetchHourlyHeartRate as any).mockResolvedValue(null);
    (healthMetricsService.fetchHealthGoals as any).mockResolvedValue(null);
    (healthMetricsService.fetchAllHealthMetrics as any).mockResolvedValue([]);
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
    expect(recovery?.textContent).toContain("Sleep duration7.3 h");
    expect(recovery?.textContent).toContain("Awake time0 min");
    expect(recovery?.textContent).toContain("Sleep goal for this wake date · 7 h");
    expect(recovery?.textContent).toContain("Nightly HRVUnavailable");
    expect(recovery?.textContent).toContain("Sleep stagesUnavailable");

    await clickAriaLabel(container, "Next wake date");
    expect(input?.value).toBe("2026-08-29");
    expect(recovery?.textContent).toContain("Sleep durationUnavailable");
    expect(recovery?.textContent).toContain("Awake time4 min");
    expect(recovery?.textContent).toContain("Sleep goal for this wake date · 9 h");

    await clickButton(container, "View sleep trends");
    expect(container.textContent).toContain("2 of 31 wake dates recorded");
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

    const summary = container.querySelector('section[aria-label="Health overview"]');
    expect(summary?.textContent).toContain("Sleep0.0 h");
    const leadMetrics = summary?.querySelector('[aria-label="Sleep and resting heart rate"]');
    expect(leadMetrics?.textContent).toContain("Wake date · 2026-08-29");
    expect(leadMetrics?.textContent).toContain("Resting heart rateUnavailable");
    const goals = container.querySelector('[aria-label="Edit ring goals"]');
    expect(summary && goals && (summary.compareDocumentPosition(goals) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    await clickButton(container, "This Week");
    expect(summary?.textContent).toContain("Average recorded sleep3.0 h");
    await clickButton(container, "30D");
    expect(summary?.textContent).toContain("Average recorded sleep4.7 h");
    await clickButton(container, "Today");
    await clickButton(container, "Inspect wake date");

    const recovery = container.querySelector('section[aria-label="Recovery"]');
    expect(recovery?.textContent).toContain("Sleep duration0.0 h");
    expect(recovery?.textContent).toContain("Sleep goal for this wake date · 9 h");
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
    expect(duration?.previousElementSibling?.textContent).toBe("4.7 hrs");
    const weekday = (label: string) => [...container.querySelectorAll("tr")]
      .find((row) => row.cells[0]?.textContent === label)?.cells[3];
    expect(weekday("Fri")?.textContent).toBe("—");
    expect(weekday("Sat")?.textContent).toBe("4.0 hrs");
    expect(weekday("Sat")?.classList.contains("text-textPrimary")).toBe(true);
    expect(container.textContent).toContain("3 of 31 wake dates recorded");
  });

  it("distinguishes a covered empty wake date from an unavailable goal read", async () => {
    rangeData.search = "tab=recovery&date=2026-08-28";
    vi.mocked(fetchRingGoals).mockRejectedValueOnce(new Error("synthetic unavailable goals"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderPage(root);
    expect(container.querySelector<HTMLInputElement>('section[aria-label="Recovery"] input')?.value).toBe("2026-08-28");
    expect(container.textContent).toContain("No health record for this wake date.");
    expect(container.textContent).toContain("Sleep goal unavailable");
    expect(container.textContent).not.toContain("Sleep goal for this wake date · 8 h");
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
    (healthMetricsService.fetchAllHealthMetrics as any)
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
});
