// @vitest-environment node
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSafeKeyDir,
  createSupervisedAuthority,
  loadAuthorityKeys,
  type LegacyReadOnlyDb,
} from "../authority.mts";
import { initSupervisedKeys, signSupervisedRegistration } from "../operatorCli.mts";
import {
  digest,
  supervisedTarget,
  type Context,
  type Ledger,
} from "../../../src/lib/garmin/routineContracts.server";
import { verifyCoverage } from "../../../src/lib/garmin/routineCoverage.server";
import { seal, verifySeal } from "../../../src/lib/garmin/routineIssuer.server";
import {
  SUPERVISED_PINNED_ACTIVITY,
  verifySupervisedRegistration,
} from "../../../src/lib/garmin/routineSupervisedRegistration.server";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

function makeThrowOnWriteLegacyDb(
  docs: readonly { id: string; startMs: number; endMs: number }[],
  now: () => number,
): LegacyReadOnlyDb {
  const forbidden = () => {
    throw Error("Write forbidden on malignant-metro/(default)");
  };
  return {
    projectId: "malignant-metro",
    databaseId: "(default)",
    ...({
      doc: () => ({ set: forbidden, update: forbidden, create: forbidden, delete: forbidden }),
      batch: forbidden,
      bulkWriter: forbidden,
      recursiveDelete: forbidden,
      runTransaction: forbidden,
    } as Record<string, unknown>),
    collection(path: string) {
      expect(path).toBe("users/test-owner-0001/healthWorkouts");
      return {
        ...({ add: forbidden } as Record<string, unknown>),
        select(...fields: string[]) {
          expect(fields).toEqual(["startDate", "endDate"]);
          return {
            limit(n: number) {
              expect(n).toBe(3201);
              return {
                async get() {
                  const t = now();
                  return {
                    readTime: { seconds: Math.floor(t / 1000), nanoseconds: 0 },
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

function makeAuthorityFixture() {
  const baseDir = mkdtempSync(join(tmpdir(), "gar-r1-authority-test-"));
  const keyDir = join(baseDir, "keys");
  const manifest = initSupervisedKeys(keyDir, { allowTempDir: true });
  const opensAt = Date.parse("2026-12-20T12:00:00Z");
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
    opensAt + 60_000,
  );
  const authorityKeys = loadAuthorityKeys(keyDir, registration, { allowTempDir: true });
  return { baseDir, keyDir, manifest, registration, authorityKeys, opensAt };
}

describe("authority.mts (Mac proof & witness engine)", () => {
  it("enforces safe key directory rules (refuses git tree, /tmp by default, symlinks, and loose permissions)", () => {
    expect(() => assertSafeKeyDir(REPO_ROOT)).toThrow("git worktree");
    expect(() => assertSafeKeyDir("/tmp")).toThrow("/tmp");

    const dir = mkdtempSync(join(tmpdir(), "gar-r1-keydir-perm-"));
    try {
      const keyDir = join(dir, "keys");
      initSupervisedKeys(keyDir, { allowTempDir: true });

      // Loose directory permissions (0755) rejected
      chmodSync(keyDir, 0o755);
      expect(() => assertSafeKeyDir(keyDir, { allowTempDir: true })).toThrow("0700");
      chmodSync(keyDir, 0o700);

      // Loose key file permissions (0644) rejected
      const keyFile = join(keyDir, "evidence.pkcs8");
      chmodSync(keyFile, 0o644);
      expect(() =>
        assertSafeKeyDir(keyDir, { allowTempDir: true, expectedFiles: ["evidence.pkcs8"] }),
      ).toThrow("0600");
      chmodSync(keyFile, 0o600);

      // Symlink directory rejected
      const linkPath = join(dir, "link-keys");
      symlinkSync(keyDir, linkPath);
      expect(() => assertSafeKeyDir(linkPath, { allowTempDir: true })).toThrow("non-symlink");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refreshes <30s writerProof with constant fenceRevision on read-only malignant-metro and halts on overlap", async () => {
    const fx = makeAuthorityFixture();
    try {
      let clock = fx.opensAt + 60_000;
      const written: Record<string, unknown> = {};
      const legacyDb = makeThrowOnWriteLegacyDb(
        [
          {
            id: "prior-run",
            startMs: Date.parse("2026-12-18T12:00:00Z"),
            endMs: Date.parse("2026-12-18T12:45:00Z"),
          },
        ],
        () => clock,
      );
      const context: Context = {
        trust: fx.registration.trust,
        policy: fx.registration.policy,
        store: {
          database: supervisedTarget.database,
          read: async () => {
            throw Error("unused");
          },
          once: async () => {
            throw Error("unused");
          },
        },
        now: () => clock,
        enabled: () => true,
      };
      const authority = createSupervisedAuthority({
        registration: fx.registration,
        keys: fx.authorityKeys,
        retirementDigest: "c".repeat(64),
        legacyDb,
        context,
        objectReader: {
          metadata: async () => {
            throw Error("unused");
          },
          media: async () => {
            throw Error("unused");
          },
        },
        readMailbox: async () => undefined,
        writeMailbox: async (docId, data) => {
          written[docId] = data;
        },
        now: () => clock,
      });

      const first = await authority.refreshWriterProof(new AbortController().signal);
      const verified1 = verifySeal(first.proof, "completed-run-writers", fx.registration.evidenceKey);
      expect(verified1.revision).toBe(authority.fenceRevision);
      expect(verified1.expiresAt - verified1.checkedAt).toBe(25_000);
      expect(written.writerProof).toEqual(first.proof);

      // Periodic refresh 15s later preserves the EXACT same fenceRevision
      clock += 15_000;
      const second = await authority.refreshWriterProof(new AbortController().signal);
      const verified2 = verifySeal(second.proof, "completed-run-writers", fx.registration.evidenceKey);
      expect(verified2.revision).toBe(verified1.revision);
      expect(verified2.checkedAt).toBe(verified1.checkedAt + 15_000);

      // Overlap on malignant-metro immediately halts writerProof issuance
      const overlappingAuthority = createSupervisedAuthority({
        registration: fx.registration,
        keys: fx.authorityKeys,
        retirementDigest: "c".repeat(64),
        legacyDb: makeThrowOnWriteLegacyDb(
          [
            {
              id: "overlap-run",
              startMs: SUPERVISED_PINNED_ACTIVITY.startMs + 10_000,
              endMs: SUPERVISED_PINNED_ACTIVITY.endMs - 10_000,
            },
          ],
          () => clock,
        ),
        context,
        objectReader: {
          metadata: async () => {
            throw Error("unused");
          },
          media: async () => {
            throw Error("unused");
          },
        },
        readMailbox: async () => undefined,
        writeMailbox: async () => undefined,
        now: () => clock,
      });
      await expect(
        overlappingAuthority.refreshWriterProof(new AbortController().signal),
      ).rejects.toThrow("Routine sync held");
    } finally {
      rmSync(fx.baseDir, { recursive: true, force: true });
    }
  });

  it("issues verified pre-dispatch coverage+grants and exact worker coverage with matching fenceRevision, refusing elapsed drift", async () => {
    const fx = makeAuthorityFixture();
    try {
      const clock = fx.opensAt + 60_000;
      const commandKey = "d".repeat(64);
      const claimKey = "e".repeat(64);
      const searchRef = "s".repeat(43);
      const deadline = clock + 30_000;
      const ticket = {
        ownerUid: "test-owner-0001",
        requestId: randomUUID(),
        dispatchId: randomUUID(),
        activityId: SUPERVISED_PINNED_ACTIVITY.activityId,
        workoutStartMs: SUPERVISED_PINNED_ACTIVITY.startMs,
        epoch: fx.registration.policy.epoch,
        day: "2026-12-20",
        epochKey: "1".repeat(64),
        dayKey: "2".repeat(64),
        ownerKey: "3".repeat(64),
        commandKey,
        claimKey,
        acceptedAt: clock - 1_000,
        cutoff: deadline,
        fence: 1,
        maxRequests: 4 as const,
        maxBytes: 8_388_608 as const,
      };
      const pin = {
        ticket,
        executionTarget: fx.registration.policy.target,
        deadline,
      };
      const selection = {
        ref: "sel".padEnd(43, "a"),
        selected: {
          ownerUid: ticket.ownerUid,
          accountLineage: "test-lineage-0001",
          epoch: ticket.epoch,
          activityId: ticket.activityId,
          workoutStartMs: ticket.workoutStartMs,
          requestId: ticket.requestId,
          dispatchId: ticket.dispatchId,
          executionTarget: fx.registration.policy.target,
          deadline,
        },
        envelope: seal("selection", { ok: true }, fx.authorityKeys.coverage),
      };
      const choices = [{ id: ticket.activityId, start: ticket.workoutStartMs }];
      const pages = 2;
      const job = "job-1";
      const fakeLedger = {
        policyHash: digest(fx.registration.policy),
        version: 3,
        fence: 1,
        active: commandKey,
        current: searchRef,
        lastMs: clock - 1_000,
        paused: false,
        held: false,
        barrier: false,
        epochs: {},
        days: {},
        intents: {},
        searches: {
          [searchRef]: {
            ref: searchRef,
            intent: fx.registration.intent,
            key: commandKey,
            job,
            pages,
            choices,
            complete: digest([job, pages, choices]),
            through: SUPERVISED_PINNED_ACTIVITY.startMs + 21_600_000,
            selection,
          },
        },
        commands: {
          [commandKey]: {
            ref: searchRef,
            ticket,
            workoutId: randomUUID(),
            steps: [],
            bytes: 0,
            proofs: [],
          },
        },
        claims: { [claimKey]: ticket },
        heads: {},
        tombstones: [],
        aliases: {},
        mappings: {},
        reverse: {},
      } as unknown as Ledger;

      const written: Record<string, unknown> = {};
      const context: Context = {
        trust: fx.registration.trust,
        policy: fx.registration.policy,
        store: {
          database: supervisedTarget.database,
          read: async () => structuredClone(fakeLedger),
          once: async () => {
            throw Error("authority must not mutate ledger");
          },
        },
        now: () => clock,
        enabled: () => true,
      };
      const authority = createSupervisedAuthority({
        registration: fx.registration,
        keys: fx.authorityKeys,
        retirementDigest: "c".repeat(64),
        legacyDb: makeThrowOnWriteLegacyDb([], () => clock),
        context,
        objectReader: {
          metadata: async () => {
            throw Error("unused");
          },
          media: async () => {
            throw Error("unused");
          },
        },
        readMailbox: async () => undefined,
        writeMailbox: async (docId, data) => {
          written[docId] = data;
        },
        now: () => clock,
      });

      // 1. Pre-dispatch conservative coverage + grants
      const reqId1 = randomUUID();
      const conservativeThrough = SUPERVISED_PINNED_ACTIVITY.startMs + 21_600_000;
      const dispatchRes = await authority.handleDispatchProofReq(
        { reqId: reqId1, pin, throughMs: conservativeThrough },
        new AbortController().signal,
      );
      expect(dispatchRes).toBeDefined();
      const verifiedDispatchCov = verifyCoverage(
        context,
        dispatchRes!.coverage,
        fx.registration.keys.coverage,
        pin,
        conservativeThrough,
        fakeLedger.version,
      );
      expect(verifiedDispatchCov.fenceRevision).toBe(authority.fenceRevision);
      const verifiedOutdoor = verifySeal(
        dispatchRes!.grants.outdoor,
        "outdoor",
        fx.registration.keys.outdoor,
      );
      expect(verifiedOutdoor.selectionHash).toBe(digest(selection));
      const verifiedBudget = verifySeal(
        dispatchRes!.grants.budget,
        "budget",
        fx.registration.keys.budget,
      );
      expect(verifiedBudget.pinHash).toBe(digest(pin));
      expect(verifiedBudget.requests).toBe(4);
      expect(verifiedBudget.bytes).toBe(8_388_608);

      // 2. Worker exact coverage (exact endMs = 1797687810848) has identical fenceRevision
      const reqId2 = randomUUID();
      const exactRes = await authority.handleExactCoverageReq(
        { reqId: reqId2, pin, throughMs: SUPERVISED_PINNED_ACTIVITY.endMs },
        new AbortController().signal,
      );
      const verifiedExactCov = verifyCoverage(
        context,
        exactRes!.coverage,
        fx.registration.keys.coverage,
        pin,
        SUPERVISED_PINNED_ACTIVITY.endMs,
        fakeLedger.version,
      );
      expect(verifiedExactCov.fenceRevision).toBe(verifiedDispatchCov.fenceRevision);

      // 3. Exact coverage refuses even 1 ms of elapsed drift
      await expect(
        authority.handleExactCoverageReq(
          { reqId: randomUUID(), pin, throughMs: SUPERVISED_PINNED_ACTIVITY.endMs + 1 },
          new AbortController().signal,
        ),
      ).rejects.toThrow("Routine sync held");
    } finally {
      rmSync(fx.baseDir, { recursive: true, force: true });
    }
  });
});
