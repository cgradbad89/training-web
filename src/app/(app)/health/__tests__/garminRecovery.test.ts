import { describe, expect, it } from "vitest";
import { validDailyField } from "@/lib/garmin/dailyHealthNormalization";
import { eachDate } from "@/lib/ringMath";
import type { HealthMetric } from "@/services/healthMetrics";
import { mergeDailyHealth } from "@/utils/garminDailyHealthMerge";
import { sleepClock } from "../analysis";
import {
  compareGarminRecoverySevenDays as compare, completeSleepStageMinutes as stages,
  readGarminRecoveryValue as read, summarizeGarminRecovery as summarize,
  type GarminRecoveryEvidence, type GarminRecoveryField,
} from "../garminRecovery";

const date = "2026-12-27";
const night = { date, sleep_total_hours: 7.7, sleep_score: 86, sleep_awake_mins: 24,
  sleep_deep_mins: 78, sleep_light_mins: 290, sleep_rem_mins: 94 };
function evidence(rows: HealthMetric[]): GarminRecoveryEvidence {
  return { records: new Map(rows.map(row => [row.date, row])), garminEnabled: true,
    today: "2026-12-28", dayStatus: () => "loaded" };
}

describe("Garmin recovery measurements", () => {
  it("matches publication bounds including fractional minutes and point totals", () => {
    const fields: GarminRecoveryField[] = ["sleep_score", "sleep_deep_mins", "sleep_light_mins", "sleep_rem_mins",
      "stress_avg", "stress_max", "stress_rest_mins", "stress_low_mins", "stress_medium_mins",
      "stress_high_mins", "body_battery_latest", "body_battery_charged", "body_battery_drained"];
    for (const field of fields) {
      for (const value of [-1, 0, 0.5, 100, 100.01, 1440, 1441, NaN, Infinity, "12", null, {}]) {
        expect(read({ ...night, [field]: value }, date, field, true), field)
          .toBe(validDailyField(field, value) ? value : undefined);
      }
    }
  });

  it("requires the matching local day and a positive published main night, independently of naps", () => {
    for (const hours of [undefined, 0, -1, Infinity, NaN, 25]) {
      const row = { ...night, sleep_total_hours: hours, nap_total_mins: 400 };
      expect(read(row, date, "sleep_score", true)).toBeUndefined();
      expect(stages(row, date, true)).toBeUndefined();
    }
    expect(read(night, "2026-12-26", "sleep_score", true)).toBeUndefined();
    expect(read({ ...night, date: "2026-12-32" }, "2026-12-32", "sleep_score", true)).toBeUndefined();
    expect(read(night, date, "sleep_score", false)).toBeUndefined();
    expect(read(night, date, "sleep_score", true)).toBe(86);
  });

  it("reconciles unrounded asleep minutes and keeps explicit awake separate", () => {
    expect(stages(night, date, true)).toEqual({ deep: 78, light: 290, rem: 94 });
    const fractional = { ...night, sleep_deep_mins: 78 + 1/60, sleep_total_hours: 27721/3600 };
    expect(stages(fractional, date, true)?.deep).toBe(78 + 1/60);
    expect(stages({ ...fractional, sleep_total_hours: 7.7 }, date, true)).toBeUndefined();
    for (const awake of [undefined, NaN, -1, 1441]) {
      expect(stages({ ...night, sleep_awake_mins: awake }, date, true)).toBeUndefined();
    }
    expect(stages({ ...night, sleep_awake_mins: 0 }, date, true)).toBeDefined();
  });

  it("counts only eligible dates across cutover and keeps Apple pass-through without fallback", () => {
    const dates = eachDate("2026-11-26", "2026-12-02");
    const rows = mergeDailyHealth(dates.map(date => ({ date, sleep_total_hours: 9, weight_lbs: 175 })),
      [{ date: "2026-11-30", source: "garmin", fetchedAt: "2026-12-01T10:00:00Z", sleep_total_hours: 7, sleep_score: 0 }],
      "2026-11-30");
    expect(rows.at(-1)).toEqual({ date: "2026-12-02", weight_lbs: 175 });
    expect(summarize(evidence(rows), dates, "sleep_total_hours")).toMatchObject({ eligibleDates: 3, recorded: 1, mean: 7 });
    const scores = summarize(evidence(rows), dates, "sleep_score");
    expect(scores.points).toHaveLength(7);
    expect(scores.latest).toEqual({ date: "2026-11-30", value: 0 });
    expect(summarize({ ...evidence(rows), garminEnabled: false }, dates, "sleep_score").eligibleDates).toBe(0);
  });

  it("keeps wake-date slots across DST and uses elapsed hours for clocks", () => {
    const date = "2027-03-14";
    const row = { date, sleep_total_hours: 7, sleep_awake_mins: 0, sleep_score: 80,
      sleep_end: new Date(date + "T07:00:00").toISOString() };
    const dates = eachDate("2027-03-13", "2027-03-15");
    const series = summarize({ ...evidence([row]), today: dates[2] }, dates, "sleep_score");
    expect(series.points.map(p => p.value)).toEqual([undefined, 80, undefined]);
    expect(sleepClock(row).start?.getTime()).toBe(Date.parse(row.sleep_end) - 7 * 3600000);
  });

  it("preserves gaps and retained zeros and never takes a battery mean", () => {
    const dates = eachDate("2026-12-23", date);
    const data = evidence(dates.map((date, i) => ({ date, body_battery_latest: i === 3 ? 0 : 50 })));
    const status = ["loaded", "pending", "failed", "retained", "unloaded"] as const;
    const series = summarize({ ...data, dayStatus: d => status[dates.indexOf(d)] }, dates, "body_battery_latest");
    expect(series.points.map(p => p.value)).toEqual([50, undefined, undefined, 0, undefined]);
    expect(series.latest).toEqual({ date: "2026-12-26", value: 0 });
    expect(series.mean).toBeUndefined();
  });
});

describe("Adjacent Garmin weeks", () => {
  const dates = eachDate("2026-12-14", date);
  const week = dates.slice(-7);
  const rows = dates.map((date, i) => ({ ...night, date, stress_avg: i, sleep_score: i }));
  const data = evidence(rows);
  it("compares measured zeros in complete, closed intervals without extra reads", () => {
    for (const field of ["sleep_score", "stress_avg"] as const) {
      expect(compare(data, week, field)).toEqual({ currentMean: 10, previousMean: 3, delta: 7 });
    }
  });
  it("rejects pending, failed, unloaded or retained evidence in either interval", () => {
    for (const state of ["pending", "failed", "unloaded", "retained"] as const) {
      for (const day of [dates[0], date]) {
        expect(compare({ ...data, dayStatus: d => d === day ? state : "loaded" }, week, "stress_avg")).toBeUndefined();
      }
    }
  });
  it("rejects open, noncontiguous, duplicate, short, disabled, missing or invalid weeks", () => {
    for (const selection of [week.slice(1), [week[0], ...week.slice(0, 6)], [dates[0], ...week.slice(1)]]) {
      expect(compare(data, selection, "sleep_score")).toBeUndefined();
    }
    for (const input of [{ ...data, today: date }, { ...data, garminEnabled: false }, evidence(rows.slice(1)),
      evidence([...rows, { ...night, sleep_score: 101 }])]) {
      expect(compare(input, week, "sleep_score")).toBeUndefined();
    }
    const mixed = eachDate("2026-11-29", "2026-12-12");
    expect(compare(evidence(mixed.map(date => ({ ...night, date }))), mixed.slice(7), "sleep_score")).toBeUndefined();
  });
});
