import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { Race } from "@/types/race";
import type { WorkoutOverride } from "@/types/workoutOverride";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const service = vi.hoisted(() => ({
  workouts: vi.fn(), workoutsInRange: vi.fn(), overrides: vi.fn(), races: vi.fn(), plans: vi.fn(), settings: vi.fn(),
}));
vi.mock("@/services/healthWorkouts", () => ({
  fetchHealthWorkouts: service.workouts, fetchHealthWorkoutsInRange: service.workoutsInRange,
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
  default: ({ href, onClick, children, className, "data-activity-return": returnKey }: React.ComponentProps<"a"> & {
    "data-activity-return"?: string;
  }) => (
    <a href={href} className={className} data-activity-return={returnKey} onClick={(event) => {
      onClick?.(event);
      event.preventDefault();
      if (href) window.history.pushState(null, "", href);
    }}>{children}</a>
  ),
}));

import { AppDataProvider } from "@/contexts/AppDataContext";
import Page from "../page";

function activity(id: string, date: string, data: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: id, customTitle: id, startDate: new Date(date), endDate: new Date(Date.parse(date) + 3600_000),
    syncedAt: new Date(Date.parse(date) + 7200_000), isRunLike: true, hasRoute: false, distanceMiles: 5,
    durationSeconds: 3000, displayType: "Run", activityType: "running", sourceName: "Synthetic Apple Watch",
    ...data,
  } as HealthWorkout;
}

function race(id: string, date: string): Race {
  return { id, name: id, raceDate: date, raceDistance: "10K", isActive: false, createdAt: "" };
}

function correction(id: string, data: Partial<WorkoutOverride>): WorkoutOverride {
  return {
    workoutId: id, userId: "synthetic-owner", isExcluded: false, excludedAt: null, excludedReason: null,
    distanceMilesOverride: null, durationSecondsOverride: null, runTypeOverride: null, updatedAt: "", ...data,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let root: Root;
let container: HTMLElement;
const route = "/annual-insights";
function render() {
  return act(async () => {
    root.render(<AppDataProvider uid="synthetic-owner"><Page /></AppDataProvider>);
  });
}
const text = () => container.textContent ?? "";
const link = (href: string) => container.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
const select = (name: string) => {
  const label = [...container.querySelectorAll("label")].find((element) => element.textContent === name);
  return container.querySelector<HTMLSelectElement>(`[id="${label?.htmlFor}"]`)!;
};
const metric = (name: string) =>
  [...container.querySelectorAll("dt")].find((element) => element.textContent === name)?.nextElementSibling?.textContent;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2028-03-01T10:00:00"));
  window.history.replaceState(null, "", route);
  service.workouts.mockResolvedValue([]); service.workoutsInRange.mockResolvedValue([]);
  service.overrides.mockResolvedValue({}); service.races.mockResolvedValue([]);
  service.plans.mockResolvedValue([]); service.settings.mockResolvedValue(null);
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

describe("Annual Insights entry point", () => {
  it("reconciles corrected totals, pace coverage, same-period drill-through and exact recording links through leap day", async () => {
    service.workouts.mockResolvedValue([
      activity("leap/run", "2028-02-29T23:59:59.999"),
      activity("manual run", "2028-02-10T16:00:00", { entrySource: "manual", distanceMiles: 3, durationSeconds: 1500 }),
      activity("unpriced run", "2028-02-12T15:00:00", { durationSeconds: 0, distanceMiles: 0 }),
      activity("strength record", "2028-02-15T15:00:00", {
        isRunLike: false, activityType: "traditionalStrengthTraining", displayType: "Strength", durationSeconds: 2700,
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
    expect(text()).toContain("2028-01-01 to 2028-02-29 · 60 completed days");
    expect(metric("Recorded distance")).toBe("9.00 mi");
    expect(text()).toContain("Comparison unavailable");
    const february = container.querySelector<HTMLButtonElement>('button[aria-label="View February recordings"]')!;
    expect(february.textContent).toContain("7.00 mi");
    await act(async () => february.click());
    await render();
    expect(select("Month").value).toBe("02");
    expect(document.activeElement?.textContent).toBe("February 2028 recordings");
    expect(text()).toContain("2028-02-01 to 2028-02-29 · 29 completed days");
    expect(metric("Recorded distance")).toBe("7.00 mi");
    expect(metric("Observed runs")).toBe("3");
    expect(metric("Longest recorded run")).toBe("4.00 mi");
    expect(metric("Weighted pace")).toBe("10:43 /mi");
    expect(text()).toContain("2 of 3 runs");
    expect(link("/runs/leap%2Frun")?.textContent).toBe("leap/run");
    expect(link("/runs/manual%20run")?.parentElement?.textContent).toContain("Manual Entry");
    expect(text()).toContain("strength record");
    expect(text()).toContain("45:00 recorded across 1 of 1");
    expect(container.querySelectorAll("li a")).toHaveLength(3);
    for (const title of ["today", "January", "excluded", "withdrawn", "unsupported provider"]) {
      expect(link(`/runs/${encodeURIComponent(title)}`)).toBeNull();
    }
    expect(service.workouts).toHaveBeenCalledExactlyOnceWith("synthetic-owner", { limitCount: 1000, serverOnly: true });
    expect(service.workoutsInRange).not.toHaveBeenCalled();
  });

  it("keeps scheduled races independent of completed days and preserves the month when selecting a race-only year", async () => {
    service.races.mockResolvedValue([
      race("future-race", "2028-03-20"), race("year/end", "2029-03-30"), race("wrong-month", "2029-04-01"),
      race("bad civil date", "2029-02-29"),
    ]);
    window.history.replaceState(null, "", `${route}?year=2028&month=03`);
    await render();
    expect(link("/races#race-future-race")?.parentElement?.textContent).toContain("Upcoming");
    expect(text()).toContain("No completed workout days in this selection yet");
    expect(metric("Observed runs")).toBeUndefined();
    await act(async () => {
      select("Year").value = "2029";
      select("Year").dispatchEvent(new Event("change", { bubbles: true }));
    });
    await render();
    expect(window.location.search).toBe("?year=2029&month=03");
    expect(select("Month").value).toBe("03");
    expect(link("/races#race-year%2Fend")).toBeTruthy();
    expect(text()).not.toContain("wrong-month");
    expect(text()).not.toContain("bad civil date");
  });

  it.each(["workouts", "overrides"] as const)("withholds totals when %s fails and still shows the race records", async (source) => {
    service[source].mockRejectedValue(new Error("synthetic failure"));
    service.races.mockResolvedValue([race("saved-race", "2028-02-10")]);
    await render();
    expect(text()).toContain("Workout totals unavailable");
    expect(metric("Observed runs")).toBeUndefined();
    expect(container.querySelector('button[aria-label="View February recordings"]')).toBeNull();
    expect(link("/races#race-saved-race")).toBeTruthy();
  });

  it("keeps saved workout periods usable when the race read fails", async () => {
    service.races.mockRejectedValue(new Error("synthetic race failure"));
    service.workouts.mockResolvedValue([activity("recorded run", "2028-02-05T15:00:00")]);
    await render();
    expect(text()).toContain("Race records unavailable");
    expect(metric("Recorded distance")).toBe("5.00 mi");
    expect(link("/runs/recorded%20run")).toBeTruthy();
  });

  it("does not claim a year-over-year change when both years have some records", async () => {
    service.workouts.mockResolvedValue([
      activity("leap-day", "2028-02-29T15:00:00"),
      activity("prior February", "2027-02-28T15:00:00"),
      activity("prior December", "2027-12-31T15:00:00", { distanceMiles: 3 }),
    ]);
    await render();
    expect(metric("Recorded distance")).toBe("5.00 mi");
    expect(text()).toContain("Comparison unavailable");
    await act(async () => {
      select("Year").value = "2027";
      select("Year").dispatchEvent(new Event("change", { bubbles: true }));
    });
    await render();
    expect(metric("Recorded distance")).toBe("8.00 mi");
    expect(text()).toContain("2027-01-01 to 2027-12-31 · 365 completed days");
    expect(text()).toContain("Comparison unavailable");
  });

  it("keeps capped and empty loaded history distinct from verified full coverage", async () => {
    window.history.replaceState(null, "", `${route}?year=2027&month=02`);
    service.workouts.mockResolvedValue(Array.from({ length: 1000 }, (_, i) =>
      activity(`recent-${i}`, "2028-02-28T15:00:00")));
    await render();
    expect(text()).toContain("No loaded recordings for these dates");
    expect(text()).toContain("history cannot verify coverage");
    expect(metric("Observed runs")).toBe("0");
    expect(metric("Recorded distance")).toBe("—");
    expect(text()).toContain("Comparison unavailable");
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
    expect(metric("Recorded distance")).toBe("5.00 mi");
    expect(link("/runs/duplicate")).toBeNull();
    expect(link("/runs/unique")).toBeTruthy();
  });

  it.each([true, false])("restores the selected month after Back with delayed data (row still present %s)", async (stillPresent) => {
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
    expect(document.activeElement).toBe(stillPresent ? link("/runs/return%2Frun") : container.querySelector("h1"));
    expect(service.workoutsInRange).not.toHaveBeenCalled();
  });
});
