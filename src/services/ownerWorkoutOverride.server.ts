import { standingInventoryMatches, type OwnerInventory } from "./ownerWorkoutInventory.server";
import { digest, exact, requireR1 } from "@/lib/garmin/routineContracts.server";
import type { RoutineRegistry } from "@/lib/garmin/routineRuntime.server";
import type { derivedService } from "./workoutDerived.server";

export async function ownerOverride(
  registry: RoutineRegistry, uid: string, command: Parameters<ReturnType<typeof derivedService>>[1], signal: AbortSignal,
) {
  const { membership, context: c } = registry;
  const current = () => !signal.aborted && registry.current() && c.enabled() && registry.flags().GARMIN_GUARDED_WORKOUT_WRITES;
  requireR1(membership && current() && uid === c.policy.ownerUid);
  const { inventory } = membership;
  const state = await c.store.read();
  await membership.verify(state,signal);
  requireR1(!state.active && !state.barrier && current());
  if (command.expected !== null) requireR1(await inventory.drain());
  return storeOverride(inventory, uid, command, current, c.now);
}

export function standingOverride(inventory: OwnerInventory, uid: string,
  command: Parameters<ReturnType<typeof derivedService>>[1], current: () => boolean,
) {
  requireR1(standingInventoryMatches(inventory) && uid === inventory.session.ownerID);
  return storeOverride(inventory, uid, command, current, Date.now);
}

async function storeOverride(inventory: OwnerInventory, uid: string,
  command: Parameters<ReturnType<typeof derivedService>>[1], current: () => boolean, now: () => number,
) {
  const { db } = inventory;
  const standing = standingInventoryMatches(inventory);
  exact(command, "action workoutId requestId data expected");
  const { workoutId: id, data, requestId, expected } = command;
  requireR1(String(command.action) === "override" && /^[\w-]{1,128}$/.test(id) &&
    /^[a-f0-9-]{36}$/.test(requestId) && data && Object.getPrototypeOf(data) === Object.prototype);
  const fields = Object.keys(data);
  requireR1(fields.length > 0);
  if ("isExcluded" in data) {
    exact(data,"isExcluded excludedAt excludedReason");
    requireR1(typeof data.isExcluded === "boolean" && (data.isExcluded ?
      typeof data.excludedAt === "string" && (data.excludedReason === null ||
        typeof data.excludedReason === "string" && data.excludedReason.length <= 500)
      : data.excludedAt === null && data.excludedReason === null));
  } else for (const field of fields) {
    const x = data[field];
    if (field === "runTypeOverride") requireR1(x === null || ["Run","Treadmill Run","OTF","Long Run"].some(v=>v===x));
    else {
      requireR1(field === "durationSecondsOverride" || field === "distanceMilesOverride");
      requireR1(x === null || (typeof x === "number" && x > 0 &&
        (field === "durationSecondsOverride" ? Number.isSafeInteger(x) && x <= 86400 : x <= 500)));
    }
  }
  const ref = db.doc("users/"+uid+"/workoutOverrides/"+id);
  const key = digest([uid,requestId]), hash = digest(command);
  const receipt = db.doc("users/"+uid+"/workoutWriteReceipts/"+key);
  const result = await db.runTransaction(async tx => {
    const basis = await inventory.edit(tx,id,current);
    const [prior,existing] = await tx.getAll(receipt,ref);
    requireR1(basis.previous && basis.previous.kind !== "reservation" && basis.previous.workoutID === id && current());
    const revision = digest([uid,id,requestId,data,standing ? null : basis.revision,basis.previous.generation,
      existing.updateTime?.seconds,existing.updateTime?.nanoseconds]);
    if (expected === null) return { revision };
    if (prior.exists) {
      requireR1(prior.get("hash") === hash && (standing || prior.get("version") === basis.revision));
      return { patch: { override: prior.get("result") } };
    }
    requireR1(expected === revision);
    const defaults = { workoutId:id,userId:uid,updatedAt:"",isExcluded:false,excludedAt:null,excludedReason:null,
      runTypeOverride:null,distanceMilesOverride:null,durationSecondsOverride:null };
    const at = new Date(now()).toISOString();
    const saved = existing.data();
    const next = { ...defaults, ...(saved?.publicationStatus === "withdrawn" && standing ? {} : saved), ...data, updatedAt:at,
      ...("isExcluded" in data ? { excludedAt:data.isExcluded ? at : null } : {}) };
    requireR1(next.workoutId === id && next.userId === uid);
    const empty = !next.isExcluded && next.runTypeOverride === null && next.distanceMilesOverride === null &&
      next.durationSecondsOverride === null && Object.keys(next).every(k=>Object.hasOwn(defaults,k));
    basis.override(next.durationSecondsOverride);
    if (empty && standing) {
      if (existing.exists) tx.set(ref, { ...next, publicationStatus: "withdrawn" });
    } else if (empty) tx.delete(ref);
    else tx.set(ref,next);
    const override = empty ? null : next;
    tx.create(receipt,{key,hash,version:basis.revision+1,result:override});
    requireR1(current());
    return { patch:{override} };
  },{maxAttempts:1});
  if (standing) {
    requireR1(current());
    return result;
  }
  if (result.patch) {
    const readback = await receipt.get();
    const view = await inventory.view();
    requireR1(current() && readback.get("hash") === hash && readback.get("version") === view.version);
    return {patch:{override:readback.get("result")}};
  }
  return result;
}
