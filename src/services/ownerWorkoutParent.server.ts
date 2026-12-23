import { parseProviderJson, providerObject } from "@/lib/garmin/providerResponses";
import { digest, exact, requireR1 } from "@/lib/garmin/routineContracts.server";
import { MANUAL_ACTIVITY_KINDS } from "@/utils/manualActivity";
import { MANUAL_ACTIVITY_SOURCE_NAME } from "@/types/healthWorkout";
import type { SummaryOperation } from "./nativeWorkoutReceipt.server";
import type { Membership } from "./nativeWorkoutAdmission.server";

export const nativeId = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;
export const manualId = /^manual_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
type Parent = Record<string, unknown>;
function instant(value: unknown, round: (n: number) => number = n => n) {
  const t = value instanceof Date ? +value :
    value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function"
      ? value.toMillis() : NaN;
  requireR1(typeof t === "number" && t > 0 && Number.isFinite(+new Date(t)));
  const ms = round(t);
  requireR1(Number.isSafeInteger(ms) && ms > 0);
  return ms;
}

// Distinguish wall elapsed from active duration. Never shrink an interval for a pause.
function workoutFacts(id: string, data: Parent, storedNative: boolean) {
  const manual = manualId.test(id);
  requireR1(data.workoutId === id && (manual
    ? data.source === "manual" && data.entrySource === "manual" && data.syncedAt === undefined &&
      data.sourceName === MANUAL_ACTIVITY_SOURCE_NAME
    : nativeId.test(id) && data.source === "healthkit" && data.entrySource === undefined &&
      typeof data.sourceName === "string" && data.sourceName.trim() && instant(data.syncedAt,Math.floor)));
  // HealthWorkoutStore.swift uses "Workout" for these non-run classes.
  const mea = !manual && data.displayType === "Workout" && typeof data.activityType === "string" &&
    ["traditional_strength_training","rowing","yoga"].includes(data.activityType);
  const activity = mea ? { displayType:"Workout", isRunLike:false, activityType:String(data.activityType) } :
    Object.values(MANUAL_ACTIVITY_KINDS).find(a => a.activityType === data.activityType);
  requireR1(activity && activity.displayType === data.displayType && data.isRunLike === activity.isRunLike);
  // Retain the original native Timestamp. Protect every touched millisecond
  // when a legacy Firestore timestamp has finer precision than the inventory.
  const startMs = instant(data.startDate,manual ? undefined : Math.floor);
  const wallEndMs = instant(data.endDate,manual ? undefined : Math.ceil);
  const seconds = data.durationSeconds;
  requireR1(typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 &&
    wallEndMs > startMs && seconds * 1000 <= wallEndMs - startMs + (storedNative ? 1000 : 0) &&
    (!manual || seconds * 1000 === wallEndMs - startMs));
  // Older HealthKit parents can store duration rounded to whole seconds. Keep
  // both bounds occupied so that legacy rounding cannot admit an overlapping import.
  const endMs = storedNative ? Math.max(wallEndMs, startMs + Math.ceil(seconds * 1000)) : wallEndMs;
  requireR1(Number.isSafeInteger(endMs) && Number.isFinite(+new Date(endMs)));
  const miles = data.distanceMiles, meters = data.distanceMeters;
  // An already-stored run with neither distance field still occupies its time interval.
  if ((!storedNative && activity.isRunLike) || miles !== undefined || meters !== undefined) {
    requireR1(typeof miles === "number" && miles > 0 && Number.isFinite(miles) &&
      typeof meters === "number" && Number.isFinite(meters) && Math.abs(miles * 1609.344 - meters) < 1e-6);
  }
  return { startMs, endMs, activity: activity.activityType };
}

export function parentFacts(id: string, data: Parent) {
  return workoutFacts(id, data, false);
}

// Proposed wire contract, not inferred from Swift Data. Only negotiated v1 fields
// may create a parent. Keep generation in the separate server inventory.
export function decodeOwnerSummary(bytes: Uint8Array, op: SummaryOperation) {
  requireR1(op.source === "hk" && op.category === "workouts" && op.payloadRevision === 1);
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  // Swift JSONEncoder may escape slashes. Preserve the digest of its original
  // bytes and reject duplicate fields independently of lexical formatting.
  requireR1(providerObject(parseProviderJson(raw)).schema === "mea-workout/v1");
  const data = JSON.parse(raw);
  exact(data, "schema workoutId source activityType displayType isRunLike sourceName startMs endMs durationSeconds" +
    (data.distanceMiles !== undefined ? " distanceMiles distanceMeters" : ""));
  const { schema, startMs, endMs, ...fields } = data;
  void schema;
  requireR1(Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && nativeId.test(op.workoutID));
  const parent = { ...fields, startDate: new Date(startMs), endDate: new Date(endMs) };
  const facts = parentFacts(op.workoutID, { ...parent, syncedAt: new Date(endMs) });
  if (fields.distanceMiles !== undefined) {
    parent.avgPaceSecPerMile = fields.durationSeconds / fields.distanceMiles;
    parent.avgSpeedMPS = fields.distanceMeters / fields.durationSeconds;
  }
  return { parent, facts };
}

export function historicalRow(ownerID: string, id: string, data: Parent, generation: number): Membership {
  return { ownerID, workoutID: id, generation, kind: "native",
    key: digest(["legacy/v1", ownerID, id, generation]), ...workoutFacts(id, data, nativeId.test(id)) };
}
