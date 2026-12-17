/** Single #144 successor. No environment, credentials, SDK or arbitrary selector. */
import type { LocalOwnerWorkerCandidate } from "./localOwnerWorkerFactory.mts";
import { randomUUID, verify, type KeyObject } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { compareStamp, cutoffStamp, digestAcquisition, inspectAcquisitionSeal, validAcquisitionProfile } from "./acquisitionEvidence.mts";
import { privateImportObjectKey, privateImportPriorDigest, validPrivateRetryPredecessor,
  type Generation, type ImportPin, type PriorRetrySnapshot, type Stamp } from "./durableImport.mts";
import { decodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { createPilotFirestore } from "./durableImportFirestore.mts";
import { createQualifiedPrivateWorkoutSummary } from "./qualifiedPrivateWorkoutSummary.mts";

export type PilotGrant = Readonly<{
  pin: ImportPin; workoutId: string; start: number; endBound: number;
  originalDigest: string; retryDigest: string; observeUntil: number;
}>;
// Signed by a separate native authority. Revision advances on EVERY relevant
// owner change (including pending, exclusion, deletion and reversal), not just
// changes to rows returned here. A list hash or max document time is insufficient.
export type NativeSnapshot = Readonly<{
  issuedAt: number;
  owner: string; binding: string; challenge: string; exhausted: true; pending: false; revision: string;
  rows: readonly { id: string; start: number; end: number }[];
}>;
export const nativeApproval = (snapshot: NativeSnapshot) =>
  Buffer.from(JSON.stringify(["runs-pilot-native-complete-v1", snapshot]));
export type PilotAuthority = {
  nativeAnchor: KeyObject;
  current(binding: string, challenge: string, signal: AbortSignal):
    Promise<{ snapshot: NativeSnapshot; signature: Uint8Array } | undefined>;
};
type Ports = PilotAuthority & {
  anchor: KeyObject;
  firestore: Parameters<typeof createPilotFirestore>[0];
  readExact(generation: Generation, limit: 512, signal: AbortSignal): Promise<Uint8Array | undefined>;
};
export const pilotApproval = (grant: PilotGrant) => Buffer.from(JSON.stringify(["runs-pilot-bounded-v2", grant]));
export const withdrawalApproval = (binding: string, receipt: string, until: number) =>
  Buffer.from(JSON.stringify(["withdraw-runs-pilot-v1", binding, receipt, until]));
const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const steps = ["associated", "detail", "fit", "token"];
const validStamp = (s: Stamp) => Number.isSafeInteger(s.seconds) && s.seconds > 0 &&
  Number.isInteger(s.nanoseconds) && s.nanoseconds >= 0 && s.nanoseconds < 1e9;
const publication = (rows: PriorRetrySnapshot, pin: ImportPin, key: string) => {
  const [r, d, w, b] = rows;
  if (!r || !d || !w || !b || r.data.state !== "published" ||
      ![r.data.pin, d.data, w.data.pin, b.data.pin].every(p => equal(p, pin)) ||
      !equal(d.create, d.update) || !equal(w.create, w.update) || !equal(r.update, w.create)) return;
  const g = r.data.generation;
  const seal = inspectAcquisitionSeal(pin, b, r.create);
  if (!g || g.key !== key || typeof g.generation !== "string" || !/^[1-9][0-9]{0,29}$/.test(g.generation) ||
      !equal(g, w.data.generation) || !seal || seal.digest !== g.digest || seal.bytes > 512 ||
      seal.identity !== r.data.acquisitionSeal || seal.identity !== w.data.acquisitionSeal) return;
  const order = [r.create, seal.at, d.create, g.created, w.create];
  if (!order.every((s,i) => validStamp(s) && (!i || compareStamp(order[i-1], s) <= 0)) ||
      compareStamp(w.create, cutoffStamp(pin.cutoff)) >= 0) return;
  return { generation: g, bytes: seal.bytes, revision: w.create, receipt: privateImportPriorDigest(rows) };
};

export function createRunsPilot(input: PilotGrant, signature: Uint8Array, ports: Ports) {
  const grant = structuredClone(input);
  const { pin, workoutId, start, endBound: end, originalDigest, retryDigest, observeUntil } = grant;
  const { anchor, nativeAnchor, current, readExact } = ports;
  const now = ports.firestore.now ?? Date.now;
  const signed = pilotApproval(grant);
  if (anchor.type !== "public" || nativeAnchor.type !== "public" || nativeAnchor.asymmetricKeyType !== "ed25519" ||
      nativeAnchor.equals(anchor) || anchor.asymmetricKeyType !== "ed25519" || !verify(null, signed, anchor, signature) ||
      !validAcquisitionProfile(pin.acquisition) || !equal(pin.acquisition.steps, steps) ||
      ![workoutId, pin.command, pin.dispatch].every(id => typeof id === "string" && uuid.test(id)) ||
      new Set([workoutId, pin.command, pin.dispatch]).size !== 3 ||
      ![originalDigest, retryDigest].every(d => typeof d === "string" && sha.test(d)) ||
      typeof pin.workout !== "string" || !/^[1-9][0-9]{0,18}$/.test(pin.workout) || ![start, end, pin.cutoff, observeUntil].every(Number.isSafeInteger) ||
      start < Date.UTC(2000, 0, 1) || end <= start || end - start > 21600000 || end >= pin.cutoff ||
      observeUntil <= pin.cutoff || observeUntil - pin.cutoff > 900000) throw Error("invalid pilot");
  const binding = digestAcquisition(signed);
  const key = privateImportObjectKey(pin);
  const fresh = (signal: AbortSignal) => {
    const t = now();
    return !signal.aborted && Number.isSafeInteger(t) && t >= end && t < observeUntil;
  };
  async function clear(signal: AbortSignal, upper = end) {
    const requested = now();
    if (!fresh(signal)) return;
    const challenge = randomUUID();
    const proof = await current(binding, challenge, signal);
    if (!proof) return;
    const s = structuredClone(proof.snapshot);
    const observed = now();
    if (!fresh(signal) || !s || s.challenge !== challenge || s.owner !== pin.owner || s.binding !== binding ||
        !Number.isSafeInteger(s.issuedAt) || s.issuedAt < requested || s.issuedAt > observed || observed - requested > 5000 ||
        s.exhausted !== true || s.pending !== false || typeof s.revision !== "string" || !/^[1-9][0-9]{0,39}$/.test(s.revision) ||
        !Array.isArray(s.rows) || proof.signature?.byteLength !== 64 ||
        !verify(null, nativeApproval(s), nativeAnchor, proof.signature)) return;
    const seen = new Set<string>();
    for (const row of s.rows) {
      if (!row || typeof row.id !== "string" || !row.id || seen.has(row.id) || row.id === workoutId ||
          !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) || row.end <= row.start ||
          (row.start < upper && start < row.end)) return;
      seen.add(row.id);
    }
    return { revision: s.revision, rows: digestAcquisition(JSON.stringify(s.rows)) };
  }
  // Never require metadata and FIT clocks to coincide. The signed bound
  // remains conservative and cannot be widened by the returned activity.
  const measuredEnd = (seconds: number) => {
    const actual = start + Math.round(seconds * 1000);
    if (!Number.isSafeInteger(actual) || actual <= start || actual > end) throw Error("outside pilot interval");
    return actual;
  };
  const db = createPilotFirestore(ports.firestore, {
    pin, binding,
    checkHistory(original, retry) {
      const prior = retry[0]?.data.pin;
      return !!prior && !!original[0] && privateImportPriorDigest(original) === originalDigest &&
        privateImportPriorDigest(retry) === retryDigest && prior.owner === pin.owner && prior.account === pin.account &&
        prior.workout !== pin.workout && prior.cutoff < start &&
        new Set([pin.command, pin.dispatch, prior.command, prior.dispatch, original[0].data.pin.command,
          original[0].data.pin.dispatch, workoutId]).size === 7 &&
        validPrivateRetryPredecessor(prior, { priorSnapshotDigest: originalDigest,
          priorObjectKey: privateImportObjectKey(original[0].data.pin) }, original, now()) &&
        !!publication(retry, prior, privateImportObjectKey(original[0].data.pin));
    },
    async admit(signal) {
      return now() >= pin.cutoff - 30000 && now() < pin.cutoff && !!await clear(signal) && now() < pin.cutoff;
    },
  });
  type Accepted = NonNullable<ReturnType<typeof publication>>;
  async function observe(signal: AbortSignal) {
    let accepted: Accepted | undefined;
    await db.inspect((rows, head) => {
      const p = publication(rows, pin, key);
      if (!p || !head || !equal(head.data, { binding, revision: 1, visible: true }) ||
          !equal(head.create, p.revision) || !equal(head.update, head.create)) return false;
      accepted = p;
      return true;
    }, signal);
    return accepted;
  }
  return Object.freeze({
    // Only injected into the existing signed #144 worker, never exposed to the route.
    worker(candidate: Omit<LocalOwnerWorkerCandidate, "store">): LocalOwnerWorkerCandidate {
      if (candidate.retry !== undefined || !equal(candidate.pin, pin) || candidate.workoutStartMs !== start ||
          candidate.observeUntil !== observeUntil || !candidate.importPublicKey.equals(anchor)) throw Error("pilot mismatch");
      const acquire = candidate.acquireCompact;
      return Object.freeze({ ...candidate, store: db.store,
        async acquireCompact(provider: Parameters<typeof acquire>[0], signal: AbortSignal) {
          const bytes = Buffer.from(await acquire(provider, signal));
          const decoded = decodeCompactWorkout({ workoutId: pin.workout, startMs: start }, bytes);
          if (!await clear(signal, measuredEnd(decoded.elapsedSeconds))) throw Error("ineligible pilot");
          return bytes;
        },
      });
    },
    async read(ownerUid: string, signal: AbortSignal) {
      if (ownerUid !== pin.owner || !fresh(signal)) return;
      try {
        const initial = await observe(signal);
        if (!initial || !fresh(signal)) return;
        const project = createQualifiedPrivateWorkoutSummary({
          async readVisible() { return { status: "published", generation: initial.generation }; },
          async readExact(g, limit) {
            const bytes = await readExact(g, limit, signal);
            return bytes?.length === initial.bytes ? bytes : undefined;
          },
        });
        const summary = await project({ ownerUid, selection: { pin, startMs: start },
          qualification: { schema: "garmin-compact-outdoor-v1", owner: ownerUid, account: pin.account,
            fields: ["startUtc", "recordedDistanceM", "timerSeconds", "elapsedSeconds"] } });
        if (!summary?.elapsedSeconds) return;
        const actual = measuredEnd(summary.elapsedSeconds);
        // Authorize at the final private snapshot only if two independent
        // challenge responses prove a single native revision across it.
        const before = await clear(signal, actual);
        if (!before || !equal(initial, await observe(signal)) || !fresh(signal)) return;
        if (!equal(before, await clear(signal, actual)) || !fresh(signal)) return;
        return { workoutId, revision: 1 as const, summary };
      } catch { return; }
    },
    async withdraw(receipt: string, until: number, approval: Uint8Array, signal: AbortSignal) {
      try {
        const t = now();
        if (!sha.test(receipt) || !Number.isSafeInteger(t) || !Number.isSafeInteger(until) ||
            until <= t || until - t > 30000 || !verify(null, withdrawalApproval(binding, receipt, until), anchor, approval)) return false;
        return await db.withdraw((rows, head) => {
          const p = publication(rows, pin, key);
          return !!p && p.receipt === receipt && !!head && equal(head.create, p.revision) && equal(head.update, head.create);
        }, until, signal);
      } catch { return false; } // Unknown acknowledgement never permits replay or reopening.
    },
  });
}
