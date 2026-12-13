import { createHash, createPublicKey, timingSafeEqual, verify } from "node:crypto";
import { privateWorkerAudience, privateWorkerInvoker } from "../../src/lib/garmin/privateWorkerTransportIdentity.server.ts";

const projectId = "malignant-metro";
const projectNumber = "969397424975";
export const productionRuntimePrincipal = "garmin-private-runtime@malignant-metro.iam.gserviceaccount.com";
const reader = "garmin-private-reader@malignant-metro.iam.gserviceaccount.com";
const writer = "garmin-private-writer@malignant-metro.iam.gserviceaccount.com";
const subject = "101593071715521203217";
const metadataRoot = "http://metadata.google.internal/computeMetadata/v1/";
const googleKeys = "https://www.googleapis.com/oauth2/v3/certs";
const base64url = /^[A-Za-z0-9_-]+$/;
type Claims = {
  iss: string; aud: string; sub: string; email: string; email_verified: true;
  iat: number; exp: number; nbf?: number;
};

function denied(): never { throw new Error("Google identity operation denied"); }
function str(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}
function integer(value: unknown): value is number { return Number.isSafeInteger(value); }
function dict(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) denied();
  return value as Record<string, unknown>;
}
function json(value: Uint8Array) {
  return dict(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(value)) as unknown);
}
function decode(value: string) {
  if (!base64url.test(value)) denied();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) denied();
  return bytes;
}
async function bounded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error("Google identity operation denied"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
async function responseBytes(response: Response, limit: number, signal: AbortSignal) {
  if (response.status !== 200 || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    denied();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await bounded(reader.read(), signal);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) denied();
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    return Buffer.concat(chunks, size);
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
async function send(request: typeof fetch, url: string, signal: AbortSignal, init: RequestInit = {}) {
  signal.throwIfAborted();
  const pending = request(url, {
    ...init, redirect: "error", cache: "no-store", credentials: "omit", signal,
  });
  // Cancel a late response even when a transport ignored abort; do not consume its contents.
  void pending.then((res) => {
    if (signal.aborted) void res.body?.cancel().catch(() => undefined);
  }, () => undefined);
  return bounded(pending, signal);
}
function claims(payload: Record<string, unknown>, now: number): Claims {
  const { iss, aud, sub, email, email_verified, iat, exp, nbf } = payload;
  if ((iss !== "https://accounts.google.com" && iss !== "accounts.google.com") ||
      aud !== privateWorkerAudience || sub !== subject || email !== privateWorkerInvoker ||
      email_verified !== true || !integer(iat) || !integer(exp) || iat <= 0 || iat > now ||
      exp <= now || exp <= iat || exp - iat > 3600 ||
      (nbf !== undefined && (!integer(nbf) || nbf > now || nbf > exp))) denied();
  return Object.freeze({ iss, aud, sub, email, email_verified, iat, exp, ...(nbf === undefined ? {} : { nbf }) });
}

// Explicit fetch dependency: no ambient discovery, tokeninfo, caller-provided JWKS URI, ADC or I/O at construction.
export function createProductionWorkloadVerifier({ request, now = Date.now }: {
  request: typeof fetch; now?: () => number;
}) {
  return async (token: string, audience: string, outer: AbortSignal): Promise<Claims | undefined> => {
    try {
      if (audience !== privateWorkerAudience || token.length > 8192) denied();
      const [head, body, sig, ...extra] = token.split(".");
      if (!head || !body || !sig || extra.length) denied();
      const header = json(decode(head));
      const { kid } = header;
      if (header.alg !== "RS256" || !str(kid, /^[A-Za-z0-9_-]{1,128}$/) ||
          (header.typ !== undefined && header.typ !== "JWT") ||
          Object.keys(header).some((key) => key !== "alg" && key !== "kid" && key !== "typ")) denied();
      const signature = decode(sig);
      const payload = json(decode(body));
      claims(payload, Math.floor(now() / 1000));
      const signal = AbortSignal.any([outer, AbortSignal.timeout(3000)]);
      const response = await send(request, googleKeys, signal);
      const keys = json(await responseBytes(response, 32768, signal)).keys;
      if (!Array.isArray(keys) || keys.length > 32) denied();
      const matched = keys.map(dict).filter((key) => key.kid === kid);
      if (matched.length !== 1) denied();
      const { n, e, kty, alg, use } = matched[0];
      if (kty !== "RSA" || alg !== "RS256" || use !== "sig" ||
          !str(n, /^[A-Za-z0-9_-]{342,683}$/) || !str(e, /^AQAB$/)) denied();
      const key = createPublicKey({ key: { kty, n, e }, format: "jwk" });
      const bits = key.asymmetricKeyDetails?.modulusLength;
      if (!bits || bits < 2048 || bits > 4096 ||
          !verify("RSA-SHA256", Buffer.from(head + "." + body, "ascii"), key, signature)) denied();
      signal.throwIfAborted();
      return claims(payload, Math.floor(now() / 1000));
    } catch {
      return undefined;
    }
  };
}

type TokenPurpose = "firestore" | "read-object" | "create-object";
// Request less than the unchanged hard local ceiling. A fast IAM response
// timed by Google's clock may otherwise be just over an identical local limit.
const storageTokenRequestedSeconds = 570;
const storageTokenMaxRemainingMs = 600_000;
const storageScope = "https://www.googleapis.com/auth/devstorage.";
const tokenPattern = /^[A-Za-z0-9._~-]{12,8192}$/;
const printableSecret = /^[A-Za-z0-9+/]+={0,2}$/;
function crc32c(bytes: Uint8Array) {
  let sum = 0xffffffff;
  for (const byte of bytes) {
    sum ^= byte;
    for (let j = 0; j < 8; j++) sum = (sum >>> 1) ^ ((sum & 1) ? 0x82f63b78 : 0);
  }
  return (sum ^ 0xffffffff) >>> 0;
}
// The caller must verify the owner-signed resource/digest/cutoff and durably admit before calling readSecret.
// Endpoint and IAM identity are fixed here; this does not grant Cloud IAM or validate its effective role.
export function createProductionGooglePorts({ request, now = Date.now }: {
  request: typeof fetch; now?: () => number;
}) {
  async function metadata(field: string, signal: AbortSignal, cap: number) {
    const response = await send(request, metadataRoot + field, signal, { headers: { "Metadata-Flavor": "Google" } });
    if (response.headers.get("Metadata-Flavor") !== "Google") {
      void response.body?.cancel().catch(() => undefined);
      denied();
    }
    return responseBytes(response, cap, signal);
  }
  async function identifyRuntime(signal: AbortSignal) {
    const [project, number, region, identity] = await Promise.all([
      metadata("project/project-id", signal, 128), metadata("project/numeric-project-id", signal, 128),
      metadata("instance/region", signal, 128), metadata("instance/service-accounts/default/email", signal, 128),
    ]);
    if (project.toString() !== projectId || number.toString() !== projectNumber ||
        region.toString() !== "projects/" + projectNumber + "/regions/us-east1" ||
        identity.toString() !== productionRuntimePrincipal) denied();
    signal.throwIfAborted();
    return Object.freeze({ projectId, projectNumber, region: "us-east1" as const, serviceAccount: productionRuntimePrincipal });
  }
  async function runtimeToken(signal: AbortSignal) {
    await identifyRuntime(signal);
    const { access_token, token_type, expires_in } = json(await metadata(
      "instance/service-accounts/" + productionRuntimePrincipal + "/token", signal, 16384,
    ));
    if (!str(access_token, tokenPattern) || token_type !== "Bearer" ||
        !integer(expires_in) || expires_in <= 0 || expires_in > 3600) denied();
    return access_token;
  }
  return Object.freeze({
    async identifyRuntime(outer: AbortSignal) {
      try { return await identifyRuntime(AbortSignal.any([outer, AbortSignal.timeout(2000)])); }
      catch { return denied(); }
    },
    async accessToken(purpose: TokenPurpose, outer: AbortSignal): Promise<string> {
      try {
        if (purpose !== "firestore" && purpose !== "read-object" && purpose !== "create-object") denied();
        const signal = AbortSignal.any([outer, AbortSignal.timeout(4000)]);
        const token = await runtimeToken(signal);
        if (purpose === "firestore") return token;
        const principal = purpose === "read-object" ? reader : writer;
        const scope = storageScope + (purpose === "read-object" ? "read_only" : "read_write");
        const response = await send(request, "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" +
          principal + ":generateAccessToken", signal, {
          method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ scope: [scope], lifetime: storageTokenRequestedSeconds + "s" }),
        });
        const { accessToken, expireTime } = json(await responseBytes(response, 16384, signal));
        const current = now();
        const expires = typeof expireTime === "string" ? Date.parse(expireTime) : NaN;
        if (!str(accessToken, tokenPattern) || !Number.isFinite(expires) ||
            expires <= current || expires > current + storageTokenMaxRemainingMs) denied();
        signal.throwIfAborted();
        return accessToken;
      } catch { return denied(); }
    },
    async readSecret(pin: Readonly<{ resource: string; sha256: string; cutoff: number }>, outer: AbortSignal): Promise<Uint8Array> {
      let contents: Buffer | undefined;
      try {
        const { resource, sha256, cutoff } = pin;
        if (!str(resource, /^projects\/969397424975\/secrets\/garmin-private-[a-z0-9-]{1,64}\/versions\/[1-9][0-9]{0,14}$/) ||
            !str(sha256, /^[a-f0-9]{64}$/) || !integer(cutoff)) denied();
        const remaining = cutoff - now();
        if (!integer(remaining) || remaining <= 0) denied();
        const signal = AbortSignal.any([outer, AbortSignal.timeout(Math.min(remaining, 4000))]);
        const token = await runtimeToken(signal);
        if (now() >= cutoff) denied();
        const response = await send(request, "https://secretmanager.googleapis.com/v1/" + resource + ":access", signal, {
          headers: { authorization: "Bearer " + token },
        });
        const result = json(await responseBytes(response, 16384, signal));
        const { data, dataCrc32c } = dict(result.payload);
        if (result.name !== resource || !str(data, printableSecret) || data.length > 5464 ||
            !str(dataCrc32c, /^(0|[1-9][0-9]{0,9})$/)) denied();
        contents = Buffer.from(data, "base64");
        if (contents.length === 0 || contents.length > 4096 || contents.toString("base64") !== data ||
            crc32c(contents) !== Number(dataCrc32c) ||
            !timingSafeEqual(createHash("sha256").update(contents).digest(), Buffer.from(sha256, "hex"))) denied();
        signal.throwIfAborted();
        if (now() >= cutoff) denied();
        return contents;
      } catch {
        contents?.fill(0);
        return denied();
      }
    },
  });
}
