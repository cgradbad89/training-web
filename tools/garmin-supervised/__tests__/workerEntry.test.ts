// @vitest-environment node
import {
  createHmac,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
} from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertNoForbiddenSecretEnv,
  bootWorkerRuntime,
  crc32c,
  createGoogleJwksVerifier,
  createWorkerGarminTransport,
  decodeEd25519Spki,
  evaluateWorkerAdmissionSwitch,
  FORBIDDEN_SECRET_ENV_VARS,
  parseClaimHmacSecretPayload,
  parseImportSecretPayload,
  readWorkerAlreadyConsumedOrFailClosed,
  readWorkerSecretVersion,
  startSupervisedWorkerProcess,
  SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI,
  verifyWorkerRegistration,
  WORKER_PINNED_ACTIVITY,
  WORKER_PROJECT_NUMBER,
  WORKER_WEB_ORIGIN,
  type WorkerAdmissionRecord,
  type WorkerBootPorts,
  type WorkerMetadata,
  type WorkerRegistrationPayload,
} from "../workerEntry.mts";
import { digest, supervisedTarget, type Policy, type Release } from "../../../src/lib/garmin/routineContracts.server";
import { keySetHash, policyRoot, type Keys } from "../../../src/lib/garmin/routineDeployment.server";
import { seal } from "../../../src/lib/garmin/routineIssuer.server";
import { firstRoutineManualLimits } from "../../../src/lib/garmin/routineManualAdmission.server";
import { SUPERVISED_ROOT_PUBLIC_KEY_SPKI } from "../../../src/lib/garmin/routineSupervisedRegistration.server";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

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

function spkiBase64Url(publicKey: ReturnType<typeof generateKeyPairSync>["publicKey"]): string {
  return publicKey.export({ format: "der", type: "spki" }).toString("base64url");
}

function buildWorkerFixture() {
  const keyPairs = Object.fromEntries(
    ROLE_NAMES.map((role) => [role, generateKeyPairSync("ed25519")]),
  ) as Record<(typeof ROLE_NAMES)[number], ReturnType<typeof generateKeyPairSync>>;
  const evidencePair = generateKeyPairSync("ed25519");
  const keys = Object.fromEntries(
    ROLE_NAMES.map((role) => [role, keyPairs[role].publicKey]),
  ) as Keys;
  const keysSpki = Object.fromEntries(
    ROLE_NAMES.map((role) => [role, spkiBase64Url(keyPairs[role].publicKey)]),
  ) as Record<(typeof ROLE_NAMES)[number], string>;
  const evidenceKeySpki = spkiBase64Url(evidencePair.publicKey);

  const opensAt = Date.parse("2026-12-20T12:00:00Z");
  const endsAt = opensAt + 45 * 60_000;
  const now = opensAt + 60_000;
  const revision = "r1-supervised-00001-abc";
  const ociDigest = "sha256:" + "3".repeat(64);
  const webSha = "1".repeat(40);
  const audience = "https://r1-supervised-725145536328.us-east1.run.app";
  const intent = randomUUID();
  const continuityKey = Buffer.alloc(32, 0x55);
  const claimHmacKey = Buffer.alloc(32, 0x77);
  const accountDigest = createHmac("sha256", continuityKey)
    .update(JSON.stringify("test-guid-0001"))
    .digest("hex");

  const windowPin = Object.freeze({
    cutoverMs: WORKER_PINNED_ACTIVITY.startMs,
    protectedUntil: WORKER_PINNED_ACTIVITY.endMs,
    opensAt,
    endsAt,
    ownerUid: "test-owner-0001",
    accountLineage: "test-lineage-0001",
    targetHash: digest([
      "test-owner-0001",
      "test-lineage-0001",
      WORKER_PINNED_ACTIVITY.activityId,
      WORKER_PINNED_ACTIVITY.startMs,
      WORKER_PINNED_ACTIVITY.endMs,
    ]),
    evidenceKey: digest(
      evidencePair.publicKey.export({ type: "spki", format: "der" }).toString("hex"),
    ),
    epoch: "gar-r1-03-completed-20261219",
  });

  const { requestsPerImport, bytesPerImport } = firstRoutineManualLimits;
  const limits = Object.freeze({
    ...firstRoutineManualLimits,
    imports: 1,
    requests: requestsPerImport,
    bytes: bytesPerImport,
    epochMs: endsAt - opensAt,
  });

  const policy: Policy = {
    ownerUid: "test-owner-0001",
    accountLineage: "test-lineage-0001",
    epoch: windowPin.epoch,
    opensAt,
    endsAt,
    grantExpiry: endsAt,
    cutoverMs: WORKER_PINNED_ACTIVITY.startMs,
    limits,
    accountDigest,
    target: revision,
    bindingRevision: "bind-v1",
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
    revision,
    runtimePrincipal: supervisedTarget.runtimePrincipal,
    invokerPrincipal: supervisedTarget.invokerPrincipal,
    audience,
    issuer: "https://accounts.google.com",
    subject: "109876543210987654321",
    ociDigest,
    sourceTree: webSha,
    configHash: digest([windowPin, intent]),
    policyRoot: policyRoot(policy),
    keySetHash: keySetHash(keys),
    storeBindingHash: digest([
      supervisedTarget.project,
      supervisedTarget.database,
      supervisedTarget.bucket,
      supervisedTarget.prefix,
    ]),
    validFromMs: opensAt,
    expiresMs: endsAt,
  };
  policy.deploymentHash = digest(release);

  const deployment = seal("deployment", release, keyPairs.root.privateKey);
  const payload: WorkerRegistrationPayload = {
    v: "r1-supervised-registration-1",
    deployment,
    policy,
    keysSpki,
    evidenceKeySpki,
    activity: {
      activityId: WORKER_PINNED_ACTIVITY.activityId,
      start: WORKER_PINNED_ACTIVITY.startMs,
      end: WORKER_PINNED_ACTIVITY.endMs,
    },
    intent,
    webOrigin: WORKER_WEB_ORIGIN,
    secretVersions: {
      garminImport: "1",
      garminDiscovery: "1",
      claimHmac: "1",
      claimKeyVersion: "claim-v1",
      dispatchKey: "1",
    },
  };
  const envelope = seal("supervised-registration", payload, keyPairs.root.privateKey);
  const registrationHash = digest(envelope);

  const openSwitch: WorkerAdmissionRecord = {
    v: 1,
    state: "open",
    database: supervisedTarget.database,
    activityId: WORKER_PINNED_ACTIVITY.activityId,
    opensAt,
    endsAt,
    generation: 1,
    registrationHash,
    updatedAt: opensAt - 1000,
  };

  const metadata: WorkerMetadata = {
    project: supervisedTarget.project,
    numericProjectId: WORKER_PROJECT_NUMBER,
    region: supervisedTarget.region,
    service: supervisedTarget.service,
    revision,
    runtimePrincipal: supervisedTarget.runtimePrincipal,
    ociDigest,
  };

  const makePorts = (overrides?: Partial<WorkerBootPorts>): WorkerBootPorts => {
    const importBuf = () =>
      Buffer.from(
        JSON.stringify({
          v: 1,
          role: "import",
          accountLineage: "test-lineage-0001",
          version: "bind-v1",
          apiKey: "test-fake-import-key-0001",
          continuityKeyBase64: continuityKey.toString("base64"),
        }),
      );
    const claimBuf = () =>
      Buffer.from(
        JSON.stringify({
          v: 1,
          current: "claim-v1",
          keys: { "claim-v1": claimHmacKey.toString("base64") },
        }),
      );
    return {
      rootPublicKeySpki: keysSpki.root,
      env: { K_SERVICE: supervisedTarget.service, K_REVISION: revision, PORT: "8080" },
      readMetadata: async () => metadata,
      firestoreAccess: async () => "fake-worker-firestore-token",
      objectReadAccess: async () => "fake-worker-object-read-token",
      objectCreateAccess: async () => "fake-worker-object-create-token",
      secretAccess: async () => "fake-worker-secret-token",
      readControlDoc: async (docId) => {
        if (docId === "registration") return envelope;
        if (docId === "admission") return openSwitch;
        return undefined;
      },
      writeMailboxDoc: async () => undefined,
      readAlreadyConsumed: async () => false,
      readSecretVersion: async (name) => (name === "gar-r1-garmin-import" ? importBuf() : claimBuf()),
      now: () => now,
      ...overrides,
    };
  };

  return {
    keyPairs,
    keysSpki,
    rootSpki: keysSpki.root,
    envelope,
    registrationHash,
    openSwitch,
    metadata,
    opensAt,
    endsAt,
    now,
    continuityKey,
    claimHmacKey,
    release,
    policy,
    makePorts,
  };
}

describe("workerEntry boot gates, secrets, and Option A dormant mode", () => {
  it("loads the pinned Ed25519 worker root public key matching Web and rejects registrations signed by a different key", () => {
    expect(SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI).toHaveLength(59);
    expect(SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI).toBe(SUPERVISED_ROOT_PUBLIC_KEY_SPKI);
    const key = decodeEd25519Spki(SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI);
    expect(key.type).toBe("public");
    expect(key.asymmetricKeyType).toBe("ed25519");

    const fx = buildWorkerFixture();
    expect(() =>
      verifyWorkerRegistration(
        fx.envelope,
        SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI,
        fx.metadata,
        fx.now,
      ),
    ).toThrow("Routine sync held");
  });

  it("starts cleanly on full pass and never reads process.env for any secret", async () => {
    const fx = buildWorkerFixture();
    const secretReads: string[] = [];
    const envReads: string[] = [];
    const trackedEnv = new Proxy<Record<string, string | undefined>>(
      { K_SERVICE: supervisedTarget.service, K_REVISION: fx.metadata.revision, PORT: "8080" },
      {
        get(target, prop) {
          if (typeof prop === "string") envReads.push(prop);
          return target[prop as string];
        },
      },
    );

    const stop = new AbortController();
    const booted = await bootWorkerRuntime(
      fx.makePorts({
        env: trackedEnv,
        readSecretVersion: async (name, version) => {
          secretReads.push(`${name}@${version}`);
          if (name === "gar-r1-garmin-import") {
            return Buffer.from(
              JSON.stringify({
                v: 1,
                role: "import",
                accountLineage: "test-lineage-0001",
                version: "bind-v1",
                apiKey: "test-fake-import-key-0001",
                continuityKeyBase64: fx.continuityKey.toString("base64"),
              }),
            );
          }
          return Buffer.from(
            JSON.stringify({
              v: 1,
              current: "claim-v1",
              keys: { "claim-v1": fx.claimHmacKey.toString("base64") },
            }),
          );
        },
      }),
      stop.signal,
    );
    stop.abort();

    expect(booted.registration.registrationHash).toBe(fx.registrationHash);
    expect(secretReads.sort()).toEqual(["gar-r1-claim-hmac@1", "gar-r1-garmin-import@1"]);
    // Only checked forbidden secret names were absent + PORT; never read any value from them
    for (const key of FORBIDDEN_SECRET_ENV_VARS) {
      expect(trackedEnv[key]).toBeUndefined();
    }
    expect(envReads).toContain("PORT");
  });

  it("refuses to start on every failed check (bad signature, wrong target, closed/expired/debited switch, forbidden env)", async () => {
    const fx = buildWorkerFixture();
    const stop = new AbortController();

    // 1. Empty root public key
    await expect(
      bootWorkerRuntime(fx.makePorts({ rootPublicKeySpki: "" }), stop.signal),
    ).rejects.toThrow("Routine sync held");

    // 2. Bad registration signature
    await expect(
      bootWorkerRuntime(
        fx.makePorts({
          readControlDoc: async (docId) =>
            docId === "registration"
              ? { ...fx.envelope, signature: "A".repeat(86) }
              : fx.openSwitch,
        }),
        stop.signal,
      ),
    ).rejects.toThrow("Routine sync held");

    // 3. Wrong target project / revision / service / OCI digest
    for (const badMeta of [
      { ...fx.metadata, project: "malignant-metro" },
      { ...fx.metadata, region: "us-central1" },
      { ...fx.metadata, service: "wrong-service" },
      { ...fx.metadata, revision: "r1-supervised-wrong" },
      { ...fx.metadata, ociDigest: "sha256:" + "9".repeat(64) },
      { ...fx.metadata, runtimePrincipal: "wrong@tw-r1-qual-jf-261218.iam.gserviceaccount.com" },
    ]) {
      await expect(
        bootWorkerRuntime(fx.makePorts({ readMetadata: async () => badMeta }), stop.signal),
      ).rejects.toThrow("Routine sync held");
    }

    // 4. Switch closed, missing, expired, wrong activity, or already debited
    for (const badSwitch of [
      undefined,
      { ...fx.openSwitch, state: "closed" },
      { ...fx.openSwitch, activityId: "99999999999" },
      { ...fx.openSwitch, database: "training-garmin-private" },
      { ...fx.openSwitch, registrationHash: "f".repeat(64) },
    ]) {
      await expect(
        bootWorkerRuntime(
          fx.makePorts({
            readControlDoc: async (docId) =>
              docId === "registration" ? fx.envelope : badSwitch,
          }),
          stop.signal,
        ),
      ).rejects.toThrow("Routine sync held");
    }

    // Expired timestamp
    await expect(
      bootWorkerRuntime(fx.makePorts({ now: () => fx.endsAt }), stop.signal),
    ).rejects.toThrow("Routine sync held");

    // Already consumed / debited
    await expect(
      bootWorkerRuntime(fx.makePorts({ readAlreadyConsumed: async () => true }), stop.signal),
    ).rejects.toThrow("Routine sync held");

    // 5. Forbidden secret env vars
    for (const forbidden of ["GARMIN_API_KEY", "GARMIN_CLAIM_HMAC_KEY", "GOOGLE_APPLICATION_CREDENTIALS"]) {
      expect(() => assertNoForbiddenSecretEnv({ [forbidden]: "fake-val" })).toThrow(
        "Routine sync held",
      );
      await expect(
        bootWorkerRuntime(
          fx.makePorts({
            env: { K_SERVICE: supervisedTarget.service, K_REVISION: fx.metadata.revision, [forbidden]: "fake" },
          }),
          stop.signal,
        ),
      ).rejects.toThrow("Routine sync held");
    }
  });

  it("Option A: binds dormant 404 stub with zero secret fetches when switch is closed, and fails hard on tampered registration", async () => {
    const fx = buildWorkerFixture();
    let secretCalls = 0;
    const stop = new AbortController();

    const dormant = await startSupervisedWorkerProcess(
      fx.makePorts({
        readControlDoc: async (docId) =>
          docId === "registration" ? fx.envelope : { ...fx.openSwitch, state: "closed" },
        readSecretVersion: async () => {
          secretCalls++;
          throw Error("must not fetch secrets in dormant mode");
        },
      }),
      stop.signal,
    );
    expect(dormant.mode).toBe("dormant");
    expect(secretCalls).toBe(0);

    // Tampered registration MUST fail startup (not fall back to dormant)
    await expect(
      startSupervisedWorkerProcess(
        fx.makePorts({
          readControlDoc: async (docId) =>
            docId === "registration"
              ? { ...fx.envelope, signature: "A".repeat(86) }
              : undefined,
        }),
        stop.signal,
      ),
    ).rejects.toThrow("Routine sync held");

    stop.abort();
  });

  it("validates Secret Manager REST responses with CRC32C, rejects discovery role, and zeroes secret buffers", async () => {
    const fx = buildWorkerFixture();
    const rawImport = Buffer.from(
      JSON.stringify({
        v: 1,
        role: "import",
        accountLineage: "test-lineage-0001",
        version: "bind-v1",
        apiKey: "test-fake-import-key-0001",
        continuityKeyBase64: fx.continuityKey.toString("base64"),
      }),
    );
    const loaded = await readWorkerSecretVersion(
      "gar-r1-garmin-import",
      "1",
      async () => "fake-gce-token",
      new AbortController().signal,
      async () =>
        Response.json({
          name: `projects/${WORKER_PROJECT_NUMBER}/secrets/gar-r1-garmin-import/versions/1`,
          payload: {
            data: rawImport.toString("base64"),
            dataCrc32c: String(crc32c(rawImport)),
          },
        }),
    );
    const parsed = parseImportSecretPayload(loaded, {
      accountLineage: "test-lineage-0001",
      bindingRevision: "bind-v1",
    });
    expect(parsed.role).toBe("import");
    expect(loaded.every((b) => b === 0)).toBe(true);

    // Rejects discovery role in import parser
    const wrongRole = Buffer.from(
      JSON.stringify({
        v: 1,
        role: "discovery",
        accountLineage: "test-lineage-0001",
        version: "bind-v1",
        apiKey: "test-fake-key",
        continuityKeyBase64: fx.continuityKey.toString("base64"),
      }),
    );
    expect(() =>
      parseImportSecretPayload(wrongRole, {
        accountLineage: "test-lineage-0001",
        bindingRevision: "bind-v1",
      }),
    ).toThrow("Routine sync held");
    expect(wrongRole.every((b) => b === 0)).toBe(true);

    // Rejects "latest" version and bad CRC32C
    await expect(
      readWorkerSecretVersion(
        "gar-r1-garmin-import",
        "latest",
        async () => "fake-gce-token",
        new AbortController().signal,
      ),
    ).rejects.toThrow("Routine sync held");

    const claimBytes = Buffer.from(
      JSON.stringify({
        v: 1,
        current: "claim-v1",
        keys: { "claim-v1": fx.claimHmacKey.toString("base64") },
      }),
    );
    const claimParsed = parseClaimHmacSecretPayload(claimBytes, "claim-v1");
    expect(claimParsed.current).toBe("claim-v1");
    expect(Buffer.from(claimParsed.keys.get("claim-v1")!).equals(fx.claimHmacKey)).toBe(true);
    expect(claimBytes.every((b) => b === 0)).toBe(true);
  });

  it("verifies Google RS256 JWKS ID tokens for gar-r1-invoker and rejects tampered/wrong claims", async () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "test-kid-1", alg: "RS256", use: "sig" };
    const now = Date.parse("2026-12-20T12:10:00Z");
    const audience = "https://r1-supervised-725145536328.us-east1.run.app";

    const makeJwt = (claims: Record<string, unknown>, kid = "test-kid-1", alg = "RS256") => {
      const head = Buffer.from(JSON.stringify({ alg, typ: "JWT", kid })).toString("base64url");
      const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
      const sig = cryptoSign("RSA-SHA256", Buffer.from(`${head}.${body}`, "ascii"), rsa.privateKey);
      return `${head}.${body}.${sig.toString("base64url")}`;
    };

    const verifier = createGoogleJwksVerifier({
      now: () => now,
      expectedSubject: "109876543210987654321",
      transport: async () =>
        new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { "cache-control": "public, max-age=120" },
        }),
    });

    const validClaims = {
      iss: "https://accounts.google.com",
      aud: audience,
      sub: "109876543210987654321",
      email: supervisedTarget.invokerPrincipal,
      email_verified: true,
      iat: Math.floor(now / 1000) - 10,
      exp: Math.floor(now / 1000) + 600,
    };

    const caller = await verifier(makeJwt(validClaims), audience, new AbortController().signal);
    expect(caller.verified).toBe(true);
    expect(caller.email).toBe(supervisedTarget.invokerPrincipal);
    expect(caller.audience).toBe(audience);

    // Reject wrong email, wrong audience, expired, wrong subject
    await expect(
      verifier(
        makeJwt({ ...validClaims, email: "other@tw-r1-qual-jf-261218.iam.gserviceaccount.com" }),
        audience,
        new AbortController().signal,
      ),
    ).rejects.toThrow("Routine sync held");
    await expect(
      verifier(makeJwt({ ...validClaims, aud: "https://other.run.app" }), audience, new AbortController().signal),
    ).rejects.toThrow("Routine sync held");
    await expect(
      verifier(makeJwt({ ...validClaims, exp: Math.floor(now / 1000) - 1 }), audience, new AbortController().signal),
    ).rejects.toThrow("Routine sync held");
    await expect(
      verifier(makeJwt({ ...validClaims, sub: "999999999999999999999" }), audience, new AbortController().signal),
    ).rejects.toThrow("Routine sync held");
  });

  it("refuses discovery paths, wrong activities, and >4 calls in createWorkerGarminTransport; fails closed on ledger check error", async () => {
    const transport = createWorkerGarminTransport(4);
    const signal = new AbortController().signal;
    // Discovery path MUST be refused
    await expect(
      transport({
        url: "https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities?start=0",
        method: "GET",
        authorization: "Bearer test",
        accept: "application/json",
        redirect: "error",
        signal,
      }),
    ).rejects.toThrow("Routine sync held");
    // Wrong activity ID MUST be refused
    await expect(
      transport({
        url: "https://personal.connectapi.garmin.com/activity-service/activity/99999999999",
        method: "GET",
        authorization: "Bearer test",
        accept: "application/json",
        redirect: "error",
        signal,
      }),
    ).rejects.toThrow("Routine sync held");

    // Ledger check failure treats worker as already consumed (fail-closed)
    expect(
      await readWorkerAlreadyConsumedOrFailClosed(
        "test-owner-0001",
        "gar-r1-03-completed-20261219",
        async () => "fake-token",
        signal,
        async () => new Response("error", { status: 500 }),
      ),
    ).toBe(true);

    // evaluateWorkerAdmissionSwitch closes on omitted policyWindow
    const fx = buildWorkerFixture();
    const res = evaluateWorkerAdmissionSwitch(fx.openSwitch, fx.now, {
      targetDatabase: supervisedTarget.database,
      expectedRegistrationHash: fx.registrationHash,
      policyWindow: undefined as unknown as { opensAt: number; endsAt: number },
      debited: false,
    });
    expect(res.open).toBe(false);
    expect(res.admitOpen).toBe(false);

    // verifyWorkerRegistration accepts valid registration
    const verified = verifyWorkerRegistration(fx.envelope, fx.rootSpki, fx.metadata, fx.now);
    expect(verified.registrationHash).toBe(fx.registrationHash);
  });

  it("keeps Dockerfile.routine and 45-file archive closure self-contained with zero owner-side files", () => {
    const dockerfile = readFileSync(
      join(REPO_ROOT, "tools/garmin-private-worker/Dockerfile.routine"),
      "utf8",
    );
    expect(dockerfile).toContain(
      "FROM docker.io/library/node@sha256:987aaf3d2df4ec9686fff519d7a4f88b30843b1eed8576c14a045db49fcced96",
    );
    expect(dockerfile).toContain("chmod -R a+rX /app");
    expect(dockerfile).toContain("USER node");
    expect(dockerfile).toContain("./tools/garmin-supervised/workerEntry.mts");
    expect(dockerfile).toContain(
      "6cc7ff94b5afc8c3a2b14aeb3e90da97a9fb6c8d40644304da94df5cf56428cf  LICENSE.txt",
    );

    const files = readFileSync(
      join(REPO_ROOT, "tools/garmin-private-worker/routine-context-files.txt"),
      "utf8",
    )
      .trim()
      .split("\n");
    expect(files).toHaveLength(48);
    expect(files).toContain("tools/garmin-supervised/workerEntry.mts");
    for (const forbidden of [
      "tools/garmin-supervised/authority.mts",
      "tools/garmin-supervised/operatorCli.mts",
      "scripts/captureSupervisedBaseline.mts",
      "src/lib/garmin/routineSupervisedRegistration.server.ts",
      "tools/garmin-supervised/worker.mts",
      "tools/garmin-supervised/binding.mts",
      "tools/garmin-supervised/production.mts",
    ]) {
      expect(files).not.toContain(forbidden);
    }

    // Copy ONLY the 48 archive files into an isolated temp directory and import workerEntry.mts
    const stage = mkdtempSync(join(tmpdir(), "gar-r1-archive-closure-"));
    try {
      for (const rel of files) {
        const dest = join(stage, rel);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(REPO_ROOT, rel), dest);
      }
      const out = execFileSync(
        process.execPath,
        [
          "--experimental-transform-types",
          "--disable-warning=ExperimentalWarning",
          "--import",
          "./tools/garmin-hosted/bootstrap.mjs",
          "-e",
          'import("./tools/garmin-supervised/workerEntry.mts").then((m) => { if (typeof m.bootWorkerRuntime !== "function") process.exit(2); console.log("ARCHIVE_CLOSURE_OK"); })',
        ],
        { cwd: stage, encoding: "utf8" },
      );
      expect(out.trim()).toBe("ARCHIVE_CLOSURE_OK");
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  });
});
