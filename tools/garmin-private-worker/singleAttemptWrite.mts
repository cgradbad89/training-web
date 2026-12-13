// Detached Cloud Storage / Firestore mutation transport. No SDK, redirect, retry,
// proxy, pooled socket or fallback. Higher layers still own admission and quarantine.
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { Readable } from "node:stream";

const storage = "/upload/storage/v1/b/malignant-metro-training-garmin-private/o";
const firestore = "/v1/projects/malignant-metro/databases/training-garmin-private/documents:commit";
const closed = () => Error("Private write transport closed");

export type NativeStorageWriteFailure = "storage-write-http-auth" | "storage-write-http-conflict" |
  "storage-write-http-other" | "storage-write-transport";

// These are closed, documented status/reason tokens, not provider text.
const reasons: Readonly<Partial<Record<number, readonly string[]>>> = {
  400: ["badRequest", "invalid", "invalidArgument", "invalidParameter", "required"],
  401: ["authError", "required"],
  403: ["forbidden", "insufficientPermissions", "rateLimitExceeded", "userRateLimitExceeded"],
  404: ["notFound"],
  409: ["conflict"],
  412: ["conditionNotMet"],
  429: ["rateLimitExceeded", "userRateLimitExceeded"],
  500: ["backendError", "internalError"],
  503: ["backendError"],
};
const canonical: Readonly<Partial<Record<number, readonly string[]>>> = {
  400: ["INVALID_ARGUMENT", "FAILED_PRECONDITION", "OUT_OF_RANGE"],
  401: ["UNAUTHENTICATED"], 403: ["PERMISSION_DENIED"], 404: ["NOT_FOUND"],
  409: ["ALREADY_EXISTS", "ABORTED"], 429: ["RESOURCE_EXHAUSTED"],
  500: ["INTERNAL", "UNKNOWN", "DATA_LOSS"], 503: ["UNAVAILABLE"], 504: ["DEADLINE_EXCEEDED"],
};
export type StorageHttpDiagnostic = Readonly<{ status: number; reason?: string; canonical?: string }>;

export class NativeStorageWriteError extends Error {
  readonly stage: NativeStorageWriteFailure;
  readonly http?: StorageHttpDiagnostic;
  constructor(stage: NativeStorageWriteFailure, http?: StorageHttpDiagnostic) {
    super("Private write transport closed");
    this.stage = stage;
    this.http = http;
  }
}

const maxErrorBytes = 2048;
const maxErrorWaitMs = 100;
function safeHttpFinding(status: number, bytes: Uint8Array): StorageHttpDiagnostic {
  try {
    const e = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))?.error;
    if (!e || e.code !== status || Object.getPrototypeOf(e) !== Object.prototype) return { status };
    // Select the actual allowlist entries rather than returning any strings
    // directly from the parsed body. Conflicting reasons are omitted.
    const seen = new Set<string>();
    if (Array.isArray(e.errors) && e.errors.length <= 8) {
      for (const row of e.errors) {
        const match = reasons[status]?.find(known => known === row?.reason);
        if (match) seen.add(match);
      }
    }
    const reason = seen.size === 1 ? [...seen][0] : undefined;
    const code = canonical[status]?.find(known => known === e.status);
    return { status, ...(reason ? { reason } : {}), ...(code ? { canonical: code } : {}) };
  } catch { return { status }; }
}

// Optional diagnostics only after failed GCS headers already arrived. Never
// extend the write deadline, decompress, resolve a redirect, or expose a body.
function inspectStorageFailure(result: IncomingMessage, status: number, signal: AbortSignal,
  slackMs: number, done: (http: StorageHttpDiagnostic) => void) {
  const encoded = result.headers?.["content-encoding"];
  const type = result.headers?.["content-type"];
  const length = result.headers?.["content-length"];
  if (signal.aborted || slackMs < 1 || status < 400 || status > 599 ||
      (encoded !== undefined && encoded !== "identity") || typeof type !== "string" ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(type) ||
      (length !== undefined && (typeof length !== "string" || !/^\d{1,5}$/.test(length) || Number(length) > maxErrorBytes))) {
    result.destroy();
    done({ status });
    return;
  }
  let received = 0;
  let settled = false;
  const chunks: Buffer[] = [];
  const cancel = () => finish(false);
  const complete = () => finish(length === undefined || Number(length) === received);
  const data = (chunk: Buffer) => {
    if (!Buffer.isBuffer(chunk) || received + chunk.byteLength > maxErrorBytes) { cancel(); return; }
    received += chunk.byteLength;
    chunks.push(chunk);
  };
  function finish(parse: boolean) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    result.removeListener("data", data);
    result.removeListener("end", complete);
    result.removeListener("close", cancel);
    const bytes = parse && !signal.aborted ? Buffer.concat(chunks, received) : undefined;
    chunks.length = 0;
    result.destroy();
    const finding = bytes ? safeHttpFinding(status, bytes) : { status };
    bytes?.fill(0);
    done(finding);
  }
  const timer = setTimeout(cancel, Math.min(slackMs, maxErrorWaitMs));
  signal.addEventListener("abort", cancel, { once: true });
  // Remain installed until destruction so a late stream error is never unhandled.
  result.once("error", cancel);
  result.once("close", cancel);
  result.once("end", complete);
  result.on("data", data);
}

export function createSingleAttemptWrite(cutoff: number, now = Date.now) {
  if (!Number.isSafeInteger(cutoff) || cutoff <= 0) throw closed();
  let expired = false;
  function gate(signal?: AbortSignal | null) {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0 || t >= cutoff) expired = true;
    if (expired || signal?.aborted) throw closed();
  }

  return async (input: string | URL, init: RequestInit): Promise<Response> => {
    gate(init.signal);
    let url: URL;
    try { url = new URL(input); } catch { throw closed(); }
    const params = url.searchParams;
    const cloud = url.origin === "https://storage.googleapis.com" && url.pathname === storage &&
      params.size === 3 && params.get("uploadType") === "media" &&
      /^private-import\/[a-f0-9]{64}$/.test(params.get("name") ?? "") && params.get("ifGenerationMatch") === "0";
    const ledger = url.origin === "https://firestore.googleapis.com" && url.pathname === firestore && !url.search;
    if ((!cloud && !ledger) || url.username || url.password || url.hash || init.method !== "POST" ||
        init.redirect !== "error" || !init.signal ||
        !(typeof init.body === "string" || init.body instanceof Uint8Array)) throw closed();
    const headers = new Headers(init.headers);
    const authorization = headers.get("authorization");
    if (!authorization || !/^Bearer [A-Za-z0-9._~-]{1,8192}$/.test(authorization) ||
        headers.get("content-type") !== "application/json") throw closed();
    const body = typeof init.body === "string" ? Buffer.from(init.body, "utf8") : Buffer.from(init.body);
    if (!body.length || body.length > (cloud ? 512 : 128 * 1024)) throw closed();
    const remaining = cutoff - now();
    if (!Number.isSafeInteger(remaining) || remaining < 1 || remaining > 30_000) {
      gate(init.signal);
      throw closed();
    }
    const signal = AbortSignal.any([init.signal, AbortSignal.timeout(remaining)]);
    return new Promise((resolve, reject) => {
      // One call on a fresh socket. No await between reading the clock and handing
      // the request to the transport. A timeout is not a no-write receipt.
      gate(signal);
      let sawFailedStorageHttp = false;
      const req = request(url, { method: "POST", agent: false, rejectUnauthorized: true, signal, headers: {
        authorization, "content-type": "application/json", "content-length": String(body.length),
        "accept-encoding": "identity", connection: "close",
      } }, result => {
        const status = result.statusCode ?? 0;
        if (status !== 200 || signal.aborted) {
          if (!cloud || signal.aborted || !Number.isInteger(status) || status < 100 || status > 599) {
            result.destroy();
            reject(cloud ? new NativeStorageWriteError("storage-write-transport") : closed());
            return;
          }
          const stage = status === 401 || status === 403 ? "storage-write-http-auth" :
            status === 409 || status === 412 ? "storage-write-http-conflict" : "storage-write-http-other";
          sawFailedStorageHttp = true;
          inspectStorageFailure(result, status, signal, cutoff - now(),
            http => reject(new NativeStorageWriteError(stage, http)));
          return;
        }
        try {
          const received = new Headers();
          for (let i = 0; i < result.rawHeaders.length; i += 2) {
            received.append(result.rawHeaders[i], result.rawHeaders[i + 1]);
          }
          resolve(new Response(Readable.toWeb(result) as ReadableStream<Uint8Array>, { status, headers: received }));
        } catch { result.destroy(); reject(cloud ? new NativeStorageWriteError("storage-write-transport") : closed()); }
      });
      req.once("error", () => {
        if (!sawFailedStorageHttp) reject(cloud ? new NativeStorageWriteError("storage-write-transport") : closed());
      });
      // A slow DNS/TLS handshake is not a license to release a queued HTTP
      // mutation. No headers are flushed before end(), and no reused socket.
      req.once("socket", socket => {
        socket.once("secureConnect", () => {
          try { gate(signal); req.end(body); }
          catch { req.destroy(); reject(closed()); }
        });
      });
    });
  };
}
