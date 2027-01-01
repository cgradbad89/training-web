import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "@google-cloud/firestore";
import { requireR1 } from "./routineContracts.server";
import { garminDigest } from "./firestoreState";
import { day } from "./providerResponses";
import { syncLimits } from "./scheduledSync.server";
import { bindingOf, type RunningAccess, type RunningOutcome } from "./runningVo2Journal.server";
import { runningScope } from "./runningVo2Proof.server";

export type RunningDb = Pick<Firestore, "doc" | "runTransaction">;
export type LiveRole = "qualification" | "daily" | "read" | "withdraw";
export type Seal = Readonly<{ scope: string; generation: number; revision: number; digest: string }>;
type Witness = {
  projectId: string; databaseId: string;
  prior(scope: string): Promise<Seal>;
  verify(expected: Seal): Promise<void>;
  advance(before: Seal, after: Seal): Promise<void>;
};
export type RunningPermit = Readonly<{
  scope: string; role: LiveRole; generation: number;
  issuedAt: number; expiresAt: number; actualMicros: number; committedMicros: number;
  included: boolean; warned: boolean; storageBytes: number; quotaVerified: boolean;
  termsVerified: boolean; independentReview: boolean; leastPrivilege: boolean;
  readerDeployed: boolean; withdrawalTested: boolean; retentionApproved: boolean;
  acceptedReceipt: string | null; foregroundSeconds: number;
}>;
export type RunningLive = Readonly<{
  role: LiveRole; witness: Witness; qualificationDate: string;
  // Supplied by the release custodian. No owner claim, price or authority
  // can be read from request data, the private journal or the browser.
  permit(): RunningPermit | null;
  now(): number;
  review?(evidence: Readonly<{ receipt: string; date: string; observedAt: number;
    result: RunningOutcome["results"][number]["result"]; unit: "mL/kg/min" }>): void;
}>;

export function liveScope(db: RunningDb, a: RunningAccess, live: RunningLive) {
  const w = live.witness;
  requireR1((a.projectId === "malignant-metro" && a.databaseId === "training-garmin-private") ||
    (/^demo-d18-[a-f0-9]{12}$/.test(a.projectId) && a.databaseId === "(default)"));
  requireR1(day(live.qualificationDate) && live.qualificationDate <= a.firstDate &&
    /^[\w-]{1,128}$/.test(w.projectId) && /^[\w-]{1,128}$/.test(w.databaseId) &&
    (w.projectId !== a.projectId || w.databaseId !== a.databaseId));
  return garminDigest(["running/v2", runningScope(db, a, bindingOf(a), true),
    live.qualificationDate, w.projectId, w.databaseId]);
}

export function livePermit(live: RunningLive, scope: string, generation: number, receipt?: string) {
  const p = live.permit(), t = live.now();
  requireR1(["qualification", "daily", "read", "withdraw"].includes(live.role));
  requireR1(p && p.scope === scope && p.role === live.role && p.generation === generation &&
    [t, p.issuedAt, p.expiresAt, p.actualMicros, p.committedMicros, p.storageBytes]
      .every(n => Number.isSafeInteger(n) && n >= 0) &&
    p.issuedAt <= t && p.expiresAt > t && p.expiresAt - p.issuedAt <= 60_000 &&
    p.included === true && p.termsVerified === true && p.independentReview === true &&
    p.leastPrivilege === true && p.retentionApproved === true &&
    p.storageBytes + 65536 <= syncLimits.storageCeiling &&
    p.actualMicros + p.committedMicros < syncLimits.stop &&
    (p.actualMicros + p.committedMicros < syncLimits.warning || p.warned === true));
  if (p.role === "qualification" || p.role === "daily") requireR1(p.quotaVerified === true);
  if (p.role === "qualification") requireR1(p.acceptedReceipt === null && typeof live.review === "function");
  if (p.role === "read" || p.role === "daily") requireR1(p.foregroundSeconds === 60);
  if (p.role === "daily") requireR1(p.readerDeployed === true && p.withdrawalTested === true);
  if (p.role !== "qualification") requireR1(typeof p.acceptedReceipt === "string" &&
    /^[0-9a-f]{64}$/.test(p.acceptedReceipt) && (receipt === undefined || p.acceptedReceipt === receipt));
  return p;
}

/** A separate custody/restore domain is mandatory. Only a conditional
 * transition is allowed, never insert, reset, repair or copy from the head. */
export function runningWitness(db: Firestore, projectId: string, databaseId: string): Witness {
  requireR1("projectId" in db && db.projectId === projectId && db.databaseId === databaseId);
  const ref = (seal: Pick<Seal, "scope">) => {
    requireR1(/^[a-f0-9]{64}$/.test(seal.scope));
    return db.doc("runningWitness/" + seal.scope);
  };
  return Object.freeze({
    projectId, databaseId,
    async prior(scope: string) {
      const prior = (await ref({ scope }).get()).data();
      requireR1(prior && prior.scope === scope);
      return prior as Seal;
    },
    async verify(expected: Seal) {
      requireR1(isDeepStrictEqual((await ref(expected).get()).data(), expected));
    },
    async advance(before: Seal, after: Seal) {
      requireR1(before.scope === after.scope && before.generation === after.generation &&
        after.revision === before.revision + 1 && Number.isSafeInteger(after.revision));
      await db.runTransaction(async tx => {
        const target = ref(before);
        requireR1(isDeepStrictEqual((await tx.get(target)).data(), before));
        tx.set(target, after);
      }, { maxAttempts: 1 });
    },
  });
}
