import { describe, expect, it } from "vitest";
import { RING_METRICS, type HealthGoalDoc } from "../ringMath";
import { healthSourceLabel, intensityForRange, ringMetricsFor, ringReadings } from "../ringSet";
import { displayRings } from "@/components/ActivityRings";

const before = "2026-11-29";
const monday = "2026-11-30";
const tuesday = "2026-12-01";
const version = (effectiveFrom: string, intensity_minutes_weekly?: number, createdAt = 1): HealthGoalDoc =>
  ({ effectiveFrom, intensity_minutes_weekly, createdAt, metrics: {} as HealthGoalDoc["metrics"] });
const goals = [version(monday, 150)];
const day = (date: string, moderate = 20, vigorous = 10) =>
  ({ date, intensity_moderate_mins: moderate, intensity_vigorous_mins: vigorous });
const four = ["steps", "intensity_minutes", "move_calories", "sleep_total_hours"];

describe("display cutover", () => {
  it("leaves the historic list and order intact on Nov 29", () => {
    expect(ringMetricsFor(before, true)).toBe(RING_METRICS);
    expect(RING_METRICS).toEqual(["steps", "exercise_mins", "move_calories", "stand_hours", "sleep_total_hours"]);
  });
  it("switches on the cutover Monday", () => expect(ringMetricsFor(monday, true)).toEqual(four));
  it("uses five legacy rings when disabled", () => expect(ringMetricsFor(tuesday, false)).toBe(RING_METRICS));
  it.each([
    [before, before, true, "Apple Health"],
    [before, monday, true, "Apple Health + Garmin"],
    [monday, tuesday, true, "Garmin"],
    [monday, tuesday, false, "Apple Health"],
    [before, tuesday, false, "Apple Health"],
  ] as const)("labels %s through %s with Garmin enabled=%s", (start, end, enabled, label) =>
    expect(healthSourceLabel(start, end, enabled)).toBe(label));
});

describe("intensity minutes", () => {
  it("combines 20 moderate and 10 vigorous into 40", () => {
    expect(intensityForRange([day(monday)], goals, monday, monday))
      .toEqual({ value: 40, goal: 150, measuredDays: 1, expectedDays: 1 });
  });
  it.each(["intensity_moderate_mins", "intensity_vigorous_mins"])("requires %s", key => {
    expect(intensityForRange([{ ...day(monday), [key]: undefined }], goals, monday, monday))
      .toMatchObject({ value: null, measuredDays: 0 });
  });
  it("keeps a measured zero", () => {
    expect(intensityForRange([day(monday, 0, 0)], goals, monday, monday)).toMatchObject({ value: 0, measuredDays: 1 });
  });
  it("includes Monday for a Tuesday day cell and excludes later dates", () => {
    expect(intensityForRange([day(monday), day(tuesday), day("2026-12-02")], goals, tuesday, tuesday))
      .toEqual({ value: 80, goal: 150, expectedDays: 2, measuredDays: 2 });
  });
  it("resets on the next Monday", () => {
    const next = "2026-12-07";
    expect(intensityForRange([day("2026-12-06"), day(next, 1, 0)], goals, next, next).value).toBe(1);
  });
  it("uses the end-date version and newest same-day save for the whole week", () => {
    const changed = [...goals, version(tuesday, 180, 3), version(tuesday, 120, 2)];
    expect(intensityForRange([day(monday)], changed, monday, tuesday).goal).toBe(180);
  });
  it("does not inherit a missing target from an older version", () => {
    expect(intensityForRange([day(monday)], [...goals, version(tuesday)], monday, tuesday).goal).toBeNull();
  });
  it("keeps the measured value and hides percentages when no goal exists", () => {
    expect(displayRings([day(monday)], [], monday, monday, { weekly: true })[1])
      .toMatchObject({ valueLabel: "40 min · Goal unavailable", hidePercent: true });
  });
  it("uses all 30 target days despite sparse readings", () => {
    expect(intensityForRange([day(tuesday)], goals, tuesday, "2026-12-30"))
      .toEqual({ goal: 4500 / 7, expectedDays: 30, value: 40, measuredDays: 1 });
  });
  it("limits YTD to cutover dates with the correct effective goals", () => {
    expect(intensityForRange([day(before), day(tuesday)], [...goals, version(tuesday, 140)], "2026-01-01", "2026-12-31"))
      .toEqual({ goal: (150 + 31 * 140) / 7, expectedDays: 32, measuredDays: 1, value: 40 });
  });
  it("prorates a custom Monday to Tuesday period even when identical to week-to-date", () => {
    expect(intensityForRange([], goals, monday, tuesday, false).goal).toBe(300 / 7);
  });
  it("withholds a period goal if any eligible date lacks a target", () => {
    expect(intensityForRange([], [version(tuesday, 150)], before, tuesday).goal).toBeNull();
  });
  it("has no eligible days before the cutover", () => {
    expect(intensityForRange([day(before)], goals, before, before))
      .toEqual({ value: null, goal: null, expectedDays: 0, measuredDays: 0 });
  });
});

describe("shared ring totals", () => {
  const rows = [{ ...day(before), steps: 10000, sleep_total_hours: 8, move_calories: 300 },
    { ...day(monday), steps: 15000, sleep_total_hours: 7, move_calories: 600 }];
  it("keeps all three cross-source totals and clips only intensity", () => {
    const rings = ringReadings(rows, goals, before, monday, { weekly: false });
    expect(rings.map(r => r.value)).toEqual([25000, 40, 900, 15]);
    expect(rings.map(r => r.expectedDays)).toEqual([2, 1, 2, 2]);
  });
  it("keeps uncapped progress", () => {
    expect(ringReadings(rows, goals, before, monday, { weekly: false })[0].progress).toBe(1.25);
  });
  it("still includes unmeasured daily goals", () => {
    expect(ringReadings(rows, goals, monday, tuesday, { weekly: true })[0])
      .toMatchObject({ measuredDays: 1, goal: 20000, progress: 0.75, pairedGoal: 10000 });
  });
  it("keeps daily steps separate from weekly intensity", () => {
    const rings = ringReadings(rows, goals, tuesday, tuesday, { weekly: true });
    expect(rings[0].value).toBeNull();
    expect(rings[1].value).toBe(40);
  });
  it("distinguishes a real zero from absent observations", () => {
    const rings = displayRings([{ date: monday, steps: 0 }], goals, monday, monday, { weekly: true });
    expect(rings[0]).toMatchObject({ hidePercent: false, progress: 0, value: 0 });
    expect(rings[2]).toMatchObject({ hidePercent: true, valueLabel: "No data" });
  });
  it("never presents a partial Apple total when Garmin fails", () => {
    const rings = displayRings(rows.slice(0, 1), goals, before, tuesday, { weekly: false, failed: true });
    expect(rings.every(r => r.hidePercent && r.value === null && r.valueLabel === "Couldn't load")).toBe(true);
  });
});
