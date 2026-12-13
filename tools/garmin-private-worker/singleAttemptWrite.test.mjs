import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createSingleAttemptWrite } from "./singleAttemptWrite.mts";

const commit = "https://firestore.googleapis.com/v1/projects/malignant-metro/databases/training-garmin-private/documents:commit";
const upload = "https://storage.googleapis.com/upload/storage/v1/b/malignant-metro-training-garmin-private/o?" +
  new URLSearchParams({
    uploadType: "media", name: "private-import/" + "a".repeat(64), ifGenerationMatch: "0",
    fields: "bucket,name,generation,timeFinalized,size,md5Hash,contentType,contentEncoding",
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
    upload + "&ifGenerationMatch=0", "https://example.invalid", commit.replace("https:", "http:")]) {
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
