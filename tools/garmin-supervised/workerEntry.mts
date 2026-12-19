import { createPublicKey, randomUUID, verify, type KeyObject, type JsonWebKey } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { pathToFileURL } from "node:url";
import {
  digest,
  exact,
  requireR1,
  supervisedTarget,
  type Context,
  type Coverage,
  type Policy,
  type Release,
  type Signed,
} from "../../src/lib/garmin/routineContracts.server";
import { keySetHash, verifyDeployment, type Keys } from "../../src/lib/garmin/routineDeployment.server";
import { verifySeal } from "../../src/lib/garmin/routineIssuer.server";
import { firstRoutineManualLimits } from "../../src/lib/garmin/routineManualAdmission.server";
import { derive } from "../../src/lib/garmin/routinePrivateRows.server";
import { ownerRoot, routineStore } from "../../src/lib/garmin/routineStore.server";
import type { ProviderPort } from "../../src/lib/garmin/routineProvider.server";
import type { Catalog } from "../../src/lib/garmin/routinePublication.server";
import type { GarminTransport } from "../../src/lib/garmin/client";
import type { Caller } from "../garmin-private-worker/directProductionRuntime.mts";
import type { issueCommand } from "../garmin-private-worker/routineCommand.mts";
import { routineEntry } from "../garmin-private-worker/routineEntry.mts";
import { routineFirestore } from "../garmin-private-worker/routineFirestore.mts";
import { singleAttempt } from "../garmin-private-worker/routineTransport.mts";

// Compiled-in Ed25519 SPKI DER (base64url, 59 chars) for the offline root key.
// Pinned in Prompt 5 from the owner's public key; worker stays dormant/fail-closed
// until a root-signed r1Control/registration and open r1Control/admission exist.
export const SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI =
  "MCowBQYDK2VwAyEAw7AhchHQ0qdjfiQXucc9jPlPFQ8KiFnYB9qtx8spYRo";

export const WORKER_PROJECT_NUMBER = "725145536328";
export const WORKER_WEB_ORIGIN = "https://training-web-rho.vercel.app";
export const WORKER_CONTROL_COLLECTION = "r1Control";
export const WORKER_ADMISSION_DOC = "admission";
export const WORKER_REGISTRATION_DOC = "registration";
export const WORKER_PINNED_ACTIVITY = Object.freeze({
  activityId: "25443734995",
  startMs: 1797683482000, // 2026-12-19T12:31:22.000Z
  elapsedMs: 4328848,
  endMs: 1797687810848, // 2026-12-19T13:43:30.848Z
});
export const WORKER_EARLIEST_OPEN_MS = Date.parse("2026-12-19T14:19:38Z");
export const WORKER_MAX_WINDOW_MS = 45 * 60_000;
export const WORKER_WINDOW_DEADLINE_MS = Date.parse("2026-12-21T05:00:00Z");

export const FORBIDDEN_SECRET_ENV_VARS = Object.freeze([
  "GARMIN_API_KEY",
  "GARMIN_PERSONAL_API_KEY",
  "GARMIN_CLAIM_HMAC_KEY",
  "GARMIN_CONTINUITY_KEY",
  "GARMIN_DISPATCH_KEY",
  "GARMIN_SELECTION_KEY",
  "GARMIN_TOKEN",
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "GOOGLE_APPLICATION_CREDENTIALS",
] as const);

const METADATA_BASE = "http://metadata.google.internal/computeMetadata/v1";
const SECRET_MANAGER_BASE =
  "https://secretmanager.googleapis.com/v1/projects/" + WORKER_PROJECT_NUMBER + "/secrets/";
const FIRESTORE_CONTROL_BASE =
  "https://firestore.googleapis.com/v1/projects/" +
  supervisedTarget.project +
  "/databases/" +
  supervisedTarget.database +
  "/documents";
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GARMIN_ORIGIN = "https://personal.connectapi.garmin.com";

const ROLE_NAMES = [
  "root",
  "dispatch",
  "coverage",
  "budget",
  "outdoor",
  "witness",
  "selection",
  "recovery",
] as const;

const ADMISSION_SWITCH_KEYS = [
  "v",
  "state",
  "database",
  "activityId",
  "opensAt",
  "endsAt",
  "generation",
  "registrationHash",
  "updatedAt",
] as const;

const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const NUMERIC_VERSION = /^[1-9][0-9]{0,14}$/;
const LABEL = /^[A-Za-z0-9_-]{1,128}$/;
const BASE64URL_SPKI = /^[A-Za-z0-9_-]{59}$/;
const CANONICAL_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const TOKEN_CHARS = /^[A-Za-z0-9._~-]{12,8192}$/;

const ALLOWED_WORKER_SECRETS = new Set(["gar-r1-garmin-import", "gar-r1-claim-hmac"]);
const READABLE_CONTROL_DOCS = new Set([
  WORKER_ADMISSION_DOC,
  WORKER_REGISTRATION_DOC,
  "exactCoverageRes",
  "writerProof",
]);
const WORKER_WRITABLE_MAILBOX_DOCS = new Set(["exactCoverageReq"]);

export type WorkerMetadata = Readonly<{
  project: string;
  numericProjectId: string;
  region: string;
  service: string;
  revision: string;
  runtimePrincipal: string;
  ociDigest?: string;
}>;

export type WorkerAdmissionRecord = Readonly<{
  v: 1;
  state: "closed" | "open";
  database: typeof supervisedTarget.database;
  activityId: typeof WORKER_PINNED_ACTIVITY.activityId;
  opensAt: number;
  endsAt: number;
  generation: number;
  registrationHash: string;
  updatedAt: number;
}>;

export type WorkerSwitchEvaluation = Readonly<{
  open: boolean;
  admitOpen: boolean;
  reason: string;
  record?: WorkerAdmissionRecord;
}>;

export type WorkerRegistrationPayload = Readonly<{
  v: "r1-supervised-registration-1";
  deployment: Signed<Release>;
  policy: Policy;
  keysSpki: Readonly<Record<(typeof ROLE_NAMES)[number], string>>;
  evidenceKeySpki: string;
  activity: Readonly<{
    activityId: typeof WORKER_PINNED_ACTIVITY.activityId;
    start: typeof WORKER_PINNED_ACTIVITY.startMs;
    end: typeof WORKER_PINNED_ACTIVITY.endMs;
  }>;
  intent: string;
  webOrigin: typeof WORKER_WEB_ORIGIN;
  secretVersions: Readonly<{
    garminImport: string;
    garminDiscovery: string;
    claimHmac: string;
    claimKeyVersion: string;
    dispatchKey: string;
  }>;
}>;

export type VerifiedWorkerRegistration = Readonly<{
  registrationHash: string;
  deployment: Signed<Release>;
  release: Release;
  policy: Policy;
  keys: Keys;
  evidenceKey: KeyObject;
  windowPin: Readonly<{
    cutoverMs: number;
    protectedUntil: number;
    opensAt: number;
    endsAt: number;
    ownerUid: string;
    accountLineage: string;
    targetHash: string;
    evidenceKey: string;
    epoch: string;
  }>;
  intent: string;
  webOrigin: typeof WORKER_WEB_ORIGIN;
  secretVersions: WorkerRegistrationPayload["secretVersions"];
  trust: Readonly<{ releaseHash: string; keysHash: string; webOrigin: string }>;
}>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function assertNoForbiddenSecretEnv(env: Readonly<Record<string, string | undefined>>): void {
  for (const name of FORBIDDEN_SECRET_ENV_VARS) {
    const value = env[name];
    requireR1(value === undefined || value === "");
  }
}

export function crc32c(bytes: Uint8Array): number {
  let sum = 0xffffffff;
  for (const byte of bytes) {
    sum ^= byte;
    for (let j = 0; j < 8; j++) {
      sum = (sum >>> 1) ^ (sum & 1 ? 0x82f63b78 : 0);
    }
  }
  return (sum ^ 0xffffffff) >>> 0;
}

export function decodeEd25519Spki(encoded: unknown): KeyObject {
  requireR1(typeof encoded === "string" && BASE64URL_SPKI.test(encoded));
  const der = Buffer.from(encoded, "base64url");
  requireR1(der.length === 44 && der.toString("base64url") === encoded);
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  requireR1(key.type === "public" && key.asymmetricKeyType === "ed25519");
  return key;
}

export function verifyWorkerTargetMetadata(meta: WorkerMetadata): void {
  requireR1(
    meta.project === supervisedTarget.project &&
      meta.numericProjectId === WORKER_PROJECT_NUMBER &&
      meta.region === supervisedTarget.region &&
      meta.service === supervisedTarget.service &&
      meta.runtimePrincipal === supervisedTarget.runtimePrincipal &&
      LABEL.test(meta.revision),
  );
}

export function verifyWorkerRegistration(
  envelope: unknown,
  rootPublicKeySpki: string,
  observed: WorkerMetadata,
  now: number,
): VerifiedWorkerRegistration {
  verifyWorkerTargetMetadata(observed);
  const rootKey = decodeEd25519Spki(rootPublicKeySpki);
  const payload = verifySeal(
    envelope as Signed<WorkerRegistrationPayload>,
    "supervised-registration",
    rootKey,
  );
  exact(
    payload,
    "v deployment policy keysSpki evidenceKeySpki activity intent webOrigin secretVersions",
  );
  requireR1(
    payload.v === "r1-supervised-registration-1" &&
      payload.webOrigin === WORKER_WEB_ORIGIN &&
      typeof payload.intent === "string" &&
      UUID_V4.test(payload.intent),
  );
  exact(payload.activity, "activityId start end");
  requireR1(
    payload.activity.activityId === WORKER_PINNED_ACTIVITY.activityId &&
      payload.activity.start === WORKER_PINNED_ACTIVITY.startMs &&
      payload.activity.end === WORKER_PINNED_ACTIVITY.endMs,
  );
  exact(
    payload.secretVersions,
    "garminImport garminDiscovery claimHmac claimKeyVersion dispatchKey",
  );
  requireR1(
    NUMERIC_VERSION.test(payload.secretVersions.garminImport) &&
      NUMERIC_VERSION.test(payload.secretVersions.garminDiscovery) &&
      NUMERIC_VERSION.test(payload.secretVersions.claimHmac) &&
      NUMERIC_VERSION.test(payload.secretVersions.dispatchKey) &&
      LABEL.test(payload.secretVersions.claimKeyVersion),
  );
  exact(payload.keysSpki, ROLE_NAMES.join(" "));
  requireR1(payload.keysSpki.root === rootPublicKeySpki);
  const keys = Object.freeze(
    Object.fromEntries(ROLE_NAMES.map((role) => [role, decodeEd25519Spki(payload.keysSpki[role])])),
  ) as Keys;
  requireR1(keys.root.equals(rootKey));
  const evidenceKey = decodeEd25519Spki(payload.evidenceKeySpki);
  requireR1(Object.values(keys).every((k) => !evidenceKey.equals(k)));

  const release = verifySeal(payload.deployment, "deployment", rootKey);
  requireR1(
    release.mode === "production" &&
      release.project === observed.project &&
      release.region === observed.region &&
      release.service === observed.service &&
      release.revision === observed.revision &&
      release.runtimePrincipal === observed.runtimePrincipal &&
      release.invokerPrincipal === supervisedTarget.invokerPrincipal &&
      (observed.ociDigest === undefined || release.ociDigest === observed.ociDigest),
  );

  requireR1(isPlainObject(payload.policy) && isPlainObject(payload.policy.limits));
  const policy: Policy = Object.freeze({
    ...payload.policy,
    limits: Object.freeze({ ...payload.policy.limits }),
  });

  const opensAt = policy.opensAt;
  const endsAt = opensAt + WORKER_MAX_WINDOW_MS;
  requireR1(
    [policy.ownerUid, policy.accountLineage].every((v) => LABEL.test(v)) &&
      Number.isSafeInteger(opensAt) &&
      Number.isSafeInteger(endsAt) &&
      opensAt > WORKER_EARLIEST_OPEN_MS &&
      endsAt <=
        Math.min(
          WORKER_PINNED_ACTIVITY.startMs + 48 * 3_600_000,
          WORKER_WINDOW_DEADLINE_MS,
        ),
  );
  const windowPin = Object.freeze({
    cutoverMs: WORKER_PINNED_ACTIVITY.startMs,
    protectedUntil: WORKER_PINNED_ACTIVITY.endMs,
    opensAt,
    endsAt,
    ownerUid: policy.ownerUid,
    accountLineage: policy.accountLineage,
    targetHash: digest([
      policy.ownerUid,
      policy.accountLineage,
      WORKER_PINNED_ACTIVITY.activityId,
      WORKER_PINNED_ACTIVITY.startMs,
      WORKER_PINNED_ACTIVITY.endMs,
    ]),
    evidenceKey: digest(evidenceKey.export({ type: "spki", format: "der" }).toString("hex")),
    epoch: "gar-r1-03-completed-20261219",
  });
  const { requestsPerImport, bytesPerImport } = firstRoutineManualLimits;
  const limits = Object.freeze({
    ...firstRoutineManualLimits,
    imports: 1,
    requests: requestsPerImport,
    bytes: bytesPerImport,
    epochMs: windowPin.endsAt - windowPin.opensAt,
  });
  requireR1(
    policy.database === supervisedTarget.database &&
      policy.bucket === supervisedTarget.bucket &&
      policy.prefix === supervisedTarget.prefix &&
      policy.epoch === windowPin.epoch &&
      policy.cutoverMs === windowPin.cutoverMs &&
      policy.opensAt === windowPin.opensAt &&
      policy.endsAt === windowPin.endsAt &&
      policy.grantExpiry === policy.endsAt &&
      digest(policy.limits) === digest(limits) &&
      Object.isFrozen(policy) &&
      Object.isFrozen(policy.limits),
  );

  const trust = Object.freeze({
    releaseHash: digest(release),
    keysHash: keySetHash(keys),
    webOrigin: payload.webOrigin,
  });

  const observedRelease: Release = {
    ...release,
    project: observed.project,
    region: observed.region,
    service: observed.service,
    revision: observed.revision,
    runtimePrincipal: observed.runtimePrincipal,
    ...(observed.ociDigest !== undefined ? { ociDigest: observed.ociDigest } : {}),
  };

  const checkContext: Context = {
    trust,
    policy,
    store: {
      database: policy.database,
      read: async () => {
        throw Error("Routine sync held");
      },
      once: async () => {
        throw Error("Routine sync held");
      },
    },
    now: () => now,
    enabled: () => true,
  };
  const verifiedRelease = verifyDeployment(
    checkContext,
    payload.deployment,
    keys,
    observedRelease,
  );
  requireR1(verifiedRelease.configHash === digest([windowPin, payload.intent]));

  return Object.freeze({
    registrationHash: digest(envelope),
    deployment: payload.deployment,
    release: verifiedRelease,
    policy,
    keys,
    evidenceKey,
    windowPin,
    intent: payload.intent,
    webOrigin: payload.webOrigin,
    secretVersions: Object.freeze({ ...payload.secretVersions }),
    trust,
  });
}

export function evaluateWorkerAdmissionSwitch(
  raw: unknown,
  now: number,
  options: Readonly<{
    targetDatabase: string;
    expectedRegistrationHash: string;
    policyWindow: Readonly<{ opensAt: number; endsAt: number }>;
    debited: boolean;
  }>,
): WorkerSwitchEvaluation {
  const closed = (reason: string): WorkerSwitchEvaluation =>
    Object.freeze({ open: false, admitOpen: false, reason });

  if (options.targetDatabase !== supervisedTarget.database) return closed("wrong-database");
  if (!Number.isSafeInteger(now) || now <= 0 || typeof options.debited !== "boolean") {
    return closed("malformed");
  }
  if (raw === null || raw === undefined) return closed("missing");
  if (!isPlainObject(raw) || !hasExactKeys(raw, ADMISSION_SWITCH_KEYS)) return closed("malformed");
  if (raw.v !== 1 || (raw.state !== "open" && raw.state !== "closed")) return closed("malformed");
  if (raw.database !== supervisedTarget.database) return closed("wrong-database");
  if (raw.activityId !== WORKER_PINNED_ACTIVITY.activityId) return closed("wrong-activity");
  if (raw.state !== "open") return closed("closed");

  const { opensAt, endsAt, generation, registrationHash, updatedAt } = raw;
  if (
    typeof opensAt !== "number" ||
    typeof endsAt !== "number" ||
    typeof generation !== "number" ||
    typeof updatedAt !== "number" ||
    !Number.isSafeInteger(opensAt) ||
    !Number.isSafeInteger(endsAt) ||
    !Number.isSafeInteger(generation) ||
    !Number.isSafeInteger(updatedAt) ||
    opensAt <= 0 ||
    generation < 1 ||
    updatedAt <= 0 ||
    typeof registrationHash !== "string" ||
    !HEX_64.test(registrationHash)
  ) {
    return closed("malformed");
  }
  if (
    endsAt <= opensAt ||
    opensAt <= WORKER_EARLIEST_OPEN_MS ||
    endsAt - opensAt > WORKER_MAX_WINDOW_MS
  ) {
    return closed("invalid-window");
  }
  if (endsAt > WORKER_WINDOW_DEADLINE_MS) return closed("past-deadline");

  const pw = options.policyWindow;
  if (
    !pw ||
    typeof pw !== "object" ||
    !Number.isSafeInteger(pw.opensAt) ||
    !Number.isSafeInteger(pw.endsAt) ||
    pw.opensAt <= WORKER_EARLIEST_OPEN_MS ||
    pw.endsAt <= pw.opensAt ||
    pw.endsAt - pw.opensAt > WORKER_MAX_WINDOW_MS ||
    pw.endsAt > WORKER_WINDOW_DEADLINE_MS ||
    opensAt < pw.opensAt ||
    endsAt > pw.endsAt
  ) {
    return closed("outside-policy-window");
  }
  if (
    !HEX_64.test(options.expectedRegistrationHash) ||
    registrationHash !== options.expectedRegistrationHash
  ) {
    return closed("registration-mismatch");
  }
  if (now < opensAt) return closed("not-yet-open");
  if (now >= endsAt) return closed("expired");

  const record: WorkerAdmissionRecord = Object.freeze({
    v: 1,
    state: "open",
    database: supervisedTarget.database,
    activityId: WORKER_PINNED_ACTIVITY.activityId,
    opensAt,
    endsAt,
    generation,
    registrationHash,
    updatedAt,
  });
  if (options.debited) {
    return Object.freeze({ open: true, admitOpen: false, reason: "debited", record });
  }
  return Object.freeze({ open: true, admitOpen: true, reason: "open", record });
}

async function readBoundedResponseBytes(
  response: Response,
  cap: number,
  signal: AbortSignal,
): Promise<Buffer> {
  requireR1(response.status === 200 && !response.redirected && !!response.body);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      requireR1(total <= cap);
      chunks.push(next.value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function readBoundedResponseJson(
  response: Response,
  cap: number,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const bytes = await readBoundedResponseBytes(response, cap, signal);
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  requireR1(isPlainObject(parsed));
  return parsed;
}

export async function readGceMetadata(
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<WorkerMetadata> {
  const readText = async (path: string): Promise<string> => {
    const res = await transport(METADATA_BASE + path, {
      method: "GET",
      headers: { "metadata-flavor": "Google" },
      redirect: "error",
      cache: "no-store",
      signal,
    });
    const bytes = await readBoundedResponseBytes(res, 1024, signal);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  };
  const [project, numericProjectId, rawRegion, runtimePrincipal] = await Promise.all([
    readText("/project/project-id"),
    readText("/project/numeric-project-id"),
    readText("/instance/region"),
    readText("/instance/service-accounts/default/email"),
  ]);
  const regionMatch = /^projects\/\d+\/regions\/([a-z0-9-]+)$/.exec(rawRegion);
  const region = regionMatch ? regionMatch[1] : rawRegion;
  const service = env.K_SERVICE ?? "";
  const revision = env.K_REVISION ?? "";
  const meta: WorkerMetadata = Object.freeze({
    project,
    numericProjectId,
    region,
    service,
    revision,
    runtimePrincipal,
  });
  verifyWorkerTargetMetadata(meta);
  return meta;
}

export function createGceTokenProvider(transport: typeof fetch = fetch) {
  return async (scopes: readonly string[], outer: AbortSignal): Promise<string> => {
    requireR1(
      scopes.length > 0 && scopes.every((s) => s.startsWith("https://www.googleapis.com/auth/")),
    );
    const signal = AbortSignal.any([outer, AbortSignal.timeout(5_000)]);
    const url =
      METADATA_BASE +
      "/instance/service-accounts/default/token?scopes=" +
      encodeURIComponent(scopes.join(","));
    const res = await transport(url, {
      method: "GET",
      headers: { "metadata-flavor": "Google" },
      redirect: "error",
      cache: "no-store",
      signal,
    });
    const json = await readBoundedResponseJson(res, 16_384, signal);
    requireR1(
      json.token_type === "Bearer" &&
        typeof json.access_token === "string" &&
        TOKEN_CHARS.test(json.access_token),
    );
    return json.access_token as string;
  };
}

export async function readWorkerSecretVersion(
  name: "gar-r1-garmin-import" | "gar-r1-claim-hmac",
  version: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<Buffer> {
  requireR1(ALLOWED_WORKER_SECRETS.has(name) && NUMERIC_VERSION.test(version));
  const resource =
    "projects/" + WORKER_PROJECT_NUMBER + "/secrets/" + name + "/versions/" + version;
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const res = await transport(SECRET_MANAGER_BASE + name + "/versions/" + version + ":access", {
    method: "GET",
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  const json = await readBoundedResponseJson(res, 16_384, signal);
  const payload = json.payload;
  requireR1(json.name === resource && isPlainObject(payload));
  const data = payload.data;
  const dataCrc32c = payload.dataCrc32c;
  requireR1(
    typeof data === "string" &&
      CANONICAL_BASE64.test(data) &&
      data.length <= 10_924 &&
      typeof dataCrc32c === "string" &&
      /^(0|[1-9][0-9]{0,9})$/.test(dataCrc32c),
  );
  const bytes = Buffer.from(data as string, "base64");
  if (
    bytes.length === 0 ||
    bytes.length > 8192 ||
    bytes.toString("base64") !== data ||
    crc32c(bytes) !== Number(dataCrc32c)
  ) {
    bytes.fill(0);
    throw Error("Routine sync held");
  }
  return bytes;
}

export function parseImportSecretPayload(
  bytes: Buffer,
  expected: Readonly<{ accountLineage: string; bindingRevision: string }>,
): ReturnType<ProviderPort["credential"]> {
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(raw);
    requireR1(isPlainObject(parsed));
    exact(parsed, "v role accountLineage version apiKey continuityKeyBase64");
    requireR1(
      parsed.v === 1 &&
        parsed.role === "import" &&
        parsed.accountLineage === expected.accountLineage &&
        parsed.version === expected.bindingRevision &&
        typeof parsed.apiKey === "string" &&
        /^[!-~]{1,4096}$/.test(parsed.apiKey) &&
        typeof parsed.continuityKeyBase64 === "string" &&
        CANONICAL_BASE64.test(parsed.continuityKeyBase64),
    );
    const continuityKey = Buffer.from(parsed.continuityKeyBase64 as string, "base64");
    requireR1(
      continuityKey.toString("base64") === parsed.continuityKeyBase64 &&
        continuityKey.length >= 32 &&
        continuityKey.length <= 128,
    );
    return {
      role: "import",
      accountLineage: parsed.accountLineage as string,
      version: parsed.version as string,
      apiKey: parsed.apiKey as string,
      continuityKey,
    };
  } finally {
    bytes.fill(0);
  }
}

export function parseClaimHmacSecretPayload(
  bytes: Buffer,
  expectedKeyVersion: string,
): Readonly<{ current: string; keys: Map<string, Uint8Array> }> {
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(raw);
    requireR1(isPlainObject(parsed));
    exact(parsed, "v current keys");
    requireR1(
      parsed.v === 1 &&
        parsed.current === expectedKeyVersion &&
        LABEL.test(expectedKeyVersion) &&
        isPlainObject(parsed.keys),
    );
    const entries = Object.entries(parsed.keys as Record<string, unknown>);
    requireR1(entries.length >= 1 && entries.length <= 8);
    const keys = new Map<string, Uint8Array>();
    for (const [ver, b64] of entries) {
      requireR1(LABEL.test(ver) && typeof b64 === "string" && CANONICAL_BASE64.test(b64));
      const key = Buffer.from(b64, "base64");
      requireR1(key.toString("base64") === b64 && key.length >= 32 && key.length <= 128);
      keys.set(ver, key);
    }
    requireR1(keys.has(expectedKeyVersion));
    return Object.freeze({ current: expectedKeyVersion, keys });
  } finally {
    bytes.fill(0);
  }
}

export async function readWorkerControlDoc(
  docId: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<unknown | undefined> {
  requireR1(READABLE_CONTROL_DOCS.has(docId));
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const url = FIRESTORE_CONTROL_BASE + "/" + WORKER_CONTROL_COLLECTION + "/" + docId;
  const res = await transport(url, {
    method: "GET",
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  if (res.status === 404) return undefined;
  const json = await readBoundedResponseJson(res, 196_608, signal);
  const fields = json.fields;
  requireR1(isPlainObject(fields) && Object.keys(fields).length === 1 && isPlainObject(fields.payload));
  const raw = fields.payload.stringValue;
  requireR1(typeof raw === "string" && Buffer.byteLength(raw) <= 196_608);
  const wrapped: unknown = JSON.parse(raw);
  requireR1(isPlainObject(wrapped) && wrapped.v === 1 && JSON.stringify(wrapped) === raw);
  return wrapped.data;
}

export async function writeWorkerMailboxDoc(
  docId: "exactCoverageReq",
  data: unknown,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<void> {
  requireR1(WORKER_WRITABLE_MAILBOX_DOCS.has(docId));
  const payload = JSON.stringify({ v: 1, data });
  requireR1(Buffer.byteLength(payload) <= 65_536);
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const url = FIRESTORE_CONTROL_BASE + "/" + WORKER_CONTROL_COLLECTION + "/" + docId;
  const res = await transport(url, {
    method: "PATCH",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ fields: { payload: { stringValue: payload } } }),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  requireR1(res.status === 200 && !res.redirected);
}

// Fail-closed ledger completion check for the worker: if the single attempt has
// already started, settled, quarantined, or been withdrawn, or if the check fails,
// refuse new admission rather than permitting a second start.
export async function readWorkerAlreadyConsumedOrFailClosed(
  ownerUid: string,
  epoch: string,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    const token = await accessToken(bounded);
    requireR1(TOKEN_CHARS.test(token));
    const root =
      "projects/" +
      supervisedTarget.project +
      "/databases/" +
      supervisedTarget.database +
      "/documents/" +
      ownerRoot(ownerUid);
    const epochDoc = root + "/epochs/" + derive("epoch", ownerUid, epoch);
    const activeDoc = root + "/authority/active";
    const res = await transport(FIRESTORE_CONTROL_BASE + ":batchGet", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ documents: [epochDoc, activeDoc] }),
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: bounded,
    });
    const bytes = await readBoundedResponseBytes(res, 65_536, bounded);
    const items: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    requireR1(Array.isArray(items) && items.length === 2);

    let epochImports = 0;
    let activeKey: string | null = null;
    for (const item of items) {
      requireR1(isPlainObject(item));
      const found = item.found;
      if (!found) continue;
      requireR1(isPlainObject(found) && isPlainObject(found.fields) && isPlainObject(found.fields.payload));
      const raw = found.fields.payload.stringValue;
      requireR1(typeof raw === "string");
      const wrapped: unknown = JSON.parse(raw);
      requireR1(isPlainObject(wrapped) && wrapped.v === 1 && JSON.stringify(wrapped) === raw);
      if (found.name === epochDoc && isPlainObject(wrapped.data)) {
        if (typeof wrapped.data.imports === "number" && Number.isSafeInteger(wrapped.data.imports)) {
          epochImports = wrapped.data.imports;
        }
      } else if (found.name === activeDoc && isPlainObject(wrapped.data)) {
        if (typeof wrapped.data.active === "string" && wrapped.data.active.length > 0) {
          activeKey = wrapped.data.active;
        }
      }
    }
    // Note: when Web debits the ledger before dispatching to Worker, epochImports === 1
    // AND activeKey is the in-flight commandKey waiting for Worker to execute it once.
    // If epochImports >= 1 and activeKey is null, the single run is already retired/settled.
    return epochImports >= 1 && activeKey === null;
  } catch {
    return true;
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  requireR1(/^[A-Za-z0-9_-]{4,8192}$/.test(segment));
  const bytes = Buffer.from(segment, "base64url");
  requireR1(bytes.toString("base64url") === segment);
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  requireR1(isPlainObject(parsed));
  return parsed;
}

export function createGoogleJwksVerifier(options?: {
  transport?: typeof fetch;
  now?: () => number;
  expectedIssuer?: string;
  expectedEmail?: string;
  expectedSubject?: string;
}) {
  const transport = options?.transport ?? fetch;
  const now = options?.now ?? Date.now;
  const expectedIssuer = options?.expectedIssuer ?? "https://accounts.google.com";
  const expectedEmail = options?.expectedEmail ?? supervisedTarget.invokerPrincipal;
  const expectedSubject = options?.expectedSubject;

  let cachedKeys = new Map<string, KeyObject>();
  let cacheExpiresAt = 0;

  async function loadKeys(forceRefresh: boolean, signal: AbortSignal): Promise<Map<string, KeyObject>> {
    const t = now();
    if (!forceRefresh && cachedKeys.size > 0 && t < cacheExpiresAt) {
      return cachedKeys;
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
    const res = await transport(GOOGLE_JWKS_URL, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: bounded,
    });
    const json = await readBoundedResponseJson(res, 65_536, bounded);
    requireR1(Array.isArray(json.keys) && json.keys.length > 0 && json.keys.length <= 32);
    const next = new Map<string, KeyObject>();
    for (const rawKey of json.keys) {
      if (!isPlainObject(rawKey)) continue;
      if (rawKey.kty !== "RSA" || typeof rawKey.kid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(rawKey.kid)) {
        continue;
      }
      if (rawKey.alg !== undefined && rawKey.alg !== "RS256") continue;
      const pub = createPublicKey({ key: rawKey as unknown as JsonWebKey, format: "jwk" });
      if (pub.type === "public" && pub.asymmetricKeyType === "rsa") {
        next.set(rawKey.kid, pub);
      }
    }
    requireR1(next.size > 0);
    const cc = res.headers.get("cache-control") ?? "";
    const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
    const ttlSec = maxAgeMatch ? Math.min(300, Math.max(30, Number(maxAgeMatch[1]))) : 60;
    cachedKeys = next;
    cacheExpiresAt = t + ttlSec * 1000;
    return cachedKeys;
  }

  return async (token: string, audience: string, signal: AbortSignal): Promise<Caller> => {
    requireR1(
      typeof token === "string" &&
        TOKEN_CHARS.test(token) &&
        /^https:\/\/[a-z0-9-]+\.[a-z0-9.-]*run\.app$/.test(audience),
    );
    const parts = token.split(".");
    requireR1(parts.length === 3);
    const header = decodeBase64UrlJson(parts[0]);
    const claims = decodeBase64UrlJson(parts[1]);
    requireR1(
      header.alg === "RS256" &&
        typeof header.kid === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(header.kid),
    );
    const sigBytes = Buffer.from(parts[2], "base64url");
    requireR1(sigBytes.length >= 256 && sigBytes.toString("base64url") === parts[2]);

    let keys = await loadKeys(false, signal);
    let pub = keys.get(header.kid as string);
    if (!pub) {
      keys = await loadKeys(true, signal);
      pub = keys.get(header.kid as string);
    }
    requireR1(pub);

    const ok = verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1], "ascii"), pub, sigBytes);
    requireR1(ok);

    const t = now();
    const expMs = typeof claims.exp === "number" && Number.isFinite(claims.exp) ? claims.exp * 1000 : NaN;
    const iatMs = typeof claims.iat === "number" && Number.isFinite(claims.iat) ? claims.iat * 1000 : NaN;
    const nbfMs = claims.nbf === undefined ? iatMs : typeof claims.nbf === "number" ? claims.nbf * 1000 : NaN;
    requireR1(
      claims.iss === expectedIssuer &&
        claims.aud === audience &&
        claims.email === expectedEmail &&
        claims.email_verified === true &&
        typeof claims.sub === "string" &&
        /^\d{10,30}$/.test(claims.sub) &&
        (expectedSubject === undefined || claims.sub === expectedSubject) &&
        Number.isSafeInteger(Math.floor(expMs)) &&
        expMs > t &&
        Number.isFinite(iatMs) &&
        iatMs <= t + 5_000 &&
        Number.isFinite(nbfMs) &&
        nbfMs <= t + 5_000,
    );
    return {
      issuer: claims.iss as string,
      subject: claims.sub as string,
      audience: claims.aud as string,
      email: claims.email as string,
      verified: true,
      expires: Math.floor(expMs),
    };
  };
}

// Import-only single-attempt Garmin HTTPS transport pinned strictly to activity
// 25443734995 and capped at 4 provider requests (token, detail, associated, FIT).
export function createWorkerGarminTransport(maxRequests = 4): GarminTransport {
  const allowedGets = new Set([
    "/activity-service/activity/" + WORKER_PINNED_ACTIVITY.activityId,
    "/activity-service/activity/" + WORKER_PINNED_ACTIVITY.activityId + "/workouts",
    "/download-service/files/activity/" + WORKER_PINNED_ACTIVITY.activityId,
  ]);
  const tokenPath = "/personalapitoken-service/personal-api/personal-api-key/token";
  let requestCount = 0;

  return async (input) => {
    requireR1(requestCount < maxRequests);
    requestCount++;
    const url = new URL(input.url);
    const allowed =
      (input.method === "POST" && url.pathname === tokenPath && !url.search) ||
      (input.method === "GET" && allowedGets.has(url.pathname) && !url.search);
    requireR1(
      input.redirect === "error" &&
        url.origin === GARMIN_ORIGIN &&
        !url.username &&
        !url.password &&
        !url.hash &&
        input.url === url.href &&
        allowed,
    );
    return new Promise((resolve, reject) => {
      const outgoing = httpsRequest(
        url,
        {
          method: input.method,
          agent: false,
          rejectUnauthorized: true,
          maxHeaderSize: 16 * 1024,
          signal: input.signal,
          headers: {
            Authorization: input.authorization,
            Accept: input.accept,
            "Accept-Encoding": "identity",
            "Cache-Control": "no-store",
          },
        },
        (incoming) => {
          incoming.on("error", () => undefined);
          resolve({
            status: incoming.statusCode ?? 0,
            headers: {
              get(name) {
                const value = incoming.headers[name.toLowerCase()];
                return Array.isArray(value) ? value.join(", ") : (value ?? null);
              },
            },
            body: incoming,
            close: () => incoming.destroy(),
          });
        },
      );
      outgoing.on("error", () => reject(Error("Garmin HTTPS transport error")));
      outgoing.end();
    });
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type WorkerBootPorts = {
  rootPublicKeySpki: string;
  env: Readonly<Record<string, string | undefined>>;
  readMetadata: (signal: AbortSignal) => Promise<WorkerMetadata>;
  firestoreAccess: (signal: AbortSignal) => Promise<string>;
  objectReadAccess: (signal: AbortSignal) => Promise<string>;
  objectCreateAccess: (signal: AbortSignal) => Promise<string>;
  secretAccess: (signal: AbortSignal) => Promise<string>;
  readControlDoc?: (docId: string, signal: AbortSignal) => Promise<unknown | undefined>;
  writeMailboxDoc?: (docId: "exactCoverageReq", data: unknown, signal: AbortSignal) => Promise<void>;
  readAlreadyConsumed?: (ownerUid: string, epoch: string, signal: AbortSignal) => Promise<boolean>;
  readSecretVersion?: (
    name: "gar-r1-garmin-import" | "gar-r1-claim-hmac",
    version: string,
    signal: AbortSignal,
  ) => Promise<Buffer>;
  verifyToken?: (token: string, audience: string, signal: AbortSignal) => Promise<Caller>;
  garminTransport?: GarminTransport;
  transport?: typeof fetch;
  pollIntervalMs?: number;
  now?: () => number;
};

// Strictly verifies every gate (env hygiene, root-signed registration, frozen
// target, GCE metadata, OPEN admission switch, pinned secrets) and refuses
// (throws) on ANY failure before creating routineEntry.
export async function bootWorkerRuntime(
  ports: WorkerBootPorts,
  shutdown: AbortSignal,
): Promise<Readonly<{ server: Server; registration: VerifiedWorkerRegistration }>> {
  const now = ports.now ?? Date.now;
  const transport = ports.transport ?? fetch;
  const pollIntervalMs = ports.pollIntervalMs ?? 250;

  // 1. Refuse if any secret or credential environment variable is set.
  assertNoForbiddenSecretEnv(ports.env);
  requireR1(ports.env.PORT === undefined || ports.env.PORT === "8080");
  requireR1(typeof ports.rootPublicKeySpki === "string" && ports.rootPublicKeySpki.length > 0);

  const bootSignal = AbortSignal.any([shutdown, AbortSignal.timeout(10_000)]);
  const observed = await ports.readMetadata(bootSignal);
  verifyWorkerTargetMetadata(observed);

  const readControl =
    ports.readControlDoc ??
    ((docId: string, s: AbortSignal) =>
      readWorkerControlDoc(docId, ports.firestoreAccess, s, transport));
  const writeMailbox =
    ports.writeMailboxDoc ??
    ((docId: "exactCoverageReq", data: unknown, s: AbortSignal) =>
      writeWorkerMailboxDoc(docId, data, ports.firestoreAccess, s, transport));

  const [rawRegistration, rawAdmission] = await Promise.all([
    readControl(WORKER_REGISTRATION_DOC, bootSignal),
    readControl(WORKER_ADMISSION_DOC, bootSignal),
  ]);
  requireR1(rawRegistration && rawAdmission);

  const registration = verifyWorkerRegistration(
    rawRegistration,
    ports.rootPublicKeySpki,
    observed,
    now(),
  );

  const alreadyConsumed = ports.readAlreadyConsumed
    ? await ports.readAlreadyConsumed(
        registration.policy.ownerUid,
        registration.policy.epoch,
        bootSignal,
      )
    : await readWorkerAlreadyConsumedOrFailClosed(
        registration.policy.ownerUid,
        registration.policy.epoch,
        ports.firestoreAccess,
        bootSignal,
        transport,
      );

  const evaluation = evaluateWorkerAdmissionSwitch(rawAdmission, now(), {
    targetDatabase: registration.policy.database,
    expectedRegistrationHash: registration.registrationHash,
    policyWindow: {
      opensAt: registration.policy.opensAt,
      endsAt: registration.policy.endsAt,
    },
    debited: alreadyConsumed,
  });
  requireR1(evaluation.open && evaluation.admitOpen && evaluation.record);
  const switchRecord = evaluation.record;

  // Load secrets ONLY from pinned numeric Secret Manager REST paths after all gates pass.
  const readSecret =
    ports.readSecretVersion ??
    ((name: "gar-r1-garmin-import" | "gar-r1-claim-hmac", version: string, s: AbortSignal) =>
      readWorkerSecretVersion(name, version, ports.secretAccess, s, transport));

  const [importBytes, claimHmacBytes] = await Promise.all([
    readSecret("gar-r1-garmin-import", registration.secretVersions.garminImport, bootSignal),
    readSecret("gar-r1-claim-hmac", registration.secretVersions.claimHmac, bootSignal),
  ]);
  const importCred = parseImportSecretPayload(importBytes, {
    accountLineage: registration.policy.accountLineage,
    bindingRevision: registration.policy.bindingRevision,
  });
  const claimHmac = parseClaimHmacSecretPayload(
    claimHmacBytes,
    registration.secretVersions.claimKeyVersion,
  );

  let importCredentialConsumed = false;
  const provider: ProviderPort = {
    credential: () => {
      requireR1(!importCredentialConsumed);
      importCredentialConsumed = true;
      return importCred;
    },
    sendOnce: ports.garminTransport ?? createWorkerGarminTransport(4),
  };

  let verifiedExactFence: Readonly<{ fenceRevision: string; snapshot: string }> | undefined;
  const cover: Parameters<typeof issueCommand>[4] = async (pin, throughMs, signal) => {
    requireR1(
      pin.ticket.ownerUid === registration.policy.ownerUid &&
        pin.ticket.activityId === WORKER_PINNED_ACTIVITY.activityId &&
        pin.ticket.workoutStartMs === WORKER_PINNED_ACTIVITY.startMs &&
        throughMs === WORKER_PINNED_ACTIVITY.endMs,
    );
    const reqId = randomUUID();
    await writeMailbox(
      "exactCoverageReq",
      { reqId, pin, throughMs, requestedAt: now() },
      signal,
    );
    for (;;) {
      signal.throwIfAborted();
      const row = await readControl("exactCoverageRes", signal);
      if (isPlainObject(row) && row.reqId === reqId && row.coverage) {
        const signed = row.coverage as Signed<Coverage>;
        const verified = verifySeal(signed, "coverage", registration.keys.coverage);
        requireR1(
          verified.throughMs === WORKER_PINNED_ACTIVITY.endMs &&
            verified.fromMs === WORKER_PINNED_ACTIVITY.startMs &&
            verified.complete === true &&
            verified.exhausted === true &&
            verified.matches === 0,
        );
        verifiedExactFence = Object.freeze({
          fenceRevision: verified.fenceRevision,
          snapshot: verified.snapshot,
        });
        return signed;
      }
      await sleep(pollIntervalMs, signal);
    }
  };

  const catalog: Catalog = {
    keys: claimHmac.keys,
    current: claimHmac.current,
    historical: () => undefined,
    suppressed: () => undefined,
    currentFence: (revision: string, snapshot: string) =>
      verifiedExactFence !== undefined &&
      verifiedExactFence.fenceRevision === revision &&
      verifiedExactFence.snapshot === snapshot,
  };

  const firestore = singleAttempt("firestore.googleapis.com", ports.firestoreAccess);
  const readObject = singleAttempt("storage.googleapis.com", ports.objectReadAccess);
  const createObject = singleAttempt("storage.googleapis.com", ports.objectCreateAccess);

  const contextBase = {
    trust: registration.trust,
    policy: registration.policy,
    now,
    enabled: () => {
      const t = now();
      return (
        !shutdown.aborted &&
        Number.isSafeInteger(t) &&
        t >= Math.max(registration.policy.opensAt, switchRecord.opensAt) &&
        t < Math.min(registration.policy.endsAt, switchRecord.endsAt)
      );
    },
  };

  const verifyContext: Context = {
    ...contextBase,
    store: routineStore(
      registration.policy,
      routineFirestore(
        registration.policy.ownerUid,
        supervisedTarget.project,
        registration.policy.database,
        firestore,
      ),
    ),
  };

  const identify = () => {
    const release = verifyDeployment(
      verifyContext,
      registration.deployment,
      registration.keys,
      registration.release,
    );
    requireR1(
      release.mode === "production" &&
        release.project === supervisedTarget.project &&
        release.service === supervisedTarget.service &&
        release.region === supervisedTarget.region &&
        release.revision === observed.revision &&
        release.configHash === digest([registration.windowPin, registration.intent]),
    );
    return registration.release;
  };
  identify();

  const verifyToken =
    ports.verifyToken ??
    createGoogleJwksVerifier({
      transport,
      now,
      expectedIssuer: registration.release.issuer,
      expectedEmail: registration.release.invokerPrincipal,
      expectedSubject: registration.release.subject,
    });

  const server = routineEntry(
    {
      context: contextBase,
      keys: registration.keys,
      deployment: registration.deployment,
      identify,
      firestore,
      readObject,
      createObject,
      cover,
      provider,
      decoder: undefined,
      catalog,
      verifyToken,
    },
    shutdown,
  );

  return Object.freeze({ server, registration });
}

// Option A Cloud Run process startup:
// - Exits with code 78 on forbidden env vars, invalid GCE target metadata, or a
//   tampered / mismatched r1Control/registration.
// - When registration + target verify (or registration is not yet published during
//   Prompt 5's initial disabled Cloud Run deploy) and the admission switch is
//   closed/absent/expired/debited, binds a dormant 404 stub on port 8080 with ZERO
//   secrets loaded and ZERO routineEntry initialized so Cloud Run startup probes pass.
export async function startSupervisedWorkerProcess(
  ports: WorkerBootPorts,
  shutdown: AbortSignal,
): Promise<Readonly<{ mode: "active" | "dormant"; server: Server }>> {
  const now = ports.now ?? Date.now;
  const transport = ports.transport ?? fetch;

  assertNoForbiddenSecretEnv(ports.env);
  requireR1(ports.env.PORT === undefined || ports.env.PORT === "8080");

  const bootSignal = AbortSignal.any([shutdown, AbortSignal.timeout(10_000)]);
  const observed = await ports.readMetadata(bootSignal);
  verifyWorkerTargetMetadata(observed);

  const readControl =
    ports.readControlDoc ??
    ((docId: string, s: AbortSignal) =>
      readWorkerControlDoc(docId, ports.firestoreAccess, s, transport));

  if (ports.rootPublicKeySpki.length > 0) {
    const rawRegistration = await readControl(WORKER_REGISTRATION_DOC, bootSignal);
    if (rawRegistration !== undefined) {
      // If a registration document IS present, it MUST verify cleanly or startup fails (exit 78).
      // Verify cryptographic signatures, target/revision pins, policy invariants, and window
      // bounds at the registration's own opensAt so a valid pre-window (e.g. signed 15m early)
      // or post-window registration stays dormant instead of exiting 78; live temporal checks
      // remain enforced by evaluateWorkerAdmissionSwitch and bootWorkerRuntime.
      const rawPayload = isPlainObject(rawRegistration) ? rawRegistration.payload : undefined;
      const rawPolicy = isPlainObject(rawPayload) ? rawPayload.policy : undefined;
      const structuralNow =
        isPlainObject(rawPolicy) &&
        typeof rawPolicy.opensAt === "number" &&
        Number.isSafeInteger(rawPolicy.opensAt)
          ? rawPolicy.opensAt
          : now();
      const registration = verifyWorkerRegistration(
        rawRegistration,
        ports.rootPublicKeySpki,
        observed,
        structuralNow,
      );
      const rawAdmission = await readControl(WORKER_ADMISSION_DOC, bootSignal);
      const alreadyConsumed = ports.readAlreadyConsumed
        ? await ports.readAlreadyConsumed(
            registration.policy.ownerUid,
            registration.policy.epoch,
            bootSignal,
          )
        : await readWorkerAlreadyConsumedOrFailClosed(
            registration.policy.ownerUid,
            registration.policy.epoch,
            ports.firestoreAccess,
            bootSignal,
            transport,
          );
      const evaluation = evaluateWorkerAdmissionSwitch(rawAdmission, now(), {
        targetDatabase: registration.policy.database,
        expectedRegistrationHash: registration.registrationHash,
        policyWindow: {
          opensAt: registration.policy.opensAt,
          endsAt: registration.policy.endsAt,
        },
        debited: alreadyConsumed,
      });
      if (evaluation.open && evaluation.admitOpen) {
        const active = await bootWorkerRuntime(ports, shutdown);
        return Object.freeze({ mode: "active" as const, server: active.server });
      }
    }
  }

  // Dormant 404 stub: zero secrets loaded, zero routineEntry initialized.
  // If the owner later signs r1Control/registration and opens r1Control/admission
  // while this container is warm, a single POST /r1/run re-checks all gates before
  // promoting once into bootWorkerRuntime; every other request gets 404.
  let promotedServer: Server | undefined;
  let promoting: Promise<Server | undefined> | undefined;

  const dormant = createServer(
    { maxHeaderSize: 12288, headersTimeout: 5000, requestTimeout: 5000 },
    async (req: IncomingMessage, res: ServerResponse) => {
      res.setHeader("cache-control", "private, no-store");
      if (req.method === "POST" && req.url === "/r1/run" && ports.rootPublicKeySpki.length > 0) {
        try {
          if (!promotedServer) {
            if (!promoting) {
              promoting = bootWorkerRuntime(ports, shutdown)
                .then((b) => {
                  promotedServer = b.server;
                  return b.server;
                })
                .catch(() => undefined)
                .finally(() => {
                  promoting = undefined;
                });
            }
            await promoting;
          }
          if (promotedServer) {
            promotedServer.emit("request", req, res);
            return;
          }
        } catch {
          // Fall through to fail-closed 404.
        }
      }
      res.statusCode = 404;
      res.end();
    },
  );
  dormant.maxRequestsPerSocket = 1;
  shutdown.addEventListener("abort", () => dormant.close(), { once: true });
  return Object.freeze({ mode: "dormant" as const, server: dormant });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const stop = new AbortController();
  process.once("SIGTERM", () => stop.abort());
  const gceToken = createGceTokenProvider();
  const ports: WorkerBootPorts = {
    rootPublicKeySpki: SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI,
    env: process.env,
    readMetadata: (s) => readGceMetadata(process.env, s),
    firestoreAccess: (s) => gceToken(["https://www.googleapis.com/auth/datastore"], s),
    objectReadAccess: (s) => gceToken(["https://www.googleapis.com/auth/devstorage.read_only"], s),
    objectCreateAccess: (s) =>
      gceToken(["https://www.googleapis.com/auth/devstorage.read_write"], s),
    secretAccess: (s) => gceToken(["https://www.googleapis.com/auth/cloud-platform"], s),
  };
  startSupervisedWorkerProcess(ports, stop.signal)
    .then(({ server }) => {
      server.listen(8080, "0.0.0.0");
    })
    .catch(() => {
      process.exitCode = 78;
    });
}
