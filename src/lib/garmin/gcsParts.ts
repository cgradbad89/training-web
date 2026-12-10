import { createHash } from "node:crypto";
import { GarminFailure, sameScope, type GarminScope } from "./execution";
import type { GarminStagingContext, GarminStagingWriterStorage } from "./staging";
import { exactGeneration, GARMIN_STAGING_LIMITS, partObjectKey, requireStaging } from "./stagingCodec";

type PartStore = Pick<GarminStagingWriterStorage, "createPart" | "findPartGeneration" | "getExactPart">;
type Identity = Readonly<{ principal: string; accessToken(signal: AbortSignal): Promise<string> }>;
type Config = Readonly<{
  scope: GarminScope;
  bucket: string;
  /** Independently verified dedicated, private bucket and IAM configuration. */
  approved: true;
  reader: Identity;
  writer?: Identity;
  request: typeof fetch;
  now(): number;
  authorize(context: GarminStagingContext, generation: string): Promise<boolean>;
}>;

async function boundedBody(response: Response, maxBytes: number, signal: AbortSignal) {
  requireStaging(response.body, "storage");
  const stream = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  const stop = () => { void stream.cancel().catch(() => undefined); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await stream.read();
      signal.throwIfAborted();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      requireStaging(length <= maxBytes, "limit");
      if (value.byteLength) chunks.push(value);
    }
  } finally {
    stop();
    signal.removeEventListener("abort", stop);
    stream.releaseLock();
  }
}

const digest = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("base64");

/** Disabled GCS JSON API adapter. No ambient fetch, credential, bucket or policy. */
export function createGarminGcsParts(config: Config): PartStore {
  const { scope, bucket, reader, writer } = config;
  requireStaging(config.approved === true && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) &&
    !!reader?.principal && typeof reader.accessToken === "function" && typeof config.request === "function" &&
    (!writer || (!!writer.principal && writer.principal !== reader.principal && typeof writer.accessToken === "function")), "denied");
  const base = `https://storage.googleapis.com/storage/v1/b/${bucket}/o`;
  const upload = `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o`;

  function check(context: GarminStagingContext) {
    requireStaging(sameScope(scope, context.scope) && sameScope(scope, context.authority) &&
      sameScope(scope, context.binding), "denied");
    if (context.signal.aborted) throw new GarminFailure("cancelled");
    if (!Number.isSafeInteger(context.deadline) || !(config.now() < context.deadline)) throw new GarminFailure("deadline");
  }

  async function authorize(context: GarminStagingContext, objectKey: string) {
    check(context);
    const match = /^(p08c\/[a-f0-9]{64}\/([a-f0-9]{64}))\/([0-9]{4})\.gz$/.exec(objectKey);
    requireStaging(match && Number(match[3]) < GARMIN_STAGING_LIMITS.parts &&
      partObjectKey(scope, match[2], Number(match[3])) === objectKey, "denied");
    requireStaging(await config.authorize(context, match[2]) === true, "denied");
    check(context);
    return match[2];
  }

  async function request(context: GarminStagingContext, identity: Identity, url: URL, bytes?: Uint8Array) {
    check(context);
    const token = await identity.accessToken(context.signal);
    requireStaging(typeof token === "string" && /^[A-Za-z0-9_.~+\/-]{1,8192}={0,2}$/.test(token), "denied");
    check(context);
    const headers = new Headers({ Authorization: `Bearer ${token}`, "Accept-Encoding": "identity" });
    if (bytes) headers.set("Content-Type", "application/octet-stream");
    const result = await config.request(url, {
      method: bytes ? "POST" : "GET", body: bytes ? Buffer.from(bytes) : undefined,
      headers, signal: context.signal, redirect: "error", cache: "no-store",
    });
    if (!result.ok) void result.body?.cancel().catch(() => undefined);
    return result;
  }

  async function metadata(context: GarminStagingContext, response: Response, key: string) {
    requireStaging(response.ok, "storage");
    const value = JSON.parse(await boundedBody(response, 8192, context.signal).then(bytes => bytes.toString("utf8")));
    requireStaging(value?.bucket === bucket && value.name === key && exactGeneration(value.generation) &&
      typeof value.size === "string" && /^[1-9][0-9]{0,5}$/.test(value.size) &&
      Number(value.size) <= GARMIN_STAGING_LIMITS.partEncodedBytes &&
      typeof value.md5Hash === "string" && /^[A-Za-z0-9+/]{22}==$/.test(value.md5Hash) &&
      !value.contentEncoding);
    return { generation: value.generation, length: Number(value.size), md5: value.md5Hash as string };
  }

  function object(key: string, generation?: string) {
    const url = new URL(`${base}/${encodeURIComponent(key)}`);
    if (generation) url.searchParams.set("generation", generation);
    return url;
  }

  return {
    async createPart(context, key, bytes, precondition) {
      requireStaging(writer && precondition === "0", "denied");
      requireStaging(bytes.byteLength > 0 && bytes.byteLength <= GARMIN_STAGING_LIMITS.partEncodedBytes, "limit");
      requireStaging(await authorize(context, key.objectKey) === key.generation, "denied");
      const url = new URL(upload);
      url.search = new URLSearchParams({ name: key.objectKey, uploadType: "media", ifGenerationMatch: "0" }).toString();
      const result = await request(context, writer, url, bytes);
      if (result.status === 412) return { status: "conflict" };
      const verified = await metadata(context, result, key.objectKey);
      check(context);
      requireStaging(verified.length === bytes.byteLength && verified.md5 === digest(bytes));
      return { status: "created", generation: verified.generation };
    },
    async findPartGeneration(context, key) {
      requireStaging(writer, "denied");
      await authorize(context, key);
      const result = await request(context, reader, object(key));
      if (result.status === 404) return undefined;
      const verified = await metadata(context, result, key);
      check(context);
      return verified.generation;
    },
    async getExactPart(context, { objectKey, generation }, maxBytes) {
      requireStaging(exactGeneration(generation), "input");
      requireStaging(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= GARMIN_STAGING_LIMITS.partEncodedBytes, "limit");
      await authorize(context, objectKey);
      const url = object(objectKey, generation);
      const info = await request(context, reader, url);
      if (info.status === 404) return undefined;
      const verified = await metadata(context, info, objectKey);
      requireStaging(verified.generation === generation);
      requireStaging(verified.length <= maxBytes, "limit");
      url.searchParams.set("alt", "media");
      const result = await request(context, reader, url);
      if (result.status === 404) return undefined;
      requireStaging(result.status === 200, "storage");
      const bytes = await boundedBody(result, verified.length, context.signal);
      check(context);
      requireStaging(bytes.byteLength === verified.length && digest(bytes) === verified.md5);
      return { generation, bytes };
    },
  };
}
