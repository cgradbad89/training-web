import { createHash } from "node:crypto";
import { crc32, gzipSync, inflateRawSync } from "node:zlib";
import { isDeepStrictEqual } from "node:util";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { coverageIssue, recordIssue, structureIssue, validCount } from "@/utils/normalizedWorkoutDetail";
import type { FitDecodeResult, FitIntakeEvidence } from "./fitIntake";
import { fitDecoder, fitLimits, fitProfileVersions, fitProtocolVersions } from "./fitLimits.mjs";
import { fitNormalizationPolicy, serializeNormalizedFitDetail } from "./fitNormalization";
import type { GarminScope } from "./execution";

const partDecodedBytes = 128 * 1024;
const longestObjectGeneration = "18446744073709551615";
const legacyNormalizedBytes = 2 * 1024 * 1024;
export const GARMIN_STAGING_LIMITS = Object.freeze({
  normalizedBytes: fitLimits.normalizedBytes,
  records: fitLimits.records,
  partDecodedBytes,
  partEncodedBytes: 160 * 1024,
  parts: fitLimits.normalizedBytes / partDecodedBytes,
  directoryBytes: 32 * 1024,
  manifestBytes: 64 * 1024,
  cleanupObjects: 128,
});

const layoutVersion = "canonical-gzip-spans-v1";
const compressor = `zlib-${process.versions.zlib}`;
const gzipHeader = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 2, 255]);
const gzipTrailerBytes = 8;
const countKeys = ["definitions", "messages", "fieldValues", "records", "sessions", "laps", "events"] as const;
const detailKeys = ["schemaVersion", "records", "sessions", "laps", "events", "pauseIntervals", "coverage"];
const evidenceKeys = [
  "fitSha256", "uncompressedBytes", "protocolVersion", "fitProfileVersion", "counts",
  "parserVersion", "decoderProfileVersion", "decoderCommit", "normalizedSha256", "normalizedBytes",
  "normalizerVersion", "clockPolicyVersion", "classificationVersion",
] as const;

export type GarminNormalizedResult = Extract<FitDecodeResult, { status: "normalized" }>;
export type GarminVerifiedEvidence = Pick<GarminNormalizedResult["evidence"], (typeof evidenceKeys)[number]>;
export type GarminStagingSource = Readonly<{
  activityKey: string;
  sourceDate: string;
  sourceTimeZone?: string;
  sourceUpdatedAt?: number;
}>;
export type GarminStagedPart = Readonly<{
  ordinal: number;
  section: "envelope";
  byteOffset: number;
  compressedBytes: number;
  uncompressedBytes: number;
  sha256: string;
  objectKey: string;
  objectGeneration: string;
}>;

type PartLayout = Omit<GarminStagedPart, "objectGeneration">;
type StagingHeader = ReturnType<typeof describe>;
export type GarminStagingManifest = Readonly<StagingHeader & {
  complete: true;
  validationState: "verified";
  compressedBytes: number;
  uncompressedBytes: number;
  parts: readonly GarminStagedPart[];
}>;

export class StagingFailure extends Error {
  constructor(readonly code: "input" | "denied" | "stale" | "integrity" | "limit" | "absent" | "storage") {
    super(`Garmin private staging: ${code}`);
  }
}

export function requireStaging(condition: unknown, code: StagingFailure["code"] = "integrity"): asserts condition {
  if (!condition) throw new StagingFailure(code);
}

export function sha256(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

export function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function exactGeneration(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) &&
    (value.length < longestObjectGeneration.length || value <= longestObjectGeneration);
}

export function scopeKey(scope: GarminScope) {
  return sha256(JSON.stringify([scope.uid, scope.accountKey, scope.namespace, scope.category]));
}

export function partObjectKey(scope: GarminScope, generation: string, ordinal: number) {
  return `p08c/${scopeKey(scope)}/${generation}/${String(ordinal).padStart(4, "0")}.gz`;
}

function takeFields<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map(key => [key, value[key]])) as Pick<T, K>;
}

export function verifiedGarminEvidence(evidence: GarminNormalizedResult["evidence"]): GarminVerifiedEvidence {
  return takeFields(evidence, evidenceKeys);
}

function validateEvidence(evidence: GarminVerifiedEvidence) {
  requireStaging(evidence && Object.keys(evidence).length === evidenceKeys.length &&
    evidenceKeys.every(key => Object.hasOwn(evidence, key)) && isDigest(evidence.fitSha256) && isDigest(evidence.normalizedSha256));
  requireStaging(fitProfileVersions.includes(evidence.fitProfileVersion) &&
    fitProtocolVersions.includes(evidence.protocolVersion) &&
    evidence.parserVersion === fitDecoder.parserVersion && evidence.decoderProfileVersion === fitDecoder.profileVersion &&
    evidence.decoderCommit === fitDecoder.commit &&
    evidence.normalizerVersion === fitNormalizationPolicy.normalizerVersion &&
    evidence.classificationVersion === fitNormalizationPolicy.classificationVersion &&
    evidence.clockPolicyVersion === fitNormalizationPolicy.clockPolicyVersion);
  const { counts } = evidence;
  requireStaging(Object.keys(counts).length === countKeys.length &&
    countKeys.every(key => validCount(counts[key])));
  requireStaging(countKeys.every(key => counts[key] <= fitLimits[key]) &&
    evidence.uncompressedBytes <= fitLimits.expandedBytes &&
    evidence.normalizedBytes <= GARMIN_STAGING_LIMITS.normalizedBytes, "limit");
  requireStaging(validCount(evidence.uncompressedBytes) && evidence.uncompressedBytes > 0 &&
    validCount(evidence.normalizedBytes) && evidence.normalizedBytes > 0 &&
    counts.definitions > 0 && counts.messages > 0 && counts.fieldValues >= counts.messages &&
    counts.records > 0 && counts.sessions === 1 &&
    counts.records + counts.sessions + counts.laps + counts.events < counts.messages);
}

function validateDetailEvidence(detail: NormalizedDetail, { counts }: GarminVerifiedEvidence) {
  requireStaging(counts.records === detail.records.length && counts.sessions === detail.sessions.length &&
    counts.laps === detail.laps.length && counts.events === detail.events.length &&
    detail.records.every(row => row.ordinal < counts.messages) && detail.events.every(row => row.ordinal < counts.messages));
}

function validateArchive(evidence: FitIntakeEvidence) {
  requireStaging(isDigest(evidence.archiveSha256) && validCount(evidence.archiveBytes) &&
    validCount(evidence.compressedBytes) && evidence.compressedBytes > 0 && evidence.compressedBytes < evidence.archiveBytes);
  requireStaging(evidence.archiveBytes <= fitLimits.archiveBytes &&
    evidence.uncompressedBytes <= evidence.compressedBytes * fitLimits.expansionRatio, "limit");
}

function validateDetail(detail: NormalizedDetail) {
  requireStaging(detail.schemaVersion === 1 && Object.keys(detail).length === detailKeys.length &&
    Object.keys(detail).every(key => detailKeys.includes(key)) && Array.isArray(detail.pauseIntervals));
  for (const key of ["records", "sessions", "laps", "events"] as const) {
    requireStaging(Array.isArray(detail[key]));
    requireStaging(detail[key].length <= fitLimits[key], "limit");
  }
  requireStaging(detail.pauseIntervals.length <= fitLimits.events / 2, "limit");
  const session = detail.sessions[0];
  requireStaging(detail.records.length > 0 && detail.sessions.length === 1 && session.sport === "running" &&
    [undefined, "street", "generic"].includes(session.subtype) && session.zones === undefined &&
    session.elapsedSeconds > 0 && (detail.coverage.pauseState === "resolved" || !detail.pauseIntervals.length));
  // P08b v1 emits count-only coverage for every supported channel and bounded
  // enum tokens for events. Check before serializing potentially malformed input.
  requireStaging(Object.keys(detail.coverage).length === 12 &&
    Object.entries(detail.coverage).every(([channel, coverage]) => channel === "pauseState" ||
      (typeof coverage === "object" && coverage !== null && coverage.eligibleRecordCount === detail.records.length &&
        coverage.source === undefined && coverage.sensorRole === undefined)));
  requireStaging(detail.events.every(event => /^(timer|fit-event-\d{1,3})$/.test(event.type) &&
    /^(start|stop|stopAll|fit-type-\d{1,3})$/.test(event.eventType)));
  requireStaging(!recordIssue(detail.records) && !structureIssue(detail) &&
    !coverageIssue(detail.records, detail.coverage, detail.records.length, true));
  const endMs = session.startMs + Math.round(session.elapsedSeconds * 1000);
  const eventOrdinals = new Set(detail.events.map(event => event.ordinal));
  requireStaging(detail.records.every(record => record.tMs >= session.startMs - 1_000 &&
    record.tMs <= endMs + 1_000 && !eventOrdinals.has(record.ordinal)));
}

function generationIdentity(scope: GarminScope, source: GarminStagingSource, evidence: GarminVerifiedEvidence,
  compressorVersion: string) {
  const sourceBasis = sha256(JSON.stringify([
    "garmin-staging-source-v1", scopeKey(scope), source.activityKey, source.sourceDate,
    source.sourceTimeZone ?? null, evidence.fitSha256,
  ]));
  const generation = sha256(JSON.stringify([
    "garmin-staging-v1", sourceBasis, 1, layoutVersion, compressorVersion,
    ...evidenceKeys.filter(key => key !== "counts").map(key => evidence[key]),
    ...countKeys.map(key => evidence.counts[key]),
  ]));
  return { sourceBasis, generation };
}

function describe(
  scope: GarminScope, source: GarminStagingSource, evidence: GarminVerifiedEvidence, detail: NormalizedDetail,
  compressorVersion: string,
) {
  let maxRecordGapMs = 0;
  let equalTimestampPairs = 0;
  for (let i = 1; i < detail.records.length; i++) {
    const gapMs = detail.records[i].tMs - detail.records[i - 1].tMs;
    maxRecordGapMs = Math.max(maxRecordGapMs, gapMs);
    equalTimestampPairs += Number(gapMs === 0);
  }
  return {
    manifestVersion: 1 as const,
    state: "staged" as const,
    sourceProvider: "garmin" as const,
    scope,
    source,
    ...generationIdentity(scope, source, evidence, compressorVersion),
    evidence,
    streamSchemaVersion: detail.schemaVersion,
    coverage: detail.coverage,
    pauseCount: detail.pauseIntervals.length,
    density: { maxRecordGapMs, equalTimestampPairs },
    timingBasis: "fit-record-utc-and-reported-session",
    distanceBasis: detail.coverage.distance?.validCount ? "device-records" : "unavailable",
    storageKind: "private-gcs" as const,
    layoutVersion, compressorVersion,
  };
}

export function cleanSource(source: GarminStagingSource): GarminStagingSource {
  const { activityKey, sourceDate, sourceTimeZone, sourceUpdatedAt } = source;
  requireStaging(isDigest(activityKey) && typeof sourceDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sourceDate));
  const dateMs = Date.parse(sourceDate);
  requireStaging(Number.isFinite(dateMs) && new Date(dateMs).toISOString().slice(0, 10) === sourceDate);
  requireStaging(sourceTimeZone === undefined || (typeof sourceTimeZone === "string" &&
    /^[A-Za-z0-9_+/-]{1,64}$/.test(sourceTimeZone)));
  requireStaging(sourceUpdatedAt === undefined || (Number.isSafeInteger(sourceUpdatedAt) &&
    Number.isFinite(new Date(sourceUpdatedAt).getTime())));
  return {
    activityKey, sourceDate, ...(sourceTimeZone === undefined ? {} : { sourceTimeZone }),
    ...(sourceUpdatedAt === undefined ? {} : { sourceUpdatedAt }),
  };
}

export function prepareStaging(
  scope: GarminScope, source: GarminStagingSource, verified: GarminVerifiedEvidence, result: GarminNormalizedResult,
) {
  // Validate and serialize synchronously, before yielding control to a storage adapter.
  const { detail, evidence } = result;
  try {
    validateDetail(detail);
    requireStaging(detail.sessions[0].elapsedSeconds <= fitLimits.elapsedSeconds, "limit");
    validateArchive(evidence);
    const bound = verifiedGarminEvidence(evidence);
    validateEvidence(bound);
    validateDetailEvidence(detail, bound);
    requireStaging(isDeepStrictEqual(bound, verified), "denied");
    const canonical = Buffer.from(serializeNormalizedFitDetail(detail));
    requireStaging(canonical.length <= GARMIN_STAGING_LIMITS.normalizedBytes, "limit");
    requireStaging(canonical.length === bound.normalizedBytes && sha256(canonical) === bound.normalizedSha256);
    // Use an owned copy of the trusted evidence and normalized coverage.
    const snapshot: NormalizedDetail = JSON.parse(canonical.toString("utf8"));
    validateDetail(snapshot);
    const header = structuredClone(describe(scope, cleanSource(source), bound, snapshot, compressor));
    const parts = [];
    for (let offset = 0; offset < canonical.length; offset += GARMIN_STAGING_LIMITS.partDecodedBytes) {
      const span = canonical.subarray(offset, offset + GARMIN_STAGING_LIMITS.partDecodedBytes);
      const bytes = gzipSync(span, { level: 9 });
      bytes[9] = 255; // Fixed gzip OS marker across runtimes using the same compressor version.
      requireStaging(bytes.length <= GARMIN_STAGING_LIMITS.partEncodedBytes, "limit");
      const descriptor: PartLayout = {
        ordinal: parts.length, section: "envelope", byteOffset: offset,
        compressedBytes: bytes.length, uncompressedBytes: span.length,
        sha256: sha256(bytes), objectKey: partObjectKey(scope, header.generation, parts.length),
      };
      parts.push({ descriptor, bytes });
    }
    // Budget for the longest permitted object generations before writing anything.
    completeManifest(header, parts.map(({ descriptor }) => ({ ...descriptor, objectGeneration: longestObjectGeneration })));
    return { header, parts };
  } catch (error) {
    if (error instanceof StagingFailure) throw error;
    throw new StagingFailure("input");
  }
}

// Firestore document sizing uses UTF-8 string plus one byte, eight bytes per numeric
// value and 32 bytes per map/document. Reserve additional space for the doc path.
function firestoreBytes(value: unknown, depth = 0): number {
  requireStaging(depth <= 8, "limit");
  if (typeof value === "string") return Buffer.byteLength(value) + 1;
  if (typeof value === "number") return 8;
  if (typeof value === "boolean") return 1;
  if (Array.isArray(value)) return value.reduce((sum, item: unknown) => sum + firestoreBytes(item, depth + 1), 0);
  requireStaging(value !== null && typeof value === "object");
  return Object.entries(value).reduce((sum, [key, item]) => sum + firestoreBytes(key) + firestoreBytes(item, depth + 1), 32);
}

function checkManifestBudget(manifest: GarminStagingManifest) {
  requireStaging(manifest.parts.length <= GARMIN_STAGING_LIMITS.parts, "limit");
  requireStaging(firestoreBytes(manifest.parts) <= GARMIN_STAGING_LIMITS.directoryBytes &&
    firestoreBytes(manifest) + 1_024 <= GARMIN_STAGING_LIMITS.manifestBytes, "limit");
}

export function completeManifest(header: StagingHeader, parts: readonly GarminStagedPart[]): GarminStagingManifest {
  const manifest = {
    ...header, complete: true as const, validationState: "verified" as const, parts,
    compressedBytes: parts.reduce((sum, part) => sum + part.compressedBytes, 0),
    uncompressedBytes: header.evidence.normalizedBytes,
  };
  checkManifestBudget(manifest);
  return manifest;
}

export function verifyDirectory(manifest: GarminStagingManifest, scope: GarminScope, generation: string) {
  requireStaging(manifest.manifestVersion === 1 && manifest.state === "staged" && manifest.complete === true &&
    manifest.validationState === "verified" && manifest.storageKind === "private-gcs" &&
    manifest.streamSchemaVersion === 1 && manifest.layoutVersion === layoutVersion && typeof manifest.compressorVersion === "string" &&
    /^zlib-[A-Za-z0-9.+-]{1,32}$/.test(manifest.compressorVersion) && manifest.generation === generation &&
    isDeepStrictEqual(manifest.scope, scope) && Array.isArray(manifest.parts) && manifest.parts.length > 0);
  checkManifestBudget(manifest);
  validateEvidence(manifest.evidence);
  const source = cleanSource(manifest.source);
  const identity = generationIdentity(scope, source, manifest.evidence, manifest.compressorVersion);
  requireStaging(isDeepStrictEqual(source, manifest.source) && identity.generation === generation &&
    identity.sourceBasis === manifest.sourceBasis);
  let decoded = 0;
  let encoded = 0;
  for (const [ordinal, part] of manifest.parts.entries()) {
    requireStaging(Object.keys(part).length === 8 && part.ordinal === ordinal && part.section === "envelope" && part.byteOffset === decoded &&
      part.objectKey === partObjectKey(scope, generation, ordinal) && exactGeneration(part.objectGeneration) &&
      isDigest(part.sha256) && Number.isSafeInteger(part.compressedBytes) &&
      part.compressedBytes > 0 && part.compressedBytes <= GARMIN_STAGING_LIMITS.partEncodedBytes &&
      Number.isSafeInteger(part.uncompressedBytes) && part.uncompressedBytes > 0 &&
      part.uncompressedBytes <= GARMIN_STAGING_LIMITS.partDecodedBytes &&
      (ordinal === manifest.parts.length - 1 || part.uncompressedBytes === GARMIN_STAGING_LIMITS.partDecodedBytes));
    decoded += part.uncompressedBytes;
    encoded += part.compressedBytes;
  }
  requireStaging(decoded === manifest.uncompressedBytes && decoded === manifest.evidence.normalizedBytes &&
    decoded <= GARMIN_STAGING_LIMITS.normalizedBytes && encoded === manifest.compressedBytes);
}

export function decodeSpan(part: GarminStagedPart, encoded: Uint8Array) {
  requireStaging(encoded instanceof Uint8Array && encoded.byteLength === part.compressedBytes && sha256(encoded) === part.sha256);
  try {
    const bytes = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    const trailer = bytes.length - gzipTrailerBytes;
    requireStaging(trailer > gzipHeader.length && bytes.subarray(0, gzipHeader.length).equals(gzipHeader));
    const deflated = bytes.subarray(gzipHeader.length, trailer);
    // Node returns the engine with info:true. @types/node 20 declares only the buffer result.
    const { buffer: span, engine } = inflateRawSync(deflated, { maxOutputLength: part.uncompressedBytes, info: true }) as unknown as {
      buffer: Buffer; engine: { bytesWritten: number };
    };
    requireStaging(engine.bytesWritten === deflated.length && span.byteLength === part.uncompressedBytes &&
      bytes.readUInt32LE(trailer) === crc32(span) && bytes.readUInt32LE(trailer + 4) === span.byteLength);
    return span;
  } catch {
    throw new StagingFailure("integrity");
  }
}

export function verifyEnvelope(manifest: GarminStagingManifest, canonical: Buffer): NormalizedDetail {
  try {
    requireStaging(canonical.length === manifest.uncompressedBytes && sha256(canonical) === manifest.evidence.normalizedSha256);
    const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(canonical);
    const detail: NormalizedDetail = JSON.parse(json);
    validateDetail(detail);
    validateDetailEvidence(detail, manifest.evidence);
    // Previously readable small v1 generations retain their original clock envelope.
    requireStaging(canonical.length <= legacyNormalizedBytes || detail.sessions[0].elapsedSeconds <= fitLimits.elapsedSeconds);
    requireStaging(json === serializeNormalizedFitDetail(detail));
    const rebuilt = completeManifest(describe(manifest.scope, cleanSource(manifest.source),
      takeFields(manifest.evidence, evidenceKeys), detail, manifest.compressorVersion), manifest.parts);
    requireStaging(isDeepStrictEqual(rebuilt, manifest));
    return detail;
  } catch {
    throw new StagingFailure("integrity");
  }
}
