// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { admitReview, privateInbox, type SingleGet } from "./zoneAssessment";
import { issueReview, reviewPlan, type Review } from "./reviewAuthority";
import { authority, envelope, keys, selection, signal } from "./reviewFixtures";
import { openReview } from "./reviewTransport";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2027-01-03T14:00:00Z"));
});
afterEach(() => { vi.useRealTimers(); });

const malformed: Record<string, (r: Review) => void> = {
  duplicate: r => { r.selection.targets.push(r.selection.targets[0]); },
  owner: r => { r.selection.source.owner = "other"; },
  account: r => { r.selection.source.accountDigest = "b".repeat(64); },
  membership: r => { r.selection.targets[0].membershipRevision = "2026-12-01T00:00:00Z"; },
  generation: r => { r.selection.targets[0].object.generation = "999"; },
  fingerprint: r => { r.selection.targets[0].fingerprint = "f".repeat(64); },
  settlement: r => { r.selection.targets[0].settlement = "f".repeat(64); },
  identity: r => { r.selection.targets[0].id = "22"; },
  claim: r => { r.selection.targets[0].claim = "1".repeat(64); },
  redirects: r => { Object.assign(r, { url: "https://example.invalid" }); },
  controls: r => { r.controls.members = []; },
  withdrawal: r => { Object.assign(r.controls.members[0], { withdrawn: true }); },
  correction: r => { r.controls.members[0].override = ""; },
  settings: r => { r.controls.anchors = ""; },
  expiry: r => { r.selection.expires = Date.now(); },
  future: r => { r.selection.issued++; },
  window: r => { r.selection.expires++; },
  cost: r => { r.selection.caps.micros = 1; },
  unknown: r => { r.selection.rates.document = 0; },
  docs: r => { r.selection.caps.documents = 8; },
  objects: r => { r.selection.caps.objects = 23; },
  aggregate: r => { r.selection.caps.bytes = 32 * 1024 * 1024 + 1; },
  object: r => { r.selection.targets[0].object.bytes = 8 * 1024 * 1024 + 1; },
  source: r => { r.selection.project = "real"; },
};
it.each(Object.keys(malformed))("refuses to issue for invalid %s even with a matching envelope digest", key => {
  const grant = envelope();
  malformed[key](grant);
  expect(issueReview(authority(grant), grant, keys.privateKey)).toBeNull();
});

function setup() {
  const grant = envelope();
  const revoke = new AbortController(), stop = new AbortController();
  const trust = authority(grant, revoke.signal);
  const ticket = issueReview(trust, grant, keys.privateKey)!;
  const get = vi.fn<SingleGet>().mockRejectedValue(Error("private-error"));
  const consume = vi.fn(async () => true);
  const inbox = privateInbox();
  const input = { trust, verifier: keys.publicKey, get, bank: { consume }, inbox: inbox.accept };
  return { input, revoke, stop, ticket, grant, consume, get, inbox, open: () => admitReview(input, ticket, stop.signal) };
}
it("rejects a different operator manifest, verifier, authority or audience before consumption", async () => {
  const { input, ticket, grant, get, consume } = setup();
  expect(await admitReview(undefined, ticket, signal())).toBeNull();
  const wrong = generateKeyPairSync("ed25519");
  expect(await admitReview({ ...input, verifier: wrong.publicKey }, ticket, signal())).toBeNull();
  expect(await admitReview({ ...input, trust: { ...input.trust, audience: "0".repeat(64) } }, ticket, signal())).toBeNull();
  expect(await admitReview(input, { ...ticket, signature: "a".repeat(86) }, signal())).toBeNull();
  grant.selection.nonce = "0".repeat(64);
  expect(issueReview(input.trust, grant, keys.privateKey)).toBeNull();
  expect(await admitReview(input, { ...ticket, body: JSON.stringify(grant) }, signal())).toBeNull();
  expect(await openReview({ ...input, generation: vi.fn() }, ticket, signal())).toBeNull();
  expect(consume).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
});
it("accounts for controls before reading and enforces stricter issuer caps", () => {
  const grant = envelope(selection(undefined, Array.from({ length: 22 }, (_,i) => i)));
  const { plan, reserved } = reviewPlan(grant);
  expect(reserved).toMatchObject({ documents: 114, objects: 22 });
  expect(plan).toHaveLength(136);
  grant.selection.caps = { ...reserved };
  expect(issueReview(authority(grant), grant, keys.privateKey)).toBeTruthy();
  for (const k of ["bytes","documents","micros","objects"] as const) {
    grant.selection.caps[k]--;
    expect(issueReview(authority(grant), grant, keys.privateKey)).toBeNull();
    grant.selection.caps[k]++;
  }
});
it.each(["lost","spent","revoked","cancelled","expired"])("denies %s admission without a point", async fault => {
  const h = setup();
  h.consume.mockImplementation(async () => {
    if (fault === "lost") throw Error("private-error");
    if (fault === "expired") vi.setSystemTime(Date.now() + 60000);
    if (fault === "revoked") h.revoke.abort();
    if (fault === "cancelled") h.stop.abort();
    return fault !== "spent";
  });
  expect(await h.open()).toBeNull();
  expect(h.get).not.toHaveBeenCalled();
});
it.each(["redirect","budget","stream","truncated","absent","failure","cancel","revoke","clock","deadline"])(
  "stops once on %s, with no mutable port, raw error, retry or partial handoff", async fault => {
    const h = setup();
    h.get.mockImplementationOnce(async p => {
      if (fault === "cancel" || fault === "revoke") {
        (fault === "cancel" ? h.stop : h.revoke).abort();
        return new Promise<Response>(() => {});
      }
      if (fault === "deadline") vi.setSystemTime(Date.now() + 60000);
      if (fault === "clock") vi.setSystemTime(Date.now() - 10);
      if (fault === "failure") throw Error("private-error");
      if (fault === "redirect") return Response.redirect("https://example.invalid");
      if (fault === "absent") return new Response("{}", { status: 404 });
      if (fault === "stream") return new Response(new Uint8Array(p.limit + 1));
      return new Response("{}", { headers: { "content-length": String(fault === "truncated" ? 3 : p.limit + 1) } });
    });
    const admitted = await h.open();
    expect(Object.keys(admitted!)).toEqual(["assess"]);
    const report = await admitted!.assess();
    expect(report).toMatchObject({ status: "stopped", attempted: { documents: 1, objects: 0, bytes: 131072 } });
    expect(h.get.mock.calls[0][0]).toMatchObject({ method: "GET", redirect: "error", retries: 0 });
    expect(await admitted!.assess()).toEqual({ status: "denied" });
    expect(h.get).toHaveBeenCalledOnce();
    expect(h.inbox.take()).toBeUndefined();
    expect(JSON.stringify(report)).not.toMatch(/private|owner|counts|workout|700000/i);
  });

it("does not let simultaneous use of the admitted capability dispatch a second point", async () => {
  const h = setup();
  const admitted = await h.open();
  const [first, second] = await Promise.all([admitted!.assess(), admitted!.assess()]);
  expect(first.status).toBe("stopped");
  expect(second.status).toBe("denied");
  expect(h.get).toHaveBeenCalledOnce();
  expect(h.consume).toHaveBeenCalledOnce();
});
