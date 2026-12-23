import {
  doc,
  getDocFromServer,
  collection,
  getDocsFromServer,
  runTransaction,
} from "firebase/firestore";
import { guardedDerived, guardedWrites } from "./workoutDerivedClient";
import { db } from "@/lib/firebase";
import {
  type WorkoutOverride,
  type WorkoutOverrideFields,
} from "@/types/workoutOverride";

const overridePath = (uid: string, workoutId: string) =>
  `users/${uid}/workoutOverrides/${workoutId}`;

export async function fetchOverride(
  uid: string,
  workoutId: string,
): Promise<WorkoutOverride | null> {
  const snap = await getDocFromServer(doc(db, overridePath(uid, workoutId)));
  return snap.exists() && snap.data().publicationStatus !== "withdrawn" ? snap.data() as WorkoutOverride : null;
}

export async function fetchAllOverrides(
  uid: string,
): Promise<Record<string, WorkoutOverride>> {
  const snap = await getDocsFromServer(collection(db, `users/${uid}/workoutOverrides`));
  if (snap.metadata?.fromCache || snap.metadata?.hasPendingWrites) {
    throw new Error("Workout overrides are not confirmed by the server");
  }
  return Object.fromEntries(snap.docs.filter(entry => entry.data().publicationStatus !== "withdrawn")
    .map((entry) => [entry.id, entry.data() as WorkoutOverride]));
}

const originalFields: WorkoutOverrideFields = {
  distanceMilesOverride: null,
  durationSecondsOverride: null,
  runTypeOverride: null,
};

function defaultOverride(uid: string, workoutId: string): WorkoutOverride {
  return {
    workoutId, userId: uid, ...originalFields,
    isExcluded: false, excludedAt: null, excludedReason: null, updatedAt: "",
  };
}

type ExclusionFields = Pick<WorkoutOverride, "isExcluded" | "excludedAt" | "excludedReason">;

function writeOverrideIntent(
  uid: string,
  workoutId: string,
  changes: Partial<WorkoutOverrideFields & ExclusionFields>,
): Promise<WorkoutOverride | null> {
  if (guardedWrites()) {
    return guardedDerived(uid,workoutId,"override",changes).then(patch => patch.override);
  }
  const ref = doc(db, overridePath(uid, workoutId));
  const defaults = defaultOverride(uid, workoutId);

  return runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    const existing = snap.exists() ? snap.data() as WorkoutOverride : null;
    const next: WorkoutOverride = {
      ...defaults, ...existing, ...changes, workoutId, userId: uid,
      updatedAt: new Date().toISOString(),
    };
    const hasExtraFields = Object.keys(next).some((field) => !Object.hasOwn(defaults, field));
    if (!next.isExcluded && !hasExtraFields &&
        next.distanceMilesOverride == null && next.durationSecondsOverride == null &&
        next.runTypeOverride == null) {
      if (existing) transaction.delete(ref);
      return null;
    }
    transaction.set(ref, next);
    return next;
  });
}

export function saveOverrideFields(
  uid: string,
  workoutId: string,
  changes: Partial<WorkoutOverrideFields>,
): Promise<WorkoutOverride | null> {
  return writeOverrideIntent(uid, workoutId, changes);
}

export function resetOverrideFields(uid: string, workoutId: string): Promise<WorkoutOverride | null> {
  return writeOverrideIntent(uid, workoutId, originalFields);
}

export async function excludeWorkout(
  uid: string,
  workoutId: string,
  reason?: string,
): Promise<WorkoutOverride> {
  const persisted = await writeOverrideIntent(uid, workoutId, {
    isExcluded: true, excludedAt: new Date().toISOString(), excludedReason: reason ?? null,
  });
  if (!persisted) throw new Error("Exclusion did not persist");
  return persisted;
}

export function restoreWorkout(uid: string, workoutId: string): Promise<WorkoutOverride | null> {
  return writeOverrideIntent(uid, workoutId, {
    isExcluded: false, excludedAt: null, excludedReason: null,
  });
}
