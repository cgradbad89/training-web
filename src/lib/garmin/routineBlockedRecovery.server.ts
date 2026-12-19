import { createHash, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { routineEasternDay, type RoutineManualTicket } from "./routineManualAdmission.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import { readRoutineSlot, readRoutineTicket } from "./routinePrivateRows.server";
import { pendingFingerprint, readRoutinePendingHold, routineRelease } from "./routineOperationalHold.server";
import { routineTerminalProofDigest, routineTicketFingerprint, sameRoutineTicket,
  type VerifyRoutineTerminalEvidence, type RoutineTerminalSnapshot } from "./routineTerminalSettlement.server";

type Snapshot = Omit<RoutineTerminalSnapshot, "publication"> & Readonly<{ publication: RoutineTerminalSnapshot["publication"] | null }>;
const domain = "training-web/routine-blocked-recovery/v2";
const applyDomain = "training-web/routine-blocked-recovery-apply/v1";
const digest = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const hash = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const time = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

function signedRecoveryFields(envelope: unknown, key: KeyObject) {
  if (typeof envelope !== "string" || key.type !== "public" || key.asymmetricKeyType !== "ed25519") return;
  const match = /^([A-Za-z0-9_-]{1,2200})\.([A-Za-z0-9_-]{86})$/.exec(envelope);
  if (!match) return;
  const body = Buffer.from(match[1], "base64url"), signature = Buffer.from(match[2], "base64url");
  if (body.toString("base64url") !== match[1] || signature.toString("base64url") !== match[2] || !verify(null, body, key, signature)) return;
  try {
    const decoded: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (Array.isArray(decoded) && Buffer.from(JSON.stringify(decoded)).equals(body)) return decoded as unknown[];
  } catch { return; }
}

/** Detached review only. The trusted issuer must positively prove the exact
 * dispatch gate was sealed without ever granting dispatch, or that the exact
 * object generation is durably quarantined from visibility. Both dispositions
 * also require independently observed stopped writers. The output is a
 * proposed two-row CAS for separate restricted authorization. */
export function prepareRoutineBlockedRecovery({ ticket: input, ownerUid, accountLineage, executionTarget, envelope, key, now }:
  Readonly<{ ticket: unknown; ownerUid: string; accountLineage: string; executionTarget: string;
    envelope: unknown; key: KeyObject; now: number }>) {
  if (!time(now)) return;
  const decoded = signedRecoveryFields(envelope, key);
  if (decoded?.length !== 10) return;
  const [tag, disposition, fingerprint, pendingDigest, fence, target, versions, evidence, verifiedAt, expiresAt] = decoded;
  if (tag !== domain || (disposition !== "sealed-before-dispatch" && disposition !== "late-settlement-quarantined" &&
      disposition !== "accepted-active-quarantined") ||
      target !== executionTarget || !hash(pendingDigest) || !time(verifiedAt) || !time(expiresAt) || verifiedAt > now ||
      expiresAt <= now || expiresAt - verifiedAt > 60_000 || !Array.isArray(evidence) || evidence.length !== 5 ||
      !Array.isArray(versions) || versions.length !== 5) return;

  const ticket = Object.freeze({ ...readRoutineTicket(input, ownerUid) });
  const policyKey = (...parts: string[]) => digest("training-web-routine-manual-v1", ...parts);
  if (fingerprint !== routineTicketFingerprint(ticket) || fence !== ticket.fence || verifiedAt < ticket.cutoff ||
      ticket.ownerKey !== policyKey("owner-slot", ownerUid) ||
      ticket.claimKey !== policyKey("canonical-claim", ownerUid, accountLineage, ticket.activityId) ||
      routineEasternDay(ticket.cutoff - 1) !== ticket.day) return;

  const [guardRevision, activeRevision, commandRevision, claimRevision, publicationRevision] = versions as unknown[];
  const [stoppedRevision, stoppedDigest, boundaryRevision, boundaryDigest, objectWitnessDigest] = evidence as unknown[];
  const guardAt = firestoreRevisionInstant(guardRevision), activeAt = firestoreRevisionInstant(activeRevision);
  const reservedAt = firestoreRevisionInstant(commandRevision), stoppedAt = firestoreRevisionInstant(stoppedRevision);
  const boundaryAt = firestoreRevisionInstant(boundaryRevision), verified = millisecondInstant(verifiedAt), cutoff = millisecondInstant(ticket.cutoff);
  if (guardAt === undefined || activeAt === undefined || reservedAt === undefined || stoppedAt === undefined || boundaryAt === undefined ||
      !(guardAt < verified && activeAt < verified && reservedAt >= millisecondInstant(ticket.acceptedAt) && reservedAt < cutoff &&
      stoppedAt > reservedAt && stoppedAt < verified && boundaryAt < verified) ||
      commandRevision !== claimRevision || !hash(stoppedDigest) || !hash(boundaryDigest) || stoppedDigest === boundaryDigest) return;

  const needsPublication = disposition !== "sealed-before-dispatch";
  const lateClear = disposition === "late-settlement-quarantined";
  if (lateClear ? guardRevision !== activeRevision || guardAt < cutoff : activeRevision !== commandRevision || guardAt >= reservedAt) return;
  if (needsPublication) {
    const publishedAt = firestoreRevisionInstant(publicationRevision);
    if (publishedAt === undefined || !(publishedAt > reservedAt && publishedAt < cutoff && stoppedAt > publishedAt &&
        boundaryAt > stoppedAt && boundaryAt > guardAt) || !hash(objectWitnessDigest) ||
        boundaryDigest === objectWitnessDigest) return;
  } else if (!(boundaryAt > reservedAt && boundaryAt < cutoff && stoppedAt > boundaryAt) ||
      publicationRevision !== null || objectWitnessDigest !== null) return;

  const proofDigest = digest(domain, envelope);
  function matchesRevisions({ guard, active, command, claim, publication }: Snapshot) {
    return guard.revision === guardRevision && active.revision === activeRevision && command.revision === commandRevision &&
      claim.revision === claimRevision && (publication?.revision ?? null) === publicationRevision;
  }
  const attemptDigest = digest("training-web/routine-recovery-revisions/v1", fingerprint, versions);
  return Object.freeze({ ticket, needsPublication, expiresAt, proofDigest, attemptDigest, matchesRevisions,
    plan(snapshot: Snapshot, terminalEnvelope: unknown, verifyTerminalEvidence: VerifyRoutineTerminalEvidence, at: number, applyBefore = expiresAt) {
      const { guard, active, command, claim, publication } = snapshot;
      if (!time(at) || at < now || !time(applyBefore) || applyBefore > expiresAt || at >= applyBefore || !matchesRevisions(snapshot) ||
          !sameRoutineTicket(command.value, ticket) || !sameRoutineTicket(claim.value, ticket)) return;
      const slot = readRoutineSlot(active.value);
      if (slot.fence !== ticket.fence) return;

      let sequence: number;
      const witness = publication && verifyTerminalEvidence({ ticket, publication, envelope: terminalEnvelope,
        key, now: at, reservationCommittedAt: reservedAt });
      if (needsPublication && (!witness || witness.pendingDigest !== pendingDigest || witness.executionTarget !== target ||
          witness.objectWitnessDigest !== objectWitnessDigest)) return;
      if (lateClear) {
        const release = routineRelease(guard.value, ownerUid);
        if (!release || !publication || !witness || slot.active !== null || release.releaseBefore !== ticket.cutoff ||
            release.terminalFence !== fence || release.commandKey !== ticket.commandKey || release.dispatchId !== ticket.dispatchId ||
            release.pendingDigest !== pendingDigest || release.proofDigest !== routineTerminalProofDigest(witness, publication.revision)) return;
        sequence = release.sequence;
      } else {
        const hold = readRoutinePendingHold(guard.value, ownerUid);
        if (!hold || (!needsPublication && publication) || slot.active !== ticket.commandKey || hold.accountLineage !== accountLineage || hold.epoch !== ticket.epoch ||
            hold.executionTarget !== target || hold.commandKey !== ticket.commandKey || hold.claimKey !== ticket.claimKey ||
            hold.dispatchId !== ticket.dispatchId || hold.workoutStartMs !== ticket.workoutStartMs || millisecondInstant(hold.issuedAt) > guardAt ||
            ticket.acceptedAt < hold.issuedAt || hold.reserveBefore !== ticket.cutoff || hold.validUntil !== ticket.cutoff ||
            pendingFingerprint(hold) !== pendingDigest) return;
        sequence = hold.sequence;
      }

      return Object.freeze({ disposition, applyBefore,
        compares: Object.freeze({ guard: guard.revision, active: active.revision, command: command.revision,
          claim: claim.revision, publication: publication?.revision ?? null }),
        evidence: Object.freeze({ stoppedRevision, stoppedDigest, boundaryRevision, boundaryDigest, objectWitnessDigest }),
        // Both revisions must advance together while the old fence, receipts,
        // counters and any independently enforced quarantine are preserved.
        proposedWrites: Object.freeze({
          guard: Object.freeze({ state: "reconciled", ownerUid, sequence, pendingDigest, commandKey: ticket.commandKey,
            dispatchId: ticket.dispatchId, proofDigest, releaseBefore: applyBefore, terminalFence: ticket.fence }),
          active: Object.freeze({ fence: ticket.fence, active: null }),
        }),
      });
    },
  });
}

type ControlReceipt = Readonly<{ ticketDigest: string; fence: number; revision: string; digest: string }>;
type RecoveryObservation = Readonly<{
  pendingDigest: string;
  revisions: readonly [string, string, string, string, string | null];
  stopped: ControlReceipt & { state: "confirmed-stopped" };
  boundary: ControlReceipt & ({ state: "sealed-without-dispatch-grant" } |
    { state: "permanent-generation-exclusion"; settlement: "late" | "active"; objectWitnessDigest: string });
}>;

/** Independent signer with a positively witnessed control source. The source
 * must prove the stop and the gate seal or generation exclusion, with separate
 * authoritative receipts. No source, signing key or registration is supplied. */
export function createRoutineRecoveryWitnessIssuer({ ownerUid, accountLineage, executionTarget, signingKey, readObservation, now }: Readonly<{
  ownerUid: string; accountLineage: string; executionTarget: string; signingKey: KeyObject; now: () => number;
  readObservation: (ticket: RoutineManualTicket, signal: AbortSignal) => Promise<RecoveryObservation | undefined>;
}>) {
  if (signingKey.type !== "private" || signingKey.asymmetricKeyType !== "ed25519") throw Error("Recovery signer unavailable");
  const key = createPublicKey(signingKey);
  return async (input: unknown, caller: AbortSignal) => {
    try {
      const start = now();
      if (!time(start) || caller.aborted) return;
      const ticket = Object.freeze({ ...readRoutineTicket(input, ownerUid) });
      const fingerprint = routineTicketFingerprint(ticket);
      const signal = AbortSignal.any([caller, AbortSignal.timeout(5000)]);
      let cancel: () => void = () => {};
      const aborted = new Promise<undefined>(resolve => {
        const done = () => resolve(undefined);
        signal.addEventListener("abort", done, { once: true });
        cancel = () => signal.removeEventListener("abort", done);
      });
      let observation: RecoveryObservation | undefined;
      try {
        if (signal.aborted) return;
        observation = await Promise.race([readObservation(ticket, signal), aborted]);
      } finally { cancel(); }
      const at = now();
      if (!observation || signal.aborted || !time(at) || at < start || at >= start + 5000) return;
      const { stopped, boundary, revisions, pendingDigest } = observation;
      if (stopped.state !== "confirmed-stopped" || ![stopped, boundary].every(control =>
        control.ticketDigest === fingerprint && control.fence === ticket.fence)) return;
      let disposition: string, objectWitnessDigest: string | null;
      if (boundary.state === "sealed-without-dispatch-grant") {
        disposition = "sealed-before-dispatch";
        objectWitnessDigest = null;
      } else if (boundary.state === "permanent-generation-exclusion" && (boundary.settlement === "late" || boundary.settlement === "active")) {
        disposition = boundary.settlement === "late" ? "late-settlement-quarantined" : "accepted-active-quarantined";
        objectWitnessDigest = boundary.objectWitnessDigest;
      } else return;
      const body = Buffer.from(JSON.stringify([domain, disposition, fingerprint, pendingDigest, ticket.fence, executionTarget, revisions,
        [stopped.revision, stopped.digest, boundary.revision, boundary.digest, objectWitnessDigest], at, at + 30_000]));
      const envelope = body.toString("base64url") + "." + sign(null, body, signingKey).toString("base64url");
      if (prepareRoutineBlockedRecovery({ ticket, ownerUid, accountLineage, executionTarget, envelope, key, now: at })) return envelope;
    } catch { return; }
  };
}

export function verifyRoutineRecoveryApply(envelope: unknown, key: KeyObject, witnessKey: KeyObject,
  expectedProof: string, proofExpiresAt: number, now: number) {
  if (key.equals(witnessKey)) return;
  const fields = signedRecoveryFields(envelope, key);
  if (fields?.length !== 4) return;
  const [tag, proof, issuedAt, expiresAt] = fields;
  if (tag !== applyDomain || proof !== expectedProof || !time(issuedAt) || !time(expiresAt) ||
      issuedAt > now || now >= expiresAt || expiresAt > proofExpiresAt || expiresAt - issuedAt > 60_000) return;
  return { expiresAt, permitDigest: digest(applyDomain, envelope) };
}
