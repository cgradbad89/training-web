import { randomUUID } from "node:crypto";
import type { Firestore } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import { addDaysToKey, zonedDateKey } from "@/lib/hubWeek";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import type { GarminRetrySnapshot } from "./client";
import type { GarminDiscoveryJob, GarminDiscoveryRequest } from "./discovery";
import { assertGarminAdmission, GarminFailure, GARMIN_FIXTURE_LIMITS, opaque, sameBinding, sameScope, type GarminAuthority, type GarminLimits } from "./execution";
import { createGarminFirestoreAccess, ensureGarminState, garminDigest, garminFirestoreData, garminHashId,
  type GarminBindingRow, type GarminFirestoreConfig, type GarminLeaseRow } from "./firestoreState";
import { isGarminManualRequestId, type GarminCancellationOutcome, type GarminWorkoutStatus } from "./manualWorkoutStatus";
import type { GarminCandidateOutcome, GarminManualControl, GarminManualQueue, GarminManualRun } from "./manualWorkoutSync";
import { day, type GarminActivityCandidate } from "./providerResponses";
import type { GarminStagingReceipt } from "./staging";

type ManualJob = { key: string; request: GarminDiscoveryRequest; invocations: number; authority: GarminAuthority };
type Status = GarminWorkoutStatus & { active?: string; paused?: boolean };
const candidateHoldReasons: Record<Extract<GarminCandidateOutcome, { state: "held" }>["holdReason"], true> = {
  strength: true, pilates: true, hiit: true, cycling: true, "structured-running": true, treadmill: true, multisession: true, activity: true,
  "source-mismatch": true, "resource-limit": true, "fit-evidence": true, "provider-unavailable": true, "publication-review": true,
};
type ExecutionReceipt = {
  state: "running" | "ended" | "completed" | "cancelled";
  key?: string;
  fence?: number;
  published?: true;
};

function cancellationOutcome(receipt?: ExecutionReceipt): GarminCancellationOutcome {
  if (receipt?.state === "completed") return "completed-before-cancellation";
  if (receipt?.state !== "cancelled") return "unknown";
  return receipt.published ? "published-before-cancellation" : "cancelled";
}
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
  const { doc, bindingRef, leaseRef, retryRef, executionReceipt, assertEnrollment } = createGarminFirestoreAccess(config, "control");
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
    async begin(uid, action, requestId, signal, dispatchId) {
      assertOwner(uid);
      if (!isGarminManualRequestId(requestId)) throw new GarminFailure("input");
      if (dispatchId !== undefined && (action === "pause" || !isGarminManualRequestId(dispatchId))) throw new GarminFailure("input");
      const executionId = dispatchId ?? randomUUID();
      const execution = dispatchId ? executionReceipt(dispatchId) : undefined;
      const workerKey = randomUUID();
      const deadline = now() + limits.durationMs;
      ensureGarminState(Number.isSafeInteger(deadline));
      return firestore.runTransaction(async tx => {
        if (signal.aborted) throw new GarminFailure("cancelled");
        if (action !== "pause" && now() >= deadline) throw new GarminFailure("deadline");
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
        if (execution && (await tx.get(execution)).exists) return { status: current };
        if (replay.exists) {
          if (replay.data()?.action !== action) throw new GarminFailure("input");
          return { status: current };
        }
        const fence = (lease?.fence ?? 0) + 1;
        ensureGarminState(Number.isSafeInteger(fence) && fence > 0);
        if (signal.aborted) throw new GarminFailure("cancelled");
        if (action !== "pause" && now() >= deadline) throw new GarminFailure("deadline");
        if (action === "pause") {
          if (lease?.trackedDispatch && lease.enabled) {
            const activeExecution = executionReceipt(lease.executionId);
            const receipt = (await tx.get(activeExecution)).data() as ExecutionReceipt | undefined;
            ensureGarminState(receipt?.state === "running" && receipt.fence === lease.fence &&
              receipt.key === status?.active);
            if (signal.aborted) throw new GarminFailure("cancelled");
            tx.update(activeExecution, { state: "cancelled" });
          }
          if (lease) tx.update(leaseRef, { enabled: false, fence, leaseUntil: 0 });
          const paused: Status = { ...status, active: current.state === "completed" || current.issue === "review" ? undefined : status?.active,
            paused: true, state: "paused", issue: undefined };
          tx.set(statusRef, garminFirestoreData(paused));
          tx.create(request, { action, acceptedAt: time });
          return { status: statusOf(paused, lease, retry) };
        }
        assertEnrollment(binding);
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
        const authorizedAt = now();
        if (signal.aborted) throw new GarminFailure("cancelled");
        if (!Number.isSafeInteger(authorizedAt) || authorizedAt >= deadline) throw new GarminFailure("deadline");
        const run: GarminManualRun = { key, request: requestBasis, authority, binding: binding.binding, deadline, limits };
        const durableJob: ManualJob = { key, request: requestBasis, invocations: resume ? active.invocations + 1 : 1, authority };
        const durableLease: GarminLeaseRow = { ...authority, scope, limits, enabled: true, deadline, leaseUntil: deadline,
          trackedDispatch: execution ? true : undefined,
          discoveryJobKey: resume ? lease?.discoveryJobKey : undefined };
        const running: Status = { state: "running", active: key, paused: false, lastAttemptAt: time, lastSuccessAt: status?.lastSuccessAt };
        if (resume) tx.set(jobRef(key), garminFirestoreData(durableJob));
        else tx.create(jobRef(key), garminFirestoreData(durableJob));
        tx.set(leaseRef, garminFirestoreData(durableLease));
        tx.set(statusRef, garminFirestoreData(running));
        tx.create(request, { action, key, acceptedAt: authorizedAt });
        if (execution) tx.create(execution, { key, fence, state: "running" });
        return { status: statusOf(running, durableLease), run };
      });
    },
    async finish(run, outcome) {
      if (!sameScope(run.authority, scope)) throw new GarminFailure("account");
      if (now() >= run.deadline) return;
      await firestore.runTransaction(async tx => {
        if (now() >= run.deadline) return;
        const [bindingDoc, leaseDoc, statusDoc] = await tx.getAll(bindingRef, leaseRef, statusRef);
        const binding = bindingDoc.data() as GarminBindingRow | undefined;
        const lease = leaseDoc.data() as GarminLeaseRow | undefined;
        const status = statusDoc.data() as Status | undefined;
        if (!binding || !lease?.scope || !sameScope(lease.scope, scope) ||
            lease.executionId !== run.authority.executionId || lease.fence !== run.authority.fence ||
            status?.active !== run.key || status.paused || status.state !== "running") return;
        const execution = lease.trackedDispatch ? executionReceipt(lease.executionId) : undefined;
        const receipt = execution ? (await tx.get(execution)).data() as ExecutionReceipt | undefined : undefined;
        ensureGarminState(!execution || (receipt?.state === "running" && receipt.key === run.key && receipt.fence === lease.fence));
        const time = now();
        if (!Number.isSafeInteger(time) || !Number.isSafeInteger(lease.deadline) ||
            time >= Math.min(run.deadline, lease.deadline)) return;
        try {
          assertGarminAdmission(run.authority, { ...binding, ...lease }, time, run.binding);
        } catch (error) {
          if (error instanceof GarminFailure) return;
          throw error;
        }
        const state = receipt?.published && outcome.state === "failed" ? "partial" : outcome.state;
        const revised: Status = { ...status, state,
          issue: outcome.issue,
          lastSuccessAt: state === "completed" ? time : status.lastSuccessAt };
        if (execution) tx.update(execution, { state: state === "completed" ? "completed" : "ended" });
        tx.set(statusRef, garminFirestoreData(revised));
        tx.update(leaseRef, { enabled: false, leaseUntil: 0 });
      });
    },
    async cancel(uid, dispatchId) {
      assertOwner(uid);
      if (!isGarminManualRequestId(dispatchId)) throw new GarminFailure("input");
      const execution = executionReceipt(dispatchId);
      try {
        return await firestore.runTransaction(async tx => {
          const [bindingDoc, leaseDoc, statusDoc, receiptDoc] = await tx.getAll(bindingRef, leaseRef, statusRef, execution);
          const binding = bindingDoc.data() as GarminBindingRow | undefined;
          if (!binding) return "unknown";
          assertOwner(uid, binding);
          const receipt = receiptDoc.data() as ExecutionReceipt | undefined;
          const outcome = cancellationOutcome(receipt);
          if (outcome !== "unknown") return outcome;
          const lease = leaseDoc.data() as GarminLeaseRow | undefined;
          const status = statusDoc.data() as Status | undefined;
          if (lease?.executionId === dispatchId && lease.enabled) {
            ensureGarminState(sameScope(lease.scope, scope) && lease.trackedDispatch &&
              receipt?.state === "running" && receipt.fence === lease.fence &&
              status?.active === receipt.key && status?.state === "running" &&
              Number.isSafeInteger(lease.fence + 1));
            tx.update(leaseRef, { enabled: false, fence: lease.fence + 1, leaseUntil: 0 });
            tx.set(statusRef, garminFirestoreData({ ...status, state: "partial", issue: "interrupted" }));
          }
          // This also covers cancellation arriving before admission. Only this dispatch
          // is tombstoned, so another request or a later explicit Resume can still run.
          if (receipt) tx.update(execution, { state: "cancelled" });
          else tx.create(execution, { state: "cancelled" });
          return cancellationOutcome({ ...receipt, state: "cancelled" });
        }, { maxAttempts: 3 });
      } catch (error) {
        if (error instanceof GarminFailure) throw error;
        // The commit acknowledgement may have been lost. Only a durable, scoped
        // receipt can distinguish that case from an unresolved cancellation.
        return firestore.runTransaction(async tx => {
          const [bindingDoc, receiptDoc] = await tx.getAll(bindingRef, execution);
          const binding = bindingDoc.data() as GarminBindingRow | undefined;
          if (!binding) return "unknown";
          assertOwner(uid, binding);
          return cancellationOutcome(receiptDoc.data() as ExecutionReceipt | undefined);
        }, { readOnly: true }).catch(() => "unknown" as const);
      }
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
        ensureGarminState(outcome.state === "published" || (outcome.state === "held" &&
          typeof outcome.holdReason === "string" && Object.hasOwn(candidateHoldReasons, outcome.holdReason)));
        ensureGarminState(lease.discoveryJobKey === jobKey);
        const ref = access.candidate(jobKey, item.activityId);
        const old = (await tx.get(ref)).data();
        ensureGarminState(old && isDeepStrictEqual(old.item, item) && (old.state === "queued" || old.state === outcome.state));
        if (old.state === "queued") tx.update(ref, outcome.state === "held" ?
          { state: "held", holdReason: outcome.holdReason } : { state: "published" });
        else if (outcome.state === "held" && old.holdReason !== undefined) ensureGarminState(old.holdReason === outcome.holdReason);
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
