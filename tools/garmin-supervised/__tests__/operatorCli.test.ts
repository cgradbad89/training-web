// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALL_KEY_ROLES,
  buildClosedSwitchRecord,
  buildOpenSwitchRecord,
  deriveAccountDigest,
  initSupervisedKeys,
  inspectRecoveryOffline,
  prepareSupervisedSecrets,
  runWithdrawStopped,
  signSupervisedRegistration,
} from "../operatorCli.mts";
import {
  digest,
  supervisedTarget,
  type Ledger,
} from "../../../src/lib/garmin/routineContracts.server";
import {
  evaluateAdmissionSwitch,
  parseDiscoverySecretPayload,
  parseDispatchKeysSecretPayload,
  SUPERVISED_MAX_WINDOW_MS,
  SUPERVISED_PINNED_ACTIVITY,
  SUPERVISED_WINDOW_DEADLINE_MS,
  verifySupervisedRegistration,
} from "../../../src/lib/garmin/routineSupervisedRegistration.server";
import {
  parseClaimHmacSecretPayload,
  parseImportSecretPayload,
  verifyWorkerRegistration,
} from "../workerEntry.mts";
import { seal } from "../../../src/lib/garmin/routineIssuer.server";
import { routineTerminalProofDigest } from "../../../src/lib/garmin/routineTerminalSettlement.server";
import { loadAuthorityKeys } from "../authority.mts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

describe("operatorCli.mts (Mac owner keygen, secret prep, signing, switch, offline recovery)", () => {
  it("generates 9 distinct 0600 Ed25519 keys, refuses overwrite, and prepares verified 0600 secret payloads without printing secrets", () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-operator-test-"));
    try {
      const keyDir = join(baseDir, "keys");
      const outDir = join(baseDir, "secrets");

      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      expect(manifest.keysSpki.root).toHaveLength(59);
      expect(manifest.keySetHash).toMatch(/^[a-f0-9]{64}$/);
      expect(statSync(keyDir).mode & 0o777).toBe(0o700);
      for (const role of ALL_KEY_ROLES) {
        expect(statSync(join(keyDir, `${role}.pkcs8`)).mode & 0o777).toBe(0o600);
      }

      // Refuses overwrite on second call
      expect(() => initSupervisedKeys(keyDir, { allowTempDir: true })).toThrow(
        "refusing to overwrite",
      );

      // Prepare secret payloads with obviously fake test inputs
      const fakeApiKey = "test-fake-garmin-api-key-0001";
      const fakeGuid = "test-guid-0001";
      const prepared = prepareSupervisedSecrets({
        keyDir,
        outDir,
        accountLineage: "test-lineage-0001",
        bindingRevision: "bind-v1",
        claimKeyVersion: "claim-v1",
        apiKey: fakeApiKey,
        garminGuid: fakeGuid,
        allowTempDir: true,
      });
      expect(prepared.accountDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(prepared.files).toHaveLength(5);
      for (const file of prepared.files) {
        expect(statSync(file).mode & 0o777).toBe(0o600);
      }

      // Verify all 4 secret payloads parse cleanly under Web & Worker parsers
      const importBytes = readFileSync(join(outDir, "gar-r1-garmin-import.json"));
      const discoveryBytes = readFileSync(join(outDir, "gar-r1-garmin-discovery.json"));
      const claimHmacBytes = readFileSync(join(outDir, "gar-r1-claim-hmac.json"));
      const dispatchBytes = readFileSync(join(outDir, "gar-r1-dispatch-key.json"));

      const importCred = parseImportSecretPayload(Buffer.from(importBytes), {
        accountLineage: "test-lineage-0001",
        bindingRevision: "bind-v1",
      });
      const discoveryCred = parseDiscoverySecretPayload(Buffer.from(discoveryBytes), {
        accountLineage: "test-lineage-0001",
        bindingRevision: "bind-v1",
      });
      // Shared continuityKey matches derived accountDigest identically to routineProvider.server.ts
      expect(Buffer.from(importCred.continuityKey).equals(Buffer.from(discoveryCred.continuityKey))).toBe(
        true,
      );
      expect(deriveAccountDigest(importCred.continuityKey, fakeGuid)).toBe(prepared.accountDigest);

      const claimHmac = parseClaimHmacSecretPayload(Buffer.from(claimHmacBytes), "claim-v1");
      expect(claimHmac.current).toBe("claim-v1");
      expect(claimHmac.keys.get("claim-v1")?.length).toBe(32);

      // Sign registration and verify dispatch + selection keys match registration public keys
      const opensAt = Date.parse("2026-12-20T12:00:00Z");
      const signed = signSupervisedRegistration({
        keyDir,
        outFile: join(baseDir, "registration.json"),
        ownerUid: "test-owner-0001",
        accountLineage: "test-lineage-0001",
        bindingRevision: "bind-v1",
        accountDigest: prepared.accountDigest,
        webSha: "1".repeat(40),
        ociDigest: "sha256:" + "2".repeat(64),
        revision: "r1-supervised-00001-abc",
        audience: "https://r1-supervised-725145536328.us-east1.run.app",
        invokerSubject: "109876543210987654321",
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

      const webReg = verifySupervisedRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        { webSha: "1".repeat(40), ociDigest: "sha256:" + "2".repeat(64), revision: "r1-supervised-00001-abc" },
        opensAt + 1_000,
      );
      const workerReg = verifyWorkerRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        {
          project: supervisedTarget.project,
          numericProjectId: "725145536328",
          region: supervisedTarget.region,
          service: supervisedTarget.service,
          revision: "r1-supervised-00001-abc",
          runtimePrincipal: supervisedTarget.runtimePrincipal,
          ociDigest: "sha256:" + "2".repeat(64),
        },
        opensAt + 1_000,
      );
      expect(webReg.registrationHash).toBe(workerReg.registrationHash);

      const parsedWebKeys = parseDispatchKeysSecretPayload(Buffer.from(dispatchBytes), {
        dispatchPublic: webReg.keys.dispatch,
        selectionPublic: webReg.keys.selection,
      });
      expect(parsedWebKeys.dispatchKey.type).toBe("private");
      expect(parsedWebKeys.selectionKey.type).toBe("private");

      // Account digest summary file contains zero secrets
      const digestText = readFileSync(join(outDir, "account-digest.json"), "utf8");
      expect(digestText).not.toContain(fakeApiKey);
      expect(digestText).not.toContain(fakeGuid);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });

  it("refuses secrets passed on argv under Node 22 CLI execution", () => {
    const res = spawnSync(
      process.execPath,
      [
        "--experimental-transform-types",
        "--disable-warning=ExperimentalWarning",
        "--import",
        "./tools/garmin-hosted/bootstrap.mjs",
        "./tools/garmin-supervised/operatorCli.mts",
        "prepare-secrets",
        "--api-key",
        "forbidden-argv-secret",
      ],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("never be passed on argv");
    expect(res.stdout).not.toContain("forbidden-argv-secret");
  });

  it("validates open-switch / close-switch windows and runs offline recovery + exact stopped withdrawal", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-recovery-test-"));
    try {
      const keyDir = join(baseDir, "keys");
      const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
      const opensAt = Date.parse("2026-12-19T14:25:00Z");
      const endsAt = opensAt + SUPERVISED_MAX_WINDOW_MS;
      const signed = signSupervisedRegistration({
        keyDir,
        outFile: join(baseDir, "registration.json"),
        ownerUid: "test-owner-0001",
        accountLineage: "test-lineage-0001",
        bindingRevision: "bind-v1",
        accountDigest: "a".repeat(64),
        webSha: "1".repeat(40),
        ociDigest: "sha256:" + "2".repeat(64),
        revision: "r1-supervised-00001-abc",
        audience: "https://r1-supervised-725145536328.us-east1.run.app",
        invokerSubject: "109876543210987654321",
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
      const registration = verifySupervisedRegistration(
        signed.envelope,
        manifest.keysSpki.root,
        {},
        opensAt + 1_000,
      );

      // Open switch validates window and increments generation
      const opened = buildOpenSwitchRecord({
        registration,
        opensAtMs: opensAt,
        endsAtMs: endsAt,
        previousGeneration: 0,
        nowMs: opensAt - 1_000,
      });
      expect(opened.state).toBe("open");
      expect(opened.generation).toBe(1);
      expect(
        evaluateAdmissionSwitch(opened, opensAt + 10_000, {
          targetDatabase: supervisedTarget.database,
          expectedRegistrationHash: registration.registrationHash,
          policyWindow: { opensAt, endsAt },
          debited: false,
        }).admitOpen,
      ).toBe(true);

      // Reject >45 min or past deadline
      expect(() =>
        buildOpenSwitchRecord({
          registration,
          opensAtMs: opensAt,
          endsAtMs: endsAt + 1,
          previousGeneration: 1,
          nowMs: opensAt,
        }),
      ).toThrow("Refused to open switch");
      expect(() =>
        buildOpenSwitchRecord({
          registration,
          opensAtMs: SUPERVISED_WINDOW_DEADLINE_MS - 1_000,
          endsAtMs: SUPERVISED_WINDOW_DEADLINE_MS + 1,
          previousGeneration: 1,
          nowMs: opensAt,
        }),
      ).toThrow("Refused to open switch");

      // Close switch increments generation and closes immediately
      const closed = buildClosedSwitchRecord({ previous: opened, nowMs: opensAt + 60_000 });
      expect(closed.state).toBe("closed");
      expect(closed.generation).toBe(2);

      // Offline recovery inspector: no-command post-expiry
      const emptyLedger = {
        policyHash: digest(registration.policy),
        version: 1,
        fence: 0,
        active: null,
        unreserved: null,
        latest: null,
        current: null,
        lastMs: opensAt,
        paused: true,
        held: false,
        barrier: false,
        epochs: {},
        days: {},
        intents: {},
        searches: {},
        commands: {},
        claims: {},
        heads: {},
        tombstones: [],
        aliases: {},
        mappings: {},
        reverse: {},
      } as unknown as Ledger;
      expect(
        await inspectRecoveryOffline({
          registration,
          snapshot: emptyLedger,
          now: () => endsAt + 60_000,
        }),
      ).toEqual({ state: "no-command" });

      // Offline recovery inspector + exact withdrawStopped for a settled head post-expiry
      const authKeys = loadAuthorityKeys(keyDir, registration, { allowTempDir: true });
      const commandKey = "f".repeat(64);
      const claimKey = "4".repeat(64);
      const searchRef = "q".repeat(43);
      const workoutId = randomUUID();
      const canonicalKey = "1".repeat(64);
      const detailGeneration = "gen-12345";
      const acceptedAt = opensAt + 1_000;
      const cutoff = opensAt + 31_000;
      const ticket = {
        ownerUid: "test-owner-0001",
        requestId: randomUUID(),
        dispatchId: randomUUID(),
        activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
        workoutStartMs: SUPERVISED_PINNED_ACTIVITY.startMs,
        epoch: registration.policy.epoch,
        day: "2026-12-19",
        epochKey: "a".repeat(64),
        dayKey: "b".repeat(64),
        ownerKey: "c".repeat(64),
        commandKey,
        claimKey,
        acceptedAt,
        cutoff,
        fence: 1,
        maxRequests: 4 as const,
        maxBytes: 8_388_608 as const,
      };
      const dispatched = { v: "fake-dispatched" };
      const exactEv = { v: "fake-exact" };
      const compactProof = {
        bucket: supervisedTarget.bucket,
        key: supervisedTarget.prefix + "private-import/" + "6".repeat(64),
        generation: "999",
        sha256: "a".repeat(64),
        finalizedNs: "2026-12-19T14:25:05.000000000Z",
        size: 200,
      };
      const acceptanceRevision = "2026-12-19T14:25:06.000000000Z";
      const pubRevision = "2026-12-19T14:25:08.000000000Z";
      const completionRevision = "2026-12-19T14:25:09.000000000Z";
      const publication = {
        v: "r1-publication-1",
        commandHash: digest(dispatched),
        ticketHash: "3".repeat(64),
        claimKey,
        directClaim: "5".repeat(64),
        binding: "6".repeat(64),
        canonicalKey,
        workoutId,
        fence: 1,
        pendingDigest: "7".repeat(64),
        policyHash: digest(registration.policy),
        epoch: registration.policy.epoch,
        startMs: SUPERVISED_PINNED_ACTIVITY.startMs,
        endMs: SUPERVISED_PINNED_ACTIVITY.endMs,
        evidenceHash: digest(exactEv),
        meterSeal: "9".repeat(64),
        compact: compactProof,
        manifestHash: "b".repeat(64),
        detailGeneration,
        acceptanceRevision,
        headRevision: 1,
        authorizedMs: opensAt + 7_000,
        target: registration.policy.target,
        terminal: {
          state: "accepted" as const,
          executionTarget: registration.policy.target,
          epoch: registration.policy.epoch,
          commandKey,
          claimKey,
          fence: 1,
          acceptedAt: opensAt + 7_000,
          pendingDigest: "7".repeat(64),
          objectWitnessDigest: "c".repeat(64),
        },
      };
      const receipt = seal(
        "witness",
        {
          publication,
          revision: pubRevision,
          terminalDigest: routineTerminalProofDigest(publication.terminal, pubRevision),
        },
        authKeys.witness,
      );
      const settledLedger = {
        ...emptyLedger,
        version: 5,
        fence: 1,
        latest: searchRef,
        lastMs: opensAt + 10_000,
        searches: { [searchRef]: { ref: searchRef, key: commandKey } },
        claims: { [claimKey]: ticket },
        mappings: {
          [canonicalKey]: {
            canonicalKey,
            workoutId,
            kind: "direct",
            activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
            scope: {
              uid: "test-owner-0001",
              accountKey: "test-lineage-0001",
              namespace: "garmin-personal-workouts-v1",
            },
          },
        },
        reverse: { [workoutId]: canonicalKey },
        commands: {
          [commandKey]: {
            ref: searchRef,
            ticket,
            workoutId,
            dispatched,
            exact: exactEv,
            meterSeal: "9".repeat(64),
            proofs: [compactProof],
            accepted: acceptanceRevision,
            revision: pubRevision,
            completionRevision,
            published: true,
            publication,
            receipt,
          },
        },
        heads: { [workoutId]: commandKey },
      } as unknown as Ledger;

      const inspected = await inspectRecoveryOffline({
        registration,
        snapshot: settledLedger,
        now: () => endsAt + 60_000,
      });
      expect(inspected).toEqual({
        state: "settled",
        exact: { workoutId, claim: canonicalKey, revision: 1, generation: detailGeneration },
      });

      // Exact stopped withdrawal succeeds on matching tuple and refuses mismatched generation
      let currentLedger = structuredClone(settledLedger);
      const memoryStore = {
        database: supervisedTarget.database,
        read: async () => structuredClone(currentLedger),
        once: async <T,>(guard: () => unknown, apply: (s: Ledger) => T) => {
          guard();
          const draft = structuredClone(currentLedger);
          const out = apply(draft);
          currentLedger = draft;
          return out;
        },
      };
      const stoppedAt = endsAt + 10_000;
      await expect(
        runWithdrawStopped({
          keyDir,
          registration,
          store: memoryStore,
          exact: { workoutId, claim: canonicalKey, revision: 1, generation: "wrong-gen" },
          ledgerVersion: 5,
          stoppedAtMs: stoppedAt,
          now: () => stoppedAt + 1_000,
          allowTempDir: true,
        }),
      ).rejects.toThrow("Routine sync held");

      await runWithdrawStopped({
        keyDir,
        registration,
        store: memoryStore,
        exact: { workoutId, claim: canonicalKey, revision: 1, generation: detailGeneration },
        ledgerVersion: 5,
        stoppedAtMs: stoppedAt,
        now: () => stoppedAt + 1_000,
        allowTempDir: true,
      });
      expect(currentLedger.version).toBe(6);
      expect(currentLedger.commands[commandKey].withdrawn).toBeDefined();

      // Verify operatorCli.mts runs directly on Node 22 via subprocess for offline inspect-recovery
      const snapPath = join(baseDir, "snapshot.json");
      const { writeFileSync } = await import("node:fs");
      writeFileSync(snapPath, JSON.stringify(settledLedger), { mode: 0o600 });
      const cliOut = execFileSync(
        process.execPath,
        [
          "--experimental-transform-types",
          "--disable-warning=ExperimentalWarning",
          "--import",
          "./tools/garmin-hosted/bootstrap.mjs",
          "./tools/garmin-supervised/operatorCli.mts",
          "inspect-recovery",
          "--registration",
          join(baseDir, "registration.json"),
          "--snapshot",
          snapPath,
        ],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      const parsedOut = JSON.parse(cliOut);
      expect(parsedOut.ok).toBe(true);
      expect(parsedOut.mode).toBe("offline");
      expect(parsedOut.result.state).toBe("settled");
      expect(parsedOut.result.exact.workoutId).toBe(workoutId);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });
});
