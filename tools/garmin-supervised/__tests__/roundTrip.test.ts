// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  initSupervisedKeys,
  prepareSupervisedSecrets,
  signSupervisedRegistration,
} from "../operatorCli.mts";
import {
  parseImportSecretPayload,
  verifyWorkerRegistration,
  WORKER_PINNED_ACTIVITY,
  WORKER_PROJECT_NUMBER,
  type WorkerMetadata,
} from "../workerEntry.mts";
import {
  parseDiscoverySecretPayload,
  SUPERVISED_WEB_ORIGIN,
  verifySupervisedRegistration,
  type ObservedRuntimePins,
  type SupervisedRegistrationPayload,
} from "../../../src/lib/garmin/routineSupervisedRegistration.server";
import {
  supervisedTarget,
  type Context,
  type Signed,
} from "../../../src/lib/garmin/routineContracts.server";
import { discoveryPort, importPort } from "../../../src/lib/garmin/routineProvider.server";
import type { GarminTransport } from "../../../src/lib/garmin/client";

function makeFakeGarminJwt(garminGuid: string, expEpochSec: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: "fake-garmin-sub",
      garmin_guid: garminGuid,
      exp: expEpochSec,
    }),
  ).toString("base64url");
  const sig = Buffer.from("synthetic-test-signature-bytes-0001").toString("base64url");
  return `${header}.${payload}.${sig}`;
}

function makeFakeTokenTransport(jwtText: string): GarminTransport {
  return async () => ({
    status: 200,
    headers: {
      get(name: string) {
        if (name.toLowerCase() === "content-type") return "text/plain; charset=utf-8";
        return null;
      },
    },
    body: Readable.from([Buffer.from(jwtText, "utf8")]),
    close() {
      // no-op in test
    },
  });
}

async function drainChunks(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of chunks) {
    parts.push(Buffer.from(part));
  }
  return Buffer.concat(parts).toString("utf8");
}

describe("GAR-R1-03 Phase 1 round-trip (init-keys -> prepare-secrets -> sign-registration -> Web + Worker + routineProvider)", () => {
  it("accepts signed registration in both Web and Worker loaders and rejects any single altered pin", () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-roundtrip-"));
    try {
      const keyDir = join(baseDir, "keys");
      const outDir = join(baseDir, "secrets");
      const regFile = join(baseDir, "registration.json");

      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      const fakeApiKey = "test-fake-garmin-api-key-roundtrip-001";
      const fakeGuid = "test-fake-garmin-guid-roundtrip-001";
      const accountLineage = "garmin-owner-r1-supervised";
      const bindingRevision = "bind-20261219-v1";
      const claimKeyVersion = "claim-v1";

      const prepared = prepareSupervisedSecrets({
        keyDir,
        outDir,
        accountLineage,
        bindingRevision,
        claimKeyVersion,
        apiKey: fakeApiKey,
        garminGuid: fakeGuid,
        allowTempDir: true,
      });

      const opensAt = Date.parse("2026-12-20T12:00:00Z");
      const now = opensAt + 10_000;
      const webSha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
      const ociDigest = "sha256:" + "4".repeat(64);
      const revision = "r1-supervised-p5-v1";
      const audience = "https://r1-supervised-725145536328.us-east1.run.app";
      const invokerSubject = "109876543210987654321";

      const signed = signSupervisedRegistration({
        keyDir,
        outFile: regFile,
        ownerUid: "test-owner-uid-001",
        accountLineage,
        bindingRevision,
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
          claimKeyVersion,
          dispatchKey: "1",
        },
        allowTempDir: true,
      });

      const diskEnvelope = JSON.parse(
        readFileSync(signed.outFile, "utf8"),
      ) as Signed<SupervisedRegistrationPayload>;

      const validWebObserved: ObservedRuntimePins = {
        webSha,
        ociDigest,
        revision,
        project: supervisedTarget.project,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        webOrigin: SUPERVISED_WEB_ORIGIN,
      };
      const validWorkerObserved: WorkerMetadata = {
        project: supervisedTarget.project,
        numericProjectId: WORKER_PROJECT_NUMBER,
        region: supervisedTarget.region,
        service: supervisedTarget.service,
        revision,
        runtimePrincipal: supervisedTarget.runtimePrincipal,
        ociDigest,
      };

      const webLoaded = verifySupervisedRegistration(
        diskEnvelope,
        manifest.keysSpki.root,
        validWebObserved,
        now,
      );
      const workerLoaded = verifyWorkerRegistration(
        diskEnvelope,
        manifest.keysSpki.root,
        validWorkerObserved,
        now,
      );

      expect(webLoaded.registrationHash).toBe(signed.registrationHash);
      expect(workerLoaded.registrationHash).toBe(signed.registrationHash);
      expect(webLoaded.policy.accountDigest).toBe(prepared.accountDigest);
      expect(workerLoaded.policy.accountDigest).toBe(prepared.accountDigest);
      expect(webLoaded.release.sourceTree).toBe(webSha);
      expect(workerLoaded.release.ociDigest).toBe(ociDigest);
      expect(workerLoaded.release.revision).toBe(revision);
      expect(workerLoaded.release.audience).toBe(audience);
      expect(workerLoaded.release.subject).toBe(invokerSubject);

      // Different root key must be rejected by BOTH loaders
      const otherRoot = generateKeyPairSync("ed25519")
        .publicKey.export({ format: "der", type: "spki" })
        .toString("base64url");
      expect(() =>
        verifySupervisedRegistration(diskEnvelope, otherRoot, validWebObserved, now),
      ).toThrow("Routine sync held");
      expect(() =>
        verifyWorkerRegistration(diskEnvelope, otherRoot, validWorkerObserved, now),
      ).toThrow("Routine sync held");

      // Changing any single runtime pin on Web must be rejected
      const badWebPins: ObservedRuntimePins[] = [
        { ...validWebObserved, webSha: "f".repeat(40) },
        { ...validWebObserved, ociDigest: "sha256:" + "9".repeat(64) },
        { ...validWebObserved, revision: "r1-supervised-other" },
        { ...validWebObserved, project: "malignant-metro" },
        { ...validWebObserved, region: "us-central1" },
        { ...validWebObserved, service: "r1-other" },
        { ...validWebObserved, runtimePrincipal: "other@tw-r1-qual-jf-261218.iam.gserviceaccount.com" },
        { ...validWebObserved, webOrigin: "https://preview.vercel.app" },
      ];
      for (const badPin of badWebPins) {
        expect(() =>
          verifySupervisedRegistration(diskEnvelope, manifest.keysSpki.root, badPin, now),
        ).toThrow("Routine sync held");
      }

      // Changing any single runtime pin on Worker must be rejected
      const badWorkerPins: WorkerMetadata[] = [
        { ...validWorkerObserved, project: "malignant-metro" },
        { ...validWorkerObserved, numericProjectId: "969397424975" },
        { ...validWorkerObserved, region: "us-central1" },
        { ...validWorkerObserved, service: "r1-other" },
        { ...validWorkerObserved, revision: "r1-supervised-other" },
        { ...validWorkerObserved, runtimePrincipal: "other@tw-r1-qual-jf-261218.iam.gserviceaccount.com" },
        { ...validWorkerObserved, ociDigest: "sha256:" + "9".repeat(64) },
      ];
      for (const badPin of badWorkerPins) {
        expect(() =>
          verifyWorkerRegistration(diskEnvelope, manifest.keysSpki.root, badPin, now),
        ).toThrow("Routine sync held");
      }

      // Tampering with any single signed field inside the envelope must be rejected by BOTH loaders
      const mutateEnvelope = (mutator: (copy: Signed<SupervisedRegistrationPayload>) => void) => {
        const copy = structuredClone(diskEnvelope);
        mutator(copy);
        return copy;
      };
      const tamperedEnvelopes = [
        mutateEnvelope((c) => {
          (c.payload.policy as { accountDigest: string }).accountDigest = "0".repeat(64);
        }),
        mutateEnvelope((c) => {
          (c.payload.deployment.payload as { audience: string }).audience =
            "https://evil-725145536328.us-east1.run.app";
        }),
        mutateEnvelope((c) => {
          (c.payload.deployment.payload as { subject: string }).subject = "999999999999999999999";
        }),
        mutateEnvelope((c) => {
          (c.payload.secretVersions as { garminImport: string }).garminImport = "2";
        }),
        mutateEnvelope((c) => {
          (c.payload.secretVersions as { garminDiscovery: string }).garminDiscovery = "2";
        }),
        mutateEnvelope((c) => {
          (c.payload.activity as { activityId: string }).activityId = "99999999999";
        }),
        mutateEnvelope((c) => {
          (c.payload as { intent: string }).intent = "11111111-1111-4111-8111-111111111111";
        }),
      ];
      for (const tampered of tamperedEnvelopes) {
        expect(() =>
          verifySupervisedRegistration(tampered, manifest.keysSpki.root, validWebObserved, now),
        ).toThrow("Routine sync held");
        expect(() =>
          verifyWorkerRegistration(tampered, manifest.keysSpki.root, validWorkerObserved, now),
        ).toThrow("Routine sync held");
      }

      // Clock outside signed window must be rejected by BOTH loaders
      expect(() =>
        verifySupervisedRegistration(diskEnvelope, manifest.keysSpki.root, validWebObserved, opensAt - 1),
      ).toThrow("Routine sync held");
      expect(() =>
        verifyWorkerRegistration(diskEnvelope, manifest.keysSpki.root, validWorkerObserved, opensAt - 1),
      ).toThrow("Routine sync held");
      expect(() =>
        verifySupervisedRegistration(
          diskEnvelope,
          manifest.keysSpki.root,
          validWebObserved,
          webLoaded.policy.endsAt,
        ),
      ).toThrow("Routine sync held");
      expect(() =>
        verifyWorkerRegistration(
          diskEnvelope,
          manifest.keysSpki.root,
          validWorkerObserved,
          workerLoaded.policy.endsAt,
        ),
      ).toThrow("Routine sync held");
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it("proves prepare-secrets accountDigest and credentials pass routineProvider.server.ts discoveryPort and importPort HMAC checks", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-provider-digest-"));
    try {
      const keyDir = join(baseDir, "keys");
      const outDir = join(baseDir, "secrets");
      const regFile = join(baseDir, "registration.json");

      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      const fakeApiKey = "test-fake-garmin-api-key-provider-001";
      const fakeGuid = "fake-guid-1234-5678-9abc-def012345678";
      const accountLineage = "garmin-owner-r1-supervised";
      const bindingRevision = "bind-20261219-v1";
      const claimKeyVersion = "claim-v1";

      const prepared = prepareSupervisedSecrets({
        keyDir,
        outDir,
        accountLineage,
        bindingRevision,
        claimKeyVersion,
        apiKey: fakeApiKey,
        garminGuid: fakeGuid,
        allowTempDir: true,
      });

      const opensAt = Date.parse("2026-12-20T12:00:00Z");
      const now = opensAt + 10_000;
      const expEpochSec = Math.floor((now + 300_000) / 1000);

      const signed = signSupervisedRegistration({
        keyDir,
        outFile: regFile,
        ownerUid: "test-owner-uid-001",
        accountLineage,
        bindingRevision,
        accountDigest: prepared.accountDigest,
        webSha: "b".repeat(40),
        ociDigest: "sha256:" + "5".repeat(64),
        revision: "r1-supervised-p5-v1",
        audience: "https://r1-supervised-725145536328.us-east1.run.app",
        invokerSubject: "109876543210987654321",
        opensAtMs: opensAt,
        secretVersions: {
          garminImport: "1",
          garminDiscovery: "1",
          claimHmac: "1",
          claimKeyVersion,
          dispatchKey: "1",
        },
        allowTempDir: true,
      });

      const webReg = verifySupervisedRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        { webSha: "b".repeat(40), revision: "r1-supervised-p5-v1" },
        now,
      );
      const workerReg = verifyWorkerRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        {
          project: supervisedTarget.project,
          numericProjectId: WORKER_PROJECT_NUMBER,
          region: supervisedTarget.region,
          service: supervisedTarget.service,
          revision: "r1-supervised-p5-v1",
          runtimePrincipal: supervisedTarget.runtimePrincipal,
        },
        now,
      );

      const discoveryBytes = readFileSync(join(outDir, "gar-r1-garmin-discovery.json"));
      const importBytes = readFileSync(join(outDir, "gar-r1-garmin-import.json"));

      const parseDiscovery = () =>
        parseDiscoverySecretPayload(Buffer.from(discoveryBytes), {
          accountLineage,
          bindingRevision,
        });
      const parseImport = () =>
        parseImportSecretPayload(Buffer.from(importBytes), {
          accountLineage,
          bindingRevision,
        });

      const makeContext = (reg: typeof webReg | typeof workerReg, accountDigestOverride?: string): Context => ({
        trust: reg.trust,
        policy: accountDigestOverride
          ? Object.freeze({ ...reg.policy, accountDigest: accountDigestOverride })
          : reg.policy,
        store: {
          database: reg.policy.database,
          read: async () => {
            throw Error("unused");
          },
          once: async () => {
            throw Error("unused");
          },
        },
        now: () => now,
        enabled: () => true,
      });

      const signal = new AbortController().signal;
      const matchingJwt = makeFakeGarminJwt(fakeGuid, expEpochSec);

      // 1. Discovery token exchange accepts prepared gar-r1-garmin-discovery + accountDigest
      const disc = discoveryPort(makeContext(webReg), {
        credential: parseDiscovery,
        sendOnce: makeFakeTokenTransport(matchingJwt),
      });
      const discRes = await disc.send({ step: "token" }, signal);
      expect(discRes.status).toBe(200);
      expect(await drainChunks(discRes.chunks)).toBe(matchingJwt);

      // 2. Import token exchange accepts prepared gar-r1-garmin-import + accountDigest
      const imp = importPort(makeContext(workerReg), {
        credential: parseImport,
        sendOnce: makeFakeTokenTransport(matchingJwt),
      });
      const impRes = await imp.send("token", WORKER_PINNED_ACTIVITY.activityId, signal);
      expect(impRes.status).toBe(200);
      expect(await drainChunks(impRes.chunks)).toBe(matchingJwt);

      // 3. Mismatched garmin_guid in JWT is rejected by BOTH discoveryPort and importPort
      const wrongGuidJwt = makeFakeGarminJwt("wrong-garmin-guid-9999", expEpochSec);
      const discBadGuid = discoveryPort(makeContext(webReg), {
        credential: parseDiscovery,
        sendOnce: makeFakeTokenTransport(wrongGuidJwt),
      });
      const discBadRes = await discBadGuid.send({ step: "token" }, signal);
      await expect(drainChunks(discBadRes.chunks)).rejects.toThrow("Routine sync held");

      const impBadGuid = importPort(makeContext(workerReg), {
        credential: parseImport,
        sendOnce: makeFakeTokenTransport(wrongGuidJwt),
      });
      const impBadRes = await impBadGuid.send("token", WORKER_PINNED_ACTIVITY.activityId, signal);
      await expect(drainChunks(impBadRes.chunks)).rejects.toThrow("Routine sync held");

      // 4. Single-character flip in policy.accountDigest is rejected by BOTH
      const flippedDigest =
        (prepared.accountDigest[0] === "a" ? "b" : "a") + prepared.accountDigest.slice(1);
      const discBadDigest = discoveryPort(makeContext(webReg, flippedDigest), {
        credential: parseDiscovery,
        sendOnce: makeFakeTokenTransport(matchingJwt),
      });
      const discBadDigestRes = await discBadDigest.send({ step: "token" }, signal);
      await expect(drainChunks(discBadDigestRes.chunks)).rejects.toThrow("Routine sync held");

      const impBadDigest = importPort(makeContext(workerReg, flippedDigest), {
        credential: parseImport,
        sendOnce: makeFakeTokenTransport(matchingJwt),
      });
      const impBadDigestRes = await impBadDigest.send(
        "token",
        WORKER_PINNED_ACTIVITY.activityId,
        signal,
      );
      await expect(drainChunks(impBadDigestRes.chunks)).rejects.toThrow("Routine sync held");

      // 5. Swapped roles (import cred in discoveryPort, discovery cred in importPort) are rejected
      const discWrongRole = discoveryPort(makeContext(webReg), {
        credential: parseImport,
        sendOnce: makeFakeTokenTransport(matchingJwt),
      });
      await expect(discWrongRole.send({ step: "token" }, signal)).rejects.toThrow(
        "Routine sync held",
      );

      const impWrongRole = importPort(makeContext(workerReg), {
        credential: parseDiscovery,
        sendOnce: makeFakeTokenTransport(matchingJwt),
      });
      await expect(
        impWrongRole.send("token", WORKER_PINNED_ACTIVITY.activityId, signal),
      ).rejects.toThrow("Routine sync held");
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });
});
