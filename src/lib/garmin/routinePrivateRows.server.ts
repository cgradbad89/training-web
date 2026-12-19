import { createHash } from "node:crypto";
import type { RoutineManualAdmissionTx, RoutineManualTicket } from "./routineManualAdmission.server";

type Counters = Parameters<RoutineManualAdmissionTx["admit"]>[1];
export const label = /^[A-Za-z0-9_-]{1,128}$/;
export const hash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
export function dayAt(timestamp: number) {
  const parts = eastern.formatToParts(timestamp);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
}
export const derive = (...values: string[]) => createHash("sha256")
  .update(JSON.stringify(["training-web-routine-manual-v1", ...values])).digest("hex");
export const unavailable = () => new Error("Routine private reservation storage unavailable");
export function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unavailable();
  return value as Record<string, unknown>;
}
export function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
export const exact = (o: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(o).length === fields.length && fields.every(k => Object.hasOwn(o, k));
export const pattern = (value: unknown, re: RegExp): value is string => typeof value === "string" && re.test(value);
export function readRoutineCounters(value: unknown): Counters {
  const row = obj(value);
  const { imports, requests, bytes } = row;
  if (!exact(row, ["imports", "requests", "bytes"]) || !integer(imports) || !integer(requests) || !integer(bytes)) throw unavailable();
  return { imports, requests, bytes };
}
export function readRoutineDailyCount(value: unknown) {
  const row = obj(value);
  if (!exact(row, ["count"]) || !integer(row.count)) throw unavailable();
  return row.count;
}
export function readRoutineSlot(value: unknown) {
  const row = obj(value);
  const { fence, active } = row;
  if (!exact(row, ["fence", "active"]) || !integer(fence) || (active !== null && !pattern(active, hash))) throw unavailable();
  return { fence, active };
}
export const routineTicketFields = ["ownerUid", "requestId", "dispatchId", "activityId", "workoutStartMs", "epoch", "day", "epochKey", "dayKey",
  "ownerKey", "commandKey", "claimKey", "acceptedAt", "cutoff", "fence", "maxRequests", "maxBytes"] as const;
export function readRoutineTicket(value: unknown, uid: string): RoutineManualTicket {
  const row = obj(value);
  if (!exact(row, routineTicketFields) || row.ownerUid !== uid || !pattern(row.epoch, label) || !pattern(row.day, /^\d{4}-\d\d-\d\d$/) ||
      !pattern(row.requestId, uuid) || !pattern(row.dispatchId, uuid) || row.requestId === row.dispatchId ||
      !pattern(row.activityId, /^[1-9][0-9]{0,18}$/) || BigInt(row.activityId) > BigInt("9223372036854775807") ||
      ![row.epochKey, row.dayKey, row.ownerKey, row.commandKey, row.claimKey].every(v => pattern(v, hash)) ||
      !integer(row.workoutStartMs) || !integer(row.acceptedAt) || !integer(row.cutoff) || row.workoutStartMs > row.acceptedAt ||
      row.cutoff <= row.acceptedAt || row.cutoff - row.acceptedAt > 30_000 || !integer(row.fence) || row.fence < 1 ||
      !integer(row.maxRequests) || row.maxRequests < 1 || row.maxRequests > 4 ||
      !integer(row.maxBytes) || row.maxBytes < 1 || row.maxBytes > 8 * 1024 * 1024) throw unavailable();
  if (dayAt(row.acceptedAt) !== row.day ||
      row.epochKey !== derive("epoch", uid, row.epoch as string) ||
      row.dayKey !== derive("date", uid, row.day as string) ||
      row.commandKey !== derive("command", uid, row.requestId as string)) throw unavailable();
  return row as RoutineManualTicket;
}
