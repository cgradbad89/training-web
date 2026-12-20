// @vitest-environment node
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  digest,
  supervisedTarget,
  type Context,
  type Policy,
  type Release,
  type Signed,
} from "../../../src/lib/garmin/routineContracts.server";
import {
  keySetHash,
  policyRoot,
  verifyDeployment,
  type Keys,
} from "../../../src/lib/garmin/routineDeployment.server";
import { seal } from "../../../src/lib/garmin/routineIssuer.server";
import { firstRoutineManualLimits } from "../../../src/lib/garmin/routineManualAdmission.server";
import {
  evaluateAdmissionSwitch,
  SUPERVISED_PINNED_ACTIVITY,
  SUPERVISED_WEB_ORIGIN,
  verifySupervisedRegistration,
  type ObservedRuntimePins,
  type SupervisedRegistrationPayload,
} from "../../../src/lib/garmin/routineSupervisedRegistration.server";
import { isAllowedWorkoutTargetDatabase } from "../../../src/services/workoutTarget.server";
import { routineFirestore } from "../../garmin-private-worker/routineFirestore.mts";
import { routineObjects } from "../../garmin-private-worker/routineTransport.mts";
import {
  initSupervisedKeys,
  prepareSupervisedSecrets,
  signSupervisedRegistration,
} from "../operatorCli.mts";
import {
  evaluateWorkerAdmissionSwitch,
  verifyWorkerRegistration,
  WORKER_PROJECT_NUMBER,
  type WorkerMetadata,
} from "../workerEntry.mts";

const NEW_DATABASE = "training-garmin-r1-supervised-b";
const OLD_DATABASE = "training-garmin-r1-supervised";

function makeThrowawayRoleKeys(): { rootPrivate: KeyObject; keys: Keys } {
  const roles = [
    "root",
    "dispatch",
    "coverage",
    "budget",
    "outdoor",
    "witness",
    "selection",
    "recovery",
  ] as const;
  let rootPrivate!: KeyObject;
  const pub: Partial<Keys> = {};
  for (const role of roles) {
    const pair = generateKeyPairSync("ed25519");
    if (role === "root") rootPrivate = pair.privateKey;
    pub[role] = pair.publicKey;
  }
  return { rootPrivate, keys: pub as Keys };
}

function makeSignedDeploymentForDatabase(database: string) {
  const { rootPrivate, keys } = makeThrowawayRoleKeys();
  const opensAt = Date.parse("2026-12-20T18:00:00Z");
  const endsAt = opensAt + 45 * 60_000;
  const now = opensAt + 10_000;
  const revision = "r1-supervised-p5b-v1";
  const policyBase: Policy = {
    ownerUid: "test-owner-db-pin",
    accountLineage: "garmin-owner-r1-supervised",
    epoch: "gar-r1-03-completed-20261219",
    opensAt,
    endsAt,
    grantExpiry: endsAt,
    cutoverMs: SUPERVISED_PINNED_ACTIVITY.startMs,
    limits: Object.freeze({
      ...firstRoutineManualLimits,
      imports: 1,
      requests: firstRoutineManualLimits.requestsPerImport,
      bytes: firstRoutineManualLimits.bytesPerImport,
      epochMs: endsAt - opensAt,
    }),
    accountDigest: "a".repeat(64),
    target: revision,
    bindingRevision: "bind-20261219-v1",
    namespace: "garmin-personal-workouts-v1",
    bucket: supervisedTarget.bucket,
    prefix: supervisedTarget.prefix,
    database,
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
    audience: "https://r1-supervised-juy7vqhm2a-ue.a.run.app",
    issuer: "https://accounts.google.com",
    subject: "108442009028119627851",
    ociDigest: "sha256:" + "3".repeat(64),
    sourceTree: "c".repeat(40),
    configHash: "d".repeat(64),
    policyRoot: policyRoot(policyBase),
    keySetHash: keySetHash(keys),
    storeBindingHash: digest([
      supervisedTarget.project,
      database,
      supervisedTarget.bucket,
      supervisedTarget.prefix,
    ]),
    validFromMs: opensAt,
    expiresMs: endsAt,
  };
  const policy: Policy = Object.freeze({ ...policyBase, deploymentHash: digest(release) });
  const proof = seal("deployment", release, rootPrivate);
  const context: Context = {
    trust: Object.freeze({
      releaseHash: digest(release),
      keysHash: keySetHash(keys),
      webOrigin: SUPERVISED_WEB_ORIGIN,
    }),
    policy,
    store: {
      database,
      read: async () => {
        throw Error("unused");
      },
      once: async () => {
        throw Error("unused");
      },
    },
    now: () => now,
    enabled: () => true,
  };
  return { context, proof, keys, release, policy };
}

describe("GAR-R1-03 database repin to training-garmin-r1-supervised-b", () => {
  it("pins supervisedTarget.database exactly to training-garmin-r1-supervised-b and rejects the old prefix name", () => {
    expect(supervisedTarget.database).toBe(NEW_DATABASE);
    expect(supervisedTarget.database).not.toBe(OLD_DATABASE);
    expect(Object.isFrozen(supervisedTarget)).toBe(true);
    expect(isAllowedWorkoutTargetDatabase(NEW_DATABASE)).toBe(true);
    expect(isAllowedWorkoutTargetDatabase(OLD_DATABASE)).toBe(false);
  });

  it("verifyDeployment accepts training-garmin-r1-supervised-b and rejects training-garmin-r1-supervised", () => {
    const valid = makeSignedDeploymentForDatabase(NEW_DATABASE);
    expect(verifyDeployment(valid.context, valid.proof, valid.keys, valid.release)).toEqual(
      valid.release,
    );

    // Even a fully self-consistent signed deployment targeting the old DB must be rejected.
    const oldDb = makeSignedDeploymentForDatabase(OLD_DATABASE);
    expect(() =>
      verifyDeployment(oldDb.context, oldDb.proof, oldDb.keys, oldDb.release),
    ).toThrow("Routine sync held");

    // Store database mismatch against a valid new-DB deployment must also fail closed.
    const mismatchedStore: Context = {
      ...valid.context,
      store: { ...valid.context.store, database: OLD_DATABASE },
    };
    expect(() =>
      verifyDeployment(mismatchedStore, valid.proof, valid.keys, valid.release),
    ).toThrow("Routine sync held");
  });

  it("routineFirestore accepts training-garmin-r1-supervised-b and rejects training-garmin-r1-supervised", async () => {
    const seenUrls: string[] = [];
    const broker = routineFirestore(
      "owner-db-pin",
      supervisedTarget.project,
      NEW_DATABASE,
      async ({ url }) => {
        seenUrls.push(url);
        return Buffer.from(
          url.endsWith(":beginTransaction") ? '{"transaction":"tx-db-pin"}' : "{}",
        );
      },
    );
    expect(broker.database).toBe(NEW_DATABASE);
    expect(await broker.transact(false, async () => "ok")).toBe("ok");
    expect(seenUrls).toEqual([
      `https://firestore.googleapis.com/v1/projects/${supervisedTarget.project}/databases/${NEW_DATABASE}/documents:beginTransaction`,
      `https://firestore.googleapis.com/v1/projects/${supervisedTarget.project}/databases/${NEW_DATABASE}/documents:rollback`,
    ]);

    const unused = async () => Buffer.from("{}");
    for (const rejectedDb of [
      OLD_DATABASE,
      `${OLD_DATABASE}-`,
      `${NEW_DATABASE}-2`,
      `${NEW_DATABASE}2`,
      "(default)",
    ]) {
      expect(() => routineFirestore("owner-db-pin", supervisedTarget.project, rejectedDb, unused)).toThrow(
        "Routine sync held",
      );
    }
  });

  it("routineObjects accepts training-garmin-r1-supervised-b and rejects training-garmin-r1-supervised", () => {
    const { policy } = makeSignedDeploymentForDatabase(NEW_DATABASE);
    const unused = async () => {
      throw Error("unexpected object call");
    };
    const accepted = routineObjects(policy, unused, unused);
    expect(typeof accepted.reader.metadata).toBe("function");
    expect(typeof accepted.writer.create).toBe("function");

    for (const rejectedDb of [
      OLD_DATABASE,
      `${OLD_DATABASE}-`,
      `${NEW_DATABASE}-2`,
      `${NEW_DATABASE}2`,
    ]) {
      expect(() =>
        routineObjects({ ...policy, database: rejectedDb }, unused, unused),
      ).toThrow("Routine sync held");
    }
  });

  it("signSupervisedRegistration produces a registration accepted by both Web and Worker loaders for the new database", () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-db-pin-"));
    try {
      const keyDir = join(baseDir, "keys");
      const outDir = join(baseDir, "secrets");
      const regFile = join(baseDir, "registration.json");

      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      const prepared = prepareSupervisedSecrets({
        keyDir,
        outDir,
        accountLineage: "garmin-owner-r1-supervised",
        bindingRevision: "bind-20261219-v1",
        claimKeyVersion: "claim-v1",
        apiKey: "test-fake-garmin-api-key-db-pin-001",
        garminGuid: "test-fake-garmin-guid-db-pin-001",
        allowTempDir: true,
      });

      const opensAt = Date.parse("2026-12-20T18:00:00Z");
      const now = opensAt + 10_000;
      const webSha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
      const ociDigest = "sha256:" + "7".repeat(64);
      const revision = "r1-supervised-p5b-v1";
      const audience = "https://r1-supervised-juy7vqhm2a-ue.a.run.app";
      const invokerSubject = "108442009028119627851";

      const signed = signSupervisedRegistration({
        keyDir,
        outFile: regFile,
        ownerUid: "test-owner-db-pin",
        accountLineage: "garmin-owner-r1-supervised",
        bindingRevision: "bind-20261219-v1",
        accountDigest: prepared.accountDigest,
        webSha,
        ociDigest,
        revision,
        audience,
        invokerSubject,
        opensAtMs: opensAt,
        secretVersions: {
          garminImport: "1",
          garminDiscovery: "1",
          claimHmac: "1",
          claimKeyVersion: "claim-v1",
          dispatchKey: "1",
        },
        allowTempDir: true,
      });

      expect(signed.envelope.payload.policy.database).toBe(NEW_DATABASE);

      const webObserved: ObservedRuntimePins = {
        webSha,
        ociDigest,
        revision,
        project: supervisedTarget.project,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        webOrigin: SUPERVISED_WEB_ORIGIN,
      };
      const workerObserved: WorkerMetadata = {
        project: supervisedTarget.project,
        numericProjectId: WORKER_PROJECT_NUMBER,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        revision,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        ociDigest,
      };

      const webLoaded = verifySupervisedRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        webObserved,
        now,
      );
      const workerLoaded = verifyWorkerRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        workerObserved,
        now,
      );

      expect(webLoaded.registrationHash).toBe(signed.registrationHash);
      expect(workerLoaded.registrationHash).toBe(signed.registrationHash);
      expect(webLoaded.policy.database).toBe(NEW_DATABASE);
      expect(workerLoaded.policy.database).toBe(NEW_DATABASE);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it("both Web and Worker loaders reject a registration changed to the old database name (tampered or validly re-signed)", () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-db-pin-reject-"));
    try {
      const keyDir = join(baseDir, "keys");
      const outDir = join(baseDir, "secrets");
      const regFile = join(baseDir, "registration.json");

      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      const prepared = prepareSupervisedSecrets({
        keyDir,
        outDir,
        accountLineage: "garmin-owner-r1-supervised",
        bindingRevision: "bind-20261219-v1",
        claimKeyVersion: "claim-v1",
        apiKey: "test-fake-garmin-api-key-db-pin-002",
        garminGuid: "test-fake-garmin-guid-db-pin-002",
        allowTempDir: true,
      });

      const opensAt = Date.parse("2026-12-20T18:00:00Z");
      const now = opensAt + 10_000;
      const webSha = "b1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
      const ociDigest = "sha256:" + "8".repeat(64);
      const revision = "r1-supervised-p5b-v1";
      const audience = "https://r1-supervised-juy7vqhm2a-ue.a.run.app";
      const invokerSubject = "108442009028119627851";

      const signed = signSupervisedRegistration({
        keyDir,
        outFile: regFile,
        ownerUid: "test-owner-db-pin",
        accountLineage: "garmin-owner-r1-supervised",
        bindingRevision: "bind-20261219-v1",
        accountDigest: prepared.accountDigest,
        webSha,
        ociDigest,
        revision,
        audience,
        invokerSubject,
        opensAtMs: opensAt,
        secretVersions: {
          garminImport: "1",
          garminDiscovery: "1",
          claimHmac: "1",
          claimKeyVersion: "claim-v1",
          dispatchKey: "1",
        },
        allowTempDir: true,
      });

      const webObserved: ObservedRuntimePins = {
        webSha,
        ociDigest,
        revision,
        project: supervisedTarget.project,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        webOrigin: SUPERVISED_WEB_ORIGIN,
      };
      const workerObserved: WorkerMetadata = {
        project: supervisedTarget.project,
        numericProjectId: WORKER_PROJECT_NUMBER,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        revision,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        ociDigest,
      };

      // Case 1: Mutating payload.policy.database to the old name fails both loaders.
      const tampered = structuredClone(signed.envelope);
      (tampered.payload.policy as { database: string }).database = OLD_DATABASE;
      expect(() =>
        verifySupervisedRegistration(tampered, manifest.keysSpki.root, webObserved, now),
      ).toThrow("Routine sync held");
      expect(() =>
        verifyWorkerRegistration(tampered, manifest.keysSpki.root, workerObserved, now),
      ).toThrow("Routine sync held");

      // Case 2: Re-signing the entire registration with the same throwaway root private key
      // for the old database name must STILL fail both loaders on the database pin check.
      const rootPrivateKey = createPrivateKey({
        key: readFileSync(join(keyDir, "root.pkcs8")),
        format: "der",
        type: "pkcs8",
      });
      const oldPolicyBase: Policy = {
        ...signed.envelope.payload.policy,
        database: OLD_DATABASE,
        deploymentHash: "",
      };
      const oldRelease: Release = {
        ...signed.envelope.payload.deployment.payload,
        policyRoot: policyRoot(oldPolicyBase),
        storeBindingHash: digest([
          supervisedTarget.project,
          OLD_DATABASE,
          supervisedTarget.bucket,
          supervisedTarget.prefix,
        ]),
      };
      const oldPolicy: Policy = { ...oldPolicyBase, deploymentHash: digest(oldRelease) };
      const oldDeployment = seal("deployment", oldRelease, rootPrivateKey);
      const oldPayload: SupervisedRegistrationPayload = {
        ...signed.envelope.payload,
        deployment: oldDeployment,
        policy: oldPolicy,
      };
      const reSignedOldDb: Signed<SupervisedRegistrationPayload> = seal(
        "supervised-registration",
        oldPayload,
        rootPrivateKey,
      );

      expect(() =>
        verifySupervisedRegistration(reSignedOldDb, manifest.keysSpki.root, webObserved, now),
      ).toThrow("Routine sync held");
      expect(() =>
        verifyWorkerRegistration(reSignedOldDb, manifest.keysSpki.root, workerObserved, now),
      ).toThrow("Routine sync held");
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it("Web and Worker admission switch evaluators accept the new database and reject the old database", () => {
    const opensAt = Date.parse("2026-12-20T18:00:00Z");
    const endsAt = opensAt + 45 * 60_000;
    const now = opensAt + 5_000;
    const registrationHash = "e".repeat(64);
    const policyWindow = { opensAt, endsAt };
    const newRecord = {
      v: 1,
      state: "open",
      database: NEW_DATABASE,
      activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
      opensAt,
      endsAt,
      generation: 1,
      registrationHash,
      updatedAt: opensAt,
    };

    const webOk = evaluateAdmissionSwitch(newRecord, now, {
      targetDatabase: NEW_DATABASE,
      expectedRegistrationHash: registrationHash,
      policyWindow,
      debited: false,
    });
    const workerOk = evaluateWorkerAdmissionSwitch(newRecord, now, {
      targetDatabase: NEW_DATABASE,
      expectedRegistrationHash: registrationHash,
      policyWindow,
      debited: false,
    });
    expect(webOk.open).toBe(true);
    expect(webOk.admitOpen).toBe(true);
    expect(workerOk.open).toBe(true);
    expect(workerOk.admitOpen).toBe(true);

    // Reject old database in record payload
    const oldRecord = { ...newRecord, database: OLD_DATABASE };
    expect(
      evaluateAdmissionSwitch(oldRecord, now, {
        targetDatabase: NEW_DATABASE,
        expectedRegistrationHash: registrationHash,
        policyWindow,
        debited: false,
      }),
    ).toMatchObject({ open: false, admitOpen: false, reason: "wrong-database" });
    expect(
      evaluateWorkerAdmissionSwitch(oldRecord, now, {
        targetDatabase: NEW_DATABASE,
        expectedRegistrationHash: registrationHash,
        policyWindow,
        debited: false,
      }),
    ).toMatchObject({ open: false, admitOpen: false, reason: "wrong-database" });

    // Reject old database as targetDatabase option
    expect(
      evaluateAdmissionSwitch(newRecord, now, {
        targetDatabase: OLD_DATABASE,
        expectedRegistrationHash: registrationHash,
        policyWindow,
        debited: false,
      }),
    ).toMatchObject({ open: false, admitOpen: false, reason: "wrong-database" });
    expect(
      evaluateWorkerAdmissionSwitch(newRecord, now, {
        targetDatabase: OLD_DATABASE,
        expectedRegistrationHash: registrationHash,
        policyWindow,
        debited: false,
      }),
    ).toMatchObject({ open: false, admitOpen: false, reason: "wrong-database" });
  });
});
