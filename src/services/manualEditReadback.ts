import { doc, getDocFromServer, snapshotEqual } from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { docToHealthWorkout } from "@/services/healthWorkouts";
import { whileGuardedClientOpen } from "@/services/guardedClientDeadline";

/**
 * A successful guarded edit acknowledges the mutation but returns no document.
 * Fetch the current server state, never an optimistic copy of the submitted
 * fields. Bracket the override read with equal parent snapshots so a concurrent
 * edit or delete cannot pair two different revisions. No transaction writes,
 * retries, subscriptions or additional privileges.
 */
export async function readConfirmedManualEdit(
  uid: string, id: string, caller: AbortSignal, current: () => boolean
) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]);
  const unavailable = () => Error("Manual activity readback unavailable.");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || !/^manual_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw unavailable();
  const read = async (collection: "healthWorkouts" | "workoutOverrides") => {
    const snapshot = await whileGuardedClientOpen(signal, () => {
      if (!current()) throw unavailable();
      return getDocFromServer(doc(db, "users", uid, collection, id));
    });
    signal.throwIfAborted();
    if (!current() || snapshot.id !== id || snapshot.metadata.fromCache !== false || snapshot.metadata.hasPendingWrites !== false) throw unavailable();
    return snapshot;
  };
  const before = await read("healthWorkouts");
  const row = before.data();
  if (!row || row.workoutId !== id || row.entrySource !== "manual" || row.source !== "manual" ||
      (row.userId !== undefined && row.userId !== uid) || (row.ownerUid !== undefined && row.ownerUid !== uid) ||
      row.publicationStatus !== undefined || row.publicationRevision !== undefined ||
      row.activeGeneration !== undefined || row.sourceProvider !== undefined) throw unavailable();

  const override = (await read("workoutOverrides")).data();
  if (override && ((override.userId !== undefined && override.userId !== uid) ||
      (override.ownerUid !== undefined && override.ownerUid !== uid) ||
      (override.workoutId !== undefined && override.workoutId !== id))) throw unavailable();
  const after = await read("healthWorkouts");
  if (!snapshotEqual(before, after) || !current()) throw unavailable();
  signal.throwIfAborted();
  return { workout: docToHealthWorkout(id, row), override: (override ?? null) as WorkoutOverride | null };
}


// Only a confirmed, server-side absence permits another guarded create.
// A 404 from the review endpoint alone can also mean unavailable or invalid.
export async function manualCreateExists(uid: string, id: string, caller: AbortSignal) {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]);
  const snapshot = await whileGuardedClientOpen(signal, () =>
    getDocFromServer(doc(db, "users", uid, "healthWorkouts", id)));
  signal.throwIfAborted();
  if (snapshot.id !== id || snapshot.metadata.fromCache !== false || snapshot.metadata.hasPendingWrites !== false)
    throw Error("Current activity unavailable.");
  return snapshot.exists();
}
