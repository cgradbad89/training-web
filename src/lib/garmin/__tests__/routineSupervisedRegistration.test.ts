// @vitest-environment node
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSupervisedWebRuntime,
  crc32c,
  createSupervisedMailboxClients,
  createSupervisedOidcTokens,
  createSupervisedSendOnce,
  createSupervisedTargetBinding,
  decodeEd25519Spki,
  evaluateAdmissionSwitch,
  parseDiscoverySecretPayload,
  parseDispatchKeysSecretPayload,
  readSupervisedLedgerDebitState,
  readSupervisedLedgerDebitStateOrFailClosed,
  readSupervisedWebSecretVersion,
  resolveSupervisedMileage,
  resolveSupervisedRoutine,
  resolveSupervisedWeb,
  SUPERVISED_MAX_WINDOW_MS,
  SUPERVISED_PINNED_ACTIVITY,
  SUPERVISED_ROOT_PUBLIC_KEY_SPKI,
  SUPERVISED_VERCEL_AUDIENCE,
  SUPERVISED_VERCEL_ISSUER,
  SUPERVISED_VERCEL_PROJECT_ID,
  SUPERVISED_VERCEL_TEAM_ID,
  SUPERVISED_WEB_ORIGIN,
  SUPERVISED_WEB_PRINCIPAL,
  SUPERVISED_WIF_PROVIDER,
  SUPERVISED_WINDOW_DEADLINE_MS,
  supervisedFlagsFromSwitch,
  validateAdmissionSwitchOpenInput,
  verifySupervisedRegistration,
  type AdmissionSwitchRecord,
  type SupervisedRegistrationPayload,
  type WriterExclusionProof,
} from "../routineSupervisedRegistration.server";
import { digest, supervisedTarget, type Policy, type Release } from "../routineContracts.server";
import { keySetHash, policyRoot, type Keys } from "../routineDeployment.server";
import { seal } from "../routineIssuer.server";
import { routineRoute } from "../routineRuntime.server";
import { controlWatch } from "../routineFreshness.server";
import { ownerRoot, routineStore } from "../routineStore.server";
import { consumeRevisions } from "@/services/routineFreshness";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { routineFirestore } from "../../../../tools/garmin-private-worker/routineFirestore.mts";
import { maxDuration as freshnessMaxDuration } from "@/app/api/garmin/workouts/manual/freshness/route";
import { completedRun } from "../../../../tools/garmin-supervised/binding.mts";
import { SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI } from "../../../../tools/garmin-supervised/workerEntry.mts";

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

function makeFakeJwt(payload: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${head}.${body}.fake-signature-segment`;
}

function makeThrowOnWriteLegacyDb(
  docs: readonly { id: string; startMs: number; endMs: number }[] = [],
  readTimeMs = Date.parse("2026-12-20T12:10:00Z"),
) {
  const forbidden = () => {
    throw Error("Write forbidden on malignant-metro");
  };
  return {
    projectId: "malignant-metro",
    databaseId: "(default)",
    doc: () => ({ set: forbidden, update: forbidden, create: forbidden, delete: forbidden }),
    batch: forbidden,
    bulkWriter: forbidden,
    recursiveDelete: forbidden,
    runTransaction: forbidden,
    collection(path: string) {
      expect(path).toBe("users/test-owner-0001/healthWorkouts");
      return {
        add: forbidden,
        select(...fields: string[]) {
          expect(fields).toEqual(["startDate", "endDate"]);
          return {
            limit(n: number) {
              expect(n).toBe(3201);
              return {
                async get() {
                  return {
                    readTime: { seconds: Math.floor(readTimeMs / 1000), nanoseconds: 0 },
                    docs: docs.map((d) => ({
                      id: d.id,
                      get: (k: string) => {
                        const ms = k === "startDate" ? d.startMs : d.endMs;
                        return {
                          seconds: Math.floor(ms / 1000),
                          nanoseconds: (ms % 1000) * 1_000_000,
                        };
                      },
                    })),
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function buildTestFixture(overrides?: {
  opensAt?: number;
  webSha?: string;
  ociDigest?: string;
  revision?: string;
  audience?: string;
}) {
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

  const opensAt = overrides?.opensAt ?? Date.parse("2026-12-20T12:00:00Z");
  const webSha = overrides?.webSha ?? "1".repeat(40);
  const ociDigest = overrides?.ociDigest ?? "sha256:" + "2".repeat(64);
  const revision = overrides?.revision ?? "r1-supervised-v1";
  const audience = overrides?.audience ?? "https://r1-supervised-725145536328.us-east1.run.app";
  const intent = randomUUID();
  const continuityKey = Buffer.alloc(32, 0x42);
  const accountDigest = createHmac("sha256", continuityKey)
    .update(JSON.stringify("test-guid-0001"))
    .digest("hex");

  const target = completedRun(
    {
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      start: SUPERVISED_PINNED_ACTIVITY.startMs,
      end: SUPERVISED_PINNED_ACTIVITY.endMs,
      opensAt,
      ownerUid: "test-owner-0001",
      accountLineage: "test-lineage-0001",
    },
    evidencePair.publicKey,
  );

  const policy: Policy = {
    ownerUid: "test-owner-0001",
    accountLineage: "test-lineage-0001",
    epoch: target.windowPin.epoch,
    opensAt: target.windowPin.opensAt,
    endsAt: target.windowPin.endsAt,
    grantExpiry: target.windowPin.endsAt,
    cutoverMs: target.windowPin.cutoverMs,
    limits: target.limits,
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
    configHash: digest([target.windowPin, intent]),
    policyRoot: policyRoot(policy),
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
  policy.deploymentHash = digest(release);

  const deployment = seal("deployment", release, keyPairs.root.privateKey);
  const payload: SupervisedRegistrationPayload = {
    v: "r1-supervised-registration-1",
    deployment,
    policy,
    keysSpki,
    evidenceKeySpki,
    activity: {
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      start: SUPERVISED_PINNED_ACTIVITY.startMs,
      end: SUPERVISED_PINNED_ACTIVITY.endMs,
    },
    intent,
    webOrigin: SUPERVISED_WEB_ORIGIN,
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

  const openSwitch: AdmissionSwitchRecord = {
    v: 1,
    state: "open",
    database: supervisedTarget.database,
    activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
    opensAt: target.windowPin.opensAt,
    endsAt: target.windowPin.endsAt,
    generation: 1,
    registrationHash,
    updatedAt: target.windowPin.opensAt - 1000,
  };

  return {
    keyPairs,
    evidencePair,
    keys,
    keysSpki,
    rootSpki: keysSpki.root,
    policy,
    release,
    deployment,
    envelope,
    registrationHash,
    openSwitch,
    opensAt: target.windowPin.opensAt,
    endsAt: target.windowPin.endsAt,
    continuityKey,
    target,
    intent,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("admission switch (r1Control/admission)", () => {
  it("opens only when valid, active, pinned to activity 25443734995 and supervised DB", () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 60_000;
    const result = evaluateAdmissionSwitch(fx.openSwitch, now, {
      targetDatabase: supervisedTarget.database,
      expectedRegistrationHash: fx.registrationHash,
      policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
      debited: false,
    });
    expect(result.open).toBe(true);
    expect(result.readOpen).toBe(true);
    expect(result.admitOpen).toBe(true);
    expect(result.reason).toBe("open");
    expect(supervisedFlagsFromSwitch(result)).toEqual({
      GARMIN_R1_WEB: true,
      GARMIN_R1_READ: true,
      GARMIN_R1_DISPATCH: true,
      GARMIN_R1_PUBLISH: true,
      GARMIN_R1_WORKER: true,
      GARMIN_GUARDED_WORKOUT_WRITES: true,
    });
  });

  it("fails closed on missing, unreadable, malformed, closed, not-yet-open, expired, wrong activity, wrong DB, and hash mismatch", () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 60_000;
    const opts = {
      targetDatabase: supervisedTarget.database,
      expectedRegistrationHash: fx.registrationHash,
      policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
      debited: false,
    };

    const cases: Array<[string, unknown, number, typeof opts, string]> = [
      ["missing undefined", undefined, now, opts, "missing"],
      ["missing null", null, now, opts, "missing"],
      ["unreadable Error object", new Error("network"), now, opts, "malformed"],
      ["primitive string", "open", now, opts, "malformed"],
      ["extra property", { ...fx.openSwitch, extra: true }, now, opts, "malformed"],
      ["wrong version", { ...fx.openSwitch, v: 2 }, now, opts, "malformed"],
      ["invalid state", { ...fx.openSwitch, state: "pending" }, now, opts, "malformed"],
      ["generation zero", { ...fx.openSwitch, generation: 0 }, now, opts, "malformed"],
      ["explicitly closed", { ...fx.openSwitch, state: "closed" }, now, opts, "closed"],
      ["before opensAt", fx.openSwitch, fx.opensAt - 1, opts, "not-yet-open"],
      ["at exact endsAt", fx.openSwitch, fx.endsAt, opts, "expired"],
      ["past endsAt", fx.openSwitch, fx.endsAt + 10_000, opts, "expired"],
      [
        "different activity",
        { ...fx.openSwitch, activityId: "99999999999" },
        now,
        opts,
        "wrong-activity",
      ],
      [
        "different database in doc",
        { ...fx.openSwitch, database: "training-garmin-private" },
        now,
        opts,
        "wrong-database",
      ],
      [
        "registrationHash mismatch",
        { ...fx.openSwitch, registrationHash: "f".repeat(64) },
        now,
        opts,
        "registration-mismatch",
      ],
      [
        "outside policy window",
        { ...fx.openSwitch, endsAt: fx.endsAt + 1000 },
        now,
        opts,
        "invalid-window",
      ],
    ];

    for (const [label, doc, t, o, expectedReason] of cases) {
      const res = evaluateAdmissionSwitch(doc, t, o);
      expect(res.open, label).toBe(false);
      expect(res.readOpen, label).toBe(false);
      expect(res.admitOpen, label).toBe(false);
      expect(res.reason, label).toBe(expectedReason);
      expect(supervisedFlagsFromSwitch(res), label).toEqual({
        GARMIN_R1_WEB: false,
        GARMIN_R1_READ: false,
        GARMIN_R1_DISPATCH: false,
        GARMIN_R1_PUBLISH: false,
        GARMIN_R1_WORKER: false,
        GARMIN_GUARDED_WORKOUT_WRITES: false,
      });
    }
  });

  it("rejects opening with a window > 45 minutes or ending past 2026-12-21T05:00:00Z", () => {
    const fx = buildTestFixture();
    const policyWindow = { opensAt: fx.opensAt, endsAt: fx.endsAt };
    const over45 = validateAdmissionSwitchOpenInput({
      database: supervisedTarget.database,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      opensAt: fx.opensAt,
      endsAt: fx.opensAt + SUPERVISED_MAX_WINDOW_MS + 1,
      generation: 1,
      registrationHash: fx.registrationHash,
      updatedAt: fx.opensAt,
      policyWindow,
    });
    expect(over45).toEqual({ ok: false, reason: "invalid-window" });

    const pastDeadline = validateAdmissionSwitchOpenInput({
      database: supervisedTarget.database,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      opensAt: SUPERVISED_WINDOW_DEADLINE_MS - 10 * 60_000,
      endsAt: SUPERVISED_WINDOW_DEADLINE_MS + 1,
      generation: 1,
      registrationHash: fx.registrationHash,
      updatedAt: SUPERVISED_WINDOW_DEADLINE_MS - 10 * 60_000,
      policyWindow: {
        opensAt: SUPERVISED_WINDOW_DEADLINE_MS - SUPERVISED_MAX_WINDOW_MS,
        endsAt: SUPERVISED_WINDOW_DEADLINE_MS,
      },
    });
    expect(pastDeadline).toEqual({ ok: false, reason: "past-deadline" });

    const exactBoundary = validateAdmissionSwitchOpenInput({
      database: supervisedTarget.database,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      opensAt: SUPERVISED_WINDOW_DEADLINE_MS - SUPERVISED_MAX_WINDOW_MS,
      endsAt: SUPERVISED_WINDOW_DEADLINE_MS,
      generation: 1,
      registrationHash: fx.registrationHash,
      updatedAt: SUPERVISED_WINDOW_DEADLINE_MS - SUPERVISED_MAX_WINDOW_MS,
      policyWindow: {
        opensAt: SUPERVISED_WINDOW_DEADLINE_MS - SUPERVISED_MAX_WINDOW_MS,
        endsAt: SUPERVISED_WINDOW_DEADLINE_MS,
      },
    });
    expect(exactBoundary.ok).toBe(true);
  });

  it("closes the switch when policyWindow is omitted, malformed, wider than 45 min, or does not contain the switch window", () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 60_000;

    // Omitted policyWindow in validateAdmissionSwitchOpenInput
    const omittedValidate = validateAdmissionSwitchOpenInput({
      database: supervisedTarget.database,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      opensAt: fx.opensAt,
      endsAt: fx.endsAt,
      generation: 1,
      registrationHash: fx.registrationHash,
      updatedAt: fx.opensAt,
      policyWindow: undefined as unknown as { opensAt: number; endsAt: number },
    });
    expect(omittedValidate).toEqual({ ok: false, reason: "outside-policy-window" });

    // Omitted or invalid policyWindow in evaluateAdmissionSwitch
    const badPolicyWindows: Array<[string, unknown]> = [
      ["omitted undefined", undefined],
      ["null", null],
      ["shifted later", { opensAt: fx.opensAt + 60_000, endsAt: fx.endsAt + 60_000 }],
      ["shifted earlier", { opensAt: fx.opensAt - 60_000, endsAt: fx.endsAt - 60_000 }],
      ["wider than 45 min", { opensAt: fx.opensAt, endsAt: fx.opensAt + SUPERVISED_MAX_WINDOW_MS + 1 }],
      ["past deadline", { opensAt: SUPERVISED_WINDOW_DEADLINE_MS - 60_000, endsAt: SUPERVISED_WINDOW_DEADLINE_MS + 1 }],
      ["inverted", { opensAt: fx.endsAt, endsAt: fx.opensAt }],
      ["non-integer", { opensAt: NaN, endsAt: fx.endsAt }],
    ];
    for (const [label, policyWindow] of badPolicyWindows) {
      const res = evaluateAdmissionSwitch(fx.openSwitch, now, {
        targetDatabase: supervisedTarget.database,
        expectedRegistrationHash: fx.registrationHash,
        policyWindow: policyWindow as { opensAt: number; endsAt: number },
        debited: false,
      });
      expect(res.open, label).toBe(false);
      expect(res.readOpen, label).toBe(false);
      expect(res.admitOpen, label).toBe(false);
      expect(res.reason, label).toBe("outside-policy-window");
    }

    // Omitted debited boolean also fails closed at runtime
    const omittedDebited = evaluateAdmissionSwitch(fx.openSwitch, now, {
      targetDatabase: supervisedTarget.database,
      expectedRegistrationHash: fx.registrationHash,
      policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
      debited: undefined as unknown as boolean,
    });
    expect(omittedDebited.open).toBe(false);
    expect(omittedDebited.admitOpen).toBe(false);
    expect(omittedDebited.reason).toBe("malformed");
  });

  it("has zero effect on training-garmin-private, malignant-metro, or any other database ID", () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 60_000;
    for (const otherDb of ["training-garmin-private", "malignant-metro", "(default)", "r1-fixture"]) {
      const res = evaluateAdmissionSwitch(fx.openSwitch, now, {
        targetDatabase: otherDb,
        expectedRegistrationHash: fx.registrationHash,
        policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
        debited: false,
      });
      expect(res.open).toBe(false);
      expect(res.readOpen).toBe(false);
      expect(res.admitOpen).toBe(false);
      expect(res.reason).toBe("wrong-database");
    }
  });

  it("closes admission automatically after debit so a second admit is refused while reads stay open", async () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 60_000;
    const afterDebit = evaluateAdmissionSwitch(fx.openSwitch, now, {
      targetDatabase: supervisedTarget.database,
      expectedRegistrationHash: fx.registrationHash,
      policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
      debited: true,
    });
    expect(afterDebit.open).toBe(true);
    expect(afterDebit.readOpen).toBe(true);
    expect(afterDebit.admitOpen).toBe(false);
    expect(afterDebit.reason).toBe("debited");

    const flags = supervisedFlagsFromSwitch(afterDebit);
    expect(flags.GARMIN_R1_WEB).toBe(true);
    expect(flags.GARMIN_R1_READ).toBe(true);
    expect(flags.GARMIN_R1_DISPATCH).toBe(false);
    expect(flags.GARMIN_R1_PUBLISH).toBe(false);
    expect(flags.GARMIN_R1_WORKER).toBe(false);

    // Build full supervised Web runtime with debited evaluation and verify
    // admission routes (/discover, /select, /manual) return 404 disabled.
    const verified = verifySupervisedRegistration(
      fx.envelope,
      fx.rootSpki,
      { webSha: fx.release.sourceTree },
      now,
    );
    const runtime = buildSupervisedWebRuntime({
      registration: verified,
      evaluation: afterDebit,
      legacyDb: makeThrowOnWriteLegacyDb([], now),
      readManualCurrent: async () => {
        throw Error("unused");
      },
      firestoreAccess: async () => "fake-access-token-0001",
      objectReadAccess: async () => "fake-object-token-0001",
      identityToken: async () => makeFakeJwt({ aud: fx.release.audience }),
      sendOnce: async () => new Response(null, { status: 202 }),
      dispatcherKey: fx.keyPairs.dispatch.privateKey,
      selectionKey: fx.keyPairs.selection.privateKey,
      observeWriterProof: async () =>
        seal(
          "completed-run-writers",
          {
            ownerUid: "test-owner-0001",
            targetHash: fx.target.windowPin.targetHash,
            checkedAt: now,
            expiresAt: now + 25_000,
            sourcesIsolated: true,
            queuesDrained: true,
            writersGuarded: true,
            claimsClear: true,
            revision: "fence-rev-1",
            reconciledThrough: now,
            retirementDigest: "b".repeat(64),
          },
          fx.evidencePair.privateKey,
        ),
      coverage: async () => {
        throw Error("should not be called once debited");
      },
      grants: async () => {
        throw Error("should not be called once debited");
      },
      witness: (async () => {
        throw Error("unused");
      }) as never,
      auth: async () => ({
        verifyIdToken: async () => ({
          uid: "test-owner-0001",
          email: "folstromjohn@gmail.com",
          email_verified: true,
        }),
      }),
      now: () => now,
    });

    const req = (path: string, body: unknown) =>
      new Request(SUPERVISED_WEB_ORIGIN + path, {
        method: "POST",
        headers: {
          origin: SUPERVISED_WEB_ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          authorization: "Bearer fake-owner-firebase-token",
        },
        body: JSON.stringify(body),
      });

    expect(
      (await routineRoute("discover", runtime.registry)(
        req("/api/garmin/workouts/manual/discover", { intent: randomUUID() }),
      )).status,
    ).toBe(404);
    expect(
      (await routineRoute("select", runtime.registry)(
        req("/api/garmin/workouts/manual/select", { choiceRef: "a".repeat(43) }),
      )).status,
    ).toBe(404);
    expect(
      (await routineRoute("manual", runtime.registry)(
        req("/api/garmin/workouts/manual", { selectionRef: "a".repeat(43) }),
      )).status,
    ).toBe(404);

    // Also verify second execute() on an open instance is refused after first attempt
    const openEval = evaluateAdmissionSwitch(fx.openSwitch, now, {
      targetDatabase: supervisedTarget.database,
      expectedRegistrationHash: fx.registrationHash,
      policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
      debited: false,
    });
    const openRuntime = buildSupervisedWebRuntime({
      registration: verified,
      evaluation: openEval,
      legacyDb: makeThrowOnWriteLegacyDb([], now),
      readManualCurrent: async () => {
        throw Error("unused");
      },
      firestoreAccess: async () => {
        throw Error("simulated ledger commit outcome");
      },
      objectReadAccess: async () => "fake-object-token-0001",
      identityToken: async () => makeFakeJwt({ aud: fx.release.audience }),
      sendOnce: async () => new Response(null, { status: 202 }),
      dispatcherKey: fx.keyPairs.dispatch.privateKey,
      selectionKey: fx.keyPairs.selection.privateKey,
      observeWriterProof: async () =>
        seal(
          "completed-run-writers",
          {
            ownerUid: "test-owner-0001",
            targetHash: fx.target.windowPin.targetHash,
            checkedAt: now,
            expiresAt: now + 25_000,
            sourcesIsolated: true,
            queuesDrained: true,
            writersGuarded: true,
            claimsClear: true,
            revision: "fence-rev-1",
            reconciledThrough: now,
            retirementDigest: "b".repeat(64),
          },
          fx.evidencePair.privateKey,
        ),
      coverage: async () => {
        throw Error("unused");
      },
      grants: async () => {
        throw Error("unused");
      },
      witness: (async () => {
        throw Error("unused");
      }) as never,
      now: () => now,
    });
    const fakeSelected = {
      ownerUid: "test-owner-0001",
      accountLineage: "test-lineage-0001",
      epoch: fx.policy.epoch,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      workoutStartMs: SUPERVISED_PINNED_ACTIVITY.startMs,
      requestId: randomUUID(),
      dispatchId: randomUUID(),
      executionTarget: fx.policy.target,
      deadline: now + 30_000,
    };
    await expect(
      openRuntime.registry.execute(fakeSelected, new AbortController().signal),
    ).rejects.toThrow();
    // Admission flags are now automatically false after first execute attempt
    expect(openRuntime.registry.flags().GARMIN_R1_DISPATCH).toBe(false);
    await expect(
      openRuntime.registry.execute(fakeSelected, new AbortController().signal),
    ).rejects.toThrow("Routine sync held");
  });
});

describe("registration loader (verifySupervisedRegistration)", () => {
  it("accepts a valid root-signed registration matching observed SHA, digest, and revision", () => {
    const fx = buildTestFixture();
    const verified = verifySupervisedRegistration(
      fx.envelope,
      fx.rootSpki,
      {
        webSha: fx.release.sourceTree,
        ociDigest: fx.release.ociDigest,
        revision: fx.release.revision,
        project: supervisedTarget.project,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        webOrigin: SUPERVISED_WEB_ORIGIN,
      },
      fx.opensAt + 1000,
    );
    expect(verified.registrationHash).toBe(fx.registrationHash);
    expect(verified.release.sourceTree).toBe(fx.release.sourceTree);
    expect(verified.release.ociDigest).toBe(fx.release.ociDigest);
    expect(verified.release.revision).toBe(fx.release.revision);
  });

  it("rejects bad signature, wrong root key, wrong Web SHA, wrong OCI digest, and wrong revision", () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 1000;
    const otherRoot = generateKeyPairSync("ed25519");

    // 1. Bad outer signature
    expect(() =>
      verifySupervisedRegistration(
        { ...fx.envelope, signature: "A".repeat(86) },
        fx.rootSpki,
        { webSha: fx.release.sourceTree },
        now,
      ),
    ).toThrow("Routine sync held");

    // 2. Signed by different root key
    expect(() =>
      verifySupervisedRegistration(
        fx.envelope,
        spkiBase64Url(otherRoot.publicKey),
        { webSha: fx.release.sourceTree },
        now,
      ),
    ).toThrow("Routine sync held");

    // 3. Wrong Web SHA
    expect(() =>
      verifySupervisedRegistration(
        fx.envelope,
        fx.rootSpki,
        { webSha: "9".repeat(40) },
        now,
      ),
    ).toThrow("Routine sync held");

    // 4. Wrong OCI digest
    expect(() =>
      verifySupervisedRegistration(
        fx.envelope,
        fx.rootSpki,
        { ociDigest: "sha256:" + "9".repeat(64) },
        now,
      ),
    ).toThrow("Routine sync held");

    // 5. Wrong Cloud Run revision
    expect(() =>
      verifySupervisedRegistration(
        fx.envelope,
        fx.rootSpki,
        { revision: "r1-supervised-wrong" },
        now,
      ),
    ).toThrow("Routine sync held");

    // 6. Empty root public key
    expect(() =>
      verifySupervisedRegistration(fx.envelope, "", { webSha: fx.release.sourceTree }, now),
    ).toThrow("Routine sync held");
  });
});

describe("dispatcher, OIDC federation, and Secret Manager helpers", () => {
  it("sendOnce sends exactly once, sets X-Serverless-Authorization AND Authorization, and refuses a second send", async () => {
    const audience = "https://r1-supervised-725145536328.us-east1.run.app";
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const sendOnce = createSupervisedSendOnce(audience, async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(null, { status: 202 });
    });

    const token = makeFakeJwt({ aud: audience, email: supervisedTarget.invokerPrincipal });
    const req = new Request(audience + "/r1/run", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      body: JSON.stringify({ command: "test" }),
    });

    const res = await sendOnce(req);
    expect(res.status).toBe(202);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(audience + "/r1/run");
    expect(calls[0].init?.redirect).toBe("error");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["x-serverless-authorization"]).toBe("Bearer " + token);
    expect(headers.authorization).toBe("Bearer " + token);

    // Second send through the same single-attempt dispatcher is strictly refused
    await expect(
      sendOnce(
        new Request(audience + "/r1/run", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + token },
          body: JSON.stringify({ command: "second" }),
        }),
      ),
    ).rejects.toThrow("Routine sync held");
    expect(calls).toHaveLength(1);
  });

  it("exchanges Vercel production OIDC via STS to mint gar-r1-web access tokens and gar-r1-invoker ID tokens", async () => {
    const nowMs = Date.parse("2026-12-20T12:10:00Z");
    const audience = "https://r1-supervised-725145536328.us-east1.run.app";
    const subject = "109876543210987654321";
    const vercelJwt = makeFakeJwt({
      iss: SUPERVISED_VERCEL_ISSUER,
      aud: SUPERVISED_VERCEL_AUDIENCE,
      owner_id: SUPERVISED_VERCEL_TEAM_ID,
      project_id: SUPERVISED_VERCEL_PROJECT_ID,
      environment: "production",
      exp: Math.floor(nowMs / 1000) + 300,
    });
    const invokerJwt = makeFakeJwt({
      iss: "https://accounts.google.com",
      aud: audience,
      sub: subject,
      email: supervisedTarget.invokerPrincipal,
      email_verified: true,
      exp: Math.floor(nowMs / 1000) + 600,
    });

    const seenUrls: string[] = [];
    const oidc = createSupervisedOidcTokens({
      readOidcToken: () => vercelJwt,
      now: () => nowMs,
      transport: async (input, init) => {
        const url = String(input);
        seenUrls.push(url);
        expect(init?.redirect).toBe("error");
        if (url === "https://sts.googleapis.com/v1/token") {
          expect(String(init?.body)).toContain(encodeURIComponent(SUPERVISED_WIF_PROVIDER));
          return Response.json({
            token_type: "Bearer",
            access_token: "sts-federated-token-0001",
          });
        }
        if (url.includes(encodeURIComponent(SUPERVISED_WEB_PRINCIPAL) + ":generateAccessToken")) {
          return Response.json({
            accessToken: "web-access-token-0001",
            expireTime: new Date(nowMs + 600_000).toISOString(),
          });
        }
        if (
          url.includes(
            encodeURIComponent(supervisedTarget.invokerPrincipal) + ":generateIdToken",
          )
        ) {
          return Response.json({ token: invokerJwt });
        }
        throw Error("Unexpected URL: " + url);
      },
    });

    const webToken = await oidc.webAccessToken(
      ["https://www.googleapis.com/auth/datastore"],
      new AbortController().signal,
    );
    expect(webToken).toBe("web-access-token-0001");

    const idToken = await oidc.invokerIdToken(
      audience,
      subject,
      nowMs + 30_000,
      new AbortController().signal,
    );
    expect(idToken).toBe(invokerJwt);
    expect(seenUrls).toHaveLength(4);
  });

  it("rejects non-production Vercel OIDC claims before contacting STS", async () => {
    const nowMs = Date.parse("2026-12-20T12:10:00Z");
    let called = 0;
    const oidc = createSupervisedOidcTokens({
      readOidcToken: () =>
        makeFakeJwt({
          iss: SUPERVISED_VERCEL_ISSUER,
          aud: SUPERVISED_VERCEL_AUDIENCE,
          owner_id: SUPERVISED_VERCEL_TEAM_ID,
          project_id: SUPERVISED_VERCEL_PROJECT_ID,
          environment: "preview",
          exp: Math.floor(nowMs / 1000) + 300,
        }),
      now: () => nowMs,
      transport: async () => {
        called++;
        return Response.json({});
      },
    });
    await expect(
      oidc.webAccessToken(
        ["https://www.googleapis.com/auth/datastore"],
        new AbortController().signal,
      ),
    ).rejects.toThrow("Routine sync held");
    expect(called).toBe(0);
  });

  it("reads pinned numeric Secret Manager versions with CRC32C validation and rejects latest/bad role", async () => {
    const fx = buildTestFixture();
    const discoveryJson = Buffer.from(
      JSON.stringify({
        v: 1,
        role: "discovery",
        accountLineage: "test-lineage-0001",
        version: "bind-v1",
        apiKey: "test-fake-api-key-0001",
        continuityKeyBase64: fx.continuityKey.toString("base64"),
      }),
    );
    const bytes = await readSupervisedWebSecretVersion(
      "gar-r1-garmin-discovery",
      "1",
      async () => "fake-secret-access-token",
      new AbortController().signal,
      async () =>
        Response.json({
          name: "projects/725145536328/secrets/gar-r1-garmin-discovery/versions/1",
          payload: {
            data: discoveryJson.toString("base64"),
            dataCrc32c: String(crc32c(discoveryJson)),
          },
        }),
    );
    const cred = parseDiscoverySecretPayload(bytes, {
      accountLineage: "test-lineage-0001",
      bindingRevision: "bind-v1",
    });
    expect(cred.role).toBe("discovery");
    expect(cred.apiKey).toBe("test-fake-api-key-0001");
    expect(Buffer.from(cred.continuityKey).equals(fx.continuityKey)).toBe(true);
    // Input buffer was zeroed after parsing
    expect(bytes.every((b) => b === 0)).toBe(true);

    // Reject "latest" version alias
    await expect(
      readSupervisedWebSecretVersion(
        "gar-r1-garmin-discovery",
        "latest",
        async () => "fake-secret-access-token",
        new AbortController().signal,
      ),
    ).rejects.toThrow("Routine sync held");

    // Parse dispatch + selection dual Ed25519 keys
    const keysJson = Buffer.from(
      JSON.stringify({
        v: 1,
        dispatchPkcs8Base64: fx.keyPairs.dispatch.privateKey
          .export({ format: "der", type: "pkcs8" })
          .toString("base64"),
        selectionPkcs8Base64: fx.keyPairs.selection.privateKey
          .export({ format: "der", type: "pkcs8" })
          .toString("base64"),
      }),
    );
    const parsedKeys = parseDispatchKeysSecretPayload(keysJson, {
      dispatchPublic: fx.keys.dispatch,
      selectionPublic: fx.keys.selection,
    });
    expect(parsedKeys.dispatchKey.type).toBe("private");
    expect(parsedKeys.selectionKey.type).toBe("private");
    expect(keysJson.every((b) => b === 0)).toBe(true);
  });

  it("detects debit from ledger epoch, active slot, pending guard, or claim", async () => {
    const emptyRes = await readSupervisedLedgerDebitState(
      "test-owner-0001",
      "gar-r1-03-completed-20261219",
      "test-lineage-0001",
      async () => "fake-firestore-token",
      new AbortController().signal,
      async () => Response.json([{ missing: "a" }, { missing: "b" }, { missing: "c" }, { missing: "d" }]),
    );
    expect(emptyRes).toEqual({ debited: false, activeCommandKey: null });

    const debitedRes = await readSupervisedLedgerDebitState(
      "test-owner-0001",
      "gar-r1-03-completed-20261219",
      "test-lineage-0001",
      async () => "fake-firestore-token",
      new AbortController().signal,
      async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { documents: string[] };
        return Response.json([
          {
            found: {
              name: body.documents[0],
              fields: {
                payload: {
                  stringValue: JSON.stringify({
                    v: 1,
                    data: { imports: 1, requests: 4, bytes: 8388608 },
                  }),
                },
              },
            },
          },
          { missing: body.documents[1] },
          { missing: body.documents[2] },
          { missing: body.documents[3] },
        ]);
      },
    );
    expect(debitedRes.debited).toBe(true);
  });

  it("treats ledger batchGet failures, HTTP errors, and timeouts as debited (admitOpen false)", async () => {
    const fx = buildTestFixture();
    const now = fx.opensAt + 60_000;

    // 1. Network error / rejection
    const onThrow = await readSupervisedLedgerDebitStateOrFailClosed(
      "test-owner-0001",
      "gar-r1-03-completed-20261219",
      "test-lineage-0001",
      async () => "fake-firestore-token",
      new AbortController().signal,
      async () => {
        throw new Error("ECONNRESET");
      },
    );
    expect(onThrow).toEqual({ debited: true, activeCommandKey: null });

    // 2. HTTP 500 error from Firestore batchGet
    const onHttp500 = await readSupervisedLedgerDebitStateOrFailClosed(
      "test-owner-0001",
      "gar-r1-03-completed-20261219",
      "test-lineage-0001",
      async () => "fake-firestore-token",
      new AbortController().signal,
      async () => new Response("internal error", { status: 500 }),
    );
    expect(onHttp500).toEqual({ debited: true, activeCommandKey: null });

    // 3. Timeout on hung Firestore batchGet
    const onTimeout = await readSupervisedLedgerDebitStateOrFailClosed(
      "test-owner-0001",
      "gar-r1-03-completed-20261219",
      "test-lineage-0001",
      async () => "fake-firestore-token",
      new AbortController().signal,
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
      20,
    );
    expect(onTimeout).toEqual({ debited: true, activeCommandKey: null });

    // Feeding any of these fail-closed states into evaluateAdmissionSwitch sets admitOpen: false
    for (const state of [onThrow, onHttp500, onTimeout]) {
      const evaluated = evaluateAdmissionSwitch(fx.openSwitch, now, {
        targetDatabase: supervisedTarget.database,
        expectedRegistrationHash: fx.registrationHash,
        policyWindow: { opensAt: fx.opensAt, endsAt: fx.endsAt },
        debited: state.debited,
      });
      expect(evaluated.admitOpen).toBe(false);
      expect(evaluated.reason).toBe("debited");
      expect(supervisedFlagsFromSwitch(evaluated).GARMIN_R1_DISPATCH).toBe(false);
      expect(supervisedFlagsFromSwitch(evaluated).GARMIN_R1_PUBLISH).toBe(false);
      expect(supervisedFlagsFromSwitch(evaluated).GARMIN_R1_WORKER).toBe(false);
    }
  });
});

describe("supervised freshness with a simulated control listener", () => {
  afterEach(() => { vi.useRealTimers(); });

  async function watch() {
    const fx = buildTestFixture();
    const stop = new AbortController();
    const start = fx.opensAt + 60_000;
    vi.useFakeTimers({ now: start });
    const registration = verifySupervisedRegistration(
      fx.envelope, fx.rootSpki, { webSha: fx.release.sourceTree }, start,
    );
    const { policy } = registration;
    const unused = async (): Promise<never> => { throw Error("Unexpected capability"); };
    const proof = (checkedAt = Date.now(), revision = "initial") =>
      seal<WriterExclusionProof>("completed-run-writers", {
        ownerUid: policy.ownerUid,
        targetHash: fx.target.windowPin.targetHash,
        checkedAt,
        expiresAt: checkedAt + 25_000,
        sourcesIsolated: true,
        queuesDrained: true,
        writersGuarded: true,
        claimsClear: true,
        revision,
        reconciledThrough: checkedAt,
        retirementDigest: "b".repeat(64),
      }, fx.evidencePair.privateKey);
    const readControl = vi.fn(async (): Promise<unknown> => proof());
    const mailbox = createSupervisedMailboxClients({ readControl, writeMailbox: unused });
    const scans = vi.fn((path: string) => makeThrowOnWriteLegacyDb([], Date.now()).collection(path));
    const owner = { uid: policy.ownerUid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true };
    const verifyIdToken = vi.fn(async () => owner);
    const { registry } = buildSupervisedWebRuntime({
      registration,
      evaluation: evaluateAdmissionSwitch(fx.openSwitch, start, {
        targetDatabase: policy.database,
        expectedRegistrationHash: fx.registrationHash,
        policyWindow: { opensAt: policy.opensAt, endsAt: policy.endsAt },
        debited: false,
      }),
      legacyDb: { ...makeThrowOnWriteLegacyDb(), collection: scans },
      observeWriterProof: () => mailbox.observeWriterProof(stop.signal),
      dispatcherKey: fx.keyPairs.dispatch.privateKey,
      selectionKey: fx.keyPairs.selection.privateKey,
      auth: async () => ({ verifyIdToken }),
      readManualCurrent: unused,
      firestoreAccess: unused,
      objectReadAccess: unused,
      identityToken: unused,
      sendOnce: unused,
      coverage: unused,
      grants: unused,
      witness: unused,
    });

    // Exercise the real empty-ledger transaction sequence with an in-memory transport.
    const requests: string[] = [];
    const broker = routineFirestore(policy.ownerUid, supervisedTarget.project, policy.database, async (q) => {
      const method = q.url.split(":").at(-1)!;
      requests.push(method);
      if (method === "beginTransaction") return Buffer.from('{"transaction":"fixture"}');
      if (method === "rollback") return Buffer.from("{}");
      if (method !== "batchGet") throw Error("Unexpected write");
      const { documents } = JSON.parse(q.bytes!.toString());
      return Buffer.from(JSON.stringify(documents.map((missing: string) => ({ missing }))));
    });
    vi.spyOn(registry.context.store, "read").mockImplementation(routineStore(policy, broker).read);

    const detach = vi.fn();
    type Snapshot = { exists: boolean; get?: () => string };
    let notify!: (row: Snapshot) => void;
    let lost!: () => void;
    const db = {
      projectId: supervisedTarget.project,
      databaseId: supervisedTarget.database,
      doc(path: string) {
        expect(path).toBe(ownerRoot(policy.ownerUid) + "/authority/control");
        return {
          onSnapshot(next: typeof notify, error: typeof lost) {
            notify = next;
            lost = error;
            return detach;
          },
        };
      },
    };
    registry.subscribe = controlWatch(registry.context, db as unknown as Parameters<typeof controlWatch>[1]);
    const response = await routineRoute("freshness", registry)(
      new Request(SUPERVISED_WEB_ORIGIN + "/api/garmin/workouts/manual/freshness", {
        method: "POST",
        headers: { origin: SUPERVISED_WEB_ORIGIN, "content-type": "application/json", authorization: "Bearer fixture" },
        body: "{}",
        signal: stop.signal,
      }),
    );
    expect(response.status).toBe(200);
    return { start, response, stop, notify, lost, detach, owner, verifyIdToken, readControl, proof, scans, requests };
  }

  it("leases version zero for missing control, revokes on change and detaches on abort", async () => {
    const w = await watch();
    const reader = w.response.body!.getReader();
    const frame = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value));
    w.notify({ exists: false });
    expect(await frame()).toEqual({ version: 0, until: w.start + 20_000 });
    expect(w.requests).toEqual(Array(3).fill(["beginTransaction", "batchGet", "batchGet", "rollback"]).flat());
    expect(w.scans).toHaveBeenCalledTimes(2);
    expect(w.readControl).toHaveBeenCalledTimes(4);
    w.notify({ exists: true, get: () => JSON.stringify({ data: { version: 1 } }) });
    expect(await frame()).toEqual({ version: -1, until: 0 });
    w.stop.abort();
    expect((await reader.read()).done).toBe(true);
    expect(w.detach).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes without a lease on listener loss or denied owner recheck", async () => {
    for (const reason of ["lost", "denied"]) {
      const w = await watch();
      if (reason === "lost") w.lost();
      else {
        w.verifyIdToken.mockResolvedValueOnce({ ...w.owner, email_verified: false });
        w.notify({ exists: false });
      }
      expect(await w.response.text()).toBe("");
      expect(w.scans).not.toHaveBeenCalled();
      expect(w.detach).toHaveBeenCalledOnce();
    }
  });

  it.each(["missing", "expired", "changed during scan"])("rejects a writer proof that is %s", async (reason) => {
    const w = await watch();
    if (reason === "missing") w.readControl.mockResolvedValueOnce(undefined);
    if (reason === "expired") w.readControl.mockResolvedValueOnce(w.proof(w.start - 25_000));
    if (reason === "changed during scan") {
      w.readControl.mockResolvedValueOnce(w.proof()).mockResolvedValueOnce(w.proof(w.start, "changed"));
    }
    w.notify({ exists: false });
    expect(await w.response.text()).toBe("");
    expect(w.scans).toHaveBeenCalledTimes(reason === "changed during scan" ? 1 : 0);
    expect(w.detach).toHaveBeenCalledOnce();
  });

  it("checks five seconds before reconciliation and again after a stalled proof resolves", async () => {
    for (const phase of ["owner", "proof"]) {
      const w = await watch();
      let resume!: () => void;
      const wait = new Promise<void>((resolve) => { resume = resolve; });
      if (phase === "owner") w.verifyIdToken.mockImplementationOnce(() => wait.then(() => w.owner));
      else w.readControl.mockImplementationOnce(() => wait.then(() => w.proof()));
      w.notify({ exists: false });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(w.verifyIdToken).toHaveBeenCalledTimes(2);
      expect(w.readControl).toHaveBeenCalledTimes(phase === "owner" ? 0 : 1);
      expect(w.detach).not.toHaveBeenCalled();
      resume();
      expect(await w.response.text()).toBe("");
      expect(w.scans).toHaveBeenCalledTimes(phase === "owner" ? 0 : 2);
      expect(w.detach).toHaveBeenCalledOnce();
    }
  });

  it("requests stream renewal at four minutes and removes the watch", async () => {
    const w = await watch();
    const accept = vi.fn();
    const renewal = consumeRevisions(w.response, w.stop.signal, accept);
    w.notify({ exists: false });
    await vi.advanceTimersByTimeAsync(239_999);
    expect(accept).toHaveBeenCalledWith(0, w.start + 20_000);
    expect(w.detach).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await renewal).toBe(true);
    expect(w.detach).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("default disabled baseline & route segment limits", () => {
  it("loads the pinned Ed25519 root key matching worker, rejects a different key, and stays fail-closed disabled 404", async () => {
    expect(SUPERVISED_ROOT_PUBLIC_KEY_SPKI).toHaveLength(59);
    expect(SUPERVISED_ROOT_PUBLIC_KEY_SPKI).toBe(SUPERVISED_WORKER_ROOT_PUBLIC_KEY_SPKI);
    const pinnedKey = decodeEd25519Spki(SUPERVISED_ROOT_PUBLIC_KEY_SPKI);
    expect(pinnedKey.type).toBe("public");
    expect(pinnedKey.asymmetricKeyType).toBe("ed25519");

    // Registration signed by a different throwaway root key MUST be rejected under the pinned key
    const fx = buildTestFixture();
    expect(() =>
      verifySupervisedRegistration(
        fx.envelope,
        SUPERVISED_ROOT_PUBLIC_KEY_SPKI,
        { webSha: "1".repeat(40), ociDigest: "sha256:" + "2".repeat(64), revision: "r1-supervised-v1" },
        fx.opensAt + 1_000,
      ),
    ).toThrow("Routine sync held");

    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "1".repeat(40));

    const signal = new AbortController().signal;
    expect(await resolveSupervisedWeb(signal)).toBeUndefined();
    expect(await resolveSupervisedRoutine(signal)).toBeUndefined();
    expect(
      await resolveSupervisedMileage("test-owner-0001", 0, Number.MAX_SAFE_INTEGER, signal),
    ).toBeUndefined();

    const manualRes = await routineRoute("manual", resolveSupervisedRoutine)(
      new Request(SUPERVISED_WEB_ORIGIN + "/api/garmin/workouts/manual", { method: "POST" }),
    );
    expect(manualRes.status).toBe(404);
    expect(await manualRes.json()).toEqual({ status: "disabled" });

    const statusRes = await routineRoute("status", resolveSupervisedRoutine)(
      new Request(SUPERVISED_WEB_ORIGIN + "/api/garmin/workouts/manual/status", { method: "POST" }),
    );
    expect(statusRes.status).toBe(404);
    expect(await statusRes.json()).toEqual({ state: "disabled" });

    const freshnessRes = await routineRoute("freshness", resolveSupervisedRoutine)(
      new Request(SUPERVISED_WEB_ORIGIN + "/api/garmin/workouts/manual/freshness", { method: "POST" }),
    );
    expect(freshnessRes.status).toBe(404);
  });

  it("exports maxDuration = 300 on the freshness route", () => {
    expect(freshnessMaxDuration).toBe(300);
  });

  it("matches tools/garmin-supervised/binding.mts#completedRun windowPin, limits, and configHash byte-for-byte", () => {
    const fx = buildTestFixture();
    const webTarget = createSupervisedTargetBinding(
      {
        activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
        start: SUPERVISED_PINNED_ACTIVITY.startMs,
        end: SUPERVISED_PINNED_ACTIVITY.endMs,
        opensAt: fx.opensAt,
        ownerUid: "test-owner-0001",
        accountLineage: "test-lineage-0001",
      },
      fx.evidencePair.publicKey,
    );
    expect(webTarget.windowPin).toEqual(fx.target.windowPin);
    expect(webTarget.limits).toEqual(fx.target.limits);
    expect(digest([webTarget.windowPin, fx.intent])).toBe(
      digest([fx.target.windowPin, fx.intent]),
    );
  });
});
