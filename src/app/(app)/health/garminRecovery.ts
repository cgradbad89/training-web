import { shiftDate } from "@/lib/ringMath";
import type { HealthMetric } from "@/services/healthMetrics";
import { GARMIN_DAILY_HEALTH_CUTOVER } from "@/types/garminDailyHealth";
import { isHealthDate, recordedHealthValue } from "@/utils/reporting/healthEvidence";
import { previousDates, type Ledger } from "./analysis";

export type GarminRecoveryTrendField = "sleep_score" | "stress_avg" | "body_battery_latest";
export type GarminRecoveryField = GarminRecoveryTrendField
  | "sleep_total_hours" | "sleep_awake_mins" | "sleep_deep_mins" | "sleep_light_mins" | "sleep_rem_mins"
  | "stress_max" | "stress_rest_mins" | "stress_low_mins" | "stress_medium_mins" | "stress_high_mins"
  | "body_battery_charged" | "body_battery_drained";
export type GarminRecoveryFocus = "sleep" | "stress" | "battery";
export type GarminRecoveryDayStatus = "loaded" | "retained" | "pending" | "failed" | "unloaded";
export type GarminRecoveryPoint = Readonly<{ date: string; value?: number }>;
export type GarminRecoverySeries = Readonly<{
  points: readonly GarminRecoveryPoint[];
  eligibleDates: number;
  recorded: number;
  mean?: number;
  latest?: Readonly<{ date: string; value: number }>;
}>;
export type GarminRecoveryEvidence = Readonly<{
  records: Ledger;
  garminEnabled: boolean;
  today: string;
  dayStatus: (date: string) => GarminRecoveryDayStatus;
}>;

export function supportsGarmin(date: string, enabled: boolean) {
  return enabled && date >= GARMIN_DAILY_HEALTH_CUTOVER && isHealthDate(date);
}

// The merged ledger has already qualified the main night and assigned its wake date.
// Mirror just the published numeric bounds here to keep provider code out of the UI.
export function readGarminRecoveryValue(row: HealthMetric | undefined, date: string,
  field: GarminRecoveryField, enabled: boolean): number | undefined {
  if (!row || row.date !== date || !supportsGarmin(date, enabled)) return;
  const value = recordedHealthValue(row[field]);
  if (value === undefined) return;
  if (field.startsWith("sleep_")) {
    const hours = recordedHealthValue(row.sleep_total_hours);
    if (hours === undefined || hours < 1 / 3600 || hours > 24) return;
    if (field === "sleep_score" && !Number.isInteger(value)) return;
  }
  const max = field.endsWith("_mins") || field === "body_battery_charged" || field === "body_battery_drained"
    ? 1440 : 100;
  return value <= max ? value : undefined;
}

export function availableDay(evidence: GarminRecoveryEvidence, date: string) {
  if (date > evidence.today || !supportsGarmin(date, evidence.garminEnabled)) return;
  const status = evidence.dayStatus(date);
  if (status === "loaded" || status === "retained") return evidence.records.get(date);
}

export function summarizeGarminRecovery(evidence: GarminRecoveryEvidence, dates: readonly string[],
  field: GarminRecoveryField): GarminRecoverySeries {
  const { garminEnabled, today } = evidence;
  let eligibleDates = 0, recorded = 0, sum = 0;
  let latest: GarminRecoverySeries["latest"];
  const points = dates.map(date => {
    if (date > today || !supportsGarmin(date, garminEnabled)) return { date };
    eligibleDates++;
    const value = readGarminRecoveryValue(availableDay(evidence, date), date, field, garminEnabled);
    if (value === undefined) return { date };
    recorded++;
    sum += value;
    if (!latest || date > latest.date) latest = { date, value };
    return { date, value };
  });
  const average = field === "sleep_score" || field === "sleep_total_hours" || field === "stress_avg";
  return { points, eligibleDates, recorded, latest, mean: average && recorded ? sum / recorded : undefined };
}

export function compareGarminRecoverySevenDays(evidence: GarminRecoveryEvidence, dates: readonly string[],
  field: "sleep_score" | "stress_avg") {
  if (dates.length !== 7 || dates[6] >= evidence.today || !supportsGarmin(dates[0], evidence.garminEnabled)
    || dates.some((date, i) => date !== shiftDate(dates[0], i))) return;
  const prior = previousDates(dates[0], 7);
  if (![...prior, ...dates].every(d => supportsGarmin(d, evidence.garminEnabled) && evidence.dayStatus(d) === "loaded")) return;
  const current = summarizeGarminRecovery(evidence, dates, field);
  const previous = summarizeGarminRecovery(evidence, prior, field);
  if (current.recorded !== 7 || previous.recorded !== 7 || current.mean === undefined || previous.mean === undefined) return;
  return { currentMean: current.mean, previousMean: previous.mean, delta: current.mean - previous.mean };
}

export function completeSleepStageMinutes(row: HealthMetric | undefined, date: string, enabled: boolean) {
  const value = (field: GarminRecoveryField) => readGarminRecoveryValue(row, date, field, enabled);
  const hours = value("sleep_total_hours");
  const deep = value("sleep_deep_mins"), light = value("sleep_light_mins"), rem = value("sleep_rem_mins");
  if (hours === undefined || deep === undefined || light === undefined || rem === undefined ||
    value("sleep_awake_mins") === undefined) return;
  const minutes = hours * 60;
  if (Math.abs(deep + light + rem - minutes) <= 4 * Number.EPSILON * minutes) return { deep, light, rem };
}
