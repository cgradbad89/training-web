import { createHash } from "node:crypto";
import { decodeCompactWorkout } from "./compactWorkoutEnvelope.server";
import { digest, requireR1, type Policy, type ExactObject, type Attempt } from "./routineContracts.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import { verifyDirectory, decodeSpan, verifyEnvelope, sha256, type GarminStagingManifest } from "./stagingCodec";
import { parseProviderJson } from "./providerResponses";

type Metadata = {
  bucket: string;
  name: string;
  generation: string;
  timeFinalized: string;
  size: string;
  md5Hash: string;
  contentType: string;
  contentEncoding?: string;
};
type Read = { bucket: string; key: string; generation: string; ifGenerationMatch: string };
export type Reader = {
  metadata(query: Read, signal: AbortSignal): Promise<Metadata>;
  media(query: Read & { alt: "media" }, cap: number, signal: AbortSignal): Promise<Uint8Array>;
};
export type Writer = {
  create(
    query: { bucket: string; key: string; ifGenerationMatch: "0"; contentType: string },
    bytes: Buffer,
    signal: AbortSignal,
    guard: () => Promise<void>,
  ): Promise<Metadata>;
};
export function scope(p: Policy) {
  return { uid: p.ownerUid, accountKey: p.accountLineage, namespace: p.namespace, category: "workouts" as const };
}
export function contentType(key: string) {
  return key.includes("/parts/") ? "application/octet-stream" : "application/json";
}
export function proofOf(
  meta: Metadata,
  p: Policy,
  key: string,
  bytes: Uint8Array,
  from: number,
  until: number,
  now: number,
): ExactObject {
  const stamp = firestoreRevisionInstant(meta.timeFinalized);
  requireR1(
    key.startsWith(p.prefix) &&
      !key.includes("..") &&
      meta.bucket === p.bucket &&
      meta.name === key &&
      /^[1-9][0-9]{0,29}$/.test(meta.generation) &&
      typeof meta.generation === "string" &&
      meta.size === String(bytes.length) &&
      meta.contentType === contentType(key) &&
      (meta.contentEncoding === undefined || meta.contentEncoding === "identity") &&
      createHash("md5").update(bytes).digest("base64") === meta.md5Hash &&
      stamp !== undefined &&
      stamp >= millisecondInstant(from) &&
      stamp < millisecondInstant(until) &&
      stamp <= millisecondInstant(now),
  );
  return {
    key,
    bucket: p.bucket,
    generation: meta.generation,
    size: bytes.length,
    md5: meta.md5Hash,
    sha256: sha256(bytes),
    finalizedNs: meta.timeFinalized,
  };
}
export async function witnessObjects(
  reader: Reader,
  p: Policy,
  a: Attempt,
  binding: string,
  signal: AbortSignal,
  now: () => number,
  guard: () => Promise<void>,
) {
  const { ticket, proofs } = a;
  requireR1(proofs.length >= 3 && proofs.length <= 82);
  async function read(proof: ExactObject, key: string, cap: number) {
    requireR1(
      proof.key === key &&
        proof.bucket === p.bucket &&
        key.startsWith(p.prefix) &&
        !key.includes("..") &&
        /^[1-9][0-9]{0,29}$/.test(proof.generation) &&
        proof.size <= cap &&
        proof.size > 0,
    );
    const query = { bucket: p.bucket, key, generation: proof.generation, ifGenerationMatch: proof.generation };
    await guard();
    const meta = await reader.metadata(query, signal);
    await guard();
    const bytes = await reader.media({ ...query, alt: "media" }, cap, signal);
    requireR1(
      bytes.length <= cap &&
        digest(proofOf(meta, p, key, bytes, ticket.acceptedAt, ticket.cutoff, now())) === digest(proof),
    );
    return Buffer.from(bytes);
  }
  const compact = decodeCompactWorkout(
    { workoutId: ticket.activityId, startMs: ticket.workoutStartMs },
    await read(proofs[0], p.prefix + "private-import/" + binding, 512),
  );
  const raw = await read(proofs[proofs.length - 1], p.prefix + "manifest/" + binding, 65536);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  parseProviderJson(text);
  const manifest: GarminStagingManifest = JSON.parse(text);
  requireR1(
    JSON.stringify(manifest) === text &&
      manifest.source.activityKey === ticket.claimKey &&
      manifest.parts.length + 2 === proofs.length,
  );
  verifyDirectory(manifest, scope(p), manifest.generation);
  const parts = [];
  for (const part of manifest.parts) {
    const proof = proofs[part.ordinal + 1];
    requireR1(proof.generation === part.objectGeneration);
    parts.push(decodeSpan(part, await read(proof, p.prefix + "parts/" + part.objectKey, 163840)));
  }
  if (a.decision) requireR1(a.decision.payload.state==="eligible" && a.decision.payload.normalized===manifest.evidence.normalizedSha256);
  const detail = verifyEnvelope(manifest, Buffer.concat(parts));
  const session = detail.sessions[0];
  requireR1(
    session.startMs === ticket.workoutStartMs &&
      session.elapsedSeconds === compact.elapsedSeconds &&
      session.timerSeconds === compact.timerSeconds &&
      session.recordedDistanceM === compact.recordedDistanceM,
  );
  return { compact, manifest, detail };
}
