/** Detached one-object port. Not a production entrypoint or a visibility decision. */
import { createHash } from "node:crypto";
import { NativeStorageWriteError, type NativeStorageWriteFailure, type StorageHttpDiagnostic } from "./singleAttemptWrite.mts";

export type StorageWriteFailure = NativeStorageWriteFailure | "storage-write-credential" |
  "storage-write-send-unconfirmed" | "storage-write-acknowledgment";

const bucket = "malignant-metro-training-garmin-private";
const origin = "https://storage.googleapis.com";
const keyPattern = /^private-import\/[a-f0-9]{64}$/;
const generationPattern = /^[1-9][0-9]{0,29}$/;
const tokenPattern = /^[A-Za-z0-9._~-]{1,8192}$/;
const maxMetadata = 16 * 1024;
const failed = () => Error("Private workout storage evidence unavailable");
type Stamp = Readonly<{ seconds: number; nanoseconds: number }>;
type Generation = Readonly<{ key: string; generation: string; digest: string; created: Stamp }>;
type Metadata = Readonly<{ generation: string; created: Stamp; size: number; md5: string }>;

function stamp(value: unknown): Stamp {
  const m = typeof value === "string" && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!m) throw failed();
  const ms = Date.parse(m[1] + "Z");
  if (!Number.isSafeInteger(ms) || ms < 0 || new Date(ms).toISOString().slice(0, 19) !== m[1]) throw failed();
  return { seconds: ms / 1000, nanoseconds: Number((m[2] ?? "").padEnd(9, "0")) };
}

function parseMetadata(raw: Uint8Array, pinned: string, cap: number, generation?: string): Metadata {
  const m: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (!m || typeof m !== "object" || Array.isArray(m)) throw failed();
  const { bucket: observedBucket, name, generation: g, timeFinalized, size, md5Hash, contentType, contentEncoding } =
    m as Record<string, unknown>;
  if (observedBucket !== bucket || name !== pinned || typeof g !== "string" || !generationPattern.test(g) ||
      (generation !== undefined && g !== generation) || typeof size !== "string" || !/^[1-9][0-9]{0,6}$/.test(size) ||
      Number(size) > cap || typeof md5Hash !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(md5Hash) ||
      Buffer.from(md5Hash, "base64").toString("base64") !== md5Hash || contentType !== "application/json" ||
      (contentEncoding !== undefined && contentEncoding !== "identity")) throw failed();
  return { generation: g, created: stamp(timeFinalized), size: Number(size), md5: md5Hash };
}

function within<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(failed());
    signal.addEventListener("abort", stop, { once: true });
    try {
      // run is called directly: never queue writes or schedule a retry.
      run().then(resolve, reject).finally(() => signal.removeEventListener("abort", stop)).catch(() => undefined);
    } catch (error) {
      signal.removeEventListener("abort", stop);
      reject(error);
    }
  });
}

async function bytes(response: Response, limit: number, signal: AbortSignal): Promise<Buffer> {
  const len = response.headers.get("Content-Length");
  if (!response.body || (len !== null && (!/^[0-9]{1,8}$/.test(len) || Number(len) > limit))) {
    void response.body?.cancel().catch(() => undefined);
    throw failed();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const item = await within(signal, () => reader.read());
      signal.throwIfAborted();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > limit) throw failed();
      chunks.push(item.value);
    }
    if (len !== null && Number(len) !== total) throw failed();
    return Buffer.concat(chunks, total);
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => undefined);
}

export function createPrivateObjectWitness(config: Readonly<{
  key: string;
  cutoff: number;
  reconcileUntil: number;
  maxNormalizedBytes: number;
  now?: () => number;
  signal?: AbortSignal;
  issueCreateToken: (signal: AbortSignal) => Promise<string>;
  issueReadToken: (signal: AbortSignal) => Promise<string>;
  request: typeof fetch;
  onWriteFailure?: (failure: StorageWriteFailure, http?: StorageHttpDiagnostic) => void;
}>) {
  const { key, cutoff, reconcileUntil, maxNormalizedBytes: cap, signal: external, issueCreateToken, issueReadToken,
    request, onWriteFailure, now = Date.now } = config;
  if (!keyPattern.test(key) || !Number.isSafeInteger(cutoff) || cutoff < 1 ||
      !Number.isSafeInteger(reconcileUntil) || reconcileUntil <= cutoff || reconcileUntil - cutoff > 3600_000 ||
      !Number.isSafeInteger(cap) || cap < 1 || cap > 1024 * 1024 || issueCreateToken === issueReadToken) throw failed();
  let attempted = false;
  let cutoffObserved = false;
  function gate(write: boolean, signal?: AbortSignal) {
    const t = now();
    if (!Number.isSafeInteger(t) || t < 0 || t >= cutoff) cutoffObserved = true;
    if (signal?.aborted || external?.aborted || !Number.isSafeInteger(t) || t < 0 ||
        (write ? cutoffObserved : t >= reconcileUntil)) throw failed();
  }
  function deadline(write: boolean) {
    gate(write);
    const ms = Math.min(5000, (write ? cutoff : reconcileUntil) - now());
    if (!Number.isSafeInteger(ms) || ms < 1) throw failed();
    const timer = AbortSignal.timeout(ms);
    return external ? AbortSignal.any([external, timer]) : timer;
  }
  const readUrl = (generation: string, media: boolean) => origin + "/storage/v1/b/" + bucket + "/o/" +
    encodeURIComponent(key) + "?" + new URLSearchParams({
      // The full metadata response includes timeFinalized; Cloud Storage's
      // partial-response selector rejects that field. Verify it below as before.
      generation, ifGenerationMatch: generation, ...(media ? { alt: "media" } : {}),
    });
  const uploadUrl = origin + "/upload/storage/v1/b/" + bucket + "/o?" + new URLSearchParams({
    uploadType: "media", name: key, ifGenerationMatch: "0",
  });
  const auth = async (write: boolean, signal: AbortSignal) => {
    gate(write, signal);
    const source = write ? issueCreateToken : issueReadToken;
    const token = await within(signal, () => source(signal));
    if (typeof token !== "string" || !tokenPattern.test(token)) throw failed();
    gate(write, signal);
    return token;
  };
  const send = (write: boolean, url: string, token: string, signal: AbortSignal, data?: Uint8Array) => {
    const init: RequestInit = {
      method: write ? "POST" : "GET", redirect: "error", cache: "no-store", credentials: "omit", signal,
      headers: { Authorization: "Bearer " + token, "Accept-Encoding": "identity",
        ...(write ? { "Content-Type": "application/json" } : {}) },
      ...(data ? { body: data as BodyInit } : {}),
    };
    // Gate again inside the actual direct call, after credential issuance and request construction.
    return within(signal, () => {
      gate(write, signal);
      return request(url, init);
    });
  };
  function accepted(response: Response, url: string, generations?: string) {
    const provided = response.headers.get("X-Goog-Generation");
    if (response.redirected || (response.url && response.url !== url) || response.status !== 200 ||
        (generations !== undefined && provided !== null && provided !== generations) ||
        ![null, "identity"].includes(response.headers.get("Content-Encoding"))) {
      discard(response);
      throw failed();
    }
  }
  async function verified(requestKey: string, generation: string, caller?: AbortSignal) {
    try {
      if (requestKey !== key || typeof generation !== "string" || !generationPattern.test(generation)) throw failed();
      const signal = caller ? AbortSignal.any([deadline(false), caller]) : deadline(false);
      const token = await auth(false, signal);
      const metaUrl = readUrl(generation, false);
      const metadata = await send(false, metaUrl, token, signal);
      if (metadata.status === 404 && !metadata.redirected && (!metadata.url || metadata.url === metaUrl)) {
        discard(metadata);
        return;
      }
      accepted(metadata, metaUrl, generation);
      const m = parseMetadata(await bytes(metadata, maxMetadata, signal), key, cap, generation);
      const mediaUrl = readUrl(generation, true);
      const media = await send(false, mediaUrl, token, signal);
      if (media.status === 404 && !media.redirected && (!media.url || media.url === mediaUrl)) {
        discard(media);
        return;
      }
      accepted(media, mediaUrl, generation);
      const data = await bytes(media, m.size, signal);
      gate(false, signal);
      if (data.byteLength !== m.size || createHash("md5").update(data).digest("base64") !== m.md5) throw failed();
      // SHA-256 is computed over exact immutable generation bytes, never taken from mutable custom metadata.
      return { data, proof: Object.freeze({ key, generation, digest: createHash("sha256").update(data).digest("hex"), created: m.created }) };
    } catch { throw failed(); }
  }
  return Object.freeze({
    async create(requestKey: string, normalized: Uint8Array): Promise<Generation> {
      // Report only after acquiring this witness's sole attempt. Bad inputs, duplicate
      // requests and ordinary reads cannot generate diagnostic events.
      let failure: StorageWriteFailure | undefined;
      let writeSignal: AbortSignal | undefined;
      try {
        gate(true);
        if (requestKey !== key || !(normalized instanceof Uint8Array) || !normalized.byteLength ||
            normalized.byteLength > cap || attempted) throw failed();
        // Snapshot caller data before the first await. Accept compact JSON, not FIT bytes.
        const data = Buffer.from(normalized);
        const body = new TextDecoder("utf-8", { fatal: true }).decode(data);
        const parsed: unknown = JSON.parse(body);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || JSON.stringify(parsed) !== body) throw failed();
        const digest = createHash("sha256").update(data).digest("hex");
        const md5 = createHash("md5").update(data).digest("base64");
        attempted = true;
        failure = "storage-write-credential";
        const signal = writeSignal = deadline(true);
        const token = await auth(true, signal);
        failure = "storage-write-send-unconfirmed";
        const response = await send(true, uploadUrl, token, signal, data);
        failure = "storage-write-acknowledgment";
        accepted(response, uploadUrl);
        const m = parseMetadata(await bytes(response, maxMetadata, signal), key, cap);
        const provided = response.headers.get("X-Goog-Generation");
        if (m.size !== data.byteLength || m.md5 !== md5 || (provided !== null && provided !== m.generation)) throw failed();
        // A late, authenticated settlement may be observed; only the ledger may classify it.
        return Object.freeze({ key, generation: m.generation, digest, created: m.created });
      } catch (error) {
        if (failure && onWriteFailure) {
          const stage = error instanceof NativeStorageWriteError ? error.stage : failure;
          try {
            // Logging is also a side effect. Never emit from a timed-out or stopped operation.
            gate(true, writeSignal);
            if (error instanceof NativeStorageWriteError && error.http) onWriteFailure(stage, error.http);
            else onWriteFailure(stage);
          } catch { /* Availability never changes admission or quarantine. */ }
        }
        throw failed();
      }
    },
    async stat(requestKey: string, generation: string): Promise<Generation | undefined> {
      return (await verified(requestKey, generation))?.proof;
    },
    async readExact(expected: Generation, limit: 512, signal: AbortSignal) {
      if (signal.aborted || cap !== limit || limit !== 512) return;
      const result = await verified(expected.key, expected.generation, signal);
      if (!result || signal.aborted || result.proof.digest !== expected.digest ||
          result.proof.created.seconds !== expected.created.seconds ||
          result.proof.created.nanoseconds !== expected.created.nanoseconds) return;
      return result.data;
    },
  });
}
