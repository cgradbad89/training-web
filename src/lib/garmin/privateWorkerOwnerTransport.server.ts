// Detached production candidate only. No browser/route/credential wiring is installed.
import { Buffer } from "node:buffer";
import type { KeyObject } from "node:crypto";
import type { HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import { GarminFailure } from "./execution";
import { garminExecutionHeader, isGarminManualRequestId, type GarminWorkoutStatus } from "./manualWorkoutStatus";
import { mintPrivateWorkerRequestPermit, type PrivateWorkerRequest } from "./privateWorkerRequestPermit.server";
import { createPrivateWorkerTransportIdentity, privateWorkerAudience,
  type VerifiedVercelWorkerBinding } from "./privateWorkerTransportIdentity.server";

const appOrigin = "https://training-web-rho.vercel.app";
const path = "/api/garmin/workouts";
const workerTarget = `${privateWorkerAudience}${path}` as const;
const bodyBytesLimit = 256;
const maxObservation = 15 * 60_000;
const review: GarminWorkoutStatus = Object.freeze({ state: "partial", issue: "review" });

type Pin = Readonly<{
  ownerUid: string;
  commandId: string;
  dispatchId: string;
  cutoff: number;
  observeUntil: number;
}>;
type Dependencies = Readonly<{
  verifyOwner(request: Request): Promise<HubOwnerAuthResult>;
  // Trusted server runtime provider only; never obtain this from caller request headers.
  readPlatformAssertion(signal: AbortSignal): Promise<string>;
  permitSigningKey: KeyObject;
  binding: VerifiedVercelWorkerBinding;
  googleTransport: typeof fetch;
  workerTransport: typeof fetch;
}>;

function abortWork<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new GarminFailure("cancelled"));
    const abort = () => reject(new GarminFailure("cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    void Promise.resolve().then(() => {
      if (signal.aborted) throw new GarminFailure("cancelled");
      return fn();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function closeQuietly(response: Response) {
  void response.body?.cancel().catch(() => undefined);
}

async function status(res: Response, signal: AbortSignal, post: boolean): Promise<GarminWorkoutStatus> {
  if (res.status !== 200 || res.redirected || (res.url && res.url !== workerTarget) || !res.body ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(res.headers.get("content-type") ?? "") ||
      res.headers.has("content-encoding")) {
    closeQuietly(res);
    return review;
  }
  const length = res.headers.get("content-length");
  if (length !== null && (!/^[1-9][0-9]{0,2}$/.test(length) || Number(length) > bodyBytesLimit)) {
    closeQuietly(res);
    return review;
  }
  const reader = res.body.getReader();
  let size = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const part = await abortWork(() => reader.read(), signal);
      signal.throwIfAborted();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > bodyBytesLimit) return review;
      parts.push(Uint8Array.from(part.value));
    }
    if (!size || (length !== null && size !== Number(length))) return review;
    // Detached ingress emits the canonical single-field Response.json envelope. Reject extras/duplicate keys.
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
    if (raw === '{"state":"completed"}') return { state: "completed" };
    if (raw === '{"state":"running"}') return { state: "running" };
    if (raw === '{"state":"paused"}') return { state: "paused" };
    if (raw === '{"state":"partial","issue":"review"}') return review;
    if (!post && raw === '{"state":"idle"}') return { state: "idle" };
    return review;
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Invoked only by a future server adapter, after the normal route parses its own command.
 * The browser Request is used only for local owner/origin checks. Its headers and raw bytes
 * never go to Cloud Run. Status uses the same frozen command proof but sends no dispatch header.
 * A per-instance latch is defensive only: the worker durable ledger must enforce single use.
 */
export function createPrivateWorkerOwnerTransport(input: Pin, deps: Dependencies) {
  const pin = Object.freeze({ ...input });
  const { permitSigningKey, verifyOwner, readPlatformAssertion, workerTransport, googleTransport } = deps;
  if (typeof window !== "undefined" || !/^[A-Za-z0-9_-]{1,128}$/.test(pin.ownerUid) ||
      !isGarminManualRequestId(pin.commandId) || !isGarminManualRequestId(pin.dispatchId) ||
      pin.commandId === pin.dispatchId || !Number.isSafeInteger(pin.cutoff) || pin.cutoff < 1 ||
      !Number.isSafeInteger(pin.observeUntil) || pin.observeUntil < pin.cutoff || pin.observeUntil - pin.cutoff > maxObservation ||
      permitSigningKey?.type !== "private" || permitSigningKey.asymmetricKeyType !== "ed25519" ||
      typeof verifyOwner !== "function" || typeof readPlatformAssertion !== "function" ||
      typeof workerTransport !== "function" || typeof googleTransport !== "function") throw new GarminFailure("policy");
  const issueTransport = createPrivateWorkerTransportIdentity(deps.binding, googleTransport);
  const canonicalBody = JSON.stringify({ action: "sync", requestId: pin.commandId });
  let syncStarted = false;

  async function call(request: Request, post: boolean, command?: unknown): Promise<GarminWorkoutStatus> {
    const method = post ? "POST" : "GET";
    const requestOrigin = request.headers.get("origin");
    if (request.method !== method || request.url !== appOrigin + path ||
        (post ? requestOrigin !== appOrigin : requestOrigin !== null && requestOrigin !== appOrigin) ||
        request.headers.get("sec-fetch-site") === "cross-site" || (!post && request.body !== null)) throw new GarminFailure("owner");
    if (post && (!command || typeof command !== "object" || Object.getPrototypeOf(command) !== Object.prototype ||
        Object.keys(command).length !== 2 || !Object.hasOwn(command, "action") || !Object.hasOwn(command, "requestId") ||
        (command as Record<string, unknown>).action !== "sync" ||
        (command as Record<string, unknown>).requestId !== pin.commandId)) throw new GarminFailure("input");

    const deadline = Math.min(post ? pin.cutoff : pin.observeUntil, Date.now() + (post ? 30_000 : 5_000));
    const validation = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
    let owner: HubOwnerAuthResult;
    try { owner = await abortWork(() => verifyOwner(request), validation); } catch { throw new GarminFailure("owner"); }
    if (!owner.ok || owner.uid !== pin.ownerUid) throw new GarminFailure("owner");
    if (Date.now() >= deadline) return review;

    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]);
    const guard = () => {
      signal.throwIfAborted();
      if (Date.now() >= deadline) throw new GarminFailure("deadline");
    };

    try {
      guard();
      if (post) {
        if (syncStarted) return review;
        syncStarted = true;
      }
      const assertion = await abortWork(() => readPlatformAssertion(signal), signal);
      guard();
      const token = await abortWork(() => issueTransport(assertion, deadline, signal), signal);
      guard();
      const operation: PrivateWorkerRequest = {
        ...(post ? { method: "POST", scope: "workouts:sync" } : { method: "GET", scope: "workouts:status" }),
        ownerUid: pin.ownerUid, target: workerTarget, commandId: pin.commandId,
        dispatchId: pin.dispatchId, body: Buffer.from(post ? canonicalBody : "", "utf8"),
      };
      const permit = mintPrivateWorkerRequestPermit(operation, permitSigningKey, Math.min(deadline, Date.now() + 10_000));
      const headers: Record<string, string> = {
        "x-serverless-authorization": `Bearer ${token}`,
        authorization: `Bearer ${token}~${permit}`,
        accept: "application/json",
      };
      if (post) {
        headers["content-type"] = "application/json";
        headers[garminExecutionHeader] = pin.dispatchId;
      }
      const result = await abortWork(() => {
        guard();
        return workerTransport(workerTarget, {
          method, redirect: "error", cache: "no-store", signal,
          headers, ...(post ? { body: canonicalBody } : {}),
        }).then(response => {
          if (signal.aborted || Date.now() >= deadline) {
            closeQuietly(response);
            throw new GarminFailure("deadline");
          }
          return response;
        });
      }, signal);
      const mapped = await status(result, signal, post);
      guard();
      return mapped;
    } catch {
      // No diagnostic/credential propagation, replay, status refresh or second dispatch.
      return review;
    }
  }

  return Object.freeze({ status: (request: Request) => call(request, false),
    sync: (request: Request, parsedCommand: unknown) => call(request, true, parsedCommand) });
}
