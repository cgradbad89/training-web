import { Buffer } from "node:buffer";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import type { DailyHealthRead } from "@/lib/garmin/dailyHealthStore";
import { disputedGarminSleepDates, possibleSleepDates, qualifyGarminDailyContribution,
  qualifyResolvedHealthDays, sanitizeDay, validHealthInstant } from "@/lib/dailyHealthQualification";
import { GarminFailure } from "@/lib/garmin/execution";
import { day } from "@/lib/garmin/providerResponses";
import { appleDailyDefinitions, garminDailyMetrics, type ResolvedHealthDay } from "@/types/dailyHealth";

export type DailyHealthSyncStatus = Readonly<{
  state: "disabled" | "pending" | "fresh" | "stale" | "failed";
  lastAttemptAt?: number;
  lastSuccessAt?: number;
  nextAttemptAt?: number;
}>;

type DailyHealthReader = Readonly<{
  ownerUid: string;
  readDay(date: string): Promise<DailyHealthRead>;
  status(): Promise<DailyHealthSyncStatus>;
}>;

export type OwnerDailyHealthResult = { state: "unauthorized" | "disabled" | "unavailable" } |
  { state: "ready"; days: readonly { date: string; result: DailyHealthRead }[]; sync: DailyHealthSyncStatus };

const dayMs = 86_400_000;

function readDates(startDate: string, endDate: string) {
  if (!day(startDate) || !day(endDate)) throw new GarminFailure("input");
  const start = Date.parse(startDate);
  const end = Date.parse(endDate);
  if (end < start || end - start >= 31 * dayMs) throw new GarminFailure("input");
  const dates = [];
  for (let value = start; value <= end; value += dayMs) dates.push(new Date(value).toISOString().slice(0, 10));
  return dates;
}

/**
 * Owner-only service contract. Without an explicitly injected data reader this
 * returns disabled. The production authentication path is always Firebase.
 */
export function createOwnerDailyHealthReader(config: {
  reader?(ownerUid: string): DailyHealthReader | undefined;
}) {
  return async (request: Request, startDate: string, endDate: string): Promise<OwnerDailyHealthResult> => {
    try {
      const owner = await verifyHubOwner(request);
      if (!owner.ok) return { state: owner.status === 500 ? "unavailable" : "unauthorized" };
      const dates = readDates(startDate, endDate);
      const reader = config.reader?.(owner.uid);
      if (!reader) return { state: "disabled" };
      if (reader.ownerUid !== owner.uid) return { state: "unauthorized" };
      const reads: { date: string; result: DailyHealthRead }[] = [];
      for (const date of dates) {
        const result = await reader.readDay(date);
        if (result.state === "ready") {
          reads.push({ date, result: { state: "ready", day: sanitizeDay(date, result.day) } });
        } else if (result.state === "legacy" || result.state === "pending") {
          reads.push({ date, result: { state: result.state } });
        } else {
          return { state: "unavailable" };
        }
      }
      const { state, lastAttemptAt, lastSuccessAt, nextAttemptAt } = await reader.status();
      if (!["disabled", "pending", "fresh", "stale", "failed"].includes(state) ||
          [lastAttemptAt, lastSuccessAt, nextAttemptAt].some(value => value !== undefined && !validHealthInstant(value))) {
        return { state: "unavailable" };
      }
      const snapshots = reads.flatMap(({ result }) => result.state === "ready" ? [result.day] : []);
      const neighbors = new Set(snapshots.flatMap(({ sleepMembership }) => sleepMembership?.state === "assigned"
        ? possibleSleepDates(sleepMembership.endAt) : []));
      for (const date of neighbors) {
        if (dates.includes(date)) continue;
        const result = await reader.readDay(date);
        if (result.state === "ready") snapshots.push(sanitizeDay(date, result.day));
      }
      const disputed = disputedGarminSleepDates(snapshots);
      const days = reads.map(item => disputed.has(item.date)
        ? { date: item.date, result: { state: "pending" as const } } : item);
      const sync = { state, lastAttemptAt, lastSuccessAt, nextAttemptAt };
      if (Buffer.byteLength(JSON.stringify({ days, sync })) > 512 * 1024) return { state: "unavailable" };
      return { state: "ready", days, sync };
    } catch {
      return { state: "unavailable" };
    }
  };
}

/** Date-aware candidate for MEA Web's optional move_calories read contract. */
export function projectMeaActiveCalories(input: {
  date: string;
  effectiveFrom: string;
  historical?: Readonly<{ date: string; move_calories?: number }>;
  resolved?: ResolvedHealthDay | readonly ResolvedHealthDay[] | null;
}) {
  const { date, effectiveFrom, historical, resolved } = input;
  if (!day(date) || !day(effectiveFrom)) throw new GarminFailure("input");
  if (date < effectiveFrom) {
    const value = historical?.date === date ? historical.move_calories : undefined;
    const move_calories = value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
    return { date, move_calories, sourceProvider: "apple" as const, definition: appleDailyDefinitions.activeKcal,
      state: move_calories === undefined ? "missing" as const : move_calories === 0 ? "measuredZero" as const : "measured" as const };
  }
  const definition = garminDailyMetrics.activeKcal[1];
  const base = { date, sourceProvider: "garmin" as const, definition };
  const pending = { ...base, move_calories: undefined, state: "pending" as const };
  const snapshots: readonly unknown[] = Array.isArray(resolved) ? resolved : [resolved];
  const matching = snapshots.filter((snapshot): snapshot is ResolvedHealthDay => {
    if (!snapshot || typeof snapshot !== "object") return false;
    const prototype = Object.getPrototypeOf(snapshot);
    return (prototype === Object.prototype || prototype === null) &&
      Object.getOwnPropertyDescriptor(snapshot, "date")?.value === date;
  });
  const qualified = qualifyResolvedHealthDays(matching).get(date);
  const { cell, value, state } = qualifyGarminDailyContribution(qualified?.metrics.activeKcal);
  if (!cell) return pending;
  const eligible = value !== undefined && cell.completeness === "complete";
  return { ...base, move_calories: eligible ? value : undefined,
    state: value !== undefined && !eligible ? "pending" as const : state,
    completeness: cell.completeness, observedAt: cell.observedAt, observationRevision: cell.observationRevision,
    projectionRevision: qualified?.projectionRevision, policyVersion: qualified?.policyVersion };
}
