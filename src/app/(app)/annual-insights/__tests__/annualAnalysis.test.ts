import { mpsToSecPerMile } from "@/utils/pace";
import { expect, it, describe } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import { annualCalendarRange, completedAnnualRange, annualWorkoutRecords } from "@/utils/reporting/annualActivity";
import {
  changeLabel,
  comparison,
  consistency,
  correspondingRange,
  days,
  display,
  efficiencyPoints,
  historyBoundary,
  mileageSeries,
  summarize,
  windows,
} from "../annualAnalysis";
function run(date: string, distanceMiles = 5, durationSeconds = 3000, patch: Partial<HealthWorkout> = {}) {
  return {
    workoutId: date,
    startDate: new Date(date + "T12:00:00"),
    activityType: "running",
    isRunLike: true,
    sourceName: "Test Watch",
    distanceMiles,
    durationSeconds,
    ...patch,
  } as HealthWorkout;
}
const year = annualCalendarRange("2026", ""),
  ytd = { ...year, end: "2026-12-11" };
const history = (...records: HealthWorkout[]) => annualWorkoutRecords(records, {});
const period = (...records: HealthWorkout[]) => summarize(history(...records), year);
const single = (miles: number, seconds = 3000) => period(run("2026-01-01", miles, seconds)).metrics;
describe("civil periods", () => {
  it.each([
    ["2025", "", "2025-12-31"],
    ["2026", "", "2026-12-11"],
    ["2026", "12", "2026-12-11"],
    ["2024", "02", "2024-02-29"],
  ])("closes %s %s on %s", (y, m, end) => {
    expect(completedAnnualRange(annualCalendarRange(y, m), new Date(2026, 11, 12))?.end).toBe(end);
  });
  it("has no completed current-year day on Jan 1 or future dates", () => {
    expect(completedAnnualRange(year, new Date(2026, 0, 1))).toBeNull();
    expect(completedAnnualRange(annualCalendarRange("2027", ""), new Date(2026, 10, 1))).toBeNull();
  });
  it("aligns YTD without normalizing unequal days", () => {
    expect(correspondingRange(ytd, "2025", "")).toEqual({ start: "2025-01-01", end: "2025-12-11" });
    expect(days(correspondingRange(ytd, "2024", ""))).toBe(346);
    expect(days(correspondingRange(ytd, "2025", "", true))).toBe(365);
    expect(correspondingRange({ start: "2026-12-01", end: ytd.end }, "2024", "12").end).toBe("2024-12-11");
  });
  it("maps leap cutoffs and whole February in both directions", () => {
    expect(correspondingRange({ start: "2024-01-01", end: "2024-02-29" }, "2023", "").end).toBe("2023-02-28");
    expect(correspondingRange(annualCalendarRange("2025", "02"), "2024", "02").end).toBe("2024-02-29");
    expect(correspondingRange(annualCalendarRange("2024", "02"), "2023", "02").end).toBe("2023-02-28");
    expect(correspondingRange({ start: "2025-01-01", end: "2025-02-28" }, "2024", "").end).toBe("2024-02-28");
  });
  it.each(["2026-03-15", "2026-11-08"])("spans DST ending %s", (end) => {
    const pair = windows({ ...year, end }, "28")!;
    expect(pair.map(days)).toEqual([28, 28]);
  });
  it("uses calendar boundaries without sliding to available records", () => {
    expect(windows(year, "28")).toEqual([
      { start: year.start, end: "2026-01-28" },
      { start: "2026-12-04", end: year.end },
    ]);
    expect(windows(ytd, "28")![1].start).toBe("2026-11-14");
    expect(windows(year, "90")).toEqual([
      { start: year.start, end: "2026-03-31" },
      { start: "2026-10-03", end: year.end },
    ]);
    expect(windows(year, "quarters")![1].start).toBe("2026-10-01");
    expect(windows(ytd, "quarters")![1]).toEqual({ start: "2026-07-01", end: "2026-09-30" });
    expect(windows({ ...year, end: "2026-06-29" }, "quarters")).toBeNull();
    expect(windows({ ...year, end: "2026-02-24" }, "28")).toBeNull();
    expect(windows({ ...year, end: "2026-02-25" }, "28")).not.toBeNull();
    expect(windows({ ...year, end: "2026-06-01" }, "90")).toBeNull();
  });
});
describe("recorded observations", () => {
  it("500 vs 400 gives +100 mi and +25% without asserting verified coverage", () => {
    const m = single(500).miles;
    expect(m.status).toBe("recorded");
    const delta = comparison(m, single(400).miles);
    expect(delta).toEqual({ delta: 100, percent: 25 });
    expect(changeLabel("miles", delta, true)).toBe("+25%");
    expect(changeLabel("miles", delta)).toBe("+100.00 mi");
    expect(comparison(m, m, false)).toBe("Different periods");
  });
  it("uses timer seconds, unequal distances and directional pace", () => {
    const stats = period(run("2026-02-01", 3, 1800), run("2026-02-14", 7, 3360));
    expect(display("pace", stats.metrics.pace.value)).toBe("8:36 /mi");
    const a = single(1, 585).pace,
      b = single(1, 630).pace;
    expect(changeLabel("pace", comparison(a, b))).toBe("45 s/mi faster");
    expect(changeLabel("pace", comparison(b, a))).toBe("45 s/mi slower");
    expect(display("time", 5160)).toBe("1:26:00");
  });
  it("compares 40 and 72 miles over 28 days", () => {
    const pair = windows(year, "28")!;
    const h = history(run("2026-01-01", 40), run("2026-12-31", 72));
    const [a, b] = pair.map((range) => summarize(h, range, true).metrics);
    expect([a.weekly.value, b.weekly.value]).toEqual([10, 18]);
    expect(comparison(b.weekly, a.weekly)).toEqual({ delta: 8, percent: 80 });
    expect(b.frequency.value).toBe(0.25);
  });
  it("distinguishes measured zero distance from absent baseline and unusable pace", () => {
    const a = single(20),
      b = period(run("2026-01-02", 0, 100, { distanceMeters: 0 })).metrics;
    expect(comparison(a.miles, b.miles)).toEqual({ delta: 20, percent: null });
    expect(changeLabel("miles", comparison(a.miles, b.miles), true)).toBe("—");
    expect(b.pace.value).toBeNull();
    expect(comparison(a.miles, single(0).miles)).toBe("No baseline");
    expect(comparison(a.miles, period().metrics.miles)).toBe("No baseline");
  });
  it("rejects boundary-day totals without disqualifying the next month", () => {
    const rows = [run("2026-01-15"), run("2026-02-01")];
    const h = { ...history(...rows), boundary: historyBoundary(rows, false) };
    expect(summarize(h, year).limited).toBe(true);
    expect(comparison(summarize(h, year).metrics.runs, single(5).runs)).toBe("History limit");
    expect(summarize(h, annualCalendarRange("2026", "02")).limited).toBe(false);
    expect(historyBoundary(rows, true)).toBeUndefined();
  });
  it("gates partial measurement pairs independently of count", () => {
    const a = period(run("2026-01-12", 6, 0), run("2026-01-15", 0, 120), run("2026-01-19")).metrics;
    expect(comparison(a.pace, single(4).pace)).toBe("Partial coverage");
    expect(a.time.samples).toHaveLength(2);
    expect(a.miles.samples).toHaveLength(2);
    expect(comparison(a.runs, single(4).runs)).toEqual({ delta: 2, percent: 200 });
  });
  it("withholds incompatible providers and method versions", () => {
    const value = single(10).miles;
    expect(comparison(value, { ...value, providers: ["different"] })).toMatch(/sources/);
    expect(comparison(value, { ...value, method: "other-v2" })).toBe("Different methods");
  });
  it("counts distinct Monday weeks, partial edges, calendar gaps and recorded streaks", () => {
    const range = { start: "2026-01-01", end: "2026-01-27" };
    const report = summarize(
      history(...[1, 2, 5, 19, 26].map((d) => run("2026-01-" + String(d).padStart(2, "0")))),
      range,
    );
    expect(report.weeks).toBe(5);
    expect(report.metrics.active.value).toBe(4);
    expect(report.metrics.frequency.value).toBe(1);
    expect(consistency(report)).toMatchObject({ best: 2, days: 5, peak: { partial: true, miles: 10 } });
  });
  it("retains distinct possible mirrors, withholds conflicting IDs and honors confirmed exclusions", () => {
    const a = run("2026-04-05"),
      b = { ...a, workoutId: "b" };
    expect(history(a, b).records.length).toBe(2);
    expect(history(a, a).duplicates).toHaveLength(2);
    expect(annualWorkoutRecords([a, b], { b: { isExcluded: true } as never }).records).toEqual([a]);
  });
  it("uses only actual dated efficiency inputs and recognized strength categories", () => {
    const a = run("2026-03-02", 6, 3600, { avgHeartRate: 150, avgPaceSecPerMile: 600 });
    expect(efficiencyPoints([a, run("2026-04-01")])[0].value).toBeCloseTo(0.04);
    const stats = period(
      a,
      run("2026-01-01", 0, 1500, { isRunLike: false, activityType: "coreTraining" }),
      run("2026-01-02", 0, 2400, { isRunLike: false, activityType: "cycling" }),
    );
    expect(stats.metrics.strength.value).toBe(1);
    expect(stats.metrics.cross.value).toBe(2400);
  });
  it("reconciles multiple series using original precision and no future months", () => {
    const h = history(run("2026-01-01", 12.554), run("2026-03-01", 70.004), run("2025-02-14", 40));
    for (const y of ["2026", "2025"]) {
      const r = correspondingRange({ ...year, end: "2026-03-02" }, y, "");
      const s = mileageSeries(h, r);
      expect(s.points.length).toBe(3);
      expect(s.points.at(-1)?.cumulative.value).toBe(summarize(h, r).metrics.miles.value);
      expect(s.points.at(-1)?.partial).toBe(true);
    }
    expect(display("miles", mileageSeries(h, ytd).points.at(-1)!.cumulative.value)).toBe("82.56 mi");
  });
});

it("allows session counts alongside manual entries without pooling timed methods", () => {
  const a = run("2026-01-01"),
    b = run("2026-01-02", 3, 1200, { entrySource: "manual" });
  const both = period(a, b).metrics,
    prior = period(a).metrics;
  expect(comparison(both.runs, prior.runs)).toEqual({ delta: 1, percent: 100 });
  expect(comparison(both.time, prior.time)).toMatch(/sources/);
  expect(comparison(both.runs, { ...prior.runs, providers: ["other"] })).toMatch(/sources/);
  expect(comparison(prior.miles, { ...prior.miles, value: Number.MIN_VALUE })).toMatchObject({ percent: null });
});

it("uses the shared conversion from speed to per-mile time for the same run", () => {
  const pace = mpsToSecPerMile(1609.344 / 585);
  expect(display("pace", pace)).toBe(display("pace", single(1, 585).pace.value));
  expect(display("pace", pace)).toBe("9:45 /mi");
});

it("guards an ordinary page filled by a recent delta despite a stale full-read flag", () => {
  const recent = Array.from({ length: 999 }, () => run("2026-06-01"));
  expect(historyBoundary(recent, true)).toBeUndefined();
  expect(historyBoundary([...recent, run("2025-05-31")], true)).toBe("2025-05-31");
});
