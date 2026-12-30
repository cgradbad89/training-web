// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { POST } from "./route";
import { createRoutineManualRoute, type RoutineRouteCommand, type RoutineRouteResult } from "./routeComposition";

const origin = "https://training.synthetic.test";
const path = "/api/garmin/workouts/manual";
const ref = "correct_fixture_reference_is_opaque_123";
const at = Date.UTC(2026, 11, 13);
const ownerUid = "fixture-owner";
const accountLineage = "fixture-account";
const epoch = "fixture-epoch";
const executionTarget = "fixture-private-worker";
const activityId = "9223372036854775807";
const requestId = "30246e30-2310-4320-b9de-5ca1b24b62cc";
const dispatchId = "30b06e30-2310-4320-b9de-5ca1b24b6299";
const epochOpensAt = at - 1000;
const epochEndsAt = at + 60_000;
const deadline = at + 1000;
const keys = generateKeyPairSync("ed25519");
function envelope(index?: number, value?: unknown, prefix = "") {
  const data: unknown[] = ["training-web/routine-manual-selection/v1", ref, ownerUid, accountLineage, epoch,
    activityId, at - 86_400_000, requestId, dispatchId, executionTarget, epochOpensAt, deadline, at - 500];
  if (index !== undefined) data[index] = value;
  const bytes = Buffer.from(prefix + JSON.stringify(data));
  return bytes.toString("base64url") + "." + sign(null, bytes, keys.privateKey).toString("base64url");
}
function request(body: unknown = { selectionRef: ref }, options: { from?: string; url?: string; auth?: string; signal?: AbortSignal } = {}) {
  return new Request(options.url ?? origin + path, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: options.from ?? origin, "content-type": "application/json",
      authorization: options.auth ?? "Bearer synthetic", "sec-fetch-site": "same-origin" }, signal: options.signal });
}
function fixture() {
  let time = at;
  let stored: unknown = envelope();
  let caller = ownerUid;
  let resolves = 0;
  let auths = 0;
  let authSignal: AbortSignal | undefined;
  let onResolve = () => {};
  const dispatched: RoutineRouteCommand[] = [];
  let work: (signal: AbortSignal) => Promise<RoutineRouteResult> = async () => ({ status: "completed" });
  const route = createRoutineManualRoute({ origin, ownerUid, accountLineage, epoch, epochOpensAt, epochEndsAt, executionTarget,
    authorityKey: keys.publicKey, now: () => time,
    owner: async (_request, signal) => { auths++; authSignal = signal; return { ok: true, uid: caller }; },
    resolveSelection: async (reference, signal) => {
      expect(signal.aborted).toBe(false);
      resolves++;
      onResolve();
      return reference === ref ? stored : undefined;
    },
    dispatch: async (selected, signal) => {
      expect(Object.isFrozen(selected)).toBe(true);
      dispatched.push(selected);
      return work(signal);
    },
  });
  return { route, dispatched, counts: () => [auths, resolves, dispatched.length],
    time: (value: number) => { time = value; }, owner: (value: string) => { caller = value; },
    requestSignal: () => authSignal, onResolve: (callback: () => void) => { onResolve = callback; },
    selection: (value: unknown) => { stored = value; }, work: (body: typeof work) => { work = body; } };
}

describe("separate dormant routine owner POST", () => {
  it("exports a permanently closed production route with no installed runtime", async () => {
    const result = await POST(request());
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ status: "disabled" });
    expect(result.headers.get("cache-control")).toContain("no-store");
  });

  it("only dispatches the exact immutable signed command and redacts all returned data", async () => {
    const f = fixture();
    f.work(async () => ({ status: "completed", generation: "must-not-return", activityId }));
    const result = await f.route(request());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ status: "completed" });
    expect(f.dispatched).toEqual([{ ownerUid, accountLineage, epoch, activityId,
      workoutStartMs: at - 86_400_000, requestId, dispatchId, executionTarget, deadline }]);
  });

  it("blocks cross-origin, old pilot path, missing auth, other owners, and caller fields before selection", async () => {
    const f = fixture();
    expect((await f.route(request(undefined, { from: "https://different.test" }))).status).toBe(403);
    expect((await f.route(request(undefined, { url: origin + "/api/garmin/workouts" }))).status).toBe(403);
    expect((await f.route(request(undefined, { auth: "Basic fixture" }))).status).toBe(401);
    for (const body of [{}, { selectionRef: ref, activityId }, '{"selectionRef":"other","selectionRef":"' + ref + '"}', "x".repeat(200)]) {
      expect((await f.route(request(body))).status).toBe(400);
    }
    f.owner("another-owner");
    expect((await f.route(request())).status).toBe(403);
    expect(f.counts()).toEqual([5, 0, 0]);
  });

  it("rejects unresolved, expired, tampered or officially signed wrong-bound selections", async () => {
    const f = fixture();
    for (const wrong of [undefined, envelope(1, "wrong-ref"), envelope(2, "other-owner"), envelope(3, "wrong-account"),
      envelope(4, "wrong-epoch"), envelope(5, 5), envelope(6, at + 1), envelope(9, "wrong-target"), envelope(10, at),
      envelope(11, at), envelope(11, epochEndsAt + 1), envelope(12, at + 1), envelope() + "a"]) {
      f.selection(wrong);
      const outcome = await f.route(request());
      expect(outcome.status).toBe(409);
      expect(await outcome.json()).toEqual({ status: "review" });
    }
    expect(f.dispatched).toHaveLength(0);
  });

  it("rejects both a BOM-prefixed request and a correctly signed noncanonical selection", async () => {
    const f = fixture();
    expect((await f.route(request("\uFEFF" + JSON.stringify({ selectionRef: ref })))).status).toBe(400);
    f.selection(envelope(undefined, undefined, "\uFEFF"));
    expect((await f.route(request())).status).toBe(409);
    expect(f.dispatched).toHaveLength(0);
  });

  it("does not dispatch after admission expiry/abort or retry/accept late and uncertain work", async () => {
    const alreadyClosed = fixture();
    alreadyClosed.time(epochEndsAt);
    expect((await alreadyClosed.route(request())).status).toBe(404);
    expect((await alreadyClosed.route(request(undefined, { signal: AbortSignal.abort() }))).status).toBe(404);
    expect(alreadyClosed.counts()).toEqual([0, 0, 0]);
    const f = fixture();
    f.work(async () => { f.time(deadline); return { status: "completed" }; });
    expect(await (await f.route(request())).json()).toEqual({ status: "pending" });
    expect(f.dispatched).toHaveLength(1);
    expect((await f.route(request())).status).toBe(409);
    expect(f.dispatched).toHaveLength(1);
    const uncertain = fixture();
    uncertain.work(async () => { throw Error("synthetic unknown commit with private data"); });
    expect(await (await uncertain.route(request())).json()).toEqual({ status: "pending" });
    expect(uncertain.dispatched).toHaveLength(1);
  });

  it("finishes a signed six-second execution even after the five-second parsing and auth signal expires", async () => {
    const f = fixture();
    const signedDeadline = at + 12_000;
    f.selection(envelope(11, signedDeadline));
    f.work(async signal => {
      await new Promise(resolve => setTimeout(resolve, 5100));
      f.time(at + 6000);
      expect(f.requestSignal()?.aborted).toBe(true);
      expect(signal.aborted).toBe(false);
      return { status: "completed" };
    });
    expect(await (await f.route(request())).json()).toEqual({ status: "completed" });
    expect(f.dispatched).toMatchObject([{ deadline: signedDeadline }]);
  }, 9000);

  it("refuses a selection that finishes parsing too late even with a later signed deadline", async () => {
    const f = fixture();
    f.selection(envelope(11, at + 12_000));
    f.onResolve(() => f.time(at + 5000));
    expect(await (await f.route(request())).json()).toEqual({ status: "review" });
    expect(f.dispatched).toHaveLength(0);
  });

  it("keeps the signed timer and caller disconnect on the execution signal", async () => {
    for (const abort of ["signed-deadline", "disconnect"]) {
      const f = fixture(), caller = new AbortController();
      f.selection(envelope(11, at + 30));
      f.work(signal => new Promise(resolve => {
        signal.addEventListener("abort", () => resolve({ status: "completed" }), { once: true });
        if (abort === "disconnect") caller.abort();
      }));
      expect(await (await f.route(request(undefined, { signal: caller.signal }))).json()).toEqual({ status: "pending" });
      expect(f.dispatched).toHaveLength(1);
    }
  });
});
