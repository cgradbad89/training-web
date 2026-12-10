// @vitest-environment node

import { expect, it, vi } from "vitest";
import { garminExecutionHeader } from "../manualWorkoutStatus";
import { manualRequest, manualWorld, ownerOrigin } from "./manualWorkoutFixtures";
import { decoded } from "./publicationFixtures";

const worldForWorker = () => manualWorld({ hostedWorker: true });
type World = ReturnType<typeof worldForWorker>;

function cancel(world: World, dispatch: number, token = "owner", origin = ownerOrigin) {
  return world.routes.DELETE(new Request(ownerOrigin + "/api/garmin/workouts", {
    method: "DELETE", headers: {
      Authorization: "Bearer " + token, Origin: origin, [garminExecutionHeader]: manualRequest(dispatch),
    },
  }));
}

const lease = (world: World) => world.db.rows.get(world.root + "/syncState/workouts");
const count = (world: World, collection: string) => [...world.db.rows.keys()].filter(key =>
  key.startsWith(world.root + "/" + collection + "/")).length;

it("authorizes cancellation and persists a pre-admission tombstone despite a lost acknowledgement", async () => {
  const world = worldForWorker();
  expect((await cancel(world, 2, "none")).status).toBe(401);
  expect((await cancel(world, 2, "other")).status).toBe(403);
  expect((await cancel(world, 2, "owner", "https://cross-origin.invalid")).status).toBe(403);
  expect((await world.request("sync", 1)).status).toBe(400);
  world.db.loseAck(world.root + "/manualCommands/");
  expect(await (await cancel(world, 2)).json()).toEqual({ cancellation: "cancelled" });
  expect(await (await world.request("sync", 1, { dispatch: 2 })).json()).toEqual({ state: "idle" });
  expect(world.transport).not.toHaveBeenCalled();
  expect(await (await world.request("sync", 1, { dispatch: 3 })).json()).toMatchObject({ state: "completed" });
  expect(await (await cancel(world, 3)).json()).toEqual({ cancellation: "completed-before-cancellation" });
  expect(lease(world)).toMatchObject({ enabled: false, fence: 1 });
});

it.each(["acquisition", "staging", "publication"] as const)(
  "revokes the active fence during %s without a worker-side abort and protects a later execution",
  async phase => {
    const world = worldForWorker();
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const wait = async () => { reached.resolve(); await release.promise; };
    if (phase === "acquisition") {
      world.transport.mockImplementationOnce(async request => { await wait(); return world.baseTransport(request); });
    } else {
      const storage = world.objectRequests.getMockImplementation()!;
      world.objectRequests.mockImplementation(async (url, init) => {
        if ((phase === "staging" && init.method === "POST") ||
            (phase === "publication" && url.searchParams.has("alt"))) await wait();
        return storage(url, init);
      });
    }

    const first = world.request("sync", 10, { dispatch: 11 }).then(reply => reply.json());
    await Promise.race([reached.promise, first.then(() => { throw new Error("Missed fixture checkpoint"); })]);
    expect(await (await world.request("sync", 10, { dispatch: 12 })).json()).toMatchObject({ state: "running" });
    expect(await (await cancel(world, 12)).json()).toEqual({ cancellation: "cancelled" });
    expect(lease(world)).toMatchObject({ enabled: true, fence: 1, executionId: manualRequest(11) });
    expect(await (await cancel(world, 11)).json()).toEqual({ cancellation: "cancelled" });
    expect(lease(world)).toMatchObject({ enabled: false, fence: 2 });
    release.resolve();
    expect(await first).toMatchObject({ state: "partial", issue: "interrupted" });
    expect(count(world, "workouts")).toBe(0);

    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    world.decode.mockImplementationOnce(async () => {
      entered.resolve();
      await proceed.promise;
      return { verifiedOutdoor: true, result: decoded() };
    });
    const later = world.request("resume", 13, { dispatch: 14 }).then(reply => reply.json());
    await Promise.race([entered.promise, later.then(() => { throw new Error("Missed resumed execution"); })]);
    expect(await (await cancel(world, 11)).json()).toEqual({ cancellation: "cancelled" });
    expect(lease(world)).toMatchObject({ enabled: true, fence: 3, executionId: manualRequest(14) });
    proceed.resolve();
    expect(await later).toMatchObject({ state: "completed" });
    expect(count(world, "workouts")).toBe(1);
  },
);

it("keeps the publication journal, candidate and effect together when publication acknowledgement is lost", async () => {
  const world = worldForWorker();
  world.db.loseAck(world.root + "/publicationJournal/");
  const first = await world.request("sync", 10, { dispatch: 11 });
  expect(await first.json()).toMatchObject({ state: "partial", issue: "storage" });
  expect(count(world, "publicationJournal")).toBe(1);
  expect(count(world, "workouts")).toBe(1);
  expect(await (await cancel(world, 11)).json()).toEqual({ cancellation: "published-before-cancellation" });
  const attempts = world.transport.mock.calls.length;
  expect(await (await world.request("resume", 12, { dispatch: 13 })).json()).toMatchObject({ state: "completed" });
  expect(await (await world.request("resume", 12, { dispatch: 14 })).json()).toMatchObject({ state: "completed" });
  expect(world.transport).toHaveBeenCalledTimes(attempts);
  expect(count(world, "publicationJournal")).toBe(1);
  expect(count(world, "workouts")).toBe(1);
});

it.each([false, true])("fences authorization at expiry when Firestore retries a write: %s", async retry => {
  const world = worldForWorker();
  world.db.beforeCommit(world.root + "/publicationJournal/", () => {
    world.fixture.now += 30_000;
    if (retry) return "retry";
  });
  expect(await (await world.request("sync", 10, { dispatch: 11 })).json())
    .toMatchObject({ state: "partial", issue: "interrupted" });
  expect(count(world, "publicationJournal")).toBe(retry ? 0 : 1);
  expect(count(world, "workouts")).toBe(retry ? 0 : 1);
  // Expiry is read as interrupted. It grants no new status mutation.
  expect(world.db.rows.get(world.root + "/manualStatus/workouts")).toMatchObject({ state: "running" });

  expect(await (await cancel(world, 11)).json())
    .toEqual({ cancellation: retry ? "cancelled" : "published-before-cancellation" });
  const attempts = world.transport.mock.calls.length;
  expect(await (await world.request("resume", 12, { dispatch: 13 })).json()).toMatchObject({ state: "completed" });
  if (!retry) expect(world.transport).toHaveBeenCalledTimes(attempts);
  expect(count(world, "workouts")).toBe(1);
  expect(count(world, "publicationJournal")).toBe(1);
});

it("records an authoritative Pause without losing a prior publication", async () => {
  const world = worldForWorker();
  world.db.beforeCommit(world.root + "/publicationJournal/", () => { world.fixture.now += 30_000; });
  await world.request("sync", 10, { dispatch: 11 });
  expect(await (await world.request("pause", 12)).json()).toMatchObject({ state: "paused" });
  expect(await (await cancel(world, 11)).json()).toEqual({ cancellation: "published-before-cancellation" });
  expect(lease(world)).toMatchObject({ enabled: false, fence: 2 });
  expect(count(world, "workouts")).toBe(1);
});

it("does not write a completion receipt for a superseded account binding", async () => {
  const world = worldForWorker();
  const admitted = await world.control.begin(world.fixture.owner.uid, "sync", manualRequest(10), new AbortController().signal, manualRequest(11));
  expect(admitted.run).toBeDefined();
  world.bind(false);
  await world.control.finish(admitted.run!, { state: "completed" });
  expect(await world.operations.status()).toMatchObject({ state: "running" });
  expect(lease(world)).toMatchObject({ enabled: true, fence: 1 });
});

it("does not acquire under a replacement binding after admission", async () => {
  const world = worldForWorker();
  const begin = world.control.begin;
  vi.spyOn(world.control, "begin").mockImplementationOnce(async (...args) => {
    const admitted = await begin(...args);
    const replacement = { ...world.fixture.binding, credentialVersion: "replacement-credential" };
    world.db.rows.set(world.bindingRef, {
      owner: world.fixture.owner, binding: replacement, continuity: replacement,
      claimKeyVersions: [replacement.claimKeyVersion],
    });
    return admitted;
  });
  await world.request("sync", 10, { dispatch: 11 });
  expect(world.transport).not.toHaveBeenCalled();
  expect(count(world, "workouts")).toBe(0);
});

it("reports unknown when the persisted binding cannot confirm cancellation", async () => {
  const world = worldForWorker();
  world.db.rows.delete(world.bindingRef);
  expect(await (await cancel(world, 11)).json()).toEqual({ cancellation: "unknown" });
  expect(count(world, "manualCommands")).toBe(0);
});
