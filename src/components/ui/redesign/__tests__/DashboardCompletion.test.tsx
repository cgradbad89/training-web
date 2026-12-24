import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { weightedIntensity } from "@/lib/dailyHealthQualification";
import type { HealthGoalDoc } from "@/lib/ringMath";
import { ProspectiveRings } from "../weekly/ProspectiveRings";
import { WeeklyRecovery, appleRecoveryWeek } from "../weekly/WeeklyRecovery";
import { loadFixture, recoveryFixture, ringFixture } from "../../../../../tools/fixture-preview/src/fixture/dashboard";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(node => node.textContent === label)!;
  act(() => button.click());
}

const monday = "2026-12-14";
const through = "2026-12-17";
const syntheticWeek = { source: "Garmin", rows: recoveryFixture, through } as const;

it("uses the wake-date key, weekday and effective goal without importing samples or future observations", () => {
  const version = (effectiveFrom: string, createdAt: number, tue: number) => ({
    effectiveFrom, createdAt, metrics: { sleep_total_hours: { mon: 8, tue } },
  } as HealthGoalDoc);
  const unqualified = { date: monday, resting_hr: 55, hrv: 81, nap: 1 };
  const week = appleRecoveryWeek([unqualified,
    { date: "2026-12-15", sleep_start: "2026-12-14T23:00:00Z", sleep_end: "2026-12-15T06:00:00Z", sleep_total_hours: 7 },
    { date: "2026-12-16", sleep_total_hours: 0, resting_hr: 0 },
    { date: "2026-12-19", resting_hr: 75 },
  ], monday, through, [version(monday, 1, 9), version("2026-12-15", 3, 7.5), version("2026-12-15", 2, 7)]);
  expect(week).toHaveLength(7);
  expect(week[6].date).toBe("2026-12-20");
  expect(week[0]).toMatchObject({ resting: 55, goal: 8, sleep: undefined });
  expect(week[0].nightlyHrv).toBeUndefined();
  expect(week[1]).toMatchObject({ sleep: 7, goal: 7.5 });
  expect(week[2]).toMatchObject({ sleep: 0, resting: undefined });
  expect(week[5].resting).toBeUndefined();
});

it("draws adjacent segments only and exposes values by keyboard and daily comparison", () => {
  const rows = recoveryFixture.map((row, index) => index === 1 ? { ...row, nightlyHrv: undefined } : row);
  act(() => root.render(<WeeklyRecovery {...syntheticWeek} rows={rows} />));
  expect([...host.querySelectorAll("svg")].map(svg => svg.querySelectorAll("line").length)).toEqual([3, 1, 3]);
  const point = host.querySelector<HTMLButtonElement>("button")!;
  act(() => point.focus());
  expect(host.querySelector('[role="tooltip"]')?.textContent).toBe("Dec 14 · Garmin · Main sleep · 7.1 h · Goal 8 h");
  act(() => { point.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(host.querySelector('[role="tooltip"]')).toBeNull();
  expect(document.activeElement).toBe(point);
  host.querySelector("summary")!.click();
  expect(host.querySelector("details")?.open).toBe(true);
  expect(host.querySelectorAll("tbody tr")).toHaveLength(4);
  expect(host.querySelectorAll("tbody tr")[1].children[2].textContent).toBe("—");
});

it("keeps empty measurements compact and load unavailable without asserting a sync failure", () => {
  act(() => root.render(<WeeklyRecovery {...syntheticWeek} rows={recoveryFixture.map(({ date }) => ({ date }))} />));
  expect(host.querySelectorAll("svg, details")).toHaveLength(0);
  expect(host.querySelector('[aria-label="Activity load"]')).toBeNull();
  expect(host.textContent).toContain("Garmin Exercise Load unavailable");
  expect(host.textContent).not.toMatch(/sync/i);
});

it("preserves zero, partial coverage and separate exercise load categories", () => {
  act(() => root.render(<WeeklyRecovery {...syntheticWeek} load={{ ...loadFixture, running: 0, other: null, measured: 1 }} />));
  const load = host.querySelector('[aria-label="Activity load"]')!;
  expect(load.textContent).toContain("Partial · 1/2");
  expect(load.textContent).toContain("Running · 0 pts");
  expect(load.textContent).toContain("Non-running · — pts");
});

it.each([
  [30, 40, 110], [0, 20, 40], [30, 0, 30], [0, 0, 0], [null, 20, null], [30, null, null],
])("displays %s moderate and %s vigorous once as weekly minutes", (moderate, vigorous, expected) => {
  const weighted = moderate == null || vigorous == null ? null : weightedIntensity(moderate, vigorous);
  expect(weighted).toBe(expected);
  const report = ringFixture();
  report.weeklyIntensity = { value: weighted, goal: 150, measured: weighted == null ? 0 : 1, expected: 1 };
  report.dayContribution = weighted;
  act(() => root.render(<ProspectiveRings report={report} />));
  expect(host.querySelector('[aria-label="Intensity Minutes"]')?.textContent)
    .toContain(expected == null ? "No observation" : expected + " / 150 weighted min");
});

it("shows exactly four gauges with weekly intensity unchanged for averages or today", () => {
  act(() => root.render(<ProspectiveRings report={ringFixture()} />));
  expect([...host.querySelectorAll("strong")].map(el => el.textContent)).toEqual(["Active Calories", "Intensity Minutes", "Steps", "Main Sleep"]);
  expect(host.textContent).not.toMatch(/Stand|Exercise/);
  expect(host.querySelectorAll("svg")).toHaveLength(4);
  for (const mode of ["Daily average", "Today", "This Week", "Total"]) {
    click(mode);
    expect(host.textContent).toContain("135 / 150 weighted min this week");
    expect(host.textContent).toContain("15 weighted min");
    expect(host.querySelector('[aria-label="Intensity Minutes"]')?.textContent).toContain("90%");
  }
});

it("retains qualified weekly minutes without a goal or percentage", () => {
  act(() => root.render(<ProspectiveRings report={ringFixture("no-goal")} />));
  const intensity = host.querySelector('[aria-label="Intensity Minutes"]')!;
  expect(intensity.textContent).toContain("135 weighted min");
  expect(intensity.textContent).not.toContain("%");
});

it("distinguishes missing daily measurements from a partial weekly observation", () => {
  act(() => root.render(<ProspectiveRings report={ringFixture("partial")} />));
  click("Today");
  expect(host.querySelector('[aria-label="Active Calories"]')?.textContent).toContain("No observation");
  expect(host.querySelector('[aria-label="Intensity Minutes"]')?.textContent).toContain("Partial · 3/4 days");
  expect(host.textContent).toContain("contribution · No observation");
});

it("withholds split-week achievement even if an illustrative goal is supplied", () => {
  const report = ringFixture("transition");
  report.weeklyIntensity.goal = 150;
  act(() => root.render(<ProspectiveRings report={report} />));
  expect(host.textContent).toContain("Apple Health through Dec 15 · Garmin from Dec 16");
  expect(host.textContent).toContain("25 weighted min");
  expect(host.querySelector('[aria-label="Intensity Minutes"]')?.textContent).not.toMatch(/150|%/);
  expect(host.textContent).toContain("19,200 / 20,000 steps");
});

it("keeps a mixed range in distinct Apple and Garmin charts without bridging the boundary", () => {
  const apple = appleRecoveryWeek([
    { date: monday, sleep_total_hours: 6.5 },
    { date: "2026-12-15", sleep_total_hours: 7 },
  ], monday, "2026-12-15", []);
  const garmin = recoveryFixture.map((row, index) => index < 2 ? { date: row.date } : row);
  act(() => root.render(<>
    <WeeklyRecovery rows={apple} source="Apple Health" through="2026-12-15" />
    <WeeklyRecovery rows={garmin} source="Garmin" through={through} load={loadFixture} />
  </>));
  const charts = host.querySelectorAll('section[aria-label="Recovery"]');
  expect(charts).toHaveLength(2);
  expect(charts[0].querySelectorAll("svg line")).toHaveLength(1);
  expect(charts[0].querySelector('[aria-label*="Garmin"]')).toBeNull();
  expect(charts[1].querySelectorAll("svg line")).toHaveLength(3);
  expect(charts[1].querySelector('[aria-label*="Dec 15"]')).toBeNull();
});

it("withholds even populated synthetic data before the selected Monday", () => {
  act(() => root.render(<WeeklyRecovery {...syntheticWeek} load={loadFixture} through="2026-12-13" />));
  expect(host.childElementCount).toBe(0);
});
