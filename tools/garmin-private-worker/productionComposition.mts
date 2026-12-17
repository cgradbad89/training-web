// Production composition. No adapter does I/O before the signed deployment is accepted.
import { createPublicKey, type KeyObject } from "node:crypto";
import { request as httpsRequest } from "node:https";
import type { GarminTransport, GarminTransportResponse } from "../../src/lib/garmin/client.ts";
import type { PrivateWorkoutProviderPin } from "../../src/lib/garmin/privateWorkoutProvider.server.ts";
import { createLocalOwnerWorker } from "./localOwnerWorkerFactory.mts";
import { durableProviderAuthorityDigest } from "./durableImportBudget.mts";
import { validPrivateImportRetry, type ImportPin } from "./durableImport.mts";
import { createTrustedOrdinaryAcquisition } from "./trustedOrdinaryAcquisition.mts";
import { createProductionGooglePorts, createProductionWorkloadVerifier } from "./productionIdentity.mts";
import { composeRunsPilot, createProductionPersistence, type PilotRelease } from "./productionPersistence.mts";
import type { ProductionWorkerManifest } from "./productionStartup.mts";

const failure = () => Error("Private worker configuration unavailable");
const sha = /^[a-f0-9]{64}$/;
const label = /^[A-Za-z0-9_-]{1,128}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const pinFields = ["owner", "account", "workout", "command", "dispatch", "workoutStartMs", "permitSpki",
  "continuityKey", "credentialDigest", "garminAccountDigest", "secretResource", "secretSha256", "keyExpiresAt",
  "importSignature", "workerSignature", "outdoorSignature"] as const;
const steps = Object.freeze(["associated", "detail", "fit", "token"] as const);
const origin = "https://personal.connectapi.garmin.com";

function decode(raw: unknown, max: number, exact?: number) {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]+$/.test(raw) || raw.length > Math.ceil(max / 3) * 4) throw failure();
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.length > max || (exact !== undefined && bytes.length !== exact) || bytes.toString("base64url") !== raw) throw failure();
  return bytes;
}

export function parseProductionWorkerConfig(encoded: string, cutoff: number, revision: string) {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(decode(encoded, 4096));
  const obj: unknown = JSON.parse(raw);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw failure();
  const c = obj as Record<(typeof pinFields)[number] | "retry", unknown>;
  const retry = c.retry;
  const keys = retry !== undefined ? [...pinFields, "retry"] : pinFields;
  if (JSON.stringify(c) !== raw || Object.keys(c).join(",") !== keys.join(",") ||
      (retry !== undefined && !validPrivateImportRetry(retry)) ||
      typeof c.owner !== "string" || !label.test(c.owner) || /^__.*__$/.test(c.owner) ||
      typeof c.account !== "string" || !label.test(c.account) ||
      typeof c.workout !== "string" || !/^[1-9][0-9]{0,18}$/.test(c.workout) || BigInt(c.workout) > BigInt("9223372036854775807") ||
      typeof c.command !== "string" || typeof c.dispatch !== "string" || !uuid.test(c.command) || !uuid.test(c.dispatch) || c.command === c.dispatch ||
      typeof c.workoutStartMs !== "number" || !Number.isSafeInteger(c.workoutStartMs) || c.workoutStartMs < Date.UTC(2000, 0, 1) || c.workoutStartMs >= cutoff ||
      typeof c.keyExpiresAt !== "number" || !Number.isSafeInteger(c.keyExpiresAt) || c.keyExpiresAt < cutoff ||
      ![c.credentialDigest, c.garminAccountDigest, c.secretSha256].every(v => typeof v === "string" && sha.test(v) && v !== "0".repeat(64)) ||
      typeof c.secretResource !== "string" || !/^projects\/969397424975\/secrets\/garmin-private-[a-z0-9-]{1,40}\/versions\/[1-9][0-9]{0,12}$/.test(c.secretResource)) throw failure();
  const permitKey = createPublicKey({ key: decode(c.permitSpki, 44, 44), type: "spki", format: "der" });
  if (permitKey.asymmetricKeyType !== "ed25519") throw failure();
  const provider: PrivateWorkoutProviderPin = Object.freeze({
    authority: Object.freeze({ uid: c.owner, accountKey: c.account, namespace: "garmin-private-import",
      category: "workouts", policyVersion: "owner-one-time-v1", workerKey: revision, fence: 1, executionId: c.dispatch }),
    credentialVersion: c.secretResource.split("/").at(-1)!, activityId: c.workout, garminAccountDigest: c.garminAccountDigest as string,
    credentialDigest: c.credentialDigest as string, continuityKey: decode(c.continuityKey, 32, 32),
    keyExpiresAt: c.keyExpiresAt, cutoff, maxAttempts: 4, maxBytes: 8 * 1024 * 1024,
  });
  const pin: ImportPin = Object.freeze({ owner: c.owner, account: c.account, workout: c.workout, command: c.command,
    dispatch: c.dispatch, cutoff, acquisition: Object.freeze({ authorityDigest: durableProviderAuthorityDigest(provider), steps }) });
  return Object.freeze({ pin, retry: retry === undefined ? undefined : Object.freeze(retry), provider, permitKey, workoutStartMs: c.workoutStartMs,
    secret: Object.freeze({ resource: c.secretResource, sha256: c.secretSha256 as string, cutoff }),
    importSignature: decode(c.importSignature, 64, 64), workerSignature: decode(c.workerSignature, 64, 64),
    outdoorSignature: decode(c.outdoorSignature, 64, 64) });
}

/** An attempted connection is not a released Garmin request. Release only after TLS and a fresh cutoff check. */
export function createProductionGarminTransport(pin: ImportPin, shutdown: AbortSignal, now = Date.now): GarminTransport {
  const token = origin + "/personalapitoken-service/personal-api/personal-api-key/token";
  const activity = origin + "/activity-service/activity/" + pin.workout;
  const allowed: Record<string, string> = Object.freeze({
    ["POST " + token]: "text/plain",
    ["GET " + activity]: "application/json",
    ["GET " + activity + "/workouts"]: "application/json",
    ["GET " + origin + "/download-service/files/activity/" + pin.workout]: "application/x-zip-compressed",
  });
  const spent = new Set<string>();
  let cutoffObserved = false;
  function live(signal: AbortSignal) {
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0 || time >= pin.cutoff) cutoffObserved = true;
    if (cutoffObserved || signal.aborted) throw failure();
  }
  return async input => {
    const step = input.method + " " + input.url;
    const remain = pin.cutoff - now();
    if (input.redirect !== "error" || !Object.hasOwn(allowed, step) || input.accept !== allowed[step] ||
        !/^(ApiKey|Bearer) [!-~]{1,8192}$/.test(input.authorization) || spent.has(step) ||
        !Number.isSafeInteger(remain) || remain < 1 || remain > 30_000) throw failure();
    const signal = AbortSignal.any([input.signal, shutdown, AbortSignal.timeout(remain)]);
    live(signal);
    spent.add(step);
    return new Promise<GarminTransportResponse>((resolve, reject) => {
      live(signal);
      const outgoing = httpsRequest(input.url, { method: input.method, agent: false, rejectUnauthorized: true,
        maxHeaderSize: 16 * 1024, signal, headers: { Authorization: input.authorization, Accept: input.accept,
          "Accept-Encoding": "identity", "Cache-Control": "no-store", Connection: "close" } }, incoming => {
        incoming.on("error", () => undefined);
        try { live(signal); } catch { incoming.destroy(); reject(failure()); return; }
        resolve({ status: incoming.statusCode ?? 0, headers: { get(name) {
          const v = incoming.headers[name.toLowerCase()];
          return Array.isArray(v) ? v.join(", ") : v ?? null;
        } }, body: incoming, close: () => incoming.destroy() });
      });
      outgoing.once("error", () => reject(failure()));
      outgoing.once("socket", socket => socket.once("secureConnect", () => {
        try { live(signal); outgoing.end(); } catch { outgoing.destroy(); reject(failure()); }
      }));
    });
  };
}

// Build-time only. No runtime flag, file fallback or browser selection.
// A future release also needs an approved native authority and private read bridge.
const reviewedPilot = (): PilotRelease | undefined => undefined;

export function buildProductionWorker(manifest: ProductionWorkerManifest, ownerTrustAnchor: KeyObject, shutdown: AbortSignal) {
  const candidate = parseProductionWorkerConfig(manifest.configuration, manifest.dispatchCutoff, manifest.revision);
  const { pin, retry, provider, permitKey, workoutStartMs, importSignature, workerSignature, outdoorSignature, secret } = candidate;
  const identity = createProductionGooglePorts({ request: fetch });
  const storage = {
    cutoff: pin.cutoff, shutdown, ...(retry ? { retry: { pin, prior: retry } } : {}), getFirestoreToken: () => identity.accessToken("firestore", AbortSignal.any([shutdown, AbortSignal.timeout(4000)])),
    getGcsCreateToken: (signal: AbortSignal) => identity.accessToken("create-object", AbortSignal.any([shutdown, signal])),
    getGcsReadToken: (signal: AbortSignal) => identity.accessToken("read-object", AbortSignal.any([shutdown, signal])),
  };
  const worker: Parameters<typeof composeRunsPilot>[0] = {
    pin, retry, signature: importSignature, manifestSignature: workerSignature, importPublicKey: ownerTrustAnchor,
    permitPublicKey: permitKey, provider, workoutStartMs, observeUntil: manifest.observeUntil,
    verifyWorkload: createProductionWorkloadVerifier({ request: fetch }),
    providerSend: createProductionGarminTransport(pin, shutdown),
    async readSyntheticOrApprovedKey(signal) {
      const bytes = await identity.readSecret(secret, AbortSignal.any([shutdown, signal]));
      try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      finally { bytes.fill(0); }
    },
    acquireCompact: createTrustedOrdinaryAcquisition({ pin, provider, startMs: workoutStartMs,
      outdoorSignature, outdoorPublicKey: ownerTrustAnchor }),
  };
  const release = reviewedPilot();
  if (release) return createLocalOwnerWorker(composeRunsPilot(worker, release, storage).worker);
  const persistence = createProductionPersistence(storage);
  return createLocalOwnerWorker({ ...worker, ...persistence,
    gcs: { ...persistence.gcs, signal: shutdown, onWriteFailure: (stage, http) => {
      // Status and allowlisted tokens only. Never attach request, response or error objects.
      if (http) console.warn(stage + " " + JSON.stringify(http));
      else console.warn(stage);
    } },
  });
}
