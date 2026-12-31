// @vitest-environment node

import "@/lib/__tests__/productionDeployment";
import { describe, expect, it, vi } from "vitest";
import { GET as disabledGet, POST as disabledPost } from "@/app/api/garmin/workouts/route";
import { manualRequest, manualWorld, ownerOrigin } from "./manualWorkoutFixtures";
import { hasSingleGarminReplayClaim } from "../replayEvidence";
import { response, scope } from "./fixtures";
import { decoded } from "./publicationFixtures";

vi.mock("@/lib/hubOwnerAuth", () => ({ verifyHubOwner: async () => ({ ok: true, uid: "fixture-owner" }) }));

const status = (result: Response) => result.json() as Promise<Record<string, unknown>>;

function ownerGet(world: ReturnType<typeof manualWorld>) {
  return world.routes.GET(new Request(`${ownerOrigin}/api/garmin/workouts`, { headers: { Authorization: "Bearer owner" } }));
}

describe("P12 disabled production route and authenticated owner controls", () => {
  it("returns a private disabled response with no runtime composition", async () => {
    const url = `${ownerOrigin}/api/garmin/workouts`;
    const get = await disabledGet(new Request(url));
    const post = await disabledPost(new Request(url, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "sync", requestId: manualRequest(1) }) }));
    for (const reply of [get, post]) {
      expect(reply.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await status(reply)).toEqual({ state: "disabled" });
    }
  });

  it("denies unauthorized, cross-owner, cross-origin and caller-owned configuration", async () => {
    const world = manualWorld();
    const denied = [
      await world.request("sync", 1, { token: "none" }),
      await world.request("sync", 2, { token: "other" }),
      await world.request("sync", 3, { origin: "https://foreign.invalid" }),
      await world.request("sync", 4, { fields: { uid: "other", startDate: "1900-01-01", url: "https://wrong.invalid", apiKey: "secret" } }),
      await world.request("resume", 5, { fields: { requestId: "x".repeat(1024) } }),
    ];
    expect(denied.map(reply => reply.status)).toEqual([401, 403, 403, 400, 400]);
    expect(denied.every(reply => reply.headers.get("Cache-Control") === "private, no-store")).toBe(true);
    expect(world.transport).not.toHaveBeenCalled();
    world.db.rows.delete(world.bindingRef);
    expect(await status(await ownerGet(world))).toEqual({ state: "disconnected" });
  });
});

describe("P12 durable synchronization", () => {
  it("persists admission before the first dispatch and retains private publication on replay", async () => {
    const world = manualWorld();
    world.transport.mockImplementation(async request => {
      const active = world.db.rows.get(`${world.root}/syncState/workouts`);
      expect(active).toMatchObject({ enabled: true, executionId: expect.any(String), fence: 1 });
      expect([...world.db.rows.keys()].some(key => key.includes("/manualCommands/"))).toBe(true);
      return world.baseTransport(request);
    });
    const completed = await status(await world.request("sync", 1));
    expect(completed).toEqual({ state: "completed", lastSuccessAt: world.fixture.now, lastAttemptAt: world.fixture.now });
    expect(await status(await world.request("sync", 1))).toEqual(completed);
    expect(world.transport).toHaveBeenCalledTimes(6);
    expect(world.decode).toHaveBeenCalledTimes(1);
    expect(world.stored.size).toBe(1);
    expect([...world.db.rows.keys()].filter(key => key.startsWith(`${world.root}/workouts/`))).toHaveLength(1);
    expect([...world.db.rows.keys()].some(key => key.startsWith("users/"))).toBe(false);
  });

  it("accepts one stable mapping and its reserved alias after same-command replay", async () => {
    const world = manualWorld();
    const rows = (collection: string) => [...world.db.rows.keys()].filter(path => path.startsWith(`${world.root}/${collection}/`));
    const evidence = () => ({
      activityMappingKeys: rows("activityMappings").map(path => path.split("/").at(-1)!),
      claims: rows("workoutClaims").length,
      journalEntries: rows("publicationJournal").length,
      stagedGenerations: rows("stagedGenerations").length,
    });
    expect(await status(await world.request("sync", 1))).toMatchObject({ state: "completed" });
    const before = evidence();
    expect(await status(await world.request("sync", 1))).toMatchObject({ state: "completed" });
    expect(evidence()).toEqual(before);
    expect(hasSingleGarminReplayClaim(before)).toBe(true);
    expect(hasSingleGarminReplayClaim({ ...before, activityMappingKeys: ["first", "second"] })).toBe(false);
    expect(hasSingleGarminReplayClaim({ ...before, activityMappingKeys: [...before.activityMappingKeys, "duplicate"] })).toBe(false);
    expect(hasSingleGarminReplayClaim({ ...before, claims: 2 })).toBe(false);
    expect(world.transport).toHaveBeenCalledTimes(6);
    expect(world.stored.size).toBe(1);
  });

  it("uses US Eastern today by default and keeps a server-pinned window on resume", async () => {
    const signal = new AbortController().signal;
    const rolling = manualWorld();
    rolling.fixture.now = Date.parse("2024-11-09T02:00:00Z");
    const first = await rolling.control.begin(scope.uid, "sync", manualRequest(1), signal);
    expect(first.run?.request.window).toEqual({ startDate: "2024-11-07", endDate: "2024-11-08", overlapStart: "2024-11-07" });

    const pinned = manualWorld({ fixedEndDate: "2024-10-31" });
    const admitted = await pinned.control.begin(scope.uid, "sync", manualRequest(1), signal);
    expect(admitted.run?.request.window).toEqual({ startDate: "2024-10-30", endDate: "2024-10-31", overlapStart: "2024-10-30" });
    await pinned.control.begin(scope.uid, "pause", manualRequest(2), signal);
    pinned.fixture.now += 86_400_000;
    const resumed = await pinned.control.begin(scope.uid, "resume", manualRequest(3), signal);
    expect(resumed.run?.request).toEqual(admitted.run?.request);
    expect(resumed.run?.authority.fence).not.toEqual(admitted.run?.authority.fence);
  });

  it("rejects impossible and future pinned dates without provider dispatch", async () => {
    expect(() => manualWorld({ fixedEndDate: "2024-02-30" })).toThrow();
    const future = manualWorld({ fixedEndDate: "2024-11-09" });
    await expect(future.control.begin(scope.uid, "sync", manualRequest(1), new AbortController().signal))
      .rejects.toMatchObject({ code: "policy" });
    expect(future.transport).not.toHaveBeenCalled();
    expect([...future.db.rows.keys()]).toEqual([future.bindingRef]);
  });

  it("fences an in-flight candidate on pause and resumes its durable queue without duplicate dispatch", async () => {
    const world = manualWorld();
    const atDecode = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    world.decode.mockImplementationOnce(async () => {
      atDecode.resolve();
      await release.promise;
      return { verifiedOutdoor: true, result: decoded() };
    });
    const pending = world.request("sync", 1).then(status);
    await Promise.race([atDecode.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
    expect(await status(await world.request("sync", 1))).toMatchObject({ state: "running" });
    expect(await status(await world.request("sync", 2))).toMatchObject({ state: "running" });
    expect(await status(await world.request("pause", 3))).toMatchObject({ state: "paused" });
    release.resolve();
    expect(await pending).toMatchObject({ state: "paused" });
    expect(world.stored.size).toBe(0);
    expect(await status(await world.request("resume", 4))).toMatchObject({ state: "completed", lastSuccessAt: world.fixture.now });
    expect(await status(await world.request("sync", 2))).toMatchObject({ state: "completed" });
    expect(world.transport.mock.calls.filter(([req]) => new URL(req.url).searchParams.has("start"))).toHaveLength(2);
    expect(world.decode).toHaveBeenCalledTimes(2);
    expect(world.stored.size).toBe(1);
  });

  it("holds unverified continuity and preserves provider cooldown across receipt attempts", async () => {
    const world = manualWorld();
    world.bind(false);
    expect(await status(await world.request("sync", 1))).toEqual({ state: "failed", issue: "connection" });
    expect(world.transport).not.toHaveBeenCalled();
    world.bind();
    world.transport.mockResolvedValueOnce(response("", 429, "text/plain", { "Retry-After": "5" }));
    const nextAttemptAt = world.fixture.now + 5_000;
    expect(await status(await world.request("sync", 2))).toMatchObject({ state: "partial", issue: "cooldown", nextAttemptAt });
    expect(await status(await world.request("resume", 3))).toMatchObject({ issue: "cooldown", nextAttemptAt });
    expect(world.transport).toHaveBeenCalledTimes(1);
    world.fixture.now = nextAttemptAt;
    expect(await status(await world.request("resume", 4))).toMatchObject({ state: "completed", lastSuccessAt: nextAttemptAt });
  });

  it("recovers after an admission commit loses its acknowledgement", async () => {
    const world = manualWorld();
    world.db.loseAck();
    expect((await world.request("sync", 1)).status).toBe(503);
    expect(world.transport).not.toHaveBeenCalled();
    expect(await status(await world.request("sync", 1))).toMatchObject({ state: "running" });
    world.fixture.now += 31_000;
    expect(await status(await ownerGet(world))).toMatchObject({ state: "partial", issue: "interrupted" });
    expect(await status(await world.request("resume", 2))).toMatchObject({ state: "completed" });
    expect(world.decode).toHaveBeenCalledTimes(1);
  });

  it("holds an unavailable original without producing a successful sync marker", async () => {
    const world = manualWorld();
    world.transport.mockImplementation(req => req.url.includes("/download-service/") ?
      Promise.resolve(response("", 404)) : world.baseTransport(req));
    const expected = { state: "partial", issue: "review", lastAttemptAt: world.fixture.now };
    expect(await status(await world.request("sync", 1))).toEqual(expected);
    expect(await status(await ownerGet(world))).toEqual(expected);
    const candidates = [...world.db.rows].filter(([path]) => path.includes("/candidates/"));
    expect(candidates.map(([, row]) => row)).toEqual([expect.objectContaining({ state: "held", holdReason: "provider-unavailable" })]);
    expect(world.decode).not.toHaveBeenCalled();
    expect(world.stored.size).toBe(0);
  });

  it("performs a pause and resume without dispatch when no job is active", async () => {
    const world = manualWorld();
    expect(await status(await world.request("pause", 1))).toEqual({ state: "paused" });
    expect(await status(await world.request("resume", 2))).toEqual({ state: "idle" });
    expect(world.transport).not.toHaveBeenCalled();
    const repeat = new Request(`${ownerOrigin}/api/garmin/workouts?uid=other`, { headers: { Authorization: "Bearer owner" } });
    expect((await world.routes.GET(repeat)).status).toBe(400);
    expect((await world.request("resume", 3, { fields: { requestId: manualRequest(1) } })).status).toBe(400);
  });
});
