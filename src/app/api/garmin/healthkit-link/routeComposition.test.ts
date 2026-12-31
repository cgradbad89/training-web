// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PrivateHealthKitLinkTx } from "@/lib/garmin/privateHealthKitLink.server";
import { POST } from "./route";
import { createPrivateHealthKitLinkRoute } from "./routeComposition";

const origin = "https://training.synthetic.test";
const path = "/api/garmin/healthkit-link";
const at = 1_800_000_000_000;
const binding = { uid: "fixture-owner", healthKitId: "e220ece0-a00b-40ce-8f01-270b0d3090be",
  accountKey: "account", namespace: "private", activityId: "9223372036854775807",
  command: "30246e30-2310-4320-b9de-5ca1b24b62cc" };
const rollbackCommand = "30b06e30-2310-4320-b9de-5ca1b24b6299";
const measures = { startMs: at - 100_000, endMs: at - 10_000, distanceM: 1200, revision: "a".repeat(64) };
const keys = generateKeyPairSync("ed25519");
const signEvidence = (command: string, expires = at + 500) => {
  const raw = Buffer.from(JSON.stringify(["training-web/private-healthkit-evidence/v1", binding.uid,
    binding.healthKitId, "healthkit", "com.garmin.connect.mobile", "running", measures.startMs, measures.endMs,
    measures.distanceM, measures.revision, at - 1000, expires, binding.accountKey, binding.namespace, binding.activityId, command]));
  return raw.toString("base64url") + "." + sign(null, raw, keys.privateKey).toString("base64url");
};
function request(body: object | string, options: { origin?: string; method?: string; url?: string; signal?: AbortSignal } = {}) {
  return new Request(options.url ?? origin + path, { method: options.method ?? "POST",
    headers: { "sec-fetch-site": "same-origin", origin: options.origin ?? origin, authorization: "Bearer fixture", "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body), signal: options.signal });
}

function fixture(envelope = signEvidence(binding.command), uid = binding.uid, accountKey = binding.accountKey) {
  let time = at;
  let writes = 0;
  let stores = 0;
  let auths = 0;
  let head: ReturnType<PrivateHealthKitLinkTx["head"]>;
  let reverse: string | undefined;
  const journals = new Map<string, NonNullable<ReturnType<PrivateHealthKitLinkTx["journal"]>>>();
  const route = createPrivateHealthKitLinkRoute({
    origin, binding, rollbackCommand, signedNativeEvidence: envelope, authorityKey: keys.publicKey,
    deadline: at + 900, key: Buffer.alloc(32, 9), now: () => time,
    owner: async () => { auths++; return { ok: true, uid }; },
    store: ({ uid, deadline, verifyNative }) => {
      stores++;
      expect(uid).toBe(binding.uid);
      expect(deadline).toBeLessThanOrEqual(at + 900);
      return { async transact(uid, run) { return run({
        account: () => ({ uid, accountKey, namespace: binding.namespace, category: "workouts" }),
        native: id => verifyNative(envelope, uid, id),
        direct: (scope, activityId) => ({ ...measures, scope, activityId, sport: "running", source: "direct-garmin" }),
        head: () => head, healthKitId: () => reverse, journal: op => journals.get(op),
        write: (op, id, _before, after, journal) => {
          expect([binding.command, rollbackCommand]).toContain(op);
          expect(id).toBe(binding.healthKitId);
          writes++;
          head = after;
          reverse = after.claim ? id : undefined;
          journals.set(op, journal);
        },
      }); } };
    },
  });
  return { route, counts: () => [auths, stores, writes], time: (value: number) => { time = value; } };
}

describe("disabled and signed owner link route", () => {
  it("exports a persistently disabled route without invoking any owner or storage runtime", async () => {
    const response = await POST(request({ action: "preview" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ status: "disabled" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("requires same origin, exact URL and bounded strict schema; rejects caller identity/selection", async () => {
    const f = fixture();
    expect((await f.route(request({ action: "preview" }, { origin: "https://other.test" }))).status).toBe(403);
    expect((await f.route(request({ action: "preview" }, { url: origin + path + "?target=123" }))).status).toBe(403);
    for (const input of [{ action: "preview", healthKitId: "caller" }, { action: "link", operation: binding.command },
      { action: "undo", confirmed: true, expectedRevision: 1, linkOperation: "other" }, "x".repeat(500),
      '{"action":"link","action":"preview"}', "{"]) {
      expect((await f.route(request(input))).status).toBe(400);
    }
    expect(f.counts()).toEqual([6, 0, 0]);
    const otherOwner = fixture(signEvidence(binding.command), "different");
    expect((await otherOwner.route(request({ action: "preview" }))).status).toBe(403);
    expect(otherOwner.counts()).toEqual([1, 0, 0]);
  });

  it("rejects a BOM-prefixed JSON body before reading the server selection", async () => {
    const f = fixture();
    expect((await f.route(request("\uFEFF" + JSON.stringify({ action: "preview" })))).status).toBe(400);
    expect(f.counts()).toEqual([1, 0, 0]);
  });

  it("binds production-shaped native evidence and owner-confirmed CAS through exact journal rollback", async () => {
    const f = fixture();
    const reviewed = await (await f.route(request({ action: "preview" }))).json();
    expect(Object.keys(reviewed).sort()).toEqual(["garmin", "healthKit", "review", "status"]);
    expect(Object.keys(reviewed.healthKit).sort()).toEqual(["distanceM", "endMs", "startMs"]);
    const job = { action: "link", confirmed: true, review: reviewed.review };
    expect(await (await f.route(request({ ...job, review: "b".repeat(64) }))).json()).toEqual({ status: "stale" });
    expect(await (await f.route(request(job))).json()).toEqual({ status: "linked", revision: 1 });
    expect(await (await f.route(request(job))).json()).toEqual({ status: "replayed", revision: 1 });
    f.time(at + 501);
    expect((await f.route(request({ action: "preview" }))).status).toBe(404);
    expect(await (await f.route(request({ action: "undo", confirmed: true, expectedRevision: 1 }))).json())
      .toEqual({ status: "undone", revision: 2 });
    expect(f.counts()[2]).toBe(2);
  });

  it("rejects wrong evidence command, account and cancelled/expired requests", async () => {
    const wrongProof = fixture(signEvidence(rollbackCommand));
    expect((await wrongProof.route(request({ action: "preview" }))).status).toBe(404);
    expect(wrongProof.counts()).toEqual([1, 0, 0]);
    const account = fixture(undefined, binding.uid, "other-account");
    const result = await account.route(request({ action: "preview" }));
    expect(result.status).toBe(404);
    const f = fixture();
    const signal = AbortSignal.abort();
    expect((await f.route(request({ action: "preview" }, { signal }))).status).toBe(404);
    f.time(at + 901);
    expect((await f.route(request({ action: "preview" }))).status).toBe(404);
    expect(f.counts()).toEqual([0, 0, 0]);
  });
});
