import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  digest,
  requireR1,
  supervisedTarget,
  type Context,
  type Coverage,
  type Signed,
} from "../../src/lib/garmin/routineContracts.server";
import { coverageIssuer, type Partition } from "../../src/lib/garmin/routineCoverage.server";
import { seal } from "../../src/lib/garmin/routineIssuer.server";
import type { RoutineDispatchPin } from "../../src/lib/garmin/routineManualComposition.server";
import { routineStore } from "../../src/lib/garmin/routineStore.server";
import {
  SUPERVISED_CONTROL_COLLECTION,
  SUPERVISED_PINNED_ACTIVITY,
  verifySupervisedRegistration,
  type SupervisedRegistrationPayload,
  type VerifiedSupervisedRegistration,
  type WriterExclusionProof,
} from "../../src/lib/garmin/routineSupervisedRegistration.server";
import { selectedAttempt, type Grants } from "../garmin-private-worker/routineCommand.mts";
import { routineFirestore } from "../garmin-private-worker/routineFirestore.mts";
import { createReceiptIssuer } from "../garmin-private-worker/routineReceipt.mts";
import { routineObjects, singleAttempt } from "../garmin-private-worker/routineTransport.mts";

const FIRESTORE_CONTROL_BASE =
  "https://firestore.googleapis.com/v1/projects/" +
  supervisedTarget.project +
  "/databases/" +
  supervisedTarget.database +
  "/documents";

const AUTHORITY_KEY_FILES = [
  "evidence",
  "coverage",
  "outdoor",
  "budget",
  "witness",
] as const;

const HEX_64 = /^[a-f0-9]{64}$/;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const TOKEN_CHARS = /^[A-Za-z0-9._~-]{12,8192}$/;

const READABLE_MAILBOX_DOCS = new Set([
  "dispatchProofReq",
  "exactCoverageReq",
  "witnessReq",
]);
const WRITABLE_MAILBOX_DOCS = new Set([
  "writerProof",
  "dispatchProofRes",
  "exactCoverageRes",
  "witnessRes",
]);

export type AuthorityPrivateKeys = Readonly<{
  evidence: KeyObject;
  coverage: KeyObject;
  outdoor: KeyObject;
  budget: KeyObject;
  witness: KeyObject;
}>;

export type LegacyReadOnlyDb = {
  projectId: string;
  databaseId: string;
  collection(path: string): {
    select(...fields: string[]): {
      limit(n: number): {
        get(): Promise<{
          readTime: { seconds: number; nanoseconds: number };
          docs: readonly {
            id: string;
            get(k: string): { seconds: number; nanoseconds: number };
          }[];
        }>;
      };
    };
  };
};

export function assertSafeKeyDir(
  keyDir: string,
  options?: { allowTempDir?: boolean; expectedFiles?: readonly string[] },
): string {
  const resolved = resolve(keyDir);
  let cursor = resolved;
  for (;;) {
    if (existsSync(join(cursor, ".git"))) {
      throw Error("Refusing key directory inside a git worktree");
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
      throw Error("Refusing key directory inside /tmp");
    }
  }
  const lstat = lstatSync(resolved);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw Error("Key directory must be a non-symlink directory");
  }
  const st = statSync(resolved);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw Error("Key directory must be owned by the current user");
  }
  if ((st.mode & 0o077) !== 0) {
    throw Error("Key directory permissions must be 0700 (no group/other access)");
  }
  for (const name of options?.expectedFiles ?? []) {
    const filePath = join(resolved, name);
    const fl = lstatSync(filePath);
    if (fl.isSymbolicLink() || !fl.isFile()) {
      throw Error(`Key file ${name} must be a non-symlink regular file`);
    }
    const fst = statSync(filePath);
    if (typeof process.getuid === "function" && fst.uid !== process.getuid()) {
      throw Error(`Key file ${name} must be owned by the current user`);
    }
    if ((fst.mode & 0o077) !== 0) {
      throw Error(`Key file ${name} permissions must be 0600 or 0400`);
    }
  }
  return resolved;
}

export function loadAuthorityKeys(
  keyDir: string,
  registration: VerifiedSupervisedRegistration,
  options?: { allowTempDir?: boolean },
): AuthorityPrivateKeys {
  const expectedFiles = AUTHORITY_KEY_FILES.map((name) => `${name}.pkcs8`);
  const safeDir = assertSafeKeyDir(keyDir, { ...options, expectedFiles });
  const loaded: Partial<Record<(typeof AUTHORITY_KEY_FILES)[number], KeyObject>> = {};
  for (const role of AUTHORITY_KEY_FILES) {
    const raw = readFileSync(join(safeDir, `${role}.pkcs8`));
    try {
      const key = createPrivateKey({ key: raw, format: "der", type: "pkcs8" });
      requireR1(key.type === "private" && key.asymmetricKeyType === "ed25519");
      const pub = createPublicKey(key);
      if (role === "evidence") {
        requireR1(pub.equals(registration.evidenceKey));
      } else {
        requireR1(pub.equals(registration.keys[role]));
      }
      loaded[role] = key;
    } finally {
      raw.fill(0);
    }
  }
  return Object.freeze(loaded as AuthorityPrivateKeys);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export async function readAuthorityMailboxDoc(
  docId: "dispatchProofReq" | "exactCoverageReq" | "witnessReq",
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<unknown | undefined> {
  requireR1(READABLE_MAILBOX_DOCS.has(docId));
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const url =
    FIRESTORE_CONTROL_BASE + "/" + SUPERVISED_CONTROL_COLLECTION + "/" + docId;
  const res = await transport(url, {
    method: "GET",
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal,
  });
  if (res.status === 404) return undefined;
  requireR1(res.status === 200 && !res.redirected);
  const text = await res.text();
  requireR1(Buffer.byteLength(text) <= 196_608);
  const json: unknown = JSON.parse(text);
  requireR1(
    isPlainObject(json) &&
      isPlainObject(json.fields) &&
      Object.keys(json.fields).length === 1 &&
      isPlainObject(json.fields.payload) &&
      typeof json.fields.payload.stringValue === "string",
  );
  const raw = json.fields.payload.stringValue as string;
  const wrapped: unknown = JSON.parse(raw);
  requireR1(isPlainObject(wrapped) && wrapped.v === 1 && JSON.stringify(wrapped) === raw);
  return wrapped.data;
}

export async function writeAuthorityMailboxDoc(
  docId: "writerProof" | "dispatchProofRes" | "exactCoverageRes" | "witnessRes",
  data: unknown,
  accessToken: (signal: AbortSignal) => Promise<string>,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<void> {
  requireR1(WRITABLE_MAILBOX_DOCS.has(docId));
  const payload = JSON.stringify({ v: 1, data });
  requireR1(Buffer.byteLength(payload) <= 196_608);
  const token = await accessToken(signal);
  requireR1(TOKEN_CHARS.test(token));
  const url =
    FIRESTORE_CONTROL_BASE + "/" + SUPERVISED_CONTROL_COLLECTION + "/" + docId;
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

export type SupervisedAuthorityPorts = {
  registration: VerifiedSupervisedRegistration;
  keys: AuthorityPrivateKeys;
  retirementDigest: string;
  fenceRevision?: string;
  legacyDb: LegacyReadOnlyDb;
  context: Context;
  objectReader: Parameters<typeof createReceiptIssuer>[1];
  readMailbox: (
    docId: "dispatchProofReq" | "exactCoverageReq" | "witnessReq",
    signal: AbortSignal,
  ) => Promise<unknown | undefined>;
  writeMailbox: (
    docId: "writerProof" | "dispatchProofRes" | "exactCoverageRes" | "witnessRes",
    data: unknown,
    signal: AbortSignal,
  ) => Promise<void>;
  now?: () => number;
};

export function createSupervisedAuthority(ports: SupervisedAuthorityPorts) {
  const { registration, keys, retirementDigest, legacyDb, context, objectReader } = ports;
  const now = ports.now ?? Date.now;
  requireR1(
    HEX_64.test(retirementDigest) &&
      legacyDb.projectId === "malignant-metro" &&
      legacyDb.databaseId === "(default)" &&
      context.store.database === supervisedTarget.database,
  );

  // Constant fenceRevision across periodic writerProof refreshes while shared
  // history remains clean (required by binding.mts:410 and directProductionRuntime.mts:225).
  const fenceRevision =
    ports.fenceRevision ??
    "fence-" +
      digest([
        registration.registrationHash,
        retirementDigest,
        registration.target.windowPin.targetHash,
      ]).slice(0, 16);

  let latestWriterProof: Signed<WriterExclusionProof> | undefined;
  const handledReqIds = new Set<string>();

  function buildWriterProof(checkedAt: number): Signed<WriterExclusionProof> {
    requireR1(
      Number.isSafeInteger(checkedAt) &&
        checkedAt >= registration.policy.opensAt &&
        checkedAt < registration.policy.endsAt,
    );
    return seal<WriterExclusionProof>(
      "completed-run-writers",
      {
        ownerUid: registration.policy.ownerUid,
        targetHash: registration.target.windowPin.targetHash,
        checkedAt,
        expiresAt: checkedAt + 25_000,
        sourcesIsolated: true,
        queuesDrained: true,
        writersGuarded: true,
        claimsClear: true,
        revision: fenceRevision,
        reconciledThrough: checkedAt,
        retirementDigest,
      },
      keys.evidence,
    );
  }

  const snapshot = registration.target.legacySnapshot(
    legacyDb,
    registration.policy.ownerUid,
    async () => {
      requireR1(latestWriterProof);
      return latestWriterProof;
    },
    now,
  );

  const issueCoverage = coverageIssuer(context, keys.coverage, snapshot);
  const issueReceipt = createReceiptIssuer(
    context,
    objectReader,
    keys.witness,
    registration.keys.witness,
  );

  async function refreshWriterProof(signal: AbortSignal): Promise<{
    proof: Signed<WriterExclusionProof>;
    partition: Partition;
  }> {
    signal.throwIfAborted();
    const checkedAt = now();
    const proof = buildWriterProof(checkedAt);
    latestWriterProof = proof;
    // Run the full read-only malignant-metro/(default) scan BEFORE publishing
    // writerProof; throws immediately on any overlap or truncation (>3200 docs).
    const partition = await snapshot();
    await ports.writeMailbox("writerProof", proof, signal);
    return { proof, partition };
  }

  async function handleDispatchProofReq(
    raw: unknown,
    signal: AbortSignal,
  ): Promise<{ reqId: string; coverage: Signed<Coverage>; grants: Grants } | undefined> {
    if (!isPlainObject(raw) || typeof raw.reqId !== "string" || !UUID_V4.test(raw.reqId)) {
      return undefined;
    }
    if (handledReqIds.has(`dispatch:${raw.reqId}`)) return undefined;
    const pin = raw.pin as RoutineDispatchPin;
    const throughMs = raw.throughMs;
    requireR1(
      isPlainObject(pin) &&
        isPlainObject(pin.ticket) &&
        pin.ticket.ownerUid === registration.policy.ownerUid &&
        pin.ticket.activityId === SUPERVISED_PINNED_ACTIVITY.activityId &&
        pin.ticket.workoutStartMs === SUPERVISED_PINNED_ACTIVITY.startMs &&
        typeof throughMs === "number" &&
        Number.isSafeInteger(throughMs) &&
        throughMs >= SUPERVISED_PINNED_ACTIVITY.endMs &&
        throughMs <= SUPERVISED_PINNED_ACTIVITY.startMs + 21_600_000,
    );
    await refreshWriterProof(signal);
    const ledger = await context.store.read();
    const { selection } = selectedAttempt(ledger, pin);
    const selectionHash = digest(selection);
    const coverage = await issueCoverage(pin, throughMs, signal);
    const grants: Grants = {
      outdoor: seal(
        "outdoor",
        { selectionHash, affirmative: true as const, deadline: pin.deadline },
        keys.outdoor,
      ),
      budget: seal(
        "budget",
        {
          pinHash: digest(pin),
          requests: 4 as const,
          bytes: 8_388_608 as const,
          deadline: pin.deadline,
        },
        keys.budget,
      ),
    };
    const response = { reqId: raw.reqId, coverage, grants, issuedAt: now() };
    await ports.writeMailbox("dispatchProofRes", response, signal);
    handledReqIds.add(`dispatch:${raw.reqId}`);
    return { reqId: raw.reqId, coverage, grants };
  }

  async function handleExactCoverageReq(
    raw: unknown,
    signal: AbortSignal,
  ): Promise<{ reqId: string; coverage: Signed<Coverage> } | undefined> {
    if (!isPlainObject(raw) || typeof raw.reqId !== "string" || !UUID_V4.test(raw.reqId)) {
      return undefined;
    }
    if (handledReqIds.has(`exact:${raw.reqId}`)) return undefined;
    const pin = raw.pin as RoutineDispatchPin;
    const throughMs = raw.throughMs;
    requireR1(
      isPlainObject(pin) &&
        isPlainObject(pin.ticket) &&
        pin.ticket.ownerUid === registration.policy.ownerUid &&
        pin.ticket.activityId === SUPERVISED_PINNED_ACTIVITY.activityId &&
        pin.ticket.workoutStartMs === SUPERVISED_PINNED_ACTIVITY.startMs &&
        throughMs === SUPERVISED_PINNED_ACTIVITY.endMs,
    );
    await refreshWriterProof(signal);
    const coverage = await issueCoverage(pin, SUPERVISED_PINNED_ACTIVITY.endMs, signal);
    const response = { reqId: raw.reqId, coverage, issuedAt: now() };
    await ports.writeMailbox("exactCoverageRes", response, signal);
    handledReqIds.add(`exact:${raw.reqId}`);
    return { reqId: raw.reqId, coverage };
  }

  async function handleWitnessReq(
    raw: unknown,
    signal: AbortSignal,
  ): Promise<{ reqId: string; receipt: unknown } | undefined> {
    if (!isPlainObject(raw) || typeof raw.reqId !== "string" || !UUID_V4.test(raw.reqId)) {
      return undefined;
    }
    if (handledReqIds.has(`witness:${raw.reqId}`)) return undefined;
    requireR1(typeof raw.commandKey === "string" && HEX_64.test(raw.commandKey));
    const receipt = await issueReceipt(raw.commandKey, signal, async () => {
      signal.throwIfAborted();
      requireR1(context.enabled());
    });
    const response = { reqId: raw.reqId, receipt, issuedAt: now() };
    await ports.writeMailbox("witnessRes", response, signal);
    handledReqIds.add(`witness:${raw.reqId}`);
    return { reqId: raw.reqId, receipt };
  }

  async function pollOnce(signal: AbortSignal) {
    const [dispatchReq, exactReq, witnessReq] = await Promise.all([
      ports.readMailbox("dispatchProofReq", signal),
      ports.readMailbox("exactCoverageReq", signal),
      ports.readMailbox("witnessReq", signal),
    ]);
    const dispatch = dispatchReq ? await handleDispatchProofReq(dispatchReq, signal) : undefined;
    const exact = exactReq ? await handleExactCoverageReq(exactReq, signal) : undefined;
    const witness = witnessReq ? await handleWitnessReq(witnessReq, signal) : undefined;
    return { dispatch, exact, witness };
  }

  return Object.freeze({
    fenceRevision,
    refreshWriterProof,
    handleDispatchProofReq,
    handleExactCoverageReq,
    handleWitnessReq,
    pollOnce,
  });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) return rejectPromise(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      rejectPromise(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function parseFlag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx === -1 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd !== "watch" && cmd !== "issue-writer-proof") {
    throw Error(
      "Usage: authority.mts <watch|issue-writer-proof> --key-dir <dir> --registration <file> --baseline <file> --mea-drained-at <iso>",
    );
  }
  const keyDir = parseFlag(rest, "--key-dir");
  const regPath = parseFlag(rest, "--registration");
  const baselinePath = parseFlag(rest, "--baseline");
  const meaDrainedAt = parseFlag(rest, "--mea-drained-at");
  if (!keyDir || !regPath || !baselinePath || !meaDrainedAt) {
    throw Error(
      "Required flags: --key-dir, --registration, --baseline, --mea-drained-at",
    );
  }
  const drainedMs = Date.parse(meaDrainedAt);
  requireR1(Number.isSafeInteger(drainedMs) && drainedMs > 0);

  const envelope = JSON.parse(readFileSync(resolve(regPath), "utf8")) as Signed<SupervisedRegistrationPayload>;
  const rootSpki = envelope.payload?.keysSpki?.root;
  const opensAt = envelope.payload?.policy?.opensAt;
  requireR1(typeof rootSpki === "string" && typeof opensAt === "number" && Number.isSafeInteger(opensAt));
  const registration = verifySupervisedRegistration(envelope, rootSpki, {}, opensAt);
  const keys = loadAuthorityKeys(keyDir, registration);
  const baseline = JSON.parse(readFileSync(resolve(baselinePath), "utf8")) as {
    retirementDigest?: unknown;
  };
  requireR1(typeof baseline.retirementDigest === "string" && HEX_64.test(baseline.retirementDigest));

  const [{ GoogleAuth }, { Firestore }] = await Promise.all([
    import("google-auth-library"),
    import("@google-cloud/firestore"),
  ]);
  const auth = new GoogleAuth({
    scopes: [
      "https://www.googleapis.com/auth/datastore",
      "https://www.googleapis.com/auth/devstorage.read_only",
    ],
  });
  const accessToken = async (signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    const token = await auth.getAccessToken();
    requireR1(typeof token === "string" && TOKEN_CHARS.test(token));
    return token;
  };
  const legacyDb = new Firestore({ projectId: "malignant-metro", databaseId: "(default)" });
  const store = routineStore(
    registration.policy,
    routineFirestore(
      registration.policy.ownerUid,
      supervisedTarget.project,
      supervisedTarget.database,
      singleAttempt("firestore.googleapis.com", accessToken),
    ),
  );
  const { reader } = routineObjects(
    registration.policy,
    singleAttempt("storage.googleapis.com", accessToken),
    async () => {
      throw Error("Authority has no object create capability");
    },
  );
  const context: Context = {
    trust: registration.trust,
    policy: registration.policy,
    store,
    now: Date.now,
    enabled: () => {
      const t = Date.now();
      return t >= registration.policy.opensAt && t < registration.policy.endsAt;
    },
  };

  const authority = createSupervisedAuthority({
    registration,
    keys,
    retirementDigest: baseline.retirementDigest as string,
    legacyDb: legacyDb as unknown as LegacyReadOnlyDb,
    context,
    objectReader: reader,
    readMailbox: (docId, signal) => readAuthorityMailboxDoc(docId, accessToken, signal),
    writeMailbox: (docId, data, signal) => writeAuthorityMailboxDoc(docId, data, accessToken, signal),
  });

  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());

  try {
    if (cmd === "issue-writer-proof") {
      const { partition } = await authority.refreshWriterProof(stop.signal);
      process.stdout.write(
        JSON.stringify({
          ok: true,
          fenceRevision: authority.fenceRevision,
          workoutCount: partition.rows.length,
          committedThrough: partition.committedThrough,
        }) + "\n",
      );
      return;
    }

    let lastRefreshMs = 0;
    process.stdout.write(
      JSON.stringify({
        event: "authority_watch_started",
        fenceRevision: authority.fenceRevision,
        endsAt: new Date(registration.policy.endsAt).toISOString(),
      }) + "\n",
    );
    while (!stop.signal.aborted && Date.now() < registration.policy.endsAt) {
      const t = Date.now();
      if (t - lastRefreshMs >= 15_000) {
        await authority.refreshWriterProof(stop.signal);
        lastRefreshMs = Date.now();
      }
      await authority.pollOnce(stop.signal);
      await sleep(250, stop.signal);
    }
  } finally {
    await legacyDb.terminate();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    process.stderr.write(
      `authority error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
}
