import { describe, expect, it } from "vitest";
import { buildDailyHealthReport, healthReportingDate, healthReportingRange,
  type DailyHealthReportingPolicy, type HealthReportingPeriod, type ProspectiveHealthGoal } from "../dailyHealthReporting";
import { DEFAULT_GOALS, periodRingProgress, type HealthGoalDoc } from "../ringMath";
import { appleDailyDefinitions, garminDailyMetrics, type DailyHealthMetric, type ResolvedHealthDay } from "@/types/dailyHealth";

const weekday = (goal: number) => ({ sun: goal, mon: goal, tue: goal, wed: goal, thu: goal, fri: goal, sat: goal });
const legacyGoal = (effectiveFrom: string, createdAt: number, steps: number): HealthGoalDoc => ({
  effectiveFrom, createdAt, metrics: { steps: weekday(steps), exercise_mins: weekday(30), move_calories: weekday(500),
    stand_hours: weekday(12), sleep_total_hours: weekday(8) },
});
const firstGoal: ProspectiveHealthGoal = {
  version: "goal-1", effectiveFrom: "2040-01-04", createdAt: 1, weeklyIntensityTarget: 70,
  daily: { activeKcal: weekday(10), sleepHours: weekday(8), steps: weekday(100) },
};
const defaultPolicy: DailyHealthReportingPolicy = { scoringPolicyVersion: "scoring-fixture-1",
  timeZone: "America/New_York", effectiveFrom: "2040-01-04", goals: [firstGoal], comparable: [],
  requiredCompleteness: "complete", partialSubtotal: "include", missing: "require", splitWeek: "withhold",
};
const historical = {
  days: [{ date: "2040-01-02", steps: 40, exercise_mins: 15, move_calories: 300, stand_hours: 3, sleep_total_hours: 5 },
    { date: "2040-01-03", stand_hours: 0 },
    { date: "2040-01-04", steps: 800, exercise_mins: 999, move_calories: 999 }],
  goals: [legacyGoal("2040-01-01", 1, 100), legacyGoal("2040-01-03", 2, 200), legacyGoal("2040-01-03", 3, 120)],
};

function measured(date: string, metric: DailyHealthMetric, value: number, completeness: "partial" | "unknown" | "complete" = "complete") {
  const [unit, definition] = garminDailyMetrics[metric];
  const endAt = Date.parse(date) + (metric === "sleepHours" ? 8 : completeness === "partial" ? 12 : 24) * 3_600_000;
  const clocks = completeness === "unknown" ? undefined : { startAt: Date.parse(date), endAt, startOffsetMinutes: 0, endOffsetMinutes: 0 };
  return { lastCheckedAt: endAt, observedAt: endAt, sourceDate: date, sourceProvider: "garmin", definition, unit, value, state: value === 0 ? "measuredZero" : "measured",
    completeness, civilDay: "open", window: { clocks, kind: metric === "sleepHours" ? "main-sleep" : "civil-day" },
    observationRevision: 1 } as const;
}

function daily(date: string, metrics: ResolvedHealthDay["metrics"], projectionRevision = 1): ResolvedHealthDay {
  const cell = metrics.sleepHours;
  const clocks = cell?.window.clocks;
  const sleepMembership = clocks && cell?.value ? { state: "assigned" as const, startAt: clocks.startAt, endAt: clocks.endAt,
    endOffsetMinutes: 0, observationRevision: 1, sleepSeconds: cell.value * 3600 } : { state: "vacant" as const };
  const weighted = metrics.weightedMinutes;
  const intensityBasis = weighted?.value !== undefined ? { projectionRevision, weightedRevision: 1,
    moderateMinutes: measured(date, "moderateMinutes", weighted.value, weighted.completeness),
    vigorousMinutes: measured(date, "vigorousMinutes", 0, weighted.completeness) } : undefined;
  return { date, sleepMembership, intensityBasis, policyVersion: "garmin", projectionRevision, projectedAt: Date.parse(date) + 86_400_000, metrics };
}

function report(asOf: string, period: HealthReportingPeriod = { kind: "week" },
  policy = defaultPolicy, daily: readonly ResolvedHealthDay[] = []) {
  return buildDailyHealthReport({ asOf: Date.parse(asOf), period, policy, daily, historical });
}

describe("daily health reporting calendars", () => {
  it("uses the configured civil date across UTC midnight and the Eastern DST fold", () => {
    expect(healthReportingDate(Date.parse("2040-01-01T04:30:00Z"), "America/New_York")).toBe("2039-12-31");
    expect(healthReportingDate(Date.parse("2040-01-01T04:30:00Z"), "Asia/Tokyo")).toBe("2040-01-01");
    expect(healthReportingDate(Date.parse("2040-11-04T05:30:00Z"), "America/New_York")).toBe("2040-11-04");
    expect(healthReportingDate(Date.parse("2040-11-04T06:30:00Z"), "America/New_York")).toBe("2040-11-04");
  });

  it("enumerates inclusive Monday-start, rolling, month and year boundaries", () => {
    expect(healthReportingRange({ kind: "week" }, "2040-01-01")).toEqual({ startDate: "2039-12-26", endDate: "2040-01-01" });
    expect(healthReportingRange({ kind: "rolling", days: 30 }, "2040-03-01")).toEqual({ startDate: "2040-02-01", endDate: "2040-03-01" });
    expect(healthReportingRange({ kind: "month" }, "2040-02-29")).toEqual({ startDate: "2040-02-01", endDate: "2040-02-29" });
    expect(healthReportingRange({ kind: "yearToDate" }, "2040-02-29")).toEqual({ startDate: "2040-01-01", endDate: "2040-02-29" });
  });
});

describe("prospective reporting and historical parity", () => {
  it("reuses the five-ring history and includes effective-dated goals on missing days", () => {
    const result = report("2040-01-05T12:00:00Z");
    const legacy = result.legacy!;
    expect(legacy.rings).toHaveLength(5);
    for (const ring of legacy.rings) {
      expect(ring.progress).toBe(periodRingProgress(historical.days.map(day => ({ date: day.date, value: day[ring.metric] ?? null })),
        historical.goals, ring.metric, legacy.range.startDate, legacy.range.endDate));
    }
    expect(legacy.rings.find(ring => ring.metric === "steps")).toMatchObject({ target: 220, measuredSubtotal: 40,
      daily: [{ date: "2040-01-02", observedValue: 40, target: 100 }, { date: "2040-01-03", observedValue: undefined, target: 120 }],
    });
    expect(legacy.rings.find(ring => ring.metric === "stand_hours")?.daily.at(-1))
      .toMatchObject({ observedValue: 0, progress: 0 });
    expect(legacy.rings.find(ring => ring.metric === "exercise_mins")).toMatchObject({ target: 2 * DEFAULT_GOALS.exercise_mins, measuredSubtotal: 15 });
    expect(legacy.goals).toEqual(historical.goals);
  });

  it("keeps measured-zero, partial, stale and missing contributions distinct", () => {
    const partialDay = daily("2040-01-04", {
      weightedMinutes: measured("2040-01-04", "weightedMinutes", 0, "partial"),
      sleepHours: measured("2040-01-04", "sleepHours", 8),
      activeKcal: { ...measured("2040-01-04", "activeKcal", 99), state: "stale", staleSince: Date.parse("2040-01-05") },
      steps: measured("2040-01-04", "steps", 0),
    });
    const result = report("2040-01-04T12:00:00Z", { kind: "day" }, defaultPolicy, [daily("2040-01-03", {}), partialDay]);
    expect(result.prospective?.rings.map(ring => ring.metric)).toEqual(["activeKcal", "steps", "sleepHours", "weightedMinutes"]);
    expect(result.daily[0].metrics.weightedMinutes).toMatchObject({ value: 0, state: "measuredZero", eligible: false });
    expect(result.daily[0].metrics.activeKcal).toMatchObject({ value: undefined, state: "stale", eligible: false });
    expect(result.prospective?.rings.find(ring => ring.metric === "sleepHours")).toMatchObject({ achieved: true });
    expect(result.prospective?.rings.find(ring => ring.metric === "steps")).toMatchObject({ achieved: false, progress: 0 });
    expect(result.prospective?.intensity[0]).toMatchObject({
      target: 70, achieved: undefined, splitByCutover: true, coverage: { measured: 1, partial: 1 },
    });
  });

  it("excludes unsupported and non-applicable dates and withholds incomplete prospective achievements", () => {
    const jan4 = "2040-01-04";
    const jan5 = "2040-01-05";
    const jan6 = "2040-01-06";
    const jan7 = "2040-01-07";
    const days = [
      daily(jan4, { activeKcal: measured(jan4, "activeKcal", 10) }),
      daily(jan5, { activeKcal: { ...measured(jan5, "activeKcal", 0), value: undefined, state: "unsupported" } }),
      daily(jan6, { activeKcal: measured(jan6, "activeKcal", 6, "partial") }),
      daily(jan7, { activeKcal: { ...measured(jan7, "activeKcal", 0), value: undefined, state: "missing" } }),
    ];
    const goals = [firstGoal, { ...firstGoal, version: "goal-2", effectiveFrom: jan7, createdAt: 2,
      daily: { ...firstGoal.daily, steps: { ...firstGoal.daily.steps, sat: null } } }];
    const result = report("2040-01-07T12:00:00Z", { kind: "month" }, { ...defaultPolicy, goals }, days);
    const ring = result.prospective?.rings.find(item => item.metric === "activeKcal");
    expect(ring).toMatchObject({ measuredSubtotal: 16, target: 30, achieved: undefined, coverage: { applicable: 3, measured: 2, partial: 1, unknown: 0, unavailable: 1 } });
    expect(result.daily.at(-1)?.metrics.steps).toMatchObject({ state: "notApplicable", goalVersion: "goal-2", applicable: false });
  });

  it("uses Monday-start targets only on complete eligible weeks and never prorates a split week", () => {
    const start = Date.parse("2040-01-02");
    const days = Array.from({ length: 14 }, (_, index) => new Date(start + index * 86_400_000).toISOString().slice(0, 10))
      .map(date => daily(date, { weightedMinutes: measured(date, "weightedMinutes", 10) }));
    const later = { ...firstGoal, effectiveFrom: "2040-01-12", createdAt: 3, version: "goal-2", weeklyIntensityTarget: 120 };
    const result = report("2040-01-15T12:00:00Z", { kind: "month" }, { ...defaultPolicy, goals: [firstGoal, later] }, days);
    expect(result.prospective?.intensity).toMatchObject([
      { startDate: "2040-01-02", endDate: "2040-01-08", target: 70, measuredSubtotal: 50, achieved: undefined },
      { startDate: "2040-01-09", endDate: "2040-01-15", target: 70, goalVersion: "goal-1", achieved: true },
    ]);
    expect(result.daily.find(row => row.date === "2040-01-12")?.metrics.weightedMinutes.goalVersion).toBeUndefined();
    const noTarget = report("2040-01-15T12:00:00Z", { kind: "week" }, { ...defaultPolicy, goals: [] }, days);
    expect(noTarget.prospective?.intensity[0]).toMatchObject({ target: undefined, achieved: undefined });
  });

  it("shows definition breaks across week, month, rolling and YTD with explicit comparability only", () => {
    const date = "2040-01-04";
    const days = [daily(date, { activeKcal: measured(date, "activeKcal", 50) }, 2),
      daily(date, { activeKcal: measured(date, "activeKcal", 99) }, 1)];
    const periods: HealthReportingPeriod[] = [{ kind: "week" }, { kind: "month" }, { kind: "rolling", days: 31 }, { kind: "yearToDate" }];
    for (const period of periods) {
      const result = report("2040-01-10T12:00:00Z", period, defaultPolicy, days);
      // Jan 10 belongs to the next week, after cutover.
      if (period.kind === "week") {
        expect(result.legacy).toBeUndefined();
      } else {
        expect(result.legacy?.range.endDate).toEqual("2040-01-03");
        expect(result.prospective?.range.startDate).toEqual(date);
        expect(result.prospective?.rings.find(ring => ring.metric === "activeKcal")?.measuredSubtotal).toEqual(50);
      }
      expect(result.comparableTotals).toEqual([]);
    }
    const comparable = report("2040-01-06T12:00:00Z", { kind: "yearToDate" }, { ...defaultPolicy, comparable: [
      { metric: "activeKcal", historical: appleDailyDefinitions.activeKcal, prospective: garminDailyMetrics.activeKcal[1] },
    ] }, days);
    expect(comparable.comparableTotals).toEqual([expect.objectContaining({ metric: "activeKcal", measuredSubtotal: 350 })]);
  });

  it("keeps historical Apple exercise separate from weighted intensity even if explicitly paired", () => {
    const date = "2040-01-04";
    const input = [daily(date, { weightedMinutes: measured(date, "weightedMinutes", 20) })];
    // The GAR-HEALTH-01 comparability contract accepts active kcal, steps and main sleep only.
    const comparable = [{ metric: "weightedMinutes", historical: "apple.exercise-time",
      prospective: garminDailyMetrics.weightedMinutes[1] }] as unknown as DailyHealthReportingPolicy["comparable"];
    const result = report("2040-01-06T12:00:00Z", { kind: "month" }, { ...defaultPolicy, comparable }, input);
    expect(result.comparableTotals).toEqual([]);
    expect(result.prospective?.scoringPolicyVersion).toBeUndefined();
    expect(result.legacy?.rings.find(ring => ring.metric === "exercise_mins"))
      .toMatchObject({ measuredSubtotal: 15, target: 3 * DEFAULT_GOALS.exercise_mins });
    expect(result.prospective?.rings.find(ring => ring.metric === "weightedMinutes")).toMatchObject({ measuredSubtotal: 20 });
  });
});

it("withholds achievement for missing, invalid and unresolved scoring inputs and reports valid goal basis separately", () => {
  const date = "2040-01-04";
  const { effectiveFrom, timeZone } = defaultPolicy;
  const build = (policy: Parameters<typeof buildDailyHealthReport>[0]["policy"]) => buildDailyHealthReport({
    asOf: Date.parse(date + "T12:00:00Z"), period: { kind: "day" }, policy, historical,
    daily: [daily(date, { activeKcal: measured(date, "activeKcal", 11) })],
  });
  const invalid = [
    { effectiveFrom, timeZone },
    { ...defaultPolicy, scoringPolicyVersion: "" },
    { ...defaultPolicy, requiredCompleteness: "arbitrary" },
    { ...defaultPolicy, splitWeek: undefined },
    { ...defaultPolicy, goals: [{ ...firstGoal, weeklyIntensityTarget: Infinity }] },
    { ...defaultPolicy, goals: [firstGoal, { ...firstGoal, version: "ambiguous" }] },
    { ...defaultPolicy, goals: [{ ...firstGoal, daily: { activeKcal: weekday(5) } }] },
  ];
  for (const policy of invalid) {
    const result = build(policy as DailyHealthReportingPolicy);
    expect(result.prospective?.scoringPolicyVersion).toBeUndefined();
    expect(result.prospective?.rings.find(ring => ring.metric === "activeKcal"))
      .toMatchObject({ measuredSubtotal: 11, achieved: undefined, progress: undefined });
  }
  expect(build({ ...defaultPolicy, goals: [] }).prospective?.rings[0]).toMatchObject({ achieved: undefined, goalVersions: [] });
  const valid = build(defaultPolicy);
  expect(valid.daily[0].policyVersion).toBe("garmin");
  expect(valid.prospective).toMatchObject({ scoringPolicyVersion: defaultPolicy.scoringPolicyVersion });
  expect(valid.prospective?.rings[0]).toMatchObject({ achieved: true, goalVersions: [firstGoal.version] });
});

it("counts complete, partial, unknown and unavailable coverage independently under a partial scoring policy", () => {
  const labels = ["2040-01-04", "2040-01-05", "2040-01-06", "2040-01-07", "2040-01-08"];
  const data = [
    measured(labels[0], "activeKcal", 0),
    measured(labels[1], "activeKcal", 5, "partial"),
    measured(labels[2], "activeKcal", 11, "unknown"),
    { ...measured(labels[3], "activeKcal", 23), state: "stale", staleSince: Date.parse(labels[3]) + 86_400_000 },
    { ...measured(labels[4], "activeKcal", 0), state: "failed", value: undefined },
  ] as const;
  const result = report("2040-01-08T12:00:00Z", { kind: "month" },
    { ...defaultPolicy, requiredCompleteness: "complete-or-partial" },
    labels.map((date, index) => daily(date, { activeKcal: data[index] })));
  expect(result.prospective?.rings[0]).toMatchObject({ measuredSubtotal: 5, achieved: undefined, coverage: {
    applicable: 5, measured: 3, eligible: 2, complete: 1, partial: 1, unknown: 1, unavailable: 2,
  } });
});

it("retains date and source coverage when the report zone crosses into the next local day", () => {
  const date = "2040-01-04";
  const input = [daily(date, { activeKcal: measured(date, "activeKcal", 0) })];
  const asOf = "2040-01-04T04:30:00Z";
  const eastern = report(asOf, { kind: "day" }, defaultPolicy, input);
  const tokyo = report(asOf, { kind: "day" }, { ...defaultPolicy, timeZone: "Asia/Tokyo" }, input);
  expect(eastern.legacy?.rings).toHaveLength(5);
  expect(eastern.prospective).toBeUndefined();
  expect(tokyo.daily[0].metrics.activeKcal).toMatchObject({
    state: "measuredZero", target: 10,
    cell: { sourceDate: date, sourceProvider: "garmin", completeness: "complete" },
  });
});

it("keeps the fourth ring's weekly assessment separate from its range subtotal", () => {
  const sourceDays = [4, 5, 6, 7, 8].map(day => `2040-01-0${day}`);
  const input = sourceDays.map(date => daily(date, { weightedMinutes: measured(date, "weightedMinutes", 14) }));
  const split = { ...defaultPolicy, splitWeek: "use-full-target" as const };
  const result = report("2040-01-08T12:00:00Z", { kind: "week" }, split, input);
  expect(result.prospective?.rings.find(ring => ring.metric === "weightedMinutes")).toMatchObject({
    definition: garminDailyMetrics.weightedMinutes[1], measuredSubtotal: 70, target: undefined, achieved: undefined,
  });
  expect(result.prospective?.intensity[0]).toMatchObject({ splitByCutover: true, target: 70, achieved: true });
  expect(report("2040-01-08T12:00:00Z", { kind: "week" },
    { ...split, goals: [{ ...firstGoal, weeklyIntensityTarget: null }] }, input).prospective?.intensity[0])
    .toMatchObject({ target: undefined, achieved: undefined });
});
