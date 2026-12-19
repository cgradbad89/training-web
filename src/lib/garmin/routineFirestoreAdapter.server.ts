import { createHash, type KeyObject } from "node:crypto";
import type { RoutinePrivateDocuments } from "./routineManualPersistence.server";
import { readRoutineCounters, readRoutineDailyCount, readRoutineSlot } from "./routinePrivateRows.server";
import { firstRoutineManualLimits, nextRoutineCharges, routineEasternDay, type RoutineManualPolicy, type RoutineManualTicket } from "./routineManualAdmission.server";
import { prepareRoutineBlockedRecovery, verifyRoutineRecoveryApply } from "./routineBlockedRecovery.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import { consumeRoutineNoDispatch, isRoutineGuardTransition, pendingFingerprint, routineRelease, type RoutineNoDispatchAuthority, type RoutineOperationalHoldStore,
  type RoutinePendingHold } from "./routineOperationalHold.server";
import { inspectRoutineActiveFence, planRoutineTerminalSettlement, sameRoutineTicket,
  type ReadRoutineTerminalEvidence, type VerifyRoutineTerminalEvidence } from "./routineTerminalSettlement.server";

const cap = 24 * 1024;
const transactionMs = 5000;
const failure = () => Error("Routine Firestore transaction unavailable");
const digest = /^[a-f0-9]{64}$/;
const writeKinds = ["commands", "claims", "active", "days", "epochs"] as const;
type Mode = "reserve" | "read-only" | "acquire" | "guard" | "recover" | "terminal" | "replay" | "inspect" | "recovery-apply";
type Run = RoutinePrivateDocuments["runOnce"];
type Tx = Parameters<Parameters<Run>[1]>[0];
type PrivateRow = NonNullable<Awaited<ReturnType<Tx["get"]>>>;
const readLimit: Record<Mode, number> = { "read-only": 4, reserve: 6, acquire: 6, guard: 1, recover: 2, terminal: 5, replay: 4, inspect: 5, "recovery-apply": 5 };
const writeCount: Record<Mode, number> = { "read-only": 0, reserve: 5, acquire: 1, guard: 1, recover: 1, terminal: 2, replay: 1, inspect: 0, "recovery-apply": 2 };
const evidenceRow = ({ version, value }: PrivateRow) => ({ revision: version, value });

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw failure();
  return value as Record<string, unknown>;
}

function version(value: unknown): value is string {
  return firestoreRevisionInstant(value) !== undefined;
}

function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stall = () => reject(failure());
    if (signal.aborted) stall();
    else signal.addEventListener("abort", stall, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stall));
  });
}

async function readJson(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw failure();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0;
  let incoming = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await bounded(reader.read(), signal);
      signal.throwIfAborted();
      if (chunk.done) break;
      if ((size += chunk.value.byteLength) > cap) throw failure();
      incoming += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(incoming + decoder.decode()) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export type RoutineFirestorePorts = Readonly<{
  ownerUid: string;
  token: (signal: AbortSignal) => Promise<string>;
  request: typeof fetch;
  now?: () => number;
  limits?: NonNullable<RoutineManualPolicy["limits"]>;
}>;

/** Protocol engine for statically bound wrappers. No endpoint, credentials,
 * registration, listing, retries or ambient fetch are supplied by the engine. */
export function createRoutineFirestoreAdapter({ ownerUid, token, request, now = Date.now, limits: inputLimits = firstRoutineManualLimits }: RoutineFirestorePorts,
  { base, endpoint, verifyTerminalEvidence }: Readonly<{ base: string; endpoint: string; verifyTerminalEvidence: VerifyRoutineTerminalEvidence }>) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(ownerUid)) throw failure();
  const limits = Object.freeze({ ...inputLimits });
  const derive = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  const policyKey = (...parts: string[]) => derive(["training-web-routine-manual-v1", ...parts]);
  const ownerHash = derive(["routine-manual-owner-v1", ownerUid]);
  const prefix = base + "/garminPrivateRoutineOwners/" + ownerHash + "/";
  const guard = prefix + "authority/operationalGuard";
  const ownerKey = policyKey("owner-slot", ownerUid);
  const active = prefix + "active/" + ownerKey;

  function kind(name: string) {
    if (name === guard) return "authority";
    if (!name.startsWith(prefix)) throw failure();
    const [collection, id, more] = name.slice(prefix.length).split("/");
    if (more !== undefined || !digest.test(id ?? "") || (collection === "active" && name !== active)) throw failure();
    if (collection === "publications") return collection;
    const match = writeKinds.find(k => collection === k);
    if (!match) throw failure();
    return match;
  }

  async function transact<T>({ signal: caller, commitBefore, mode }: { signal: AbortSignal; commitBefore: number; mode: Mode },
    run: (tx: Tx, signal: AbortSignal) => Promise<T>): Promise<T> {
    const start = now();
    if (!Number.isSafeInteger(start) || start <= 0 || !Number.isSafeInteger(commitBefore) || commitBefore <= start ||
        caller.aborted) throw failure();
    const signal = AbortSignal.any([caller, AbortSignal.timeout(Math.min(transactionMs, commitBefore - start))]);
    let last = start;
    function open() {
      const at = now();
      if (!Number.isSafeInteger(at) || at < last || at >= commitBefore || signal.aborted) throw failure();
      last = at;
    }
    let commitDispatched = false;
    const recoveryApply = mode === "recovery-apply";
    const rest = async (action: "beginTransaction" | "batchGet" | "commit" | "rollback", body: object) => {
      open();
      const json = JSON.stringify(body);
      if (Buffer.byteLength(json) > cap) throw failure();
      const auth = await bounded(token(signal), signal);
      if (typeof auth !== "string" || auth.length > 8192 || !/^[A-Za-z0-9._~-]+$/.test(auth)) throw failure();
      open(); // immediately before the physical REST dispatch, after credentials
      if (action === "commit") {
        if (commitDispatched) throw failure();
        commitDispatched = true;
      }
      const url = endpoint + action;
      const response = await bounded(request(url, {
        method: "POST", redirect: "error", cache: "no-store", signal,
        headers: { authorization: "Bearer " + auth, "content-type": "application/json" }, body: json,
      }), signal);
      if (response.status !== 200 || response.redirected || (response.url && response.url !== url) ||
          !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
        void response.body?.cancel().catch(() => {});
        throw failure();
      }
      const value = await readJson(response, signal);
      open();
      return value;
    };

    const readOnly = mode === "read-only" || mode === "inspect";
    const begun = record(await rest("beginTransaction", { options: readOnly ? { readOnly: {} } : { readWrite: {} } }));
    const transaction = begun.transaction;
    if (typeof transaction !== "string" || !/^[A-Za-z0-9+/]{1,1024}={0,2}$/.test(transaction)) throw failure();
    const reads = new Map<string, string | null>();
    let finishCalled = false;
    let finished = false;
    let busy = false;
    let poisoned = false;
    try {
      const result = await run({
        async get(name) {
          if (poisoned || busy || finishCalled) { poisoned = true; throw failure(); }
          busy = true;
          try {
            const collection = kind(name);
            if ((reads.size === 0 && name !== guard) || reads.has(name) || reads.size >= readLimit[mode] ||
              (collection === "publications" && mode !== "terminal" && mode !== "replay" && mode !== "inspect" && !recoveryApply) ||
              ((collection === "epochs" || collection === "days") && mode !== "reserve" && mode !== "acquire")) throw failure();
            const response = await rest("batchGet", { documents: [name], transaction });
            if (!Array.isArray(response) || response.length !== 1) throw failure();
            const row = record(response[0]);
            if (row.missing === name && row.found === undefined) {
              reads.set(name, null);
              return null;
            }
            const doc = record(row.found);
            const fields = record(doc.fields);
            const payload = record(fields.payload);
            if (row.missing !== undefined || doc.name !== name || !version(doc.updateTime) ||
                Object.keys(fields).length !== 1 || Object.keys(payload).length !== 1 || typeof payload.stringValue !== "string") throw failure();
            const value = JSON.parse(payload.stringValue) as unknown;
            reads.set(name, doc.updateTime);
            return { name, version: doc.updateTime, value };
          } catch (error) { poisoned = true; throw error; }
          finally { busy = false; }
        },
        async finish(writes) {
          if (poisoned || busy || finishCalled) { poisoned = true; throw failure(); }
          finishCalled = true;
          if (writes.length === 0) { finished = true; return; }
          if (writes.length !== writeCount[mode] || reads.size !== readLimit[mode] || !reads.get(guard)) throw failure();
          if ((mode === "terminal" || mode === "replay") && [...reads.values()].some(v => v === null)) throw failure();
          const kinds = new Set<string>();
          const checked = writes.map(({ name, expectedVersion, value }) => {
            const collection = kind(name);
            if (kinds.has(collection) || !reads.has(name) || reads.get(name) !== expectedVersion ||
                (mode === "reserve" && (collection === "authority" || collection === "publications" ||
                  ((collection === "commands" || collection === "claims") && expectedVersion !== null))) ||
                (mode !== "reserve" && (expectedVersion === null || (name !== guard && !((mode === "terminal" || recoveryApply) && name === active))))) throw failure();
            kinds.add(collection);
            return { update: { name, fields: { payload: { stringValue: JSON.stringify(record(value)) } } },
              currentDocument: expectedVersion === null ? { exists: false } : { updateTime: expectedVersion } };
          });
          // The transaction supplies serializable read preconditions including the
          // guard. Explicit write preconditions also fence each exact changed row.
          const result = record(await rest("commit", { transaction, writes: checked }));
          const committed = firestoreRevisionInstant(result.commitTime);
          if (committed === undefined || committed >= millisecondInstant(commitBefore) ||
              (recoveryApply && [...reads.values()].some(revision => revision !== null && committed <= firestoreRevisionInstant(revision)!)) ||
              !Array.isArray(result.writeResults) || result.writeResults.length !== writes.length ||
              !result.writeResults.every(value => record(value).updateTime === result.commitTime)) throw failure();
          finished = true;
        },
      }, signal);
      open();
      if (poisoned || busy || !finished) throw failure();
      return result;
    } finally {
      // Rollback only a transaction that never sent a Commit. Cloud expiry is
      // the fallback if the read-only cleanup cannot dispatch before cutoff.
      if (!commitDispatched && !busy) {
        try { await rest("rollback", { transaction }); } catch { /* no data changed */ }
      }
    }
  }

  async function canAcquire(tx: Tx, previous: PrivateRow, next: RoutinePendingHold) {
    const prior = routineRelease(previous.value, ownerUid);
    const revised = firestoreRevisionInstant(previous.version)!;
    if (prior && (revised >= millisecondInstant(prior.releaseBefore) || revised > millisecondInstant(now()))) return false;
    // This snapshot can only refuse. The following reservation still rechecks
    // the exact receipts, slot and all charges before any admission/dispatch.
    if (await tx.get(prefix + "commands/" + next.commandKey) || await tx.get(prefix + "claims/" + next.claimKey)) return false;
    const day = await tx.get(prefix + "days/" + policyKey("date", ownerUid, routineEasternDay(next.issuedAt)));
    const count = day ? readRoutineDailyCount(day.value) : 0;
    if (count >= limits.perEasternDay) return false;
    const epoch = await tx.get(prefix + "epochs/" + policyKey("epoch", ownerUid, next.epoch));
    if (!nextRoutineCharges(epoch ? readRoutineCounters(epoch.value) : { imports: 0, requests: 0, bytes: 0 }, count, limits)) return false;
    const row = await tx.get(active);
    const slot = row && readRoutineSlot(row.value);
    if (slot && (slot.active !== null || slot.fence === Number.MAX_SAFE_INTEGER)) return false;
    // A cold process can consume the durable terminal clear only when the exact
    // vacant fence and guard share the same pre-cutoff transaction revision.
    return prior?.terminalFence === undefined || (!!row && row.version === previous.version && slot?.fence === prior.terminalFence);
  }

  const holdStore: RoutineOperationalHoldStore = {
    async read(uid, signal, before) {
      if (uid !== ownerUid) throw failure();
      return transact({ signal, commitBefore: before, mode: "read-only" }, async tx => {
        const row = await tx.get(guard);
        await tx.finish([]);
        return row && evidenceRow(row);
      });
    },
    async compareAndSet(uid, expectedRevision, next, before, signal) {
      if (uid !== ownerUid || !version(expectedRevision)) throw failure();
      const mode = next.state === "pending" ? "acquire" : "recover";
      return transact({ signal, commitBefore: before, mode }, async tx => {
        const row = await tx.get(guard);
        let matched = !!row && row.version === expectedRevision && isRoutineGuardTransition(row.value, next, uid, before);
        if (matched && row && next.state === "pending") matched = await canAcquire(tx, row, next);
        if (matched && mode === "recover") {
          // Recovery of a stopped hold must leave any outstanding reservation
          // held until the independent exact active-fence recovery is complete.
          const slot = await tx.get(active);
          if (slot) matched = readRoutineSlot(slot.value).active === null;
        }
        await tx.finish(matched ? [{ name: guard, expectedVersion: expectedRevision, value: next }] : []);
        return matched;
      });
    },
  };

  async function readAttemptReceipts(tx: Tx, ticket: RoutineManualTicket) {
    if (ticket.ownerUid !== ownerUid || ticket.ownerKey !== ownerKey || !digest.test(ticket.commandKey) || !digest.test(ticket.claimKey)) throw failure();
    const command = await tx.get(prefix + "commands/" + ticket.commandKey);
    const claim = await tx.get(prefix + "claims/" + ticket.claimKey);
    const publication = await tx.get(prefix + "publications/" + ticket.commandKey);
    if (command && claim && sameRoutineTicket(command.value, ticket) && sameRoutineTicket(claim.value, ticket)) {
      return { command: evidenceRow(command), claim: evidenceRow(claim), publication: publication && evidenceRow(publication) };
    }
  }

  type Evidence = { key: KeyObject; read: ReadRoutineTerminalEvidence };
  type RecoveryEvidence = Evidence & { accountLineage: string; executionTarget: string };
  type PreparedRecovery = NonNullable<ReturnType<typeof prepareRoutineBlockedRecovery>>;
  type RecoveryPlan = NonNullable<ReturnType<PreparedRecovery["plan"]>>;
  type RecoveryPrivilege = Readonly<{
    independentApprovalKey: KeyObject;
    /** Trusted injected barrier: recheck exact stopped/quarantine controls and
     * atomically consume the attempt across restarts before any Commit. The
     * controls must stay effective through the application deadline. */
    confirmAndConsume: (scope: Readonly<{ attemptDigest: string; permitDigest: string; before: number;
      disposition: RecoveryPlan["disposition"]; evidence: RecoveryPlan["evidence"] }>, signal: AbortSignal) => Promise<boolean>;
  }>;
  function readObjectEvidence(ticket: RoutineManualTicket, publicationRevision: string, deadline: number,
    signal: AbortSignal, evidence: Evidence) {
    signal.throwIfAborted();
    if (now() >= deadline) throw failure();
    return bounded(evidence.read({ ticket, publicationRevision, deadline }, signal), signal);
  }
  async function verifyPublication(ticket: RoutineManualTicket, publication: ReturnType<typeof evidenceRow>, deadline: number,
    signal: AbortSignal, evidence: Evidence) {
    const issued = await readObjectEvidence(ticket, publication.revision, deadline, signal, evidence);
    const observed = now();
    if (signal.aborted || observed >= deadline || !Number.isSafeInteger(observed)) throw failure();
    return verifyTerminalEvidence({ ticket, publication, envelope: issued, key: evidence.key, now: observed });
  }

  async function readAttemptSnapshot(tx: Tx, ticket: RoutineManualTicket) {
    const current = await tx.get(guard);
    const slot = await tx.get(active);
    const receipts = await readAttemptReceipts(tx, ticket);
    return current && slot && receipts && { guard: evidenceRow(current), active: evidenceRow(slot), ...receipts };
  }

  async function readTerminalSnapshot(tx: Tx, ticket: RoutineManualTicket) {
    const snapshot = await readAttemptSnapshot(tx, ticket);
    return snapshot?.publication ? { ...snapshot, publication: snapshot.publication } : undefined;
  }

  async function reviewRecovery(tx: Tx, prepared: PreparedRecovery, before: number, signal: AbortSignal,
    evidence: RecoveryEvidence, applyBefore?: number) {
    const snapshot = await readAttemptSnapshot(tx, prepared.ticket);
    if (!snapshot || !prepared.matchesRevisions(snapshot)) return;
    const terminal = prepared.needsPublication && snapshot.publication
      ? await readObjectEvidence(prepared.ticket, snapshot.publication.revision, before, signal, evidence)
      : undefined;
    return prepared.plan(snapshot, terminal, verifyTerminalEvidence, now(), applyBefore);
  }

  return Object.freeze({
    runOnce<T>(options: Parameters<Run>[0], run: (tx: Tx) => Promise<T>) {
      if (options.mode !== "reserve" && options.mode !== "read-only") throw failure();
      return transact(options, run);
    },
    holdStore: Object.freeze(holdStore),
    async settleTerminal(hold: RoutinePendingHold, ticket: RoutineManualTicket, deadline: number, signal: AbortSignal, evidence: Evidence) {
      const before = Math.min(deadline, hold.reserveBefore, ticket.cutoff);
      return transact({ signal, commitBefore: before, mode: "terminal" }, async (tx, transactionSignal) => {
        const snapshot = await readTerminalSnapshot(tx, ticket);
        const witness = snapshot && firestoreRevisionInstant(snapshot.publication.revision)! < millisecondInstant(before) &&
          await verifyPublication(ticket, snapshot.publication, before, transactionSignal, evidence);
        const change = snapshot && witness && witness.pendingDigest === pendingFingerprint(hold) &&
          planRoutineTerminalSettlement({ expected: ticket, snapshot, verifiedObjectWitnessDigest: witness.objectWitnessDigest, now: now() });
        await tx.finish(change ? [
          { name: guard, expectedVersion: change.compares.guard, value: change.writes.guard },
          { name: active, expectedVersion: change.compares.active, value: change.writes.active },
        ] : []);
        return change ? witness : undefined;
      });
    },
    async inspectActiveFence(ticket: RoutineManualTicket, signal: AbortSignal, evidence: Evidence) {
      const before = now() + transactionMs;
      return transact({ signal, commitBefore: before, mode: "inspect" }, async (tx, transactionSignal) => {
        const snapshot = await readTerminalSnapshot(tx, ticket);
        const witness = snapshot && await verifyPublication(ticket, snapshot.publication, before, transactionSignal, evidence);
        await tx.finish([]);
        return snapshot && witness ? inspectRoutineActiveFence({ expected: ticket, snapshot,
          verifiedObjectWitnessDigest: witness.objectWitnessDigest, now: now() }) : undefined;
      });
    },
    async planBlockedRecovery(ticket: unknown, envelope: unknown, signal: AbortSignal, evidence: RecoveryEvidence) {
      if (signal.aborted) return;
      const at = now();
      const prepared = prepareRoutineBlockedRecovery({ ticket, envelope, ownerUid, accountLineage: evidence.accountLineage,
        executionTarget: evidence.executionTarget, key: evidence.key, now: at });
      if (!prepared) return;
      const before = Math.min(at + transactionMs, prepared.expiresAt);
      return transact({ signal, commitBefore: before, mode: "inspect" }, async (tx, transactionSignal) => {
        const plan = await reviewRecovery(tx, prepared, before, transactionSignal, evidence);
        await tx.finish([]);
        return plan;
      });
    },
    // Detached and privileged. The ordinary execution composition never calls
    // this method. There is no default approval key or consume implementation.
    async applyBlockedRecovery(ticket: unknown, witness: unknown, authorization: unknown, signal: AbortSignal,
      evidence: RecoveryEvidence, privilege: RecoveryPrivilege) {
      if (signal.aborted) return false;
      const at = now();
      const prepared = prepareRoutineBlockedRecovery({ ticket, envelope: witness, ownerUid, accountLineage: evidence.accountLineage,
        executionTarget: evidence.executionTarget, key: evidence.key, now: at });
      if (!prepared) return false;
      const permit = verifyRoutineRecoveryApply(authorization, privilege.independentApprovalKey, evidence.key,
        prepared.proofDigest, prepared.expiresAt, at);
      if (!permit) return false;
      const before = Math.min(at + transactionMs, permit.expiresAt);
      return transact({ signal, commitBefore: before, mode: "recovery-apply" }, async (tx, transactionSignal) => {
        const plan = await reviewRecovery(tx, prepared, before, transactionSignal, evidence, before);
        transactionSignal.throwIfAborted();
        const consumed = plan && now() < before && await bounded(privilege.confirmAndConsume(Object.freeze({
          attemptDigest: prepared.attemptDigest, permitDigest: permit.permitDigest, before,
          disposition: plan.disposition, evidence: plan.evidence,
        }), transactionSignal), transactionSignal);
        if (!plan || consumed !== true) { await tx.finish([]); return false; }
        const proofDigest = derive(["training-web/routine-applied-recovery/v1", prepared.attemptDigest, prepared.proofDigest, permit.permitDigest]);
        await tx.finish([
          { name: guard, expectedVersion: plan.compares.guard, value: { ...plan.proposedWrites.guard, proofDigest } },
          { name: active, expectedVersion: plan.compares.active, value: plan.proposedWrites.active },
        ]);
        return true;
      });
    },
    async settleNoDispatch(authority: RoutineNoDispatchAuthority, evidence: Evidence) {
      const { hold, outcome, signal } = consumeRoutineNoDispatch(authority);
      const deadline = hold.reserveBefore;
      return transact({ signal, commitBefore: deadline, mode: outcome.status === "quota" ? "guard" : "replay" }, async (tx, transactionSignal) => {
        const current = await tx.get(guard);
        const pinDigest = pendingFingerprint(hold);
        const prior = outcome.status === "replay" ? outcome.prior : undefined;
        let proof = ["training-web/routine-no-dispatch/v1", pinDigest, outcome.status];
        if (current && prior) {
          const receipts = prior.claimKey === hold.claimKey && prior.workoutStartMs === hold.workoutStartMs && await readAttemptReceipts(tx, prior);
          if (!receipts || !receipts.publication) { await tx.finish([]); return false; }
          const witness = await verifyPublication(prior, receipts.publication, deadline, transactionSignal, evidence);
          if (!witness) { await tx.finish([]); return false; }
          proof = [...proof, prior.commandKey, receipts.publication.revision, witness.objectWitnessDigest];
        }
        const next = { state: "reconciled", ownerUid: hold.ownerUid, sequence: hold.sequence, pendingDigest: pinDigest,
          commandKey: hold.commandKey, dispatchId: hold.dispatchId, proofDigest: derive(proof), releaseBefore: deadline } as const;
        const matched = current && isRoutineGuardTransition(current.value, next, ownerUid, deadline);
        await tx.finish(matched ? [{ name: guard, expectedVersion: current.version, value: next }] : []);
        return !!matched;
      });
    },
  });
}
