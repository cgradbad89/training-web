import { createHash, randomBytes } from "node:crypto";
import type { PrivateWorkoutProviderLedger } from "../../src/lib/garmin/privateWorkoutProvider.server.ts";
import { acquisitionScope as scope, acquisitionSteps, acquisitionStepCaps as stepCaps, compactMaxBytes,
  digestAcquisition, stepFingerprint, validAcquisitionProfile, validCompletedBudget } from "./acquisitionEvidence.mts";
import type { Doc, ImportPin, PrivateImportStore, PrivateImportTransaction, Stamp } from "./durableImport.mts";

type Admission = Parameters<PrivateWorkoutProviderLedger["current"]>[0];
type Step = Parameters<PrivateWorkoutProviderLedger["reserve"]>[1];
const steps = new Set<string>(acquisitionSteps);
const digest = /^[a-f0-9]{64}$/;
const opaque = /^[A-Za-z0-9_.:-]{1,128}$/;
const cap = { attempts: 10, bytes: 8 * 1024 * 1024 };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const authority = (p: Admission) => JSON.stringify([
  p.authority.uid, p.authority.accountKey, p.authority.namespace, p.authority.category, p.authority.policyVersion,
  p.authority.workerKey, p.authority.fence, p.authority.executionId, p.credentialVersion, p.activityId,
  p.garminAccountDigest, p.cutoff, p.maxAttempts, p.maxBytes,
]);
export const durableProviderAuthorityDigest = (admission: Admission) => sha(authority(admission));
const int = (n: unknown, min: number, max: number) => typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
function validStamp(s: Stamp) {
  return !!s && int(s.seconds, 0, Number.MAX_SAFE_INTEGER) && int(s.nanoseconds, 0, 999_999_999);
}
function cmp(a: Stamp, b: Stamp) { return a.seconds - b.seconds || a.nanoseconds - b.nanoseconds; }
export type AcquisitionBudgetRow = Readonly<{
  pin: ImportPin; authorityDigest: string; session: string; attempts: Readonly<Record<string, number>>; bytes: number; closed: boolean; completed?: readonly string[]; seal?: Readonly<{ digest: string; bytes: number }>;
}>;

/** Use only with the original signed receipt; this is the provider's sole budget, not a second GarminExecution debit hook. */
export function createDurableImportBudget(config: {
  pin: ImportPin; expected: Admission; store: PrivateImportStore; now?: () => number;
}): PrivateWorkoutProviderLedger & { seal(bytes: Uint8Array, signal: AbortSignal): Promise<boolean>;
  acknowledgedSeal(bytes: Uint8Array): string | undefined } {
  const pin = Object.freeze({ ...config.pin, ...(config.pin.acquisition ? { acquisition: Object.freeze({
    authorityDigest: config.pin.acquisition.authorityDigest, steps: Object.freeze([...config.pin.acquisition.steps]),
  }) } : {}) });
  const expected = Object.freeze({ ...config.expected, authority: Object.freeze({ ...config.expected.authority }) });
  const a = expected.authority;
  if (a.uid !== pin.owner || a.accountKey !== pin.account || expected.activityId !== pin.workout ||
      a.executionId !== pin.dispatch || expected.cutoff !== pin.cutoff || a.category !== "workouts" ||
      ![a.uid, a.accountKey, a.namespace, a.policyVersion, a.workerKey, a.executionId, expected.credentialVersion].every(v => typeof v === "string" && opaque.test(v)) ||
      !digest.test(expected.garminAccountDigest) || !int(a.fence, 1, Number.MAX_SAFE_INTEGER) ||
      !int(pin.cutoff, 1, Number.MAX_SAFE_INTEGER) || !int(expected.maxAttempts, 1, cap.attempts) ||
      !int(expected.maxBytes, 1, cap.bytes)) throw Error("invalid private acquisition budget scope");
  const cutoff: Stamp = { seconds: Math.floor(pin.cutoff / 1000), nanoseconds: pin.cutoff % 1000 * 1e6 };
  const principal = durableProviderAuthorityDigest(expected);
  if (pin.acquisition && (!validAcquisitionProfile(pin.acquisition) || pin.acquisition.authorityDigest !== principal ||
      pin.acquisition.steps.length > expected.maxAttempts)) throw Error("invalid signed acquisition profile");
  const session = randomBytes(32).toString("hex");
  const fingerprints = new Map(Array.from(pin.acquisition?.steps ?? steps, step => [step, stepFingerprint(pin, principal, step)]));
  const sizes = new Map(Array.from(fingerprints, ([s, f]) => [f, stepCaps[s as Step]]));
  const original = scope(pin);
  const { store, now = Date.now } = config;
  const reserved = new Set<string>();
  let stopped = false;
  let busy = false;
  let accountedCompact: AcquisitionBudgetRow["seal"];

  function open(signal: AbortSignal) {
    const t = now();
    if (signal.aborted || !int(t, 0, pin.cutoff - 1)) stopped = true;
    return !stopped;
  }
  function exact(admission: Admission) {
    try { return authority(admission) === authority(expected); } catch { return false; }
  }
  function valid(row: Doc<AcquisitionBudgetRow>) {
    const b = row.data;
    const entries = Object.entries(b.attempts);
    if (b.completed !== undefined && (!Array.isArray(b.completed) || new Set(b.completed).size !== b.completed.length ||
        !b.completed.every(f => Object.hasOwn(b.attempts, f) && b.attempts[f] > 0))) return false;
    return scope(b.pin) === original && b.authorityDigest === principal && b.session === session && validStamp(row.create) && validStamp(row.update) &&
      cmp(row.create, row.update) <= 0 && cmp(row.update, cutoff) < 0 && typeof b.closed === "boolean" &&
      int(entries.length, 1, expected.maxAttempts) && int(b.bytes, 0, expected.maxBytes) &&
      entries.every(([f, n]) => sizes.has(f) && int(n, 0, Math.min(sizes.get(f)!, expected.maxBytes))) &&
      Object.values(b.attempts).reduce((total, n) => total + n, 0) === b.bytes;
  }

  async function transact(admission: Admission, signal: AbortSignal, write: boolean,
    apply: (tx: PrivateImportTransaction, row: AcquisitionBudgetRow | undefined) => boolean) {
    if (!exact(admission) || busy || !open(signal)) return false;
    busy = true;
    try {
      const result = await store.run(pin.owner, write, async tx => {
        const receipt = await tx.readReceipt();
        const dispatch = await tx.readDispatch();
        const witness = await tx.readWitness();
        const row = await tx.readAcquisitionBudget();
        if (!open(signal) || !receipt || receipt.data.state !== "admitted" || scope(receipt.data.pin) !== original ||
            !validStamp(receipt.create) || !validStamp(receipt.update) ||
            cmp(receipt.create, receipt.update) !== 0 || cmp(receipt.create, cutoff) >= 0 || dispatch || witness ||
            (row && (!valid(row) || row.data.closed || cmp(row.create, receipt.create) < 0))) return false;
        return apply(tx, row?.data);
      }, write ? pin.cutoff : undefined, signal);
      if (!result) stopped = true;
      return result && open(signal);
    } catch {
      // Never interpret an unknown reserve or byte debit as permission to send or yield.
      stopped = true;
      return false;
    } finally { busy = false; }
  }

  return {
    async seal(bytes, signal) {
      if (!pin.acquisition || !(bytes instanceof Uint8Array) || !int(bytes.byteLength, 1, compactMaxBytes) ||
          reserved.size !== pin.acquisition.steps.length) return false;
      const compact = { digest: digestAcquisition(bytes), bytes: bytes.byteLength };
      const ok = await transact(expected, signal, true, (tx, row) => {
        if (!row || !validCompletedBudget(pin, row.attempts, row.bytes) ||
            !Object.keys(row.attempts).every(f => reserved.has(f)) ||
            !row.completed || row.completed.length !== pin.acquisition!.steps.length ||
            !Object.keys(row.attempts).every(f => row.completed!.includes(f))) return false;
        tx.putAcquisitionBudget({ ...row, closed: true, seal: compact });
        return true;
      });
      if (ok) accountedCompact = compact;
      return ok;
    },
    acknowledgedSeal(bytes) {
      return !stopped && accountedCompact?.bytes === bytes.byteLength &&
        accountedCompact.digest === digestAcquisition(bytes) ? session : undefined;
    },
    async complete(admission, step, bytes, signal) {
      if (!pin.acquisition) return exact(admission) && open(signal);
      const f = fingerprints.get(step);
      if (!f || !reserved.has(f) || !int(bytes, 1, stepCaps[step])) return false;
      return transact(admission, signal, true, (tx, row) => {
        if (!row || row.attempts[f] !== bytes || row.completed?.includes(f)) return false;
        tx.putAcquisitionBudget({ ...row, completed: [...row.completed ?? [], f].sort() });
        return true;
      });
    },
    current: (admission, signal) => transact(admission, signal, false, () => true),
    async reserve(admission, step, signal) {
      const f = fingerprints.get(step);
      if (!f || reserved.has(f)) return false;
      const ok = await transact(admission, signal, true, (tx, row) => {
        if (row && (Object.hasOwn(row.attempts, f) || Object.keys(row.attempts).length >= expected.maxAttempts ||
          row.bytes >= expected.maxBytes)) return false;
        const next = { pin, authorityDigest: principal, session, bytes: row?.bytes ?? 0,
          attempts: { ...row?.attempts, [f]: 0 }, closed: false, ...(row?.completed ? { completed: row.completed } : {}) };
        if (row) tx.putAcquisitionBudget(next);
        else tx.createAcquisitionBudget(next);
        return true;
      });
      if (ok) reserved.add(f);
      return ok;
    },
    async debitBytes(admission, step, bytes, signal) {
      const f = fingerprints.get(step);
      if (!f || !reserved.has(f) || !int(bytes, 1, Number.MAX_SAFE_INTEGER)) return false;
      return transact(admission, signal, true, (tx, row) => {
        if (!row || !Object.hasOwn(row.attempts, f) || row.completed?.includes(f)) return false;
        const charge = Math.min(bytes, expected.maxBytes - row.bytes, stepCaps[step] - row.attempts[f]);
        const overflow = charge !== bytes;
        tx.putAcquisitionBudget({ ...row, attempts: { ...row.attempts, [f]: row.attempts[f] + charge },
          bytes: row.bytes + charge, closed: overflow });
        // Excess is never accepted; a saturated, closed row forbids all later reservations.
        return !overflow;
      });
    },
  };
}
