import { outdoorWire, storedParent } from "@/lib/garmin/__tests__/addedKindFixtures";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { canonicalizePerformanceValue } from "@/utils/performanceEvidence";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { Race } from "@/types/race";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { confirmedRaceFixture, correctRaceFixture } from "@/utils/__tests__/fixtures/raceConfirmationFixture";
import { buildRaceConfirmationInput, buildRaceConfirmationRevision, normalizeRaceConfirmationHistory } from "@/utils/raceConfirmation";
import { raceGoalSeconds, raceGoalTime } from "../annualAnalysis";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const service = vi.hoisted(() => ({
  workouts: vi.fn(),
  workoutsInRange: vi.fn(),
  overrides: vi.fn(),
  races: vi.fn(),
  plans: vi.fn(),
  settings: vi.fn(),
}));
vi.mock("@/services/healthWorkouts", () => ({
  fetchHealthWorkouts: service.workouts,
  fetchHealthWorkoutsInRange: service.workoutsInRange,
}));
vi.mock("@/services/workoutOverrides", () => ({ fetchAllOverrides: service.overrides }));
vi.mock("@/services/races", () => ({ fetchRaces: service.races }));
vi.mock("@/services/plans", () => ({ fetchPlans: service.plans }));
vi.mock("@/services/userSettings", () => ({ fetchUserSettings: service.settings }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "synthetic-owner" } }) }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ replace: (href: string) => window.history.replaceState(window.history.state, "", href) }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    onClick,
    children,
    className,
    "data-activity-return": returnKey,
  }: React.ComponentProps<"a"> & {
    "data-activity-return"?: string;
  }) => (
    <a
      href={href}
      className={className}
      data-activity-return={returnKey}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
        if (href) window.history.pushState(null, "", href);
      }}
    >
      {children}
    </a>
  ),
}));

import { AppDataProvider } from "@/contexts/AppDataContext";
import { HealthDataProvider } from "@/contexts/HealthDataContext";
import Page from "../page";

const health = vi.hoisted(() => vi.fn());
vi.mock("@/services/healthMetrics", () => ({ fetchHealthMetricsRangeWithStatus: health }));
vi.mock("@/services/healthGoals", () => ({ fetchHealthGoals: async () => [] }));
vi.mock("@/services/goals", () => ({ fetchGoals: async () => [] }));

function activity(id: string, date: string, data: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: id,
    customTitle: id,
    startDate: new Date(date),
    endDate: new Date(Date.parse(date) + 3600_000),
    syncedAt: new Date(Date.parse(date) + 7200_000),
    isRunLike: true,
    hasRoute: false,
    distanceMiles: 5,
    durationSeconds: 3000,
    displayType: "Run",
    activityType: "running",
    sourceName: "Synthetic Apple Watch",
    ...data,
  } as HealthWorkout;
}

function race(id: string, date: string): Race {
  return { id, name: id, raceDate: date, raceDistance: "10K", isActive: false, createdAt: "" };
}

function correction(id: string, data: Partial<WorkoutOverride>): WorkoutOverride {
  return {
    workoutId: id,
    userId: "synthetic-owner",
    isExcluded: false,
    excludedAt: null,
    excludedReason: null,
    distanceMilesOverride: null,
    durationSecondsOverride: null,
    runTypeOverride: null,
    updatedAt: "",
    ...data,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root;
let container: HTMLElement;
const route = "/annual-insights";
function render() {
  return act(async () => {
    root.render(
      <AppDataProvider uid="synthetic-owner">
        <HealthDataProvider uid="synthetic-owner" sessionEpoch={1} isSessionCurrent={() => true} healthActive={false}>
          <Page />
        </HealthDataProvider>
      </AppDataProvider>,
    );
  });
}
const text = () => container.textContent ?? "";
const link = (href: string) => container.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
const select = (name: string) => {
  const label = [...container.querySelectorAll("label")].find((element) => element.textContent === name);
  return container.querySelector<HTMLSelectElement>(`[id="${label?.htmlFor}"]`)!;
};
const metric = (name: string) =>
  [...container.querySelectorAll("dt")].find((element) => element.textContent === name)?.nextElementSibling
    ?.textContent;

beforeEach(() => {
  vi.resetAllMocks();
  health.mockResolvedValue({ metrics: [], garminStatus: "ok" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2028-03-01T10:00:00"));
  window.history.replaceState(null, "", route);
  service.workouts.mockResolvedValue([]);
  service.workoutsInRange.mockResolvedValue([]);
  service.overrides.mockResolvedValue({});
  service.races.mockResolvedValue([]);
  service.plans.mockResolvedValue([]);
  service.settings.mockResolvedValue(null);
  container = document.createElement("main");
  container.className = "overflow-y-auto";
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label)!;
async function choose(name: string, value: string) {
  await act(async () => {
    const control = select(name);
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await render();
}
async function click(b: HTMLElement) {
  await act(async () => {
    b.focus();
    b.click();
  });
}
const dialog = () => container.querySelector("dialog")!;
const chart = (index: number) => container.querySelectorAll('[role="group"]')[index];
describe("Annual Insights entry point", () => {
  it("reconciles corrected totals, pace coverage, same-period drill-through and exact recording links through leap day", async () => {
    service.workouts.mockResolvedValue([
      activity("leap/run", "2028-02-29T23:59:59.999"),
      activity("manual run", "2028-02-10T16:00:00", {
        entrySource: "manual",
        distanceMiles: 3,
        durationSeconds: 1500,
      }),
      activity("unpriced run", "2028-02-12T15:00:00", { durationSeconds: 0, distanceMiles: 0 }),
      activity("strength record", "2028-02-15T15:00:00", {
        isRunLike: false,
        activityType: "traditionalStrengthTraining",
        displayType: "Strength",
        durationSeconds: 2700,
      }),
      activity("today", "2028-03-01T00:00:00"),
      activity("January", "2028-01-20T15:00:00", { distanceMiles: 2, durationSeconds: 1200 }),
      activity("excluded", "2028-02-20T15:00:00"),
      activity("withdrawn", "2028-02-20T16:00:00", { publicationStatus: "withdrawn" }),
      activity("unsupported provider", "2028-02-20T17:00:00", { sourceProvider: "garmin" }),
    ]);
    service.overrides.mockResolvedValue({
      "leap/run": correction("leap/run", { distanceMilesOverride: 4 }),
      excluded: correction("excluded", { isExcluded: true }),
    });
    await render();
    expect(select("Year").value).toBe("2028");
    expect(text()).toContain("2028-01-01 to 2028-02-29 · 60 days");
    expect(metric("Running distance")).toBe("9.00 mi");
    expect(text()).toContain("Totals include applicable corrections");
    expect(text()).not.toMatch(/Recorded distance|Recorded duration|Longest recorded run|Fastest recorded pace/);
    expect(text()).toContain("No baseline recordings");
    const february = chart(1).querySelectorAll("button")[1];
    expect(february.getAttribute("aria-label")).toContain("7.00 mi");
    await click(february);
    expect(select("Month").value).toBe("");
    expect(dialog().textContent).toContain("2028-02-01 to 2028-02-29");
    expect(dialog().querySelectorAll("li")).toHaveLength(2);
    await click(dialog().querySelector("button")!);
    await choose("Month", "02");
    await click(button("Selected activities"));
    expect(text()).toContain("2028-02-01 to 2028-02-29 · 29 days");
    expect(metric("Running distance")).toBe("7.00 mi");
    expect(metric("Observed runs")).toBe("3");
    expect(metric("Longest run")).toBe("4.00 mi");
    expect(metric("Weighted pace")).toBe("10:43 /mi");
    expect(text()).toContain("2 of 3 runs");
    expect(dialog().querySelector('a[href="/runs/leap%2Frun"]')?.parentElement?.textContent).toContain("Distance corrected");
    expect(dialog().querySelector('a[href="/runs/leap%2Frun"]')?.textContent).toBe("leap/run");
    expect(dialog().querySelector('a[href="/runs/manual%20run"]')?.parentElement?.textContent).toContain(
      "Manual Entry",
    );
    expect(text()).toContain("strength record");
    expect(text()).toContain("45:00 across 1 of 1");
    expect(container.querySelectorAll("li a")).toHaveLength(3);
    for (const title of ["today", "January", "excluded", "withdrawn", "unsupported provider"]) {
      expect(link(`/runs/${encodeURIComponent(title)}`)).toBeNull();
    }
    expect(service.workouts).toHaveBeenCalledExactlyOnceWith("synthetic-owner", {
      limitCount: 1000,
      onHistory: expect.any(Function),
      serverOnly: true,
    });
    expect(service.workoutsInRange).not.toHaveBeenCalled();
  });

  it("keeps scheduled races independent of completed days and preserves the month when selecting a race-only year", async () => {
    service.races.mockResolvedValue([
      race("future-race", "2028-03-20"),
      race("year/end", "2027-03-30"),
      race("wrong-month", "2027-04-01"),
      race("bad civil date", "2027-02-29"),
    ]);
    window.history.replaceState(null, "", `${route}?year=2028&month=03`);
    await render();
    expect(link("/races#race-future-race")?.parentElement?.textContent).toContain("Upcoming");
    expect(text()).toContain("No completed workout days in this selection yet");
    expect(metric("Observed runs")).toBeUndefined();
    await act(async () => {
      select("Year").value = "2027";
      select("Year").dispatchEvent(new Event("change", { bubbles: true }));
    });
    await render();
    expect(window.location.search).toBe("?year=2027&month=03");
    expect(select("Month").value).toBe("03");
    expect(link("/races#race-year%2Fend")).toBeTruthy();
    expect(text()).not.toContain("wrong-month");
    expect(text()).not.toContain("bad civil date");
  });

  it.each(["workouts", "overrides"] as const)(
    "withholds totals when %s fails and still shows the race records",
    async (source) => {
      service[source].mockRejectedValue(new Error("synthetic failure"));
      service.races.mockResolvedValue([race("saved-race", "2028-02-10")]);
      await render();
      expect(text()).toContain("Workout totals unavailable");
      expect(metric("Observed runs")).toBeUndefined();
      expect(chart(1)).toBeUndefined();
      expect(link("/races#race-saved-race")).toBeTruthy();
    },
  );

  it("keeps saved workout periods usable when the race read fails", async () => {
    service.races.mockRejectedValue(new Error("synthetic race failure"));
    service.workouts.mockResolvedValue([activity("recorded run", "2028-02-05T15:00:00")]);
    await render();
    expect(text()).toContain("Race records unavailable");
    expect(metric("Running distance")).toBe("5.00 mi");
    expect(link("/runs/recorded%20run")).toBeTruthy();
  });

  it("shows only calendar-aligned recorded changes and withholds missing baselines", async () => {
    service.workouts.mockResolvedValue([
      activity("leap-day", "2028-02-29T15:00:00"),
      activity("prior February", "2027-02-28T15:00:00"),
      activity("prior December", "2027-12-31T15:00:00", { distanceMiles: 3 }),
    ]);
    await render();
    expect(metric("Running distance")).toBe("5.00 mi");
    expect(text()).toContain("2027-01-01 to 2027-02-28 · 59 days");
    expect(container.querySelector("table tbody tr")?.lastElementChild?.textContent).toBe("0.00 mi");
    await act(async () => {
      select("Year").value = "2027";
      select("Year").dispatchEvent(new Event("change", { bubbles: true }));
    });
    await render();
    expect(metric("Running distance")).toBe("8.00 mi");
    expect(text()).toContain("2027-01-01 to 2027-12-31 · 365 days");
    expect(text()).toContain("No baseline recordings");
  });

  it("keeps capped and empty loaded history distinct from verified full coverage", async () => {
    window.history.replaceState(null, "", `${route}?year=2027&month=02`);
    service.workouts.mockResolvedValue(
      Array.from({ length: 1000 }, (_, i) => activity(`recent-${i}`, "2028-02-28T15:00:00")),
    );
    await render();
    expect(text()).toContain("No recordings available for this period");
    expect(text()).toContain("reader limit");
    expect(container.querySelector("table tbody tr")?.lastElementChild?.textContent).toBe("—");
    expect(text()).toContain("History limit reached. Changes withheld.");
    expect(container.querySelectorAll("li a")).toHaveLength(0);
  });

  it("withholds ambiguous canonical rows and retains unambiguous membership", async () => {
    service.workouts.mockResolvedValue([
      activity("duplicate", "2028-02-05T15:00:00"),
      activity("duplicate", "2028-02-06T15:00:00"),
      activity("unique", "2028-02-07T15:00:00"),
    ]);
    await render();
    expect(text()).toContain("conflicting IDs");
    expect(metric("Observed runs")).toBe("1");
    expect(metric("Running distance")).toBe("5.00 mi");
    expect(link("/runs/duplicate")).toBeNull();
    expect(link("/runs/unique")).toBeTruthy();
  });

  it.each([true, false])(
    "restores the selected month after Back with delayed data (row still present %s)",
    async (stillPresent) => {
      const row = activity("return/run", "2028-02-05T15:00:00");
      window.history.replaceState(null, "", `${route}?year=2028&month=02`);
      service.workouts.mockResolvedValueOnce([row]);
      await render();
      container.scrollTop = 410;
      await act(async () => link("/runs/return%2Frun")!.click());
      expect(window.location.pathname).toBe("/runs/return%2Frun");
      await act(async () => root.render(<div>Synthetic detail</div>));
      container.scrollTop = 0;
      const pending = deferred<HealthWorkout[]>();
      service.workouts.mockReturnValueOnce(pending.promise);
      window.history.back();
      await render();
      expect(select("Month").value).toBe("02");
      expect(container.scrollTop).toBe(0);
      await act(async () => pending.resolve(stillPresent ? [row] : []));
      expect(container.scrollTop).toBe(410);
      expect(document.activeElement).toBe(
        stillPresent ? link("/runs/return%2Frun") : container.querySelector("h1"),
      );
      expect(service.workoutsInRange).not.toHaveBeenCalled();
    },
  );
});

describe("Annual presentation over bounded evidence", () => {
  const rows = () =>
    [...container.querySelectorAll("table:first-of-type tbody tr")]
      .slice(0, 7)
      .map((row) => [...row.children].map((cell) => cell.textContent));

  it("orders the overview and shows independent calendar observations without inventing deltas", async () => {
    service.workouts.mockResolvedValue([
      activity("current", "2028-02-28T09:00:00"),
      activity("prior", "2027-02-28T09:00:00", { distanceMiles: 3, durationSeconds: 1200 }),
      activity("other", "2027-02-21T09:00:00", { isRunLike: false }),
    ]);
    window.history.replaceState(null, "", route + "?month=02&keep=1");
    await render();
    expect([...container.querySelectorAll("h2")].slice(0, 4).map((h) => h.textContent?.trim())).toEqual([
      "Annual summary",
      "Year-over-Year Performance",
      "Cumulative mileage",
      "Monthly mileage",
    ]);
    expect([...container.querySelectorAll("h2")].at(-1)?.textContent).toBe("Multi-Year Trends");
    expect(
      [...container.querySelectorAll("table")[0].querySelectorAll("thead th")].map((th) => th.textContent),
    ).toEqual(["Measurement", "Selected", "Prior", "Change"]);
    expect(text()).toContain("2028-02-01 to 2028-02-29 · 29 days");
    expect(text()).toContain("2027-02-01 to 2027-02-28 · 28 days");
    expect(rows().slice(0, 6)).toEqual([
      ["Running distance", "5.00 mi", "3.00 mi", "+2.00 mi"],
      ["Runs", "1", "1", "0"],
      ["Run time", "50:00", "20:00", "+30:00"],
      ["Weighted pace", "10:00 /mi", "6:40 /mi", "200 s/mi slower"],
      ["Longest run", "5.00 mi", "3.00 mi", "+2.00 mi"],
      ["Active run weeks", "1", "1", "0"],
    ]);
    expect(container.querySelector("table")?.textContent).toContain("Workout time—50:00—");
    const sources = container.querySelector("details")!;
    expect(sources.open).toBe(false);
    await act(async () => sources.querySelector("summary")!.click());
    expect(sources.open).toBe(true);
    await click(button("Prior activities"));
    expect(window.location.search).toBe("?month=02&keep=1");
    expect(dialog().textContent).toContain("2027-02-01 to 2027-02-28");
    expect(dialog().querySelector('a[href="/runs/prior"]')).toBeTruthy();
    expect(service.workoutsInRange).not.toHaveBeenCalled();
  });

  it("keeps missing history unavailable and excludes incompatible providers and zero denominators", async () => {
    service.workouts.mockResolvedValue([
      activity("missing", "2028-01-04T12:00:00", { distanceMiles: 0 }),
      activity("unsupported", "2027-01-04T12:00:00", { sourceProvider: "garmin" }),
    ]);
    await render();
    expect(text()).toContain("No baseline recordings");
    expect(rows()[1].slice(1, 3)).toEqual(["1", "—"]);
    expect(rows()[3].slice(1, 3)).toEqual(["—", "—"]);
    expect(text()).not.toMatch(/Infinity|NaN|100%/);
    expect(text()).toContain("No distance");
  });

  it("keeps empty history distinct from zero observations", async () => {
    await render();
    expect(rows()[1].slice(1, 3)).toEqual(["—", "—"]);
    expect(rows()[0].slice(1, 3)).toEqual(["—", "—"]);
    expect(text()).toContain("No recordings available");
    expect(text()).not.toContain("0.00 mi");
  });

  it("reconciles corrected, unrounded mileage through gaps and resets on month selection", async () => {
    vi.setSystemTime(new Date("2028-03-16T09:00:00"));
    service.workouts.mockResolvedValue([
      activity("a", "2028-01-03T12:00:00", { distanceMiles: 1.234 }),
      activity("b", "2028-03-15T12:00:00"),
      activity("today", "2028-03-16T00:00:00"),
    ]);
    service.overrides.mockResolvedValue({ b: correction("b", { distanceMilesOverride: 3.234 }) });
    await render();
    expect(metric("Running distance")).toBe("4.47 mi");
    expect(chart(0).querySelectorAll("button")).toHaveLength(3);
    expect(chart(0).querySelectorAll("button")[2].getAttribute("aria-label")).toContain("4.47 mi");
    expect(chart(1).querySelectorAll("button")[1].getAttribute("aria-label")).toContain("—");
    expect(chart(1).querySelectorAll("button")[2].getAttribute("aria-label")).toContain("3.23 mi");
    expect(text()).toContain("2028-01-01 to 2028-03-15 · 75 days");
    expect(text()).toContain("2027-01-01 to 2027-03-15 · 74 days");
    await act(async () => {
      select("Month").value = "03";
      select("Month").dispatchEvent(new Event("change", { bubbles: true }));
    });
    await render();
    expect(chart(0).querySelectorAll("button")).toHaveLength(1);
    expect(chart(0).querySelector("button")?.getAttribute("aria-label")).toContain("3.23 mi");
    expect(metric("Running distance")).toBe("3.23 mi");
    expect(link("/runs/today")).toBeNull();
  });

  it("explores cumulative points by keyboard and dismisses the tooltip", async () => {
    service.workouts.mockResolvedValue([activity("feb", "2028-02-13T12:00:00")]);
    await render();
    const buttons = chart(0).querySelectorAll("button");
    await act(async () => buttons[0].focus());
    const press = (key: string) =>
      act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    await press("ArrowRight");
    expect(document.activeElement).toBe(buttons[1]);
    expect(container.querySelector('[role="tooltip"]')?.textContent).toContain("5.00 mi");
    await press("Escape");
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    await press("Home");
    expect(document.activeElement).toBe(buttons[0]);
    await press("End");
    await act(async () => buttons[1].click());
    await render();
    expect(select("Month").value).toBe("");
    expect(dialog().textContent).toContain("2028-01-01 to 2028-02-29");
    await act(async () => {
      dialog().dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(buttons[1]);
  });
});

it.each(["2028", "2027"])("draws the prior-year line with one manual run in %s", async (manualYear) => {
  service.workouts.mockResolvedValue([
    activity("a", "2028-02-14T12:00:00"),
    activity("b", "2027-02-10T12:00:00"),
    activity("typed", manualYear + "-01-20T12:00:00", {
      entrySource: "manual",
      sourceName: "Manual Entry",
      distanceMiles: 3,
      durationSeconds: 1500,
    }),
  ]);
  await render();
  expect(text()).toContain("Compare 2027 · equivalent dates");
  expect([...chart(0).querySelectorAll('[data-series="1"]')].length).toBeGreaterThan(0);
  expect(container.querySelector("tbody tr")?.lastElementChild?.textContent).toBe(
    manualYear === "2028" ? "+3.00 mi" : "−3.00 mi",
  );
  expect(text()).not.toContain("Change withheld");
});

it("compares mixed-source workouts and shows why heart rate is withheld without hover", async () => {
  const session = (id: string, date: string, sourceName: string) =>
    activity(id, date, { isRunLike: false, activityType: "cycling", sourceName });
  service.workouts.mockResolvedValue([
    activity("a", "2028-02-14T12:00:00", { avgHeartRate: 150 }),
    activity("typed", "2028-01-20T12:00:00", {
      entrySource: "manual",
      sourceName: "Manual Entry",
      avgHeartRate: 148,
    }),
    activity("b", "2027-02-10T12:00:00"),
    session("ride", "2028-02-02T12:00:00", "Synthetic Apple Watch"),
    session("class", "2028-02-03T12:00:00", "Synthetic Studio App"),
    activity("lift", "2028-02-04T12:00:00", { isRunLike: false, activityType: "traditionalStrengthTraining" }),
    session("old ride", "2027-02-02T12:00:00", "Synthetic Apple Watch"),
  ]);
  await render();
  const sources = container.querySelector("details")!;
  expect(sources.open).toBe(false);
  const reasons = [...container.querySelectorAll("p")]
    .filter((p) => !p.closest("details"))
    .map((p) => p.textContent);
  expect(reasons).toContain("Change withheld · Different or unverified sources: Average run HR");
  const change = (name: string) =>
    [...container.querySelectorAll("tbody tr")].find((row) => row.firstElementChild?.textContent === name)
      ?.lastElementChild?.textContent;
  expect([change("Workouts"), change("Workout time")]).toEqual(["+2", "+1:40:00"]);
  expect(sources.textContent).toContain("Manual Entry");
  expect(sources.textContent).toContain("Comparisons combine Apple, Garmin and manual recordings.");
  expect(text()).not.toContain("workout comparisons need");
  await choose("Change", "percent");
  expect(text()).toContain("Zero baseline: Strength sessions");
});

it("switches full and alternative years without mutating the primary period or adding reads", async () => {
  service.workouts.mockResolvedValue([
    activity("a", "2028-02-14T12:00:00"),
    activity("b", "2027-02-10T12:00:00"),
    activity("c", "2026-02-12T12:00:00", { distanceMiles: 4 }),
  ]);
  await render();
  expect(text()).not.toContain("Recordings by activity");
  expect(dialog()).toBeNull();
  await choose("Compare", "full");
  expect(text()).toContain("2027-01-01 to 2027-12-31");
  expect(container.querySelector("tbody tr")?.lastElementChild?.textContent).toBe("—");
  await choose("Compare", "2026");
  await choose("Change", "percent");
  expect(container.querySelector("tbody tr")?.lastElementChild?.textContent).toBe("+25%");
  expect(select("Year").value).toBe("2028");
  expect([...select("Compare").options].map((o) => o.value)).not.toContain("2028");
  await choose("Month", "02");
  expect(select("Compare").value).toBe("2026");
  expect(text()).not.toContain("How your year changed");
  expect(service.workouts).toHaveBeenCalledTimes(1);
  expect(service.workoutsInRange).not.toHaveBeenCalled();
});
it("reconciles 82.56 mi in the summary, endpoint, tooltip, table and scoped evidence", async () => {
  service.workouts.mockResolvedValue([
    activity("a", "2028-01-14T12:00:00", { distanceMiles: 70 }),
    activity("b", "2028-02-10T12:00:00", { distanceMiles: 12.56 }),
  ]);
  await render();
  const end = chart(0).querySelectorAll("button")[1];
  expect(metric("Running distance")).toBe("82.56 mi");
  expect(end.getAttribute("aria-label")).toContain("82.56 mi");
  expect(container.querySelector("details table tbody tr:last-child")?.textContent).toContain("82.56 mi");
  await act(async () => end.focus());
  expect(container.querySelector('[role="tooltip"]')?.textContent).toContain("82.56 mi");
  await click(end);
  expect(dialog().textContent).toContain("2 records · 82.56 mi");
});

it("reads just the selected and comparison month through the health store", async () => {
  window.history.replaceState(null, "", route + "?year=2026&month=11");
  health.mockImplementation(async (_uid, start) => ({
    metrics: [{ date: start, sleep_total_hours: 7.5, resting_hr: 53 }], garminStatus: "ok",
  }));
  await render();
  expect(health.mock.calls).toEqual([
    ["synthetic-owner", "2026-11-01", "2026-11-30"],
    ["synthetic-owner", "2025-11-01", "2025-11-30"],
  ]);
  expect(text()).toContain("7.5 h");
  expect(text()).toContain("53.0 bpm");
  expect(text()).toContain("Apple Health.");
});

it("keeps workout results visible on a partial Garmin failure and retries the failed period", async () => {
  service.workouts.mockResolvedValue([activity("run", "2028-02-13T12:00:00")]);
  health.mockResolvedValueOnce({ metrics: [], garminStatus: "failed" });
  await render();
  expect(metric("Running distance")).toBe("5.00 mi");
  expect(text()).toContain("Couldn’t load health");
  expect(text()).not.toContain("No health data for this period");
  await click(button("Retry"));
  expect(health).toHaveBeenCalledTimes(3);
  expect(text()).toContain("No health data for this period");
  expect(text()).not.toContain("Couldn’t load health");
});

describe("Annual race results and goals", () => {
  function confirmed(seconds: number, id = "finished", date = "2028-01-03") {
    const fixture = confirmedRaceFixture({ id, date, seconds, availableAt: "2028-02-28T18:00:00Z" });
    fixture.race.targetPaceSecondsPerMile = 595; // 13.109 miles rounds to 2:10:00.
    return fixture;
  }

  function raceRow(id: string) {
    return link("/races#race-" + encodeURIComponent(id))!.parentElement!.parentElement!;
  }

  it("drills into one corrected Garmin timer while retaining the linked official finish and goal", async () => {
    const { race: saved, revision, workout } = confirmed(7542);
    const startMs = +workout.startDate;
    const wire = { ...outdoorWire, publicationRevision: 2, startMs, importedMs: startMs + 9000000,
      timerSeconds: 7600, elapsedSeconds: 7700, distanceMeters: 21097.5 };
    const run = garminParentWorkout(wire.workoutId, { ...storedParent(wire), publicationRevision: 2 });
    saved.actualRunId = revision.details.linkedWorkoutId = wire.workoutId;
    revision.observations.race.actualRunId = wire.workoutId;
    revision.observations.workout!.workoutId = wire.workoutId;
    revision.snapshotToken = canonicalizePerformanceValue(revision.observations);
    service.races.mockResolvedValue([saved]);
    service.workouts.mockResolvedValue([run]);
    await render();
    expect(metric("Observed runs")).toBe("1");
    expect(raceRow(saved.id).textContent).toContain("2:05:42");
    expect(raceRow(saved.id).textContent).toContain("4:18 faster than goal");
    await click(button("View runs"));
    expect(dialog().querySelectorAll(`a[href="/runs/${wire.workoutId}"]`)).toHaveLength(1);
    expect(dialog().textContent).toContain("Garmin · 2:06:40");
  });

  it.each([
    ["chip", "verified", "Chip time · Verified result"],
    ["gun", "owner_confirmed", "Gun time · Owner confirmed"],
    ["other", "verified", "Other timing · Verified result"],
  ] as const)("shows a validated %s finish with explicit confirmation source", async (timeBasis, status, label) => {
    const { race: saved, revision } = confirmed(7542);
    revision.details.timeBasis = timeBasis;
    revision.details.status = status;
    if (status === "owner_confirmed") revision.details.source = "Synthetic owner attestation of the official result.";
    expect(normalizeRaceConfirmationHistory(saved.confirmationHistory)).not.toBeNull();
    expect(saved.result).toBeUndefined();
    service.races.mockResolvedValue([saved]);
    await render();
    const row = raceRow(saved.id);
    expect(row.textContent).toContain("Official finish");
    expect(row.querySelector("strong")?.textContent).toBe("2:05:42");
    expect(row.textContent).toContain(label);
    expect(row.textContent).not.toContain("Entered result");
    expect(row.textContent).not.toContain("Result unavailable");
  });

  it("uses the corrected current revision and keeps conflicting entered and recorded times separate", async () => {
    const { race: saved } = confirmed(7900);
    correctRaceFixture(saved, { finishSeconds: 7542, timingReconciliation: "Synthetic corrected official result differs from recording." }, "2028-02-29T18:00:00Z");
    expect(normalizeRaceConfirmationHistory(saved.confirmationHistory)).not.toBeNull();
    saved.result = "1:55:12";
    saved.actualRunDurationSeconds = 8000;
    service.races.mockResolvedValue([saved]);
    await render();
    const row = raceRow(saved.id);
    expect(row.querySelector("strong")?.textContent).toBe("2:05:42");
    expect(row.textContent).toContain("Entered result 1:55:12");
    expect(row.textContent).toContain("Owner-entered · not verified");
    expect(row.textContent).toContain("4:18 faster than goal");
    expect(row.textContent).not.toContain("2:11:40");
    expect(row.textContent).not.toContain("2:13:20");
  });

  it("keeps entered text unverified and linked-run or legacy evidence alone unavailable", async () => {
    const { revision } = confirmed(2900);
    service.races.mockResolvedValue([
      { ...race("entered", "2028-01-03"), result: " 48:30 ", targetPaceSecondsPerMile: 480 },
      { ...race("watch", "2028-01-10"), actualRunId: "recording", actualRunDurationSeconds: 2900, targetPaceSecondsPerMile: 480 },
      { ...race("legacy", "2028-01-15"), performanceEvidence: { ...revision.details, knownAt: revision.availableAt! }, targetPaceSecondsPerMile: 480 },
    ]);
    await render();
    expect(raceRow("entered").textContent).toContain("Entered result 48:30");
    expect(raceRow("entered").textContent).toContain("Official result unavailable");
    expect(raceRow("entered").textContent).toContain("Owner-entered · not verified");
    for (const id of ["watch", "legacy"]) {
      expect(raceRow(id).textContent).toContain("Result unavailable");
      expect(raceRow(id).textContent).not.toContain("48:20");
    }
    expect(raceRow("entered").textContent).toContain("Goal 0:49:43");
    expect(text()).not.toContain("Official finish");
    expect(text()).not.toMatch(/faster than goal|slower than goal|Met goal/);
  });

  it("reports null and malformed current histories even when entered or prior results exist", async () => {
    const { race: saved } = confirmed(7542, "invalid-current");
    const current = correctRaceFixture(saved, {}, "2028-02-29T18:00:00Z");
    current.details.finishSeconds = 0;
    expect(normalizeRaceConfirmationHistory(saved.confirmationHistory)).toBeNull();
    service.races.mockResolvedValue([
      { ...saved, result: "2:08:00" },
      { ...race("null-history", "2028-02-01"), confirmationHistory: null, targetPaceSecondsPerMile: 480 },
    ]);
    await render();
    expect(raceRow(saved.id).textContent).toContain("Entered result 2:08:00");
    expect(raceRow(saved.id).textContent).toContain("Owner-entered · not verified");
    for (const id of [saved.id, "null-history"]) {
      expect(raceRow(id).textContent).toContain("Saved confirmation is invalid");
      expect(raceRow(id).textContent?.toLowerCase()).toContain("result unavailable");
      expect(raceRow(id).querySelector("strong")).toBeNull();
    }
    expect(text()).not.toMatch(/Official finish|2:05:42|faster than goal|slower than goal|Met goal/);
  });

  it.each([
    [7542, "4:18 faster than goal", "text-success"],
    [8058, "4:18 slower than goal", "text-danger"],
    [7800, "Met goal", "text-textPrimary"],
    [3000, "1:20:00 faster than goal", "text-success"],
    [30000, "6:10:00 slower than goal", "text-danger"],
  ] as const)("compares a %i-second official finish with the displayed rounded goal", async (seconds, delta, tone) => {
    const { race: saved } = confirmed(seconds);
    service.races.mockResolvedValue([saved]);
    await render();
    const row = raceRow(saved.id);
    expect(row.textContent).toContain("Goal 2:10:00");
    expect(row.querySelector("." + tone)?.textContent).toBe(delta);
    expect(row.textContent).not.toContain("-" + delta);
    if (seconds === 3000) expect(row.querySelector("strong")?.textContent).toBe("50:00");
    if (seconds === 30000) expect(row.querySelector("strong")?.textContent).toBe("8:20:00");
  });

  it.each([undefined, 0, -10, Infinity, NaN])("withholds the goal and delta for invalid pace %s", async (pace) => {
    const { race: saved } = confirmed(7542);
    saved.targetPaceSecondsPerMile = pace;
    service.races.mockResolvedValue([saved]);
    await render();
    const row = raceRow(saved.id);
    expect(row.querySelector("strong")?.textContent).toBe("2:05:42");
    expect(row.textContent).not.toMatch(/Goal |faster than goal|slower than goal|Met goal/);
  });

  it("uses custom race distance and rounds once for both the sub-hour goal and delta", async () => {
    const { race: saved, workout, revision } = confirmed(2900);
    delete saved.confirmationHistory;
    saved.raceDistance = "custom";
    saved.customDistanceMiles = 5.5;
    saved.targetPaceSecondsPerMile = 540.1;
    workout.distanceMiles = 5.5;
    workout.distanceMeters = 5.5 * 1609.344;
    const input = buildRaceConfirmationInput({
      race: saved, workout, override: null, timeZone: "America/New_York", requestId: revision.requestId,
      draft: { ...revision.details, distanceMeters: workout.distanceMeters },
    });
    const customRevision = buildRaceConfirmationRevision(input, null, revision.availableAt);
    saved.confirmationHistory = { schemaVersion: 1, chronology: "client_document_untrusted", currentRevisionId: customRevision.revisionId, revisions: { [customRevision.revisionId]: customRevision } };
    expect(normalizeRaceConfirmationHistory(saved.confirmationHistory)).not.toBeNull();
    expect(raceGoalSeconds(saved)).toBe(2971);
    expect(raceGoalTime(saved)).toBe("0:49:31");
    expect(raceGoalSeconds({ ...saved, customDistanceMiles: 0 })).toBeNull();
    expect(raceGoalSeconds({ ...saved, customDistanceMiles: Infinity })).toBeNull();
    service.races.mockResolvedValue([saved]);
    await render();
    expect(raceRow(saved.id).textContent).toContain("Goal 0:49:31");
    expect(raceRow(saved.id).textContent).toContain("1:11 faster than goal");
  });

  it("keeps today's and upcoming races, selected dates, race anchors and existing reads", async () => {
    const { race: saved } = confirmed(7542, "prior-year", "2027-03-03");
    service.races.mockResolvedValue([
      saved, race("prior/year", "2027-03-04"), race("today", "2028-03-01"), race("upcoming", "2028-03-02"),
      race("other-month", "2028-04-01"),
    ]);
    window.history.replaceState(null, "", `${route}?year=2028&month=03`);
    await render();
    expect(raceRow("today").textContent).toContain("Today");
    expect(raceRow("upcoming").textContent).toContain("Upcoming");
    expect(link("/races#race-other-month")).toBeNull();
    await choose("Year", "2027");
    expect(select("Month").value).toBe("03");
    expect(raceRow(saved.id).textContent).toContain("2:05:42");
    expect(link("/races#race-prior%2Fyear")?.getAttribute("data-activity-return")).toBe("race:prior/year");
    expect(service.races).toHaveBeenCalledTimes(1);
    expect(service.workoutsInRange).not.toHaveBeenCalled();
  });
});

it("keeps excluded runs out of zone coverage and training weeks", async () => {
  service.workouts.mockResolvedValue([activity("exclude", "2028-02-13T12:00:00"), activity("keep", "2028-02-20T12:00:00")]);
  service.overrides.mockResolvedValue({ exclude: correction("exclude", { isExcluded: true }) });
  await render();
  expect(text()).toContain("0 of 1 runs have zones");
  expect(text()).toContain("No zone data yet");
  expect(metric("Training weeks")).toBe("1 of 10");
});
