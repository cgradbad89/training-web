import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, verify, type KeyObject } from "node:crypto";
import type { RoutineDefiniteNoDispatch, RoutineManualAdmissionStore, RoutineManualTicket } from "./routineManualAdmission.server";
import type { RoutineRouteCommand } from "@/app/api/garmin/workouts/manual/routeComposition";

const label = /^[A-Za-z0-9_-]{1,128}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = (...values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const derive = (...values: string[]) => digest("training-web-routine-manual-v1", ...values);
const domain = "training-web/routine-hold-reconciliation/v1";
const fail = () => Error("Routine operational authority unavailable");
const time = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const initialDate = Date.UTC(2000, 0, 1);
const exact = (raw: unknown, fields: readonly string[]): raw is Record<string, unknown> => {
  if (!raw || typeof raw !== "object" || Object.getPrototypeOf(raw) !== Object.prototype) return false;
  const names = Object.getOwnPropertyNames(raw);
  return !Object.getOwnPropertySymbols(raw).length && names.length === fields.length && fields.every(k => {
    const info = Object.getOwnPropertyDescriptor(raw, k);
    return !!info && Object.hasOwn(info, "value");
  });
};

type Ready = Readonly<{ state: "ready"; ownerUid: string; sequence: 0 }>;
export type RoutinePendingHold = Readonly<{ state: "pending"; ownerUid: string; sequence: number; accountLineage: string;
  epoch: string; commandKey: string; claimKey: string; dispatchId: string; executionTarget: string; workoutStartMs: number;
  issuedAt: number; reserveBefore: number; validUntil: number }>;
type Reconciled = Readonly<{ state: "reconciled"; ownerUid: string; sequence: number; pendingDigest: string;
  commandKey: string; dispatchId: string; proofDigest: string; releaseBefore: number; terminalFence?: number }>;
type Pending = RoutinePendingHold;
export type RoutineDurableHold = Ready | Pending | Reconciled;
declare const noDispatchAuthority: unique symbol;
export type RoutineNoDispatchAuthority = Readonly<{ [noDispatchAuthority]: true }>;
const noDispatch = new WeakMap<RoutineNoDispatchAuthority, Readonly<{ hold: Pending; outcome: RoutineDefiniteNoDispatch; signal: AbortSignal }>>();

export function consumeRoutineNoDispatch(authority: RoutineNoDispatchAuthority) {
  const proof = noDispatch.get(authority);
  noDispatch.delete(authority);
  if (!proof || proof.signal.aborted) throw fail();
  return proof;
}
type Snapshot = Readonly<{ revision: string; value: unknown }>;
type Guard = Readonly<{ uid: string; epoch: string; commandKey: string; claimKey: string; reserveBefore: number; validUntil: number }>;

export interface RoutineOperationalHoldStore {
  /** The same preprovisioned, owner-global authority/operationalGuard row read
   * transactionally by routine reservation. No epoch/credential suffix. */
  read(ownerUid: string, signal: AbortSignal, before: number): Promise<Snapshot | null>;
  /** One exact row CAS; never create a missing row, auto-retry or return success
   * on an unconfirmed Commit. Fence immediately before physical write dispatch. */
  compareAndSet(ownerUid: string, expectedRevision: string, next: RoutineDurableHold, before: number, signal: AbortSignal): Promise<boolean>;
}

function pending(value: unknown, uid: string): Pending | undefined {
  if (!exact(value, ["state", "ownerUid", "sequence", "accountLineage", "epoch", "commandKey", "claimKey", "dispatchId",
    "executionTarget", "workoutStartMs", "issuedAt", "reserveBefore", "validUntil"]) || value.state !== "pending" || value.ownerUid !== uid ||
      !time(value.sequence) || typeof value.accountLineage !== "string" || !label.test(value.accountLineage) ||
      typeof value.epoch !== "string" || !label.test(value.epoch) || typeof value.executionTarget !== "string" ||
      !label.test(value.executionTarget) || typeof value.commandKey !== "string" || !hashPattern.test(value.commandKey) ||
      typeof value.claimKey !== "string" || !hashPattern.test(value.claimKey) || typeof value.dispatchId !== "string" ||
      !uuid.test(value.dispatchId) || !time(value.workoutStartMs) || value.workoutStartMs < initialDate ||
      !time(value.issuedAt) || value.workoutStartMs > value.issuedAt || !time(value.reserveBefore) || !time(value.validUntil) ||
      value.issuedAt < initialDate || value.issuedAt >= value.reserveBefore || value.reserveBefore > value.validUntil ||
      value.reserveBefore - value.issuedAt > 30_000 || value.validUntil - value.reserveBefore > 30_000) return;
  return value as Pending;
}
export { pending as readRoutinePendingHold };

export function pendingFingerprint(p: Pending) {
  return digest("training-web/routine-pending-hold/v1", p.ownerUid, p.sequence, p.accountLineage, p.epoch, p.commandKey,
    p.claimKey, p.dispatchId, p.executionTarget, p.workoutStartMs, p.issuedAt, p.reserveBefore, p.validUntil);
}

/** Exact guard-only transition. Terminal admission also checks the active slot. */
export function isRoutineGuardTransition(previous: unknown, next: RoutineDurableHold, uid: string, before: number) {
  const until = pending(next, uid);
  const ready = available(previous, uid);
  if (until && ready) return until.sequence === ready.sequence + 1 && until.reserveBefore === before &&
    (ready.state === "ready" || (until.commandKey !== ready.commandKey && until.dispatchId !== ready.dispatchId));
  const held = pending(previous, uid);
  const settled = available(next, uid);
  return !!held && settled?.state === "reconciled" && settled.sequence === held.sequence &&
    settled.pendingDigest === pendingFingerprint(held) && settled.commandKey === held.commandKey && settled.dispatchId === held.dispatchId;
}

function available(value: unknown, uid: string): Ready | Reconciled | undefined {
  if (exact(value, ["state", "ownerUid", "sequence"]) && value.state === "ready" && value.ownerUid === uid && value.sequence === 0) return value as Ready;
  const fields = ["state", "ownerUid", "sequence", "pendingDigest", "commandKey", "dispatchId", "proofDigest", "releaseBefore"];
  if (!(exact(value, fields) || (exact(value, [...fields, "terminalFence"]) && time(value.terminalFence))) ||
      value.state !== "reconciled" || value.ownerUid !== uid || !time(value.sequence) || !time(value.releaseBefore) ||
      ![value.pendingDigest, value.commandKey, value.proofDigest].every(d => typeof d === "string" && hashPattern.test(d)) ||
      typeof value.dispatchId !== "string" || !uuid.test(value.dispatchId)) return;
  return value as Reconciled;
}

export function routineRelease(value: unknown, uid: string) {
  const previous = available(value, uid);
  return previous?.state === "reconciled" ? previous : undefined;
}

function receiptRevision(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9:._-]{1,128}$/.test(value);
}

/** Detached boundary. No production writer, issuer key or reconciliation collector supplied.
 * Reserve only as runForExactIntent(..., () => composedDispatch(...)); pass its
 * scoped verifyOperationalGuard directly to the existing persistence factory
 * and pass only bindAdmissionStore(privatePersistence) into the composition.
 * Never expose these capabilities through a browser request or general-purpose flag. */
export function createRoutineOperationalHold({ ownerUid, accountLineage, epoch, executionTarget, independentKey, store, now = Date.now }: {
  ownerUid: string; accountLineage: string; epoch: string; executionTarget: string; independentKey: KeyObject;
  store: RoutineOperationalHoldStore; now?: () => number;
}) {
  if (![ownerUid, accountLineage, epoch, executionTarget].every(k => typeof k === "string" && label.test(k)) ||
      independentKey.type !== "public" || independentKey.asymmetricKeyType !== "ed25519") throw fail();
  type Context = { pin: Pending; intent: RoutineRouteCommand; signal: AbortSignal; live: boolean; reserveConsumed: boolean;
    readConsumed: boolean; currentTicket?: RoutineManualTicket; readOnlyResult?: unknown; settlementConsumed: boolean;
    phase: "reserve" | "exact-read" | null };
  const current = new AsyncLocalStorage<Context>();
  let latest = 0;
  function clock() {
    const at = now();
    if (!time(at) || at < latest) { latest = Number.MAX_SAFE_INTEGER; throw fail(); }
    latest = at;
    return at;
  }

  // Only one generation is granted from a definite PENDING write. A restart can
  // see the durable block but cannot recreate this execution's private context.
  async function runForExactIntent<T>(input: RoutineRouteCommand, validUntil: number, caller: AbortSignal,
    reserve: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const at = clock();
    if (!exact(input, ["ownerUid", "accountLineage", "epoch", "executionTarget", "requestId", "dispatchId",
      "deadline", "activityId", "workoutStartMs"])) throw fail();
    const intent = Object.freeze({ ...input });
    if (current.getStore() || intent.ownerUid !== ownerUid || intent.accountLineage !== accountLineage || intent.epoch !== epoch ||
        intent.executionTarget !== executionTarget || typeof intent.requestId !== "string" || !uuid.test(intent.requestId) ||
        typeof intent.dispatchId !== "string" || !uuid.test(intent.dispatchId) || intent.requestId === intent.dispatchId ||
        typeof intent.activityId !== "string" || !/^[1-9][0-9]{0,18}$/.test(intent.activityId) ||
        (intent.activityId.length === 19 && intent.activityId > "9223372036854775807") || !time(intent.workoutStartMs) || intent.workoutStartMs < initialDate ||
        intent.workoutStartMs > at || !time(intent.deadline) || !time(validUntil) || intent.deadline <= at ||
        intent.deadline > validUntil || intent.deadline - at > 30_000 || validUntil - intent.deadline > 30_000 ||
        caller.aborted) throw fail();
    const reserveBefore = intent.deadline;
    // validUntil only delays reconciliation and fences the underlying ticket's
    // stored cutoff. No dispatch check or reservation may use it as extra time.
    const lifetime = new AbortController();
    const signal = AbortSignal.any([caller, lifetime.signal, AbortSignal.timeout(reserveBefore - at)]);
    const commandKey = derive("command", ownerUid, intent.requestId);
    const claimKey = derive("canonical-claim", ownerUid, accountLineage, intent.activityId);
    const snapshot = await store.read(ownerUid, signal, reserveBefore);
    const previous = snapshot && available(snapshot.value, ownerUid);
    if (!snapshot || !previous || !receiptRevision(snapshot.revision) || previous.sequence === Number.MAX_SAFE_INTEGER ||
        (previous.state === "reconciled" && (commandKey === previous.commandKey || intent.dispatchId === previous.dispatchId))) throw fail();
    const pin: Pending = Object.freeze({ state: "pending", ownerUid, sequence: previous.sequence + 1, accountLineage,
      epoch, commandKey, claimKey, dispatchId: intent.dispatchId, executionTarget, workoutStartMs: intent.workoutStartMs, issuedAt: at, reserveBefore, validUntil });
    if (signal.aborted || clock() >= reserveBefore ||
        !await store.compareAndSet(ownerUid, snapshot.revision, pin, reserveBefore, signal) ||
        signal.aborted || clock() >= reserveBefore) throw fail();

    const context: Context = { pin, intent, signal, live: true, reserveConsumed: false, readConsumed: false, settlementConsumed: false, phase: null };
    try { return await current.run(context, () => reserve(signal)); }
    finally { context.live = false; lifetime.abort(); }
  }

  function verifyOperationalGuard(value: unknown, expected: Readonly<{ uid: string; epoch: string; purpose: "reserve" | "exact-read" }>): Guard | undefined {
    try {
      const context = current.getStore();
      const stored = pending(value, ownerUid);
      if (!context?.live || context.signal.aborted || !stored || expected.uid !== ownerUid || expected.epoch !== epoch ||
          clock() >= context.pin.reserveBefore || pendingFingerprint(stored) !== pendingFingerprint(context.pin) ||
          context.phase !== expected.purpose) return;
      return { uid: ownerUid, epoch, commandKey: stored.commandKey, claimKey: stored.claimKey,
        reserveBefore: stored.reserveBefore, validUntil: stored.validUntil };
    } catch { return; }
  }

  function ticketMatchesPin(ticket: RoutineManualTicket, pin: Pending) {
    return ticket.ownerUid === pin.ownerUid && ticket.epoch === pin.epoch && ticket.commandKey === pin.commandKey &&
      ticket.claimKey === pin.claimKey && ticket.dispatchId === pin.dispatchId && ticket.workoutStartMs === pin.workoutStartMs &&
      typeof ticket.requestId === "string" && uuid.test(ticket.requestId) && typeof ticket.activityId === "string" &&
      /^[1-9][0-9]{0,18}$/.test(ticket.activityId) &&
      (ticket.activityId.length < 19 || ticket.activityId <= "9223372036854775807") &&
      ticket.commandKey === derive("command", pin.ownerUid, ticket.requestId) &&
      ticket.claimKey === derive("canonical-claim", pin.ownerUid, pin.accountLineage, ticket.activityId) &&
      time(ticket.cutoff) && ticket.cutoff <= pin.validUntil;
  }

  function bindAdmissionStore(privatePersistence: RoutineManualAdmissionStore): RoutineManualAdmissionStore {
    return {
      async transactionOnce(run, signal, commitBefore) {
        const ctx = current.getStore();
        if (!ctx?.live || ctx.phase || ctx.reserveConsumed || signal.aborted || ctx.signal.aborted || clock() >= ctx.pin.reserveBefore ||
            commitBefore !== ctx.pin.reserveBefore) throw fail();
        // Consume before entering the underlying transaction, including when a
        // cloud acknowledgement is lost or the callback throws.
        ctx.reserveConsumed = true;
        ctx.phase = "reserve";
        const fenced = AbortSignal.any([signal, ctx.signal]);
        try {
          let staged = false;
          const result = await privatePersistence.transactionOnce(tx => run({
            epoch: key => tx.epoch(key),
            day: key => tx.day(key),
            slot: key => tx.slot(key),
            command: key => tx.command(key),
            claim: key => tx.claim(key),
            admit(ticket, counters, day) {
              staged = true;
              if (!ctx.live || ctx.phase !== "reserve" || fenced.aborted || clock() >= ctx.pin.reserveBefore ||
                  !ticketMatchesPin(ticket, ctx.pin)) throw fail();
              tx.admit(ticket, counters, day);
            },
          }), fenced, commitBefore);
          if (!staged && !fenced.aborted && clock() < commitBefore) ctx.readOnlyResult = result;
          return result;
        } finally { ctx.phase = null; }
      },
      async readCurrent(ticket, signal) {
        const ctx = current.getStore();
        if (!ctx?.live || ctx.phase || !ctx.reserveConsumed || ctx.readConsumed || signal.aborted || ctx.signal.aborted ||
            clock() >= ctx.pin.reserveBefore || !ticketMatchesPin(ticket, ctx.pin)) return false;
        ctx.readConsumed = true;
        ctx.phase = "exact-read";
        try {
          const valid = await privatePersistence.readCurrent(ticket, AbortSignal.any([signal, ctx.signal]));
          if (valid && !signal.aborted && !ctx.signal.aborted && clock() < ctx.pin.reserveBefore) ctx.currentTicket = ticket;
          return valid;
        }
        finally { ctx.phase = null; }
      },
    };
  }

  function settlementContext(signal: AbortSignal) {
    const ctx = current.getStore();
    if (!ctx?.live || ctx.phase || ctx.settlementConsumed || signal.aborted || ctx.signal.aborted || clock() >= ctx.pin.reserveBefore) throw fail();
    return ctx;
  }

  function takeTerminalHold(ticket: RoutineManualTicket, signal: AbortSignal) {
    const ctx = settlementContext(signal);
    if (ticket !== ctx.currentTicket) throw fail();
    ctx.settlementConsumed = true;
    return ctx.pin;
  }

  function takeNoDispatchHold(command: RoutineRouteCommand, outcome: RoutineDefiniteNoDispatch, signal: AbortSignal) {
    const ctx = settlementContext(signal);
    if (ctx.readConsumed || outcome !== ctx.readOnlyResult || !Object.keys(ctx.intent).every(k => {
      const field = k as keyof RoutineRouteCommand;
      return command[field] === ctx.intent[field];
    })) throw fail();
    ctx.settlementConsumed = true;
    const authority = Object.freeze({}) as RoutineNoDispatchAuthority;
    noDispatch.set(authority, Object.freeze({ hold: ctx.pin, outcome, signal: AbortSignal.any([signal, ctx.signal]) }));
    return authority;
  }

  // Unlike a missing receipt, this signature represents an independently
  // observed terminal state. Acceptors must positively verify terminal storage
  // plus stopped writers for this exact hold, not mere elapsed time/absence.
  async function reconcile(envelope: unknown, caller: AbortSignal): Promise<boolean> {
    try {
      const at = clock();
      if (current.getStore() || caller.aborted || typeof envelope !== "string" || envelope.length > 1000) return false;
      const m = /^([A-Za-z0-9_-]{1,900})\.([A-Za-z0-9_-]{86})$/.exec(envelope);
      if (!m) return false;
      const body = Buffer.from(m[1], "base64url"), signature = Buffer.from(m[2], "base64url");
      if (body.toString("base64url") !== m[1] || signature.toString("base64url") !== m[2] ||
          !verify(null, body, independentKey, signature)) return false;
      const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body)) as unknown;
      if (!Array.isArray(raw) || raw.length !== 7 || !Buffer.from(JSON.stringify(raw)).equals(body)) return false;
      const [tag, uid, pinDigest, disposition, evidenceDigest, verifiedAt, expiresAt] = raw as unknown[];
      if (tag !== domain || uid !== ownerUid || typeof pinDigest !== "string" || !hashPattern.test(pinDigest) ||
          typeof evidenceDigest !== "string" || !hashPattern.test(evidenceDigest) ||
          (disposition !== "accepted-and-stopped" && disposition !== "reconciled-and-stopped") ||
          !time(verifiedAt) || !time(expiresAt) || verifiedAt > at || expiresAt <= at || expiresAt - verifiedAt > 60_000) return false;
      const signal = AbortSignal.any([caller, AbortSignal.timeout(expiresAt - at)]);
      const snapshot = await store.read(ownerUid, signal, expiresAt);
      const previous = snapshot && pending(snapshot.value, ownerUid);
      if (!snapshot || !previous || !receiptRevision(snapshot.revision) ||
          previous.validUntil > verifiedAt || pinDigest !== pendingFingerprint(previous)) return false;
      const next: Reconciled = Object.freeze({ state: "reconciled", ownerUid, sequence: previous.sequence,
        pendingDigest: pinDigest, commandKey: previous.commandKey, dispatchId: previous.dispatchId,
        proofDigest: digest(domain, m[1], m[2]), releaseBefore: expiresAt });
      if (signal.aborted || clock() >= expiresAt) return false;
      const applied = await store.compareAndSet(ownerUid, snapshot.revision, next, expiresAt, signal);
      return applied && !signal.aborted && clock() < expiresAt;
    } catch { return false; }
  }

  return Object.freeze({ runForExactIntent, bindAdmissionStore, verifyOperationalGuard, takeTerminalHold, takeNoDispatchHold, reconcile });
}
