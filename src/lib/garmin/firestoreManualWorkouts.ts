import { randomUUID } from "node:crypto";
import type { Firestore } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import { addDaysToKey, zonedDateKey } from "@/lib/hubWeek";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import type { GarminRetrySnapshot } from "./client";
import type { GarminDiscoveryJob, GarminDiscoveryRequest } from "./discovery";
import { GarminFailure, GARMIN_FIXTURE_LIMITS, opaque, sameBinding, sameScope, type GarminAuthority, type GarminLimits } from "./execution";
import { createGarminFirestoreAccess, ensureGarminState, garminDigest, garminFirestoreData, garminHashId,
  type GarminBindingRow, type GarminFirestoreConfig, type GarminLeaseRow } from "./firestoreState";
import { isGarminManualRequestId, type GarminWorkoutStatus } from "./manualWorkoutStatus";
import type { GarminCandidateOutcome, GarminManualControl, GarminManualQueue, GarminManualRun } from "./manualWorkoutSync";
import { day, type GarminActivityCandidate } from "./providerResponses";
import type { GarminStagingReceipt } from "./staging";

type ManualJob = { key: string; request: GarminDiscoveryRequest; invocations: number; authority: GarminAuthority };
type Status = GarminWorkoutStatus & { active?: string; paused?: boolean };
type Config = GarminFirestoreConfig & {
  policyVersion: string;
  limits: GarminLimits;
  windowDays: number;
  /** Optional server-pinned US Eastern end date for a bounded private pilot. */
  fixedEndDate?: string;
  maxInvocations: number;
};


/** Durable single-owner control port. No scheduler or default datastore. */
export function createGarminFirestoreManualControl(config: Config): GarminManualControl {
  const { scope, firestore, now, policyVersion, windowDays, maxInvocations, fixedEndDate } = config;
  const limits = Object.freeze({ ...config.limits });
  const { doc, bindingRef, leaseRef, retryRef } = createGarminFirestoreAccess(config, "control");
  if ((fixedEndDate !== undefined && !day(fixedEndDate)) ||
      !opaque(policyVersion) || !Number.isSafeInteger(maxInvocations) || maxInvocations < 1 || maxInvocations > 8 ||
      !Number.isSafeInteger(windowDays) || windowDays < 1 || windowDays > limits.windowDays ||
      !(Object.keys(GARMIN_FIXTURE_LIMITS) as (keyof GarminLimits)[]).every(key =>
        Number.isSafeInteger(limits[key]) && limits[key] > 0 && limits[key] <= GARMIN_FIXTURE_LIMITS[key])) {
    throw new GarminFailure("policy");
  }
  const statusRef = doc("manualStatus/workouts");
  const jobRef = (key: string) => doc(`manualJobs/${garminHashId(key)}`);
  const commandRef = (requestId: string) => doc(`manualCommands/${garminDigest([scope.namespace, scope.accountKey, requestId])}`);

  function assertOwner(uid: string, row?: GarminBindingRow) {
    if (uid !== scope.uid || (row && (!sameScope(row.binding, scope) || row.owner.uid !== uid ||
        !isAuthorizedTrainingUser(row.owner.email, row.owner.emailVerified)))) throw new GarminFailure("owner");
  }

  function statusOf(status: Status | undefined, lease: GarminLeaseRow | undefined, retry?: GarminRetrySnapshot): GarminWorkoutStatus {
    const time = now();
    const expires = lease?.leaseUntil ?? 0;
    const expired = status?.state === "running" && expires <= time;
    return { state: expired ? "partial" : status?.state ?? "idle", lastAttemptAt: status?.lastAttemptAt,
      lastSuccessAt: status?.lastSuccessAt, issue: expired ? "interrupted" : status?.issue,
      nextAttemptAt: retry && retry.nextAttemptAt > time ? retry.nextAttemptAt : undefined };
  }

  return {
    async status(uid) {
      assertOwner(uid);
      return firestore.runTransaction(async tx => {
        const [binding, status, lease, retry] = await tx.getAll(bindingRef, statusRef, leaseRef, retryRef);
        const row = binding.data() as GarminBindingRow | undefined;
        if (!row) return { state: "disconnected" };
        assertOwner(uid, row);
        return statusOf(status.data() as Status | undefined, lease.data() as GarminLeaseRow | undefined,
          retry.data() as GarminRetrySnapshot | undefined);
      }, { readOnly: true });
    },
    async begin(uid, action, requestId, signal) {
      assertOwner(uid);
      if (!isGarminManualRequestId(requestId)) throw new GarminFailure("input");
      const executionId = randomUUID();
      const workerKey = randomUUID();
      return firestore.runTransaction(async tx => {
        if (signal.aborted) throw new GarminFailure("cancelled");
        const request = commandRef(requestId);
        const [bindingDoc, statusDoc, leaseDoc, retryDoc, replay] = await tx.getAll(bindingRef, statusRef, leaseRef, retryRef, request);
        const binding = bindingDoc.data() as GarminBindingRow | undefined;
        if (!binding) return { status: { state: "disconnected" } as const };
        assertOwner(uid, binding);
        const status = statusDoc.data() as Status | undefined;
        const lease = leaseDoc.data() as GarminLeaseRow | undefined;
        const retry = retryDoc.data() as GarminRetrySnapshot | undefined;
        const time = now();
        ensureGarminState(Number.isSafeInteger(time) && (!lease || sameScope(lease.scope, scope)));
        const current = statusOf(status, lease, retry);
        if (replay.exists) {
          if (replay.data()?.action !== action) throw new GarminFailure("input");
          return { status: current };
        }
        const fence = (lease?.fence ?? 0) + 1;
        ensureGarminState(Number.isSafeInteger(fence) && fence > 0);
        if (signal.aborted) throw new GarminFailure("cancelled");
        if (action === "pause") {
          if (lease) tx.update(leaseRef, { enabled: false, fence, leaseUntil: 0 });
          const paused: Status = { ...status, active: current.state === "completed" || current.issue === "review" ? undefined : status?.active,
            paused: true, state: "paused", issue: undefined };
          tx.set(statusRef, garminFirestoreData(paused));
          tx.create(request, { action, acceptedAt: time });
          return { status: statusOf(paused, lease, retry) };
        }
        if (lease?.enabled && lease.leaseUntil > time) {
          tx.create(request, { action, observedAt: time });
          return { status: { ...current, state: "running" } as const };
        }
        if (status?.paused && action === "sync") {
          tx.create(request, { action, observedAt: time });
          return { status: current };
        }
        if (!binding.continuity || !sameBinding(binding.binding, binding.continuity) ||
            retry?.blockedCredentialVersion === binding.binding.credentialVersion) {
          return { status: { ...current, state: "failed", issue: "connection" } as const };
        }
        if (current.nextAttemptAt !== undefined) return { status: { ...current, issue: "cooldown" } as const };

        const active = status?.active ? (await tx.get(jobRef(status.active))).data() as ManualJob | undefined : undefined;
        ensureGarminState(!status?.active || active?.key === status.active);
        const resumable = active && active.authority.policyVersion === policyVersion && current.issue !== "review" && ["failed", "partial", "paused"].includes(current.state);
        if (action === "resume" && !resumable) {
          if (!status?.paused) return { status: current };
          const idle: Status = { ...status, active: undefined, paused: false, state: "idle", issue: undefined };
          tx.set(statusRef, garminFirestoreData(idle));
          tx.create(request, { action, acceptedAt: time });
          return { status: statusOf(idle, lease, retry) };
        }
        if (action === "sync" && resumable && active.invocations < maxInvocations) return { status: current };
        if (action === "resume" && resumable && active.invocations >= maxInvocations) {
          // Unpause the category for a fresh bounded Sync Now after the old invocation budget is exhausted.
          const ended: Status = { ...status, active: undefined, paused: false, state: "failed", issue: "budget" };
          tx.set(statusRef, garminFirestoreData(ended));
          tx.create(request, { action, acceptedAt: time });
          return { status: statusOf(ended, lease, retry) };
        }
        if (signal.aborted) throw new GarminFailure("cancelled");
        const resume = action === "resume" && !!resumable;
        const key = resume ? active.key : garminDigest(["manual-workout", scope, requestId]);
        const today = zonedDateKey(new Date(time));
        const endDate = fixedEndDate ?? today;
        if (!resume && endDate > today) throw new GarminFailure("policy");
        const startDate = addDaysToKey(endDate, 1 - windowDays);
        const requestBasis: GarminDiscoveryRequest = resume ? active.request : {
          requestEpoch: key, window: { startDate, endDate, overlapStart: startDate }, initialCursor: 0,
        };
        const authority = { ...scope, policyVersion, workerKey, executionId, fence };
        const deadline = time + limits.durationMs;
        const run: GarminManualRun = { key, request: requestBasis, authority, deadline, limits };
        const durableJob: ManualJob = { key, request: requestBasis, invocations: resume ? active.invocations + 1 : 1, authority };
        const durableLease: GarminLeaseRow = { ...authority, scope, limits, enabled: true, deadline, leaseUntil: deadline,
          discoveryJobKey: resume ? lease?.discoveryJobKey : undefined };
        const running: Status = { state: "running", active: key, paused: false, lastAttemptAt: time, lastSuccessAt: status?.lastSuccessAt };
        if (resume) tx.set(jobRef(key), garminFirestoreData(durableJob));
        else tx.create(jobRef(key), garminFirestoreData(durableJob));
        tx.set(leaseRef, garminFirestoreData(durableLease));
        tx.set(statusRef, garminFirestoreData(running));
        tx.create(request, { action, key, acceptedAt: time });
        return { status: statusOf(running, durableLease), run };
      });
    },
    async finish(run, outcome) {
      if (!sameScope(run.authority, scope)) throw new GarminFailure("account");
      return firestore.runTransaction(async tx => {
        const [leaseDoc, statusDoc] = await tx.getAll(leaseRef, statusRef);
        const lease = leaseDoc.data() as GarminLeaseRow | undefined;
        const status = statusDoc.data() as Status | undefined;
        if (lease?.executionId !== run.authority.executionId || lease?.fence !== run.authority.fence ||
            status?.active !== run.key || status.paused || status.state !== "running") return;
        const time = now();
        const expired = time >= run.deadline;
        const revised: Status = { ...status, state: expired ? "partial" : outcome.state,
          issue: expired ? "interrupted" : outcome.issue,
          lastSuccessAt: outcome.state === "completed" && !expired ? time : status.lastSuccessAt };
        tx.set(statusRef, garminFirestoreData(revised));
        tx.update(leaseRef, { enabled: false, leaseUntil: 0 });
      });
    },
  };
}

export function createGarminFirestoreManualQueue(config: GarminFirestoreConfig & {
  firestore: GarminFirestoreConfig["firestore"] & Pick<Firestore, "collection">;
}): GarminManualQueue {
  const { firestore, scope } = config;
  const access = createGarminFirestoreAccess(config, "acquisition");

  return {
    pending(context, limit) {
      return access.mutate(context, async (tx, { lease }) => {
        const jobKey = lease.discoveryJobKey;
        ensureGarminState(jobKey && Number.isSafeInteger(limit) && limit > 0 && limit <= lease.limits.pageSize);
        const parent = (await tx.get(access.job(jobKey))).data() as GarminDiscoveryJob | undefined;
        ensureGarminState(parent?.lastCompleteAt !== undefined && sameScope(parent.basis, scope));
        const candidates = firestore.collection(`${access.job(jobKey).path}/candidates`);
        const queued = await tx.get(candidates.where("state", "==", "queued").limit(limit + 1));
        const held = await tx.get(candidates.where("state", "==", "held").limit(1));
        const published = await tx.get(candidates.where("state", "==", "published").limit(1));
        const items = queued.docs.slice(0, limit).map(doc => doc.data().item as GarminActivityCandidate);
        return { jobKey, items, more: queued.size > limit, held: held.size, published: published.size > 0 };
      });
    },
    record(context, jobKey, item, outcome: GarminCandidateOutcome) {
      return access.mutate(context, async (tx, { lease }) => {
        ensureGarminState(lease.discoveryJobKey === jobKey);
        const ref = access.candidate(jobKey, item.activityId);
        const old = (await tx.get(ref)).data();
        ensureGarminState(old && isDeepStrictEqual(old.item, item) && (old.state === "queued" || old.state === outcome));
        if (old.state === "queued") tx.update(ref, { state: outcome });
      });
    },
    writeStageReceipt(context, key, receipt) {
      return access.mutate(context, async (tx, { lease }) => {
        ensureGarminState(lease.discoveryJobKey === receipt.jobKey && sameScope(receipt.scope, scope));
        const ref = access.doc(`stagingReceipts/${garminHashId(key)}`);
        const [prior, acquired] = await tx.getAll(ref, access.candidate(receipt.jobKey, receipt.activityId));
        ensureGarminState(acquired.data()?.state === "queued");
        const data = garminFirestoreData({ ...receipt, executionId: lease.executionId });
        if (prior.exists) ensureGarminState(isDeepStrictEqual(data, prior.data()));
        else tx.create(ref, data);
      });
    },
    readStageReceipt(context, key) {
      return access.mutate(context, async (tx, { lease }) => {
        const receipt = (await tx.get(access.doc(`stagingReceipts/${garminHashId(key)}`))).data() as
          (GarminStagingReceipt & { executionId: GarminAuthority["executionId"] }) | undefined;
        if (receipt?.executionId === lease.executionId && receipt.jobKey === lease.discoveryJobKey && sameScope(receipt.scope, scope)) return receipt;
      });
    },
  };
}
