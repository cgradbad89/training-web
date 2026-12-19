import { createHash } from "node:crypto";

const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
const label = /^[A-Za-z0-9_-]{1,128}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const i64 = "9223372036854775807";
const minStart = Date.UTC(2000, 0, 1);
export const firstRoutineManualLimits = Object.freeze({
  perEasternDay: 1, imports: 7, requests: 28, bytes: 56 * 1024 * 1024,
  requestsPerImport: 4, bytesPerImport: 8 * 1024 * 1024, cutoffMs: 30_000,
  epochMs: 7 * 86_400_000,
});
type Limits = Readonly<{
  perEasternDay: number; imports: number; requests: number; bytes: number;
  requestsPerImport: number; bytesPerImport: number; cutoffMs: number; epochMs: number;
}>;
export type RoutineManualPolicy = Readonly<{
  epoch: string; ownerUid: string; accountLineage: string; opensAt: number; endsAt: number;
  // Absolute sponsor-approved policy limits, never supplied with an HTTP command.
  limits?: Limits;
}>;
type Command = Readonly<{
  ownerUid: string; requestId: string; dispatchId: string; activityId: string; workoutStartMs: number;
}>;
export type RoutineManualTicket = Readonly<Command & {
  epoch: string; day: string; epochKey: string; dayKey: string; ownerKey: string; commandKey: string;
  claimKey: string; acceptedAt: number; cutoff: number; fence: number;
  maxRequests: number; maxBytes: number;
}>;
type Counters = Readonly<{ imports: number; requests: number; bytes: number }>;
type Slot = Readonly<{ fence: number; active: string | null }>;
export interface RoutineManualAdmissionTx {
  epoch(key: string): Counters | undefined;
  day(key: string): number | undefined;
  slot(key: string): Slot | undefined;
  command(key: string): RoutineManualTicket | undefined;
  claim(key: string): RoutineManualTicket | undefined;
  // Must atomically create both immutable receipts, update paired counters and install the active fence.
  admit(ticket: RoutineManualTicket, nextEpoch: Counters, nextDay: number): void;
}
export interface RoutineManualAdmissionStore {
  // One serializable attempt, including absent-doc preconditions. Return callback value ONLY on definite
  // commit (or a definite read-only snapshot); no callback/commit retries. Before
  // sending any Commit, synchronously verify signal and current wall clock are
  // strictly before commitBefore, with no await between the guard and dispatch.
  // Reject for uncertain outcome; an already-issued cloud write may still settle.
  transactionOnce<T>(run: (tx: RoutineManualAdmissionTx) => T, signal: AbortSignal, commitBefore: number): Promise<T>;
  // Trusted exact snapshot read; false if not active, wrong fence, or missing any immutable receipt.
  readCurrent(ticket: RoutineManualTicket, signal: AbortSignal): Promise<boolean>;
}
export type RoutineDefiniteNoDispatch =
  | Readonly<{ status: "quota" }>
  | Readonly<{ status: "replay"; prior: RoutineManualTicket }>;
type Refusal = Readonly<{ status: "denied" | "review" | "busy" | "conflict" }>;
type Result = RoutineDefiniteNoDispatch | Refusal
  | Readonly<{ status: "admitted"; ticket: RoutineManualTicket }>;
const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const commandFields = ["ownerUid", "requestId", "dispatchId", "activityId", "workoutStartMs"] as const;
const policyFields = ["epoch", "ownerUid", "accountLineage", "opensAt", "endsAt"] as const;
const limitFields = ["perEasternDay", "imports", "requests", "bytes", "requestsPerImport", "bytesPerImport",
  "cutoffMs", "epochMs"] as const;

function exactData(value: unknown, required: readonly string[], optional: readonly string[] = []) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const fields = Reflect.ownKeys(value);
  return required.every(name => fields.includes(name)) && fields.every(name => {
    if (typeof name !== "string" || (!required.includes(name) && !optional.includes(name))) return false;
    const property = Object.getOwnPropertyDescriptor(value, name);
    return !!property && Object.hasOwn(property, "value") && property.value !== undefined;
  });
}
const matches = (value: unknown, expression: RegExp): value is string =>
  typeof value === "string" && expression.test(value);
const hash = (domain: string, ...fields: string[]) =>
  createHash("sha256").update(JSON.stringify(["training-web-routine-manual-v1", domain, ...fields])).digest("hex");
const activity = (s: string) => typeof s === "string" && /^[1-9][0-9]{0,18}$/.test(s) && (s.length < 19 || s <= i64);
const status = (value: Refusal["status"]): Refusal => Object.freeze({ status: value });
const sameClaim = (x: RoutineManualTicket, c: Command) => x.ownerUid === c.ownerUid &&
  x.activityId === c.activityId && x.workoutStartMs === c.workoutStartMs;
const sameCommand = (x: RoutineManualTicket, c: Command) => sameClaim(x, c) &&
  x.requestId === c.requestId && x.dispatchId === c.dispatchId;

export function routineEasternDay(t: number) {
  const p = eastern.formatToParts(t);
  const field = (type: Intl.DateTimeFormatPartTypes) => p.find(x => x.type === type)?.value;
  const day = [field("year"), field("month"), field("day")].join("-");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Invalid local day");
  return day;
}
export function routineAdmissionCutoff(start: number, ceiling: number) {
  const day = routineEasternDay(start);
  if (routineEasternDay(ceiling) === day) return ceiling;
  let lo = start, hi = ceiling;
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (routineEasternDay(mid) === day) lo = mid; else hi = mid;
  }
  return hi;
}
function add(current: number, extra: number, max: number) {
  if (!integer(current) || extra > max || current > max - extra) return undefined;
  return current + extra;
}
export function nextRoutineCharges(used: Counters, dayCount: number, limits: Limits) {
  const imports = add(used.imports, 1, limits.imports);
  const requests = add(used.requests, limits.requestsPerImport, limits.requests);
  const bytes = add(used.bytes, limits.bytesPerImport, limits.bytes);
  const daily = add(dayCount, 1, limits.perEasternDay);
  if (imports === undefined || requests === undefined || bytes === undefined || daily === undefined) return;
  return { counters: { imports, requests, bytes }, daily };
}

/**
 * Detached policy only. Caller must first verify the owner and exact provider selection/start independently.
 * This does not clear active locks. Only separately trusted definitive terminal reconciliation may
 * clear the same CAS fence, preserving both immutable receipts. Unknown outcome never grants transport.
 * Hosted readiness is PENDING: if an ambiguous attempt left no visible durable row, this local latch
 * cannot establish cross-process hold. Hosted operational authority must independently fence admission
 * while the exact pending attempt is reconciled; absence or time elapsed does not release that hold.
 */
export function createRoutineManualAdmission({ policy, store, now = Date.now }: {
  policy: RoutineManualPolicy; store: RoutineManualAdmissionStore; now?: () => number;
}) {
  if (!exactData(policy, policyFields, ["limits"])) throw Error("Invalid routine manual policy");
  const { epoch, ownerUid, accountLineage, opensAt, endsAt } = policy;
  const configured = Object.hasOwn(policy, "limits") ? policy.limits : firstRoutineManualLimits;
  if (!configured || !exactData(configured, limitFields) ||
      !matches(epoch, label) || !matches(ownerUid, label) || !matches(accountLineage, label) ||
      !integer(opensAt) || opensAt < minStart || !integer(endsAt) || endsAt <= opensAt ||
      !limitFields.every(key => integer(configured[key]) && configured[key] > 0 &&
        configured[key] <= firstRoutineManualLimits[key]) ||
      endsAt - opensAt > configured.epochMs || configured.perEasternDay > configured.imports ||
      configured.requestsPerImport > configured.requests || configured.bytesPerImport > configured.bytes) {
    throw Error("Invalid routine manual policy");
  }
  // Broader policy needs a newly reviewed implementation; this v1 accepts reductions only.
  const limits: Limits = Object.freeze({
    perEasternDay: configured.perEasternDay, imports: configured.imports, requests: configured.requests,
    bytes: configured.bytes, requestsPerImport: configured.requestsPerImport,
    bytesPerImport: configured.bytesPerImport, cutoffMs: configured.cutoffMs, epochMs: configured.epochMs,
  });

  const ownerKey = hash("owner-slot", ownerUid);
  const epochKey = hash("epoch", ownerUid, epoch);
  // Not keyed by credential version or epoch: rotations and policy renewal cannot reacquire the workout.
  const claimKeyFor = (id: string) => hash("canonical-claim", ownerUid, accountLineage, id);
  const localAuthority = new WeakSet<RoutineManualTicket>();
  const unresolved = new Set<string>();
  let clock = 0;
  let disabled = false;
  function time() {
    const next = now();
    if (!integer(next) || next < clock || next >= endsAt) disabled = true;
    if (disabled || next < opensAt) throw Error("Invalid routine manual time");
    clock = next;
    return next;
  }
  return Object.freeze({
    async admit(input: Command, signal: AbortSignal, ceiling = endsAt): Promise<Result> {
      try {
        if (!exactData(input, commandFields)) return status("denied");
        const { ownerUid: uid, requestId, dispatchId, activityId, workoutStartMs } = input;
        if (uid !== ownerUid || !matches(requestId, uuid) || !matches(dispatchId, uuid) ||
            requestId === dispatchId || !activity(activityId) || !integer(workoutStartMs) ||
            workoutStartMs < minStart || signal.aborted) return status("denied");
        const c: Command = Object.freeze({ ownerUid: uid, requestId, dispatchId, activityId, workoutStartMs });
        const acceptedAt = time();
        if (c.workoutStartMs > acceptedAt || !integer(ceiling) || ceiling <= acceptedAt) return status("denied");
        if (unresolved.size) return status("review");
        const day = routineEasternDay(acceptedAt);
        const cutoff = routineAdmissionCutoff(acceptedAt, Math.min(acceptedAt + limits.cutoffMs, endsAt, ceiling));
        const commandKey = hash("command", ownerUid, c.requestId);
        const claimKey = claimKeyFor(c.activityId);
        const dayKey = hash("date", ownerUid, day); // Never reset by epoch/credential changes.
        unresolved.add(commandKey);
        const workSignal = AbortSignal.any([signal, AbortSignal.timeout(cutoff - acceptedAt)]);
        try {
          const result = await store.transactionOnce<Result>(tx => {
            const before = time();
            if (workSignal.aborted || before >= cutoff || routineEasternDay(before) !== day) return status("review");
            const previous = tx.command(commandKey);
            if (previous) return sameCommand(previous, c) ? Object.freeze({ status: "replay", prior: previous }) : status("conflict");
            const claim = tx.claim(claimKey);
            if (claim) return sameClaim(claim, c) ? Object.freeze({ status: "replay", prior: claim }) : status("conflict");
            const slot = tx.slot(ownerKey) ?? { active: null, fence: 0 };
            if (!integer(slot.fence) || slot.fence === Number.MAX_SAFE_INTEGER) return status("review");
            if (slot.active !== null) return status("busy");
            const charges = nextRoutineCharges(tx.epoch(epochKey) ?? { imports: 0, requests: 0, bytes: 0 }, tx.day(dayKey) ?? 0, limits);
            if (!charges) return Object.freeze({ status: "quota" });
            const ticket: RoutineManualTicket = Object.freeze({ ...c, epoch, epochKey, ownerKey, commandKey,
              claimKey, day, dayKey, acceptedAt, cutoff, fence: slot.fence + 1,
              maxRequests: limits.requestsPerImport, maxBytes: limits.bytesPerImport });
            const beforeStage = time();
            if (workSignal.aborted || beforeStage >= cutoff || routineEasternDay(beforeStage) !== day) return status("review");
            tx.admit(ticket, charges.counters, charges.daily);
            return { status: "admitted", ticket };
          }, workSignal, cutoff);
          if (workSignal.aborted || time() >= cutoff) return status("review");
          unresolved.delete(commandKey);
          if (result.status === "admitted") localAuthority.add(result.ticket);
          return result;
        } catch {
          // Keep the local hold on any uncertain transaction. A new instance cannot recover authority
          // from a receipt: it only observes immutable replay or an existing active fence.
          return status("review");
        }
      } catch { return status("review"); }
    },
    async claimDispatch(ticket: RoutineManualTicket, signal: AbortSignal): Promise<boolean> {
      // A persisted/reconstructed ticket, replay, second call, or lost acknowledgement never dispatches.
      if (!localAuthority.delete(ticket) || signal.aborted) return false;
      try {
        const start = time();
        if (start >= ticket.cutoff || routineEasternDay(start) !== ticket.day) return false;
        const readSignal = AbortSignal.any([signal, AbortSignal.timeout(ticket.cutoff - start)]);
        const valid = await store.readCurrent(ticket, readSignal);
        return valid === true && !readSignal.aborted && time() < ticket.cutoff && routineEasternDay(clock) === ticket.day;
      } catch { return false; }
    },
  });
}
