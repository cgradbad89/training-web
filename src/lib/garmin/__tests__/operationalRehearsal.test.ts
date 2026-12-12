// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { DetailIdentity } from "@/types/workoutDetail";
import { workoutCalculationBasis } from "@/utils/workoutCalculationCache";
import { GarminExecution } from "../execution";
import { createGarminFirestoreCalculationStore, createGarminRevisionDetailReader } from "../firestoreConsumption";
import type { PrivateWorkoutProjection } from "../firestorePublication";
import type { GarminLeaseRow } from "../firestoreState";
import type { FitDecodeResult } from "../fitIntake";
import type { GarminWorkoutStatus } from "../manualWorkoutStatus";
import { applyGarminPublication } from "../publication";
import { stagingContext } from "../staging";
import { sha256 } from "../stagingCodec";
import { response, scope } from "./fixtures";
import { manualRequest, manualWorld } from "./manualWorkoutFixtures";
import { decoded, id } from "./publicationFixtures";

const status = (reply: Response) => reply.json() as Promise<GarminWorkoutStatus>;

function projections(world: ReturnType<typeof manualWorld>) {
  return [...world.db.rows.entries()].filter(([path]) => path.startsWith(`${world.root}/workouts/`) &&
    !path.slice(`${world.root}/workouts/`.length).includes("/")) as [string, PrivateWorkoutProjection][];
}

function identity(row: PrivateWorkoutProjection): DetailIdentity {
  const summary = row.head.content?.summary;
  if (!summary?.activeGeneration) throw new Error("Missing synthetic projection");
  return { workoutId: summary.workoutId, activeGeneration: summary.activeGeneration, publicationRevision: row.head.revision };
}

describe("P13 private operational rehearsal", () => {
  it.each([["strength_training", "strength"], ["pilates", "pilates"], ["treadmill_running", "treadmill"],
    ["multisport", "activity"]])("retains an activity hold for %s without reading an original", async (typeKey, holdReason) => {
    const world = manualWorld({ typeKey });
    const result = await status(await world.request("sync", 1));
    expect(result).toEqual({ state: "partial", issue: "review", lastAttemptAt: world.fixture.now });
    const rows = [...world.db.rows.entries()].filter(([path]) => path.includes("/candidates/"));
    expect(rows.map(([, row]) => row)).toEqual([expect.objectContaining({ state: "held", holdReason })]);
    expect(world.transport).toHaveBeenCalledTimes(3);
    expect(world.decode).not.toHaveBeenCalled();
    expect(world.objectRequests).not.toHaveBeenCalled();
    expect(projections(world)).toHaveLength(0);
  });

  it("holds an associated structured run before downloading any measurements", async () => {
    const world = manualWorld();
    world.transport.mockImplementation(request => new URL(request.url).pathname.endsWith("/workouts")
      ? Promise.resolve(response('[{"index":0,"sport":"running","steps":[{"stepIndex":0,"intensity":"active"}]}]'))
      : world.baseTransport(request));
    expect(await status(await world.request("sync", 1)))
      .toEqual({ state: "partial", issue: "review", lastAttemptAt: world.fixture.now });
    expect([...world.db.rows.values()]).toContainEqual(expect.objectContaining({ state: "held", holdReason: "structured-running" }));
    expect(world.transport.mock.calls.some(([request]) => new URL(request.url).pathname.startsWith("/download-service/"))).toBe(false);
    expect(world.decode).not.toHaveBeenCalled();
    expect(projections(world)).toHaveLength(0);
  });

  it.each([["limit", "resource-limit"], ["invalid-fit", "fit-evidence"], ["invalid-archive", "fit-evidence"],
    ["cancelled", undefined]] as const)("preserves the previous exact generation on a %s replacement", async (code, holdReason) => {
    const world = manualWorld();
    const completed = await status(await world.request("sync", 1));
    expect(completed.state).toBe("completed");
    const prior = identity(projections(world)[0][1]);
    const stored = world.stored.size;
    const requests = world.objectRequests.mock.calls.length;
    world.fixture.now += 1_000;
    world.decode.mockResolvedValueOnce({ verifiedOutdoor: true, result: { status: "rejected", code } });
    const stopped = await status(await world.request("sync", 2));
    expect(stopped).toEqual({ lastSuccessAt: completed.lastSuccessAt, lastAttemptAt: world.fixture.now,
      ...(holdReason ? { state: "partial", issue: "review" } : { state: "failed", issue: "interrupted" }) });
    expect(stopped.lastAttemptAt).toBeGreaterThan(completed.lastSuccessAt!);
    expect(world.objectRequests).toHaveBeenCalledTimes(requests);
    expect(world.stored.size).toBe(stored);
    expect(projections(world).map(([, row]) => identity(row))).toEqual([prior]);
    const candidate = holdReason ? { state: "held", holdReason } : { state: "queued" };
    expect([...world.db.rows.values()]).toContainEqual(expect.objectContaining({ item: expect.any(Object), ...candidate }));
    expect(await status(await world.request("sync", 2))).toEqual(stopped);

    const { run } = await world.control.begin(scope.uid, holdReason ? "sync" : "resume", manualRequest(3), new AbortController().signal);
    if (!run) throw new Error("Expected fixture read lease");
    const execution = new GarminExecution(run.authority, world.admission, world.clock, run.limits, undefined, run.deadline);
    await expect(createGarminRevisionDetailReader(world.readerConfig, execution, world.stagedDetail).read(prior))
      .resolves.toMatchObject({ status: "complete" });
  });

  it("rejects an unrecognized hold reason at persistence and leaves the candidate queued", async () => {
    const world = manualWorld();
    world.decode.mockResolvedValueOnce({ verifiedOutdoor: true,
      result: { status: "held", code: "activity", reason: "unknown-fixture-reason" } as unknown as FitDecodeResult });
    expect(await status(await world.request("sync", 1)))
      .toEqual({ state: "failed", issue: "storage", lastAttemptAt: world.fixture.now });
    const candidates = [...world.db.rows].filter(([path]) => path.includes("/candidates/"));
    expect(candidates.map(([, row]) => row)).toEqual([expect.objectContaining({ state: "queued" })]);
    expect(candidates[0][1]).not.toHaveProperty("holdReason");
    expect(projections(world)).toHaveLength(0);
    expect(world.objectRequests).not.toHaveBeenCalled();
    expect(await status(await world.request("resume", 2)))
      .toEqual({ state: "completed", lastSuccessAt: world.fixture.now, lastAttemptAt: world.fixture.now });
    expect(projections(world)).toHaveLength(1);
  });

  it("preserves the pinned cursor through retry exhaustion and resumes after a worker restart", async () => {
    const world = manualWorld({ limits: { retries: 1 } });
    const firstAttemptAt = world.fixture.now;
    let terminalAttempts = 0;
    world.transport.mockImplementation(request => {
      if (new URL(request.url).searchParams.get("start") === "1" && terminalAttempts++ < 2) {
        return Promise.resolve(response("{}", terminalAttempts === 1 ? 401 : 503));
      }
      return world.baseTransport(request);
    });
    const stopped = await status(await world.request("sync", 1));
    expect(stopped).toEqual({ state: "partial", issue: "budget", lastAttemptAt: firstAttemptAt, nextAttemptAt: expect.any(Number) });
    const nextAttemptAt = stopped.nextAttemptAt!;
    expect(terminalAttempts).toBe(2);
    const discovery = [...world.db.rows.entries()].find(([key]) => /\/jobs\/[^/]+$/.test(key));
    expect(discovery?.[1]).toMatchObject({ cursor: 1, pageOrdinal: 1 });
    expect(discovery?.[1]).not.toHaveProperty("lastCompleteAt");
    expect(world.decode).not.toHaveBeenCalled();
    expect(projections(world)).toHaveLength(0);
    const jobPath = discovery![0];
    const leasePath = `${world.root}/syncState/workouts`;
    const initialLease = world.db.rows.get(leasePath) as GarminLeaseRow;
    expect(initialLease).toMatchObject({ fence: 1, enabled: false });
    expect(world.db.rows.get(`${world.root}/executionUsage/${initialLease.executionId}`)).toMatchObject({ retries: 1 });
    const retryPath = [...world.db.rows.keys()].find(path => path.startsWith(`${world.root}/retryState/`))!;
    expect(world.db.rows.get(retryPath)).toEqual({ revision: 1, failures: 1, nextAttemptAt });
    const pageReceipts = () => [...world.db.rows.entries()].filter(([path]) => path.startsWith(`${jobPath}/pages/`));
    const acknowledged = pageReceipts();
    expect(acknowledged.map(([, row]) => row)).toEqual([expect.objectContaining({ cursor: 0, nextCursor: 1, terminal: false })]);
    const oldControl = world.control;
    const oldAdmission = world.admission;
    world.restart();
    expect(world.control).not.toBe(oldControl);
    expect(world.admission).not.toBe(oldAdmission);
    const calls = world.transport.mock.calls.length;
    expect(await status(await world.request("resume", 2)))
      .toEqual({ state: "partial", issue: "cooldown", lastAttemptAt: firstAttemptAt, nextAttemptAt });
    expect(world.transport).toHaveBeenCalledTimes(calls);
    expect(world.db.rows.get(jobPath)).toEqual(discovery![1]);
    expect(world.db.rows.get(leasePath)).toEqual(initialLease);
    expect(pageReceipts()).toEqual(acknowledged);
    world.fixture.now = nextAttemptAt;
    const resumed = await status(await world.request("resume", 3));
    expect(resumed).toEqual({ state: "completed", lastSuccessAt: nextAttemptAt, lastAttemptAt: nextAttemptAt });
    expect(world.db.rows.get(jobPath)).toMatchObject({ cursor: 1, lastCompleteAt: nextAttemptAt });
    expect(pageReceipts().map(([, row]) => row)).toEqual([acknowledged[0][1],
      expect.objectContaining({ cursor: 1, nextCursor: 1, terminal: true })]);
    expect(world.db.rows.get(leasePath)).toMatchObject({ fence: 2, enabled: false });
    expect(world.db.rows.get(retryPath)).toEqual({ revision: 2, failures: 0, nextAttemptAt: 0 });
    await expect(oldAdmission.inspect(initialLease)).rejects.toMatchObject({ code: "lease" });
    expect(world.decode).toHaveBeenCalledTimes(1);
    expect(projections(world)).toHaveLength(1);
  });
  it("stops at the request budget after one publication and resumes only unfinished work", async () => {
    const world = manualWorld({ limits: { attempts: 7 }, additionalActivity: "9223372036854775805" });
    const first = await status(await world.request("sync", 1));
    expect(first).toMatchObject({ state: "partial", issue: "budget" });
    expect(first.lastSuccessAt).toBeUndefined();
    expect(world.transport).toHaveBeenCalledTimes(7);
    expect(world.decode).toHaveBeenCalledTimes(1);
    expect(projections(world)).toHaveLength(1);
    const existing = identity(projections(world)[0][1]);
    const finished = await status(await world.request("resume", 2));
    expect(finished).toMatchObject({ state: "completed", lastSuccessAt: world.fixture.now });
    expect(world.transport).toHaveBeenCalledTimes(10);
    expect(world.decode).toHaveBeenCalledTimes(2);
    expect(projections(world)).toHaveLength(2);
    expect(projections(world).map(([, row]) => identity(row))).toContainEqual(existing);
  });

  it("accounts for overflowing response bytes before any candidate or storage work", async () => {
    const world = manualWorld({ limits: { transferredBytes: 1 } });
    const result = await status(await world.request("sync", 1));
    expect(result).toMatchObject({ state: "partial", issue: "budget" });
    expect(result.lastSuccessAt).toBeUndefined();
    expect(world.transport).toHaveBeenCalledTimes(1);
    const usage = [...world.db.rows].find(([path]) => path.includes("/executionUsage/"))?.[1];
    expect(usage).toMatchObject({ attempts: 1, retries: 0, bytes: expect.any(Number) });
    expect((usage as { bytes: number }).bytes).toBeGreaterThan(1);
    expect(world.decode).not.toHaveBeenCalled();
    expect(world.objectRequests).not.toHaveBeenCalled();
  });

  it("stops an interrupted invocation and resumes from the persisted queue", async () => {
    const world = manualWorld();
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    world.decode.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      return { verifiedOutdoor: true, result: decoded() };
    });
    const request = world.request("sync", 1, { signal: controller.signal }).then(status);
    await Promise.race([entered.promise, request.then(value => { throw new Error(JSON.stringify(value)); })]);
    controller.abort();
    expect(await request).toMatchObject({ state: "failed", issue: "interrupted" });
    release.resolve();
    expect(world.objectRequests).not.toHaveBeenCalled();
    expect(projections(world)).toHaveLength(0);
    expect(await status(await world.request("resume", 2))).toMatchObject({ state: "completed" });
    expect(world.transport.mock.calls.filter(([req]) => new URL(req.url).searchParams.has("start"))).toHaveLength(2);
    expect(projections(world)).toHaveLength(1);
  });

  it("recovers a lost publication acknowledgement, deduplicates retries and consumes a corrected exact revision", async () => {
    const world = manualWorld();
    world.db.loseAck(`${world.root}/publicationJournal/`);
    const result = await status(await world.request("sync", 1));
    expect(result).toMatchObject({ state: "failed", issue: "storage" });
    expect(projections(world)).toHaveLength(1);
    const first = identity(projections(world)[0][1]);
    expect(first.publicationRevision).toBe(1);
    world.restart();
    expect(await status(await world.request("resume", 2))).toMatchObject({ state: "completed" });
    expect(await status(await world.request("sync", 3))).toMatchObject({ state: "completed" });
    expect(identity(projections(world)[0][1])).toEqual(first);
    expect(world.stored.size).toBe(1);
    world.decode.mockResolvedValueOnce({ verifiedOutdoor: true, result: decoded(138, 3, "synthetic corrected activity") });
    expect(await status(await world.request("sync", 4))).toMatchObject({ state: "completed" });
    expect(projections(world)).toHaveLength(1);
    const corrected = identity(projections(world)[0][1]);
    expect(corrected).toMatchObject({ workoutId: first.workoutId, publicationRevision: 2 });
    expect(corrected.activeGeneration).not.toBe(first.activeGeneration);
    expect(world.stored.size).toBe(2);

    const admitted = await world.control.begin(scope.uid, "sync", manualRequest(5), new AbortController().signal);
    if (!admitted.run) throw new Error("Private rehearsal read requires a current lease");
    const { authority, limits, deadline } = admitted.run;
    const execution = new GarminExecution(authority, world.admission, world.clock, limits, undefined, deadline);
    const context = await stagingContext(execution);
    const reader = createGarminRevisionDetailReader(world.readerConfig, execution, world.stagedDetail);
    const objectReads = world.objectRequests.mock.calls.length;
    await expect(reader.read(first)).resolves.toMatchObject({ status: "stale" });
    expect(world.objectRequests).toHaveBeenCalledTimes(objectReads);
    await expect(reader.read(corrected)).resolves.toMatchObject({ status: "complete", detail: {
      records: [expect.objectContaining({ hrBpm: 138 }), expect.objectContaining({ hrBpm: 138 }), expect.objectContaining({ hrBpm: 138 })],
    } });
    const inputs = { workout: { ...first, publicationStatus: "published", sourceProvider: "garmin" } as const, algorithm: "fixture" };
    const calculation = createGarminFirestoreCalculationStore({ ...world.readerConfig, role: "calculation", principal: "calculation-fixture",
      calculationKey: "fixture", inputs: async () => inputs }, context);
    await expect(calculation.commitIfCurrent(first.workoutId, { basis: workoutCalculationBasis(inputs)!, value: 130 })).resolves.toBe(false);

    const withdrawal = sha256("P13 synthetic withdrawal");
    const restoration = sha256("P13 synthetic restoration");
    const { fence, policyVersion, workerKey } = authority;
    const owner = { scope, activityId: id, fence, policyVersion, workerKey, ownerUid: scope.uid, reason: "rehearsal" };
    const deps = { state: world.state, keys: world.keys, stagedDetail: world.stagedDetail };
    expect(await world.state.prepare(context, withdrawal, { ...owner, action: "withdraw", expectedRevision: 2 })).toBe(true);
    await expect(applyGarminPublication(deps, execution, withdrawal)).resolves.toMatchObject({ status: "applied", revision: 3 });
    await expect(reader.read(corrected)).resolves.toMatchObject({ status: "unavailable", reason: "withdrawn" });
    expect(await world.state.prepare(context, restoration, { ...owner, action: "restore", expectedRevision: 3, journalKey: withdrawal })).toBe(true);
    await expect(applyGarminPublication(deps, execution, restoration)).resolves.toMatchObject({ status: "applied", revision: 4 });
    await expect(reader.read({ ...corrected, publicationRevision: 4 })).resolves.toMatchObject({ status: "complete" });
    expect([...world.db.rows.keys()].every(path => path.startsWith(`${world.root}/`))).toBe(true);
    await world.control.finish(admitted.run, { state: "completed" });
  });
});
