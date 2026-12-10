import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { GarminActivityId } from "./providerResponses";
import { activityId } from "./providerResponses";
import { allocateGarminClaim, resolveGarminClaim } from "./canonicalClaims";
import type {
  GarminCanonicalState, GarminCanonicalTransaction, GarminClaim, GarminClaimKeys,
  GarminPublicationContent, GarminPublicationHead, GarminPublicationJob, GarminPublicationResult, HistoricalReview,
} from "./canonicalState";
import { assertGarminAdmission, GarminExecution, GarminFailure, opaque, sameScope } from "./execution";
import { candidateSummary, garminManifestDigest, garminNormalizationRevision, garminSourceRevision } from "./publicationSummary";
import { readGarminStagedDetail, stagingContext } from "./staging";
import type { GarminStagingContext, GarminStagingReader } from "./staging";
import { isDigest } from "./stagingCodec";

type VerifiedStage = Extract<Awaited<ReturnType<typeof readGarminStagedDetail>>, { status: "verified" }>;
type PublicationDependencies = Readonly<{
  keys: GarminClaimKeys;
  state: GarminCanonicalState;
  stagedDetail: GarminStagingReader;
}>;

type CurrentJob = GarminPublicationJob & { activityId: GarminActivityId };
const absent: GarminPublicationHead = { revision: 0, content: null };
const stale = { status: "failed", reason: "stale" } as const;
const denied = { status: "failed", reason: "denied" } as const;
const integrity = { status: "failed", reason: "integrity" } as const;
const identityConflict = { status: "held", reason: "identity-conflict" } as const;
const historicalReview = { status: "held", reason: "historical-review" } as const;
const eligibility = { status: "held", reason: "eligibility" } as const;

function currentJob(tx: GarminCanonicalTransaction, jobKey: string, context: GarminStagingContext, now: number) {
  assertGarminAdmission(context.authority, tx.admission(), now, context.binding);
  if (context.signal.aborted || now >= context.deadline) throw new GarminFailure("deadline");
  const job = tx.getJob(jobKey);
  if (!job || !sameScope(job.scope, context.scope) || job.fence !== context.authority.fence ||
      job.workerKey !== context.authority.workerKey || job.policyVersion !== context.authority.policyVersion ||
      !Number.isSafeInteger(job.expectedRevision) || job.expectedRevision < 0) return;
  return { ...job, activityId: activityId(job.activityId) };
}

function approvedReview(
  tx: GarminCanonicalTransaction, job: CurrentJob, review: HistoricalReview | undefined, directId?: string,
): boolean {
  const assessment = tx.assessHistory(job.activityId);
  if (!assessment.complete || new Set(assessment.candidateIds).size !== assessment.candidateIds.length) return false;
  if (!review) return assessment.candidateIds.length === 0;
  const eligible = new Set(assessment.candidateIds);
  if (!opaque(review.id) || review.actorUid !== job.scope.uid || assessment.revision !== review.evidenceRevision ||
      assessment.hasOwnerConflicts && !review.ownerConflictsReviewed) return false;
  if (review.decision !== "link") {
    return (review.decision === "separate" || review.decision === "dismiss") &&
      !review.survivorId && review.suppressIds.length === 0 && review.selectedFields.length === 0;
  }
  if (review.survivorId === directId && review.selectedFields.length > 0) return false;
  return !!review.survivorId && (eligible.has(review.survivorId) || review.survivorId === directId) &&
    new Set(review.suppressIds).size === review.suppressIds.length &&
    review.suppressIds.every(id => id !== review.survivorId && eligible.has(id));
}

function validSourceWallTime(utcStart: number, local: string, timeZone: string): boolean {
  try {
    const formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    return formatter.format(utcStart).replace(" ", "T") === local.slice(0, 19);
  } catch {
    return false;
  }
}

function publishContent(
  tx: GarminCanonicalTransaction, job: Extract<GarminPublicationJob, { action: "publish" }>,
  stage: VerifiedStage, claim: GarminClaim, revision: number, review?: HistoricalReview,
): GarminPublicationContent | typeof integrity | typeof eligibility {
  const { manifest, detail } = stage;
  const { source, generation } = manifest;
  const manifestDigest = garminManifestDigest(manifest);
  if (generation !== job.stage.generation || source.activityKey !== job.stage.activityKey ||
      manifestDigest !== job.stage.manifestDigest || !isDeepStrictEqual(manifest, tx.getManifest(generation))) return integrity;
  const session = detail.sessions[0];
  const provider = job.detail;
  const { distance, duration, elapsedDuration } = provider.summaryDTO;
  const utcStart = Date.parse(provider.startTimeGMT + "Z");
  if (!job.verifiedOutdoor || provider.activityId !== claim.activityId || provider.manualActivity !== false ||
      provider.typeKey !== "running" || detail.sessions.length !== 1 || session.sport !== "running" ||
      provider.startTimeLocal.slice(0, 10) !== source.sourceDate || !source.sourceTimeZone ||
      provider.timeZone !== source.sourceTimeZone || !validSourceWallTime(utcStart, provider.startTimeLocal, source.sourceTimeZone) ||
      Math.abs(utcStart - session.startMs) >= 1_000 ||
      distance === undefined || session.recordedDistanceM === undefined || Math.abs(distance - session.recordedDistanceM) > 0.001 ||
      duration === undefined || Math.abs(duration - session.timerSeconds) > 0.001 ||
      elapsedDuration === undefined || Math.abs(elapsedDuration - session.elapsedSeconds) > 0.001 ||
      Object.values(provider.summaryDTO).some(value => !Number.isFinite(value))) return eligibility;

  const summary = candidateSummary(claim, manifest, session, provider, revision);
  if (!summary?.startDate || !summary.endDate || summary.durationSeconds === null || summary.durationSeconds <= 0 ||
      summary.distanceMeters === null || summary.distanceMeters <= 0) return eligibility;
  const measures = {
    timing: summary.durationSeconds, distance: summary.distanceMeters, averageHeartRate: summary.avgHeartRate,
    cadence: summary.cadenceSPM, elevation: summary.elevationGainM,
  };
  const selectedFields = [...(review?.selectedFields ?? [])].sort();
  if (new Set(selectedFields).size !== selectedFields.length ||
      selectedFields.some(field => !Object.hasOwn(measures, field) || measures[field] === null)) return eligibility;
  return {
    manifestDigest, sourceRevision: garminSourceRevision(claim, provider, manifest.evidence.fitSha256),
    normalizationRevision: garminNormalizationRevision(manifest), summary,
    detailCoverage: { routePointCount: detail.coverage.gps.validCount, hasHRStream: detail.coverage.hr.validCount > 0 },
    selectedFields, suppressedIds: [...(review?.suppressIds ?? [])].sort(), review,
  };
}

function equivalentContent(current: GarminPublicationContent | null, next: GarminPublicationContent | null): boolean {
  if (!current || !next) return current === next;
  return current.summary.activeGeneration === next.summary.activeGeneration &&
    current.sourceRevision === next.sourceRevision && current.normalizationRevision === next.normalizationRevision &&
    isDeepStrictEqual(current.selectedFields, next.selectedFields) && isDeepStrictEqual(current.suppressedIds, next.suppressedIds) &&
    isDeepStrictEqual(current.review, next.review);
}

function validateSuppression(tx: GarminCanonicalTransaction, claim: GarminClaim, content: GarminPublicationContent | null) {
  return (content?.suppressedIds ?? []).every(id => {
    const row = tx.getHistoricalWorkout(id);
    const suppressingClaim = tx.suppressedBy(id);
    return id !== claim.workoutId && row?.workoutId === id && !tx.workoutClaim(id) &&
      (!suppressingClaim || suppressingClaim === claim.canonicalKey);
  });
}

function record(
  tx: GarminCanonicalTransaction, job: CurrentJob, jobKey: string, claim: GarminClaim, now: number,
  before: GarminPublicationHead, content: GarminPublicationContent | null,
): GarminPublicationResult {
  if (equivalentContent(before.content, content)) {
    const result = { status: "unchanged", claim, revision: before.revision } as const;
    tx.createJournal(jobKey, { claimKey: claim.canonicalKey, job, before, result, at: now });
    return result;
  }
  const revision = before.revision + 1;
  const result = { status: "applied", claim, revision } as const;
  const revised = content && { ...content, summary: { ...content.summary, publicationRevision: revision } };
  tx.putHead(claim, before, { revision, content: revised });
  tx.createJournal(jobKey, { claimKey: claim.canonicalKey, job, before, result, at: now });
  return result;
}

/** Private synthetic entry point. There are no default adapters or application callers. */
export async function applyGarminPublication(
  deps: PublicationDependencies, execution: GarminExecution, jobKey: string,
): Promise<GarminPublicationResult> {
  if (!isDigest(jobKey)) return { status: "failed", reason: "invalid" };
  try {
    const context = await stagingContext(execution);
    const plan = await execution.wait(() => deps.state.transact(context, tx => {
      const job = currentJob(tx, jobKey, context, execution.clock.now());
      if (!job) return;
      const receipt = tx.getJournal(jobKey);
      const rollback = job.action === "restore" || job.action === "undo" ? tx.getJournal(job.journalKey ?? "") : undefined;
      const generation = job.action === "publish" ? job.stage.generation : rollback?.before.content?.summary.activeGeneration;
      return { job, receipt, generation };
    }));
    if (!plan) return denied;
    if (plan.receipt) return isDeepStrictEqual(plan.receipt.job, plan.job) ? plan.receipt.result : integrity;

    let stage: VerifiedStage | undefined;
    if (plan.generation) {
      const result = await readGarminStagedDetail(deps.stagedDetail, execution, plan.generation);
      if (result.status !== "verified") {
        if (result.code === "stale" || result.code === "cancelled" || result.code === "deadline") return stale;
        if (result.code === "denied") return denied;
        return result.code === "storage" ? { status: "failed", reason: "storage" } : integrity;
      }
      stage = result;
    }

    const newWorkoutId = randomUUID();
    return await execution.wait(() => deps.state.transact(context, tx => {
      const now = execution.clock.now();
      const job = currentJob(tx, jobKey, context, now);
      if (!job || !isDeepStrictEqual(plan.job, job)) return stale;
      const receipt = tx.getJournal(jobKey);
      if (receipt) return isDeepStrictEqual(receipt.job, job) ? receipt.result : integrity;
      const resolved = resolveGarminClaim(tx, context, job.activityId, deps.keys);
      if (!resolved) return identityConflict;
      const before = resolved.existing ? tx.getHead(resolved.existing.canonicalKey) ?? absent : absent;
      if (job.expectedRevision !== before.revision || before.revision >= Number.MAX_SAFE_INTEGER) return stale;

      let claim = resolved.existing;
      let content: GarminPublicationContent | null = null;
      if (job.action === "publish" || job.action === "claim") {
        const directId = claim?.kind === "direct" ? claim.workoutId : undefined;
        const review = job.review ?? before.content?.review;
        if (!approvedReview(tx, job, review, directId)) return historicalReview;
        const nativeId = review?.decision === "link" && review.survivorId !== directId ? review.survivorId : undefined;
        const native = nativeId ? tx.getHistoricalWorkout(nativeId) : undefined;
        if (nativeId && (!native || native.workoutId !== nativeId || native.entrySource === "manual" ||
            (native.sourceProvider !== undefined && native.sourceProvider !== "apple"))) return historicalReview;
        if (claim && ((claim.kind === "linked-native" ? claim.workoutId : undefined) !== nativeId)) return historicalReview;
        claim ??= allocateGarminClaim(tx, context.scope, job.activityId, resolved.currentAlias, now, newWorkoutId, nativeId) ?? undefined;
        if (!claim) return identityConflict;
        if (job.action === "claim") {
          const { discoveryReceipt } = job;
          if (discoveryReceipt.activityId !== job.activityId || !isDigest(discoveryReceipt.identityDigest) ||
              !["processed", "pending", "retryable"].includes(discoveryReceipt.disposition) ||
              !isDeepStrictEqual(discoveryReceipt, tx.getDiscoveryReceipt(job.activityId, discoveryReceipt))) return denied;
          content = before.content;
        } else {
          if (before.revision > 0 && !before.content) return eligibility;
          if (!stage) return integrity;
          const next = publishContent(tx, job, stage, claim, before.revision + 1, review);
          if ("status" in next) return next;
          content = next;
        }
      } else {
        if (!claim || job.ownerUid !== context.scope.uid || !opaque(job.reason)) return denied;
        if (job.action !== "withdraw") {
          if (!isDigest(job.journalKey)) return denied;
          const prior = tx.getJournal(job.journalKey);
          if (!prior || prior.claimKey !== claim.canonicalKey || prior.result.status !== "applied" ||
              prior.result.revision !== before.revision ||
              (job.action === "restore" && (prior.job.action !== "withdraw" || before.content || !prior.before.content))) {
            return denied;
          }
          content = prior.before.content;
          if (content) {
            const generation = content.summary.activeGeneration;
            if (!stage || !generation || stage.manifest.generation !== generation ||
                garminManifestDigest(stage.manifest) !== content.manifestDigest ||
                !isDeepStrictEqual(stage.manifest, tx.getManifest(generation))) return integrity;
            const review = job.review ?? content.review;
            if (!approvedReview(tx, job, review, claim.kind === "direct" ? claim.workoutId : undefined) ||
                (content.review?.survivorId !== review?.survivorId) ||
                !isDeepStrictEqual(content.selectedFields, [...(review?.selectedFields ?? [])].sort()) ||
                !isDeepStrictEqual(content.suppressedIds, [...(review?.suppressIds ?? [])].sort())) return historicalReview;
            content = { ...content, review };
          }
        }
      }
      if (!validateSuppression(tx, claim, content)) return identityConflict;
      if (!resolved.existing) tx.createClaim(claim);
      resolved.aliases.forEach(alias => {
        if (tx.resolveAlias(alias) === undefined) tx.createAlias(alias, claim.canonicalKey);
      });
      return record(tx, job, jobKey, claim, now, before, content);
    }));
  } catch (error) {
    if (error instanceof GarminFailure) {
      if (["lease", "deadline", "cancelled"].includes(error.code)) return stale;
      if (error.code === "input") return { status: "failed", reason: "invalid" };
      if (["owner", "account", "continuity", "policy"].includes(error.code)) return denied;
    }
    return { status: "failed", reason: "storage" };
  }
}
