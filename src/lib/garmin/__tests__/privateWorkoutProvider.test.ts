// @vitest-environment node
import { createHmac } from "node:crypto";
import { Buffer } from "node:buffer";
import { expect, it, vi } from "vitest";
import type { GarminTransport, GarminTransportRequest, GarminTransportResponse } from "../client";
import { createPrivateWorkoutProvider, type PrivateWorkoutProviderLedger, type PrivateWorkoutProviderPin } from "../privateWorkoutProvider.server";

const start = 1_800_000_000_000;
const cutoff = start + 30_000;
const origin = "https://personal.connectapi.garmin.com";
const target = "9223372036854775806";
const key = "generated-fixture-key";
const continuityKey = Buffer.alloc(32, 12);
const digest = (value: string) => createHmac("sha256", continuityKey).update(JSON.stringify(value)).digest("hex");
const fakeAccount = "generated-fixture-account";
const authority = { uid: "fixture-owner", accountKey: "fixture-account", namespace: "fixture-private", category: "workouts",
  policyVersion: "fixture-policy", workerKey: "fixture-worker", fence: 4, executionId: "fixture-execution" } as const;

const makeToken = (account = fakeAccount, exp = (cutoff + 10_000) / 1000) =>
  [Buffer.from('{"alg":"RS256"}'), Buffer.from(JSON.stringify({ garmin_guid: account, exp })), Buffer.from("generated-signature")]
    .map(value => value.toString("base64url")).join(".");
const req = (path: string, overrides: Partial<GarminTransportRequest> = {}): GarminTransportRequest => ({
  method: "GET", url: origin + path,
  authorization: `Bearer ${makeToken()}`, accept: "application/json", redirect: "error",
  signal: new AbortController().signal, ...overrides,
} as GarminTransportRequest);
const auth = () => req("/personalapitoken-service/personal-api/personal-api-key/token",
  { method: "POST", authorization: `ApiKey ${key}`, accept: "text/plain" });
const detail = () => req("/activity-service/activity/" + target);
const fit = () => req("/download-service/files/activity/" + target, { accept: "application/x-zip-compressed" });

function reply(type: string, values: string[] = [""], status = 200, contentLength?: string) {
  const items = values.map(value => Buffer.from(value));
  const headers: Record<string, string> = { "content-type": type };
  if (contentLength !== undefined) headers["content-length"] = contentLength;
  return { status, headers: { get: (name: string) => headers[name] ?? null },
    body: (async function* () { yield* items; })(), close: vi.fn() } satisfies GarminTransportResponse;
}
const tokenReply = () => reply("text/plain", [makeToken()]);

async function consume(response: GarminTransportResponse) {
  const chunks: Uint8Array[] = [];
  for await (const part of response.body) chunks.push(part);
  return Buffer.concat(chunks).toString();
}
function fixture(overrides: Partial<PrivateWorkoutProviderPin> = {}) {
  let now = start;
  const send = vi.fn<GarminTransport>();
  const ledger = { current: vi.fn<PrivateWorkoutProviderLedger["current"]>().mockResolvedValue(true),
    reserve: vi.fn<PrivateWorkoutProviderLedger["reserve"]>().mockResolvedValue(true),
    debitBytes: vi.fn<PrivateWorkoutProviderLedger["debitBytes"]>().mockResolvedValue(true) };
  const readSecret = vi.fn(async () => key);
  const deps = { now: () => now, readSecret, send, ledger };
  const pin = { authority, keyExpiresAt: start + 300_000, cutoff, credentialVersion: "fixture-credential", continuityKey,
    activityId: target, garminAccountDigest: digest(fakeAccount), credentialDigest: digest(key),
    maxAttempts: 5, maxBytes: 1024 * 1024, ...overrides };
  const provider = createPrivateWorkoutProvider(pin, deps);
  function updateTime(value: number) { now = value; }
  async function enroll() { send.mockResolvedValueOnce(tokenReply()); return consume(await provider.transport(auth())); }
  return { ...provider, send, ledger, readSecret, pin, deps, updateTime, enroll };
}

it("needs a current fence even to read the exact enrolled credential; never emits it on denial", async () => {
  const f = fixture();
  expect(await f.credentials.read(authority, f.pin.credentialVersion)).toEqual({ version: f.pin.credentialVersion, apiKey: key });
  expect(f.ledger.current).toHaveBeenCalledOnce();
  f.ledger.current.mockResolvedValueOnce(false);
  await expect(f.credentials.read(authority, f.pin.credentialVersion)).rejects.toThrow(/^Garmin acquisition: continuity$/);
  await expect(f.transport(auth())).rejects.toThrow(/^Garmin acquisition: policy$/);
  expect(f.readSecret).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
});

it("evaluates one exact authority reservation before each successful send and debits all received body bytes", async () => {
  const f = fixture();
  expect(await f.enroll()).toBe(makeToken());
  const detailReply = reply("application/json", ["good", "-data"], 200, "9");
  f.send.mockResolvedValueOnce(detailReply);
  expect(await consume(await f.transport(detail()))).toBe("good-data");
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.ledger.reserve.mock.calls.map(call => call[1])).toEqual(["token", "detail"]);
  expect(f.ledger.reserve.mock.invocationCallOrder[1]).toBeLessThan(f.send.mock.invocationCallOrder[1]);
  expect(f.ledger.reserve.mock.calls[1][0]).toMatchObject({ authority, cutoff, activityId: target });
  expect(f.ledger.debitBytes.mock.calls.map(call => [call[1], call[2]])).toEqual([
    ["token", Buffer.byteLength(makeToken())], ["detail", 4], ["detail", 5],
  ]);
  expect(detailReply.close).toHaveBeenCalledOnce();
  await expect(f.transport(detail())).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(2);
});

it.each([
  { url: "https://personal.connectapi.garmin.com.evil.invalid/activity-service/activity/" + target },
  { url: origin + "/activity-service/activity/1234" },
  { url: origin + "/activity-service/activity/" + target + "#bad" },
  { url: origin + "/activity-service/activity/" + target + "?bad=1" },
  { url: origin + "/activity-service/activity/activityTypes/simple" },
  { redirect: "follow" },
  { accept: "text/plain" },
])("never sends a nonallowed target/header/config %j", async (patch) => {
  const f = fixture();
  await f.enroll();
  await expect(f.transport({ ...detail(), ...patch } as GarminTransportRequest)).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(1);
});

it("only allows the one optionally pinned start-zero page and refuses next page", async () => {
  const dates = { startDate: "2026-12-11", endDate: "2026-12-12", limit: 5 };
  const f = fixture({ discovery: dates });
  await f.enroll();
  const page = "/activitylist-service/activities/search/activities?startDate=2026-12-11&endDate=2026-12-12&start=0&limit=5&sortBy=startLocal&sortOrder=desc&excludeChildren=true";
  f.send.mockResolvedValueOnce(reply("application/json", ["[]"]));
  expect(await consume(await f.transport(req(page)))).toBe("[]");
  await expect(f.transport(req(page.replace("start=0", "start=1")))).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(() => fixture({ discovery: { ...dates, startDate: "2026-12-10" } })).toThrow();
});

it("quarantines a classified or alternate auth token even if its fabricated claims look equivalent", async () => {
  const f = fixture();
  const wrong = reply("text/plain", [makeToken("other-account")]);
  f.send.mockResolvedValueOnce(wrong);
  await expect(f.transport(auth())).rejects.toThrow(/^Garmin acquisition: policy$/);
  expect(wrong.close).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledOnce();

  const g = fixture();
  await g.enroll();
  await expect(g.transport({ ...detail(), authorization: `Bearer ${makeToken(fakeAccount, (cutoff + 20_000) / 1000)}` })).rejects.toThrow();
  expect(g.send).toHaveBeenCalledOnce();
});

it.each([401, 429, 500, 302])("stops at HTTP %i with no refresh, retry, response body, or next path", async (status) => {
  const f = fixture();
  await f.enroll();
  const bad = reply("application/json", ["private error body"], status);
  f.send.mockResolvedValueOnce(bad);
  await expect(f.transport(detail())).rejects.toThrow(/^Garmin acquisition: policy$/);
  expect(bad.close).toHaveBeenCalledOnce();
  expect(f.ledger.debitBytes).toHaveBeenCalledOnce();
  await expect(f.transport(auth())).rejects.toThrow();
  await expect(f.transport(fit())).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(2);
});

it("never sends after an unavailable or late reserve, and handles transport ambiguity without refiring", async () => {
  const f = fixture();
  f.ledger.reserve.mockRejectedValueOnce(new Error("internal secret in error"));
  await expect(f.transport(auth())).rejects.toThrow(/^Garmin acquisition: policy$/);
  expect(f.send).not.toHaveBeenCalled();
  const g = fixture();
  g.ledger.reserve.mockImplementationOnce(async () => { g.updateTime(cutoff); return true; });
  await expect(g.transport(auth())).rejects.toThrow();
  expect(g.send).not.toHaveBeenCalled();
  const h = fixture();
  h.send.mockRejectedValueOnce(new Error("unknown provider send outcome"));
  await expect(h.transport(auth())).rejects.toThrow(/^Garmin acquisition: policy$/);
  await expect(h.transport(auth())).rejects.toThrow();
  expect(h.send).toHaveBeenCalledOnce();
});

it("caps attempts and rejects predeclared, streamed and aggregate overflow before exposing the violating bytes", async () => {
  expect(() => fixture({ maxAttempts: 11 })).toThrow();
  expect(() => fixture({ maxBytes: 8 * 1024 * 1024 + 1 })).toThrow();
  const f = fixture({ maxAttempts: 1 });
  await f.enroll();
  await expect(f.transport(detail())).rejects.toThrow();
  expect(f.send).toHaveBeenCalledOnce();

  const g = fixture({ maxBytes: Buffer.byteLength(makeToken()) + 3 });
  await g.enroll();
  const tooLong = reply("application/json", ["0123"], 200, "4");
  g.send.mockResolvedValueOnce(tooLong);
  await expect(g.transport(detail())).rejects.toThrow();
  expect(g.ledger.debitBytes).toHaveBeenCalledOnce();
  expect(tooLong.close).toHaveBeenCalledOnce();

  const h = fixture({ maxBytes: Buffer.byteLength(makeToken()) + 3 });
  await h.enroll();
  const chunked = reply("application/json", ["12", "34"]);
  h.send.mockResolvedValueOnce(chunked);
  const stream = (await h.transport(detail())).body[Symbol.asyncIterator]();
  expect(Buffer.from((await stream.next()).value).toString()).toBe("12");
  await expect(stream.next()).rejects.toThrow();
  expect(chunked.close).toHaveBeenCalledOnce();
  expect(h.ledger.debitBytes.mock.calls.map(x => x[2])).toEqual([Buffer.byteLength(makeToken()), 2, 2]);
  await expect(h.transport(fit())).rejects.toThrow();
});

it("discards after cutoff and after request abort; no stale chunk or ledger debit is emitted", async () => {
  const f = fixture();
  await f.enroll();
  const late = reply("application/json");
  late.body = (async function* () { f.updateTime(cutoff); yield Buffer.from("late-secret"); })();
  f.send.mockResolvedValueOnce(late);
  await expect(consume(await f.transport(detail()))).rejects.toThrow();
  expect(f.ledger.debitBytes).toHaveBeenCalledOnce();
  expect(late.close).toHaveBeenCalledOnce();

  const g = fixture();
  await g.enroll();
  const controller = new AbortController();
  const pending = reply("application/json");
  g.send.mockImplementationOnce(async () => { controller.abort(); return pending; });
  await expect(g.transport({ ...detail(), signal: controller.signal })).rejects.toThrow();
  expect(pending.close).toHaveBeenCalledOnce();
  expect(g.ledger.debitBytes).toHaveBeenCalledOnce();
});

it("holds when byte ledger fails or the consumer abandons an incomplete stream", async () => {
  const f = fixture();
  await f.enroll();
  const body = reply("application/json", ["1", "2"]);
  f.send.mockResolvedValueOnce(body);
  const result = await f.transport(detail());
  f.ledger.debitBytes.mockResolvedValueOnce(false);
  await expect(result.body[Symbol.asyncIterator]().next()).rejects.toThrow();
  await expect(f.transport(fit())).rejects.toThrow();
  expect(body.close).toHaveBeenCalledOnce();
  const g = fixture();
  await g.enroll();
  g.send.mockResolvedValueOnce(reply("application/json", ["1", "2"]));
  for await (const chunk of (await g.transport(detail())).body) {
    expect(Buffer.from(chunk).toString()).toBe("1");
    break;
  }
  await expect(g.transport(fit())).rejects.toThrow();
  expect(g.send).toHaveBeenCalledTimes(2);
});
