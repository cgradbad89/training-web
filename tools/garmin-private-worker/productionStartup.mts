// Signed production startup and bounded HTTP transport. This module does not obtain credentials or listen by itself.
import { Buffer } from "node:buffer";
import { verify, type KeyObject } from "node:crypto";
import { createServer } from "node:http";

export const productionWorkerTarget = Object.freeze({
  projectId: "malignant-metro", projectNumber: "969397424975", region: "us-east1",
  service: "training-web-garmin-private",
  origin: "https://training-web-garmin-private-969397424975.us-east1.run.app",
  serviceAccount: "garmin-private-runtime@malignant-metro.iam.gserviceaccount.com",
  path: "/api/garmin/workouts", port: 8080,
});
type Handler = (request: Request) => Promise<Response>;
export type ProductionWorkerManifest = Readonly<{
  version: 1; projectId: string; projectNumber: string; region: string; service: string;
  revision: string; origin: string; serviceAccount: string; notBefore: number; dispatchCutoff: number;
  observeUntil: number;
  // Base64url of the exact signed candidate configuration. The production composition validates it further.
  configuration: string;
}>;
export type ProductionWorkerDeployment = Readonly<{ manifest: Uint8Array; signature: Uint8Array }>;
type RuntimeIdentity = Pick<ProductionWorkerManifest, "projectId" | "projectNumber" | "region" | "serviceAccount">;
export type ProductionWorkerPorts = Readonly<{
  // Only the independently approved release compilation supplies this key, never deployment env or the manifest.
  ownerTrustAnchor?: KeyObject;
  identifyRuntime(signal: AbortSignal): Promise<RuntimeIdentity>;
  buildHandler(manifest: ProductionWorkerManifest, shutdownSignal: AbortSignal): Handler | Promise<Handler>;
}>;
export type ProductionWorkerRuntime = Readonly<{
  platform: string; arch: string; node: string; env: NodeJS.ProcessEnv; now?: () => number;
}>;
const runtime = (): ProductionWorkerRuntime => ({ platform: process.platform, arch: process.arch, node: process.versions.node, env: process.env });
const manifestKeys = ["version", "projectId", "projectNumber", "region", "service", "revision", "origin", "serviceAccount",
  "notBefore", "dispatchCutoff", "observeUntil", "configuration"] as const;
const sensitiveEnvironment = /^(?:GARMIN_.*|P08B_.*|FIREBASE_CONFIG|FIRESTORE_.*|GCLOUD_.*|GOOGLE_.*|GCE_.*|GCP_.*|CLOUDSDK_.*|VPC_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|(?:HTTPS?|ALL)_PROXY|GRPC_.*)$/i;
const maxActivation = 15 * 60_000;
const maxObserve = 15 * 60_000;
const dispatchWindowMs = 30_000;
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const failed = () => new Error("Private worker startup unavailable");
const disabled: Handler = async () => Response.json({ state: "disabled" }, { status: 503, headers });
const review = () => Response.json({ state: "partial", issue: "review" }, { status: 503, headers });
const validTime = (t: number) => Number.isSafeInteger(t) && t > 0;
const withinObservation = (m: ProductionWorkerManifest, t: number) => validTime(t) && t >= m.notBefore && t < m.observeUntil;

function approved(deployment: ProductionWorkerDeployment, key: KeyObject, options: ProductionWorkerRuntime): ProductionWorkerManifest {
  const { env } = options;
  if (options.platform !== "linux" || options.arch !== "x64" || options.node !== "24.24.0" ||
      env.NODE_ENV !== "production" || env.K_SERVICE !== productionWorkerTarget.service ||
      env.K_CONFIGURATION !== productionWorkerTarget.service ||
      Object.keys(env).some(k => sensitiveEnvironment.test(k)) ||
      key.type !== "public" || key.asymmetricKeyType !== "ed25519" ||
      !(deployment.manifest instanceof Uint8Array) || deployment.manifest.byteLength < 2 || deployment.manifest.byteLength > 8192 ||
      !(deployment.signature instanceof Uint8Array) || deployment.signature.byteLength !== 64) throw failed();
  const bytes = Buffer.from(deployment.manifest);
  if (!verify(null, bytes, key, Buffer.from(deployment.signature))) throw failed();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const m: unknown = JSON.parse(text);
  if (!m || Object.getPrototypeOf(m) !== Object.prototype ||
      Object.keys(m).length !== manifestKeys.length || !manifestKeys.every(k => Object.hasOwn(m, k)) ||
      JSON.stringify(Object.fromEntries(manifestKeys.map(k => [k, (m as ProductionWorkerManifest)[k]]))) !== text) throw failed();
  const manifest = m as ProductionWorkerManifest;
  if (manifest.version !== 1 || manifest.projectId !== productionWorkerTarget.projectId ||
      manifest.projectNumber !== productionWorkerTarget.projectNumber || manifest.region !== productionWorkerTarget.region ||
      manifest.service !== productionWorkerTarget.service || manifest.origin !== productionWorkerTarget.origin ||
      manifest.serviceAccount !== productionWorkerTarget.serviceAccount || typeof manifest.revision !== "string" ||
      !/^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(manifest.revision) || manifest.revision.length > 63 ||
      !manifest.revision.startsWith(productionWorkerTarget.service + "-") || env.K_REVISION !== manifest.revision ||
      !validTime(manifest.notBefore) || !validTime(manifest.dispatchCutoff) || !validTime(manifest.observeUntil) ||
      manifest.dispatchCutoff <= manifest.notBefore || manifest.dispatchCutoff - manifest.notBefore > maxActivation ||
      manifest.observeUntil <= manifest.dispatchCutoff || manifest.observeUntil - manifest.dispatchCutoff > maxObserve ||
      typeof manifest.configuration !== "string" || !/^[A-Za-z0-9_-]{2,6144}$/.test(manifest.configuration) ||
      Buffer.from(manifest.configuration, "base64url").toString("base64url") !== manifest.configuration) throw failed();
  return Object.freeze(manifest);
}

function bounded<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(failed());
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function initializeProductionWorker(deployment: ProductionWorkerDeployment | undefined,
  ports: ProductionWorkerPorts, shutdownSignal: AbortSignal, options = runtime()): Promise<Handler> {
  if (!deployment || !ports.ownerTrustAnchor || shutdownSignal.aborted) return disabled;
  try {
    const m = approved(deployment, ports.ownerTrustAnchor, options);
    const now = options.now ?? Date.now;
    let latest = now();
    if (!withinObservation(m, latest)) return disabled;
    let readOnly = latest >= m.dispatchCutoff;
    let staleClock = false;
    const open = (post: boolean) => {
      const t = now();
      if (!validTime(t) || t < latest) staleClock = true;
      if (t >= m.dispatchCutoff) readOnly = true;
      latest = t;
      return !staleClock && withinObservation(m, t) &&
        !(post && (readOnly || t < m.dispatchCutoff - dispatchWindowMs));
    };
    const startup = AbortSignal.any([shutdownSignal, AbortSignal.timeout(5_000)]);
    startup.throwIfAborted();
    const identity = await bounded(ports.identifyRuntime(startup), startup);
    if (!identity || identity.projectId !== m.projectId || identity.projectNumber !== m.projectNumber ||
        identity.region !== m.region || identity.serviceAccount !== m.serviceAccount ||
        startup.aborted || !open(false)) return disabled;
    // Composition performs no provider or datastore acquisition on startup. Give it the service shutdown signal.
    const handle = await bounded(Promise.resolve(ports.buildHandler(m, shutdownSignal)), startup);
    if (startup.aborted || !open(false) || typeof handle !== "function") return disabled;
    return async request => {
      const post = request.method === "POST";
      if (shutdownSignal.aborted || request.signal.aborted || !open(post)) return review();
      const response = await handle(request);
      if (shutdownSignal.aborted || request.signal.aborted || !open(post)) {
        void response.body?.cancel().catch(() => undefined);
        return review();
      }
      return response;
    };
  } catch { return disabled; }
}

const acceptedHeaders = ["authorization", "content-length", "content-type", "origin", "x-garmin-pilot-execution"] as const;
const allowedStates = new Set(["disabled", "disconnected", "idle", "running", "paused", "completed", "partial", "failed"]);
const allowedIssues = new Set(["interrupted", "cooldown", "budget", "review", "connection", "storage"]);

/** Returns an unattached server. The release entrypoint owns the bind and signal lifecycle. */
export function createProductionHttpServer(handle: Handler, shutdownSignal: AbortSignal) {
  const server = createServer({ headersTimeout: 4_000, requestTimeout: 5_000, keepAliveTimeout: 2_000,
    maxHeaderSize: 16_384 }, async (incoming, outgoing) => {
    const refuse = (status: number, state = "failed") => {
      if (outgoing.destroyed || outgoing.writableEnded || outgoing.headersSent) return;
      outgoing.writeHead(status, { ...headers, "content-type": "application/json", connection: "close" })
        .end(JSON.stringify({ state }), () => { if (!incoming.complete) incoming.destroy(); });
    };
    if (shutdownSignal.aborted) return refuse(503, "disabled");
    if (incoming.url !== productionWorkerTarget.path) return refuse(404);
    const method = incoming.method;
    if (method !== "GET" && method !== "POST") return refuse(405);
    let authCount = 0;
    const singleton = new Set<string>(acceptedHeaders);
    const seen = new Set<string>();
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
      const field = incoming.rawHeaders[i].toLowerCase();
      if (field === "authorization") authCount++;
      if (singleton.has(field) && seen.has(field)) return refuse(400);
      seen.add(field);
    }
    if (authCount !== 1) return refuse(403);
    const length = incoming.headers["content-length"];
    const te = incoming.headers["transfer-encoding"];
    if (incoming.headers["content-encoding"] || (te && (length !== undefined || te !== "chunked")) ||
        (length !== undefined && (!/^(?:0|[1-9][0-9]{0,2})$/.test(length) || Number(length) > 256)) ||
        (method === "GET" && (te || (length !== undefined && length !== "0"))) ||
        (method === "POST" && (length === "0" ||
          incoming.headers["content-type"] !== "application/json" || (!te && length === undefined)))) return refuse(400);
    const peer = new AbortController();
    const abort = () => peer.abort();
    outgoing.once("close", abort);
    incoming.once("error", abort);
    const signal = AbortSignal.any([shutdownSignal, peer.signal, AbortSignal.timeout(35_000)]);
    const timeout = () => refuse(503);
    signal.addEventListener("abort", timeout, { once: true });
    try {
      const forwarded = new Headers();
      for (const field of acceptedHeaders) {
        const value = incoming.headers[field];
        if (typeof value === "string") forwarded.set(field, value);
      }
      // Never derive the request URL from Host, Forwarded, or any X-Forwarded-* header.
      let body: Uint8Array<ArrayBuffer> | undefined;
      if (method === "POST") {
        const chunks: Buffer[] = [];
        let size = 0;
        const input = incoming.iterator({ destroyOnReturn: false });
        const read = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
        for (;;) {
          read.throwIfAborted();
          const part = await bounded(input.next(), read);
          if (part.done) break;
          if (!(part.value instanceof Uint8Array)) return refuse(400);
          size += part.value.byteLength;
          if (size > 256) return refuse(413);
          chunks.push(Buffer.from(part.value));
        }
        if (!size || (length !== undefined && size !== Number(length))) return refuse(400);
        body = new Uint8Array(Buffer.concat(chunks));
      }
      signal.throwIfAborted();
      const request = new Request(productionWorkerTarget.origin + productionWorkerTarget.path, { method, headers: forwarded, body, signal });
      const response = await bounded(handle(request), signal);
      const reader = response.body?.getReader();
      if (!reader) return refuse(503);
      const parts: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          signal.throwIfAborted();
          const part = await bounded(reader.read(), signal);
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 512) return refuse(503);
          parts.push(part.value);
        }
      } finally {
        // A response is an internal status envelope, not a stream to tunnel or persist.
        void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      const status: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
      if (!status || Object.getPrototypeOf(status) !== Object.prototype) return refuse(503);
      const value = status as Record<string, unknown>;
      if (typeof value.state !== "string" || !allowedStates.has(value.state) || Object.keys(value).some(k => k !== "state" && k !== "issue") ||
          (Object.hasOwn(value, "issue") && (typeof value.issue !== "string" || !allowedIssues.has(value.issue))) ||
          ![200, 400, 401, 403, 404, 405, 409, 429, 503].includes(response.status)) return refuse(503);
      signal.throwIfAborted();
      outgoing.writeHead(response.status, { ...headers, "content-type": "application/json" })
        .end(JSON.stringify({ state: value.state, ...(value.issue ? { issue: value.issue } : {}) }));
    } catch { refuse(503); }
    finally {
      signal.removeEventListener("abort", timeout);
      outgoing.removeListener("close", abort);
      incoming.removeListener("error", abort);
    }
  });
  server.maxHeadersCount = 40;
  server.on("checkContinue", (_incoming, outgoing) => outgoing.writeHead(417, { ...headers, connection: "close" }).end());
  server.on("checkExpectation", (_incoming, outgoing) => outgoing.writeHead(417, { ...headers, connection: "close" }).end());
  return server;
}
