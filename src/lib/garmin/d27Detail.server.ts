import { validEnergy, type ActivityEnergy } from "@/utils/garminMetrics";
import { createHash } from "node:crypto";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { recordIssue, structureIssue } from "@/utils/normalizedWorkoutDetail";
import { readRunMetadata, type GarminWire, type DistanceSource, type RouteEvidence, type SourceLocalStart } from "@/utils/garminWorkout";
import { runLimits } from "./runLimits";
import { garminAddedKinds, garminRunKinds, isAddedKind, type GarminAddedKind, type GarminRunKind } from "./activityKinds";
import { decodeCompactWorkout } from "./compactWorkoutEnvelope.server";
import { serializeNormalizedFitDetail } from "./fitNormalization";
import { binary, readBounded, type Google } from "./ownerCloud.server";
import { ownerBucket } from "./routineOwnerAuthority.server";
import { digest, exact, requireR1 } from "./routineContracts.server";
import { syncLimits, type Candidate } from "./scheduledSync.server";

export const d27Prefix = "r1/owner/d27/";
const base = "https://storage.googleapis.com";
const objects = "/storage/v1/b/" + ownerBucket + "/o";
const hex = /^[a-f0-9]{64}$/;
const generationPattern = /^[1-9][0-9]{0,29}$/;

export type StoredDetail = { key: string; generation: string; sha256: string; bytes: number };
/** Original prepare order and Firestore map readback order are equivalent
 * only for the exact same four immutable object values. */
export function matchesPublication(record: { object: StoredDetail; id: string; startMs: number; claim: string },
  fingerprint: string, settlement?: string) {
  const { object, claim, id, startMs } = record;
  exact(object, "key generation sha256 bytes");
  const { key, generation, bytes, sha256 } = object;
  return [object, { key, generation, bytes, sha256 }, { bytes, generation, key, sha256 }].some(o =>
    (settlement === undefined || digest(o) === settlement) && fingerprint === digest([claim, id, startMs, o]));
}

function objectKey(claim: string) {
  requireR1(hex.test(claim));
  return d27Prefix + claim + ".json";
}
export function detailObjects(google: Google) {
  async function load(url: string, init: RequestInit, signal: AbortSignal, scope: "read" | "create") {
    const token = await google.access(scope, signal);
    return fetch(url, { ...init, signal, cache: "no-store", credentials: "omit", redirect: "error",
      headers: { ...init.headers, authorization: "Bearer " + token, "accept-encoding": "identity" } });
  }
  async function metadata(response: Response, key: string) {
    requireR1(response.ok && !response.redirected);
    const row = JSON.parse(await readBounded(response.body, AbortSignal.timeout(4000), 32768));
    requireR1(row.bucket === ownerBucket && row.name === key && generationPattern.test(row.generation) &&
      typeof row.size === "string" && /^[1-9][0-9]{0,8}$/.test(row.size) &&
      +row.size <= syncLimits.bytesPerAcquisition && row.contentType === "application/json");
    return { key, generation: row.generation as string, bytes: +row.size };
  }
  const objectURL = (key: string) => base + objects + "/" + encodeURIComponent(key);
  return {
    async create(claim: string, bytes: Buffer, sha256: string, signal: AbortSignal): Promise<StoredDetail> {
      const key = objectKey(claim);
      requireR1(bytes.length > 0 && bytes.length <= syncLimits.bytesPerAcquisition &&
        createHash("sha256").update(bytes).digest("hex") === sha256);
      const url = base + "/upload" + objects + "?uploadType=media&ifGenerationMatch=0&name=" + encodeURIComponent(key);
      const response = await load(url, { method: "POST", body: new Uint8Array(bytes),
        headers: { "content-type": "application/json" } }, signal, "create");
      return { ...await metadata(response, key), sha256 };
    },
    // The caller must have a persisted end-to-end digest from before upload.
    // This metadata lookup is only for recovering a lost create response.
    async find(claim: string, sha256: string, signal: AbortSignal): Promise<StoredDetail | undefined> {
      requireR1(hex.test(sha256));
      const key = objectKey(claim);
      const response = await load(objectURL(key), {}, signal, "read");
      if (response.status === 404) return;
      return { ...await metadata(response, key), sha256 };
    },
    async read(claim: string, object: StoredDetail, signal: AbortSignal) {
      requireR1(object.key === objectKey(claim) && generationPattern.test(object.generation) &&
        hex.test(object.sha256) && Number.isSafeInteger(object.bytes) && object.bytes > 0 &&
        object.bytes <= syncLimits.bytesPerAcquisition);
      const url = objectURL(object.key) + "?alt=media&generation=" + object.generation + "&ifGenerationMatch=" + object.generation;
      const response = await load(url, {}, signal, "read");
      requireR1(response.ok && !response.redirected);
      const raw = await readBounded(response.body, signal, object.bytes);
      requireR1(Buffer.byteLength(raw) === object.bytes && createHash("sha256").update(raw).digest("hex") === object.sha256);
      return raw;
    },
  };
}

/** v2 holds added activities. v1 stays the outdoor run envelope. */
export function encodeAddedDetail(kind: GarminAddedKind, detail: NormalizedDetail) {
  return Buffer.from(JSON.stringify({ v: 2, kind, normalized: serializeNormalizedFitDetail(detail) }));
}

function parseAddedDetail(envelope: { kind: unknown; normalized: unknown }, candidate: Pick<Candidate, "startMs">) {
  exact(envelope, "v kind normalized");
  const { kind, normalized } = envelope;
  requireR1(isAddedKind(kind) && typeof normalized === "string");
  const detail: NormalizedDetail = JSON.parse(normalized);
  const session = detail.sessions[0];
  const treadmill = kind === "treadmill_run";
  requireR1(detail.schemaVersion === 1 && detail.sessions.length === 1 && session.sport === garminAddedKinds[kind].sport &&
    (session.subtype === "treadmill") === treadmill && session.startMs === candidate.startMs &&
    session.timerSeconds > 0 && (!treadmill || (session.recordedDistanceM ?? 0) > 0) &&
    detail.records.every(row => row.latDeg === undefined && row.lonDeg === undefined) &&
    !recordIssue(detail.records) && !structureIssue(detail) && serializeNormalizedFitDetail(detail) === normalized);
  if (kind === "hiit" || kind === "cycling") {
    const ride = kind === "cycling";
    requireR1((ride ? session.recordedDistanceM === undefined || session.recordedDistanceM > 0
      : session.recordedDistanceM === undefined && detail.laps.every(lap => lap.distanceM === undefined)) &&
      [session, ...detail.laps].every(row => row.elevationGainM === undefined && row.elevationLossM === undefined &&
        row.cadenceSPM === undefined && (ride || row.reportedSpeedMps === undefined)) &&
      detail.records.every(row => row.altitudeM === undefined && row.cadenceSpm === undefined &&
        (ride || (row.distanceM === undefined && row.speedMps === undefined))));
  }
  return { kind, detail };
}

export interface StoredRunEnvelope extends SourceLocalStart {
  v: 3;
  kind: GarminRunKind;
  structured: boolean;
  route: RouteEvidence;
  distanceSource: DistanceSource;
  /** Absent on the original read-only v3 fixtures. Never overwrite FIT measurements. */
  correctedDistanceM?: number;
  normalized: string;
}

export function encodeRunDetail(input: Omit<StoredRunEnvelope, "v" | "normalized">, detail: NormalizedDetail): Buffer {
  const metadata = readRunMetadata(input, detail.sessions[0].startMs);
  return Buffer.from(JSON.stringify({ v: 3, ...metadata, correctedDistanceM: input.correctedDistanceM, normalized: serializeNormalizedFitDetail(detail) }));
}

function parseRunDetail(envelope: StoredRunEnvelope, candidate: Pick<Candidate, "startMs">) {
  exact(envelope, "v kind structured route distanceSource sourceDate sourceTime normalized" +
    (envelope.sourceTimeZone === undefined ? "" : " sourceTimeZone") +
    (envelope.correctedDistanceM === undefined ? "" : " correctedDistanceM"));
  const metadata = readRunMetadata(envelope, candidate.startMs);
  requireR1(typeof envelope.normalized === "string");
  const detail: NormalizedDetail = JSON.parse(envelope.normalized);
  const session = detail.sessions[0];
  requireR1(detail.schemaVersion === 1 && detail.sessions.length === 1 && session.sport === "running" &&
    session.startMs === candidate.startMs && session.timerSeconds > 0 && session.elapsedSeconds <= runLimits.elapsedSeconds &&
    session.recordedDistanceM !== undefined && session.recordedDistanceM > 0 && session.recordedDistanceM <= runLimits.distanceMeters &&
    (garminRunKinds[metadata.kind].route !== "never" ||
      detail.records.every(row => row.latDeg === undefined && row.lonDeg === undefined)) &&
    !recordIssue(detail.records) && !structureIssue(detail) && serializeNormalizedFitDetail(detail) === envelope.normalized);
  const { correctedDistanceM } = envelope;
  requireR1(correctedDistanceM === undefined || (metadata.distanceSource === "corrected" &&
    Number.isFinite(correctedDistanceM) && correctedDistanceM > 0 && correctedDistanceM <= runLimits.distanceMeters));
  return { v: 3 as const, ...metadata, correctedDistanceM, detail };
}

// v4 wraps one existing object, never another v4. No new summary or publication schema.
export function parseStoredDetail(raw: string, candidate: Pick<Candidate, "id" | "startMs">):
  ReturnType<typeof parseBase> & { energy?: ActivityEnergy } {
  const envelope = JSON.parse(raw);
  if (envelope?.v !== 4) return parseBase(envelope, candidate);
  exact(envelope, "v base energy");
  const result = parseBase(envelope.base, candidate);
  requireR1(JSON.stringify(envelope) === raw && validEnergy(envelope.energy, result.kind) &&
    !("distanceSource" in result && result.distanceSource === "corrected"));
  return { ...result, energy: envelope.energy };
}

function parseBase(envelope: ReturnType<typeof JSON.parse>, candidate: Pick<Candidate, "id" | "startMs">) {
  if (envelope?.v === 3) return parseRunDetail(envelope, candidate);
  if (envelope?.v === 2) return parseAddedDetail(envelope, candidate);
  exact(envelope, "v compact normalized");
  requireR1(envelope.v === 1 && typeof envelope.normalized === "string");
  const compact = decodeCompactWorkout({ workoutId: candidate.id, startMs: candidate.startMs }, binary(envelope.compact));
  const detail: NormalizedDetail = JSON.parse(envelope.normalized);
  const session = detail.sessions[0];
  requireR1(detail.schemaVersion === 1 && detail.sessions.length === 1 && session.sport === "running" &&
    session.startMs === candidate.startMs && session.elapsedSeconds === compact.elapsedSeconds &&
    session.timerSeconds === compact.timerSeconds && session.recordedDistanceM === compact.recordedDistanceM &&
    !recordIssue(detail.records) && !structureIssue(detail) && serializeNormalizedFitDetail(detail) === envelope.normalized);
  return { kind: "outdoor_run" as const, compact, detail };
}

export function workoutSummary(raw: ReturnType<typeof parseStoredDetail>, workoutId: string,
  activeGeneration: string, publicationRevision: number, importedMs: number, allRuns = false): GarminWire {
  if ("v" in raw) {
    requireR1(allRuns);
    const { startMs, timerSeconds, elapsedSeconds, recordedDistanceM, avgHeartRate, cadenceSPM, elevationGainM } = raw.detail.sessions[0];
    const distanceMeters = raw.distanceSource === "corrected" ? raw.correctedDistanceM : recordedDistanceM;
    requireR1(distanceMeters !== undefined && distanceMeters <= 10 * timerSeconds);
    return {
      schema: 3 as const, ...readRunMetadata(raw, startMs), workoutId, activeGeneration, publicationRevision, importedMs,
      startMs, timerSeconds, elapsedSeconds, distanceMeters,
      ...(avgHeartRate ? { avgHeartRate } : {}),
      ...(cadenceSPM ? { cadenceSPM } : {}),
      ...(elevationGainM === undefined ? {} : { elevationGainM }),
    };
  }
  if (raw.kind !== "outdoor_run") {
    const { startMs, timerSeconds, elapsedSeconds, recordedDistanceM, avgHeartRate, cadenceSPM } = raw.detail.sessions[0];
    const treadmill = raw.kind === "treadmill_run";
    // Missing values stay missing. Zero is not a measurement here.
    return {
      kind: raw.kind, workoutId, activeGeneration, publicationRevision, startMs, timerSeconds, elapsedSeconds, importedMs,
      ...((treadmill || raw.kind === "cycling") && recordedDistanceM !== undefined ? { distanceMeters: recordedDistanceM } : {}),
      ...(avgHeartRate ? { avgHeartRate } : {}),
      ...(treadmill && cadenceSPM ? { cadenceSPM } : {}),
    };
  }
  const { avgHeartRate, cadenceSPM, elevationGainM } = raw.detail.sessions[0];
  return {
    workoutId, activeGeneration, publicationRevision, startMs: Date.parse(raw.compact.startUtc),
    timerSeconds: raw.compact.timerSeconds, elapsedSeconds: raw.compact.elapsedSeconds,
    distanceMeters: raw.compact.recordedDistanceM, importedMs,
    ...(avgHeartRate === undefined ? {} : { avgHeartRate }),
    ...(cadenceSPM === undefined ? {} : { cadenceSPM }),
    ...(elevationGainM === undefined ? {} : { elevationGainM }),
  };
}
