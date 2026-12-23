import { standingInventoryMatches } from "./ownerWorkoutInventory.server";
import {workoutTarget} from "./workoutTarget.server";
import type {Context} from "@/lib/garmin/routineContracts.server";
/** Detached, default-disabled replacement for just the legacy manual create.
 * No generic upsert, overwrite, provider work, or production route registration.
 */
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { MANUAL_ACTIVITY_KINDS, buildManualActivityFields, validateManualActivityInput, type ManualActivityInput } from "@/utils/manualActivity";
import { localStart } from "./manualActivityMediation.server";

const uidPattern = /^[A-Za-z0-9_-]{1,128}$/;
const manualId = /^manual_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fields = "avgHeartRate,calories,distanceMiles,durationSeconds,kind,localDate,localTime,notes,title";
type Outcome = "created" | "held" | "unavailable" | "disabled";
type Tx = {
  read(): Promise<{ exists: boolean; marker: unknown | undefined }>;
  create(row: Record<string, unknown>): void;
};
export function createManualStandaloneCreate(ports?: {
  timeZone: string;
  owner?: typeof verifyHubOwner;
  now?: () => number;
  transact(uid: string, id: string, run: (tx: Tx) => Promise<Outcome>): Promise<Outcome>;
}) {
  return async (request: Request, command: { workoutId: string; input: ManualActivityInput }): Promise<Outcome> => {
    if (!ports) return "disabled";
    try {
      const { workoutId, input } = command;
      if (!manualId.test(workoutId) || !input || Object.getPrototypeOf(input) !== Object.prototype ||
          Object.keys(input).sort().join(",") !== fields || request.signal.aborted) return "held";
      const stable = Object.freeze({ ...input });
      if (typeof stable.kind !== "string" || !Object.hasOwn(MANUAL_ACTIVITY_KINDS, stable.kind) ||
          typeof stable.localDate !== "string" || typeof stable.localTime !== "string" ||
          typeof stable.durationSeconds !== "number" ||
          ![stable.distanceMiles, stable.avgHeartRate, stable.calories].every(v => v === null || typeof v === "number") ||
          ![stable.notes, stable.title].every(v => v === null || typeof v === "string")) return "held";
      const at = new Date((ports.now ?? Date.now)());
      if (!Number.isFinite(at.getTime()) || Object.keys(validateManualActivityInput(stable, at)).length) return "held";
      const owner = await (ports.owner ?? verifyHubOwner)(request);
      if (!owner.ok || !uidPattern.test(owner.uid) || request.signal.aborted) return "held";
      const startDate = localStart(stable, ports.timeZone);
      const row = { ...buildManualActivityFields(stable), workoutId, startDate,
        endDate: new Date(startDate.getTime() + stable.durationSeconds * 1000), createdAt: at, updatedAt: at };
      const outcome = await ports.transact(owner.uid, workoutId, async tx => {
        const { exists, marker } = await tx.read();
        if (request.signal.aborted || exists ||
            (marker !== undefined && (typeof marker !== "string" || !uidPattern.test(marker) || marker === workoutId))) return "held";
        tx.create(row);
        return "created";
      });
      return request.signal.aborted ? "unavailable" : outcome;
    } catch { return "unavailable"; }
  };
}

export function composeManualStandaloneFirestoreCreate(db: import("firebase-admin/firestore").Firestore, timeZone: string, receiptKey?:string,owner?:typeof verifyHubOwner,context?:Context,inventory?:import("./ownerWorkoutInventory.server").OwnerInventory) {
  if (!workoutTarget(db,context,undefined,inventory)) {
    throw Error("Manual create unavailable");
  }
  const standing = inventory !== undefined && standingInventoryMatches(inventory);
  const allowed = (uid: string) => !inventory || uid === inventory.session.ownerID &&
    (standing ? inventory.guard() > 0 : !!context?.enabled());
  return createManualStandaloneCreate({ timeZone,owner,now:inventory ? context?.now : undefined,transact: (uid, id, run) => db.runTransaction(async tx => {
    if (!allowed(uid)) throw Error("Workout authority unavailable");
    const receipt = receiptKey && db.doc("users/" + uid + "/workoutWriteReceipts/" + receiptKey);
    if (standing && receipt) {
      const prior = await tx.get(receipt);
      if (prior.exists && prior.get("key") === receiptKey) return prior.get("result");
    }
    const row = db.doc("users/" + uid + "/healthWorkouts/" + id);
    const guard = db.doc("garminEnrollmentWriteGuards/" + uid);
    const mutation = await inventory?.edit(tx,id,() => allowed(uid));
    let held = false;
    const result=await run({
      async read() {
        const [existing, marker] = await tx.getAll(row, guard);
        return { exists: existing.exists, marker: marker.exists ? (marker.get("workoutRef") ?? null) : undefined };
      },
      create: data => {
        if (mutation && !mutation.manual(data)) { held = true; return; }
        tx.create(row, data);
      },
    });
    const outcome = held ? "held" : result;
    if (!allowed(uid)) throw Error("Workout authority unavailable");
    if (receipt && outcome !== "unavailable") tx.create(receipt, {key: receiptKey, result: outcome});
    return outcome;
  }, { maxAttempts: 1 }) });
}
