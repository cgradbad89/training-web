import type { GarminClient, GarminOriginal } from "./client";
import { resolveGarminClaim } from "./canonicalClaims";
import type { GarminCanonicalState, GarminClaimKeys, GarminPublicationJob } from "./canonicalState";
import { discoverGarminActivities, type GarminCandidateReceipts, type GarminDiscoveryRequest, type GarminDiscoveryState } from "./discovery";
import { GarminExecution, GarminFailure, sameBinding,
  type GarminAdmission, type GarminAuthority, type GarminBinding, type GarminClock, type GarminLimits } from "./execution";
import type { FitDecodeResult } from "./fitIntake";
import { classifyGarminActivity } from "./activityKinds";
import type { FitActivityHoldReason } from "./fitNormalization";
import { garminDigest } from "./firestoreState";
import type { GarminCancellationOutcome, GarminManualAction, GarminManualIssue, GarminWorkoutStatus } from "./manualWorkoutStatus";
import type { GarminActivityCandidate, GarminActivityDetail, GarminAssociatedWorkout } from "./providerResponses";
import { applyGarminPublication } from "./publication";
import { garminManifestDigest } from "./publicationSummary";
import { stageGarminDetail, stagingContext, type GarminStagingContext, type GarminStagingReader, type GarminStagingReceipt,
  type GarminStagingWriterStorage } from "./staging";
import { verifiedGarminEvidence } from "./stagingCodec";

export type GarminManualRun = Readonly<{
  key: string;
  request: GarminDiscoveryRequest;
  authority: GarminAuthority;
  binding: GarminBinding;
  deadline: number;
  limits: GarminLimits;
}>;
type HoldReason = FitActivityHoldReason | "activity" | "source-mismatch" | "resource-limit" |
  "fit-evidence" | "provider-unavailable" | "publication-review";
export type GarminCandidateOutcome = { state: "published" } | { state: "held"; holdReason: HoldReason };

const held = (holdReason: HoldReason): GarminCandidateOutcome => ({ state: "held", holdReason });
export type GarminManualOutcome = { state: "completed" | "partial" | "failed"; issue?: GarminManualIssue };

export interface GarminManualControl {
  status(uid: string): Promise<GarminWorkoutStatus>;
  begin(uid: string, action: GarminManualAction, requestId: string, signal: AbortSignal, dispatchId?: string): Promise<{
    status: GarminWorkoutStatus;
    run?: GarminManualRun;
  }>;
  finish(run: GarminManualRun, outcome: GarminManualOutcome): Promise<void>;
  cancel(uid: string, dispatchId: string): Promise<GarminCancellationOutcome>;
}

export interface GarminManualQueue {
  pending(context: GarminStagingContext, limit: number): Promise<{ jobKey: string; items: readonly GarminActivityCandidate[]; more: boolean; held: number; published: boolean }>;
  record(context: GarminStagingContext, jobKey: string, item: GarminActivityCandidate, outcome: GarminCandidateOutcome): Promise<void>;
  writeStageReceipt(context: GarminStagingContext, key: string, receipt: GarminStagingReceipt): Promise<void>;
  readStageReceipt(context: GarminStagingContext, key: string): Promise<GarminStagingReceipt | undefined>;
}

type Dependencies = Readonly<{
  ownerUid: string;
  control: GarminManualControl;
  queue: GarminManualQueue;
  admission: GarminAdmission;
  clock: GarminClock;
  client: GarminClient;
  discovery: GarminDiscoveryState;
  candidates: GarminCandidateReceipts;
  /** The runtime supplies an authorized decoder and independent activity classification. */
  decode(input: { original: GarminOriginal; detail: GarminActivityDetail; associated: GarminAssociatedWorkout[]; signal: AbortSignal }):
    Promise<{ result: FitDecodeResult; verifiedOutdoor: boolean }>;
  staging: GarminStagingWriterStorage;
  stagedDetail: GarminStagingReader;
  publication: GarminCanonicalState & {
    prepare(context: GarminStagingContext, key: string, value: GarminPublicationJob): Promise<boolean>;
  };
  keys: GarminClaimKeys;
  /** Separate stage-write permission in addition to the persisted acquisition receipt. */
  authorizeStage(context: GarminStagingContext, key: string): Promise<boolean>;
}>;

export interface GarminOwnerOperations {
  readonly ownerUid: string;
  status(): Promise<GarminWorkoutStatus>;
  command(action: GarminManualAction, requestId: string, signal: AbortSignal, dispatchId?: string): Promise<GarminWorkoutStatus>;
  cancel?(dispatchId: string): Promise<GarminCancellationOutcome>;
}

function issue(error: unknown): GarminManualIssue {
  if (!(error instanceof GarminFailure)) return "storage";
  if (error.code === "deferred") return "cooldown";
  if (error.code === "budget") return "budget";
  if (["cancelled", "deadline", "lease"].includes(error.code)) return "interrupted";
  if (["token", "owner", "account", "continuity", "policy", "unauthorized", "forbidden"].includes(error.code)) return "connection";
  return "storage";
}

/** An awaited, bounded invocation. Durable admission and recovery belong to the control and queue ports. */
export function createGarminManualWorkoutSync(deps: Dependencies): GarminOwnerOperations {
  async function process(execution: GarminExecution, jobKey: string, item: GarminActivityCandidate): Promise<GarminCandidateOutcome> {
    // This legacy manual path imports outdoor runs only. Added kinds use D27.
    const kind = classifyGarminActivity(item.typeKey);
    if (kind !== "outdoor_run") return held(kind === "treadmill_run" ? "treadmill" : kind ?? "activity");
    const { uid, accountKey, namespace, category } = execution.authority;
    const scope = { uid, accountKey, namespace, category };
    const ref = { ...scope, activityId: item.activityId };
    const detail = await deps.client.activityDetail(execution, ref);
    if (detail.typeKey !== item.typeKey || detail.startTimeLocal.slice(0, 19) !== item.startTimeLocal.replace(" ", "T") ||
        detail.startTimeGMT.slice(0, 19) !== item.startTimeGMT.replace(" ", "T") ||
        detail.manualActivity !== false || !detail.timeZone || detail.isOriginal === false) return held("source-mismatch");
    const associated = await deps.client.associatedWorkouts(execution, ref);
    if (associated.length) return held("structured-running");
    const original = await deps.client.originalActivity(execution, ref);
    let decoded: Awaited<ReturnType<Dependencies["decode"]>>;
    try {
      decoded = await execution.wait(() => deps.decode({ original, detail, associated, signal: execution.signal }));
    } finally {
      original.bytes.fill(0);
    }
    if (decoded.result.status === "rejected" && ["cancelled", "timeout", "worker", "busy", "decoder-unavailable"].includes(decoded.result.code)) {
      throw new GarminFailure(decoded.result.code === "cancelled" ? "cancelled" : decoded.result.code === "timeout" ? "deadline" : "state");
    }
    if (decoded.result.status !== "normalized") {
      if (decoded.result.code === "limit") return held("resource-limit");
      if (decoded.result.status === "held" && decoded.result.code === "activity") return held(decoded.result.reason ?? "activity");
      return held("fit-evidence");
    }
    if (!decoded.verifiedOutdoor) return held("activity");

    const context = await stagingContext(execution);
    const activityKey = garminDigest(["garmin-private-stage", uid, accountKey, namespace, item.activityId]);
    const receipt: GarminStagingReceipt = {
      scope, jobKey, activityId: item.activityId, evidence: verifiedGarminEvidence(decoded.result.evidence),
      source: { activityKey, sourceDate: detail.startTimeLocal.slice(0, 10), sourceTimeZone: detail.timeZone },
    };
    const receiptKey = garminDigest([jobKey, item.activityId, execution.authority.executionId, receipt.evidence.normalizedSha256]);
    await execution.state(() => deps.queue.writeStageReceipt(context, receiptKey, receipt));
    const candidate = await stageGarminDetail({
      authorize: async (context, key) => await deps.authorizeStage(context, key) ? deps.queue.readStageReceipt(context, key) : undefined,
      storage: deps.staging,
    }, execution, { receiptKey, activityId: item.activityId, result: decoded.result });
    if (candidate.status !== "staged") {
      if (["cancelled", "deadline"].includes(candidate.code)) execution.guard();
      if (candidate.code === "limit") return held("resource-limit");
      throw new GarminFailure("state");
    }

    const expectedRevision = await execution.state(() => deps.publication.transact(context, tx => {
      const claim = resolveGarminClaim(tx, context, item.activityId, deps.keys);
      if (!claim) return;
      return claim.existing ? (tx.getHead(claim.existing.canonicalKey)?.revision ?? 0) : 0;
    }));
    if (expectedRevision === undefined) return held("publication-review");
    const manifest = candidate.manifest;
    const manifestDigest = garminManifestDigest(manifest);
    const { workerKey, fence, policyVersion, executionId } = execution.authority;
    const key = garminDigest([jobKey, item.activityId, executionId, manifestDigest, expectedRevision]);
    const ready = await execution.state(() => deps.publication.prepare(context, key, { action: "publish", verifiedOutdoor: true,
      scope, activityId: item.activityId, workerKey, fence, policyVersion, expectedRevision, detail,
      stage: { generation: manifest.generation, activityKey, manifestDigest },
    }));
    if (!ready) throw new GarminFailure("state");
    const result = await applyGarminPublication({ keys: deps.keys, state: deps.publication, stagedDetail: deps.stagedDetail }, execution, key);
    if (result.status === "held") return held("publication-review");
    if (result.status === "failed") throw new GarminFailure(result.reason === "stale" ? "lease" : "state");
    return { state: "published" };
  }

  async function run(work: GarminManualRun, signal: AbortSignal): Promise<GarminManualOutcome> {
    let madeProgress = false;
    try {
      const execution = new GarminExecution(work.authority, deps.admission, deps.clock, work.limits, signal, work.deadline);
      if (!sameBinding(await execution.check(), work.binding)) throw new GarminFailure("continuity");
      const discovered = await discoverGarminActivities(deps.client, execution, work.request, deps.discovery, deps.candidates);
      if (discovered.coverage !== "complete") {
        const failure = new GarminFailure(discovered.reason ?? "state");
        return { state: discovered.progress ? "partial" : "failed", issue: issue(failure) };
      }
      const context = await stagingContext(execution);
      const pending = await execution.state(() => deps.queue.pending(context, work.limits.pageSize));
      let heldCount = pending.held;
      madeProgress = pending.published;
      for (const item of pending.items) {
        execution.guard();
        let result: GarminCandidateOutcome;
        try {
          result = await process(execution, pending.jobKey, item);
        } catch (error) {
          if (!(error instanceof GarminFailure) || error.code !== "unavailable") throw error;
          result = held("provider-unavailable");
        }
        if (result.state === "held") heldCount++;
        else madeProgress = true;
        await execution.state(() => deps.queue.record(context, pending.jobKey, item, result));
      }
      if (pending.more) return { state: "partial", issue: "budget" };
      return heldCount ? { state: "partial", issue: "review" } : { state: "completed" };
    } catch (error) {
      return { state: madeProgress ? "partial" : "failed", issue: issue(error) };
    }
  }

  const ownerUid = deps.ownerUid;
  return {
    ownerUid,
    status: () => deps.control.status(ownerUid),
    cancel: dispatchId => deps.control.cancel(ownerUid, dispatchId),
    async command(action, requestId, signal, dispatchId) {
      const accepted = await deps.control.begin(ownerUid, action, requestId, signal, dispatchId);
      if (!accepted.run) return accepted.status;
      const outcome = await run(accepted.run, signal);
      await deps.control.finish(accepted.run, outcome);
      return deps.control.status(ownerUid);
    },
  };
}
