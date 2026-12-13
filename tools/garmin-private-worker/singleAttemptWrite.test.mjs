import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { createSingleAttemptWrite } from "./singleAttemptWrite.mts";

const commit = "https://firestore.googleapis.com/v1/projects/malignant-metro/databases/training-garmin-private/documents:commit";
const upload = "https://storage.googleapis.com/upload/storage/v1/b/malignant-metro-training-garmin-private/o?" +
  new URLSearchParams({
    uploadType: "media", name: "private-import/" + "a".repeat(64), ifGenerationMatch: "0",
  });
const opts = () => ({
  method: "POST", redirect: "error", signal: new AbortController().signal,
  headers: { authorization: "Bearer synthetic-token", "content-type": "application/json" }, body: "{}",
});

test("one native dispatch per invocation; redirect, reset, throttle, and server error do not replay writes", async t => {
  const original = https.request;
  t.after(() => { https.request = original; syncBuiltinESMExports(); });
  let invocations = 0, writes = 0, disposition = 200;
  https.request = (url, options, response) => {
    invocations++;
    assert([commit, upload].includes(url.href));
    assert.equal(options.agent, false);
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.method, "POST");
    assert.equal(options.headers.connection, "close");
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = payload => {
      writes++;
      assert.equal(payload.toString(), "{}");
      queueMicrotask(() => {
        if (disposition === "reset") return req.emit("error", Error("test connection reset"));
        const res = Readable.from([Buffer.from("{}")]);
        res.statusCode = disposition;
        res.rawHeaders = ["content-type", "application/json", "location", "https://example.invalid"];
        response(res);
      });
    };
    queueMicrotask(() => {
      const socket = new EventEmitter();
      req.emit("socket", socket);
      socket.emit("secureConnect");
    });
    return req;
  };
  syncBuiltinESMExports();
  let now = 1000;
  const send = createSingleAttemptWrite(2000, () => now);
  for (const url of [commit, upload]) {
    disposition = 200;
    assert.deepEqual(await (await send(url, opts())).json(), {});
    for (const status of [307, 429, 503, "reset"]) {
      disposition = status;
      await assert.rejects(send(url, opts()), /closed/);
    }
  }
  assert.equal(invocations, 10);
  assert.equal(writes, 10);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(send(commit, { ...opts(), signal: cancel.signal }), /closed/);
  for (const url of [commit.replace("training-garmin-private", "(default)"), upload.replace("ifGenerationMatch=0", "ifGenerationMatch=1"),
    upload + "&ifGenerationMatch=0", upload + "&fields=bucket%2Cname%2Cgeneration%2CtimeFinalized%2Csize%2Cmd5Hash%2CcontentType%2CcontentEncoding",
    "https://example.invalid", commit.replace("https:", "http:")]) {
    await assert.rejects(send(url, opts()), /closed/);
  }
  now = 2000;
  await assert.rejects(send(upload, opts()), /closed/);
  now = 1999; // Once expiry is observed, the same transport cannot reopen after clock rollback.
  await assert.rejects(send(commit, opts()), /closed/);
  assert.equal(invocations, 10);
  assert.equal(writes, 10);
});

test("TLS handshake completing at cutoff cannot lead to a body handoff", async t => {
  const original = https.request;
  t.after(() => { https.request = original; syncBuiltinESMExports(); });
  let now = 1000, invocations = 0, writes = 0, destroyed = 0;
  https.request = () => {
    invocations++;
    const req = new EventEmitter();
    req.destroy = () => { destroyed++; };
    req.end = () => { writes++; };
    queueMicrotask(() => {
      const socket = new EventEmitter();
      req.emit("socket", socket);
      now = 2000;
      socket.emit("secureConnect");
    });
    return req;
  };
  syncBuiltinESMExports();
  await assert.rejects(createSingleAttemptWrite(2000, () => now)(upload, opts()), /closed/);
  assert.deepEqual([invocations, writes, destroyed], [1, 0, 1]);
});

test("only bounded documented Cloud Storage error codes reach the internal diagnostic; no retries", async t => {
  const original = https.request;
  t.after(() => { https.request = original; syncBuiltinESMExports(); });
  const privateText = "SECRET-FIXTURE-RAW-MESSAGE-ID";
  const fields = { error: { code: 400, status: "INVALID_ARGUMENT", message: privateText,
    errors: [{ reason: "invalidParameter", message: privateText, location: privateText }],
    details: [{ token: privateText }] } };
  const json = x => Buffer.from(JSON.stringify(x));
  let fixture, writes = 0, destroyed = 0;
  https.request = (url, opts, response) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      writes++;
      const res = new PassThrough();
      const baseDestroy = res.destroy;
      res.destroy = function (...args) {
        if (!res.destroyed) destroyed++;
        return baseDestroy.apply(res, args);
      };
      const { status = 400, headers = {}, body, slow = false } = fixture;
      res.statusCode = status;
      res.headers = { "content-type": "application/json; charset=UTF-8", ...headers };
      res.rawHeaders = Object.entries(res.headers).flat();
      response(res);
      if (slow) res.write(Buffer.from('{"error":'));
      else if (body) res.end(body);
      else res.end();
    };
    queueMicrotask(() => {
      const socket = new EventEmitter();
      req.emit("socket", socket);
      socket.emit("secureConnect");
    });
    return req;
  };
  syncBuiltinESMExports();
  const send = createSingleAttemptWrite(2000, () => 1000);
  async function expectFailure(f, expected, url = upload) {
    fixture = f;
    try { await send(url, opts()); assert.fail("expected failure"); }
    catch (e) {
      assert.equal(e.message, "Private write transport closed");
      assert.deepEqual(e.http, expected);
      assert.ok(!JSON.stringify(e).includes(privateText));
    }
  }
  await expectFailure({ body: json(fields) }, { status: 400, reason: "invalidParameter", canonical: "INVALID_ARGUMENT" });
  await expectFailure({ body: json({ error: { code: 400, status: privateText, errors: [{ reason: privateText }] } }) }, { status: 400 });
  await expectFailure({ body: json({ error: { code: 403, status: "INVALID_ARGUMENT", errors: [{ reason: "invalid" }] } }) }, { status: 400 });
  await expectFailure({ body: json({ error: { ...fields.error, errors: [{ reason: "invalid" }, { reason: "invalidParameter" }] } }) },
    { status: 400, canonical: "INVALID_ARGUMENT" });
  await expectFailure({ body: Buffer.concat([json(fields), Buffer.alloc(4096, 32)]) }, { status: 400 });
  await expectFailure({ body: json(fields), headers: { "content-length": "2049" } }, { status: 400 });
  await expectFailure({ body: json(fields), headers: { "content-length": "1999" } }, { status: 400 });
  await expectFailure({ body: json(fields), headers: { "content-encoding": "gzip" } }, { status: 400 });
  await expectFailure({ body: json(fields), headers: { "content-type": "text/plain" } }, { status: 400 });
  await expectFailure({ body: Buffer.from([0xff, 0xfe]) }, { status: 400 });
  await expectFailure({ slow: true }, { status: 400 });
  await expectFailure({ status: 307, body: json(fields) }, { status: 307 });
  await expectFailure({ body: json(fields) }, undefined, commit);
  assert.equal(destroyed, 13);
  fixture = { status: 200, body: json({ path: "normal-success-is-not-parsed-as-diagnostic" }) };
  assert.deepEqual(await (await send(upload, opts())).json(), { path: "normal-success-is-not-parsed-as-diagnostic" });
  assert.equal(writes, 14);
});
