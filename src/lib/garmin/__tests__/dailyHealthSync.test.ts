// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  combineDailyHealth, dailyHealthRange, intensityRingMinutes, parseGarminDailySleep, parseGarminDailySummary,
  readDailyHealthBatch, splitDateRange,
} from "../dailyHealthSync";

// Every value here is invented.
const summary = (calendarDate: string, extra: object = {}) => ({
  calendarDate, movement: { steps: { value: 8123 } }, heartRate: { restingValue: 51 },
  calories: { burnedActive: 612.5, burnedResting: 1800, burnedTotal: 2412.5 },
  intensityMinutes: { moderate: 12, vigorous: 20 }, ...extra,
});
const start = Date.parse("2026-12-02T04:10:00Z");
const end = start + 8 * 3_600_000;
const offset = -5 * 3_600_000;
const night = (calendarDate: string | null, extra: object = {}) => ({ dailySleepDTO: {
  calendarDate, sleepFromDevice: true, sleepWindowConfirmed: true, sleepTimeSeconds: 27_000, awakeSleepSeconds: 1_800,
  sleepStartTimestampGMT: start, sleepEndTimestampGMT: end,
  sleepStartTimestampLocal: start + offset, sleepEndTimestampLocal: end + offset, ...extra,
} });

describe("Garmin daily summary parsing", () => {
  it("maps every in-scope total by calendarDate", () => {
    expect(parseGarminDailySummary([summary("2026-12-01"), summary("2026-12-02", { movement: { steps: { value: 1 } } })]))
      .toEqual(new Map([
        ["2026-12-01", { steps: 8123, resting_hr: 51, move_calories: 612.5, intensity_moderate_mins: 12, intensity_vigorous_mins: 20 }],
        ["2026-12-02", { steps: 1, resting_hr: 51, move_calories: 612.5, intensity_moderate_mins: 12, intensity_vigorous_mins: 20 }],
      ]));
  });

  it("keeps a reported zero and leaves a missing value out", () => {
    const [day] = parseGarminDailySummary([
      { calendarDate: "2026-12-01", movement: { steps: { value: 0 } }, heartRate: { restingValue: null }, calories: null },
    ]).values();
    expect(day).toEqual({ steps: 0 });
  });

  it("does not depend on a partial day's clock window", () => {
    const wellnessChronology = { startTimestampGmt: "2026-12-01T05:00:00", startTimestampLocal: "2026-12-01T00:00:00",
      endTimestampGmt: "2999-01-01T00:00:00", endTimestampLocal: "2998-12-31T19:00:00", totalDurationInMillis: 1 };
    expect(parseGarminDailySummary([summary("2026-12-01", { wellnessChronology })]).get("2026-12-01")).toMatchObject({ steps: 8123 });
  });

  it("withholds impossible and conflicting values, and a malformed row only loses its own day", () => {
    const days = parseGarminDailySummary([
      summary("2026-12-01", { heartRate: { restingValue: 900 } }),
      summary("2026-12-02"), summary("2026-12-02", { movement: { steps: { value: 9 } } }),
      { calendarDate: "2026-12-03", movement: "broken" }, { calendarDate: "not a date" }, null,
    ]);
    expect([...days.keys()]).toEqual(["2026-12-01", "2026-12-02"]);
    expect(days.get("2026-12-01")).not.toHaveProperty("resting_hr");
    expect(days.get("2026-12-02")).not.toHaveProperty("steps");
    expect(days.get("2026-12-02")).toHaveProperty("resting_hr", 51);
  });

  it("rejects a payload that is not a list", () => {
    expect(() => parseGarminDailySummary({ error: "invented" })).toThrow();
    expect(() => parseGarminDailySleep(null)).toThrow();
  });
});

describe("Garmin daily sleep parsing", () => {
  it("reads integer epoch milliseconds and keys the night by its wake date", () => {
    expect(parseGarminDailySleep([night("2026-12-02")])).toEqual(new Map([["2026-12-02", {
      sleep_total_hours: 7.5, sleep_awake_mins: 30,
      sleep_start: "2026-12-02T04:10:00.000Z", sleep_end: "2026-12-02T12:10:00.000Z",
    }]]));
  });

  it("ignores the null placeholder Garmin returns for a night without sleep", () => {
    const empty = { sleepTimeSeconds: null, awakeSleepSeconds: null, sleepStartTimestampGMT: null, sleepEndTimestampGMT: null,
      sleepStartTimestampLocal: null, sleepEndTimestampLocal: null, sleepFromDevice: null, sleepWindowConfirmed: null };
    expect(parseGarminDailySleep([night(null, empty), night("2026-12-02", empty), { dailySleepDTO: null }]).size).toBe(0);
  });

  it("does not store an unconfirmed night", () => {
    expect(parseGarminDailySleep([night("2026-12-02", { sleepWindowConfirmed: false })]).size).toBe(0);
  });
});

describe("intensity ring minutes", () => {
  it("counts vigorous twice and stays missing when either part is missing", () => {
    expect(intensityRingMinutes(12, 20)).toBe(52);
    expect(intensityRingMinutes(0, 0)).toBe(0);
    expect(intensityRingMinutes(12, undefined)).toBeUndefined();
    expect(intensityRingMinutes(undefined, 20)).toBeUndefined();
  });
});

describe("daily health ranges", () => {
  it("splits a range over 31 days into inclusive windows without a gap or an overlap", () => {
    expect(splitDateRange("2026-11-30", "2026-12-30")).toEqual([{ startDate: "2026-11-30", endDate: "2026-12-30" }]);
    expect(splitDateRange("2026-11-30", "2027-02-01")).toEqual([
      { startDate: "2026-11-30", endDate: "2026-12-30" },
      { startDate: "2026-12-31", endDate: "2027-01-30" },
      { startDate: "2027-01-31", endDate: "2027-02-01" },
    ]);
  });

  it("starts at the cutover, then reads three days, and reaches back after a gap", () => {
    expect(dailyHealthRange(null, "2026-12-24")).toEqual({ startDate: "2026-11-30", endDate: "2026-12-24" });
    expect(dailyHealthRange("2026-12-23", "2026-12-24")).toEqual({ startDate: "2026-12-22", endDate: "2026-12-24" });
    expect(dailyHealthRange("2026-12-24", "2026-12-24").startDate).toBe("2026-12-22");
    expect(dailyHealthRange("2026-12-18", "2026-12-24").startDate).toBe("2026-12-17");
    expect(dailyHealthRange("2026-11-30", "2026-12-01").startDate).toBe("2026-11-30");
  });
});

describe("daily health batches", () => {
  const fetchedAt = "2026-12-03T14:07:00.000Z";
  const days = combineDailyHealth(parseGarminDailySummary([summary("2026-12-01"), summary("2026-11-29")]),
    parseGarminDailySleep([night("2026-12-02")]), { startDate: "2026-11-30", endDate: "2026-12-02" }, fetchedAt);

  it("joins both sources by date inside the requested window", () => {
    expect(days.map(day => day.date)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(days[1]).toEqual({ date: "2026-12-02", sleep_total_hours: 7.5, sleep_awake_mins: 30, source: "garmin", fetchedAt,
      sleep_start: "2026-12-02T04:10:00.000Z", sleep_end: "2026-12-02T12:10:00.000Z" });
    expect(readDailyHealthBatch(JSON.parse(JSON.stringify(days)))).toEqual(days);
  });

  it.each([
    ["a date before the cutover", { date: "2026-11-29" }], ["an unknown field", { weight_lbs: 150 }],
    ["an impossible value", { steps: -1 }], ["a null", { resting_hr: null }], ["another source", { source: "apple" }],
    ["a bad timestamp", { sleep_start: "yesterday" }],
  ])("rejects %s", (_, change) => {
    expect(() => readDailyHealthBatch([{ ...days[0], ...change }])).toThrow();
  });

  it("rejects an empty, repeated, oversized or value-free batch", () => {
    expect(() => readDailyHealthBatch([])).toThrow();
    expect(() => readDailyHealthBatch([days[0], days[0]])).toThrow();
    expect(() => readDailyHealthBatch(Array(32).fill(days[0]))).toThrow();
    expect(() => readDailyHealthBatch([{ date: "2026-12-01", source: "garmin", fetchedAt }])).toThrow();
  });
});
