import type { DocumentData, Firestore, Transaction } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import type { GarminRetrySnapshot, GarminRetryStore } from "./client";
import type { GarminCandidateReceipts, GarminDiscoveryJob, GarminDiscoveryState, GarminPageReceipt } from "./discovery";
import {
  assertGarminAdmission, GarminFailure, GARMIN_FIXTURE_LIMITS, opaque, sameScope, sameBinding,
  type GarminAdmission, type GarminAdmissionSnapshot, type GarminAuthority, type GarminBinding,
  type GarminLimits, type GarminScope, type GarminUsage,
} from "./execution";
import { activityId } from "./providerResponses";
import { isDigest, sha256 } from "./stagingCodec";

export type GarminFirestoreRole = "control" | "acquisition" | "staging" | "publication" | "reader" | "calculation";
export type GarminFirestoreConfig = Readonly<{
  firestore: Pick<Firestore, "doc" | "runTransaction">;
  scope: GarminScope;
  expectedBinding?: GarminBinding;
  expectedClaimVersions?: readonly string[];
  principal: string;
  role: GarminFirestoreRole;
  approved: true;
  now(): number;
}>;

export type GarminLeaseRow = {
  trackedDispatch?: true;
  scope: GarminScope;
  policyVersion: string;
  enabled: boolean;
  fence: number;
  workerKey: string;
  leaseUntil: number;
  executionId: string;
  deadline: number;
  limits: GarminLimits;
  discoveryJobKey?: string;
};
export type GarminBindingRow = Pick<GarminAdmissionSnapshot, "owner" | "binding" | "continuity"> & {
  claimKeyVersions: readonly string[];
};

type Writer = { authority: GarminAuthority; binding: GarminBinding; deadline: number; signal?: AbortSignal };
export const zeroUsage: GarminUsage = { attempts: 0, retries: 0, bytes: 0 };
const initialRetry: GarminRetrySnapshot = { revision: 0, failures: 0, nextAttemptAt: 0 };

export function ensureGarminState(condition: unknown): asserts condition {
  if (!condition) throw new GarminFailure("state");
}

export function garminDigest(value: unknown) {
  return sha256(JSON.stringify(value));
}

export function garminDocumentId(value: string) {
  if (!opaque(value) || value === "." || value === ".." || /^__.*__$/.test(value)) throw new GarminFailure("input");
  return value;
}

export function garminHashId(value: string) {
  if (!isDigest(value)) throw new GarminFailure("input");
  return value;
}

/** Firestore rejects undefined values by default. Strip optional map fields without dropping nulls. */
export function garminFirestoreData(value: object): DocumentData {
  function clean(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(clean);
    if (item && Object.getPrototypeOf(item) === Object.prototype) {
      return Object.fromEntries(Object.entries(item).filter(([, field]) => field !== undefined)
        .map(([key, field]) => [key, clean(field)]));
    }
    return item;
  }
  return clean(value) as DocumentData;
}

export function createGarminFirestoreAccess(config: GarminFirestoreConfig, role: GarminFirestoreRole) {
  const { firestore, scope, now } = config;
  if (config.approved !== true || config.role !== role || !config.principal || typeof now !== "function" ||
      !firestore || ![scope?.uid, scope?.accountKey, scope?.namespace].every(opaque) || scope.category !== "workouts") {
    throw new GarminFailure("policy");
  }
  const root = `garminPrivate/${garminDocumentId(scope.uid)}`;
  const doc = (subpath: string) => firestore.doc(`${root}/${subpath}`);
  const leaseRef = doc(`syncState/${scope.category}`);
  const bindingRef = doc(`bindings/${garminDigest([scope.accountKey, scope.namespace, scope.category])}`);
  const retryRef = doc(`retryState/${garminDigest([scope.accountKey, scope.namespace, scope.category])}`);
  const executionReceipt = (id: string) => doc(`manualCommands/${garminDigest(["execution", scope, id])}`);
  const job = (id: string) => doc(`jobs/${garminHashId(id)}`);
  const candidate = (jobKey: string, id: string) => doc(`jobs/${garminHashId(jobKey)}/candidates/${garminDigest(activityId(id))}`);
  const page = (jobKey: string, key: string) => doc(`jobs/${garminHashId(jobKey)}/pages/${garminHashId(key)}`);

  function scoped(input: GarminScope) {
    if (!sameScope(input, scope)) throw new GarminFailure("account");
  }

  function assertEnrollment(binding: GarminBindingRow) {
    if (config.expectedBinding && (!binding.continuity || !sameBinding(binding.binding, binding.continuity) ||
        !sameBinding(config.expectedBinding, binding.binding) ||
        !Array.isArray(binding.claimKeyVersions) || !isDeepStrictEqual([...binding.claimKeyVersions].sort(),
          [...(config.expectedClaimVersions ?? [])].sort()))) throw new GarminFailure("continuity");
  }

  async function admission(tx: Transaction, authority: GarminAuthority) {
    scoped(authority);
    const [bindingDoc, leaseDoc] = await tx.getAll(bindingRef, leaseRef);
    const binding = bindingDoc.data() as GarminBindingRow | undefined;
    const lease = leaseDoc.data() as GarminLeaseRow | undefined;
    if (!binding?.owner || !binding.binding) throw new GarminFailure("account");
    scoped(binding.binding);
    assertEnrollment(binding);
    if (!lease?.scope || lease.executionId !== authority.executionId) throw new GarminFailure("lease");
    scoped(lease.scope);
    const snapshot: GarminAdmissionSnapshot = {
      ...binding, workerKey: lease.workerKey, fence: lease.fence,
      policyVersion: lease.policyVersion, enabled: lease.enabled === true, leaseUntil: lease.leaseUntil,
    };
    return { snapshot, claimKeyVersions: binding.claimKeyVersions, lease };
  }

  function checkDeadline(writer: Writer, durableDeadline = writer.deadline) {
    if (writer.signal?.aborted) throw new GarminFailure("cancelled");
    const time = now();
    if (!Number.isSafeInteger(time) || !Number.isSafeInteger(durableDeadline) ||
        !Number.isSafeInteger(writer.deadline) || time >= Math.min(writer.deadline, durableDeadline)) {
      throw new GarminFailure("deadline");
    }
    return time;
  }

  async function mutate<T>(writer: Writer, work: (tx: Transaction, state: Awaited<ReturnType<typeof admission>>,
    authorize: () => number) => Promise<T>, options?: { maxAttempts: number }) {
    scoped(writer.binding);
    checkDeadline(writer);
    return firestore.runTransaction(async tx => {
      checkDeadline(writer);
      const state = await admission(tx, writer.authority);
      const authorize = () => {
        const time = checkDeadline(writer, state.lease.deadline);
        assertGarminAdmission(writer.authority, state.snapshot, time, writer.binding);
        return time;
      };
      authorize();
      const result = await work(tx, state, authorize);
      // Every callback attempt must authorize before handing the writes to Firestore.
      // Firestore serializes those writes with the current binding and lease.
      authorize();
      return result;
    }, options);
  }

  return { scope, doc, leaseRef, bindingRef, retryRef, executionReceipt, job, candidate, page, scoped, assertEnrollment, admission, mutate };
}

export function createGarminFirestoreAcquisition(config: GarminFirestoreConfig) {
  const { firestore, now } = config;
  const access = createGarminFirestoreAccess(config, "acquisition");
  const { leaseRef, retryRef, job, page, candidate, mutate } = access;
  // Retrying a counter mutation after an ambiguous commit could apply it twice.
  const counterAttempt = { maxAttempts: 1 };

  const admission: GarminAdmission = {
    async inspect(authority) {
      return firestore.runTransaction(async tx => (await access.admission(tx, authority)).snapshot, { readOnly: true });
    },
    async debit(authority, binding, deadline, limits, debit) {
      return mutate({ authority, binding, deadline }, async (tx, { lease }) => {
        ensureGarminState(isDeepStrictEqual(lease.limits, limits) &&
          (Object.keys(GARMIN_FIXTURE_LIMITS) as (keyof GarminLimits)[]).every(key =>
            Number.isSafeInteger(limits[key]) && limits[key] > 0 && limits[key] <= GARMIN_FIXTURE_LIMITS[key]));
        const attempts = debit.attempts ?? 0;
        const retries = debit.retries ?? 0;
        const bytes = debit.bytes ?? 0;
        ensureGarminState([attempts, retries, bytes].every(x => Number.isSafeInteger(x) && x >= 0) &&
          attempts <= 1 && retries <= 1 && [attempts, retries, bytes].filter(Boolean).length === 1);
        const usageRef = access.doc(`executionUsage/${garminDocumentId(authority.executionId)}`);
        const [usageDoc, retryDoc] = await tx.getAll(usageRef, retryRef);
        const usage = (usageDoc.data() as GarminUsage | undefined) ?? zeroUsage;
        const retry = (retryDoc.data() as GarminRetrySnapshot | undefined) ?? initialRetry;
        ensureGarminState([usage.attempts, usage.retries, usage.bytes, retry.nextAttemptAt].every(Number.isSafeInteger));
        if (attempts && (usage.bytes >= limits.transferredBytes || retry.nextAttemptAt > now() ||
            retry.blockedCredentialVersion === binding.credentialVersion)) return null;
        const next = { attempts: usage.attempts + attempts, retries: usage.retries + retries, bytes: usage.bytes + bytes };
        if (next.attempts > limits.attempts || next.retries > limits.retries) return null;
        ensureGarminState(Number.isSafeInteger(next.bytes));
        tx.set(usageRef, next);
        return next.bytes <= limits.transferredBytes ? next : null;
      }, counterAttempt);
    },
  };

  const retry: GarminRetryStore = {
    async read(scope) {
      access.scoped(scope);
      return (await retryRef.get()).data() as GarminRetrySnapshot | undefined ?? initialRetry;
    },
    async update(authority, binding, deadline, effect) {
      return mutate({ authority, binding, deadline }, async tx => {
        const before = (await tx.get(retryRef)).data() as GarminRetrySnapshot | undefined ?? initialRetry;
        const revision = before.revision + 1;
        let next: GarminRetrySnapshot;
        switch (effect.kind) {
          case "defer":
            ensureGarminState(Number.isSafeInteger(effect.nextAttemptAt));
            next = { ...before, revision, failures: Math.min(5, before.failures + 1),
              nextAttemptAt: Math.max(before.nextAttemptAt, effect.nextAttemptAt) };
            break;
          case "block":
            next = { ...before, revision, blockedCredentialVersion: binding.credentialVersion };
            break;
          case "success":
            if (before.revision !== effect.expectedRevision || before.nextAttemptAt > now()) return before;
            next = { ...before, revision, failures: 0, nextAttemptAt: 0 };
        }
        tx.set(retryRef, next);
        return next;
      }, counterAttempt);
    },
  };

  async function current(tx: Transaction, lease: GarminLeaseRow, expected: GarminDiscoveryJob) {
    access.scoped(expected.basis);
    const stored = (await tx.get(job(expected.jobKey))).data();
    ensureGarminState(lease.discoveryJobKey === expected.jobKey && isDeepStrictEqual(stored, garminFirestoreData(expected)));
  }

  function validPage(expected: GarminDiscoveryJob, receipt: GarminPageReceipt) {
    return receipt.pageKey === garminDigest([expected.requestBasis, expected.cursor]) &&
      receipt.requestBasis === expected.requestBasis && receipt.pageOrdinal === expected.pageOrdinal &&
      receipt.cursor === expected.cursor && receipt.pageDigest === expected.inFlightDigest &&
      Number.isSafeInteger(receipt.returnedCount) && receipt.returnedCount >= 0 &&
      receipt.returnedCount <= expected.basis.pageSize && receipt.nextCursor === expected.cursor + receipt.returnedCount &&
      receipt.terminal === (receipt.returnedCount === 0);
  }

  const discovery: GarminDiscoveryState = {
    async open(writer, initial) {
      return mutate(writer, async (tx, { lease }) => {
        const { uid, accountKey, namespace, category, requestEpoch } = initial.basis;
        access.scoped(initial.basis);
        ensureGarminState(initial.basis.policyVersion === lease.policyVersion && initial.basis.pageSize === lease.limits.pageSize &&
          initial.jobKey === garminDigest(["garmin-discover", uid, accountKey, namespace, category, requestEpoch]) &&
          initial.requestBasis === garminDigest(initial.basis) && initial.revision === 0);
        if (lease.discoveryJobKey && lease.discoveryJobKey !== initial.jobKey) {
          const active = (await tx.get(job(lease.discoveryJobKey))).data() as GarminDiscoveryJob | undefined;
          if (!active || active.lastCompleteAt === undefined) throw new GarminFailure("busy");
        }
        const ref = job(initial.jobKey);
        const existing = (await tx.get(ref)).data() as GarminDiscoveryJob | undefined;
        ensureGarminState(!existing || existing.requestBasis === initial.requestBasis);
        if (!existing) tx.create(ref, garminFirestoreData(initial));
        if (lease.discoveryJobKey !== initial.jobKey) tx.update(leaseRef, { discoveryJobKey: initial.jobKey });
        return existing ?? initial;
      });
    },
    async readPage(jobKey, pageKey) {
      return (await page(jobKey, pageKey).get()).data() as GarminPageReceipt | undefined ?? null;
    },
    pinPage(writer, expected, inFlightDigest) {
      return mutate(writer, async (tx, { lease }) => {
        await current(tx, lease, expected);
        ensureGarminState(isDigest(inFlightDigest) && expected.inFlightDigest === undefined && expected.lastCompleteAt === undefined);
        const next = { ...expected, inFlightDigest, revision: expected.revision + 1 };
        tx.set(job(expected.jobKey), garminFirestoreData(next));
        return next;
      });
    },
    acknowledgePage(writer, expected, receipt, candidates) {
      return mutate(writer, async (tx, { lease }) => {
        await current(tx, lease, expected);
        ensureGarminState(validPage(expected, receipt) && candidates.length === receipt.uniqueClaimCount &&
          candidates.length <= receipt.returnedCount && new Set(candidates.map(row => row.activityId)).size === candidates.length);
        const counts = { processed: 0, held: 0, pending: 0, retryable: 0 };
        const ref = page(expected.jobKey, receipt.pageKey);
        const [prior, ...rows] = await tx.getAll(ref, ...candidates.map(row => candidate(expected.jobKey, row.activityId)));
        rows.forEach((row, index) => {
          const expectedReceipt = candidates[index];
          ensureGarminState(expectedReceipt.cursor === expected.cursor && Object.hasOwn(counts, expectedReceipt.disposition) &&
            isDeepStrictEqual(row.data()?.receipt, expectedReceipt));
          counts[expectedReceipt.disposition]++;
        });
        ensureGarminState(isDeepStrictEqual(counts, receipt.dispositions));
        const data = garminFirestoreData(receipt);
        if (prior.exists) ensureGarminState(isDeepStrictEqual(prior.data(), data));
        else tx.create(ref, data);
      });
    },
    advance(writer, expected, receipt) {
      return mutate(writer, async (tx, { lease }) => {
        await current(tx, lease, expected);
        const durable = await tx.get(page(expected.jobKey, receipt.pageKey));
        ensureGarminState(validPage(expected, receipt) && isDeepStrictEqual(durable.data(), garminFirestoreData(receipt)));
        const dispositions = {
          processed: expected.dispositions.processed + receipt.dispositions.processed,
          pending: expected.dispositions.pending + receipt.dispositions.pending,
          held: expected.dispositions.held + receipt.dispositions.held,
          retryable: expected.dispositions.retryable + receipt.dispositions.retryable,
        };
        const next = { ...expected, dispositions, revision: expected.revision + 1, pageOrdinal: expected.pageOrdinal + 1,
          cursor: receipt.nextCursor, lastStartLocal: receipt.lastStartLocal, inFlightDigest: undefined,
          lastCompleteAt: receipt.terminal ? receipt.completeAt : undefined };
        tx.set(job(expected.jobKey), garminFirestoreData(next));
        return next;
      });
    },
  };

  const candidates: GarminCandidateReceipts = {
    async read(jobKey, id) {
      return (await candidate(jobKey, id).get()).data()?.receipt ?? null;
    },
    record(writer, expected, item, identityDigest) {
      return mutate(writer, async (tx, { lease }) => {
        await current(tx, lease, expected);
        ensureGarminState(isDigest(expected.inFlightDigest) && identityDigest ===
          garminDigest([item.activityId, item.startTimeLocal, item.startTimeGMT, item.typeKey]));
        const ref = candidate(expected.jobKey, item.activityId);
        const existing = (await tx.get(ref)).data();
        if (existing) {
          ensureGarminState(existing.receipt?.cursor === expected.cursor && existing.receipt.identityDigest === identityDigest);
          return existing.receipt;
        }
        const receipt = { activityId: item.activityId, cursor: expected.cursor, identityDigest, disposition: "pending" } as const;
        tx.create(ref, { receipt, item: { ...item }, state: "queued" });
        return receipt;
      });
    },
  };
  return { admission, retry, discovery, candidates };
}
