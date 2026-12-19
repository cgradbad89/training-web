import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import {
  digest,
  requireR1,
  supervisedTarget,
  type Context,
  type Ledger,
  type Policy,
  type Release,
  type Signed,
} from "../../src/lib/garmin/routineContracts.server";
import { keySetHash, policyRoot, type Keys } from "../../src/lib/garmin/routineDeployment.server";
import { seal } from "../../src/lib/garmin/routineIssuer.server";
import { isolateAttempt } from "../../src/lib/garmin/routineRecovery.server";
import { routineStore } from "../../src/lib/garmin/routineStore.server";
import {
  createSupervisedTargetBinding,
  SUPERVISED_ADMISSION_DOC,
  SUPERVISED_CONTROL_COLLECTION,
  SUPERVISED_PINNED_ACTIVITY,
  SUPERVISED_REGISTRATION_DOC,
  SUPERVISED_WEB_ORIGIN,
  validateAdmissionSwitchOpenInput,
  verifySupervisedRegistration,
  type AdmissionSwitchRecord,
  type SupervisedRegistrationPayload,
  type VerifiedSupervisedRegistration,
} from "../../src/lib/garmin/routineSupervisedRegistration.server";
import { routineFirestore } from "../garmin-private-worker/routineFirestore.mts";
import { singleAttempt } from "../garmin-private-worker/routineTransport.mts";
import { assertSafeKeyDir } from "./authority.mts";
import { recoveryInspector, withdrawStopped } from "./production.mts";
import { verifyWorkerRegistration } from "./workerEntry.mts";

const FIRESTORE_CONTROL_BASE =
  "https://firestore.googleapis.com/v1/projects/" +
  supervisedTarget.project +
  "/databases/" +
  supervisedTarget.database +
  "/documents";

export const ALL_KEY_ROLES = [
  "root",
  "dispatch",
  "coverage",
  "budget",
  "outdoor",
  "witness",
  "selection",
  "recovery",
  "evidence",
] as const;

const ROLE_KEY_NAMES = [
  "root",
  "dispatch",
  "coverage",
  "budget",
  "outdoor",
  "witness",
  "selection",
  "recovery",
] as const;

const HEX_64 = /^[a-f0-9]{64}$/;
const GIT_SHA = /^[a-f0-9]{40}$/;
const OCI_DIGEST = /^sha256:[a-f0-9]{64}$/;
const NUMERIC_VERSION = /^[1-9][0-9]{0,14}$/;
const LABEL = /^[A-Za-z0-9_-]{1,128}$/;
const TOKEN_CHARS = /^[A-Za-z0-9._~-]{12,8192}$/;

const FORBIDDEN_SECRET_FLAGS = new Set([
  "--api-key",
  "--garmin-api-key",
  "--garmin-guid",
  "--guid",
  "--secret",
  "--token",
  "--private-key",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function assertNoSecretArgv(argv: readonly string[]): void {
  for (const arg of argv) {
    const key = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (FORBIDDEN_SECRET_FLAGS.has(key)) {
      throw Error("Secrets and GUIDs must never be passed on argv; use hidden prompt or stdin");
    }
  }
}

function ensureSafeOutputDir(dirPath: string, options?: { allowTempDir?: boolean }): string {
  const resolved = resolve(dirPath);
  let cursor = resolved;
  for (;;) {
    if (existsSync(join(cursor, ".git"))) {
      throw Error("Refusing directory inside a git worktree");
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  if (!options?.allowTempDir) {
    if (
      resolved === "/tmp" ||
      resolved.startsWith("/tmp/") ||
      resolved === "/private/tmp" ||
      resolved.startsWith("/private/tmp/")
    ) {
      throw Error("Refusing directory inside /tmp");
    }
  }
  if (!existsSync(resolved)) {
    mkdirSync(resolved, { recursive: true, mode: 0o700 });
    chmodSync(resolved, 0o700);
  }
  return assertSafeKeyDir(resolved, options);
}

function writeMode0600(filePath: string, content: Buffer | string): void {
  if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
    throw Error("Refusing to write to a symlink");
  }
  writeFileSync(filePath, content, { mode: 0o600 });
  chmodSync(filePath, 0o600);
}

function loadPrivateKey(filePath: string): KeyObject {
  const lstat = lstatSync(filePath);
  requireR1(!lstat.isSymbolicLink() && lstat.isFile());
  const st = statSync(filePath);
  requireR1((st.mode & 0o077) === 0);
  const der = readFileSync(filePath);
  try {
    const key = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
    requireR1(key.type === "private" && key.asymmetricKeyType === "ed25519");
    return key;
  } finally {
    der.fill(0);
  }
}

export type PublicKeysManifest = Readonly<{
  v: 1;
  keysSpki: Readonly<Record<(typeof ROLE_KEY_NAMES)[number], string>>;
  evidenceKeySpki: string;
  keySetHash: string;
}>;

export function initSupervisedKeys(
  keyDir: string,
  options?: { allowTempDir?: boolean },
): PublicKeysManifest {
  const safeDir = ensureSafeOutputDir(keyDir, options);
  for (const role of ALL_KEY_ROLES) {
    if (existsSync(join(safeDir, `${role}.pkcs8`))) {
      throw Error(`Key ${role}.pkcs8 already exists; refusing to overwrite existing keys`);
    }
  }
  const keysSpki: Record<string, string> = {};
  const rolePubKeys: Record<string, KeyObject> = {};
  let evidenceKeySpki = "";

  for (const role of ALL_KEY_ROLES) {
    const pair = generateKeyPairSync("ed25519");
    const pkcs8 = pair.privateKey.export({ format: "der", type: "pkcs8" });
    try {
      writeMode0600(join(safeDir, `${role}.pkcs8`), pkcs8);
    } finally {
      pkcs8.fill(0);
    }
    const spki = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    if (role === "evidence") {
      evidenceKeySpki = spki;
    } else {
      keysSpki[role] = spki;
      rolePubKeys[role] = pair.publicKey;
    }
  }

  const manifest: PublicKeysManifest = Object.freeze({
    v: 1 as const,
    keysSpki: Object.freeze(keysSpki as Record<(typeof ROLE_KEY_NAMES)[number], string>),
    evidenceKeySpki,
    keySetHash: keySetHash(rolePubKeys as Keys),
  });
  writeMode0600(join(safeDir, "public-keys.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

export function deriveAccountDigest(continuityKey: Uint8Array, garminGuid: string): string {
  requireR1(
    continuityKey.length >= 32 &&
      continuityKey.length <= 128 &&
      typeof garminGuid === "string" &&
      garminGuid.length > 0 &&
      garminGuid.length <= 256,
  );
  return createHmac("sha256", continuityKey).update(JSON.stringify(garminGuid)).digest("hex");
}

export function prepareSupervisedSecrets(input: {
  keyDir: string;
  outDir: string;
  accountLineage: string;
  bindingRevision: string;
  claimKeyVersion: string;
  apiKey: string;
  garminGuid: string;
  allowTempDir?: boolean;
}): Readonly<{
  accountDigest: string;
  accountLineage: string;
  bindingRevision: string;
  claimKeyVersion: string;
  files: readonly string[];
}> {
  requireR1(
    LABEL.test(input.accountLineage) &&
      LABEL.test(input.bindingRevision) &&
      LABEL.test(input.claimKeyVersion) &&
      /^[!-~]{1,4096}$/.test(input.apiKey) &&
      input.garminGuid.length > 0 &&
      input.garminGuid.length <= 256 &&
      !/\s/.test(input.garminGuid),
  );
  const safeKeyDir = assertSafeKeyDir(input.keyDir, {
    allowTempDir: input.allowTempDir,
    expectedFiles: ["dispatch.pkcs8", "selection.pkcs8"],
  });
  const safeOutDir = ensureSafeOutputDir(input.outDir, { allowTempDir: input.allowTempDir });

  const continuityKey = randomBytes(32);
  const claimHmacKey = randomBytes(32);
  const dispatchDer = readFileSync(join(safeKeyDir, "dispatch.pkcs8"));
  const selectionDer = readFileSync(join(safeKeyDir, "selection.pkcs8"));
  try {
    const dispatchKey = createPrivateKey({ key: dispatchDer, format: "der", type: "pkcs8" });
    const selectionKey = createPrivateKey({ key: selectionDer, format: "der", type: "pkcs8" });
    requireR1(
      dispatchKey.asymmetricKeyType === "ed25519" &&
        selectionKey.asymmetricKeyType === "ed25519" &&
        !createPublicKey(dispatchKey).equals(createPublicKey(selectionKey)),
    );

    const accountDigest = deriveAccountDigest(continuityKey, input.garminGuid);
    const continuityKeyBase64 = continuityKey.toString("base64");
    const claimHmacBase64 = claimHmacKey.toString("base64");

    const importFile = join(safeOutDir, "gar-r1-garmin-import.json");
    const discoveryFile = join(safeOutDir, "gar-r1-garmin-discovery.json");
    const claimHmacFile = join(safeOutDir, "gar-r1-claim-hmac.json");
    const dispatchKeyFile = join(safeOutDir, "gar-r1-dispatch-key.json");
    const digestFile = join(safeOutDir, "account-digest.json");

    writeMode0600(
      importFile,
      JSON.stringify({
        v: 1,
        role: "import",
        accountLineage: input.accountLineage,
        version: input.bindingRevision,
        apiKey: input.apiKey,
        continuityKeyBase64,
      }),
    );
    writeMode0600(
      discoveryFile,
      JSON.stringify({
        v: 1,
        role: "discovery",
        accountLineage: input.accountLineage,
        version: input.bindingRevision,
        apiKey: input.apiKey,
        continuityKeyBase64,
      }),
    );
    writeMode0600(
      claimHmacFile,
      JSON.stringify({
        v: 1,
        current: input.claimKeyVersion,
        keys: { [input.claimKeyVersion]: claimHmacBase64 },
      }),
    );
    writeMode0600(
      dispatchKeyFile,
      JSON.stringify({
        v: 1,
        dispatchPkcs8Base64: dispatchDer.toString("base64"),
        selectionPkcs8Base64: selectionDer.toString("base64"),
      }),
    );
    writeMode0600(
      digestFile,
      JSON.stringify(
        {
          v: 1,
          accountDigest,
          accountLineage: input.accountLineage,
          bindingRevision: input.bindingRevision,
          claimKeyVersion: input.claimKeyVersion,
        },
        null,
        2,
      ) + "\n",
    );

    return Object.freeze({
      accountDigest,
      accountLineage: input.accountLineage,
      bindingRevision: input.bindingRevision,
      claimKeyVersion: input.claimKeyVersion,
      files: Object.freeze([
        importFile,
        discoveryFile,
        claimHmacFile,
        dispatchKeyFile,
        digestFile,
      ]),
    });
  } finally {
    continuityKey.fill(0);
    claimHmacKey.fill(0);
    dispatchDer.fill(0);
    selectionDer.fill(0);
  }
}

export function signSupervisedRegistration(input: {
  keyDir: string;
  outFile: string;
  ownerUid: string;
  accountLineage: string;
  bindingRevision: string;
  accountDigest: string;
  webSha: string;
  ociDigest: string;
  revision: string;
  audience: string;
  invokerSubject: string;
  opensAtMs: number;
  secretVersions: Readonly<{
    garminImport: string;
    garminDiscovery: string;
    claimHmac: string;
    claimKeyVersion: string;
    dispatchKey: string;
  }>;
  intent?: string;
  allowTempDir?: boolean;
}): Readonly<{
  envelope: Signed<SupervisedRegistrationPayload>;
  registrationHash: string;
  outFile: string;
  opensAt: string;
  endsAt: string;
}> {
  requireR1(
    LABEL.test(input.ownerUid) &&
      LABEL.test(input.accountLineage) &&
      LABEL.test(input.bindingRevision) &&
      HEX_64.test(input.accountDigest) &&
      GIT_SHA.test(input.webSha) &&
      OCI_DIGEST.test(input.ociDigest) &&
      LABEL.test(input.revision) &&
      /^https:\/\/[a-z0-9-]+\.[a-z0-9.-]*run\.app$/.test(input.audience) &&
      /^\d{10,30}$/.test(input.invokerSubject) &&
      NUMERIC_VERSION.test(input.secretVersions.garminImport) &&
      NUMERIC_VERSION.test(input.secretVersions.garminDiscovery) &&
      NUMERIC_VERSION.test(input.secretVersions.claimHmac) &&
      NUMERIC_VERSION.test(input.secretVersions.dispatchKey) &&
      LABEL.test(input.secretVersions.claimKeyVersion),
  );

  const safeKeyDir = assertSafeKeyDir(input.keyDir, {
    allowTempDir: input.allowTempDir,
    expectedFiles: ["root.pkcs8", "public-keys.json"],
  });
  const outParent = ensureSafeOutputDir(dirname(resolve(input.outFile)), {
    allowTempDir: input.allowTempDir,
  });
  const safeOut = join(outParent, resolve(input.outFile).slice(dirname(resolve(input.outFile)).length + 1));

  const rootPrivateKey = loadPrivateKey(join(safeKeyDir, "root.pkcs8"));
  const pubManifest = JSON.parse(
    readFileSync(join(safeKeyDir, "public-keys.json"), "utf8"),
  ) as PublicKeysManifest;
  const rootSpki = createPublicKey(rootPrivateKey)
    .export({ format: "der", type: "spki" })
    .toString("base64url");
  requireR1(pubManifest.keysSpki.root === rootSpki);

  const keys = Object.fromEntries(
    ROLE_KEY_NAMES.map((role) => [
      role,
      createPublicKey({
        key: Buffer.from(pubManifest.keysSpki[role], "base64url"),
        format: "der",
        type: "spki",
      }),
    ]),
  ) as Keys;
  const evidenceKey = createPublicKey({
    key: Buffer.from(pubManifest.evidenceKeySpki, "base64url"),
    format: "der",
    type: "spki",
  });

  // Signs EXACTLY one 45-minute window pinned to activity 25443734995.
  const target = createSupervisedTargetBinding(
    {
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      start: SUPERVISED_PINNED_ACTIVITY.startMs,
      end: SUPERVISED_PINNED_ACTIVITY.endMs,
      opensAt: input.opensAtMs,
      ownerUid: input.ownerUid,
      accountLineage: input.accountLineage,
    },
    evidenceKey,
  );
  const intent = input.intent ?? randomUUID();

  const policyBase: Policy = {
    ownerUid: input.ownerUid,
    accountLineage: input.accountLineage,
    epoch: target.windowPin.epoch,
    opensAt: target.windowPin.opensAt,
    endsAt: target.windowPin.endsAt,
    grantExpiry: target.windowPin.endsAt,
    cutoverMs: target.windowPin.cutoverMs,
    limits: target.limits,
    accountDigest: input.accountDigest,
    target: input.revision,
    bindingRevision: input.bindingRevision,
    namespace: "garmin-personal-workouts-v1",
    bucket: supervisedTarget.bucket,
    prefix: supervisedTarget.prefix,
    database: supervisedTarget.database,
    deploymentHash: "",
  };

  const release: Release = {
    v: "r1-deployment-1",
    mode: "production",
    project: supervisedTarget.project,
    region: supervisedTarget.region,
    service: supervisedTarget.service,
    revision: input.revision,
    runtimePrincipal: supervisedTarget.runtimePrincipal,
    invokerPrincipal: supervisedTarget.invokerPrincipal,
    audience: input.audience,
    issuer: "https://accounts.google.com",
    subject: input.invokerSubject,
    ociDigest: input.ociDigest,
    sourceTree: input.webSha,
    configHash: digest([target.windowPin, intent]),
    policyRoot: policyRoot(policyBase),
    keySetHash: keySetHash(keys),
    storeBindingHash: digest([
      supervisedTarget.project,
      supervisedTarget.database,
      supervisedTarget.bucket,
      supervisedTarget.prefix,
    ]),
    validFromMs: target.windowPin.opensAt,
    expiresMs: target.windowPin.endsAt,
  };
  const policy: Policy = { ...policyBase, deploymentHash: digest(release) };
  const deployment = seal("deployment", release, rootPrivateKey);

  const payload: SupervisedRegistrationPayload = {
    v: "r1-supervised-registration-1",
    deployment,
    policy,
    keysSpki: pubManifest.keysSpki,
    evidenceKeySpki: pubManifest.evidenceKeySpki,
    activity: {
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      start: SUPERVISED_PINNED_ACTIVITY.startMs,
      end: SUPERVISED_PINNED_ACTIVITY.endMs,
    },
    intent,
    webOrigin: SUPERVISED_WEB_ORIGIN,
    secretVersions: { ...input.secretVersions },
  };
  const envelope = seal("supervised-registration", payload, rootPrivateKey);

  // Immediately verify under BOTH Web and Worker verifiers before writing.
  verifySupervisedRegistration(
    envelope,
    rootSpki,
    {
      webSha: input.webSha,
      ociDigest: input.ociDigest,
      revision: input.revision,
      webOrigin: SUPERVISED_WEB_ORIGIN,
    },
    target.windowPin.opensAt,
  );
  verifyWorkerRegistration(
    envelope,
    rootSpki,
    {
      project: supervisedTarget.project,
      numericProjectId: "725145536328",
      region: supervisedTarget.region,
      service: supervisedTarget.service,
      revision: input.revision,
      runtimePrincipal: supervisedTarget.runtimePrincipal,
      ociDigest: input.ociDigest,
    },
    target.windowPin.opensAt,
  );

  writeMode0600(safeOut, JSON.stringify(envelope, null, 2) + "\n");
  return Object.freeze({
    envelope,
    registrationHash: digest(envelope),
    outFile: safeOut,
    opensAt: new Date(target.windowPin.opensAt).toISOString(),
    endsAt: new Date(target.windowPin.endsAt).toISOString(),
  });
}

export async function readOperatorControlDoc(
  docId: typeof SUPERVISED_ADMISSION_DOC | typeof SUPERVISED_REGISTRATION_DOC,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<unknown | undefined> {
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const res = await transport(
    `${FIRESTORE_CONTROL_BASE}/${SUPERVISED_CONTROL_COLLECTION}/${docId}`,
    {
      method: "GET",
      headers: { authorization: "Bearer " + token },
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal,
    },
  );
  if (res.status === 404) return undefined;
  requireR1(res.status === 200 && !res.redirected);
  const json = (await res.json()) as { fields?: { payload?: { stringValue?: string } } };
  const raw = json.fields?.payload?.stringValue;
  requireR1(typeof raw === "string");
  const wrapped = JSON.parse(raw) as { v?: number; data?: unknown };
  requireR1(wrapped.v === 1 && JSON.stringify(wrapped) === raw);
  return wrapped.data;
}

export async function writeOperatorControlDoc(
  docId: typeof SUPERVISED_ADMISSION_DOC | typeof SUPERVISED_REGISTRATION_DOC,
  data: unknown,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<void> {
  const payload = JSON.stringify({ v: 1, data });
  requireR1(Buffer.byteLength(payload) <= 196_608);
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const res = await transport(
    `${FIRESTORE_CONTROL_BASE}/${SUPERVISED_CONTROL_COLLECTION}/${docId}`,
    {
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
    },
  );
  requireR1(res.status === 200 && !res.redirected);
}

export function buildOpenSwitchRecord(input: {
  registration: VerifiedSupervisedRegistration;
  opensAtMs: number;
  endsAtMs: number;
  previousGeneration: number;
  nowMs: number;
}): AdmissionSwitchRecord {
  requireR1(Number.isSafeInteger(input.previousGeneration) && input.previousGeneration >= 0);
  const validated = validateAdmissionSwitchOpenInput({
    database: supervisedTarget.database,
    activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
    opensAt: input.opensAtMs,
    endsAt: input.endsAtMs,
    generation: input.previousGeneration + 1,
    registrationHash: input.registration.registrationHash,
    updatedAt: input.nowMs,
    policyWindow: {
      opensAt: input.registration.policy.opensAt,
      endsAt: input.registration.policy.endsAt,
    },
  });
  if (!validated.ok) {
    throw Error(`Refused to open switch: ${validated.reason}`);
  }
  return validated.record;
}

export function buildClosedSwitchRecord(input: {
  previous?: Partial<AdmissionSwitchRecord>;
  registrationHash?: string;
  nowMs: number;
}): AdmissionSwitchRecord {
  const prevGen =
    typeof input.previous?.generation === "number" &&
    Number.isSafeInteger(input.previous.generation) &&
    input.previous.generation >= 0
      ? input.previous.generation
      : 0;
  const regHash =
    input.registrationHash && HEX_64.test(input.registrationHash)
      ? input.registrationHash
      : typeof input.previous?.registrationHash === "string" &&
          HEX_64.test(input.previous.registrationHash)
        ? input.previous.registrationHash
        : "0".repeat(64);
  return Object.freeze({
    v: 1 as const,
    state: "closed" as const,
    database: supervisedTarget.database,
    activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
    opensAt:
      typeof input.previous?.opensAt === "number" && Number.isSafeInteger(input.previous.opensAt)
        ? input.previous.opensAt
        : input.nowMs,
    endsAt:
      typeof input.previous?.endsAt === "number" && Number.isSafeInteger(input.previous.endsAt)
        ? input.previous.endsAt
        : input.nowMs,
    generation: prevGen + 1,
    registrationHash: regHash,
    updatedAt: input.nowMs,
  });
}

// Offline recovery inspector: reads a local exported ledger JSON snapshot without
// network access (or accepts an injected read-only store) and never replays or deletes.
export async function inspectRecoveryOffline(input: {
  registration: VerifiedSupervisedRegistration;
  snapshot: Ledger;
  now?: () => number;
  signal?: AbortSignal;
}) {
  const { registration, snapshot } = input;
  const now = input.now ?? Date.now;
  const signal = input.signal ?? new AbortController().signal;
  const context: Context = {
    trust: registration.trust,
    policy: registration.policy,
    store: {
      database: supervisedTarget.database,
      read: async () => structuredClone(snapshot),
      once: async () => {
        throw Error("Offline recovery inspector is strictly read-only");
      },
    },
    now,
    enabled: () => false,
  };
  return recoveryInspector(context, {
    keys: registration.keys,
    deployment: registration.deployment,
    identify: () => registration.release,
  })(signal);
}

export async function runWithdrawStopped(input: {
  keyDir: string;
  registration: VerifiedSupervisedRegistration;
  store: Context["store"];
  exact: Readonly<{
    workoutId: string;
    claim: string;
    revision: number;
    generation: string;
  }>;
  ledgerVersion: number;
  stoppedAtMs: number;
  now?: () => number;
  signal?: AbortSignal;
  allowTempDir?: boolean;
}) {
  const { registration, store } = input;
  const now = input.now ?? Date.now;
  const signal = input.signal ?? new AbortController().signal;
  const safeKeyDir = assertSafeKeyDir(input.keyDir, {
    allowTempDir: input.allowTempDir,
    expectedFiles: ["recovery.pkcs8", "root.pkcs8"],
  });
  const recoveryKey = loadPrivateKey(join(safeKeyDir, "recovery.pkcs8"));
  const rootKey = loadPrivateKey(join(safeKeyDir, "root.pkcs8"));
  requireR1(
    createPublicKey(recoveryKey).equals(registration.keys.recovery) &&
      createPublicKey(rootKey).equals(registration.keys.root),
  );
  const expires = input.stoppedAtMs + 25_000;
  const stopped = seal(
    "supervised-stopped-withdrawal",
    {
      policyHash: digest(registration.policy),
      version: input.ledgerVersion,
      stoppedAt: input.stoppedAtMs,
      expires,
      exact: { ...input.exact },
    },
    recoveryKey,
  );
  const permit = seal(
    "supervised-approve-withdrawal",
    { evidence: digest(stopped), expires },
    rootKey,
  );
  const context: Context = {
    trust: registration.trust,
    policy: registration.policy,
    store,
    now,
    enabled: () => true,
  };
  return withdrawStopped(
    context,
    {
      keys: registration.keys,
      deployment: registration.deployment,
      identify: () => registration.release,
    },
    stopped,
    permit,
    signal,
  );
}

export async function runIsolateAttempt(input: {
  keyDir: string;
  registration: VerifiedSupervisedRegistration;
  store: Context["store"];
  commandKey: string;
  basis: string;
  stoppedAtMs: number;
  stopDigest: string;
  orphanInventory: string;
  now?: () => number;
  signal?: AbortSignal;
  allowTempDir?: boolean;
}) {
  const { registration, store } = input;
  const now = input.now ?? Date.now;
  const signal = input.signal ?? new AbortController().signal;
  const safeKeyDir = assertSafeKeyDir(input.keyDir, {
    allowTempDir: input.allowTempDir,
    expectedFiles: ["recovery.pkcs8", "root.pkcs8"],
  });
  const recoveryKey = loadPrivateKey(join(safeKeyDir, "recovery.pkcs8"));
  const rootKey = loadPrivateKey(join(safeKeyDir, "root.pkcs8"));
  requireR1(
    createPublicKey(recoveryKey).equals(registration.keys.recovery) &&
      createPublicKey(rootKey).equals(registration.keys.root),
  );
  const sealedAt = now();
  const expires = sealedAt + 25_000;
  const proof = seal(
    "isolate",
    {
      basis: input.basis,
      stoppedAt: input.stoppedAtMs,
      sealedAt,
      stopDigest: input.stopDigest,
      orphanInventory: input.orphanInventory,
      expires,
    },
    recoveryKey,
  );
  const permit = seal("apply-isolation", { evidence: digest(proof), expires }, rootKey);
  const context: Context = {
    trust: registration.trust,
    policy: registration.policy,
    store,
    now,
    enabled: () => true,
  };
  return isolateAttempt(
    context,
    input.commandKey,
    registration.keys,
    registration.deployment,
    proof,
    permit,
    signal,
  );
}

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx === -1 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

async function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw Error("TTY required for interactive prompt");
  }
  return new Promise((resolvePromise, rejectPromise) => {
    let muted = false;
    const silentOut = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) process.stderr.write(chunk, encoding);
        callback();
      },
    });
    const rl = createInterface({ input: process.stdin, output: silentOut, terminal: true });
    process.stderr.write(question);
    muted = true;
    rl.question("", (answer) => {
      muted = false;
      process.stderr.write("\n");
      rl.close();
      resolvePromise(answer.trim());
    });
    rl.on("error", rejectPromise);
  });
}

async function readSecretsFromInput(): Promise<{ apiKey: string; garminGuid: string }> {
  if (process.stdin.isTTY) {
    const apiKey = await promptHidden("Garmin Personal API key (hidden): ");
    const garminGuid = await promptHidden("Garmin garmin_guid (hidden): ");
    return { apiKey, garminGuid };
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw).trim();
    if (text.startsWith("{")) {
      const parsed: unknown = JSON.parse(text);
      requireR1(
        isPlainObject(parsed) &&
          typeof parsed.apiKey === "string" &&
          typeof parsed.garminGuid === "string",
      );
      return {
        apiKey: (parsed.apiKey as string).trim(),
        garminGuid: (parsed.garminGuid as string).trim(),
      };
    }
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    requireR1(lines.length === 2);
    return { apiKey: lines[0], garminGuid: lines[1] };
  } finally {
    raw.fill(0);
    for (const c of chunks) c.fill(0);
  }
}

function loadVerifiedRegistrationFile(filePath: string): VerifiedSupervisedRegistration {
  const envelope = JSON.parse(
    readFileSync(resolve(filePath), "utf8"),
  ) as Signed<SupervisedRegistrationPayload>;
  const rootSpki = envelope.payload?.keysSpki?.root;
  const opensAt = envelope.payload?.policy?.opensAt;
  requireR1(typeof rootSpki === "string" && typeof opensAt === "number" && Number.isSafeInteger(opensAt));
  // Verify the signed registration structurally at its own opensAt so pre-window
  // open-switch and post-expiry recovery/withdrawal commands can load it; each
  // command still enforces live Date.now() for its own temporal invariants.
  return verifySupervisedRegistration(envelope, rootSpki, {}, opensAt);
}

async function getAdcAccessToken(): Promise<(signal: AbortSignal) => Promise<string>> {
  const { GoogleAuth } = await import("google-auth-library");
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/datastore"] });
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const token = await auth.getAccessToken();
    requireR1(typeof token === "string" && TOKEN_CHARS.test(token));
    return token;
  };
}

async function main() {
  const argv = process.argv.slice(2);
  assertNoSecretArgv(argv);
  const [cmd, ...rest] = argv;
  const signal = new AbortController().signal;

  if (cmd === "init-keys") {
    const keyDir = parseFlag(rest, "--key-dir");
    if (!keyDir) throw Error("Usage: operatorCli.mts init-keys --key-dir <dir>");
    const manifest = initSupervisedKeys(keyDir);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        rootPublicKeySpki: manifest.keysSpki.root,
        keySetHash: manifest.keySetHash,
      }) + "\n",
    );
    return;
  }

  if (cmd === "prepare-secrets") {
    const keyDir = parseFlag(rest, "--key-dir");
    const outDir = parseFlag(rest, "--out-dir");
    const accountLineage = parseFlag(rest, "--account-lineage");
    const bindingRevision = parseFlag(rest, "--binding-revision");
    const claimKeyVersion = parseFlag(rest, "--claim-key-version");
    if (!keyDir || !outDir || !accountLineage || !bindingRevision || !claimKeyVersion) {
      throw Error(
        "Usage: operatorCli.mts prepare-secrets --key-dir <dir> --out-dir <dir> --account-lineage <id> --binding-revision <rev> --claim-key-version <ver>",
      );
    }
    const { apiKey, garminGuid } = await readSecretsFromInput();
    const result = prepareSupervisedSecrets({
      keyDir,
      outDir,
      accountLineage,
      bindingRevision,
      claimKeyVersion,
      apiKey,
      garminGuid,
    });
    process.stdout.write(
      JSON.stringify({
        ok: true,
        accountDigest: result.accountDigest,
        filesWritten: result.files.length,
      }) + "\n",
    );
    return;
  }

  if (cmd === "sign-registration") {
    const keyDir = parseFlag(rest, "--key-dir");
    const outFile = parseFlag(rest, "--out");
    const ownerUid = parseFlag(rest, "--owner-uid");
    const accountLineage = parseFlag(rest, "--account-lineage");
    const bindingRevision = parseFlag(rest, "--binding-revision");
    const accountDigest = parseFlag(rest, "--account-digest");
    const webSha = parseFlag(rest, "--web-sha");
    const ociDigest = parseFlag(rest, "--oci-digest");
    const revision = parseFlag(rest, "--revision");
    const audience = parseFlag(rest, "--audience");
    const invokerSubject = parseFlag(rest, "--invoker-subject");
    const opensAtIso = parseFlag(rest, "--opens-at");
    const garminImport = parseFlag(rest, "--import-secret-version") ?? "1";
    const garminDiscovery = parseFlag(rest, "--discovery-secret-version") ?? "1";
    const claimHmac = parseFlag(rest, "--claim-secret-version") ?? "1";
    const claimKeyVersion = parseFlag(rest, "--claim-key-version") ?? "claim-v1";
    const dispatchKey = parseFlag(rest, "--dispatch-secret-version") ?? "1";
    const intent = parseFlag(rest, "--intent");
    const publish = rest.includes("--publish");
    if (
      !keyDir ||
      !outFile ||
      !ownerUid ||
      !accountLineage ||
      !bindingRevision ||
      !accountDigest ||
      !webSha ||
      !ociDigest ||
      !revision ||
      !audience ||
      !invokerSubject ||
      !opensAtIso
    ) {
      throw Error("Missing required flags for sign-registration");
    }
    const signed = signSupervisedRegistration({
      keyDir,
      outFile,
      ownerUid,
      accountLineage,
      bindingRevision,
      accountDigest,
      webSha,
      ociDigest,
      revision,
      audience,
      invokerSubject,
      opensAtMs: Date.parse(opensAtIso),
      secretVersions: {
        garminImport,
        garminDiscovery,
        claimHmac,
        claimKeyVersion,
        dispatchKey,
      },
      intent,
    });
    if (publish) {
      const token = await getAdcAccessToken();
      await writeOperatorControlDoc(SUPERVISED_REGISTRATION_DOC, signed.envelope, token, signal);
    }
    process.stdout.write(
      JSON.stringify({
        ok: true,
        published: publish,
        outFile: signed.outFile,
        registrationHash: signed.registrationHash,
        opensAt: signed.opensAt,
        endsAt: signed.endsAt,
      }) + "\n",
    );
    return;
  }

  if (cmd === "open-switch") {
    const regFile = parseFlag(rest, "--registration");
    const opensAtIso = parseFlag(rest, "--opens-at");
    const endsAtIso = parseFlag(rest, "--ends-at");
    if (!regFile || !opensAtIso || !endsAtIso) {
      throw Error("Usage: operatorCli.mts open-switch --registration <file> --opens-at <iso> --ends-at <iso>");
    }
    const registration = loadVerifiedRegistrationFile(regFile);
    const token = await getAdcAccessToken();
    const prev = (await readOperatorControlDoc(SUPERVISED_ADMISSION_DOC, token, signal)) as
      | Partial<AdmissionSwitchRecord>
      | undefined;
    const prevGen = typeof prev?.generation === "number" ? prev.generation : 0;
    const record = buildOpenSwitchRecord({
      registration,
      opensAtMs: Date.parse(opensAtIso),
      endsAtMs: Date.parse(endsAtIso),
      previousGeneration: prevGen,
      nowMs: Date.now(),
    });
    await writeOperatorControlDoc(SUPERVISED_ADMISSION_DOC, record, token, signal);
    process.stdout.write(
      JSON.stringify({
        ok: true,
        state: record.state,
        generation: record.generation,
        opensAt: new Date(record.opensAt).toISOString(),
        endsAt: new Date(record.endsAt).toISOString(),
      }) + "\n",
    );
    return;
  }

  if (cmd === "close-switch") {
    const regFile = parseFlag(rest, "--registration");
    const regHash = regFile ? loadVerifiedRegistrationFile(regFile).registrationHash : undefined;
    const token = await getAdcAccessToken();
    const prev = (await readOperatorControlDoc(SUPERVISED_ADMISSION_DOC, token, signal)) as
      | Partial<AdmissionSwitchRecord>
      | undefined;
    const record = buildClosedSwitchRecord({
      previous: prev,
      registrationHash: regHash,
      nowMs: Date.now(),
    });
    await writeOperatorControlDoc(SUPERVISED_ADMISSION_DOC, record, token, signal);
    process.stdout.write(
      JSON.stringify({ ok: true, state: record.state, generation: record.generation }) + "\n",
    );
    return;
  }

  if (cmd === "inspect-recovery") {
    const regFile = parseFlag(rest, "--registration");
    const snapshotFile = parseFlag(rest, "--snapshot");
    if (!regFile) {
      throw Error("Usage: operatorCli.mts inspect-recovery --registration <file> [--snapshot <json>]");
    }
    const registration = loadVerifiedRegistrationFile(regFile);
    if (snapshotFile) {
      const snapshot = JSON.parse(readFileSync(resolve(snapshotFile), "utf8")) as Ledger;
      const result = await inspectRecoveryOffline({ registration, snapshot, signal });
      process.stdout.write(JSON.stringify({ ok: true, mode: "offline", result }) + "\n");
      return;
    }
    const token = await getAdcAccessToken();
    const store = routineStore(
      registration.policy,
      routineFirestore(
        registration.policy.ownerUid,
        supervisedTarget.project,
        supervisedTarget.database,
        singleAttempt("firestore.googleapis.com", token),
      ),
    );
    const context: Context = {
      trust: registration.trust,
      policy: registration.policy,
      store,
      now: Date.now,
      enabled: () => false,
    };
    const result = await recoveryInspector(context, {
      keys: registration.keys,
      deployment: registration.deployment,
      identify: () => registration.release,
    })(signal);
    process.stdout.write(JSON.stringify({ ok: true, mode: "read-only", result }) + "\n");
    return;
  }

  if (cmd === "withdraw-stopped") {
    const keyDir = parseFlag(rest, "--key-dir");
    const regFile = parseFlag(rest, "--registration");
    const workoutId = parseFlag(rest, "--workout-id");
    const claim = parseFlag(rest, "--claim");
    const revision = parseFlag(rest, "--revision");
    const generation = parseFlag(rest, "--generation");
    const ledgerVersion = parseFlag(rest, "--ledger-version");
    const stoppedAtIso = parseFlag(rest, "--stopped-at");
    if (!keyDir || !regFile || !workoutId || !claim || !revision || !generation || !ledgerVersion) {
      throw Error("Missing required flags for withdraw-stopped");
    }
    const registration = loadVerifiedRegistrationFile(regFile);
    const token = await getAdcAccessToken();
    const store = routineStore(
      registration.policy,
      routineFirestore(
        registration.policy.ownerUid,
        supervisedTarget.project,
        supervisedTarget.database,
        singleAttempt("firestore.googleapis.com", token),
      ),
    );
    await runWithdrawStopped({
      keyDir,
      registration,
      store,
      exact: { workoutId, claim, revision: Number(revision), generation },
      ledgerVersion: Number(ledgerVersion),
      stoppedAtMs: stoppedAtIso ? Date.parse(stoppedAtIso) : Date.now(),
      signal,
    });
    process.stdout.write(JSON.stringify({ ok: true, action: "withdraw-stopped", workoutId }) + "\n");
    return;
  }

  if (cmd === "isolate-attempt") {
    const keyDir = parseFlag(rest, "--key-dir");
    const regFile = parseFlag(rest, "--registration");
    const commandKey = parseFlag(rest, "--command-key");
    const basis = parseFlag(rest, "--basis");
    const stoppedAtIso = parseFlag(rest, "--stopped-at");
    const stopDigest = parseFlag(rest, "--stop-digest");
    const orphanInventory = parseFlag(rest, "--orphan-inventory");
    if (
      !keyDir ||
      !regFile ||
      !commandKey ||
      !basis ||
      !stoppedAtIso ||
      !stopDigest ||
      !orphanInventory
    ) {
      throw Error("Missing required flags for isolate-attempt");
    }
    const registration = loadVerifiedRegistrationFile(regFile);
    const token = await getAdcAccessToken();
    const store = routineStore(
      registration.policy,
      routineFirestore(
        registration.policy.ownerUid,
        supervisedTarget.project,
        supervisedTarget.database,
        singleAttempt("firestore.googleapis.com", token),
      ),
    );
    await runIsolateAttempt({
      keyDir,
      registration,
      store,
      commandKey,
      basis,
      stoppedAtMs: Date.parse(stoppedAtIso),
      stopDigest,
      orphanInventory,
      signal,
    });
    process.stdout.write(
      JSON.stringify({ ok: true, action: "isolate-attempt", commandKey }) + "\n",
    );
    return;
  }

  throw Error(
    "Unknown subcommand. Supported: init-keys, prepare-secrets, sign-registration, open-switch, close-switch, inspect-recovery, withdraw-stopped, isolate-attempt",
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    process.stderr.write(
      `operatorCli error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
}
