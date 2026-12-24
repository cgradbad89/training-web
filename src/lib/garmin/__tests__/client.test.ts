// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import { GarminFailure } from "../execution";
import { garminHttpsTransport } from "../client";
import { activityId } from "../providerResponses";
import { Fixture, fixtureKey, initialTime, jwt, response, scope, tokenResponse } from "./fixtures";

const { httpsRequest } = vi.hoisted(() => ({ httpsRequest: vi.fn() }));
vi.mock("node:https", () => ({ request: httpsRequest }));

const origin = "https://personal.connectapi.garmin.com";
const tokenPath = "/personalapitoken-service/personal-api/personal-api-key/token";
const typesPath = "/activity-service/activity/activityTypes/simple";
const ref = { ...scope, activityId: activityId("9223372036854775807") };

describe("Garmin private client authentication", () => {
  it("accepts bounded plain-text JWT and reuses it without using its subject", async () => {
    const f = new Fixture();
    const token = jwt();
    f.transport = async req => req.method === "POST" ? tokenResponse(" \n" + token + "\r\n") : response('[{"key":"running","parent":null}]');
    await expect(f.client.activityTypes(f.execution())).resolves.toEqual([{ key: "running", parent: null }]);
    await f.client.activityTypes(f.execution());
    expect(f.callLog.map(({ method, url, authorization, redirect }) => ({ method, url, authorization, redirect }))).toEqual([
      { method: "POST", url: origin + tokenPath, authorization: `ApiKey ${fixtureKey}`, redirect: "error" },
      { method: "GET", url: origin + typesPath, authorization: `Bearer ${token}`, redirect: "error" },
      { method: "GET", url: origin + typesPath, authorization: `Bearer ${token}`, redirect: "error" },
    ]);
  });

  it.each([
    ["empty", ""], ["bad signature encoding", jwt().split(".").slice(0, 2).join(".") + ".#"],
    ["JSON wrapper", JSON.stringify({ token: jwt() })], ["expired", jwt(initialTime)],
    ["invalid UTF-8", Uint8Array.of(0xff)], ["oversized", "x".repeat(8193)],
  ])("rejects a %s token without issuing a resource request", async (name, body) => {
    const f = new Fixture();
    f.transport = async () => response(body, 200, "text/plain");
    const execution = f.execution();
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: name === "oversized" ? "budget" : "token" });
    expect(f.usage.get(execution.authority.executionId)?.attempts).toBe(1);
    expect(f.callLog).toHaveLength(1);
  });

  it("coordinates concurrent initial exchange and expiry renewal", async () => {
    const f = new Fixture();
    let exchanges = 0;
    const held = Promise.withResolvers<void>();
    f.transport = async req => {
      if (req.method === "POST") {
        exchanges++;
        await held.promise;
        return tokenResponse(jwt(f.now + 120_000, String(exchanges)));
      }
      return response("[]");
    };
    const early = [f.client.activityTypes(f.execution()), f.client.activityTypes(f.execution())];
    await vi.waitFor(() => expect(exchanges).toBe(1));
    held.resolve();
    await Promise.all(early);
    f.now += 61_000;
    await Promise.all([f.client.activityTypes(f.execution()), f.client.activityTypes(f.execution())]);
    expect(exchanges).toBe(2);
    expect(f.callLog.filter(req => req.method === "GET").map(req => req.authorization)).toEqual([
      `Bearer ${jwt(initialTime + 120_000, "1")}`, `Bearer ${jwt(initialTime + 120_000, "1")}`,
      `Bearer ${jwt(f.now + 120_000, "2")}`, `Bearer ${jwt(f.now + 120_000, "2")}`,
    ]);
  });

  it("coordinates one 401 exchange and replay across concurrent failures", async () => {
    const f = new Fixture();
    const first = jwt(initialTime + 120_000, "first");
    const second = jwt(initialTime + 120_000, "second");
    let exchanges = 0;
    f.transport = async req => req.method === "POST"
      ? tokenResponse(++exchanges === 1 ? first : second)
      : response("[]", req.authorization.endsWith(first) ? 401 : 200);
    await Promise.all([f.client.activityTypes(f.execution()), f.client.activityTypes(f.execution())]);
    expect(exchanges).toBe(2);
    expect(f.callLog.filter(req => req.method === "GET")).toHaveLength(4);
  });

  it.each([{ status: 401, code: "unauthorized", calls: 4 }, { status: 403, code: "forbidden", calls: 2 }])(
    "blocks credential version after terminal resource $status, including a new client",
    async ({ status, code, calls }) => {
      const f = new Fixture();
      f.transport = async req => req.method === "POST" ? tokenResponse() : response("private body data", status);
      await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code });
      await expect(f.newClient().activityTypes(f.execution())).rejects.toMatchObject({ code: "unauthorized" });
      expect(f.callLog).toHaveLength(calls);
      expect(f.cooldown.blockedCredentialVersion).toBe("credential-a");
    },
  );

  it.each([401, 403])("blocks an exchange %s with no auth replay", async status => {
    const f = new Fixture();
    f.transport = async () => response("private body data", status);
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: status === 401 ? "unauthorized" : "forbidden" });
    expect(f.callLog).toHaveLength(1);
  });

  it("holds for missing or conflicting continuity and re-exchanges after verified credential rotation", async () => {
    const f = new Fixture();
    const old = f.execution();
    await f.client.activityTypes(old);
    f.binding = { ...f.binding, credentialVersion: "credential-b" };
    f.continuity = null;
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "continuity" });
    f.continuity = { ...f.binding, accountKey: "different-account" };
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "continuity" });
    f.continuity = f.binding;
    await expect(f.client.activityTypes(old)).rejects.toMatchObject({ code: "continuity" });
    await f.client.activityTypes(f.execution());
    expect(f.credentialReads).toEqual(["credential-a", "credential-b"]);
    expect(f.callLog).toHaveLength(4);
  });

  it("holds after claim-key rotation until fresh continuity verifies both versions", async () => {
    const f = new Fixture();
    await f.client.activityTypes(f.execution());
    f.binding = { ...f.binding, claimKeyVersion: "claim-b" };
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "continuity" });
    f.continuity = f.binding;
    await f.client.activityTypes(f.execution());
    expect(f.credentialReads).toEqual(["credential-a", "credential-a"]);
  });

  it("rejects cross-owner, unverified owner, cross-account and cross-namespace acquisition", async () => {
    const f = new Fixture();
    await expect(f.client.activityTypes(f.execution({}, { uid: "other-owner" }))).rejects.toMatchObject({ code: "account" });
    await expect(f.client.activityTypes(f.execution({}, { accountKey: "other-account" }))).rejects.toMatchObject({ code: "account" });
    await expect(f.client.activityDetail(f.execution(), { ...ref, namespace: "other-namespace" })).rejects.toMatchObject({ code: "account" });
    f.owner.emailVerified = false;
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "owner" });
    f.owner.emailVerified = true;
    f.owner.uid = "other-verified-uid";
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "owner" });
    expect(f.credentialReads).toHaveLength(0);
    expect(f.callLog).toHaveLength(0);
  });

  it("rejects redirects without requesting Location or disclosing it", async () => {
    const f = new Fixture();
    const close = vi.fn();
    f.transport = async req => req.method === "POST" ? tokenResponse() : {
      ...response("invented private response", 302, "text/html", { location: "https://fixture.invalid/private-id" }), close,
    };
    await expect(f.client.activityTypes(f.execution())).rejects.toThrow(/^Garmin acquisition: redirect$/);
    expect(f.callLog).toHaveLength(2);
    expect(close).toHaveBeenCalledOnce();
  });

  it("configures native HTTPS verification and returns redirect status without following it", async () => {
    const close = vi.fn();
    const end = vi.fn();
    const onResponse = vi.fn();
    httpsRequest.mockClear();
    httpsRequest.mockImplementationOnce((_url, _options, receive) => {
      receive({ statusCode: 302, headers: { location: "https://fixture.invalid" }, destroy: close, on: onResponse });
      return { on: vi.fn(), end };
    });
    const signal = new AbortController().signal;
    const native = await garminHttpsTransport({
      url: origin + typesPath, method: "GET", authorization: "Bearer fixture",
      accept: "application/json", redirect: "error", signal,
    });
    expect(httpsRequest).toHaveBeenCalledExactlyOnceWith(new URL(origin + typesPath), expect.objectContaining({
      method: "GET", rejectUnauthorized: true, signal,
      headers: expect.objectContaining({ Authorization: "Bearer fixture", "Accept-Encoding": "identity" }),
    }), expect.any(Function));
    expect(end).toHaveBeenCalledOnce();
    expect(native.status).toBe(302);
    expect(onResponse).toHaveBeenCalledWith("error", expect.any(Function));
    native.close();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["/usersummary-service/v2/dailysummaries", "/sleep-service/sleep/dailySleepSummariesByDate"])(
    "dispatches a bounded daily range to %s", async path => {
      httpsRequest.mockReset().mockReturnValue({ on: vi.fn(), end: vi.fn() });
      const url = origin + path + "?startDate=2026-11-30&endDate=2026-12-30";
      void garminHttpsTransport({ url, method: "GET", authorization: "Bearer invented", accept: "application/json",
        redirect: "error", signal: new AbortController().signal });
      expect(httpsRequest).toHaveBeenCalledExactlyOnceWith(new URL(url), expect.anything(), expect.any(Function));
    });

  it.each([
    "http://personal.connectapi.garmin.com/activity-service/activity/1",
    "https://attacker.invalid/activity-service/activity/1",
    "https://personal.connectapi.garmin.com@fixture.invalid/activity-service/activity/1",
    origin + "/activity-service/activity/1/other",
    origin + "/activity-service/activity/%2F1",
    origin + "/activity-service/activity/1?private=anything",
    origin + "/activitylist-service/activities/search/activities?start=0&unknown=true",
    origin + "/wellness-service/wellness/dailyHeartRate",
    origin + "/usersummary-service/v2/dailysummaries",
    origin + "/usersummary-service/v2/dailysummaries?startDate=2026-11-30&endDate=2026-12-31",
    origin + "/sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-12-02&endDate=2026-12-01",
    origin + "/sleep-service/sleep/dailySleepSummariesByDate?startDate=2026-12-01&endDate=2026-12-02&other=1",
    origin + "/hrv-service/hrv/daily/2026-12-01/2026-12-02",
  ])("rejects transport target %s before dispatch", async url => {
    await expect(garminHttpsTransport({
      url, method: "GET", authorization: "Bearer invented", accept: "application/json", redirect: "error",
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "input" });
  });

  it.each(["1/other", "1?foo=bar", "%2F1", "../1", "01", "9223372036854775808"])(
    "rejects unsafe or noncanonical activity ID %s before token exchange",
    async id => {
      const f = new Fixture();
      await expect(f.client.originalActivity(f.execution(), { ...ref, activityId: id as typeof ref.activityId }))
        .rejects.toMatchObject({ code: "input" });
      expect(f.callLog).toHaveLength(0);
    },
  );

  it("handles private adapter failures without surfacing key, token, causes or body", async () => {
    const f = new Fixture();
    f.credentialError = new Error(`${fixtureKey} ${jwt()} raw-provider-payload 9223372036854775807`);
    const failure: unknown = await f.client.activityTypes(f.execution()).catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: "Garmin acquisition: state", code: "state" });
    expect(JSON.stringify(failure) + String(failure)).not.toMatch(/invented-api-key|ignored-subject|private-person|raw-provider-payload|9223372036854775807/);
    expect(failure).not.toHaveProperty("cause");
    f.credentialError = undefined;
    f.transport = async req => req.method === "POST" ? tokenResponse() : response('{"secret":"private-person"}');
    await expect(f.client.activityTypes(f.execution())).rejects.toThrow(/^Garmin acquisition: response$/);
  });
});

describe("Garmin private client budgets and resource contracts", () => {
  it("debits failed authentication before dispatch and prevents calls past the attempt limit", async () => {
    const f = new Fixture();
    f.transport = async () => response("synthetic", 500);
    const execution = f.execution({ attempts: 1 });
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "deferred" });
    expect(f.usage.get(execution.authority.executionId)).toMatchObject({ attempts: 1, retries: 1 });
    f.now = f.cooldown.nextAttemptAt;
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "budget" });
    expect(f.callLog).toHaveLength(1);
  });

  it("debits failed resources and refuses renewal when the attempt budget is exhausted", async () => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : response("", 401);
    const execution = f.execution({ attempts: 2 });
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "budget" });
    expect(f.callLog).toHaveLength(2);
    expect(f.usage.get(execution.authority.executionId)).toMatchObject({ attempts: 2, retries: 1 });
  });

  it.each([
    { header: "121", delay: 121_000 },
    { header: new Date(initialTime + 240_000).toUTCString(), delay: 240_000 },
    { header: "1.5", delay: 375 },
    { header: "0", delay: 375 },
  ])("persists Retry-After $header with bounded jitter and honors it across executions", async ({ header, delay }) => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : response("", 429, "text/plain", { "retry-after": header });
    const execution = f.execution({ durationMs: 1_000 });
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "deferred", nextAttemptAt: initialTime + delay });
    await expect(f.newClient().activityTypes(f.execution())).rejects.toMatchObject({ code: "deferred", nextAttemptAt: initialTime + delay });
    expect(f.cooldown.nextAttemptAt).toBe(initialTime + delay);
    expect(f.callLog).toHaveLength(2);
  });

  it("preserves the longest provider cooldown across concurrent transient responses", async () => {
    const f = new Fixture();
    const ready = Promise.withResolvers<void>();
    let arrivals = 0;
    f.transport = async req => {
      if (req.method === "POST") return tokenResponse();
      const first = ++arrivals === 1;
      if (!first) ready.resolve();
      await ready.promise;
      return response("", 429, "text/plain", { "retry-after": first ? "180" : "90" });
    };
    await Promise.allSettled([f.client.activityTypes(f.execution()), f.client.activityTypes(f.execution())]);
    expect(f.cooldown.nextAttemptAt).toBe(initialTime + 180_000);
    expect(f.cooldown.failures).toBe(2);
  });

  it("applies exponential backoff on transport and HTTP failures with a saturating delay", async () => {
    const f = new Fixture();
    let failures = 0;
    f.transport = async req => {
      if (req.method === "POST") return tokenResponse();
      if (failures++ === 0) throw new Error("sensitive socket detail");
      return response("private provider body", 503);
    };
    let nextAttemptAt = initialTime;
    for (const expectedDelay of [375, 750, 1500, 3000, 6000, 6000]) {
      f.now = nextAttemptAt;
      nextAttemptAt += expectedDelay;
      await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "deferred", nextAttemptAt });
    }
    f.now = nextAttemptAt;
    f.transport = async () => response("[]");
    await f.client.activityTypes(f.execution());
    expect(f.cooldown).toMatchObject({ failures: 0, nextAttemptAt: 0 });
  });

  it("preserves the provider cooldown after hitting the retry budget", async () => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : response("", 502);
    const execution = f.execution({ retries: 1 });
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "deferred" });
    f.now = f.cooldown.nextAttemptAt;
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "budget", nextAttemptAt: f.now + 750 });
  });

  it("counts cumulative body bytes and blocks further dispatch after a byte overshoot", async () => {
    const f = new Fixture();
    const tokenSize = Buffer.byteLength(jwt());
    const execution = f.execution({ transferredBytes: tokenSize + 1 });
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "budget" });
    expect(f.usage.get(execution.authority.executionId)?.bytes).toBe(tokenSize + 2);
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "budget" });
    expect(f.callLog).toHaveLength(2);
  });

  it("rejects declared-size overflow and closes an overlimit body while streaming", async () => {
    const f = new Fixture();
    await f.client.activityTypes(f.execution());
    const close = vi.fn();
    const size = 6;
    f.transport = async () => ({ ...response("[]", 200, "application/json", { "content-length": "8" }), close });
    await expect(f.client.activityTypes(f.execution({ responseBytes: size }))).rejects.toMatchObject({ code: "budget" });
    f.transport = async () => ({ ...response("[      ]"), close });
    const execution = f.execution({ responseBytes: size });
    await expect(f.client.activityTypes(execution)).rejects.toMatchObject({ code: "budget" });
    expect(f.usage.get(execution.authority.executionId)?.bytes).toBe(8);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("rejects truncation at a declared length and inappropriate encodings", async () => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : response("[]", 200, "application/json", { "content-length": "4" });
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "response" });
    f.transport = async () => response("[]", 200, "application/json", { "content-encoding": "gzip" });
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "response" });
  });

  it("defers after a transient stream failure without exposing error text", async () => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : {
      ...response(""),
      body: (async function* () { yield Uint8Array.of(91); throw new Error("internal body and identity"); })(),
    };
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "deferred", nextAttemptAt: initialTime + 375 });
  });

  it.each(["expired lease", "stale fence", "paused", "changed policy", "owner revoked", "deadline"] as const)(
    "stops dispatch after %s during exchange",
    async reason => {
      const f = new Fixture();
      f.transport = async () => {
        if (reason === "expired lease") f.leaseUntil = f.now;
        if (reason === "stale fence") f.fence++;
        if (reason === "paused") f.enabled = false;
        if (reason === "changed policy") f.policyVersion = "policy-b";
        if (reason === "owner revoked") f.owner.emailVerified = false;
        if (reason === "deadline") f.now += 30_001;
        return tokenResponse();
      };
      await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({
        code: { "deadline": "deadline", "expired lease": "lease", "stale fence": "lease",
          paused: "policy", "changed policy": "policy", "owner revoked": "owner" }[reason],
      });
      expect(f.callLog).toHaveLength(1);
    },
  );

  it("checks the lease again in the atomic debit just before dispatch", async () => {
    const f = new Fixture();
    f.beforeDebit = amount => { if (amount.attempts) f.fence++; };
    await expect(f.client.activityTypes(f.execution())).rejects.toMatchObject({ code: "lease" });
    expect(f.callLog).toHaveLength(0);
  });

  it("cancels a hung exchange promptly and closes a late response", async () => {
    const f = new Fixture();
    const pending = Promise.withResolvers<ReturnType<typeof response>>();
    f.transport = async () => pending.promise;
    const controller = new AbortController();
    const acquisition = f.client.activityTypes(f.execution({}, {}, controller.signal));
    await vi.waitFor(() => expect(f.callLog).toHaveLength(1));
    controller.abort(fixtureKey);
    await expect(acquisition).rejects.toThrow(/^Garmin acquisition: cancelled$/);
    const close = vi.fn();
    pending.resolve({ ...tokenResponse(), close });
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  });

  it("bounds a hung transport by the execution deadline", async () => {
    const f = new Fixture();
    f.transport = () => new Promise(() => undefined);
    await expect(f.client.activityTypes(f.execution({ durationMs: 20 }))).rejects.toMatchObject({ code: "deadline" });
    expect(f.callLog).toHaveLength(1);
  });

  it("retrieves typed detail/workouts and treats the original only as transient bytes", async () => {
    const f = new Fixture();
    const original = Uint8Array.of(80, 75, 0, 255);
    f.transport = async req => {
      if (req.method === "POST") return tokenResponse();
      if (req.url.endsWith("/workouts")) return response('[{"index":0,"sport":"RUNNING","steps":[{"stepIndex":0,"durationType":"TIME","durationValue":345,"notes":"invented note"}]} ]');
      if (req.url.includes("/download-service/")) return response(original, 200, "application/x-zip-compressed");
      return response(`{"activityId":${ref.activityId},"activityTypeDTO":{"typeKey":"running"},"summaryDTO":{
        "startTimeLocal":"2040-01-03T08:30:00.000","startTimeGMT":"2040-01-03T13:30:00.000","distance":2345
      },"timeZoneUnitDTO":{"timeZone":"America/New_York"},"metadataDTO":{"isOriginal":true}}`);
    };
    await expect(f.client.activityDetail(f.execution(), ref)).resolves.toMatchObject({
      activityId: ref.activityId, typeKey: "running", timeZone: "America/New_York", summaryDTO: { distance: 2345 }, isOriginal: true,
    });
    await expect(f.client.associatedWorkouts(f.execution(), ref)).resolves.toEqual([{
      index: 0, sport: "RUNNING", steps: [{ stepIndex: 0, durationType: "TIME", durationValue: 345 }],
    }]);
    await expect(f.client.originalActivity(f.execution(), ref)).resolves.toEqual({
      activityId: ref.activityId, contentType: "application/x-zip-compressed", bytes: original,
    });
    expect(f.callLog.slice(1).map(req => req.url)).toEqual([
      origin + "/activity-service/activity/" + ref.activityId,
      origin + "/activity-service/activity/" + ref.activityId + "/workouts",
      origin + "/download-service/files/activity/" + ref.activityId,
    ]);
  });

  it("rejects a detail ID mismatch and treats missing originals as unavailable", async () => {
    const f = new Fixture();
    f.transport = async req => req.method === "POST" ? tokenResponse() : req.url.includes("download-service")
      ? response("", 404) : response('{"activityId":40}');
    await expect(f.client.activityDetail(f.execution(), ref)).rejects.toMatchObject({ code: "response" });
    await expect(f.client.originalActivity(f.execution(), ref)).rejects.toMatchObject({ code: "unavailable" });
  });
});


it.each(["continuity", "policy"] as const)("preserves a local %s refusal without charging a retry", async code => {
  const f = new Fixture();
  f.transport = async req => {
    if (req.method === "POST") return tokenResponse(jwt());
    throw new GarminFailure(code);
  };
  const execution = f.execution();
  await expect(f.client.activityDetail(execution, ref)).rejects.toMatchObject({ code });
  expect(f.usage.get(execution.authority.executionId)?.retries).toBe(0);
});
