// Detached Cloud Storage / Firestore mutation transport. No SDK, redirect, retry,
// proxy, pooled socket or fallback. Higher layers still own admission and quarantine.
import { request } from "node:https";
import { Readable } from "node:stream";

const storage = "/upload/storage/v1/b/malignant-metro-training-garmin-private/o";
const firestore = "/v1/projects/malignant-metro/databases/training-garmin-private/documents:commit";
const closed = () => Error("Private write transport closed");

export type NativeStorageWriteFailure = "storage-write-http-auth" | "storage-write-http-conflict" |
  "storage-write-http-other" | "storage-write-transport";

export class NativeStorageWriteError extends Error {
  readonly stage: NativeStorageWriteFailure;
  constructor(stage: NativeStorageWriteFailure) {
    super("Private write transport closed");
    this.stage = stage;
  }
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
      params.size === 4 && params.get("uploadType") === "media" &&
      /^private-import\/[a-f0-9]{64}$/.test(params.get("name") ?? "") && params.get("ifGenerationMatch") === "0" &&
      params.get("fields") === "bucket,name,generation,timeFinalized,size,md5Hash,contentType,contentEncoding";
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
      const req = request(url, { method: "POST", agent: false, rejectUnauthorized: true, signal, headers: {
        authorization, "content-type": "application/json", "content-length": String(body.length),
        "accept-encoding": "identity", connection: "close",
      } }, result => {
        const status = result.statusCode ?? 0;
        if (status !== 200 || signal.aborted) {
          result.destroy();
          // Never read or log the provider error body, URL, identifier or credential.
          const stage = signal.aborted ? "storage-write-transport" :
            status === 401 || status === 403 ? "storage-write-http-auth" :
            status === 409 || status === 412 ? "storage-write-http-conflict" : "storage-write-http-other";
          reject(cloud ? new NativeStorageWriteError(stage) : closed());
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
      req.once("error", () => reject(cloud ? new NativeStorageWriteError("storage-write-transport") : closed()));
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
