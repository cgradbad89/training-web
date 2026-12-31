import type { DocumentSnapshot } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import { garminDigest } from "./firestoreState";
import { requireR1 } from "./routineContracts.server";
import type { RunningAccess } from "./runningVo2Journal.server";

/** Provisioned by a separate authority. The journal can advance the seal
 * but cannot create a grant, change permissions or start a second pilot. */
export type RunningPins = Readonly<{
  projectId: string; databaseId: string; accountLineage: string; bindingRevision: string;
  generation: number; minimumRevision: number;
}>;
type Rights = { schedule: boolean; read: boolean; withdraw: boolean };
type Proof = Rights & {
  schema: "running-proof/v1"; scope: string; generation: number; revision: number; digest: string;
};

export function runningScope(db: object, a: RunningAccess, binding: string, permanent = false) {
  const label = (value: unknown) => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
  requireR1("projectId" in db && db.projectId === a.projectId && label(a.projectId) &&
    "databaseId" in db && db.databaseId === a.databaseId &&
    (label(a.databaseId) || (a.databaseId === "(default)" && /^demo-d18-[a-f0-9]{12}$/.test(a.projectId))) &&
    label(a.accountLineage) && label(a.bindingRevision) &&
    Number.isSafeInteger(a.generation) && a.generation > 0 && Number.isSafeInteger(a.minimumRevision) &&
    a.minimumRevision >= 0 && (permanent || a.minimumRevision <= 90));
  return garminDigest(["running-proof/v1", binding, a.projectId, a.databaseId, a.accountLineage, a.bindingRevision]);
}

export function runningStoreTime(snap: DocumentSnapshot) {
  return snap.readTime.toMillis();
}

export function verifyRunningProof(snapshot: DocumentSnapshot, role: keyof Rights,
  scope: string, a: RunningAccess, revision: number, digest: string) {
  const raw = snapshot.data();
  requireR1(raw && raw[role] === true && revision >= a.minimumRevision &&
    [raw.schedule, raw.read, raw.withdraw].every(value => typeof value === "boolean"));
  const proof: Proof = { schema: "running-proof/v1", scope, generation: a.generation, revision, digest,
    schedule: raw.schedule, read: raw.read, withdraw: raw.withdraw };
  requireR1(isDeepStrictEqual(proof, raw));
  return proof;
}
