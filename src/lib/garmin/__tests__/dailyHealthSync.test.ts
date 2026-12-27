// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  combineDailyHealth, dailyHealthRange, intensityRingMinutes, parseGarminDailySleep, parseGarminDailySummary,
  readDailyHealthBatch, splitDateRange,
} from "../dailyHealthSync";

// Every value here is invented. The shapes follow the public Personal API definition:
// the summary range answers { data: [...] } and the sleep range answers a list of flat nights.
const wrapped = (...data: unknown[]) => ({ data });
const summary = (calendarDate: string, extra: object = {}) => ({
  calendarDate, movement: { steps: { value: 8123 } }, heartRate: { restingValue: 51 },
  calories: { burnedActive: 612.5, burnedResting: 1800, burnedTotal: 2412.5 },
  intensityMinutes: { moderate: 12, vigorous: 20 }, ...extra,
});
const start = Date.parse("2026-12-02T04:10:00Z");
const end = start + 8 * 3_600_000;
const offset = -5 * 3_600_000;
const night = (calendarDate: string | null, extra: object = {}) => ({
  calendarDate, sleepFromDevice: true, sleepWindowConfirmed: true, sleepTimeSeconds: 27_000, awakeSleepSeconds: 1_800,
  sleepStartTimestampGMT: start, sleepEndTimestampGMT: end,
  sleepStartTimestampLocal: start + offset, sleepEndTimestampLocal: end + offset, ...extra,
});
const nested = (row: object) => ({ dailySleepDTO: row });
const sleptDay = { sleep_total_hours: 7.5, sleep_awake_mins: 30,
  sleep_start: "2026-12-02T04:10:00.000Z", sleep_end: "2026-12-02T12:10:00.000Z" };
const empty = { sleepTimeSeconds: null, awakeSleepSeconds: null, sleepStartTimestampGMT: null, sleepEndTimestampGMT: null,
  sleepStartTimestampLocal: null, sleepEndTimestampLocal: null, sleepFromDevice: null, sleepWindowConfirmed: null };

describe("Garmin daily summary parsing", () => {
  it("maps every in-scope total by calendarDate", () => {
    expect(parseGarminDailySummary(wrapped(summary("2026-12-01"), summary("2026-12-02", { movement: { steps: { value: 1 } } }))))
      .toEqual(new Map([
        ["2026-12-01", { steps: 8123, resting_hr: 51, move_calories: 612.5, resting_kcal: 1800, total_kcal: 2412.5, intensity_moderate_mins: 12, intensity_vigorous_mins: 20 }],
        ["2026-12-02", { steps: 1, resting_hr: 51, move_calories: 612.5, resting_kcal: 1800, total_kcal: 2412.5, intensity_moderate_mins: 12, intensity_vigorous_mins: 20 }],
      ]));
  });

  it("keeps a reported zero and leaves a missing value out", () => {
    const [day] = parseGarminDailySummary(wrapped(
      { calendarDate: "2026-12-01", movement: { steps: { value: 0 } }, heartRate: { restingValue: null }, calories: null },
    )).values();
    expect(day).toEqual({ steps: 0 });
  });

  it("does not depend on a partial day's clock window", () => {
    const wellnessChronology = { startTimestampGmt: "2026-12-01T05:00:00", startTimestampLocal: "2026-12-01T00:00:00",
      endTimestampGmt: "2999-01-01T00:00:00", endTimestampLocal: "2998-12-31T19:00:00", totalDurationInMillis: 1 };
    expect(parseGarminDailySummary(wrapped(summary("2026-12-01", { wellnessChronology }))).get("2026-12-01")).toMatchObject({ steps: 8123 });
  });

  it("withholds impossible and conflicting values, and a malformed row only loses its own day", () => {
    const days = parseGarminDailySummary(wrapped(
      summary("2026-12-01", { heartRate: { restingValue: 900 } }),
      summary("2026-12-02"), summary("2026-12-02", { movement: { steps: { value: 9 } } }),
      { calendarDate: "2026-12-03", movement: "broken" }, { calendarDate: "not a date" }, null,
    ));
    expect([...days.keys()]).toEqual(["2026-12-01", "2026-12-02"]);
    expect(days.get("2026-12-01")).not.toHaveProperty("resting_hr");
    expect(days.get("2026-12-02")).not.toHaveProperty("steps");
    expect(days.get("2026-12-02")).toHaveProperty("resting_hr", 51);
  });

  it("reads a wrapped list and a bare list alike", () => {
    const days = parseGarminDailySummary(wrapped(summary("2026-12-01")));
    expect(days.get("2026-12-01")).toMatchObject({ steps: 8123 });
    expect(parseGarminDailySummary([summary("2026-12-01")])).toEqual(days);
  });
});

describe.each([["summary", parseGarminDailySummary], ["sleep", parseGarminDailySleep]] as const)(
  "Garmin daily %s response shape", (_, parse) => {
    it("rejects anything that is neither a list nor a data list", () => {
      for (const payload of [{ error: "invented" }, { data: {} }, { data: null }, null, undefined, "invented"]) {
        expect(() => parse(payload)).toThrow();
      }
    });

    it("fails a non-empty answer in which no row has a readable date", () => {
      const rows = [{ date: "2026-12-01" }, { calendarDate: "12/01/2026" }, null];
      expect(() => parse(rows)).toThrow();
      expect(() => parse(wrapped(...rows))).toThrow();
    });

    it("succeeds with no days for an empty list", () => {
      expect(parse([]).size).toBe(0);
      expect(parse(wrapped()).size).toBe(0);
    });
  });

describe("Garmin daily sleep parsing", () => {
  it("reads integer epoch milliseconds and keys the night by its wake date", () => {
    expect(parseGarminDailySleep([night("2026-12-02")])).toEqual(new Map([["2026-12-02", sleptDay]]));
  });

  it("reads a night under dailySleepDTO the same way", () => {
    expect(parseGarminDailySleep([nested(night("2026-12-02"))])).toEqual(new Map([["2026-12-02", sleptDay]]));
  });

  it("drops only the night that holds an invalid value", () => {
    const days = parseGarminDailySleep([night("2026-12-01", { sleepTimeSeconds: -1 }), night("2026-12-02")]);
    expect(days).toEqual(new Map([["2026-12-02", sleptDay]]));
  });

  it("ignores the null placeholder Garmin returns for a night without sleep", () => {
    expect(parseGarminDailySleep([night(null, empty), night("2026-12-02", empty), { dailySleepDTO: null }]).size).toBe(0);
  });

  // A date without sleep: no calendarDate, every measurement null or left out.
  const placeholders = [night(null, empty), night(null, { ...empty, napTimeSeconds: 0, nextSleepNeed: { actual: 480 } }),
    { nextSleepNeed: { actual: 480 } }];

  it("succeeds with no days when every row is a no-sleep placeholder", () => {
    for (const rows of [placeholders, placeholders.map(nested)]) {
      expect(parseGarminDailySleep(rows).size).toBe(0);
    }
  });

  it("keeps a dated night that arrives with placeholders", () => {
    expect(parseGarminDailySleep([...placeholders, night("2026-12-02")])).toEqual(new Map([["2026-12-02", sleptDay]]));
  });

  it.each([
    ["sleepTimeSeconds", 27_000], ["deepSleepSeconds", 5_400], ["napTimeSeconds", 1_200],
    ["unmeasurableSleepSeconds", 600], ["sleepStartTimestampGMT", start], ["sleepEndTimestampLocal", end + offset],
  ])("counts a row with %s but no readable date as unreadable", (key, value) => {
    const row = { ...night(null, empty), [key]: value };
    expect(() => parseGarminDailySleep([row])).toThrow();
    expect(() => parseGarminDailySleep([...placeholders, row])).toThrow();
  });

  it("does not take an unknown shape or an unreadable date for a placeholder", () => {
    for (const row of [{}, { night: night("2026-12-02") }, { dailySleepDTO: null }, night("12/02/2026", empty)]) {
      expect(() => parseGarminDailySleep([...placeholders, row])).toThrow();
    }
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
  const days = combineDailyHealth(parseGarminDailySummary(wrapped(summary("2026-12-01"), summary("2026-11-29"))),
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

describe("D30C optional health observations", () => {
  const date = "2026-12-02";
  const extras = {
    sleepScores:{overall:{value:88}}, deepSleepSeconds:3600, lightSleepSeconds:18000, remSleepSeconds:5400,
    awakeCount:0, avgHeartRate:54.2, avgSleepStress:12, averageRespirationValue:14.8, napTimeSeconds:900,
  };
  const sleep = (patch = {}) => parseGarminDailySleep([night(date,{...extras,...patch})]).get(date);
  const stress = {avgLevel:22,maxLevel:100, restDurationInMillis:60000,lowDurationInMillis:90000,
    mediumDurationInMillis:120000,highDurationInMillis:0};
  const summaryFields = (patch = {}) => parseGarminDailySummary(wrapped(summary(date,{
    stress, bodyBattery:{latestValue:19,chargedValue:87,drainedValue:110},...patch}))).get(date);
  it("accepts confirmed main sleep, fractional averages and zero awakenings",()=>{
    expect(sleep()).toMatchObject({sleep_score:88,sleep_awakenings:0,sleep_avg_hr:54.2,sleep_stress_avg:12,
      sleep_respiration_avg:14.8,nap_total_mins:15,sleep_deep_mins:60,sleep_light_mins:300,sleep_rem_mins:90});
  });
  it.each(["sleepFromDevice","sleepWindowConfirmed"])("requires %s",key=>{
    expect(sleep({[key]:false})).toBeUndefined();
  });
  it("keeps optional values absent on a bare main night",()=>{
    expect(parseGarminDailySleep([night(date)]).get(date)).toEqual(sleptDay);
  });
  it.each([["avgSleepStress","sleep_stress_avg"],["awakeCount","sleep_awakenings"],
    ["napTimeSeconds","nap_total_mins"],["avgHeartRate","sleep_avg_hr"],
    ["averageRespirationValue","sleep_respiration_avg"]])("drops only bad %s", (source,field)=>{
    const result = sleep({[source]:-1});
    expect(result).not.toHaveProperty(field);
    expect(result).toMatchObject({...sleptDay,sleep_score:88});
  });
  it("retains explicit zero for scores, nap and stress",()=>{
    expect(sleep({sleepScores:{overall:{value:0}},napTimeSeconds:0,avgSleepStress:0}))
      .toMatchObject({sleep_score:0,nap_total_mins:0,sleep_stress_avg:0});
  });
  it("converts milliseconds, keeps energy totals and distinguishes latest from point totals",()=>{
    expect(summaryFields()).toMatchObject({stress_avg:22,stress_max:100,stress_rest_mins:1,stress_low_mins:1.5,
      stress_medium_mins:2,stress_high_mins:0,body_battery_latest:19,body_battery_charged:87,body_battery_drained:110,
      resting_kcal:1800,total_kcal:2412.5});
  });
  it.each([-1,101,Infinity,"5",null])("omits invalid stress %s separately",avgLevel=>{
    const result = summaryFields({stress:{...stress,avgLevel}});
    expect(result).not.toHaveProperty("stress_avg");
    expect(result).toMatchObject({stress_max:100,stress_high_mins:0,steps:8123});
  });
  it("does not use a conflicting duplicate value",()=>{
    const days = parseGarminDailySummary([summary(date,{stress}),summary(date,{stress:{...stress,avgLevel:33}})]);
    expect(days.get(date)).not.toHaveProperty("stress_avg");
    expect(days.get(date)?.stress_max).toBe(100);
  });
  it("uses the original cutover even if the core fields are current",()=>{
    expect(dailyHealthRange(date,date,{backfilledThrough:null}).startDate).toBe("2026-11-30");
  });
  it("resumes on the date after the checkpoint",()=>{
    expect(dailyHealthRange(date,date,{backfilledThrough:"2026-11-30"}).startDate).toBe("2026-12-01");
  });
  const complete = { ...sleep(), ...summaryFields(), source:"garmin" as const,date, fetchedAt:"2026-12-02T14:07:00.000Z" };
  it.each(["sleep_score","sleep_stress_avg","stress_avg","stress_max","body_battery_latest"])("bounds %s in the publisher",field=>{
    expect(()=>readDailyHealthBatch([{...complete,[field]:101}])).toThrow();
  });
  it("holds a conservative ten-date bound below 32 KiB",async ()=>{
    const {publicationBatches,shiftCalendarDate} = await import("../dailyHealthSync");
    const days = Array.from({length:31},(_,i)=>({...complete,date:shiftCalendarDate(date,i)}));
    expect(Object.keys(complete)).toHaveLength(32);
    expect(publicationBatches(days).map(batch=>batch.length)).toEqual([10,10,10,1]);
    expect(()=>readDailyHealthBatch(days.slice(0,11))).toThrow();
    expect(readDailyHealthBatch(days.slice(0,10))).toEqual(days.slice(0,10));
    const worst = JSON.stringify({days:days.slice(0,10),until:Number.MAX_SAFE_INTEGER},
      (key,value)=>typeof value === "number" && key !== "until" ? "0".repeat(25) : value);
    expect(Buffer.byteLength(worst)).toBe(14075);
    expect(Buffer.byteLength(worst)).toBeLessThanOrEqual(32768);
  });
});
