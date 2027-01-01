// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readDailySelection } from "../daily";
import { expansionEnabled } from "../gate";
import { reviewBreathing, reviewOvernightHrv, type NightFixture } from "../overnight.server";
import { dayFixture, date, startMs } from "./fixtures";

describe("Garmin selected-day evidence", () => {
  it("keeps the extension off and uses only existing Garmin values after source selection", () => {
    expect(expansionEnabled()).toBe(false);
    const day = dayFixture();
    const row = day.records.get(date)!;
    const saved = JSON.stringify(row);
    expect(row).toMatchObject({ resting_hr: 52, weight_lbs: 158, sleep_total_hours: 7.5,
      stress_avg: 21, body_battery_latest: 56, sleep_score: 81, sleep_deep_mins: 90 });
    expect(readDailySelection(day)).toMatchObject({ date, partial: true, readings: {
      active: 376.5, resting: 1345, total: 1721.5, conflict: false,
      night: { awakenings: 3, sleepingBpm: 54, sleepStress: 14.5, breathsPerMinute: 13.5, napSeconds: 1350 },
    } });
    expect(JSON.stringify(row)).toBe(saved);
    expect(row).not.toHaveProperty("fetchedAt");
  });

  it.each([{ date: "2026-11-29" }, { date: "2026-02-30" }, { date: "2026-12-09" },
    { garminEnabled: false }, { today: "unknown" }])("rejects an unsupported day %j", change => {
    expect(readDailySelection({ ...dayFixture(), ...change })).toBeUndefined();
  });

  it.each(["pending", "unloaded", "failed"] as const)("withholds rows on %s", status => {
    expect(readDailySelection({ ...dayFixture(), dayStatus: () => status })?.readings).toBeUndefined();
  });

  it("distinguishes missing, stale, failed refresh and mismatched dates", () => {
    const day = dayFixture();
    expect(readDailySelection({ ...day, dayStatus: () => "retained" })).toMatchObject({ status: "retained",
      readings: { resting: 1345 } });
    expect(readDailySelection({ ...day, dayFailed: true })?.readings).toBeUndefined();
    expect(readDailySelection({ ...day, records: new Map() })).toMatchObject({ empty: true });
    expect(readDailySelection({ ...day, records: new Map([[date, { date: "2026-12-07", resting_kcal: 25 }]]) })
      ?.readings).toBeUndefined();
  });

  it("preserves measured zero without interpreting zero bpm or breathing as a reading", () => {
    const day = dayFixture({ awakeCount: 0, avgHeartRate: 0, avgSleepStress: 0, averageRespirationValue: 0, napTimeSeconds: 0 });
    Object.assign(day.records.get(date)!, { resting_kcal: 0, move_calories: 0, total_kcal: 0 });
    expect(readDailySelection(day)?.readings).toMatchObject({ active: 0, resting: 0, total: 0,
      night: { awakenings: 0, napSeconds: 0, sleepingBpm: undefined, sleepStress: 0, breathsPerMinute: undefined } });
  });

  it.each([{ sleepWindowConfirmed: false }, { sleepFromDevice: false }, { sleepTimeSeconds: 0 },
    { sleepEndTimestampLocal: 1 }])("never attaches a nap or night values to an unsupported sleep %j", change => {
    const values = readDailySelection(dayFixture(change))?.readings;
    expect(values?.night).toBeUndefined();
    expect(values?.active).toBe(376.5);
  });

  it("does not reconstruct a total or accept conflicting energy, malformed clocks or optional fields", () => {
    const day = dayFixture();
    const row = day.records.get(date)!;
    for (const total_kcal of [1700, 0, 60000, Infinity, NaN, null, "1721.5", undefined]) {
      Object.assign(row, { total_kcal });
      expect(readDailySelection(day)?.readings?.total).toBeUndefined();
    }
    Object.assign(row, { sleep_awakenings: 1.2, sleep_avg_hr: 260, sleep_respiration_avg: NaN, nap_total_mins: -1 });
    expect(readDailySelection(day)?.readings?.night).toEqual({ sleepStress: 14.5 });
    for (const sleep_end of ["yesterday", "2026-11-01T09:00:00.000Z", row.sleep_start, undefined]) {
      Object.assign(row, { sleep_end });
      expect(readDailySelection(day)?.readings?.night).toBeUndefined();
    }
  });
});

const hrv = (value: unknown): NightFixture => ({ mode: "synthetic", sourceDate: date, today: date,
  observedAt: startMs, asOf: startMs, responses: [{ query: { endpoint: "hrvRange", startDate: date, endDate: date },
    rows: [{ calendarDate: date, lastNightAvg: value, lastNight5MinHigh: 87 }] }] });

it("reads only the qualified provider nightly average, independent of the ordinary day and peak", () => {
  expect(reviewOvernightHrv(hrv(47))).toEqual({ source: "garmin", sourceDate: date, observedAt: startMs, averageMs: 47 });
  for (const v of [0, -1, 1.1, 1001, null, undefined, "47"]) expect(reviewOvernightHrv(hrv(v))).toBeUndefined();
  const good = hrv(47);
  expect(reviewOvernightHrv({ ...good, asOf: startMs - 1 })).toBeUndefined();
  expect(reviewOvernightHrv({ ...good, responses: [...good.responses, ...hrv(49).responses] })).toBeUndefined();
  expect(reviewOvernightHrv({ ...good, today: "2026-12-07" })).toBeUndefined();
  expect(reviewOvernightHrv({ ...good, responses: [] })).toBeUndefined();
});

it("keeps the V2 breathing average separate from night, latest, and clock-incompatible rows", () => {
  const sample = (respiration: object): NightFixture => ({ ...hrv(50), responses: [
    { query: { endpoint: "wellnessV2", startDate: date, endDate: date }, rows: [{ calendarDate: date, respiration }] },
  ] });
  const input = sample({ avgValue: 14, latestValue: 17 });
  expect(reviewBreathing(input)?.averageRate).toBe(14);
  expect(reviewBreathing({ ...input, asOf: startMs - 1 })).toBeUndefined();
  expect(reviewBreathing({ ...input, responses: [...input.responses, ...input.responses] })).toBeUndefined();
  for (const row of [{ latestValue: 18 }, { avgValue: 0 }, { avgValue: "17" },
    { avgValue: 17, minValue: 20 }, { avgValue: 17, maxValue: 15 }])
    expect(reviewBreathing(sample(row))).toBeUndefined();
});
