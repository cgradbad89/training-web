// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { expect, it, vi } from "vitest";
import { POST } from "./route";
import { createManualActivityRoute } from "./routeComposition";
import { dispatchManualActivity } from "@/services/manualActivityMediationClient";
const origin = "https://fixture.invalid";
const command = { action: "delete", workoutId: "manual_f4137838-6438-49da-84ba-90c7de96838a",
  expectedRevision: "2026-12-12T16:00:00.123456789Z" } as const;
const request = (site = origin) => new Request(origin + "/api/manual-activities/guarded", {
  method: "POST", headers: { origin: site, "content-type": "application/json", authorization: "Bearer test" },
  body: JSON.stringify(command),
});
it("actual export stays disabled; rollback off preserves legacy without token/network", async () => {
  expect(await (await POST(request())).json()).toEqual({ status: "disabled" });
  const legacy = vi.fn(async () => 42), token = vi.fn(async () => "test");
  expect(await dispatchManualActivity({ capability: "off", legacy, token })).toEqual({ mode: "legacy", value: 42 });
  expect(legacy).toHaveBeenCalledOnce();
  expect(token).not.toHaveBeenCalled();
});
it("only exact same-origin verified owner request reaches executor", async () => {
  const execute = vi.fn(async () => "deleted" as const);
  const verifyOwner = vi.fn().mockResolvedValueOnce({ ok: true, uid: "other" }).mockResolvedValueOnce({ ok: true, uid: "owner" });
  const route = createManualActivityRoute({ origin, expectedUid: "owner", execute, verifyOwner });
  expect((await route(request("https://other.invalid"))).status).toBe(403);
  expect((await route(request())).status).toBe(403);
  expect(await (await route(request())).json()).toEqual({ status: "deleted" });
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.any(Request), command);
});
it("ambiguity, stale/held, and unknown capability never fall back", async () => {
  const legacy = vi.fn(async () => 42), token = vi.fn(async () => "test");
  const send = vi.fn<typeof fetch>().mockRejectedValueOnce(Error("lost acknowledgement"))
    .mockResolvedValueOnce(Response.json({ status: "blocked" }, { status: 409 }));
  for (const capability of ["guarded", "guarded", "unknown"] as const) {
    await expect(dispatchManualActivity({ capability, legacy, token, command, request: send })).rejects.toThrow("refresh");
  }
  expect(send).toHaveBeenCalledTimes(2);
  expect(legacy).not.toHaveBeenCalled();
});
it("cancels a stalled guarded token and ignores a late rejection", async () => {
  const stop = new AbortController();
  const legacy = vi.fn(async () => 42), send = vi.fn<typeof fetch>();
  let rejectToken!: (reason: Error) => void;
  const token = () => new Promise<string>((_resolve, reject) => { rejectToken = reject; });
  const result = dispatchManualActivity({ capability: "guarded", legacy, token, command, request: send, signal: stop.signal });
  const rejected = expect(result).rejects.toThrow("refresh");
  await Promise.resolve();
  stop.abort();
  await rejected;
  rejectToken(Error("late synthetic token failure"));
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  expect(legacy).not.toHaveBeenCalled();
});

it("reads only the owner canonical editable projection and binds its immutable revision", async () => {
  const { createManualActivityReview } = await import("@/services/manualActivityReview.server");
  const { readManualActivityReview } = await import("@/services/manualActivityMediationClient");
  const { GET } = await import("./route");
  const url = origin + "/api/manual-activities/guarded?workoutId=" + command.workoutId;
  expect((await GET(new Request(url))).status).toBe(404);
  const read = vi.fn(async () => ({ row: { entrySource: "manual", workoutId: command.workoutId, activityType: "running",
    durationSeconds: 1800, startDate: new Date("2026-12-12T16:00:00Z"), distanceMiles: 3, customTitle: "New",
    linkedSecret: "must-not-return" }, stamp: { seconds: 1797091200, nanoseconds: 123 } }));
  const route = createManualActivityReview({ read, origin, expectedUid: "owner", timeZone: "America/New_York",
    authenticate: async () => ({ ok: true, uid: "owner" }) });
  expect((await route(new Request(url, { headers: { origin: "https://other.invalid" } }))).status).toBe(403);
  const review = await readManualActivityReview(command.workoutId, async () => "fixture", new AbortController().signal,
    (path, options) => route(new Request(origin + path, options)));
  expect(read).toHaveBeenCalledExactlyOnceWith("owner", command.workoutId);
  expect(review.input).toMatchObject({ localDate: "2026-12-12", localTime: "11:00", title: "New" });
  expect(JSON.stringify(review)).not.toContain("must-not-return");
  expect(review.revision).toMatch(/\.000000123Z$/);
  expect(Object.isFrozen(review.input)).toBe(true);
  const legacy = vi.fn();
  const post = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "blocked" }, { status: 409 }));
  await expect(dispatchManualActivity({ capability: "guarded", legacy, token: async () => "fixture", request: post,
    command: { ...command, expectedRevision: review.revision } })).rejects.toThrow("refresh");
  expect(JSON.parse(String(post.mock.calls[0][1]?.body)).expectedRevision).toBe(review.revision);
  expect(legacy).not.toHaveBeenCalled();
});

it("accepts only an exact reviewed manual-create draft from the pinned same-origin owner", async () => {
  const { createManualStandaloneCreate } = await import("@/services/manualStandaloneCreate.server");
  const draft = { action: "create", workoutId: command.workoutId, input: {
    kind: "outdoor_run", localDate: "2026-12-12", localTime: "11:00", durationSeconds: 1800,
    distanceMiles: 3, avgHeartRate: null, calories: null, notes: null, title: "Fixture",
  } } as const;
  const send = (data: unknown, site = origin) => new Request(origin + "/api/manual-activities/guarded", {
    method: "POST", headers: { origin: site, "content-type": "application/json", authorization: "Bearer fixture" },
    body: JSON.stringify(data),
  });
  const write = vi.fn();
  const create = createManualStandaloneCreate({ timeZone: "America/New_York",
    now: () => Date.parse("2026-12-13T00:00:00Z"), owner: async () => ({ ok: true, uid: "owner" }),
    transact: async (_uid, _id, run) => run({ read: async () => ({ exists: false, marker: "native-selected" }), create: write }),
  });
  const verifyOwner = vi.fn().mockResolvedValue({ ok: true, uid: "owner" });
  const route = createManualActivityRoute({ origin, expectedUid: "owner", verifyOwner, execute: async () => "blocked", create });
  expect((await POST(send(draft))).status).toBe(404);
  expect((await route(send(draft, "https://other.invalid"))).status).toBe(403);
  verifyOwner.mockResolvedValueOnce({ ok: true, uid: "other" });
  expect((await route(send(draft))).status).toBe(403);
  expect((await route(send({ ...draft, workoutId: "native-selected" }))).status).toBe(400);
  expect((await route(send({ ...draft, input: { ...draft.input, provider: "healthkit" } }))).status).toBe(400);
  expect(write).not.toHaveBeenCalled();
  const response = await route(send(draft));
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ status: "created" });
  expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workoutId: draft.workoutId, source: "manual" }));
  const legacy = vi.fn();
  const unknown = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "unavailable" }, { status: 503 }));
  await expect(dispatchManualActivity({ capability: "guarded", command: draft, request: unknown,
    legacy, token: async () => "fixture" })).rejects.toThrow("refresh");
  expect(unknown).toHaveBeenCalledOnce();
  expect(legacy).not.toHaveBeenCalled();
});
