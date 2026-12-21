import { policyVersion } from "./routineOutdoor.server";
import type { KeyObject } from "node:crypto";
import { digest, exact, requireR1, type Context, type Policy, type Release, type Signed } from "./routineContracts.server";
import { keySetHash, verifyDeployment, type Keys } from "./routineDeployment.server";
import { verifySeal } from "./routineIssuer.server";
import { firstRoutineManualLimits } from "./routineManualAdmission.server";
import { routineStore } from "./routineStore.server";
import { routineFirestore } from "../../../tools/garmin-private-worker/routineFirestore.mts";
import { singleAttempt, type Transport } from "../../../tools/garmin-private-worker/routineTransport.mts";

export const ownerOrigin = "https://training-web-rho.vercel.app";
export const ownerProject = "malignant-metro";
export const ownerDatabase = "training-garmin-private";
export const ownerBucket = "malignant-metro-training-garmin-private";

// Installed by the release custodian independently of the signed deployment.
// No environment parsing or request-controlled key selection.
export type OwnerPins = Readonly<{
  root: KeyObject;
  releaseHash: string;
  ownerUid: string;
  webSha: string;
  generation: number;
  writerKey: KeyObject;
  claimVersion: string;
}>;
export type Participation = {
  releaseHash: string;
  ownerUid: string;
  generation: number;
  issuedMs: number;
  exclusiveThrough: number;
  clientsFenced: true;
  privilegedGuarded: true;
  legacyDrained: true;
};
export type OwnerRelease = {
  policy: Policy;
  deployment: Signed<Release>;
  keys: Keys;
  identify(): Release;
  now(): number;
  current(): boolean;
  writers(): Signed<Participation>;
  firestore: Transport;
};

export function ownerConfigHash(pins: OwnerPins) {
  return digest(["r1-owner-production/v2", policyVersion, ownerOrigin, pins.webSha, pins.ownerUid, ownerProject,
    "(default)", pins.generation, pins.claimVersion,
    pins.writerKey.export({ format: "der", type: "spki" }).toString("hex")]);
}

const issued = new WeakSet<object>();
export function requireOwnerAuthority(value: OwnerAuthority) {
  requireR1(issued.has(value) && value.context.enabled());
}

export function verifyOwnerRelease(pins: OwnerPins, ports: OwnerRelease) {
  const { policy: p, deployment, keys, now, current, identify, writers, firestore } = ports;
  requireR1(Object.isFrozen(pins) && pins.root.type === "public" && pins.root.equals(keys.root) &&
    pins.writerKey.type === "public" && pins.writerKey.asymmetricKeyType === "ed25519" &&
    Object.values(keys).every(k => !pins.writerKey.equals(k)) &&
    /^[a-f0-9]{40}$/.test(pins.webSha) && /^[\w-]{1,128}$/.test(pins.claimVersion) &&
    Number.isSafeInteger(pins.generation) && pins.generation > 0 &&
    [now,current,identify,writers,firestore].every(fn => typeof fn === "function"));
  const trust = Object.freeze({ releaseHash: pins.releaseHash, keysHash: keySetHash(keys), webOrigin: ownerOrigin });
  const store = routineStore(p, routineFirestore(p.ownerUid, ownerProject, p.database, firestore));
  const base = { policy: p, now, trust, store, enabled: () => current() === true };
  function exclusiveThrough() {
    const r = verifyDeployment(base, deployment, keys, identify());
    const w = verifySeal(writers(), "r1-owner-writers/v1", pins.writerKey);
    const t = now();
    requireR1(r.mode === "production" && r.project === ownerProject && r.configHash === ownerConfigHash(pins) &&
      r.service !== "r1-supervised" && r.revision.startsWith(r.service + "-") &&
      p.database === ownerDatabase && p.bucket === ownerBucket && p.ownerUid === pins.ownerUid &&
      [p.ownerUid,p.accountLineage,p.bindingRevision,p.namespace,p.epoch,p.target].every(s => /^[\w-]{1,128}$/.test(s)) &&
      p.epoch !== "fixture" && p.namespace !== "fixture" && p.epoch !== "gar-r1-03-completed-20261219" &&
      [p.opensAt,p.endsAt,p.cutoverMs,t].every(Number.isSafeInteger) && p.cutoverMs > 0 && p.cutoverMs <= t &&
      p.opensAt >= r.validFromMs && p.opensAt <= t && t < Math.min(p.endsAt,p.grantExpiry) &&
      p.endsAt - p.opensAt <= firstRoutineManualLimits.epochMs &&
      digest(p.limits) === digest(firstRoutineManualLimits));
    exact(w,"releaseHash ownerUid generation issuedMs exclusiveThrough clientsFenced privilegedGuarded legacyDrained");
    requireR1(w.releaseHash === pins.releaseHash && w.ownerUid === pins.ownerUid && w.generation === pins.generation &&
      w.clientsFenced === true && w.privilegedGuarded === true && w.legacyDrained === true &&
      [w.issuedMs,w.exclusiveThrough].every(Number.isSafeInteger) && w.issuedMs <= t &&
      w.issuedMs >= p.opensAt && t < w.exclusiveThrough && w.exclusiveThrough - w.issuedMs <= 30000);
    return Math.min(w.exclusiveThrough,p.endsAt,p.grantExpiry);
  }
  exclusiveThrough();
  const context: Context = Object.freeze({ ...base, eligibilityKeys:Object.freeze({dispatch:keys.dispatch,outdoor:keys.outdoor}), enabled() {
    try { return exclusiveThrough() > now(); } catch { return false; }
  } });
  const result = Object.freeze({ pins, context, exclusiveThrough, authority: Object.freeze({ keys, deployment, identify }) });
  issued.add(result);
  return result;
}
export type OwnerAuthority = ReturnType<typeof verifyOwnerRelease>;

// Production transport constructors take short-lived scope-specific token
// suppliers. The Web host must never be given the object-create supplier.
type Access = Parameters<typeof singleAttempt>[1];
export function ownerReadTransports(datastore: Access, read: Access) {
  requireR1(typeof datastore === "function" && typeof read === "function");
  return { firestore:singleAttempt("firestore.googleapis.com",datastore),
    objectRead:singleAttempt("storage.googleapis.com",read) };
}
