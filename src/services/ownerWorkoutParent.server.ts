import { digest, exact, requireR1 } from "@/lib/garmin/routineContracts.server";
import { MANUAL_ACTIVITY_KINDS } from "@/utils/manualActivity";
import { MANUAL_ACTIVITY_SOURCE_NAME } from "@/types/healthWorkout";
import type { SummaryOperation } from "./nativeWorkoutReceipt.server";
import type { Membership } from "./nativeWorkoutAdmission.server";

export const nativeId = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;
export const manualId = /^manual_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
type Parent = Record<string, unknown>;
function instant(value: unknown) {
  const t = value instanceof Date ? +value :
    value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function"
      ? value.toMillis() : NaN;
  requireR1(Number.isSafeInteger(t) && t > 0 && Number.isFinite(+new Date(t)));
  return t as number;
}

// Distinguish wall elapsed from active duration. Never shrink an interval for a pause.
export function parentFacts(id: string, data: Parent) {
  const manual = manualId.test(id);
  requireR1(data.workoutId === id && (manual
    ? data.source === "manual" && data.entrySource === "manual" && data.syncedAt === undefined &&
      data.sourceName === MANUAL_ACTIVITY_SOURCE_NAME
    : nativeId.test(id) && data.source === "healthkit" && data.entrySource === undefined &&
      typeof data.sourceName === "string" && data.sourceName.trim() && instant(data.syncedAt)));
  const activity = Object.values(MANUAL_ACTIVITY_KINDS).find(a => a.activityType === data.activityType);
  requireR1(activity && activity.displayType === data.displayType && data.isRunLike === activity.isRunLike);
  const startMs = instant(data.startDate), endMs = instant(data.endDate);
  const seconds = data.durationSeconds;
  requireR1(typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 &&
    endMs > startMs && seconds * 1000 <= endMs - startMs &&
    (!manual || seconds * 1000 === endMs - startMs));
  const miles = data.distanceMiles, meters = data.distanceMeters;
  if (activity.isRunLike || miles !== undefined || meters !== undefined) {
    requireR1(typeof miles === "number" && miles > 0 && Number.isFinite(miles) &&
      typeof meters === "number" && Number.isFinite(meters) && Math.abs(miles * 1609.344 - meters) < 1e-6);
  }
  return { startMs, endMs, activity: activity.activityType };
}

// Proposed wire contract, not inferred from Swift Data. Only negotiated v1 fields
// may create a parent. Keep generation in the separate server inventory.
export function decodeOwnerSummary(bytes: Uint8Array, op: SummaryOperation) {
  requireR1(op.source === "hk" && op.category === "workouts" && op.payloadRevision === 1);
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const data = JSON.parse(raw);
  requireR1(JSON.stringify(data) === raw && data.schema === "mea-workout/v1");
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
    key: digest(["legacy/v1", ownerID, id, generation]), ...parentFacts(id, data) };
}
