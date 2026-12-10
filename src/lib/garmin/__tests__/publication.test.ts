// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import { withProviderWorkoutSummary } from "@/utils/providerWorkoutSummary";
import { garminClaimAlias } from "../canonicalClaims";
import type {
  GarminCanonicalState, GarminCanonicalTransaction, GarminClaim, GarminPublicationHead,
  GarminPublicationJob, GarminPublicationJournal, HistoricalReview,
} from "../canonicalState";
import type { GarminCandidateReceipt } from "../discovery";
import { assertGarminAdmission, GarminExecution } from "../execution";
import type { GarminAuthority, GarminScope } from "../execution";
import { fitDecoder } from "../fitLimits.mjs";
import { normalizeFitProjection } from "../fitNormalization";
import { assessGarminHistory, selectGarminEffectiveHistory } from "../historicalReview";
import { activityId } from "../providerResponses";
import type { GarminActivityDetail } from "../providerResponses";
import { applyGarminPublication } from "../publication";
import { garminManifestDigest, garminNormalizationRevision, projectLinkedNativeWorkout } from "../publicationSummary";
import { readGarminStagedDetail, stageGarminDetail } from "../staging";
import type { GarminStagingManifest, GarminStagingReader } from "../staging";
import { sha256 } from "../stagingCodec";
import type { GarminNormalizedResult } from "../stagingCodec";
import { syntheticStagingStorage } from "./syntheticStagingStorage";

const id = activityId("9223372036854775806");
const sourceDate = "2024-11-08";
const sourceTimeZone = "America/New_York";
const startTimeGMT = sourceDate + "T15:00:00";
const startMs = Date.parse(startTimeGMT + "Z");
const fitStart = (startMs - Date.UTC(1989, 11, 31)) / 1_000;
const summaryDTO = { distance: 1609.344, duration: 600, elapsedDuration: 600 };

function decoded(hr = 130, count = 3, content = "first"): GarminNormalizedResult {
  const result = normalizeFitProjection({
    environment: "outdoor", manual: false,
    sessions: [{ sport: 1, startTime: fitStart, elapsedSeconds: 600, timerSeconds: 600, distanceM: summaryDTO.distance }],
    events: [], laps: [],
    records: Array.from({ length: count }, (_, ordinal) => ({
      ordinal, timestamp: fitStart + ordinal, heartRate: hr, positionLat: ordinal, positionLong: -ordinal,
    })),
  });
  if (result.status !== "normalized") throw new Error("fixture normalization failed");
  return {
    ...result,
    evidence: {
      ...result.evidence,
      fitSha256: sha256(content), fitProfileVersion: 21184, protocolVersion: 16,
      counts: { definitions: 4, messages: count + 2, fieldValues: count * 4 + 4, records: count, events: 0, laps: 0, sessions: 1 },
      archiveSha256: sha256("fixture ZIP"), archiveBytes: 512, compressedBytes: 256, uncompressedBytes: 256,
      parserVersion: fitDecoder.parserVersion, decoderProfileVersion: fitDecoder.profileVersion, decoderCommit: fitDecoder.commit,
    },
  };
}

function historical(workoutId: string, manual = false): HealthWorkout {
  return {
    workoutId, name: "Run", displayType: "Run", activityType: "running", isRunLike: true,
    sourceBundle: "com.garmin.connect.mobile", sourceName: "Garmin Connect", ...(manual ? { entrySource: "manual", notes: "owner" } : {}),
    startDate: new Date(startMs), endDate: new Date(startMs + 600_000), syncedAt: new Date(startMs + 700_000),
    distanceMiles: 1, distanceMeters: summaryDTO.distance, durationSeconds: 600, calories: 200, avgHeartRate: 145,
    cadenceSPM: 180, elevationGainM: 14, avgPaceSecPerMile: 600, avgSpeedMPS: 2.68, hrDriftPct: null,
    hasRoute: true, routePointCount: 18, efficiencyRaw: null, efficiencyScore: null,
  };
}

function world(accountKey = "fixture-account") {
  const scope: GarminScope = { accountKey, uid: "fixture-owner", category: "workouts", namespace: "activity-v1" };
  let authority: GarminAuthority = { ...scope, fence: 1, workerKey: "worker", policyVersion: "synthetic", executionId: "run" };
  const now = () => Date.UTC(2026, 0, 1);
  let claimKeyVersion = "v1";
  let credentialVersion = "credential-1";
  let continuous = true;
  let verified = true;
  let enabled = true;
  let versions = ["v1"];
  let failure: "beforeCommit" | "lostAck" | undefined;
  const keys = new Map([["v1", Buffer.alloc(32, 5)], ["v2", Buffer.alloc(32, 33)]]);
  const admission = () => {
    const binding = { ...scope, claimKeyVersion, credentialVersion };
    return {
      owner: { uid: scope.uid, email: "folstromjohn@gmail.com", emailVerified: verified },
      binding, continuity: continuous ? binding : null, enabled, policyVersion: authority.policyVersion,
      workerKey: authority.workerKey, fence: authority.fence, leaseUntil: now() + 120_000,
    };
  };
  const execution = () => new GarminExecution(authority, {
    inspect: async () => admission(), debit: async () => null,
  }, { now, random: () => 0 });
  const staged = syntheticStagingStorage(context => enabled && context.authority.fence === authority.fence, now);
  const storage = staged.inspect(scope);
  const workouts = new Map<string, HealthWorkout>();
  const owner = new Map<string, unknown>();
  const children = new Map<string, unknown>();
  const overrides: Record<string, WorkoutOverride> = {};
  const jobs = new Map<string, GarminPublicationJob>();
  const discovery = new Map<string, GarminCandidateReceipt>();
  let suspected: string[] = [];
  let complete = true;
  let state = {
    aliases: new Map<string, string>(), claims: new Map<string, GarminClaim>(),
    heads: new Map<string, GarminPublicationHead>(), journals: new Map<string, GarminPublicationJournal>(),
    byWorkout: new Map<string, string>(), suppressed: new Map<string, string>(),
    recompute: new Map<string, number>(),
  };
  const assessment = () => assessGarminHistory([...workouts.values()], suspected, owner, complete);
  const adapter: GarminCanonicalState = {
    async transact(context, work) {
      assertGarminAdmission(context.authority, admission(), now(), context.binding);
      if (context.signal.aborted || now() >= context.deadline) throw new Error("admission expired");
      const next = structuredClone(state);
      const tx: GarminCanonicalTransaction = {
        admission, claimKeyVersions: () => versions, resolveAlias: key => next.aliases.get(key),
        getClaim: key => next.claims.get(key), workoutClaim: key => next.byWorkout.get(key),
        getHistoricalWorkout: key => workouts.get(key), assessHistory: assessment,
        getDiscoveryReceipt: activity => discovery.get(activity),
        getJob: key => jobs.get(key), getManifest: key => storage.manifests.get(key),
        getHead: key => next.heads.get(key), getJournal: key => next.journals.get(key),
        suppressedBy: key => next.suppressed.get(key),
        createClaim(claim) {
          if (next.claims.has(claim.canonicalKey) || next.byWorkout.has(claim.workoutId)) throw new Error("claim exists");
          next.claims.set(claim.canonicalKey, claim);
          next.byWorkout.set(claim.workoutId, claim.canonicalKey);
        },
        createAlias(key, root) {
          if (next.aliases.has(key)) throw new Error("alias exists");
          next.aliases.set(key, root);
        },
        putHead(claim, before, after) {
          for (const key of before.content?.suppressedIds ?? []) next.suppressed.delete(key);
          for (const key of after.content?.suppressedIds ?? []) next.suppressed.set(key, claim.canonicalKey);
          next.heads.set(claim.canonicalKey, after);
          next.recompute.set(claim.workoutId, after.revision);
        },
        createJournal(key, journal) {
          if (next.journals.has(key)) throw new Error("journal exists");
          next.journals.set(key, journal);
        },
      };
      const result = work(tx);
      assertGarminAdmission(context.authority, admission(), now(), context.binding);
      const writing = next.journals.size !== state.journals.size;
      if (writing && failure === "beforeCommit") {
        failure = undefined;
        throw new Error("transaction stopped");
      }
      state = next;
      if (writing) {
        storage.active.clear();
        for (const { content } of next.heads.values()) {
          if (content?.summary.activeGeneration) storage.active.add(content.summary.activeGeneration);
        }
        for (const { before } of next.journals.values()) {
          if (before.content?.summary.activeGeneration) storage.rollback.add(before.content.summary.activeGeneration);
        }
        if (failure === "lostAck") {
          failure = undefined;
          throw new Error("acknowledgement lost");
        }
      }
      return structuredClone(result);
    },
  };
  const reader: GarminStagingReader = {
    authorize: async (_context, gen) => storage.manifests.has(gen), storage: staged.storage,
  };
  const candidate = (expectedRevision: number): Pick<GarminPublicationJob, "scope" | "activityId" | "policyVersion" | "workerKey" | "fence" | "expectedRevision"> =>
    ({ scope, activityId: id, fence: authority.fence, policyVersion: authority.policyVersion, workerKey: authority.workerKey, expectedRevision });
  let num = 0;
  const job = (value: GarminPublicationJob) => {
    const key = sha256("publication job " + ++num);
    jobs.set(key, value);
    return key;
  };
  const provider: GarminActivityDetail = {
    activityId: id, startTimeLocal: sourceDate + "T10:00:00", startTimeGMT,
    timeZone: sourceTimeZone, typeKey: "running", manualActivity: false, summaryDTO,
  };
  return {
    scope, keys, jobs, storage, reader, state: () => state, execution, candidate, job, owner, workouts, overrides, children,
    suspect: (...ids: string[]) => { suspected = ids; },
    incomplete: () => { complete = false; },
    failure: (value: typeof failure) => { failure = value; },
    denyOwner: () => { verified = false; },
    pause: () => { enabled = false; },
    rotate({ credential = false, key = false, confirmed = true } = {}) {
      continuous = confirmed;
      authority = { ...authority, fence: authority.fence + 1 };
      if (credential) credentialVersion = "credential-2";
      if (key) {
        versions = ["v1", "v2"];
        claimKeyVersion = "v2";
      }
    },
    review(survivorId: string): HistoricalReview {
      return {
        id: "fixture-review", actorUid: scope.uid, decision: "link", survivorId,
        evidenceRevision: assessment().revision, ownerConflictsReviewed: true,
        suppressIds: assessment().candidateIds.filter(candidateId => candidateId !== survivorId),
        selectedFields: [],
      };
    },
    effective() {
      const projected = [...workouts.values()].map(workout => {
        const claimKey = state.byWorkout.get(workout.workoutId);
        const head = claimKey ? state.heads.get(claimKey) : undefined;
        return head ? projectLinkedNativeWorkout(workout, head) : workout;
      });
      return selectGarminEffectiveHistory(projected, overrides, new Set(state.suppressed.keys()));
    },
    async stage(result = decoded()): Promise<GarminStagingManifest> {
      const receiptKey = sha256("stage receipt");
      const evidence = Object.fromEntries(Object.entries(result.evidence).filter(([key]) =>
        !["archiveSha256", "archiveBytes", "compressedBytes"].includes(key))) as GarminStagingManifest["evidence"];
      const stage = await stageGarminDetail({
        authorize: async () => ({
          scope, activityId: id, jobKey: receiptKey, evidence,
          source: { activityKey: sha256(id), sourceDate, sourceTimeZone },
        }),
        storage: staged.storage,
      }, execution(), { receiptKey, activityId: id, result });
      if (stage.status !== "staged") throw new Error(stage.code);
      return stage.manifest;
    },
    discover() {
      const receipt: GarminCandidateReceipt = { activityId: id, cursor: 0, identityDigest: sha256(id), disposition: "pending" };
      discovery.set(id, receipt);
      return receipt;
    },
    publication(manifest: GarminStagingManifest, revision = 0, review?: HistoricalReview, detail = provider) {
      return job({
        ...candidate(revision), action: "publish", verifiedOutdoor: true, review, detail,
        stage: { generation: manifest.generation, manifestDigest: garminManifestDigest(manifest), activityKey: manifest.source.activityKey },
      });
    },
    apply: (key: string, run = execution(), stagedDetail = reader) =>
      applyGarminPublication({ keys, state: adapter, stagedDetail }, run, key),
  };
}

describe("P09a synthetic canonical publication", () => {
  it("converges racing discovery claims, publication retries and both rotated versions on one ID", async () => {
    const w = world();
    const claimJob = w.job({ ...w.candidate(0), action: "claim", discoveryReceipt: w.discover() });
    const otherClaimJob = w.job({ ...w.candidate(0), action: "claim", discoveryReceipt: w.discover() });
    const claims = await Promise.all([w.apply(claimJob), w.apply(otherClaimJob), w.apply(claimJob)]);
    expect(claims).toEqual([claims[0], claims[0], claims[0]]);
    expect(claims[0]).toMatchObject({ status: "unchanged", revision: 0 });
    expect(w.state().heads.size).toBe(0);

    const manifest = await w.stage();
    const key = w.publication(manifest);
    const published = await Promise.all([w.apply(key), w.apply(key), w.apply(w.publication(manifest))]);
    expect(published[0]).toMatchObject({ status: "applied", revision: 1 });
    expect(published[1]).toEqual(published[0]);
    expect(published[2]).toEqual({ status: "failed", reason: "stale" });
    const oldRun = w.execution();
    const oldJob = w.publication(manifest, 1);
    const [head] = w.state().heads.values();

    w.rotate({ credential: true, key: true, confirmed: false });
    expect(await w.apply(w.publication(manifest, 1))).toEqual({ status: "failed", reason: "denied" });
    w.rotate();
    expect(await w.apply(oldJob, oldRun)).toEqual({ status: "failed", reason: "stale" });
    const retry = await w.apply(w.publication(manifest, 1));
    expect(retry).toMatchObject({ status: "unchanged", revision: 1, claim: [...w.state().claims.values()][0] });
    expect(w.state().claims.size).toBe(1);
    expect(new Set(w.state().aliases.values()).size).toBe(1);
    expect(w.state().aliases.size).toBe(2);
    expect([...w.state().heads.values()][0]).toEqual(head);
  });

  it("scopes lossless IDs to a stable account and holds missing or contradictory key continuity", async () => {
    const w = world();
    const separate = world("another-account");
    const manifest = await w.stage();
    const first = await w.apply(w.publication(manifest));
    const second = await separate.apply(separate.publication(await separate.stage()));
    expect(first).toMatchObject({ status: "applied", claim: { activityId: id } });
    expect(second).toMatchObject({ status: "applied", claim: { activityId: id } });
    expect(second).not.toEqual(first);
    expect(garminClaimAlias(w.scope, id, "v1", w.keys.get("v1")!))
      .not.toBe(garminClaimAlias(w.scope, activityId("9223372036854775807"), "v1", w.keys.get("v1")!));

    w.rotate({ key: true });
    const oldKey = w.keys.get("v1")!;
    w.keys.delete("v1");
    expect(await w.apply(w.publication(manifest, 1))).toEqual({ status: "held", reason: "identity-conflict" });
    w.keys.set("v1", oldKey);
    w.state().aliases.set(garminClaimAlias(w.scope, id, "v2", w.keys.get("v2")!), sha256("conflicting root"));
    expect(await w.apply(w.publication(manifest, 1))).toEqual({ status: "held", reason: "identity-conflict" });
    expect(w.state().claims.size).toBe(1);
  });

  it("leaves no partial claim or parent on interruption and recovers a lost commit acknowledgement", async () => {
    const w = world();
    const manifest = await w.stage();
    const key = w.publication(manifest);
    w.failure("beforeCommit");
    expect(await w.apply(key)).toEqual({ status: "failed", reason: "storage" });
    expect(w.state().claims.size).toBe(0);
    expect(w.storage.active.size).toBe(0);
    w.failure("lostAck");
    expect(await w.apply(key)).toEqual({ status: "failed", reason: "storage" });
    expect(w.state().heads.size).toBe(1);
    expect(w.storage.active).toEqual(new Set([manifest.generation]));
    expect(await w.apply(key)).toMatchObject({ status: "applied", revision: 1 });
    expect(w.state().journals.size).toBe(1);
  });

  it("fences in-flight publication and rejects a changed manifest and an expired grant", async () => {
    const w = world();
    const manifest = await w.stage();
    const revoked = { ...w.reader, authorize: async () => false };
    expect(await w.apply(w.publication(manifest), undefined, revoked)).toEqual({ status: "failed", reason: "denied" });
    const rotating: GarminStagingReader = {
      ...w.reader,
      storage: {
        ...w.reader.storage,
        async getExactPart(...args) {
          const part = await w.reader.storage.getExactPart(...args);
          w.rotate({ credential: true });
          return part;
        },
      },
    };
    expect(await w.apply(w.publication(manifest), undefined, rotating)).toEqual({ status: "failed", reason: "denied" });
    expect(w.state().heads.size).toBe(0);
    const key = w.publication(manifest);
    w.storage.manifests.set(manifest.generation, { ...manifest, source: { ...manifest.source, sourceUpdatedAt: startMs } });
    expect(await w.apply(key)).toEqual({ status: "failed", reason: "integrity" });
    expect(w.state().journals.size).toBe(0);
    w.pause();
    expect(await w.apply(w.publication(manifest))).toEqual({ status: "failed", reason: "denied" });
    w.denyOwner();
    expect(await w.apply(w.publication(manifest))).toEqual({ status: "failed", reason: "denied" });
  });

  it.each([4, 8])("holds %i overlapping legacy UUIDs and preserves owner state through link and undo", async count => {
    const w = world();
    for (let index = 0; index < count; index++) {
      const workoutId = "apple-" + index;
      w.workouts.set(workoutId, historical(workoutId));
      w.owner.set(workoutId, {
        notes: "owner note " + index, shoe: index === 0 ? null : "retired-shoe",
        plan: "plan-" + index, race: "race-" + index, dismissal: index === 0 ? ["apple-1"] : [],
      });
      w.children.set(workoutId, { route: [index], heartRate: [145], mile: { mean: 145, n: 2 } });
    }
    w.workouts.set("manual", historical("manual", true));
    w.overrides["apple-2"] = { isExcluded: true } as WorkoutOverride;
    w.suspect("apple-0");
    const original = structuredClone([w.workouts, w.owner, w.children, w.overrides]);
    const manifest = await w.stage();
    expect(await w.apply(w.publication(manifest))).toEqual({ status: "held", reason: "historical-review" });
    expect(w.state().claims.size).toBe(0);

    const review = w.review("apple-0");
    expect(await w.apply(w.publication(manifest, 0, { ...review, ownerConflictsReviewed: false })))
      .toEqual({ status: "held", reason: "historical-review" });
    const linkKey = w.publication(manifest, 0, review);
    expect(await w.apply(linkKey)).toMatchObject({ status: "applied", claim: { workoutId: "apple-0", kind: "linked-native" } });
    expect(w.effective().map(workout => workout.workoutId)).toEqual(["apple-0", "manual"]);
    expect(w.effective()[0]).toMatchObject({ avgHeartRate: 145, calories: 200, distanceMiles: 1, activeGeneration: manifest.generation });
    expect(w.effective()[0]).not.toHaveProperty("sourceProvider");
    expect([w.workouts, w.owner, w.children, w.overrides]).toEqual(original);

    const undo = w.job({ ...w.candidate(1), action: "undo", ownerUid: w.scope.uid, reason: "owner-undo", journalKey: linkKey });
    expect(await w.apply(undo)).toMatchObject({ status: "applied", revision: 2 });
    expect(w.effective()).toHaveLength(count);
    expect(w.effective()[0]).not.toHaveProperty("activeGeneration");
    expect(w.effective()[0]).toMatchObject({ routePointCount: 18, publicationRevision: 2 });
    expect([w.workouts, w.owner, w.children, w.overrides]).toEqual(original);
  });

  it("keeps the native summary by default and applies only the reviewed provider field", async () => {
    const w = world();
    w.workouts.set("apple", historical("apple"));
    w.owner.set("apple", { notes: "keep", shoe: null, plan: "plan-2", race: "race-2" });
    w.suspect("apple");
    const normalized = decoded();
    const withMean = normalizeFitProjection({
      environment: "outdoor", manual: false, events: [], laps: [],
      records: [{ ordinal: 0, timestamp: fitStart, heartRate: 118 }],
      sessions: [{ sport: 1, startTime: fitStart, elapsedSeconds: 600, timerSeconds: 600,
        distanceM: summaryDTO.distance, avgHeartRate: 118 }],
    });
    if (withMean.status !== "normalized") throw new Error("fixture normalization failed");
    const result: GarminNormalizedResult = {
      ...withMean, evidence: {
        ...normalized.evidence, ...withMean.evidence,
        counts: { ...normalized.evidence.counts, records: 1 },
      },
    };
    const manifest = await w.stage(result);
    const review = w.review("apple");
    w.owner.set("apple", { notes: "changed", shoe: null, plan: "plan-2", race: "race-2" });
    expect(await w.apply(w.publication(manifest, 0, review))).toEqual({ status: "held", reason: "historical-review" });
    await expect(w.apply(w.publication(manifest, 0, w.review("apple")))).resolves.toMatchObject({ status: "applied" });
    expect(w.effective()[0]).toMatchObject({ avgHeartRate: 145, cadenceSPM: 180, calories: 200 });

    const changed = { ...w.review("apple"), selectedFields: ["averageHeartRate"] } as const;
    const key = w.publication(manifest, 1, changed);
    expect(await w.apply(key)).toMatchObject({ status: "applied", revision: 2 });
    expect(w.effective()[0]).toMatchObject({ avgHeartRate: 118, cadenceSPM: 180, calories: 200 });
    expect(w.workouts.get("apple")).toEqual(historical("apple"));
    const undo = w.job({ ...w.candidate(2), action: "undo", ownerUid: w.scope.uid, reason: "revert-field", journalKey: key });
    expect(await w.apply(undo)).toMatchObject({ status: "applied", revision: 3 });
    expect(w.effective()[0]).toMatchObject({ avgHeartRate: 145, publicationRevision: 3 });
  });

  it("reuses ZIP-only reimports and distinguishes changed observations, shorter data and normalizer changes", async () => {
    const w = world();
    const first = decoded();
    const manifest = await w.stage(first);
    await expect(w.apply(w.publication(manifest))).resolves.toMatchObject({ status: "applied" });
    const [initial] = w.state().heads.values();
    const zipOnly = await w.stage({ ...first, evidence: { ...first.evidence, archiveSha256: sha256("new ZIP") } });
    expect(zipOnly).toEqual(manifest);
    expect(await w.apply(w.publication(zipOnly, 1))).toMatchObject({ status: "unchanged", revision: 1 });

    const correction = await w.stage(decoded(138, 3, "corrected HR"));
    await expect(w.apply(w.publication(correction, 1))).resolves.toMatchObject({ status: "applied", revision: 2 });
    const [corrected] = w.state().heads.values();
    expect(corrected.content?.sourceRevision).not.toBe(initial.content?.sourceRevision);
    expect(corrected.content?.normalizationRevision).not.toBe(initial.content?.normalizationRevision);
    expect(correction.coverage.hr.validCount).toBe(manifest.coverage.hr.validCount);

    const shorter = await w.stage(decoded(138, 1, "shorter"));
    await expect(w.apply(w.publication(shorter, 2))).resolves.toMatchObject({ status: "applied", revision: 3 });
    const [afterShortening] = w.state().heads.values();
    const normalizerOnly = { ...shorter, evidence: { ...shorter.evidence, normalizerVersion: "hypothetical-compatible-v2" } };
    // The current P08c reader accepts only its pinned normalizer. Compare
    // the dependency digests for a future authorized compatible version.
    expect(garminNormalizationRevision(normalizerOnly)).not.toBe(afterShortening.content?.normalizationRevision);
    expect(afterShortening.content?.detailCoverage).toEqual({ routePointCount: 1, hasHRStream: true });
    expect(w.state().recompute.get(afterShortening.content!.summary.workoutId)).toBe(3);
    expect(w.storage.active).toEqual(new Set([shorter.generation]));
    expect(w.storage.rollback).toEqual(new Set([manifest.generation, correction.generation]));
  });

  it("preserves the last generation on missing data and restores a withdrawal at a fresh revision", async () => {
    const w = world();
    const manifest = await w.stage();
    const initial = await w.apply(w.publication(manifest));
    expect(initial).toMatchObject({ status: "applied", revision: 1 });
    if (initial.status !== "applied") throw new Error("fixture publication failed");
    const missing = { ...w.reader, storage: { ...w.reader.storage, getManifest: async () => undefined } };
    expect(await w.apply(w.publication(manifest, 1), undefined, missing)).toEqual({ status: "failed", reason: "integrity" });
    expect(w.storage.active).toEqual(new Set([manifest.generation]));
    const withdrawal = w.job({ ...w.candidate(1), action: "withdraw", ownerUid: w.scope.uid, reason: "owner-withdrawal" });
    expect(await w.apply(withdrawal)).toMatchObject({ status: "applied", revision: 2 });
    expect([...w.state().heads.values()][0]).toEqual({ content: null, revision: 2 });
    expect(w.storage.active.size).toBe(0);
    expect(await w.apply(w.publication(manifest, 2))).toEqual({ status: "held", reason: "eligibility" });
    const restoration = w.job({
      ...w.candidate(2), action: "restore", ownerUid: w.scope.uid,
      reason: "owner-restoration", journalKey: withdrawal,
    });
    expect(await w.apply(restoration)).toMatchObject({ status: "applied", revision: 3 });
    const [head] = w.state().heads.values();
    expect(head.content?.summary).toMatchObject({ publicationRevision: 3, activeGeneration: manifest.generation });
    expect(w.storage.manifests.get(manifest.generation)).toEqual(manifest);
    const raw = await readGarminStagedDetail(w.reader, w.execution(), manifest.generation);
    if (raw.status !== "verified") throw new Error(raw.code);
    const identity = { workoutId: initial.claim.workoutId, activeGeneration: manifest.generation, publicationRevision: 3 };
    const reader = createFixtureDetailReader(() => ({ ...identity, publicationStatus: "published" }), async () => ({
      layout: "object", identity, activityScope: "single-session-outdoor-run", complete: true,
      expectedRecords: raw.detail.records.length, envelope: raw.detail,
    }));
    expect(await reader.read(identity)).toMatchObject({ status: "complete" });
    const legacy = withProviderWorkoutSummary(() => undefined);
    expect(() => legacy(initial.claim.workoutId, head.content!.summary as unknown as Record<string, unknown>)).toThrow(/provider-aware/);
  });

  it("journals suppression when a reviewed native mirror arrives after a direct publication", async () => {
    const w = world();
    const manifest = await w.stage();
    const direct = await w.apply(w.publication(manifest));
    if (direct.status !== "applied") throw new Error("fixture publication failed");
    const { workoutId } = direct.claim;
    w.workouts.set("mirror", historical("mirror"));
    w.owner.set("mirror", { shoe: null, race: "race" });
    w.suspect("mirror");
    expect(await w.apply(w.publication(manifest, 1))).toEqual({ status: "held", reason: "historical-review" });
    const key = w.publication(manifest, 1, w.review(workoutId));
    expect(await w.apply(key)).toMatchObject({ status: "applied", claim: { workoutId }, revision: 2 });
    expect(w.effective()).toEqual([]);
    expect(w.workouts.get("mirror")).toEqual(historical("mirror"));
    expect(w.state().suppressed.get("mirror")).toBe(direct.claim.canonicalKey);
    expect(w.owner.get("mirror")).toEqual({ shoe: null, race: "race" });
  });

  it("keeps a reviewed dismissal across imports and holds scans with unknown coverage", async () => {
    const w = world();
    w.workouts.set("apple", historical("apple"));
    w.owner.set("apple", { dismissed: true });
    w.suspect("apple");
    const manifest = await w.stage();
    const review: HistoricalReview = { ...w.review("apple"), decision: "dismiss", survivorId: undefined };
    expect(await w.apply(w.publication(manifest, 0, review))).toMatchObject({ status: "applied", claim: { kind: "direct" } });
    expect(await w.apply(w.publication(manifest, 1))).toMatchObject({ status: "unchanged" });
    expect(w.effective().map(row => row.workoutId)).toEqual(["apple"]);
    w.incomplete();
    expect(await w.apply(w.publication(manifest, 1))).toEqual({ status: "held", reason: "historical-review" });
  });
});
