import { createHash, randomUUID } from "node:crypto";

import type { GarminClient } from "./client";
import {
  GarminExecution, GarminFailure, opaque,
  type GarminAuthority, type GarminBinding, type GarminFailureCode, type GarminScope,
} from "./execution";
import { day, type GarminActivityCandidate, type GarminActivityId } from "./providerResponses";

export type GarminWindow = Readonly<{
  startDate: string;
  endDate: string;
  overlapStart: string;
}>;

export type GarminDiscoveryRequest = Readonly<{
  requestEpoch: string;
  window: GarminWindow;
  initialCursor: 0;
}>;

export type GarminDiscoveryBasis = Readonly<GarminScope & GarminDiscoveryRequest & {
  policyVersion: string;
  pageSize: number;
}>;

export type GarminDisposition = "processed" | "pending" | "held" | "retryable";
export type GarminDispositions = Readonly<Record<GarminDisposition, number>>;

export type GarminDiscoveryJob = Readonly<{
  jobKey: string;
  requestBasis: string;
  basis: GarminDiscoveryBasis;
  correlationId: string;
  revision: number;
  cursor: number;
  pageOrdinal: number;
  dispositions: GarminDispositions;
  inFlightDigest?: string;
  lastStartLocal?: string;
  lastCompleteAt?: number;
}>;

export type GarminCandidateReceipt = Readonly<{
  activityId: GarminActivityId;
  cursor: number;
  identityDigest: string;
  disposition: GarminDisposition;
}>;

export type GarminPageReceipt = Readonly<{
  pageKey: string;
  requestBasis: string;
  pageOrdinal: number;
  cursor: number;
  pageDigest: string;
  returnedCount: number;
  uniqueClaimCount: number;
  dispositions: GarminDispositions;
  nextCursor: number;
  lastStartLocal?: string;
  terminal: boolean;
  completeAt: number;
}>;

export type GarminAcknowledgedPage = Readonly<{
  receipt: GarminPageReceipt;
  rows: readonly GarminActivityCandidate[];
  candidates: readonly GarminCandidateReceipt[];
}>;

type WriteAuthority = Readonly<{ authority: GarminAuthority; binding: GarminBinding; deadline: number }>;

export interface GarminCandidateReceipts {
  read(jobKey: string, activityId: GarminActivityId): Promise<GarminCandidateReceipt | null>;
  // Idempotent, keyed by job and exact source ID. A pending or retryable
  // disposition must reference work durably queued by the implementation.
  // Compare fence, binding, policy, pinned page and expected job revision.
  record(
    writer: WriteAuthority, job: GarminDiscoveryJob, candidate: GarminActivityCandidate, identityDigest: string,
  ): Promise<GarminCandidateReceipt>;
}

export interface GarminDiscoveryState {
  // Atomically claim the active category slot with the fence, or load its
  // existing job. One epoch has one immutable basis, including across takeovers.
  open(writer: WriteAuthority, initial: GarminDiscoveryJob): Promise<GarminDiscoveryJob>;
  readPage(jobKey: string, pageKey: string): Promise<GarminPageReceipt | null>;
  // Store only the validated page's fingerprint before candidate processing.
  // Every mutation compares the current binding, lease, policy, fence, deadline and job revision.
  pinPage(writer: WriteAuthority, expected: GarminDiscoveryJob, pageDigest: string): Promise<GarminDiscoveryJob>;
  // Create an immutable receipt after checking all supplied candidate receipts
  // are durable and match the pinned page, ordinal, scope and dispositions.
  acknowledgePage(
    writer: WriteAuthority, expected: GarminDiscoveryJob, receipt: GarminPageReceipt,
    candidates: readonly GarminCandidateReceipt[],
  ): Promise<void>;
  // CAS the cursor against the acknowledged receipt. For the terminal page,
  // record lastCompleteAt for discovery coverage only.
  advance(writer: WriteAuthority, expected: GarminDiscoveryJob, receipt: GarminPageReceipt): Promise<GarminDiscoveryJob>;
}

type Progress = Readonly<{
  cursor: number;
  acknowledgedPages: number;
  dispositions: GarminDispositions;
}>;

export type GarminDiscoveryResult = Readonly<{
  coverage: "complete" | "incomplete";
  progress?: Progress;
  reason?: GarminFailureCode;
  nextAttemptAt?: number;
}>;

const activeDiscovery = new Set<string>();

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function emptyDispositions(): Record<GarminDisposition, number> {
  return { processed: 0, pending: 0, held: 0, retryable: 0 };
}

function initialJob(execution: GarminExecution, request: GarminDiscoveryRequest): GarminDiscoveryJob {
  const { uid, accountKey, namespace, category, policyVersion } = execution.authority;
  const { requestEpoch, initialCursor } = request;
  const { startDate, endDate, overlapStart } = request.window;
  const { windowDays, pageSize } = execution.limits;
  if (!opaque(requestEpoch) || initialCursor !== 0 || !day(startDate) || !day(endDate) || !day(overlapStart) ||
      overlapStart > startDate || startDate > endDate || Date.parse(endDate) - Date.parse(overlapStart) >= windowDays * 86_400_000) {
    throw new GarminFailure("input");
  }
  const basis = Object.freeze({
    uid, accountKey, namespace, category, requestEpoch, initialCursor,
    policyVersion, pageSize, window: Object.freeze({ startDate, endDate, overlapStart }),
  });
  return {
    basis,
    jobKey: digest(["garmin-discover", uid, accountKey, namespace, category, requestEpoch]),
    requestBasis: digest(basis),
    correlationId: randomUUID(),
    revision: 0,
    cursor: initialCursor,
    pageOrdinal: 0,
    dispositions: emptyDispositions(),
  };
}

export function preparePage(job: GarminDiscoveryJob, rows: readonly GarminActivityCandidate[]) {
  // The provider sorts by local wall time and supplies no secondary sort key.
  // A tie crossing an offset boundary leaves page membership ambiguous.
  if (job.lastStartLocal !== undefined && rows[0]?.startTimeLocal >= job.lastStartLocal) {
    throw new GarminFailure("incomplete");
  }
  let previous = job.lastStartLocal;
  const unique = new Map<GarminActivityId, { candidate: GarminActivityCandidate; identityDigest: string }>();
  const ordered: string[] = [];
  for (const row of rows) {
    if (previous !== undefined && row.startTimeLocal > previous) throw new GarminFailure("incomplete");
    const identityDigest = digest([row.activityId, row.startTimeLocal, row.startTimeGMT, row.typeKey]);
    const prior = unique.get(row.activityId);
    if (prior && prior.identityDigest !== identityDigest) throw new GarminFailure("incomplete");
    unique.set(row.activityId, { candidate: row, identityDigest });
    ordered.push(identityDigest);
    previous = row.startTimeLocal;
  }
  return { pageDigest: digest(ordered), unique, lastStartLocal: previous };
}

function matchesPage(job: GarminDiscoveryJob, receipt: GarminPageReceipt, pageKey: string, pageSize: number) {
  return receipt.pageKey === pageKey && receipt.requestBasis === job.requestBasis &&
    receipt.cursor === job.cursor && receipt.pageOrdinal === job.pageOrdinal && receipt.pageDigest === job.inFlightDigest &&
    Number.isSafeInteger(receipt.returnedCount) && receipt.returnedCount >= 0 && receipt.returnedCount <= pageSize &&
    receipt.terminal === (receipt.returnedCount === 0) && receipt.nextCursor === job.cursor + receipt.returnedCount;
}

/** Reconstruct membership from the exact ordered observed rows and every acknowledged
 * receipt. Digests or a terminal flag alone cannot prove complete membership. */
export function readGarminDiscoveryMembership(job: GarminDiscoveryJob, pages: readonly GarminAcknowledgedPage[],
  pageCap: number, candidateCap: number, throughMs: number, now: number): readonly GarminActivityCandidate[] | undefined {
  if (job.lastCompleteAt === undefined || job.inFlightDigest !== undefined || pages.length < 1 ||
      pages.length > pageCap || pages.length !== job.pageOrdinal || job.basis.initialCursor !== 0 ||
      job.requestBasis !== digest(job.basis) || job.jobKey !== digest(["garmin-discover",
        job.basis.uid, job.basis.accountKey, job.basis.namespace, job.basis.category, job.basis.requestEpoch])) return;
  let current: GarminDiscoveryJob = { ...job, cursor: 0, pageOrdinal: 0, lastStartLocal: undefined };
  const members = new Map<GarminActivityId, GarminActivityCandidate>();
  const totals = emptyDispositions();
  let lastAcknowledged = throughMs;
  for (const { receipt, rows, candidates } of pages) {
    const terminal = current.pageOrdinal === pages.length - 1;
    if (rows.length !== receipt.returnedCount || current.cursor + rows.length > candidateCap ||
        rows.length > job.basis.pageSize || receipt.terminal !== terminal ||
        !Number.isSafeInteger(receipt.completeAt) || receipt.completeAt < lastAcknowledged || receipt.completeAt > now ||
        candidates.length !== receipt.uniqueClaimCount || candidates.length > rows.length) return;
    const observed = preparePage(current, rows);
    const pageKey = digest([current.requestBasis, current.cursor]);
    if (!matchesPage({ ...current, inFlightDigest: observed.pageDigest }, receipt, pageKey, job.basis.pageSize) ||
        observed.unique.size !== candidates.length || receipt.lastStartLocal !== observed.lastStartLocal) return;
    const counts = emptyDispositions();
    for (const row of candidates) {
      const item = observed.unique.get(row.activityId);
      if (!item || members.has(row.activityId) || row.cursor !== current.cursor ||
          row.identityDigest !== item.identityDigest || !Object.hasOwn(counts, row.disposition)) return;
      counts[row.disposition]++;
      members.set(row.activityId, item.candidate);
    }
    for (const key of Object.keys(counts) as GarminDisposition[]) {
      if (counts[key] !== receipt.dispositions[key]) return;
      totals[key] += counts[key];
    }
    lastAcknowledged = receipt.completeAt;
    current = { ...current, cursor: receipt.nextCursor, pageOrdinal: current.pageOrdinal + 1, lastStartLocal: receipt.lastStartLocal };
  }
  if (job.cursor !== current.cursor || job.lastCompleteAt !== lastAcknowledged || job.lastStartLocal !== current.lastStartLocal ||
      (Object.keys(totals) as GarminDisposition[]).some(key => totals[key] !== job.dispositions[key])) return;
  return [...members.values()];
}

function progressOf(job: GarminDiscoveryJob | undefined): Progress | undefined {
  if (!job) return undefined;
  return { cursor: job.cursor, acknowledgedPages: job.pageOrdinal, dispositions: { ...job.dispositions } };
}

export async function discoverGarminActivities(
  client: GarminClient,
  execution: GarminExecution,
  request: GarminDiscoveryRequest,
  state: GarminDiscoveryState,
  candidates: GarminCandidateReceipts,
): Promise<GarminDiscoveryResult> {
  let job: GarminDiscoveryJob | undefined;
  let release: (() => void) | undefined;

  async function write<T>(action: (writer: WriteAuthority) => Promise<T>): Promise<T> {
    const binding = await execution.check();
    return execution.state(() => action({ authority: execution.authority, binding, deadline: execution.deadline }));
  }

  try {
    const initial = initialJob(execution, request);
    const { uid, category } = initial.basis;
    await client.verifyExecution(execution);
    const slot = digest([uid, category]);
    if (activeDiscovery.has(slot)) throw new GarminFailure("busy");
    activeDiscovery.add(slot);
    release = () => { activeDiscovery.delete(slot); };

    const opened = await write(writer => state.open(writer, initial));
    if (opened.jobKey !== initial.jobKey || opened.requestBasis !== initial.requestBasis ||
        digest(opened.basis) !== initial.requestBasis) throw new GarminFailure("state");
    job = opened;
    for (let page = 0; page < execution.limits.pages && job.lastCompleteAt === undefined; page++) {
      const current: GarminDiscoveryJob = job;
      const pageKey = digest([current.requestBasis, current.cursor]);
      await execution.check();
      let receipt = await execution.state(() => state.readPage(current.jobKey, pageKey));
      if (!receipt) {
        const rows = await client.activityPage(execution, {
          startDate: initial.basis.window.overlapStart, endDate: initial.basis.window.endDate,
          start: current.cursor, limit: initial.basis.pageSize,
        });
        const observed = preparePage(current, rows);
        if (current.inFlightDigest !== undefined && current.inFlightDigest !== observed.pageDigest) {
          throw new GarminFailure("incomplete");
        }

        // Validate every candidate before pinning or recording any new disposition.
        const known = new Map<GarminActivityId, GarminCandidateReceipt>();
        for (const [id, { identityDigest }] of observed.unique) {
          const prior = await execution.state(() => candidates.read(current.jobKey, id));
          if (!prior) continue;
          if (prior.activityId !== id || prior.cursor !== current.cursor || prior.identityDigest !== identityDigest) {
            throw new GarminFailure("incomplete");
          }
          known.set(id, prior);
        }

        const pinned = current.inFlightDigest === undefined
          ? await write(writer => state.pinPage(writer, current, observed.pageDigest))
          : current;
        job = pinned;
        const dispositions = emptyDispositions();
        const durable: GarminCandidateReceipt[] = [];
        for (const [id, { candidate, identityDigest }] of observed.unique) {
          const acknowledgment = known.get(id) ?? await write(writer => candidates.record(writer, pinned, candidate, identityDigest));
          if (acknowledgment.activityId !== id || acknowledgment.cursor !== pinned.cursor ||
              acknowledgment.identityDigest !== identityDigest || !Object.hasOwn(dispositions, acknowledgment.disposition)) {
            throw new GarminFailure("state");
          }
          dispositions[acknowledgment.disposition]++;
          durable.push(acknowledgment);
        }
        receipt = {
          pageKey, requestBasis: pinned.requestBasis, pageOrdinal: pinned.pageOrdinal,
          cursor: pinned.cursor, pageDigest: observed.pageDigest, returnedCount: rows.length,
          uniqueClaimCount: durable.length, dispositions, lastStartLocal: observed.lastStartLocal,
          nextCursor: pinned.cursor + rows.length, terminal: rows.length === 0, completeAt: execution.clock.now(),
        };
        const acknowledged = receipt;
        await write(writer => state.acknowledgePage(writer, pinned, acknowledged, durable));
      }

      if (!matchesPage(job, receipt, pageKey, initial.basis.pageSize)) throw new GarminFailure("state");
      const expected: GarminDiscoveryJob = job;
      const durableReceipt = receipt;
      const advanced = await write(writer => state.advance(writer, expected, durableReceipt));
      if (advanced.jobKey !== expected.jobKey || advanced.requestBasis !== expected.requestBasis ||
          advanced.cursor !== durableReceipt.nextCursor || advanced.pageOrdinal !== expected.pageOrdinal + 1 ||
          advanced.revision <= expected.revision || advanced.inFlightDigest !== undefined ||
          advanced.lastCompleteAt !== (durableReceipt.terminal ? durableReceipt.completeAt : undefined)) {
        throw new GarminFailure("state");
      }
      job = advanced;
    }
    if (job.lastCompleteAt === undefined) throw new GarminFailure("budget");
    return { coverage: "complete", progress: progressOf(job) };
  } catch (error) {
    const failure = error instanceof GarminFailure ? error : new GarminFailure("state");
    return { coverage: "incomplete", progress: progressOf(job), reason: failure.code, nextAttemptAt: failure.nextAttemptAt };
  } finally {
    release?.();
  }
}
