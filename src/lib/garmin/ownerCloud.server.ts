import { createPrivateKey, createPublicKey } from "node:crypto";
import { exact, requireR1 } from "./routineContracts.server";
import { parseProviderJson, utf8 } from "./providerResponses";
import { ownerProject } from "./routineOwnerAuthority.server";

export const scopes = {
  datastore: "datastore",
  read: "devstorage.read_only",
  create: "devstorage.read_write",
  cloud: "cloud-platform",
  auth: "identitytoolkit",
} as const;
export type Scope = keyof typeof scopes;
export type Google = {
  access(scope: Scope, signal: AbortSignal): Promise<string>;
  id(audience: string, signal: AbortSignal): Promise<string>;
};
export const deadline = (signal: AbortSignal, ms = 4000) =>
  AbortSignal.any([signal, AbortSignal.timeout(ms)]);
export const now = () => Date.now();

export function canonical<T>(raw: string): T {
  const parsed = JSON.parse(raw);
  requireR1(JSON.stringify(parsed) === raw);
  return parsed;
}
export function binary(value: string) {
  requireR1(typeof value === "string" && value.length > 0 && value.length <= 90000);
  const bytes = Buffer.from(value, "base64");
  requireR1(bytes.toString("base64") === value);
  return bytes;
}
export function publicKey(value: string) {
  const key = createPublicKey({ key: binary(value), type: "spki", format: "der" });
  requireR1(key.asymmetricKeyType === "ed25519");
  return key;
}
export function signingKey(value: string, expected: ReturnType<typeof publicKey>) {
  const key = createPrivateKey({ key: binary(value), type: "pkcs8", format: "der" });
  requireR1(createPublicKey(key).equals(expected));
  return key;
}
export async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  cap = 131072,
) {
  requireR1(body);
  const reader = body.getReader(),
    chunks: Uint8Array[] = [];
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    let length = 0;
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) return utf8(Buffer.concat(chunks));
      length += part.value.length;
      requireR1(length <= cap);
      chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
  }
}
export async function exchange(url: string, init: RequestInit, signal: AbortSignal, metadata = false) {
  signal.throwIfAborted();
  const response = await fetch(url, {
    ...init,
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  });
  requireR1(
    response.status === 200 &&
      !response.redirected &&
      (!metadata || response.headers.get("metadata-flavor") === "Google"),
  );
  return readBounded(response.body, signal);
}
export async function json(url: string, init: RequestInit, signal: AbortSignal) {
  const text = await exchange(url, init, signal);
  parseProviderJson(text);
  return JSON.parse(text);
}
export function bearer(value: unknown): string {
  requireR1(typeof value === "string" && /^[\w.~+\/-]{1,8192}=*$/.test(value));
  return value;
}
export function cachedAccess(
  load: (scope: Scope, signal: AbortSignal) => Promise<{ token: string; expires: number }>,
) {
  const cache = new Map<Scope, { token: string; expires: number }>();
  return async (scope: Scope, signal: AbortSignal) => {
    signal.throwIfAborted();
    const prior = cache.get(scope);
    if (prior && prior.expires > now() + 60000) return prior.token;
    const result = await load(scope, deadline(signal));
    signal.throwIfAborted();
    requireR1(result.expires > now() + 30000 && result.expires <= now() + 3600000);
    bearer(result.token);
    cache.set(scope, result);
    return result.token;
  };
}
export function metadataGoogle() {
  const base = "http://metadata.google.internal/computeMetadata/v1/";
  const get = (path: string, signal: AbortSignal) =>
    exchange(base + path, { headers: { "Metadata-Flavor": "Google" } }, deadline(signal), true);
  const account = "instance/service-accounts/default/";
  return {
    async observe(signal: AbortSignal) {
      const [project, email, region] = await Promise.all(
        ["project/project-id", account + "email", "instance/region"].map((path) => get(path, signal)),
      );
      requireR1(project === ownerProject);
      return {
        email,
        region: region.split("/").at(-1),
        revision: process.env.K_REVISION,
        service: process.env.K_SERVICE,
      };
    },
    // Cloud Run scopes are fixed. IAM on this runtime account is the permission boundary.
    access: cachedAccess(async (_, signal) => {
      const start = now();
      const result = JSON.parse(await get(account + "token", signal));
      requireR1(result.token_type === "Bearer" && Number.isSafeInteger(result.expires_in));
      return { token: result.access_token, expires: start + 1000 * result.expires_in };
    }),
    id: (audience: string, signal: AbortSignal) =>
      get(account + "identity?audience=" + encodeURIComponent(audience) + "&format=full", signal),
  };
}
export async function secret<T>(google: Google, name: string, signal: AbortSignal): Promise<T> {
  requireR1(/^r1-owner-[a-z-]{1,60}$/.test(name));
  signal = deadline(signal);
  const token = await google.access("cloud", signal);
  const reply = await json(
    "https://secretmanager.googleapis.com/v1/projects/" +
      ownerProject +
      "/secrets/" +
      name +
      "/versions/latest:access",
    { headers: { authorization: "Bearer " + token } },
    signal,
  );
  exact(reply, "name payload");
  exact(reply.payload, "data dataCrc32c");
  const number = process.env.GARMIN_OWNER_PROJECT_NUMBER;
  requireR1(number && /^[1-9][0-9]{5,19}$/.test(number));
  requireR1(
    new RegExp(
      "^projects/(?:" + number + "|malignant-metro)/secrets/" + name + "/versions/[1-9][0-9]*$",
    ).test(reply.name),
  );
  const bytes = binary(reply.payload.data);
  try {
    let crc = -1;
    for (const b of bytes) {
      crc ^= b;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0x82f63b78 : 0);
    }
    requireR1(String(~crc >>> 0) === reply.payload.dataCrc32c);
    return canonical<T>(utf8(bytes));
  } finally {
    bytes.fill(0);
  }
}
