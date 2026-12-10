import type { ProviderWorkoutSummary, HealthWorkout } from "@/types/healthWorkout";
import type { GarminAdmissionSnapshot, GarminScope } from "./execution";
import type { GarminCandidateReceipt } from "./discovery";
import type { GarminActivityDetail, GarminActivityId } from "./providerResponses";
import type { GarminStagingContext, GarminStagingManifest } from "./staging";

export type GarminClaim = Readonly<{
  scope: GarminScope;
  activityId: GarminActivityId;
  canonicalKey: string;
  workoutId: string;
  kind: "direct" | "linked-native";
  importedAt: number;
}>;

export type GarminClaimKeys = ReadonlyMap<string, Uint8Array>;

export type SelectedNativeField = "timing" | "distance" | "averageHeartRate" | "cadence" | "elevation";

export type HistoricalReview = Readonly<{
  id: string;
  actorUid: string;
  decision: "link" | "separate" | "dismiss";
  /** Complete bounded comparison and owner-state evidence for the decision. */
  evidenceRevision: string;
  survivorId?: string;
  suppressIds: readonly string[];
  /** Explicit selections with provider and field-eligibility evidence already accepted. */
  selectedFields: readonly SelectedNativeField[];
  ownerConflictsReviewed: boolean;
}>;

export type HistoricalAssessment = Readonly<{
  revision: string;
  /** Includes native/manual candidates and any group members from existing mirror review. */
  candidateIds: readonly string[];
  hasOwnerConflicts: boolean;
  complete: boolean;
}>;

type BaseJob = Readonly<{
  scope: GarminScope;
  activityId: GarminActivityId;
  policyVersion: string;
  fence: number;
  workerKey: string;
  expectedRevision: number;
}>;

export type GarminPublicationJob =
  | (BaseJob & Readonly<{
    action: "claim";
    discoveryReceipt: GarminCandidateReceipt;
    review?: HistoricalReview;
  }>)
  | (BaseJob & Readonly<{
    action: "publish";
    stage: { generation: string; activityKey: string; manifestDigest: string };
    detail: GarminActivityDetail;
    /** Independent acquisition/normalization and synthetic class admission. */
    verifiedOutdoor: boolean;
    review?: HistoricalReview;
  }>)
  | (BaseJob & Readonly<{
    action: "withdraw" | "restore" | "undo";
    ownerUid: string;
    reason: string;
    /** Restore or undo selects the before-state of this journal operation. */
    journalKey?: string;
    review?: HistoricalReview;
  }>);

export type GarminPublicationContent = Readonly<{
  manifestDigest: string;
  sourceRevision: string;
  normalizationRevision: string;
  summary: ProviderWorkoutSummary;
  detailCoverage: { routePointCount: number; hasHRStream: boolean };
  selectedFields: readonly SelectedNativeField[];
  suppressedIds: readonly string[];
  review?: HistoricalReview;
}>;

export type GarminPublicationHead = Readonly<{
  revision: number;
  content: GarminPublicationContent | null;
}>;

export type GarminPublicationResult =
  | { status: "applied" | "unchanged"; claim: GarminClaim; revision: number }
  | { status: "held"; reason: "identity-conflict" | "historical-review" | "eligibility" }
  | { status: "failed"; reason: "invalid" | "denied" | "stale" | "integrity" | "storage" };

export type GarminPublicationJournal = Readonly<{
  claimKey: string;
  job: GarminPublicationJob;
  before: GarminPublicationHead;
  result: Extract<GarminPublicationResult, { status: "applied" | "unchanged" }>;
  at: number;
}>;

export interface GarminCanonicalTransaction {
  admission(): GarminAdmissionSnapshot;
  /** All versions that can already own claims, including the current version. */
  claimKeyVersions(): readonly string[];
  resolveAlias(key: string): string | undefined;
  getClaim(canonicalKey: string): GarminClaim | undefined;
  workoutClaim(workoutId: string): string | undefined;
  getHistoricalWorkout(workoutId: string): HealthWorkout | undefined;
  getDiscoveryReceipt(activityId: GarminActivityId, receipt: GarminCandidateReceipt): GarminCandidateReceipt | undefined;
  /** Records full owner/summary comparison revisions, including absences and nulls. */
  assessHistory(activityId: GarminActivityId): HistoricalAssessment;
  getJob(jobKey: string): GarminPublicationJob | undefined;
  getManifest(generation: string): GarminStagingManifest | undefined;
  getHead(canonicalKey: string): GarminPublicationHead | undefined;
  getJournal(jobKey: string): GarminPublicationJournal | undefined;
  /** Returns the current suppressing claim, if any. */
  suppressedBy(workoutId: string): string | undefined;
  createClaim(claim: GarminClaim): void;
  createAlias(key: string, canonicalKey: string): void;
  /** Replace projection, suppression membership and pending recompute marker atomically. */
  putHead(
    claim: GarminClaim, before: GarminPublicationHead, after: GarminPublicationHead,
  ): void;
  createJournal(jobKey: string, journal: GarminPublicationJournal): void;
}

export interface GarminCanonicalState {
  /** Retry on changed reads and roll back on throw. The adapter must compare the
   * current admission, immutable job/manifest and every read dependency at commit.
   * The callback is synchronous so no external I/O takes place in a transaction. */
  transact<T>(context: GarminStagingContext, work: (tx: GarminCanonicalTransaction) => T): Promise<T>;
}
