import { GARMIN_DAILY_HEALTH_CUTOVER } from "@/types/garminDailyHealth";
import { normalizeGarminHealthDay } from "../dailyHealthNormalization";
import type { GarminDailyResponse } from "../dailyHealthEndpoints";
import { message } from "./sets";
import { day } from "../providerResponses";

export type NightFixture = {
  mode: "synthetic";
  sourceDate: string;
  today: string;
  observedAt: number;
  asOf: number;
  responses: readonly GarminDailyResponse[];
};

/** Separate, disconnected experiment. The ordinary two endpoints do not supply HRV.
 * A provider night's average is not the peak bin, status, or an app readiness score. */
export function reviewOvernightHrv(input: NightFixture) {
  try {
    const { sourceDate, today, observedAt, asOf, responses } = input;
    if (input.mode !== "synthetic" || !day(today) || !day(sourceDate) ||
        sourceDate < GARMIN_DAILY_HEALTH_CUTOVER || sourceDate > today ||
        !Number.isSafeInteger(asOf) || observedAt > asOf || observedAt < Date.parse(sourceDate) - 14 * 3600000 ||
        responses.length < 1 || responses.length > 2 ||
        responses.some(({ query }) => !["hrvRange", "hrvDay"].includes(query.endpoint) ||
          query.startDate !== sourceDate || query.endDate !== sourceDate)) return;
    const [reading] = normalizeGarminHealthDay({ sourceDate, observedAt, responses,
      civilDay: sourceDate === today ? "open" : "closed" });
    if (reading?.metric !== "overnightHrv" || reading.state !== "measured" ||
        reading.completeness !== "complete" || reading.window.kind !== "nightly-hrv") return;
    return { source: "garmin" as const, sourceDate, observedAt, averageMs: reading.value };
  } catch {
    return;
  }
}

/** Only the unretained wellness V2 provider average. Never substitute a latest
 * sample or label the denominator as waking-only without further evidence. */
export function reviewBreathing(input: NightFixture) {
  const { sourceDate, today, asOf, observedAt, responses } = input;
  if (input.mode !== "synthetic" || !day(sourceDate) || !day(today) ||
      sourceDate < GARMIN_DAILY_HEALTH_CUTOVER || sourceDate > today ||
      !Number.isSafeInteger(observedAt) || !Number.isSafeInteger(asOf) ||
      observedAt > asOf || observedAt < Date.parse(sourceDate) - 14 * 3600000 ||
      !Array.isArray(responses) || responses.length !== 1) return;
  const result = responses[0];
  if (result?.query?.endpoint !== "wellnessV2" || result.query.startDate !== sourceDate ||
      result.query.endDate !== sourceDate || !Array.isArray(result.rows) || result.rows.length !== 1) return;
  const row = result.rows[0];
  if (!message(row) || row.calendarDate !== sourceDate || !message(row.respiration)) return;
  const { avgValue, minValue, maxValue } = row.respiration;
  const rate = (value: unknown): value is number => typeof value === "number" &&
    Number.isFinite(value) && value > 0 && value <= 100;
  if (!rate(avgValue) || (minValue != null && (!rate(minValue) || avgValue < minValue)) ||
      (maxValue != null && (!rate(maxValue) || avgValue > maxValue))) return;
  return { source: "garmin" as const, sourceDate, observedAt, averageRate: avgValue };
}
