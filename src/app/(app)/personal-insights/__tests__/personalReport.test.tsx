import { HR_ZONE_MODEL_VERSION } from "@/utils/zones";
import { weekIsPartial, zoneTime } from "@/components/insights/personalReport";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { InsightBars } from "@/components/insights/InsightControls";
import { workoutCategory as category, workoutGroups as distribution, loadObservation, reportDates, reportWeeks, timer } from "@/components/insights/personalReport";
import { inRange } from "@/components/activities/activityPresentation";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { selectRuns } from "@/utils/runSelection";
import { observedRunningStats } from "@/utils/reporting/annualActivity";
import { buildWeeklyLoadModel } from "@/utils/weeklyLoad";
import { buildVo2TrendSeries } from "@/utils/vo2Trend";
import { buildPaceTrendsByDistanceBucket } from "@/utils/paceTrends";
import { buildWeatherCorrelationData } from "../weatherCorrelation";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";

const day = "2026-12-12";
const row = (id: string, fields: Partial<HealthWorkout> = {}) => ({
  workoutId: id, startDate: parseLocalDate(day), durationSeconds: 1800, distanceMiles: 3,
  isRunLike: true, activityType: "running", avgHeartRate: null, ...fields,
} as HealthWorkout);

describe("Personal Insights evidence", () => {
  it.each([["30", "2026-11-13"], ["90", "2026-09-14"], ["weeks", "2026-10-19"],
  ["ytd", "2026-01-01"], ["all", "2025-03-02"]])("bounds %s by local date", (mode, start) => {
    expect(reportDates({ mode }, day, "2025-03-02")).toEqual({ start, end: day });
  });
  it("does not drift across the spring transition", () => {
    expect(reportDates({ mode: "30" }, "2026-03-22", day).start).toBe("2026-02-21");
  });
  it("clips current months and keeps historical leap days", () => {
    expect(reportDates({ mode: "year", month: 11 }, day, day).end).toBe(day);
    expect(reportDates({ mode: "year", year: 2024, month: 1 }, day, day).end).toBe("2024-02-29");
  });
  it("keeps edges, unoccupied weeks and individual identities", () => {
    const weeks = reportWeeks({ start: "2026-11-25", end: day }, [row("a"), row("b")]);
    expect(weeks.map(w => [w.day, w.rows.length, w.partial])).toEqual([
      ["2026-11-23", 0, true], ["2026-11-30", 0, false], ["2026-12-07", 2, true]]);
  });
  it("distinguishes a completed Sunday from the Sunday in progress", () => {
    const sunday = "2026-12-06";
    expect(weekIsPartial(sunday, sunday, day)).toBe(false);
    expect(weekIsPartial(sunday, sunday, sunday)).toBe(true);
    expect(weekIsPartial(sunday, "2026-12-05", day)).toBe(true);
  });
  it("keeps eligible earlier Apple readings for the header alone", () => {
    const range = reportDates({ mode: "30" }, day, day);
    const readings = buildVo2TrendSeries([{ date: "2026-10-14", value: 44 }, { date: "2026-12-13", value: 51 }], { asOf: range.end });
    expect(readings.points.at(-1)?.value).toBe(44);
    expect(readings.points.filter(p => p.date >= range.start)).toEqual([]);
    expect(readings.excluded.afterAsOf).toBe(1);
  });
  it("pairs only elapsed time with measured distance for pace", () => {
    const runs = selectRuns([row("a"), row("b", { distanceMiles: 7, durationSeconds: 3360 }), row("c", { distanceMiles: 0, durationSeconds: 1500 }), row("d", { isRunLike: false })]);
    expect(observedRunningStats(runs)).toMatchObject({ count: 3, miles: 10, pace: 516, paceCount: 2, duration: { seconds: 6660 } });
  });
  it("uses corrected and excluded membership before grouping", () => {
    const rows = selectEffectiveWorkouts([row("a"), row("b")], { a: { distanceMilesOverride: 7 }, b: { isExcluded: true } } as Record<string, WorkoutOverride>);
    expect(rows.map(r => r.workoutId)).toEqual(["a"]);
    expect(observedRunningStats(rows).longestMiles).toBe(7);
  });
  it("withholds future runs from the final pace week", () => {
    const range = { start: "2026-12-01", end: day };
    const runs = [row("a"), row("future", { startDate: parseLocalDate("2026-12-13"), durationSeconds: 1000 })];
    expect(buildPaceTrendsByDistanceBucket(runs.filter(w => inRange(w, range)), 8, parseLocalDate(day)).at(-1)?.medium).toBe(600);
  });
  it("keeps measured zero and unavailable duration distinct", () => {
    expect(timer([row("a", { durationSeconds: 0 }), row("b", { durationSeconds: NaN })])).toEqual({ count: 1, seconds: 0 });
    expect(timer([])).toEqual({ count: 0, seconds: null });
  });
  it("isolates load methods and preserves recorded zero", () => {
    const streamed = row("a", { trainingLoadV2: 0, trainingLoadMethod: "streamed" });
    expect(loadObservation(streamed, 185, 59)).toEqual({ value: 0, method: "HR stream · stored" });
    expect(loadObservation(row("b"), 185, 59)).toBeNull();
    expect(loadObservation(row("c", { avgHeartRate: 142 }), 185, 59)?.method).toBe("Average HR · calculated");
    expect(loadObservation(row("d", { trainingLoadV2: 20 }), 185, 59)?.method).toBeNull();
    expect(buildWeeklyLoadModel([streamed], 185, 59, parseLocalDate(day)).weeks.at(-1)?.activities[0].load).toBe(0);
  });
  it("does not convert generic sessions to a specific class", () => {
    const generic = row("one", { activityType: "workout", displayType: "Workout", isRunLike: false });
    expect(category(generic)).toBe("Workout");
    expect(distribution([generic, { ...generic, workoutId: "two" }])[0].count).toBe(2);
  });
  it("retains weather without HR while excluding observations beyond the cutoff", () => {
    const weather = { tempF: 62 } as HealthWorkout["weather"];
    const data = buildWeatherCorrelationData([row("a", { weather }), row("b", { weather, avgHeartRate: 150 }), row("c", { weather, startDate: parseLocalDate("2026-12-13") })], 180, parseLocalDate(day));
    expect(data.map(d => d.workoutId)).toEqual(["a", "b"]);
    expect(data.filter(d => d.avgHeartRate != null)).toHaveLength(1);
  });
  it("allows keyboard inspection of a missing week without fabricating a value", () => {
    const host = document.createElement("div"), root = createRoot(host), select = vi.fn();
    const points = [0, 1].map(i => ({ day: toLocalIsoDate(new Date(2026, 11, 7 + i * 7)), value: i ? null : 0, description: i ? "Unavailable" : "Zero" }));
    act(() => root.render(<InsightBars label="Load" points={points} index={0} select={select} />));
    const buttons = host.querySelectorAll("button");
    expect(buttons[1].textContent).toContain("—");
    expect(buttons[0].textContent).not.toContain("—");
    act(() => buttons[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(select).toHaveBeenCalledWith(1);
    act(() => root.unmount());
  });
});

it("keeps measured zone time separate from average HR and earlier anchors", () => {
  const cache = {
hrZoneModelVersion: HR_ZONE_MODEL_VERSION, maxHr: 185, restingHr: 59,
    hrZones: [10, 20, 30, 40, 50].map((seconds, i) => ({ zone: i + 1, seconds }))
} as HealthWorkout["zoneBreakdown"];
  const inputs = [row("covered", { zoneBreakdown: cache }), row("summary", { avgHeartRate: 157 })];
  expect(zoneTime(inputs, 185, 59)).toEqual({ covered: 1, total: 150, seconds: [10, 20, 30, 40, 50] });
  expect(zoneTime(inputs, 186, 59).covered).toEqual(0);
});
