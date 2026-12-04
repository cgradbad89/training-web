// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import { discoverGarminActivities, type GarminDiscoveryRequest } from "../discovery";
import { activity, discoveryRequest, Fixture, initialTime, response, tokenResponse } from "./fixtures";

const first = activity("9223372036854775807");
const second = activity("9007199254740993", "2040-01-02 23:00:00", "2040-01-03 04:00:00");
const third = activity("3", "2040-01-01 08:00:00", "2040-01-01 13:00:00");

function run(fixture: Fixture, request: GarminDiscoveryRequest = discoveryRequest, execution = fixture.execution()) {
  return discoverGarminActivities(fixture.client, execution, request, fixture.state, fixture.candidates);
}

describe("Garmin activity discovery coverage", () => {
  it("acknowledges an empty first page as complete without manufacturing publication success", async () => {
    const f = new Fixture();
    f.withPages({ 0: [] });
    const result = await run(f);
    expect(result).toEqual({
      coverage: "complete",
      progress: { cursor: 0, acknowledgedPages: 1, dispositions: { processed: 0, pending: 0, held: 0, retryable: 0 } },
    });
    expect(f.lastCompleteAt).toBe(initialTime);
    expect(f.offsets).toEqual(["0"]);
  });

  it("asks for a terminal empty page after a short page and keeps pending status separate", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    const result = await run(f);
    expect(result).toMatchObject({ coverage: "complete", progress: { cursor: 1, acknowledgedPages: 2, dispositions: { pending: 1 } } });
    expect(f.offsets).toEqual(["0", "1"]);
    expect(f.candidateWrites).toEqual(["9223372036854775807"]);
    const [request] = f.callLog.filter(req => req.method === "GET");
    const { pathname, searchParams } = new URL(request.url);
    expect(pathname).toBe("/activitylist-service/activities/search/activities");
    expect(Object.fromEntries(searchParams)).toEqual({
      startDate: "2040-01-01", endDate: "2040-01-03", start: "0", limit: "20",
      sortOrder: "desc", sortBy: "startLocal", excludeChildren: "true",
    });
  });

  it("brackets pages by local dates, advances by returned count, and preserves all int64 activity IDs", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first, second], 2: [third], 3: [] });
    f.disposition = "retryable";
    const result = await run(f, discoveryRequest, f.execution({ pageSize: 2 }));
    expect(result).toMatchObject({ coverage: "complete", progress: { cursor: 3, acknowledgedPages: 3, dispositions: { retryable: 3 } } });
    expect(f.offsets).toEqual(["0", "2", "3"]);
    expect(f.candidateWrites).toEqual(["9223372036854775807", "9007199254740993", "3"]);
  });

  it("deduplicates an identical row on one page and still advances by the raw row count", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first, first], 2: [] });
    f.disposition = "held";
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete", progress: { cursor: 2, dispositions: { held: 1 } } });
    expect(f.candidateWrites).toEqual(["9223372036854775807"]);
    expect([...f.pages.values()][0]).toMatchObject({ returnedCount: 2, uniqueClaimCount: 1 });
  });

  it.each([
    ["repeated page", [first, second], [first, second]],
    ["return of an earlier ID with conflicting clocks", [first], [activity("9223372036854775807", "2040-01-02 11:00:00")]],
    ["inverted order", [first], [third, second]],
    ["tied local timestamps straddling two pages", [first], [activity("2")]],
  ] as const)("holds an incomplete window for %s", async (_label, page, shifted) => {
    const f = new Fixture();
    f.withPages({ 0: [...page], [page.length]: [...shifted] });
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "incomplete", progress: { cursor: page.length } });
    expect(f.pages.size).toBe(1);
    expect(f.candidateWrites).toHaveLength(page.length);
    expect(f.lastCompleteAt).toBeUndefined();
  });

  it("validates all identities before making any durable disposition", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first, activity("9223372036854775807", "2040-01-03 08:29:59")] });
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "incomplete", progress: { cursor: 0 } });
    expect(f.candidateWrites).toHaveLength(0);
    expect(f.pages.size).toBe(0);
  });

  it.each([
    ["truncated JSON", "[" + first], ["non-array", "{}"], ["trailing comma", "[" + first + ",]"],
    ["duplicate identity field", "[" + first.replace('"activityId":', '"activityId":2,"activityId":') + "]"],
    ["escaped duplicate key", "[" + first.replace('"activityId":', '"activity\\u0049d":2,"activityId":') + "]"],
    ["quoted ID", "[" + activity('"9223372036854775807"') + "]"],
    ["decimal ID", "[" + activity("10.0") + "]"],
    ["exponent ID", "[" + activity("1e1") + "]"],
    ["outside the local window", "[" + activity("3", "2040-01-04 01:00:00") + "]"],
    ["invalid local date", "[" + activity("3", "2040-02-30 00:00:00") + "]"],
    ["invalid local time", "[" + activity("3", "2040-01-02 24:00:00") + "]"],
    ["malformed UTF-8", Uint8Array.of(91, 0xff, 93)],
    ["too many rows", "[" + [first, second].join(",") + "]"],
  ])("makes no progress on %s", async (_label, payload) => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : response(payload);
    await expect(run(f, discoveryRequest, f.execution({ pageSize: 1 }))).resolves.toMatchObject({
      coverage: "incomplete", reason: "response", progress: { cursor: 0, acknowledgedPages: 0 },
    });
    expect(f.pages.size).toBe(0);
    expect(f.receipts.size).toBe(0);
  });

  it("does not accept a partial HTTP response as an empty terminal page", async () => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : response("[]", 206);
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "http" });
    expect(f.lastCompleteAt).toBeUndefined();
  });

  it.each([
    { startDate: "2040-02-30" }, { startDate: "2040-01-04" }, { overlapStart: "2040-01-03" },
    { overlapStart: "2039-12-01" }, { endDate: "2040-01-03T00:00:00Z" },
    { endDate: "2040-01-03&offset=99" },
  ])("validates the frozen provider-local date window %j before state or network work", async override => {
    const f = new Fixture();
    await expect(run(f, { ...discoveryRequest, window: { ...discoveryRequest.window, ...override } }))
      .resolves.toMatchObject({ coverage: "incomplete", reason: "input" });
    expect(f.jobs.size).toBe(0);
    expect(f.callLog).toHaveLength(0);
  });

  it("rejects a nonzero initial offset and an unsafe request epoch", async () => {
    const f = new Fixture();
    await expect(run(f, { ...discoveryRequest, initialCursor: 1 as 0 })).resolves.toMatchObject({ reason: "input" });
    await expect(run(f, { ...discoveryRequest, requestEpoch: "../other" })).resolves.toMatchObject({ reason: "input" });
    expect(f.callLog).toHaveLength(0);
  });

  it("returns incomplete at the page cap and resumes from the acknowledged cursor", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [second], 2: [] });
    await expect(run(f, discoveryRequest, f.execution({ pages: 1 }))).resolves.toMatchObject({
      coverage: "incomplete", reason: "budget", progress: { cursor: 1, acknowledgedPages: 1 },
    });
    expect(f.lastCompleteAt).toBeUndefined();
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete", progress: { cursor: 2, acknowledgedPages: 3 } });
    expect(f.offsets).toEqual(["0", "1", "2"]);
  });

  it("never accepts a state adapter acknowledgment with a nonprogressing cursor", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first] });
    const state = {
      ...f.state,
      advance: async (...args: Parameters<typeof f.state.advance>) => {
        const returned = await f.state.advance(...args);
        return { ...returned, cursor: 0 };
      },
    };
    await expect(discoverGarminActivities(f.client, f.execution(), discoveryRequest, state, f.candidates))
      .resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
  });
});

describe("Garmin durable receipt recovery", () => {
  it.each([
    { mutation: "open", failure: "after", offsets: ["0", "1"] },
    { mutation: "pin", failure: "after", offsets: ["0", "0", "1"] },
    { mutation: "candidate", failure: "before", offsets: ["0", "0", "1"] },
    { mutation: "candidate", failure: "after", offsets: ["0", "0", "1"] },
    { mutation: "page", failure: "before", offsets: ["0", "0", "1"] },
    { mutation: "page", failure: "after", offsets: ["0", "1"] },
    { mutation: "advance", failure: "before", offsets: ["0", "1"] },
    { mutation: "advance", failure: "after", offsets: ["0", "1"] },
  ] as const)("rereads after $mutation write fails $failure commit", async ({ mutation, failure, offsets }) => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    f.failures.set(mutation, failure);
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
    expect(f.lastCompleteAt).toBeUndefined();
    f.fence++;
    await expect(run(f)).resolves.toMatchObject({
      coverage: "complete", progress: { cursor: 1, acknowledgedPages: 2, dispositions: { pending: 1 } },
    });
    expect(f.candidateWrites).toEqual(["9223372036854775807"]);
    expect(f.offsets).toEqual(offsets);
    expect(f.pages.size).toBe(2);
  });

  it("recovers a committed terminal advance even when its return was lost", async () => {
    const f = new Fixture();
    f.withPages({ 0: [] });
    f.failures.set("advance", "after");
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
    expect(f.lastCompleteAt).toBe(initialTime);
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete", progress: { acknowledgedPages: 1 } });
    expect(f.offsets).toEqual(["0"]);
  });

  it("holds if a reread changes after candidate disposition and before receipt acknowledgment", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    f.failures.set("page", "before");
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
    f.withPages({ 0: [second], 1: [] });
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "incomplete", progress: { cursor: 0 } });
    expect(f.candidateWrites).toEqual(["9223372036854775807"]);
    expect(f.pages.size).toBe(0);
  });

  it("rejects a stale worker that tries to advance a durable page", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    const stale = f.execution();
    f.onMutation = name => {
      if (name === "advance") f.fence++;
    };
    await expect(run(f, discoveryRequest, stale)).resolves.toMatchObject({
      coverage: "incomplete", reason: "lease", progress: { cursor: 0, acknowledgedPages: 0 },
    });
    expect(f.pages.size).toBe(1);
    await expect(run(f, discoveryRequest, stale)).resolves.toMatchObject({ reason: "lease" });
    expect(f.offsets).toEqual(["0"]);
    f.onMutation = undefined;
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete" });
    expect(f.offsets).toEqual(["0", "1"]);
  });

  it("requires verified credential and claim-key continuity before a takeover resumes", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    f.failures.set("page", "after");
    await run(f);
    f.fence++;
    f.binding = { ...f.binding, credentialVersion: "credential-b", claimKeyVersion: "claim-b" };
    await expect(run(f)).resolves.toMatchObject({ reason: "continuity" });
    f.continuity = f.binding;
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete" });
    expect(f.offsets).toEqual(["0", "1"]);
    expect(f.credentialReads).toEqual(["credential-a", "credential-b"]);
  });

  it("prevents a changed window or policy from reusing an existing epoch", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    await run(f, discoveryRequest, f.execution({ pages: 1 }));
    await expect(run(f, { ...discoveryRequest, window: { ...discoveryRequest.window, endDate: "2040-01-04" } }))
      .resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
    f.policyVersion = "policy-b";
    await expect(run(f)).resolves.toMatchObject({ coverage: "incomplete", reason: "state" });
    expect(f.offsets).toEqual(["0"]);
  });

  it("allows a later request epoch to revisit the same window without reusing page receipts", async () => {
    const f = new Fixture();
    f.withPages({ 0: [first], 1: [] });
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete" });
    await expect(run(f)).resolves.toMatchObject({ coverage: "complete" });
    expect(f.offsets).toEqual(["0", "1"]);
    await expect(run(f, { ...discoveryRequest, requestEpoch: "epoch-b" })).resolves.toMatchObject({ coverage: "complete" });
    expect(f.offsets).toEqual(["0", "1", "0", "1"]);
    expect(f.jobs.size).toBe(2);
    expect(f.pages.size).toBe(4);
  });

  it("coalesces discovery through one active slot per owner and category", async () => {
    const f = new Fixture();
    const gate = Promise.withResolvers<void>();
    f.transport = async req => {
      if (req.method === "POST") return tokenResponse();
      await gate.promise;
      return response("[]");
    };
    const active = run(f);
    await vi.waitFor(() => expect(f.offsets).toEqual(["0"]));
    const secondWorker = run(f);
    await expect(secondWorker).resolves.toMatchObject({ coverage: "incomplete", reason: "busy" });
    gate.resolve();
    await expect(active).resolves.toMatchObject({ coverage: "complete" });
    expect(f.offsets).toEqual(["0"]);
  });
});
