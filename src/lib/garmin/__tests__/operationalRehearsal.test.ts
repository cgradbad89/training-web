// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { DetailIdentity } from "@/types/workoutDetail";
import { workoutCalculationBasis } from "@/utils/workoutCalculationCache";
import { GarminExecution } from "../execution";
import { createGarminFirestoreCalculationStore, createGarminRevisionDetailReader } from "../firestoreConsumption";
import type { PrivateWorkoutProjection } from "../firestorePublication";
import type { GarminWorkoutStatus } from "../manualWorkoutStatus";
import { applyGarminPublication } from "../publication";
import { stagingContext } from "../staging";
import { sha256 } from "../stagingCodec";
import { scope } from "./fixtures";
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
