import { createHash } from "node:crypto";
import type { RoutineManualAdmissionStore, RoutineManualAdmissionTx, RoutineManualTicket } from "./routineManualAdmission.server";

const database = "projects/malignant-metro/databases/training-garmin-private/documents";
const label = /^[A-Za-z0-9_-]{1,128}$/;
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const eastern = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
function dayAt(timestamp: number) {
  const parts = eastern.formatToParts(timestamp);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)?.value).join("-");
}
const derive = (...values: string[]) => createHash("sha256")
  .update(JSON.stringify(["training-web-routine-manual-v1", ...values])).digest("hex");
const unavailable = () => new Error("Routine private reservation storage unavailable");
type Row = Readonly<{ name: string; version: string; value: unknown }>;
type Change = Readonly<{ name: string; expectedVersion: string | null; value: object }>;

export interface RoutinePrivateDocuments {
  /** One serializable snapshot, NO retries (including ABORTED or uncertain ack).
   * Must CAS every prior read, including missing rows and operational guard,
   * and synchronously check signal/time before the single possible Commit. */
  runOnce<T>(options: Readonly<{ signal: AbortSignal; commitBefore: number; mode: "read-only" | "reserve" }>,
    run: (tx: Readonly<{ get: (name: string) => Promise<Row | null>;
      finish: (writes: readonly Change[]) => Promise<void> }>) => Promise<T>): Promise<T>;
}

type Guard = Readonly<{
  uid: string; epoch: string; commandKey: string; claimKey: string; reserveBefore: number; validUntil: number;
}>;
type Config = Readonly<{
  ownerUid: string;
  epoch: string;
  documents: RoutinePrivateDocuments;
  /** Independently verifies an operational interlock with restart fencing.
   * A plain "enabled" flag, reservation row, or expired lease is NOT proof.
   * It must deny the same command as well as alternatives if a previous attempt
   * may not have landed. Proof is external; merely finding an old permit is not
   * a restart-safe one-use capability. Only reconciliation may replace it.
   * No such production verifier/issuer is implemented here. */
  verifyOperationalGuard: (value: unknown, expected: Readonly<{ uid: string; epoch: string; purpose: "reserve" | "exact-read" }>) => Guard | undefined;
  now?: () => number;
}>;
type Counters = Parameters<RoutineManualAdmissionTx["admit"]>[1];

class NeedRead {
  constructor(readonly name: string) {}
}
function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unavailable();
  return value as Record<string, unknown>;
}
function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
const exact = (o: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(o).length === fields.length && fields.every(k => Object.hasOwn(o, k));
const pattern = (value: unknown, re: RegExp): value is string => typeof value === "string" && re.test(value);
const fields = ["ownerUid", "requestId", "dispatchId", "activityId", "workoutStartMs", "epoch", "day", "epochKey", "dayKey",
  "ownerKey", "commandKey", "claimKey", "acceptedAt", "cutoff", "fence", "maxRequests", "maxBytes"] as const;
function readTicket(value: unknown, uid: string): RoutineManualTicket {
  const row = obj(value);
  if (!exact(row, fields) || row.ownerUid !== uid || !pattern(row.epoch, label) || !pattern(row.day, /^\d{4}-\d\d-\d\d$/) ||
      !pattern(row.requestId, uuid) || !pattern(row.dispatchId, uuid) || row.requestId === row.dispatchId ||
      !pattern(row.activityId, /^[1-9][0-9]{0,18}$/) || BigInt(row.activityId) > BigInt("9223372036854775807") ||
      ![row.epochKey, row.dayKey, row.ownerKey, row.commandKey, row.claimKey].every(v => pattern(v, hash)) ||
      !integer(row.workoutStartMs) || !integer(row.acceptedAt) || !integer(row.cutoff) || row.workoutStartMs > row.acceptedAt ||
      row.cutoff <= row.acceptedAt || row.cutoff - row.acceptedAt > 30_000 || !integer(row.fence) || row.fence < 1 ||
      !integer(row.maxRequests) || row.maxRequests < 1 || row.maxRequests > 4 ||
      !integer(row.maxBytes) || row.maxBytes < 1 || row.maxBytes > 8 * 1024 * 1024) throw unavailable();
  if (dayAt(row.acceptedAt) !== row.day ||
      row.epochKey !== derive("epoch", uid, row.epoch as string) ||
      row.dayKey !== derive("date", uid, row.day as string) ||
      row.commandKey !== derive("command", uid, row.requestId as string)) throw unavailable();
  return row as RoutineManualTicket;
}

export function createRoutineManualPersistence({ ownerUid, epoch, documents, verifyOperationalGuard, now = Date.now }: Config): RoutineManualAdmissionStore {
  if (!pattern(ownerUid, label) || !pattern(epoch, label)) throw unavailable();
  const ownerHash = createHash("sha256").update(JSON.stringify(["routine-manual-owner-v1", ownerUid])).digest("hex");
  const base = database + "/garminPrivateRoutineOwners/" + ownerHash;
  const ownerKey = derive("owner-slot", ownerUid);
  function path(collection: "epochs" | "days" | "active" | "commands" | "claims", key: string) {
    if (!pattern(key, hash) || (collection === "active" && key !== ownerKey)) throw unavailable();
    return base + "/" + collection + "/" + key;
  }
  const assertOpen = (signal: AbortSignal, cutoff: number) => {
    const at = now();
    if (signal.aborted || !integer(at) || !integer(cutoff) || at >= cutoff) throw unavailable();
  };
  function receipt(row: Row | null, key: string, side: "commandKey" | "claimKey") {
    if (!row) return;
    const ticket = readTicket(row.value, ownerUid);
    if (ticket[side] !== key || ticket.ownerKey !== ownerKey) throw unavailable();
    return ticket;
  }
  function slot(row: Row | null) {
    if (!row) return;
    const value = obj(row.value);
    const { fence, active } = value;
    if (!exact(value, ["fence", "active"]) || !integer(fence) || (active !== null && !pattern(active, hash))) throw unavailable();
    return { fence, active };
  }
  async function snapshot<T>(mode: "reserve" | "read-only", signal: AbortSignal, commitBefore: number,
    evaluate: (read: (name: string) => Row | null, stage: (changes: readonly Change[]) => void, guard: Guard) => T) {
    assertOpen(signal, commitBefore);
    return documents.runOnce({ mode, signal, commitBefore }, async tx => {
      const seen = new Map<string, Row | null>();
      for (let round = 0; round < 8; round++) {
        assertOpen(signal, commitBefore);
        const read = (name: string) => {
          if (!seen.has(name)) throw new NeedRead(name);
          return seen.get(name) ?? null;
        };
        let changes: readonly Change[] = [];
        let result: T;
        try {
          const raw = read(base + "/authority/operationalGuard");
          const guard = raw && verifyOperationalGuard(raw.value, { uid: ownerUid, epoch,
            purpose: mode === "reserve" ? "reserve" : "exact-read" });
          if (!guard || guard.uid !== ownerUid || guard.epoch !== epoch || !integer(guard.validUntil) ||
              !pattern(guard.commandKey, hash) || !pattern(guard.claimKey, hash) || !integer(guard.reserveBefore) ||
              guard.reserveBefore > guard.validUntil || (mode === "reserve" && guard.reserveBefore !== commitBefore) ||
              guard.validUntil < commitBefore) throw unavailable();
          result = evaluate(read, writes => {
            if (mode !== "reserve" || writes.length !== 5 || changes.length) throw unavailable();
            changes = writes;
          }, guard);
        } catch (error) {
          if (!(error instanceof NeedRead) || seen.has(error.name)) throw error;
          const row = await tx.get(error.name);
          if (row && (row.name !== error.name || typeof row.version !== "string" || !row.version || row.version.length > 128)) throw unavailable();
          seen.set(error.name, row);
          continue;
        }
        assertOpen(signal, commitBefore);
        await tx.finish(changes);
        // An already-dispatched cloud commit may settle. Late acknowledgement
        // is not admission; the caller must keep the outcome under review.
        assertOpen(signal, commitBefore);
        return result;
      }
      throw unavailable();
    });
  }
  return {
    transactionOnce(run, signal, commitBefore) {
      return snapshot("reserve", signal, commitBefore, (read, stage, guard) => run({
        epoch(key) {
          const row = read(path("epochs", key));
          if (!row) return;
          const value = obj(row.value);
          const { imports, requests, bytes } = value;
          if (!exact(value, ["imports", "requests", "bytes"]) || !integer(imports) || !integer(requests) || !integer(bytes)) throw unavailable();
          return { imports, requests, bytes };
        },
        day(key) {
          const row = read(path("days", key));
          if (!row) return;
          const value = obj(row.value);
          if (!exact(value, ["count"]) || !integer(value.count)) throw unavailable();
          return value.count;
        },
        slot: key => slot(read(path("active", key))),
        command: key => {
          if (key !== guard.commandKey) throw unavailable();
          return receipt(read(path("commands", key)), key, "commandKey");
        },
        claim: key => {
          if (key !== guard.claimKey) throw unavailable();
          return receipt(read(path("claims", key)), key, "claimKey");
        },
        admit(raw, counters: Counters, day) {
          const t = readTicket(raw, ownerUid);
          if (t.epoch !== epoch || commitBefore > t.cutoff || t.ownerKey !== ownerKey ||
              guard.commandKey !== t.commandKey || guard.claimKey !== t.claimKey ||
              !integer(day) || !integer(counters.imports) || !integer(counters.requests) || !integer(counters.bytes)) throw unavailable();
          const command = path("commands", t.commandKey);
          const claim = path("claims", t.claimKey);
          const active = path("active", t.ownerKey);
          const daily = path("days", t.dayKey);
          const aggregate = path("epochs", t.epochKey);
          const previous = read(active);
          const previousSlot = slot(previous);
          if (read(command) || read(claim) || (previousSlot && previousSlot.active !== null) ||
              (previousSlot?.fence ?? 0) + 1 !== t.fence) throw unavailable();
          const previousDay = read(daily);
          const previousEpoch = read(aggregate);
          const oldDay = previousDay ? obj(previousDay.value).count : 0;
          const oldCounters = previousEpoch ? obj(previousEpoch.value) : { imports: 0, requests: 0, bytes: 0 };
          if (!integer(oldDay) || !integer(oldCounters.imports) || !integer(oldCounters.requests) ||
              !integer(oldCounters.bytes) || day !== oldDay + 1 || counters.imports !== oldCounters.imports + 1 ||
              counters.requests !== oldCounters.requests + t.maxRequests ||
              counters.bytes !== oldCounters.bytes + t.maxBytes) throw unavailable();
          stage([
            { name: command, expectedVersion: null, value: t },
            { name: claim, expectedVersion: null, value: t },
            { name: active, expectedVersion: previous?.version ?? null, value: { fence: t.fence, active: t.commandKey } },
            { name: daily, expectedVersion: previousDay?.version ?? null, value: { count: day } },
            { name: aggregate, expectedVersion: previousEpoch?.version ?? null, value: counters },
          ]);
        },
      }));
    },
    async readCurrent(input, signal) {
      try {
        const t = readTicket(input, ownerUid);
        if (t.ownerKey !== ownerKey || t.epoch !== epoch) return false;
        return await snapshot("read-only", signal, t.cutoff, (read, _stage, guard) => {
          if (guard.commandKey !== t.commandKey || guard.claimKey !== t.claimKey) return false;
          const command = receipt(read(path("commands", t.commandKey)), t.commandKey, "commandKey");
          const claim = receipt(read(path("claims", t.claimKey)), t.claimKey, "claimKey");
          const active = slot(read(path("active", t.ownerKey)));
          return !!command && !!claim && fields.every(k => command[k] === t[k] && claim[k] === t[k]) &&
            active?.active === t.commandKey && active.fence === t.fence;
        });
      } catch { return false; }
    },
  };
}
