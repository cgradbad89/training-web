import { isDeepStrictEqual } from "node:util";
import type { NormalizedDetail } from "@/types/workoutDetail";
import type { FitDecodeResult, FitIntakeResult } from "./fitIntake";
import { GarminExecution, GarminFailure, sameScope } from "./execution";
import type { GarminAuthority, GarminBinding, GarminScope } from "./execution";
import {
  completeManifest, decodeSpan, exactGeneration, isDigest, prepareStaging,
  requireStaging, StagingFailure, verifyDirectory, verifyEnvelope,
} from "./stagingCodec";
import type { GarminStagedPart, GarminStagingManifest, GarminStagingSource, GarminVerifiedEvidence } from "./stagingCodec";

export type { GarminStagedPart, GarminStagingManifest, GarminStagingSource, GarminVerifiedEvidence } from "./stagingCodec";

export type GarminStagingContext = Readonly<{
  scope: GarminScope;
  authority: GarminAuthority;
  binding: GarminBinding;
  deadline: number;
  signal: AbortSignal;
}>;

/** A trusted receipt from the authorized acquisition and normalization boundary. */
export type GarminStagingReceipt = Readonly<{
  scope: GarminScope;
  activityId: string;
  jobKey: string;
  source: GarminStagingSource;
  evidence: GarminVerifiedEvidence;
}>;

type ObjectReply = Readonly<{ generation: string; bytes: Uint8Array }>;
type ManifestKey = Readonly<{ generation: string }>;
type ExactKey = Readonly<{ objectKey: string; generation: string }>;

export interface GarminStagingReaderStorage {
  getManifest(context: GarminStagingContext, key: ManifestKey): Promise<GarminStagingManifest | undefined>;
  /** Read stored gzip bytes by exact object generation, with a bounded response body. */
  getExactPart(context: GarminStagingContext, key: ExactKey, maxBytes: number): Promise<ObjectReply | undefined>;
}

export interface GarminStagingWriterStorage extends GarminStagingReaderStorage {
  /** Atomically register the durable job reference under the current fence before any upload. */
  protectCandidate(context: GarminStagingContext, jobKey: string, key: ManifestKey): Promise<boolean>;
  /** A conflict is a precondition failure (GCS ifGenerationMatch=0). */
  createPart(
    context: GarminStagingContext, key: ManifestKey & { objectKey: string },
    bytes: Uint8Array, ifGenerationMatch: "0",
  ): Promise<{ status: "created"; generation: string } | { status: "conflict" }>;
  /** Only resolve the current generation after a create-only conflict. */
  findPartGeneration(context: GarminStagingContext, objectKey: string): Promise<string | undefined>;
  /** Create-only Firestore transaction. Confirm current owner, lease, fence, deadline and job reference at commit. */
  createComplete(
    context: GarminStagingContext, jobKey: string, manifest: GarminStagingManifest,
  ): Promise<"created" | "conflict" | "denied">;
}

export type GarminStagingWriter = Readonly<{
  // Independent of execution admission. Only a trusted receipt can attest the exact
  // FIT digest and normalized payload for this execution and activity.
  authorize(context: GarminStagingContext, receiptKey: string): Promise<GarminStagingReceipt | undefined>;
  storage: GarminStagingWriterStorage;
}>;

export type GarminStagingReader = Readonly<{
  authorize(context: GarminStagingContext, generation: string): Promise<boolean>;
  storage: GarminStagingReaderStorage;
}>;

type Failure = { status: "failed"; code: StagingFailure["code"] | "cancelled" | "deadline" };
type StageResult = { status: "staged"; manifest: GarminStagingManifest } | Failure;
type ReadResult = { status: "verified"; manifest: GarminStagingManifest; detail: NormalizedDetail } | Failure;

export function stagingFailure(execution: GarminExecution, error: unknown): Failure {
  try {
    execution.guard();
  } catch (interruption) {
    error = interruption;
  }
  if (error instanceof StagingFailure) return { status: "failed", code: error.code };
  if (error instanceof GarminFailure) {
    if (error.code === "cancelled" || error.code === "deadline") return { status: "failed", code: error.code };
    if (error.code === "lease") return { status: "failed", code: "stale" };
    if (["owner", "account", "continuity", "policy"].includes(error.code)) return { status: "failed", code: "denied" };
  }
  return { status: "failed", code: "storage" };
}

export async function stagingContext(execution: GarminExecution): Promise<GarminStagingContext> {
  const binding = await execution.check();
  const { uid, accountKey, namespace, category } = binding;
  return Object.freeze({
    scope: Object.freeze({ uid, accountKey, namespace, category }),
    authority: execution.authority, binding, deadline: execution.deadline, signal: execution.signal,
  });
}

async function readSpan(
  storage: GarminStagingReaderStorage, context: GarminStagingContext, execution: GarminExecution, part: GarminStagedPart,
) {
  const { objectKey, objectGeneration: generation } = part;
  const object = await execution.wait(() => storage.getExactPart(context, { objectKey, generation }, part.compressedBytes));
  requireStaging(object?.generation === generation);
  return decodeSpan(part, object.bytes);
}

async function verifyStored(
  storage: GarminStagingReaderStorage, context: GarminStagingContext, execution: GarminExecution,
  generation: string, manifest: GarminStagingManifest,
) {
  verifyDirectory(manifest, context.scope, generation);
  const canonical = Buffer.alloc(manifest.uncompressedBytes);
  for (const part of manifest.parts) {
    await execution.check();
    canonical.set(await readSpan(storage, context, execution, part), part.byteOffset);
  }
  return verifyEnvelope(manifest, canonical);
}

function verifyExpected(manifest: GarminStagingManifest, expected: ReturnType<typeof prepareStaging>) {
  // Source update time is a recheck hint. Same verified content can be restaged
  // after a provider metadata refresh while retaining the first immutable snapshot.
  const source = { ...expected.header.source };
  delete source.sourceUpdatedAt;
  if (manifest.source.sourceUpdatedAt !== undefined) source.sourceUpdatedAt = manifest.source.sourceUpdatedAt;
  requireStaging(expected.parts.length === manifest.parts.length);
  const parts = expected.parts.map(({ descriptor }, ordinal) => ({
    ...descriptor, objectGeneration: manifest.parts[ordinal].objectGeneration,
  }));
  const base = completeManifest({ ...expected.header, source }, parts);
  requireStaging(isDeepStrictEqual(base, manifest));
}

async function writePart(
  storage: GarminStagingWriterStorage, context: GarminStagingContext, execution: GarminExecution,
  key: ManifestKey, part: ReturnType<typeof prepareStaging>["parts"][number],
) {
  await execution.check();
  const { objectKey } = part.descriptor;
  const created = await execution.wait(() => storage.createPart(context, { ...key, objectKey }, Buffer.from(part.bytes), "0"));
  const generation = created.status === "conflict"
    ? await execution.wait(() => storage.findPartGeneration(context, objectKey))
    : created.generation;
  requireStaging(exactGeneration(generation));
  const descriptor = { ...part.descriptor, objectGeneration: generation };
  await readSpan(storage, context, execution, descriptor);
  return descriptor;
}

/** Disabled server entry point. There are no default permissions or storage bindings. */
export async function stageGarminDetail(
  writer: GarminStagingWriter, execution: GarminExecution,
  input: Readonly<{ receiptKey: string; activityId: string; result: FitDecodeResult | FitIntakeResult }>,
): Promise<StageResult> {
  try {
    execution.guard();
    const { receiptKey, activityId, result } = input;
    requireStaging(isDigest(receiptKey) && typeof activityId === "string" && /^[1-9][0-9]{0,18}$/.test(activityId) &&
      BigInt(activityId) <= BigInt("9223372036854775807") && result?.status === "normalized", "input");
    const context = await stagingContext(execution);
    const receipt = await execution.wait(() => writer.authorize(context, receiptKey));
    requireStaging(receipt && sameScope(context.scope, receipt.scope) && receipt.activityId === activityId &&
      isDigest(receipt.jobKey), "denied");
    const jobKey = receipt.jobKey;
    const expected = prepareStaging(context.scope, receipt.source, receipt.evidence, result);
    const key = { generation: expected.header.generation };
    const { storage } = writer;
    await execution.check();
    requireStaging(await execution.wait(() => storage.protectCandidate(context, jobKey, key)) === true, "stale");
    let manifest = await execution.wait(() => storage.getManifest(context, key));
    if (!manifest) {
      const parts = [];
      for (const part of expected.parts) parts.push(await writePart(storage, context, execution, key, part));
      const verified = completeManifest(expected.header, parts);
      await execution.check();
      const outcome = await execution.wait(() => storage.createComplete(context, jobKey, structuredClone(verified)));
      requireStaging(outcome !== "denied", "stale");
      if (outcome === "created") return { status: "staged", manifest: verified };
      requireStaging(outcome === "conflict", "storage");
      manifest = await execution.wait(() => storage.getManifest(context, key));
      requireStaging(manifest !== undefined);
    }
    await verifyStored(storage, context, execution, key.generation, manifest);
    verifyExpected(manifest, expected);
    await execution.check();
    return { status: "staged", manifest };
  } catch (error) {
    return stagingFailure(execution, error);
  }
}

/** Verified private read for the future publication transaction, subject to its separate read grant. */
export async function readGarminStagedDetail(
  reader: GarminStagingReader, execution: GarminExecution, generation: string,
): Promise<ReadResult> {
  try {
    execution.guard();
    requireStaging(isDigest(generation), "input");
    const context = await stagingContext(execution);
    requireStaging(await execution.wait(() => reader.authorize(context, generation)) === true, "denied");
    const manifest = await execution.wait(() => reader.storage.getManifest(context, { generation }));
    requireStaging(manifest !== undefined, "absent");
    const detail = await verifyStored(reader.storage, context, execution, generation, manifest);
    await execution.check();
    requireStaging(await execution.wait(() => reader.authorize(context, generation)) === true, "denied");
    await execution.check();
    return { status: "verified", manifest, detail };
  } catch (error) {
    return stagingFailure(execution, error);
  }
}
