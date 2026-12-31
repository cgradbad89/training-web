import type { HealthMetric } from "@/services/healthMetrics";
import { GARMIN_DAILY_HEALTH_CUTOVER } from "@/types/garminDailyHealth";
import { isHealthDate } from "@/utils/reporting/healthEvidence";

/** Browser boundary. Only the existing, post-cutover merged ledger may supply this slot.
 * The Apple syncedAt clock on a mixed row says nothing about Garmin freshness. */
export type DailySelection = {
  records: ReadonlyMap<string, HealthMetric>;
  date: string;
  today: string;
  garminEnabled: boolean;
  dayStatus(date: string): "loaded" | "retained" | "pending" | "failed" | "unloaded";
  dayFailed?: boolean;
};

function quantity(n: unknown, limit: number, positive = false) {
  if (typeof n === "number" && Number.isFinite(n) && n <= limit && (positive ? n > 0 : n >= 0)) return n;
}

function instant(value: unknown) {
  if (typeof value !== "string") return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

function night(row: HealthMetric) {
  // D30C already assigned the provider's local wake date. Never move it to the browser's day.
  const hours = quantity(row.sleep_total_hours, 24, true);
  const start = instant(row.sleep_start), end = instant(row.sleep_end);
  const midnight = Date.parse(row.date + "T00:00:00Z");
  const second = hours === undefined ? NaN : hours * 3600;
  const elapsed = (end - start) / 1000;
  if (!(second >= 1 && Math.abs(second - Math.round(second)) < 1e-8 &&
      Math.round(second) <= elapsed && elapsed <= 86400 &&
      end >= midnight - 14 * 3600000 && end < midnight + 36 * 3600000)) return;

  const awakenings = quantity(row.sleep_awakenings, 1440);
  const naps = quantity(row.nap_total_mins, 1440);
  return {
    awakenings: Number.isInteger(awakenings) ? awakenings : undefined,
    sleepingBpm: quantity(row.sleep_avg_hr, 250, true),
    sleepStress: quantity(row.sleep_stress_avg, 100),
    breathsPerMinute: quantity(row.sleep_respiration_avg, 100, true),
    napSeconds: naps !== undefined && Math.abs(naps * 60 - Math.round(naps * 60)) < 1e-8
      ? Math.round(naps * 60) : undefined,
  };
}

export function readDailySelection(input: DailySelection) {
  const { date, today, records } = input;
  if (input.garminEnabled !== true || !isHealthDate(today) || !isHealthDate(date) ||
      date < GARMIN_DAILY_HEALTH_CUTOVER || date > today) return;
  const status = input.dayFailed ? "failed" : input.dayStatus(date);
  if (!["loaded", "retained", "pending", "failed", "unloaded"].includes(status)) return;
  const base = { date, status, partial: date === today };
  if (status !== "loaded" && status !== "retained") return { ...base, readings: undefined };
  const row = records.get(date);
  if (!row || row.date !== date) return { ...base, empty: true, readings: undefined };

  const active = quantity(row.move_calories, 50000);
  const resting = quantity(row.resting_kcal, 50000);
  const total = quantity(row.total_kcal, 50000);
  // Compare only same-date provider fields. A missing total is never derived.
  const conflict = total !== undefined && ((active ?? 0) > total || (resting ?? 0) > total ||
    (active !== undefined && resting !== undefined && Math.abs(active + resting - total) > 1e-8));
  const sleep = night(row);
  if (!sleep && active === undefined && resting === undefined && total === undefined)
    return { ...base, empty: true, readings: undefined };
  return { ...base, readings: { active, resting, total: conflict ? undefined : total, conflict, night: sleep } };
}
