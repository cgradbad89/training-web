// Detached one-owner worker ingress. A production listener/credential composition is not installed.
import type { KeyObject } from "node:crypto";
import {
  verifyPrivateWorkerRequestPermit, type PrivateWorkerRequest,
} from "../../src/lib/garmin/privateWorkerRequestPermit.server.ts";
import {
  privateWorkerAudience, privateWorkerInvoker,
} from "../../src/lib/garmin/privateWorkerTransportIdentity.server.ts";
import type { GarminWorkoutStatus } from "../../src/lib/garmin/manualWorkoutStatus.ts";
import type { ImportPin, ImportStatus } from "./durableImport.mts";

export const ownerIngressTarget = `${privateWorkerAudience}/api/garmin/workouts` as const;
const expectedInvokerSubject = "101593071715521203217";
const commandHeader = "x-garmin-pilot-execution";
const maxBody = 256;
const safeHeaders = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Ledger = {
  import(input: ImportPin): Promise<ImportStatus>;
  status(input: ImportPin, signal: AbortSignal): Promise<{ status: ImportStatus }>;
};
type WorkloadClaims = Readonly<{
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  exp?: unknown;
  nbf?: unknown;
}>;
type IngressConfig = {
  pin: ImportPin;
  permitKey: KeyObject;
  // This must verify the Google signature and ensure trusted time/key material, not decode claims.
  verifyWorkload: (token: string, audience: string, signal: AbortSignal) => Promise<WorkloadClaims | undefined>;
  ledger: Ledger;
};

const review = Object.freeze({ state: "partial", issue: "review" } satisfies GarminWorkoutStatus);
function reply(code: number, status: GarminWorkoutStatus = { state: "failed" }) {
  return Response.json(status, { status: code, headers: safeHeaders });
}
function bounded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("ingress closed"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
function validWorkload(claims: WorkloadClaims | undefined) {
  const now = Math.floor(Date.now() / 1000);
  return !!claims && (claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com") &&
    claims.aud === privateWorkerAudience && claims.sub === expectedInvokerSubject &&
    claims.email === privateWorkerInvoker && claims.email_verified === true &&
    typeof claims.exp === "number" && Number.isSafeInteger(claims.exp) && claims.exp > now &&
    (claims.nbf === undefined || (typeof claims.nbf === "number" && Number.isSafeInteger(claims.nbf) && claims.nbf <= now));
}
async function readPost(request: Request, signal: AbortSignal) {
  const length = request.headers.get("content-length");
  if (request.headers.get("content-type") !== "application/json" || request.headers.has("content-encoding") ||
      (length !== null && (!/^[1-9][0-9]{0,2}$/.test(length) || Number(length) > maxBody)) || !request.body) {
    throw new Error("invalid request body");
  }
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await bounded(reader.read(), signal);
      if (item.done) break;
      size += item.value.byteLength;
      if (size > maxBody) throw new Error("invalid request body");
      parts.push(item.value);
    }
    if (!size || (length !== null && size !== Number(length))) throw new Error("invalid request body");
    return Buffer.concat(parts);
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
function publicStatus(status: unknown): GarminWorkoutStatus {
  switch (status) {
    case "published": return { state: "completed" };
    case "missing": return { state: "idle" };
    case "pending": return { state: "running" };
    case "cancelled": return { state: "paused" };
    default: return review;
  }
}

export function createOwnerWorkerIngress({ pin, permitKey, verifyWorkload, ledger }: IngressConfig) {
  const frozenPin = Object.freeze({ ...pin });
  if (permitKey.type !== "public" || permitKey.asymmetricKeyType !== "ed25519" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(frozenPin.owner) || !uuid.test(frozenPin.command) ||
      !uuid.test(frozenPin.dispatch) || frozenPin.command === frozenPin.dispatch ||
      !Number.isSafeInteger(frozenPin.cutoff) || frozenPin.cutoff < 1) throw new Error("invalid worker ingress policy");
  const expectedBody = Buffer.from(JSON.stringify({ action: "sync", requestId: frozenPin.command }), "utf8");
  return async (request: Request) => {
    if (request.url !== ownerIngressTarget) return reply(404);
    const method = request.method;
    if (method !== "GET" && method !== "POST") return reply(405);
    if (request.signal.aborted) return reply(503);
    const credentials = request.headers.get("authorization");
    if (!credentials || credentials.length > 10_300) return reply(403);
    // Transport's x-serverless-authorization is for Cloud Run; only verify the intact Google JWT
    // and independent proof carried together in the server-owned application Authorization header.
    const pair = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)~([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(credentials);
    if (!pair || pair[1].length > 8192 || pair[2].length > 2048) return reply(403);
    const post = method === "POST";
    const remaining = frozenPin.cutoff - Date.now();
    if (post && remaining <= 0) return reply(403);
    if (post ? request.headers.get(commandHeader) !== frozenPin.dispatch
      : request.body !== null || request.headers.has(commandHeader)) return reply(400);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(post ? Math.min(35_000, remaining) : 5_000)]);
    try {
      const authentication = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      authentication.throwIfAborted();
      const claims = await bounded(verifyWorkload(pair[1], privateWorkerAudience, authentication), authentication);
      if (!validWorkload(claims)) return reply(403);
      const body = post ? await readPost(request, AbortSignal.any([signal, AbortSignal.timeout(2_000)])) : new Uint8Array(0);
      if (post && !expectedBody.equals(body)) return reply(400);
      const operation: PrivateWorkerRequest = {
        ...(post ? { method: "POST", scope: "workouts:sync" } : { method: "GET", scope: "workouts:status" }),
        ownerUid: frozenPin.owner, target: ownerIngressTarget, commandId: frozenPin.command,
        dispatchId: frozenPin.dispatch, body,
      };
      if (!validWorkload(claims) || !verifyPrivateWorkerRequestPermit(pair[2], operation, permitKey)) return reply(403);
      signal.throwIfAborted();
      if (post && Date.now() >= frozenPin.cutoff) return reply(403);
      if (post) {
        // Admission and duplicate enforcement remain atomic in the ledger. The ingress only
        // bounds waiting; an admitted worker is governed by its durable cutoff, not browser disconnect.
        const outcome = await bounded(ledger.import(frozenPin), signal);
        if (Date.now() >= frozenPin.cutoff) return reply(200, review);
        signal.throwIfAborted();
        if (outcome !== "published") return reply(200, outcome === "missing" ? review : publicStatus(outcome));
      }
      // Never turn an import acknowledgement into visibility. Assert the durable read gate again.
      const result = await bounded(ledger.status(frozenPin, signal), signal);
      if (post && Date.now() >= frozenPin.cutoff) return reply(200, review);
      signal.throwIfAborted();
      return reply(200, publicStatus(result.status));
    } catch {
      // Do not disclose authentication, network, provider, ledger or storage details.
      return reply(503);
    }
  };
}
