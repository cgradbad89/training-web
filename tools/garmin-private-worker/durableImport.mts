// Detached private import state machine. It never writes Training Web history.
import { acquisitionScope, compactMaxBytes, digestAcquisition, inspectAcquisitionSeal, validAcquisitionProfile,
  type AcquisitionProfile } from "./acquisitionEvidence.mts";
import type { AcquisitionBudgetRow } from "./durableImportBudget.mts";
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";

export const PRIVATE_IMPORT_TARGET = Object.freeze({
  project: "malignant-metro", database: "training-garmin-private", operation: "POST private-import",
});
const keys = ["owner", "account", "workout", "command", "dispatch", "cutoff"] as const;
export type ImportPin = Readonly<{
  owner: string; account: string; workout: string; command: string; dispatch: string; cutoff: number;
  acquisition?: AcquisitionProfile
}>;
export type PrivateImportRetry = Readonly<{ priorSnapshotDigest: string; priorObjectKey: string }>;
export type Stamp = Readonly<{ seconds: number; nanoseconds: number }>;
export type Generation = Readonly<{ key: string; generation: string; digest: string; created: Stamp }>;
type ReceiptState = "admitted" | "dispatched" | "cancelled" | "published" | "quarantined";
export type Receipt = Readonly<{ pin: ImportPin; state: ReceiptState; generation?: Generation; acquisitionSeal?: string }>;
export type Witness = Readonly<{ pin: ImportPin; generation: Generation; acquisitionSeal?: string }>;
export type Doc<T> = Readonly<{ data: T; create: Stamp; update: Stamp }>;
export interface PrivateImportTransaction {
  readAcquisitionBudget(): Promise<Doc<AcquisitionBudgetRow> | undefined>;
  createAcquisitionBudget(row: AcquisitionBudgetRow): void;
  putAcquisitionBudget(row: AcquisitionBudgetRow): void;
  readReceipt(): Promise<Doc<Receipt> | undefined>;
  readDispatch(): Promise<Doc<ImportPin> | undefined>;
  createDispatch(pin: ImportPin): void;
  readWitness(): Promise<Doc<Witness> | undefined>;
  createReceipt(receipt: Receipt): void;
  putReceipt(receipt: Receipt): void;
  createWitness(witness: Witness): void;
}
export interface PrivateImportStore {
  // Writers never automatically rerun this callback (including on ABORTED).
  run<T>(owner: string, write: boolean, fn: (tx: PrivateImportTransaction) => Promise<T>, commitBefore?: number, operationSignal?: AbortSignal): Promise<T>;
}
export interface PrivateImportPorts<T> {
  // Detached ports must start synchronously on invocation, not queue or retry.
  // They must not write to shared paths. Blob is immutable, private, create-only.
  acquire(pin: ImportPin): Promise<T>;
  create(key: string, payload: T): Promise<Generation>;
  // Exact-generation metadata only. Never resolve "latest". No list or retry.
  stat(key: string, generation: string): Promise<Generation | undefined>;
}
export type ImportStatus = "missing" | "pending" | "cancelled" | "quarantined" | "quarantine-observed" | "published";
const scope = /^[A-Za-z0-9_-]{1,128}$/;
const digest = /^[a-f0-9]{64}$/;
const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function stamp(value: unknown): value is Stamp {
  const s = value as Partial<Stamp> | undefined;
  return !!s && Number.isSafeInteger(s.seconds) && Number.isInteger(s.nanoseconds) &&
    s.nanoseconds! >= 0 && s.nanoseconds! < 1e9;
}
const diff = (a: Stamp, b: Stamp) => a.seconds - b.seconds || a.nanoseconds - b.nanoseconds;
const time = (ms: number): Stamp => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6 });
function validPin(pin: ImportPin): boolean {
  return !!pin && Object.keys(pin).length === keys.length + (Object.hasOwn(pin, "acquisition") ? 1 : 0) &&
    keys.every(k => Object.hasOwn(pin, k)) && (!Object.hasOwn(pin, "acquisition") || validAcquisitionProfile(pin.acquisition)) &&
    [pin.owner, pin.account, pin.workout].every(v => typeof v === "string" && scope.test(v)) &&
    [pin.command, pin.dispatch].every(v => typeof v === "string" && id.test(v)) &&
    Number.isSafeInteger(pin.cutoff) && pin.cutoff > 0;
}
// Unprofiled signatures are retained only for isolated synthetic legacy fixtures.
const canonical = (pin: ImportPin) => JSON.stringify([
  pin.acquisition ? "training-web-private-import-profiled-v1" : "training-web-private-import-v1",
  PRIVATE_IMPORT_TARGET.project, PRIVATE_IMPORT_TARGET.database, PRIVATE_IMPORT_TARGET.operation,
  ...JSON.parse(acquisitionScope(pin)) as unknown[],
]);
export function validPrivateImportRetry(value: unknown): value is PrivateImportRetry {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).join(",") !== "priorSnapshotDigest,priorObjectKey") return false;
  const r = value as PrivateImportRetry;
  return typeof r.priorSnapshotDigest === "string" && digest.test(r.priorSnapshotDigest) &&
    typeof r.priorObjectKey === "string" && /^private-import\/[a-f0-9]{64}$/.test(r.priorObjectKey);
}
export const privateImportObjectKey = (pin: ImportPin) =>
  "private-import/" + createHash("sha256").update(canonical(pin)).digest("hex");
export function privateImportApprovalBytes(pin: ImportPin, retry?: PrivateImportRetry): Buffer {
  return Buffer.from(retry ? JSON.stringify(["training-web-one-private-retry-v1", canonical(pin),
    retry.priorSnapshotDigest, retry.priorObjectKey]) : canonical(pin));
}
export type PriorRetrySnapshot = readonly [
  Doc<Receipt> | undefined, Doc<ImportPin> | undefined, Doc<Witness> | undefined, Doc<AcquisitionBudgetRow> | undefined,
];
export function privateImportPriorDigest(snapshot: PriorRetrySnapshot) {
  return digestAcquisition(JSON.stringify(["training-web-private-retry-predecessor-v1",
    ...snapshot.map(d => d ? [d.data, d.create.seconds, d.create.nanoseconds, d.update.seconds, d.update.nanoseconds] : null)]));
}
const match = (candidate: ImportPin, pin: ImportPin) => validPin(candidate) && canonical(candidate) === canonical(pin);
const docBefore = (d: Doc<unknown>, cutoff: number) => stamp(d.create) && stamp(d.update) &&
  diff(d.create, d.update) === 0 && diff(d.create, time(cutoff)) < 0;

// Exact predecessor only, observed in the SAME Firestore transaction as each retry transaction.
export function validPrivateRetryPredecessor(pin: ImportPin, retry: PrivateImportRetry,
  snapshot: PriorRetrySnapshot, now: number): boolean {
  try {
    const [receipt, dispatch, publication, budget] = snapshot;
    if (!validPrivateImportRetry(retry) || !receipt || !dispatch || publication || !budget ||
        receipt.data.state !== "quarantined" || Object.hasOwn(receipt.data, "generation") ||
        !stamp(receipt.create) || !stamp(receipt.update)) return false;
    const prior = receipt.data.pin;
    if (!validPin(prior) || !validPin(pin) || !prior.acquisition || !pin.acquisition ||
        !Number.isSafeInteger(now) || now < prior.cutoff || prior.cutoff >= pin.cutoff ||
        prior.owner !== pin.owner || prior.account !== pin.account || prior.workout !== pin.workout ||
        new Set([prior.command, prior.dispatch, pin.command, pin.dispatch]).size !== 4 ||
        !docBefore(dispatch, prior.cutoff) || !match(dispatch.data, prior) ||
        diff(receipt.create, dispatch.create) >= 0 || diff(receipt.update, dispatch.create) <= 0 ||
        diff(receipt.update, time(prior.cutoff)) >= 0) return false;
    const seal = inspectAcquisitionSeal(prior, budget, receipt.create);
    return !!seal && seal.bytes <= 512 && diff(seal.at, dispatch.create) <= 0 &&
      privateImportObjectKey(prior) === retry.priorObjectKey && privateImportPriorDigest(snapshot) === retry.priorSnapshotDigest;
  } catch { return false; }
}

export function createDurablePrivateImport<T>(config: {
  pin: ImportPin; signature: Uint8Array; publicKey: KeyObject | string;
  store: PrivateImportStore; ports: PrivateImportPorts<T>; now?: () => number;
  retry?: PrivateImportRetry;
  acquisitionBudget?: { acknowledgedSeal(bytes: Uint8Array): string | undefined };
}) {
  const pin = Object.freeze({ ...config.pin, ...(config.pin.acquisition ? { acquisition: Object.freeze({
    authorityDigest: config.pin.acquisition.authorityDigest, steps: Object.freeze([...config.pin.acquisition.steps]),
  }) } : {}) });
  const publicKey = typeof config.publicKey === "string" ? createPublicKey(config.publicKey) : config.publicKey;
  if (!validPin(pin) || (config.retry !== undefined && (!pin.acquisition || !validPrivateImportRetry(config.retry))) || publicKey.asymmetricKeyType !== "ed25519" ||
      !verify(null, privateImportApprovalBytes(pin, config.retry), publicKey, config.signature)) throw new Error("invalid private import policy");
  const { store, ports, now = Date.now } = config;
  const key = config.retry?.priorObjectKey ?? privateImportObjectKey(pin);
  let locallyCancelled = false;
  let cutoffObserved = false;
  let admissionUncertain = false;
  const before = () => {
    const current = now();
    if (!Number.isSafeInteger(current) || current < 0 || current >= pin.cutoff) cutoffObserved = true;
    return !cutoffObserved;
  };
  const open = () => !locallyCancelled && !admissionUncertain && before();
  const same = (input: ImportPin) => match(input, pin);
  const validGeneration = (g: Generation | undefined): g is Generation => !!g && g.key === key &&
    typeof g.generation === "string" && /^[1-9][0-9]{0,29}$/.test(g.generation) &&
    typeof g.digest === "string" && digest.test(g.digest) && stamp(g.created);
  const exact = (a: Generation, b: Generation | undefined) => validGeneration(b) && a.generation === b.generation &&
    a.digest === b.digest && diff(a.created, b.created) === 0;

  async function quarantine(generation?: Generation) {
    try {
      if (!before()) return;
      await store.run(pin.owner, true, async tx => {
        const r = await tx.readReceipt();
        if (!before() || !r || !same(r.data.pin) || !["admitted", "dispatched", "quarantined"].includes(r.data.state)) return;
        const known = r.data.generation ?? generation;
        if (r.data.state === "quarantined" && (!generation || r.data.generation)) return;
        tx.putReceipt({ pin, state: "quarantined", ...(known ? { generation: known } : {}) });
      }, pin.cutoff);
    } catch {
      // The existing admission/dispatch remains spent. Ambiguity is never a retry signal.
    }
  }

  async function read(input: ImportPin): Promise<{ status: ImportStatus; generation?: Generation }> {
    if (!same(input)) return { status: "missing" };
    try {
      const result = await store.run(pin.owner, false, async tx => {
        const r = await tx.readReceipt();
        const dispatch = await tx.readDispatch();
        const witness = await tx.readWitness();
        const budget = await tx.readAcquisitionBudget();
        if (!r) return { status: dispatch || witness || budget || admissionUncertain || !before() ? "quarantined" : "missing" } as const;
        if (!same(r.data.pin) || (budget && !same(budget.data.pin))) return { status: "quarantined" } as const;
        if (r.data.state === "cancelled") return { status: dispatch || witness ? "quarantined" : "cancelled" } as const;
        if (r.data.state === "admitted" || r.data.state === "dispatched") {
          const consistent = !witness && (r.data.state === "admitted" ? !dispatch : !!dispatch && same(dispatch.data));
          return { status: consistent && before() ? "pending" : "quarantined" } as const;
        }
        if (r.data.state !== "published") return { status: "quarantined" } as const;
        const g = r.data.generation;
        if (!validGeneration(g) || !witness || !same(witness.data.pin) || !exact(g, witness.data.generation) ||
            !docBefore(witness, pin.cutoff) || !dispatch || !same(dispatch.data) ||
            !docBefore(dispatch, pin.cutoff) || diff(dispatch.create, g.created) > 0 || !stamp(r.update) || diff(r.update, witness.create) !== 0 ||
            !stamp(r.create) || diff(r.create, g.created) > 0 ||
            diff(g.created, witness.create) > 0 || diff(g.created, time(pin.cutoff)) >= 0) {
          return { status: "quarantined" } as const;
        }
        if (pin.acquisition) {
          const seal = inspectAcquisitionSeal(pin, budget, r.create);
          if (!seal || r.data.acquisitionSeal !== seal.identity || witness.data.acquisitionSeal !== seal.identity ||
              seal.digest !== g.digest || diff(seal.at, dispatch.create) > 0) return { status: "quarantined" } as const;
        }
        return { status: "published", generation: g } as const;
      });
      if (result.status === "published" && result.generation) {
        // The object is selected only by the immutable generation evidenced by both commit timestamps.
        if (!exact(result.generation, await ports.stat(key, result.generation.generation)) ||
            !exact(result.generation, await ports.stat(key, result.generation.generation))) return { status: "quarantined" };
      }
      return result;
    } catch { return { status: "quarantined" }; }
  }

  return {
    status: read,
    async cancel(input: ImportPin): Promise<ImportStatus> {
      if (!same(input)) return "missing";
      locallyCancelled = true;
      if (!before()) return (await read(input)).status;
      try {
        return await store.run(pin.owner, true, async tx => {
          const r = await tx.readReceipt();
          const marker = await tx.readDispatch();
          const witness = await tx.readWitness();
          const budget = await tx.readAcquisitionBudget();
          if (!before() || (r && !same(r.data.pin)) || (!r && (marker || witness || budget))) return "quarantined";
          if (!r) tx.createReceipt({ pin, state: "cancelled" });
          else if (r.data.state === "admitted") tx.putReceipt({ pin, state: "cancelled" });
          else if (r.data.state === "dispatched") tx.putReceipt({ pin, state: "quarantined", ...(r.data.generation ? { generation: r.data.generation } : {}) });
          else if (r.data.state === "cancelled" && !marker && !witness) return "cancelled";
          else return "quarantined";
          return r?.data.state === "dispatched" ? "quarantined" : "cancelled";
        }, pin.cutoff);
      } catch { return "quarantined"; }
    },
    async import(input: ImportPin): Promise<ImportStatus> {
      if (!same(input)) return "missing";
      if (pin.acquisition && typeof config.acquisitionBudget?.acknowledgedSeal !== "function") return "quarantined";
      if (!open()) return (await read(input)).status;
      let generation: Generation | undefined;
      let ownsAdmission = false;
      let admissionSettled = false;
      try {
        const fresh = await store.run(pin.owner, true, async tx => {
          const r = await tx.readReceipt();
          const dispatch = await tx.readDispatch();
          const witness = await tx.readWitness();
          const budget = await tx.readAcquisitionBudget();
          if (r || dispatch || witness || budget || !open()) return false;
          tx.createReceipt({ pin, state: "admitted" });
          return true;
        }, pin.cutoff);
        admissionSettled = true;
        if (!fresh) return (await read(input)).status;
        ownsAdmission = true;
        const admitted = await store.run(pin.owner, false, async tx => {
          const r = await tx.readReceipt();
          const marker = await tx.readDispatch();
          const witness = await tx.readWitness();
          const budget = await tx.readAcquisitionBudget();
          return !!r && !marker && !witness && !budget && same(r.data.pin) && r.data.state === "admitted" && docBefore(r, pin.cutoff);
        });
        if (!admitted || !open()) { await quarantine(); return "quarantined"; }
        let payload: T = await ports.acquire(pin);
        let compact: { digest: string; bytes: number; session: string } | undefined;
        if (pin.acquisition) {
          if (!(payload instanceof Uint8Array) || payload.byteLength < 1 || payload.byteLength > compactMaxBytes) {
            await quarantine(); return "quarantined";
          }
          const snapshot = Uint8Array.from(payload);
          const session = config.acquisitionBudget?.acknowledgedSeal(snapshot);
          if (!session) { await quarantine(); return "quarantined"; }
          compact = { digest: digestAcquisition(snapshot), bytes: snapshot.byteLength, session };
          payload = snapshot as T;
        }
        if (!open()) { await quarantine(); return "quarantined"; }
        const dispatch = await store.run(pin.owner, true, async tx => {
          const r = await tx.readReceipt();
          const marker = await tx.readDispatch();
          const witness = await tx.readWitness();
          const budget = await tx.readAcquisitionBudget();
          if (!r || marker || witness || !same(r.data.pin) || !open() || r.data.state !== "admitted" || !docBefore(r, pin.cutoff)) return false;
          const seal = pin.acquisition ? inspectAcquisitionSeal(pin, budget, r.create) : undefined;
          if (pin.acquisition && (!seal || !compact || seal.digest !== compact.digest || seal.bytes !== compact.bytes || seal.session !== compact.session)) return false;
          if (!pin.acquisition && budget && (!same(budget.data.pin) || budget.data.closed)) return false;
          tx.createDispatch(pin);
          const acquisitionSeal = seal?.identity;
          tx.putReceipt({ pin, state: "dispatched", ...(acquisitionSeal ? { acquisitionSeal } : {}) });
          return { acquisitionSeal };
        }, pin.cutoff);
        if (!dispatch) { await quarantine(); return (await read(input)).status; }
        const dispatchStamp = await store.run(pin.owner, false, async tx => {
          const r = await tx.readReceipt();
          const marker = await tx.readDispatch();
          const witness = await tx.readWitness();
          const budget = await tx.readAcquisitionBudget();
          if (pin.acquisition && r && marker) {
            const seal = inspectAcquisitionSeal(pin, budget, r.create);
            if (!seal || r.data.acquisitionSeal !== seal.identity || dispatch.acquisitionSeal !== seal.identity ||
                diff(seal.at, marker.create) > 0) return undefined;
          }
          return r && !witness && same(r.data.pin) && r.data.state === "dispatched" && stamp(r.update) && marker &&
            same(marker.data) && docBefore(marker, pin.cutoff) && diff(marker.create, r.update) === 0 ? r.update : undefined;
        });
        if (!dispatchStamp || !open()) { await quarantine(); return "quarantined"; }
        const g = await ports.create(key, payload);
        if (validGeneration(g)) generation = g;
        if (!generation || !open() || (compact && generation.digest !== compact.digest) || diff(generation.created, dispatchStamp) < 0 ||
            diff(generation.created, time(pin.cutoff)) >= 0 ||
            !exact(generation, await ports.stat(key, generation.generation))) {
          await quarantine(generation);
          return "quarantined";
        }
        const publishGeneration = generation;
        await store.run(pin.owner, true, async tx => {
          const r = await tx.readReceipt();
          const witness = await tx.readWitness();
          if (pin.acquisition && r) {
            const seal = inspectAcquisitionSeal(pin, await tx.readAcquisitionBudget(), r.create);
            if (!seal || seal.identity !== dispatch.acquisitionSeal || seal.identity !== r.data.acquisitionSeal ||
                seal.digest !== publishGeneration.digest || diff(seal.at, dispatchStamp) > 0) {
              throw new Error("missing durable acquisition seal");
            }
          }
          if (!r || !same(r.data.pin) || r.data.state !== "dispatched" || witness ||
              !stamp(r.update) || diff(r.update, dispatchStamp) !== 0 || !open()) {
            throw new Error("closed publication fence");
          }
          const evidence = dispatch.acquisitionSeal ? { acquisitionSeal: dispatch.acquisitionSeal } : {};
          tx.createWitness({ pin, generation: publishGeneration, ...evidence });
          tx.putReceipt({ pin, state: "published", generation: publishGeneration, ...evidence });
        }, pin.cutoff);
        return (await read(input)).status;
      } catch {
        if (!admissionSettled) admissionUncertain = true;
        if (ownsAdmission) await quarantine(generation);
        return "quarantined";
      }
    },
    // Read-only reconciliation reports stable evidence without changing durable state or rearming.
    async reconcile(input: ImportPin, expected: Generation): Promise<ImportStatus> {
      if (!same(input)) return "missing";
      if (before() || !validGeneration(expected)) return "quarantined";
      try {
        const a = await ports.stat(key, expected.generation);
        const b = await ports.stat(key, expected.generation);
        if (!exact(expected, a) || !exact(expected, b)) return "quarantined";
        return await store.run(pin.owner, false, async tx => {
          const r = await tx.readReceipt();
          if (!r || !same(r.data.pin) || !["dispatched", "quarantined", "published"].includes(r.data.state) ||
              (r.data.generation && !exact(r.data.generation, expected))) return "quarantined";
          const marker = await tx.readDispatch();
          if (!marker || !same(marker.data) || !docBefore(marker, pin.cutoff) || diff(marker.create, expected.created) > 0) return "quarantined";
          const witness = await tx.readWitness();
          if (r.data.state === "published" || witness) {
            if (r.data.state !== "published" || !r.data.generation || !witness || !same(witness.data.pin) || !exact(expected, witness.data.generation) ||
                !stamp(witness.create) || !stamp(witness.update) || diff(witness.create, witness.update) !== 0 ||
                !stamp(r.update) || diff(r.update, witness.create) !== 0 ||
                diff(witness.create, time(pin.cutoff)) < 0 ||
                diff(expected.created, witness.create) > 0) return "quarantined";
          }
          if (pin.acquisition && r.data.state === "published") {
            const seal = inspectAcquisitionSeal(pin, await tx.readAcquisitionBudget(), r.create);
            if (!seal || r.data.acquisitionSeal !== seal.identity || witness?.data.acquisitionSeal !== seal.identity ||
                seal.digest !== expected.digest || diff(seal.at, marker.create) > 0) return "quarantined";
          }
          return "quarantine-observed";
        });
      } catch { return "quarantined"; }
    }
  };
}
