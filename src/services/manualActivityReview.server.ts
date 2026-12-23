import {workoutTarget} from "./workoutTarget.server";
import type {Context} from "@/lib/garmin/routineContracts.server";
import { whileGuardedClientOpen } from "./guardedClientDeadline";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { MANUAL_ACTIVITY_KINDS, type ManualActivityInput } from "@/utils/manualActivity";

export type ManualReview = Readonly<{ workoutId: string; revision: string; input: ManualActivityInput }>;
const id = /^manual_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const path = "/api/manual-activities/guarded";
export function createManualActivityReview(config?: {
  origin: string; expectedUid: string; timeZone: string;
  read(uid: string, id: string): Promise<{ row?: Record<string, unknown>; stamp?: { seconds: number; nanoseconds: number } }>;
  authenticate?: typeof verifyHubOwner;
}) {
  return async (request: Request) => {
    const respond = (status: number, review: ManualReview | null = null) => Response.json({ review }, {
      status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff", vary: "Authorization" },
    });
    if (!config) return respond(404);
    try {
      const url = new URL(request.url), workoutId = url.searchParams.get("workoutId");
      const origin = request.headers.get("origin"), relation = request.headers.get("sec-fetch-site");
      if (!workoutId || !id.test(workoutId) || request.method !== "GET" ||
          url.href !== config.origin + path + "?workoutId=" + workoutId ||
          (origin !== null && origin !== config.origin) || (relation !== null && relation !== "same-origin") ||
          request.signal.aborted) return respond(403);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(4000)]);
      const auth = await whileGuardedClientOpen(signal, () => (config.authenticate ?? verifyHubOwner)(request));
      if (!auth.ok) return respond(auth.status);
      if (auth.uid !== config.expectedUid || !/^[A-Za-z0-9_-]{1,128}$/.test(auth.uid) || request.signal.aborted) return respond(403);
      const { row, stamp } = await whileGuardedClientOpen(signal, () => config.read(auth.uid, workoutId));
      if (signal.aborted || row?.entrySource !== "manual" || row.publicationStatus === "withdrawn" || row.workoutId !== workoutId ||
          (row.userId !== undefined && row.userId !== auth.uid) || (row.ownerUid !== undefined && row.ownerUid !== auth.uid) || !stamp || !Number.isSafeInteger(stamp.seconds) ||
          !Number.isInteger(stamp.nanoseconds) || stamp.nanoseconds < 0 || stamp.nanoseconds >= 1e9) return respond(404);
      const start = row.startDate as { toDate(): Date } | Date;
      const when = start instanceof Date ? start : start.toDate();
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: config.timeZone,
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).formatToParts(when).map(p => [p.type, p.value]));
      const kind = (Object.keys(MANUAL_ACTIVITY_KINDS) as ManualActivityInput["kind"][])
        .find(k => MANUAL_ACTIVITY_KINDS[k].activityType === row.activityType);
      const durationSeconds = row.durationSeconds;
      if (!kind || typeof durationSeconds !== "number" || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return respond(404);
      const number = (x: unknown) => {
        if (x == null) return null;
        if (typeof x !== "number" || !Number.isFinite(x)) throw Error("Invalid manual row");
        return x;
      };
      const string = (x: unknown, max: number) => {
        if (x == null) return null;
        if (typeof x !== "string" || x.length > max) throw Error("Invalid manual row");
        return x;
      };
      return respond(200, { workoutId,
        revision: new Date(stamp.seconds * 1000).toISOString().slice(0, 19) + "." + String(stamp.nanoseconds).padStart(9, "0") + "Z",
        input: { kind, localDate: [parts.year, parts.month, parts.day].join("-"), localTime: parts.hour + ":" + parts.minute,
          durationSeconds, distanceMiles: number(row.distanceMiles), avgHeartRate: number(row.avgHeartRate),
          calories: number(row.calories), title: string(row.customTitle, 256), notes: string(row.notes, 4096) },
      });
    } catch { return respond(503); }
  };
}

export function createManualActivityFirestoreReview(config: {
  inventory?: import("./ownerWorkoutInventory.server").OwnerInventory;
  context?:Context;authenticate?:typeof verifyHubOwner;
  origin: string; expectedUid: string; timeZone: string; firestore: import("firebase-admin/firestore").Firestore;
}) {
  const db = config.firestore;
  if (!workoutTarget(db,config.context,config.origin,config.inventory)) {
    throw Error("Wrong manual review database");
  }
  return createManualActivityReview({ ...config, async read(uid, id) {
    const current=()=>workoutTarget(db,config.context,config.origin,config.inventory)&&(!config.context||uid===config.context.policy.ownerUid);
    if(!current())throw Error("Unavailable");
    const snapshot = await db.doc("users/" + uid + "/healthWorkouts/" + id).get();
    if(!current())throw Error("Unavailable");
    return { row: snapshot.data(), stamp: snapshot.updateTime };
  } });
}
