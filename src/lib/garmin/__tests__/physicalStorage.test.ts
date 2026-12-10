// @vitest-environment node

import { createHash } from "node:crypto";
import type { Transaction } from "@google-cloud/firestore";
import { describe, expect, it, vi } from "vitest";
import { discoverGarminActivities } from "../discovery";
import { GarminExecution, GARMIN_FIXTURE_LIMITS } from "../execution";
import { createGarminFirestoreAcquisition, garminDigest, type GarminFirestoreConfig, type GarminLeaseRow } from "../firestoreState";
import { createGarminGcsParts } from "../gcsParts";
import { stageGarminDetail, stagingContext } from "../staging";
import { applyGarminPublication } from "../publication";
import { garminManifestDigest } from "../publicationSummary";
import { createGarminFirestorePublication } from "../firestorePublication";
import { createGarminFirestoreStaging, createGarminFirestoreStagingReader } from "../firestoreStaging";
import { createGarminFirestoreCalculationStore, createGarminRevisionDetailReader } from "../firestoreConsumption";
import { workoutCalculationBasis } from "@/utils/workoutCalculationCache";
import { decoded, id, sourceDate, sourceTimeZone, startTimeGMT, summaryDTO } from "./publicationFixtures";
import { partObjectKey, sha256 } from "../stagingCodec";
import { GarminClient } from "../client";
import { activity, discoveryRequest, fixtureKey, Fixture, scope } from "./fixtures";

type Ref = { path: string; get(): Promise<ReturnType<typeof snapshot>> };
function snapshot(value: unknown) {
  return { exists: value !== undefined, data: () => structuredClone(value) };
}

function mockFirestore() {
  const rows = new Map<string, unknown>();
  let tail: Promise<unknown> = Promise.resolve();
  let loseNextCommit = false;
  const db = {
    doc: (path: string): Ref => ({ path, get: async () => snapshot(rows.get(path)) }),
    runTransaction<T>(work: (transaction: Transaction) => Promise<T>) {
      const next = tail.then(async () => {
        const writes: ((draft: Map<string, unknown>) => void)[] = [];
        const read = (ref: Ref) => {
          if (writes.length) throw new Error("Firestore reads precede writes");
          return ref.get();
        };
        const transaction = {
          get: read,
          getAll: (...refs: Ref[]) => Promise.all(refs.map(read)),
          set: (ref: Ref, value: unknown) => { writes.push(draft => draft.set(ref.path, structuredClone(value))); },
          create: (ref: Ref, value: unknown) => {
            writes.push(draft => {
              if (draft.has(ref.path)) throw new Error("Already exists");
              draft.set(ref.path, structuredClone(value));
            });
          },
          delete: (ref: Ref) => { writes.push(draft => { draft.delete(ref.path); }); },
          update: (ref: Ref, value: object) => {
            writes.push(draft => draft.set(ref.path, { ...draft.get(ref.path) as object, ...structuredClone(value) }));
          },
        };
        const result = await work(transaction as unknown as Transaction);
        const draft = new Map(rows);
        writes.forEach(commit => commit(draft));
        rows.clear();
        for (const [key, value] of draft) rows.set(key, value);
        if (writes.length && loseNextCommit) {
          loseNextCommit = false;
          throw new Error("Lost acknowledgement");
        }
        return result;
      });
      tail = next.catch(() => undefined);
      return next;
    },
  };
  return { firestore: db as unknown as GarminFirestoreConfig["firestore"], rows, loseAck: () => { loseNextCommit = true; } };
}

function storage() {
  const fixture = new Fixture();
  const mock = mockFirestore();
  const limits = { ...GARMIN_FIXTURE_LIMITS, attempts: 4, transferredBytes: 100_000 };
  const authority = { ...scope, executionId: "run-a", policyVersion: fixture.policyVersion,
    workerKey: fixture.workerKey, fence: fixture.fence };
  const clock = { now: () => fixture.now, random: () => 0 };
  const root = `garminPrivate/${scope.uid}`;
  const leaseKey = `${root}/syncState/workouts`;
  const lease: GarminLeaseRow = { ...authority, scope, limits, enabled: true,
    deadline: fixture.now + limits.durationMs, leaseUntil: fixture.leaseUntil };
  mock.rows.set(leaseKey, lease);
  mock.rows.set(`${root}/bindings/${garminDigest([scope.accountKey, scope.namespace, scope.category])}`, {
    binding: fixture.binding, continuity: fixture.continuity, owner: fixture.owner, claimKeyVersions: [fixture.binding.claimKeyVersion],
  });
  const config = { firestore: mock.firestore, now: clock.now, role: "acquisition", scope, approved: true, principal: "fixture-acquisition" } as const;
  const ports = createGarminFirestoreAcquisition(config);
  const execution = new GarminExecution(authority, ports.admission, clock, limits);
  return { ...mock, fixture, ports, execution, lease, leaseKey, root, config };
}

describe("GAR-OPS-01 Firestore acquisition adapter", () => {
  it("requires the stored execution and restricts scope before requests", async () => {
    const { ports, execution, rows, leaseKey, lease } = storage();
    await expect(execution.check()).resolves.toMatchObject(scope);
    await expect(ports.admission.inspect({ ...execution.authority, executionId: "made-up" })).rejects.toMatchObject({ code: "lease" });
    await expect(ports.admission.inspect({ ...execution.authority, uid: "other" })).rejects.toMatchObject({ code: "account" });
    rows.set(leaseKey, { ...lease, fence: lease.fence + 1 });
    await expect(execution.check()).rejects.toMatchObject({ code: "lease" });
  });

  it("charges attempts concurrently, records overflow bytes and persists cooldown across clients", async () => {
    const { ports, execution, fixture, rows, root } = storage();
    const binding = await execution.check();
    const attempts = await Promise.allSettled(Array.from({ length: 5 }, () => execution.debit(binding, { attempts: 1 })));
    expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(4);
    await expect(execution.debit(binding, { retries: 1 })).resolves.toMatchObject({ retries: 1 });
    await expect(execution.debit(binding, { bytes: 100_001 })).rejects.toMatchObject({ code: "budget" });
    expect(rows.get(`${root}/executionUsage/run-a`)).toMatchObject({ bytes: 100_001 });
    const nextAttemptAt = fixture.now + 800;
    await expect(ports.retry.update(execution.authority, binding, execution.deadline,
      { kind: "defer", nextAttemptAt })).resolves.toMatchObject({ failures: 1, nextAttemptAt });
    await expect(ports.retry.read(scope)).resolves.toMatchObject({ nextAttemptAt });
  });

  it("recovers after a committed discovery admission loses its acknowledgement", async () => {
    const { ports, execution, fixture, rows, loseAck } = storage();
    fixture.withPages({ 0: [activity("17")], 1: [] });
    const transport = vi.fn(fixture.transport);
    const client = new GarminClient(scope, { read: async (_scope, version) => ({ version, apiKey: fixtureKey }) }, transport, ports.retry);
    loseAck();
    await expect(discoverGarminActivities(client, execution, discoveryRequest, ports.discovery, ports.candidates))
      .resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
    expect(transport).not.toHaveBeenCalled();
    await expect(discoverGarminActivities(client, execution, discoveryRequest, ports.discovery, ports.candidates))
      .resolves.toMatchObject({ coverage: "complete", progress: { dispositions: { pending: 1 } } });
    expect([...rows.entries()].filter(([path]) => path.includes("/candidates/"))).toEqual([
      [expect.any(String), expect.objectContaining({ state: "queued", receipt: expect.objectContaining({ activityId: "17" }) })],
    ]);
    expect(transport).toHaveBeenCalledTimes(3);
    await expect(discoverGarminActivities(client, execution, discoveryRequest, ports.discovery, ports.candidates))
      .resolves.toMatchObject({ coverage: "complete" });
    expect(transport).toHaveBeenCalledTimes(3);
  });
});

describe("GAR-OPS-01 GCS part adapter", () => {
  const bucket = "fixture-garmin-private";
  const manifestGeneration = sha256("stage");
  const objectKey = partObjectKey(scope, manifestGeneration, 0);
  const generation = "900719925474099312";
  const expected = Buffer.from("fixture gzip bytes");
  const md5Hash = createHash("md5").update(expected).digest("base64");
  const metadata = () => Response.json({ bucket, name: objectKey, generation, size: String(expected.length), md5Hash });

  function gcs(response: (url: URL, init: RequestInit) => Response) {
    const request = vi.fn(async (url: URL, init: RequestInit) => response(url, init));
    const config = { scope, bucket, approved: true, reader: { principal: "read", accessToken: async () => "fixture-read" },
      writer: { principal: "write", accessToken: async () => "fixture-write" }, request: request as unknown as typeof fetch,
      now: () => new Fixture().now, authorize: async () => true } as const;
    return { port: createGarminGcsParts(config), request, config };
  }

  it("uses create-only preconditions, reads the exact generation and separates credentials", async () => {
    const { port, request } = gcs(url => url.searchParams.has("alt") ? new Response(expected) : metadata());
    const context = await stagingContext(new Fixture().execution());
    await expect(port.createPart(context, { generation: manifestGeneration, objectKey }, expected, "0"))
      .resolves.toEqual({ status: "created", generation });
    await expect(port.getExactPart(context, { generation, objectKey }, expected.length))
      .resolves.toEqual({ generation, bytes: expected });
    const [upload, lookup, media] = request.mock.calls;
    expect(upload[0].searchParams.get("ifGenerationMatch")).toBe("0");
    expect(new Headers(upload[1].headers).get("Authorization")).toBe("Bearer fixture-write");
    for (const [url, options] of [lookup, media]) {
      expect(url.searchParams.get("generation")).toBe(generation);
      expect(new Headers(options.headers).get("Authorization")).toBe("Bearer fixture-read");
      expect(options).toMatchObject({ redirect: "error", cache: "no-store", signal: context.signal });
    }
  });

  it("fails closed on scope, overflowing streams, corrupt bytes and cancellation", async () => {
    const controller = new AbortController();
    const context = await stagingContext(new Fixture().execution({}, {}, controller.signal));
    const oversized = gcs(url => url.searchParams.has("alt") ? new Response(Buffer.concat([expected, expected])) : metadata());
    await expect(oversized.port.getExactPart(context, { generation, objectKey }, expected.length)).rejects.toMatchObject({ code: "limit" });
    const corrupt = gcs(url => url.searchParams.has("alt") ? new Response(Buffer.alloc(expected.length)) : metadata());
    await expect(corrupt.port.getExactPart(context, { generation, objectKey }, expected.length)).rejects.toMatchObject({ code: "integrity" });
    await expect(corrupt.port.getExactPart({ ...context, scope: { ...scope, uid: "other" } }, { generation, objectKey }, expected.length))
      .rejects.toMatchObject({ code: "denied" });
    controller.abort();
    await expect(corrupt.port.getExactPart(context, { generation, objectKey }, expected.length)).rejects.toMatchObject({ code: "cancelled" });
    expect(corrupt.request).toHaveBeenCalledTimes(2);
    expect(() => createGarminGcsParts({ ...corrupt.config, writer: corrupt.config.reader })).toThrow();
  });
});

describe("GAR-OPS-01 Firestore staging and canonical adapters", () => {
  it("survives a lost publication acknowledgement and fences revision reads and writes across withdrawal and restore", async () => {
    const { execution, config, fixture, rows, leaseKey, lease, root, loseAck } = storage();
    const run = sha256("discovery job");
    rows.set(leaseKey, { ...lease, discoveryJobKey: run });
    rows.set(`${root}/jobs/${run}`, { basis: scope });
    const context = await stagingContext(execution);
    const parts = new Map<string, Uint8Array>();
    const objects = {
      async createPart(_context: unknown, { objectKey }: { objectKey: string }, bytes: Uint8Array) {
        if (parts.has(objectKey)) return { status: "conflict" as const };
        parts.set(objectKey, bytes);
        return { status: "created" as const, generation: "1" };
      },
      async findPartGeneration(_context: unknown, objectKey: string) { return parts.has(objectKey) ? "1" : undefined; },
      async getExactPart(_context: unknown, { objectKey, generation }: { objectKey: string; generation: string }) {
        const bytes = parts.get(objectKey);
        if (bytes && generation === "1") return { bytes, generation };
      },
    };
    const authorize = async () => true;
    const readerConfig = { ...config, role: "reader" as const, principal: "reader", authorize };
    const readStorage = createGarminFirestoreStagingReader(readerConfig, objects);
    const stagedDetail = { storage: readStorage, authorize };
    const writeStorage = createGarminFirestoreStaging({ ...config, role: "staging", principal: "staging", authorize }, readStorage, objects);
    const normalized = decoded();
    const { archiveSha256, archiveBytes, compressedBytes, ...evidence } = normalized.evidence;
    expect(archiveSha256 && archiveBytes && compressedBytes).toBeTruthy();
    const receiptKey = sha256("FIT receipt");
    const stage = await stageGarminDetail({ storage: writeStorage, authorize: async (_context, key) => key === receiptKey ? {
      scope, jobKey: run, activityId: id,
      source: { activityKey: sha256("activity"), sourceDate, sourceTimeZone }, evidence,
    } : undefined }, execution, { receiptKey, activityId: id, result: normalized });
    if (stage.status !== "staged") throw new Error(stage.code);
    const manifest = stage.manifest;
    const state = createGarminFirestorePublication({ ...config, role: "publication", principal: "publication", authorize,
      history: () => ({ candidateIds: [], revision: "empty", hasOwnerConflicts: false, complete: true }),
      nativeWorkout: () => undefined });
    const deps = { keys: new Map([[fixture.binding.claimKeyVersion, Buffer.alloc(32, 4)]]), state, stagedDetail };
    const base = { scope, activityId: id, policyVersion: lease.policyVersion, fence: lease.fence, workerKey: lease.workerKey };
    const publish = sha256("publish");
    expect(await state.prepare(context, publish, { ...base, expectedRevision: 0, action: "publish", verifiedOutdoor: true,
      stage: { generation: manifest.generation, manifestDigest: garminManifestDigest(manifest), activityKey: manifest.source.activityKey },
      detail: { activityId: id, startTimeGMT, startTimeLocal: sourceDate + "T10:00:00", timeZone: sourceTimeZone,
        typeKey: "running", manualActivity: false, summaryDTO } })).toBe(true);
    loseAck();
    expect(await applyGarminPublication(deps, execution, publish)).toMatchObject({ status: "failed", reason: "storage" });
    const applied = await applyGarminPublication(deps, execution, publish);
    expect(applied).toMatchObject({ status: "applied", revision: 1 });
    if (applied.status !== "applied") throw new Error("Publication failed");
    const workoutId = applied.claim.workoutId;
    const identity = { workoutId, activeGeneration: manifest.generation, publicationRevision: 1 };
    const reader = createGarminRevisionDetailReader(readerConfig, execution, stagedDetail);
    await expect(reader.read(identity)).resolves.toMatchObject({ status: "complete", identity });
    const basisInputs = { workout: { ...identity, publicationStatus: "published", sourceProvider: "garmin" } as const, algorithm: "fixture" };
    const calculations = createGarminFirestoreCalculationStore({ ...config, role: "calculation", principal: "calculation", authorize,
      calculationKey: "fixture", inputs: async () => basisInputs }, context);
    const basis = workoutCalculationBasis(basisInputs)!;
    expect(await calculations.commitIfCurrent(workoutId, { basis, value: 15 })).toBe(true);
    const withdraw = sha256("withdraw");
    const restore = sha256("restore");
    const owner = { ownerUid: scope.uid, reason: "fixture" };
    await state.prepare(context, withdraw, { ...base, ...owner, expectedRevision: 1, action: "withdraw" });
    await expect(applyGarminPublication(deps, execution, withdraw)).resolves.toMatchObject({ status: "applied", revision: 2 });
    await expect(reader.read(identity)).resolves.toMatchObject({ status: "unavailable", reason: "withdrawn" });
    await state.prepare(context, restore, { ...base, ...owner, expectedRevision: 2, action: "restore", journalKey: withdraw });
    await expect(applyGarminPublication(deps, execution, restore)).resolves.toMatchObject({ status: "applied", revision: 3 });
    await expect(reader.read(identity)).resolves.toMatchObject({ status: "stale" });
    await expect(reader.read({ ...identity, publicationRevision: 3 })).resolves.toMatchObject({ status: "complete" });
    expect(await calculations.commitIfCurrent(workoutId, { basis, value: 23 })).toBe(false);
    expect(rows.get(`${root}/workouts/${workoutId}/calculations/fixture`)).toMatchObject({ value: 15 });
    expect([...rows.keys()].every(path => path.startsWith(root))).toBe(true);
  });
});
