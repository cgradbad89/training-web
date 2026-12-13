import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPrivateObjectWitness } from "./privateObjectWitness.mts";

const key = "private-import/" + "a".repeat(64);
const bucket = "malignant-metro-training-garmin-private";
const payload = Buffer.from('{"distance":10}');
const cutoff = Date.parse("2026-12-12T23:00:00Z");
const onTime = "2026-12-12T22:59:59.123456789Z";
const late = "2026-12-12T23:00:00.000000001Z";
const generation = "100000001";
const md5 = createHash("md5").update(payload).digest("base64");
const sha = createHash("sha256").update(payload).digest("hex");
const generic = /Private workout storage evidence unavailable/;
const meta = extras => Response.json({
  bucket, name: key, generation, size: String(payload.length), md5Hash: md5, contentType: "application/json",
  timeFinalized: onTime, timeCreated: late, metadata: { sha256: "forged" }, ...extras,
});
function fixture() {
  const f = { now: cutoff - 3000, requests: [], tokenCalls: [], queue: [], c: new AbortController() };
  const cfg = {
    key, cutoff, reconcileUntil: cutoff + 60_000, maxNormalizedBytes: 2048, now: () => f.now, signal: f.c.signal,
    issueCreateToken: async () => { f.tokenCalls.push("create"); await f.onCreateToken?.(); return "fixture-creator"; },
    issueReadToken: async () => { f.tokenCalls.push("read"); await f.onReadToken?.(); return "fixture-reader"; },
    request: async (input, init) => {
      const u = new URL(input);
      f.requests.push({ u, init });
      assert.equal(u.origin, "https://storage.googleapis.com");
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(init.headers["Accept-Encoding"], "identity");
      const value = f.queue.shift();
      return typeof value === "function" ? await value() : value;
    },
  };
  f.build = overrides => createPrivateObjectWitness({ ...cfg, ...overrides });
  f.port = f.build();
  return f;
}

test("upload pinned compact bytes without overwrite; read exact generation bytes and use authoritative finalized timestamp", async () => {
  const f = fixture();
  f.queue.push(meta(), meta(), new Response(payload));
  const expected = { key, generation, digest: sha, created: { seconds: Date.parse(onTime) / 1000 - .123, nanoseconds: 123456789 } };
  const created = await f.port.create(key, payload);
  assert.deepEqual(created, expected);
  assert.deepEqual(await f.port.stat(key, generation), expected);
  assert.deepEqual(f.tokenCalls, ["create", "read"]);
  const [upload, metadata, media] = f.requests;
  assert.equal(upload.init.method, "POST");
  assert.equal(upload.init.headers.Authorization, "Bearer fixture-creator");
  assert.equal(upload.u.pathname, "/upload/storage/v1/b/" + bucket + "/o");
  assert.equal(upload.u.searchParams.get("name"), key);
  assert.equal(upload.u.searchParams.get("ifGenerationMatch"), "0");
  assert.equal(upload.u.searchParams.get("uploadType"), "media");
  assert.deepEqual([...upload.u.searchParams.keys()], ["uploadType", "name", "ifGenerationMatch"]);
  assert.equal(Buffer.from(upload.init.body).compare(payload), 0);
  for (const q of [metadata, media]) {
    assert.equal(q.init.method, "GET");
    assert.equal(q.init.headers.Authorization, "Bearer fixture-reader");
    assert.equal(q.u.pathname, "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key));
    assert.equal(q.u.searchParams.get("generation"), generation);
    assert.equal(q.u.searchParams.get("ifGenerationMatch"), generation);
  }
  assert.equal(metadata.u.searchParams.has("alt"), false);
  assert.deepEqual([...metadata.u.searchParams.keys()], ["generation", "ifGenerationMatch"]);
  assert.deepEqual([...media.u.searchParams.keys()], ["generation", "ifGenerationMatch", "alt"]);
  assert.equal(media.u.searchParams.get("alt"), "media");
});

test("actual late finalization remains correctly dated; no fallback to upload creation time", async () => {
  const f = fixture();
  f.queue.push(meta({ timeFinalized: late, timeCreated: onTime }));
  const g = await f.port.create(key, payload);
  assert.deepEqual(g.created, { seconds: cutoff / 1000, nanoseconds: 1 });
  const m = fixture();
  m.queue.push(meta({ timeFinalized: undefined, timeCreated: onTime }));
  await assert.rejects(m.port.create(key, payload), generic);
  assert.equal(m.requests.length, 1);
});

test("wrong names, generation, size, encoding and checksum fail without following paths or exposing bodies", async () => {
  for (const mismatch of [
    { bucket: "other" }, { name: "private-import/" + "b".repeat(64) }, { generation: "000" }, { size: "9999999" },
    { md5Hash: "AAAAAAAAAAAAAAAAAAAAAA==" }, { contentEncoding: "gzip" }, { timeFinalized: "2026-02-31T12:00:00Z" },
  ]) {
    const f = fixture();
    f.queue.push(meta(mismatch));
    await assert.rejects(f.port.create(key, payload), generic);
    assert.equal(f.requests.length, 1);
  }
  const f = fixture();
  f.queue.push(meta({ generation: "100000002" }));
  await assert.rejects(f.port.stat(key, generation), generic);
  assert.equal(f.requests.length, 1);
  const s = fixture();
  s.queue.push(meta(), new Response(Buffer.from('{"distance":12}')));
  await assert.rejects(s.port.stat(key, generation), generic);
  assert.equal(s.requests.length, 2);
});

test("expired, cutoff crossed during token issuance, external abort, and clock rollback never dispatch a write", async () => {
  const f = fixture();
  f.now = cutoff;
  await assert.rejects(f.port.create(key, payload), generic);
  f.now = cutoff - 3000;
  await assert.rejects(f.port.create(key, payload), generic);
  assert.deepEqual(f.tokenCalls, []);
  const crossed = fixture();
  crossed.onCreateToken = () => { crossed.now = cutoff; };
  await assert.rejects(crossed.port.create(key, payload), generic);
  assert.equal(crossed.requests.length, 0);
  assert.deepEqual(crossed.tokenCalls, ["create"]);
  const aborted = fixture();
  aborted.onCreateToken = () => { aborted.c.abort(); };
  await assert.rejects(aborted.port.create(key, payload), generic);
  assert.equal(aborted.requests.length, 0);
});

test("timeout/5xx/redirect/412 are an opaque uncertain attempt, never retried or followed", async () => {
  for (const response of [new Response("private payload", {status: 503}), new Response(null, {status: 412}),
    Response.redirect("https://example.invalid/"), () => { throw Error("private diagnostic"); }]) {
    const f = fixture();
    f.queue.push(response);
    for (let n = 0; n < 2; n++) await assert.rejects(f.port.create(key, payload), error =>
      error.message === "Private workout storage evidence unavailable");
    assert.equal(f.requests.length, 1);
  }
});

test("only pinned, bounded compact JSON and exact generation are representable", async () => {
  const f = fixture();
  for (const invalid of [Buffer.from(".FIT"), Buffer.from('{ "distance":10 }'), Buffer.alloc(2049, 65), Buffer.from("[]"),
    Buffer.from([0xff,0xff]), Buffer.from('{"j":1,"j":1}')]) await assert.rejects(f.port.create(key, invalid), generic);
  await assert.rejects(f.port.create(key + "/else", payload), generic);
  await assert.rejects(f.port.stat(key + "/else", generation), generic);
  await assert.rejects(f.port.stat(key, "latest"), generic);
  assert.equal(f.requests.length, 0);
  const h = fixture();
  h.queue.push(meta(), new Response(payload, { headers: { "X-Goog-Generation": "100000002" } }));
  await assert.rejects(h.port.stat(key, generation), generic);
});

test("after-cutoff inventory is bounded read-only, never a write or auto-cleanup", async () => {
  const f = fixture();
  f.now = cutoff + 1000;
  f.queue.push(meta({ timeFinalized: late }), new Response(payload));
  assert.equal((await f.port.stat(key, generation)).created.nanoseconds, 1);
  await assert.rejects(f.port.create(key, payload), generic);
  assert.equal(f.requests.length, 2);
  f.now = cutoff + 60_000;
  await assert.rejects(f.port.stat(key, generation), generic);
  assert.equal(f.requests.length, 2);
});

test("concurrent local attempted create is spent before provider acknowledgement", async () => {
  const f = fixture();
  let release;
  f.onCreateToken = () => new Promise(resolve => { release = resolve; });
  f.queue.push(meta());
  const pending = f.port.create(key, payload);
  await assert.rejects(f.port.create(key, payload), generic);
  release();
  assert.equal((await pending).digest, sha);
  assert.equal(f.requests.length, 1);
});

test("an on-time dispatch whose error settles at cutoff or after cancellation emits no telemetry", async () => {
  for (const stop of [f => { f.now = cutoff; }, f => f.c.abort()]) {
    const f = fixture();
    let enter, reject;
    const entered = new Promise(resolve => { enter = resolve; });
    const codes = [];
    const port = f.build({ onWriteFailure: (...args) => codes.push(args) });
    f.queue.push(() => new Promise((_, reply) => { reject = reply; enter(); }));
    const pending = port.create(key, payload);
    // Install the rejection handler before abort can settle the operation.
    const assertion = assert.rejects(pending, { message: "Private workout storage evidence unavailable" });
    await entered;
    stop(f);
    reject(new Error("fixture sensitive provider error"));
    await assertion;
    await assert.rejects(port.create(key, payload), generic);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(codes, []);
  }
});

test("unmasked metadata read rejects missing, malformed and oversized finalization evidence before media", async () => {
  for (const response of [
    meta({ timeFinalized: undefined }),
    meta({ timeFinalized: "2026-02-31T12:00:00Z" }),
    meta({ metadata: { unneeded: "a".repeat(16 * 1024) } }),
  ]) {
    const f = fixture();
    // timeCreated is still present on each response; it cannot replace timeFinalized.
    f.queue.push(response, new Response(payload));
    await assert.rejects(f.port.stat(key, generation), generic);
    assert.equal(f.requests.length, 1);
    assert.deepEqual([...f.requests[0].u.searchParams.keys()], ["generation", "ifGenerationMatch"]);
  }
});
