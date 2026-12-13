// Server-only distinct app proof. Durable one-use admission is NOT implemented by this codec.
import { createHash, sign, verify, type KeyObject } from "node:crypto";
import { Buffer } from "node:buffer";
import { privateWorkerAudience } from "./privateWorkerTransportIdentity.server";

const domain = "training-web-garmin-private/request-v1";
const workerPath = "/api/garmin/workouts";
const maxBodyBytes = 8192;
const maxProofBytes = 2048;
const maxAge = 30_000;
const invalid = () => new Error("Private worker request permit invalid");
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

type Operation = Readonly<{ method: "POST"; scope: "workouts:sync" }> |
  Readonly<{ method: "GET"; scope: "workouts:status" }> |
  Readonly<{ method: "DELETE"; scope: "workouts:cancel" }>;

export type PrivateWorkerRequest = Operation & Readonly<{
  ownerUid: string;
  target: `${typeof privateWorkerAudience}${typeof workerPath}`;
  commandId: string;
  dispatchId: string;
  body: Uint8Array;
}>;

function fields(request: PrivateWorkerRequest) {
  if (typeof window !== "undefined" || typeof request.ownerUid !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(request.ownerUid) ||
      request.target !== privateWorkerAudience + workerPath ||
      typeof request.commandId !== "string" || !uuid.test(request.commandId) ||
      typeof request.dispatchId !== "string" || !uuid.test(request.dispatchId) || request.dispatchId === request.commandId ||
      !(request.body instanceof Uint8Array) || request.body.byteLength > maxBodyBytes ||
      !((request.method === "POST" && request.scope === "workouts:sync" && request.body.byteLength > 0) ||
        (request.method === "GET" && request.scope === "workouts:status" && request.body.byteLength === 0) ||
        (request.method === "DELETE" && request.scope === "workouts:cancel" && request.body.byteLength === 0))) throw invalid();
  return [domain, request.ownerUid, request.method, request.target, request.commandId, request.dispatchId,
    request.scope, createHash("sha256").update(request.body).digest("hex")] as const;
}

function payload(request: PrivateWorkerRequest, issuedAt: number, expiresAt: number) {
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || issuedAt < 1 ||
      expiresAt <= issuedAt || expiresAt - issuedAt > maxAge) throw invalid();
  return Buffer.from(JSON.stringify([...fields(request), issuedAt, expiresAt]), "utf8");
}

function keyIs(key: KeyObject, type: "private" | "public") {
  return key?.type === type && key.asymmetricKeyType === "ed25519";
}

export function mintPrivateWorkerRequestPermit(request: PrivateWorkerRequest, key: KeyObject, expiresAt: number): string {
  if (!keyIs(key, "private")) throw invalid();
  const message = payload(request, Date.now(), expiresAt);
  return message.toString("base64url") + "." + sign(null, message, key).toString("base64url");
}

export function verifyPrivateWorkerRequestPermit(proof: unknown, expected: PrivateWorkerRequest, key: KeyObject): boolean {
  try {
    if (!keyIs(key, "public") || typeof proof !== "string" || proof.length > maxProofBytes ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(proof)) return false;
    const [encoded, encodedSignature] = proof.split(".");
    const message = Buffer.from(encoded, "base64url");
    const signature = Buffer.from(encodedSignature, "base64url");
    if (message.toString("base64url") !== encoded || signature.length !== 64 ||
        signature.toString("base64url") !== encodedSignature) return false;
    const values: unknown = JSON.parse(message.toString("utf8"));
    if (!Array.isArray(values) || values.length !== 10) return false;
    const [issuedAt, expiresAt] = values.slice(8);
    const now = Date.now();
    if (typeof issuedAt !== "number" || typeof expiresAt !== "number" || issuedAt > now || now >= expiresAt ||
        !message.equals(payload(expected, issuedAt, expiresAt))) return false;
    return verify(null, message, key, signature);
  } catch {
    return false;
  }
}
