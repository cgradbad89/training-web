import { createHash, verify, type KeyObject } from "node:crypto";
import { firstRoutineManualLimits, type RoutineManualTicket } from "./routineManualAdmission.server";
import type { RoutinePublicationWitness } from "./routineManualComposition.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";

type Row = Readonly<{ revision: string; value: unknown }>;
type Snapshot = Readonly<{ guard: Row; active: Row; command: Row; claim: Row; publication: Row }>;
type PendingIdentity = Readonly<{
  ownerUid: string; sequence: number; accountLineage: string; epoch: string; commandKey: string; claimKey: string;
  dispatchId: string; executionTarget: string; workoutStartMs: number; issuedAt: number; reserveBefore: number; validUntil: number;
}>;
export type RoutineTerminalPublication = RoutinePublicationWitness & Readonly<{ pendingDigest: string; objectWitnessDigest: string }>;
type Change = Readonly<{
  compares: Readonly<Record<keyof Snapshot, string>>;
  writes: Readonly<{
    guard: Readonly<{ state: "reconciled"; ownerUid: string; sequence: number; pendingDigest: string;
      commandKey: string; dispatchId: string; proofDigest: string; releaseBefore: number; terminalFence: number }>;
    active: Readonly<{ fence: number; active: null }>;
  }>;
}>;

const digest = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const label = /^[A-Za-z0-9_-]{1,128}$/;
const hash = /^[a-f0-9]{64}$/;
const nonce = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const revision = /^[A-Za-z0-9:._-]{1,128}$/;
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
const string = (v: unknown, p: RegExp): v is string => typeof v === "string" && p.test(v);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
function finalizedIn(value: unknown, start: bigint, end: bigint, strictStart: boolean) {
  const match = typeof value === "string" && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) return false;
  const seconds = Date.parse(match[1] + "Z");
  if (!Number.isSafeInteger(seconds) || new Date(seconds).toISOString().slice(0, 19) !== match[1]) return false;
  const finalized = millisecondInstant(seconds) + BigInt((match[2] ?? "").padEnd(9, "0"));
  return (strictStart ? finalized > start : finalized >= start) && finalized <= end;
}
const exact = (v: unknown, fields: readonly string[]): v is Record<string, unknown> => !!v && typeof v === "object" &&
  Object.getPrototypeOf(v) === Object.prototype && Reflect.ownKeys(v).length === fields.length && fields.every(k => {
    const d = Object.getOwnPropertyDescriptor(v, k);
    return !!d && Object.hasOwn(d, "value");
  });
function easternDay(instant: number): string | undefined {
  if (!Number.isFinite(new Date(instant).getTime())) return;
  const parts = eastern.formatToParts(instant);
  const day = ["year", "month", "day"].map(type => parts.find(p => p.type === type)?.value).join("-");
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : undefined;
}

const attemptFields = ["ownerUid", "requestId", "dispatchId", "activityId", "workoutStartMs", "epoch", "day", "epochKey",
  "dayKey", "ownerKey", "commandKey", "claimKey", "acceptedAt", "cutoff", "fence", "maxRequests", "maxBytes"] as const;
const pendingFields = ["ownerUid", "sequence", "accountLineage", "epoch", "commandKey", "claimKey", "dispatchId",
  "executionTarget", "workoutStartMs", "issuedAt", "reserveBefore", "validUntil"] as const;
const proofFields = ["state", "executionTarget", "epoch", "commandKey", "claimKey", "fence", "acceptedAt",
  "pendingDigest", "objectWitnessDigest"] as const;

export type RoutineTerminalSnapshot = Snapshot;

export function routineTicketFingerprint(ticket: RoutineManualTicket) {
  return digest("training-web/routine-ticket/v1", ...attemptFields.map(key => ticket[key]));
}

export function routineTerminalProofDigest(witness: RoutineTerminalPublication, publicationRevision: string) {
  return digest("training-web/routine-normal-terminal/v1", witness.pendingDigest, witness.acceptedAt,
    witness.objectWitnessDigest, witness.fence, publicationRevision);
}

/** The issuer independently reads the exact publication and generation bytes,
 * and confirms terminal acceptance and stopped execution for this ticket. */
export type ReadRoutineTerminalEvidence = (request: Readonly<{ ticket: RoutineManualTicket;
  publicationRevision: string; deadline: number }>, signal: AbortSignal) => Promise<unknown>;

export type VerifyRoutineTerminalEvidence = (input: Readonly<{
  ticket: RoutineManualTicket; publication: Row; envelope: unknown; key: KeyObject; now: number; reservationCommittedAt?: bigint;
}>) => RoutineTerminalPublication | undefined;

export function createRoutineTerminalVerifier(matchesObject: (ticket: RoutineManualTicket, bucket: unknown, object: unknown,
  generation: string) => boolean): VerifyRoutineTerminalEvidence {
  return ({ ticket, publication, envelope, key, now, reservationCommittedAt }) => {
    try {
      const w = publication.value;
      if (!exact(w, proofFields) || w.state !== "accepted" || !string(w.executionTarget, label) ||
          w.epoch !== ticket.epoch || w.commandKey !== ticket.commandKey || w.claimKey !== ticket.claimKey || w.fence !== ticket.fence ||
          !string(w.pendingDigest, hash) || !string(w.objectWitnessDigest, hash) || !positive(w.acceptedAt) ||
          !positive(ticket.acceptedAt) || !positive(now) ||
          w.acceptedAt >= ticket.cutoff || w.acceptedAt > now || typeof envelope !== "string") return;
      const earliest = reservationCommittedAt ?? millisecondInstant(ticket.acceptedAt);
      const accepted = millisecondInstant(w.acceptedAt);
      const receiptTime = firestoreRevisionInstant(publication.revision);
      if (earliest < millisecondInstant(ticket.acceptedAt) || accepted < earliest || receiptTime === undefined ||
          receiptTime < accepted || receiptTime >= millisecondInstant(ticket.cutoff) || receiptTime > millisecondInstant(now)) return;
      const m = /^([A-Za-z0-9_-]{1,1800})\.([A-Za-z0-9_-]{86})$/.exec(envelope);
      if (!m) return;
      const body = Buffer.from(m[1], "base64url"), signature = Buffer.from(m[2], "base64url");
      if (body.toString("base64url") !== m[1] || signature.toString("base64url") !== m[2] || !verify(null, body, key, signature)) return;
      const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      if (!Array.isArray(raw) || raw.length !== 13 || !Buffer.from(JSON.stringify(raw)).equals(body)) return;
      const [tag, ticketDigest, revision, target, hold, acceptedAt, bucket, object, generation, sha256, finalizedAt, issuedAt, expiresAt] = raw;
      if (tag !== "training-web/routine-terminal-object/v1" || ticketDigest !== routineTicketFingerprint(ticket) ||
          revision !== publication.revision || target !== w.executionTarget || hold !== w.pendingDigest || acceptedAt !== w.acceptedAt ||
          !string(generation, /^[1-9][0-9]{0,29}$/) || !matchesObject(ticket, bucket, object, generation) || !string(sha256, hash) ||
          !finalizedIn(finalizedAt, earliest, accepted, reservationCommittedAt !== undefined) || !positive(issuedAt) || !positive(expiresAt) ||
          issuedAt < w.acceptedAt || issuedAt > now || now >= expiresAt || expiresAt - issuedAt > 30_000 ||
          w.objectWitnessDigest !== digest("training-web/routine-object/v1", bucket, object, generation, sha256, finalizedAt)) return;
      return w as RoutineTerminalPublication;
    } catch { return; }
  };
}

export function sameRoutineTicket(value: unknown, ticket: RoutineManualTicket) {
  return exact(value, attemptFields) && attemptFields.every(k => value[k] === ticket[k]);
}

type Evidence = Readonly<{ expected: RoutineManualTicket; snapshot: Snapshot; verifiedObjectWitnessDigest: string; now: number }>;
function verifiedTerminalState({ expected, snapshot, verifiedObjectWitnessDigest, now }: Evidence) {
  const names = ["guard", "active", "command", "claim", "publication"] as const;
  if (!positive(now) || !string(verifiedObjectWitnessDigest, hash) || !exact(expected, attemptFields) || !exact(snapshot, names) || !names.every(k =>
    exact(snapshot[k], ["revision", "value"]) && string(snapshot[k].revision, revision))) return;
  const { guard, active, command, claim, publication } = snapshot;
  const p = guard.value, a = active.value, w = publication.value, cmd = command.value, dupe = claim.value;
  if (!exact(p, ["state", ...pendingFields]) || p.state !== "pending" || !exact(a, ["active", "fence"]) ||
      !exact(w, proofFields) || w.state !== "accepted" || !sameRoutineTicket(cmd, expected) || !sameRoutineTicket(dupe, expected)) return;
  const hold = p as unknown as PendingIdentity;
  const witness = w as unknown as RoutineTerminalPublication;
  const { ownerUid, sequence, accountLineage, epoch, commandKey, claimKey, dispatchId, executionTarget,
    workoutStartMs, issuedAt, reserveBefore, validUntil } = hold;
  if (![ownerUid, accountLineage, epoch, executionTarget].every(v => string(v, label)) ||
      !string(commandKey, hash) || !string(claimKey, hash) || !string(dispatchId, nonce) || !string(expected.requestId, nonce) ||
      !string(expected.activityId, /^[1-9][0-9]{0,18}$/) || expected.activityId.length === 19 && expected.activityId > "9223372036854775807" ||
      !positive(sequence) || !positive(workoutStartMs) || workoutStartMs !== expected.workoutStartMs ||
      !positive(issuedAt) || workoutStartMs > issuedAt || !positive(reserveBefore) || !positive(validUntil) ||
      issuedAt >= reserveBefore || reserveBefore - issuedAt > 30_000 || reserveBefore > validUntil ||
      validUntil - reserveBefore > 30_000 || !positive(expected.acceptedAt) || !positive(expected.cutoff) ||
      !positive(expected.fence) || expected.requestId === dispatchId || !positive(expected.maxRequests) ||
      expected.maxRequests > firstRoutineManualLimits.requestsPerImport || !positive(expected.maxBytes) ||
      expected.maxBytes > firstRoutineManualLimits.bytesPerImport || expected.acceptedAt < issuedAt || expected.cutoff <= expected.acceptedAt ||
      expected.cutoff > validUntil || !positive(witness.acceptedAt) || now < witness.acceptedAt ||
      witness.acceptedAt < expected.acceptedAt || witness.acceptedAt >= Math.min(reserveBefore, expected.cutoff)) return;
  const day = easternDay(expected.acceptedAt);
  if (!day || expected.day !== day || easternDay(expected.cutoff - 1) !== day) return;
  const derive = (...v: string[]) => digest("training-web-routine-manual-v1", ...v);
  if (ownerUid !== expected.ownerUid || epoch !== expected.epoch || dispatchId !== expected.dispatchId ||
      commandKey !== expected.commandKey || claimKey !== expected.claimKey || a.active !== commandKey || a.fence !== expected.fence ||
      commandKey !== derive("command", ownerUid, expected.requestId) ||
      claimKey !== derive("canonical-claim", ownerUid, accountLineage, expected.activityId) ||
      expected.ownerKey !== derive("owner-slot", ownerUid) || expected.epochKey !== derive("epoch", ownerUid, epoch) ||
      expected.dayKey !== derive("date", ownerUid, day) ||
      witness.executionTarget !== executionTarget || witness.epoch !== epoch || witness.commandKey !== commandKey ||
      witness.claimKey !== claimKey || witness.fence !== expected.fence || witness.objectWitnessDigest !== verifiedObjectWitnessDigest) return;
  const pendingDigest = digest("training-web/routine-pending-hold/v1", ...pendingFields.map(key => hold[key]));
  if (witness.pendingDigest !== pendingDigest) return;
  const proofDigest = routineTerminalProofDigest(witness, publication.revision);
  const releaseBefore = Math.min(reserveBefore, expected.cutoff);
  return { day, validUntil, releaseBefore, ownerUid, sequence, pendingDigest, commandKey, dispatchId, proofDigest };
}

/** Plans only the two terminal writes, against one serializable snapshot. */
export function planRoutineTerminalSettlement(evidence: Evidence): Change | undefined {
  const terminal = verifiedTerminalState(evidence);
  const { now } = evidence;
  if (!terminal || now >= terminal.releaseBefore || easternDay(now) !== terminal.day) return;
  const { expected, snapshot: { guard, active, command, claim, publication } } = evidence;
  const { ownerUid, sequence, pendingDigest, commandKey, dispatchId, proofDigest, releaseBefore } = terminal;
  return Object.freeze({
    compares: Object.freeze({ guard: guard.revision, active: active.revision, command: command.revision,
      claim: claim.revision, publication: publication.revision }),
    writes: Object.freeze({
      guard: Object.freeze({ state: "reconciled", ownerUid, sequence, pendingDigest, commandKey, dispatchId, proofDigest,
        releaseBefore, terminalFence: expected.fence }),
      active: Object.freeze({ fence: expected.fence, active: null }),
    }),
  });
}

/** Read-only reconciliation evidence for a stopped attempt with a still-active fence. */
export function inspectRoutineActiveFence(evidence: Evidence) {
  const terminal = verifiedTerminalState(evidence);
  const { snapshot, now, expected } = evidence;
  const published = firestoreRevisionInstant(snapshot.publication.revision);
  if (!terminal || now < terminal.validUntil || published === undefined || published >= millisecondInstant(terminal.releaseBefore)) return;
  return Object.freeze({ fence: expected.fence, guardRevision: snapshot.guard.revision, activeRevision: snapshot.active.revision,
    commandRevision: snapshot.command.revision, claimRevision: snapshot.claim.revision,
    publicationRevision: snapshot.publication.revision, proofDigest: terminal.proofDigest });
}
