import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createProductionPersistence } from "./productionPersistence.mts";
import { createPrivateObjectWitness } from "./privateObjectWitness.mts";
import { createProductionGooglePorts, productionRuntimePrincipal } from "./productionIdentity.mts";

const prefix = "https://firestore.googleapis.com/v1/projects/malignant-metro/databases/training-garmin-private/documents";
const gBase = "https://storage.googleapis.com";
const bucket = "malignant-metro-training-garmin-private";
const key = "private-import/" + "a".repeat(64);
const contents = Buffer.from('{"summary":1}');
const gen = "1234";
const cutoff = 4000;
const pin = { owner: "fixture_owner", account: "fixture_account", workout: "fixture_workout",
  command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002", cutoff };

function fixture(t) {
  const original = https.request;
  t.after(() => { https.request = original; syncBuiltinESMExports(); });
  const reads = [], writes = [], tokens = [];
  const f = { reads, writes, tokens, now: 1000, failWrite: false, writeStatus: 200, metadataPatch: {}, errorBody: undefined };
  const metadata = {
    bucket, name: key, generation: gen, timeFinalized: "1970-01-01T00:00:01.234Z", size: String(contents.length),
    contentType: "application/json", md5Hash: createHash("md5").update(contents).digest("base64"),
    storageClass: "STANDARD", metadata: { unused: "this unsupplied field cannot be required" },
  };
  https.request = (url, options, callback) => {
    assert.equal(options.agent, false);
    assert.equal(options.rejectUnauthorized, true);
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = bytes => {
      writes.push({ url: url.href, options, body: bytes.toString() });
      const isFirestore = url.href === prefix + ":commit";
      const body = isFirestore ? { commitTime: "1970-01-01T00:00:01.100Z" } :
        f.errorBody ?? { ...metadata, ...f.metadataPatch };
      const result = Readable.from([Buffer.from(JSON.stringify(body))]);
      result.statusCode = f.failWrite ? 503 : f.writeStatus;
      result.headers = { "content-type": "application/json" };
      result.rawHeaders = ["content-type", "application/json"];
      queueMicrotask(() => callback(result));
    };
    queueMicrotask(() => {
      const socket = new EventEmitter();
      req.emit("socket", socket);
      socket.emit("secureConnect");
    });
    return req;
  };
  syncBuiltinESMExports();
  const config = {
    cutoff, now: () => f.now,
    getFirestoreToken: async () => { tokens.push("firestore"); return "fixture-firestore"; },
    getGcsCreateToken: async () => { tokens.push("create"); return "fixture-creator"; },
    getGcsReadToken: async () => { tokens.push("read"); return "fixture-reader"; },
    readRequest: async (url, init) => {
      const hdrs = new Headers(init.headers);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(hdrs.get("accept-encoding"), "identity");
      reads.push([url, init.method, hdrs.get("authorization")]);
      if (url === prefix + ":beginTransaction") return Response.json({ transaction: "dHg=" });
      if (url === prefix + ":batchGet") return Response.json(JSON.parse(init.body).documents.map(missing => ({ missing })));
      if (url === prefix + ":rollback") return Response.json({});
      const g = new URL(url);
      assert(g.origin === gBase && g.searchParams.get("generation") === gen && g.searchParams.get("ifGenerationMatch") === gen);
      // Hosted Cloud Storage returns the field in full metadata but rejects this
      // same field as a partial response selector. Reproduce that exact distinction.
      if (g.searchParams.get("fields")?.split(",").includes("timeFinalized")) {
        return Response.json({ error: { code: 400, message: "Invalid field selection timeFinalized",
          errors: [{ reason: "invalidParameter" }] } }, { status: 400 });
      }
      if (g.searchParams.has("alt")) return new Response(contents);
      assert.deepEqual([...g.searchParams.keys()], ["generation", "ifGenerationMatch"]);
      return Response.json(metadata);
    },
  };
  f.persistence = createProductionPersistence(config);
  f.config = config;
  f.witness = createPrivateObjectWitness({ key, cutoff, reconcileUntil: 8000, maxNormalizedBytes: 512,
    now: () => f.now, ...f.persistence.gcs });
  return f;
}

test("production persistence sends exactly one typed native Commit and GCS create; scoped reads use only the injected read seam", async t => {
  const f = fixture(t);
  const { store } = f.persistence;
  const result = await store.run(pin.owner, true, async tx => {
    assert.equal(await tx.readReceipt(), undefined);
    tx.createReceipt({ pin, state: "admitted" });
    return "sent";
  }, cutoff);
  assert.equal(result, "sent");
  assert.deepEqual(f.reads.map(r => r[0]), [prefix + ":beginTransaction", prefix + ":batchGet"]);
  await store.run(pin.owner, false, tx => tx.readReceipt());
  const g = await f.witness.create(key, contents);
  assert.deepEqual(await f.witness.stat(key, gen), g);
  const [commit, upload] = f.writes;
  assert.equal(commit.url, prefix + ":commit");
  assert.equal(commit.options.headers.authorization, "Bearer fixture-firestore");
  assert.equal(JSON.parse(commit.body).writes[0].currentDocument.exists, false);
  const u = new URL(upload.url);
  assert.equal(u.pathname, "/upload/storage/v1/b/" + bucket + "/o");
  assert.equal(u.searchParams.get("ifGenerationMatch"), "0");
  assert.equal(u.searchParams.has("fields"), false);
  assert.equal(upload.options.headers.authorization, "Bearer fixture-creator");
  assert.equal(upload.body, contents.toString());
  assert.equal(f.writes.length, 2);
  assert.equal(f.reads.length, 7);
  assert(f.reads.filter(r => r[0].startsWith(gBase)).every(r => r[1] === "GET" && r[2] === "Bearer fixture-reader"));
});

test("bad scope and changed cutoff close before a read seam call; native failure cannot fall back", async t => {
  const f = fixture(t);
  const { gcs, store } = f.persistence;
  const o = { method: "GET", signal: new AbortController().signal, redirect: "error", cache: "no-store", headers: {
    authorization: "Bearer fixture-reader",
  } };
  for (const uri of [
    gBase + "/storage/v1/b/" + bucket + "/o", gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key),
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=9&alt=media",
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=1&alt=media&alt=media",
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=1&fields=bucket,name,generation,timeFinalized,size,md5Hash,contentType,contentEncoding",
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=1&fields=timeFinalized",
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=1&generation=1",
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=1&alt=json",
    gBase + "/storage/v1/b/" + bucket + "/o/" + encodeURIComponent(key) + "?generation=1&ifGenerationMatch=1&alt=media&fields=timeFinalized",
    prefix + ":commit",
  ]) await assert.rejects(gcs.request(uri, o), /closed/);
  await assert.rejects(store.run(pin.owner, true, tx => tx.readReceipt(), cutoff + 1), /closed/);
  assert.equal(f.reads.length + f.writes.length + f.tokens.length, 0);
  assert.throws(() => createProductionPersistence({ ...f.config, writeRequest: f.config.readRequest }), /closed/);
  f.failWrite = true;
  await assert.rejects(f.witness.create(key, contents), /unavailable/);
  await assert.rejects(f.witness.create(key, contents), /unavailable/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.reads.length, 0);
});

test("failed native Firestore commit has no fallback; new write cannot open a transaction at cutoff", async t => {
  const f = fixture(t);
  const { store } = f.persistence;
  f.failWrite = true;
  const create = async tx => tx.createReceipt({ pin, state: "admitted" });
  await assert.rejects(store.run(pin.owner, true, create, cutoff), /transaction unavailable/);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.reads.map(r => r[0]), [prefix + ":beginTransaction", prefix + ":batchGet"]);
  f.now = cutoff;
  await assert.rejects(store.run(pin.owner, true, create, cutoff), /closed/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.reads.length, 2);
  await store.run(pin.owner, false, tx => tx.readReceipt());
  assert.equal(f.writes.length, 1);
  assert.equal(f.reads.length, 5);
});

test("service shutdown blocks every later token, transaction and object write, including in-flight issuance", async t => {
  const f = fixture(t);
  const shutdown = new AbortController();
  let began, release;
  const started = new Promise(resolve => { began = resolve; });
  let tokenSignal;
  const p = createProductionPersistence({ ...f.config, shutdown: shutdown.signal,
    async getGcsCreateToken(signal) {
      tokenSignal = signal;
      f.tokens.push("create-started");
      began();
      await new Promise(resolve => { release = resolve; });
      return "fixture-creator";
    } });
  const witness = createPrivateObjectWitness({ key, cutoff, reconcileUntil: 8000, maxNormalizedBytes: 512,
    now: () => f.now, ...p.gcs });
  const pending = witness.create(key, contents);
  await started;
  shutdown.abort();
  assert.equal(tokenSignal.aborted, true);
  release();
  await assert.rejects(pending, /unavailable/);
  await assert.rejects(p.store.run(pin.owner, true, async tx => tx.createReceipt({ pin, state: "admitted" }), cutoff), /closed/);
  await assert.rejects(p.store.run(pin.owner, false, tx => tx.readReceipt()), /closed/);
  await assert.rejects(witness.stat(key, gen), /unavailable/);
  assert.deepEqual(f.tokens, ["create-started"]);
  assert.equal(f.writes.length + f.reads.length, 0);
});

test("service shutdown during Firestore work does not issue a commit credential", async t => {
  const f = fixture(t);
  const shutdown = new AbortController();
  const p = createProductionPersistence({ ...f.config, shutdown: shutdown.signal });
  await assert.rejects(p.store.run(pin.owner, true, async tx => {
    tx.createReceipt({ pin, state: "admitted" });
    shutdown.abort();
  }, cutoff), /transaction unavailable/);
  assert.deepEqual(f.tokens, ["firestore", "firestore"]);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.reads.map(r => r[0]), [prefix + ":beginTransaction", prefix + ":batchGet"]);
});

test("production credential-to-native-upload path tolerates modeled IAM clock skew and keeps HTTP failure opaque", async t => {
  const f = fixture(t);
  const stages = [], diagnostics = [], mints = [];
  let clockSkewMs = 200;
  let overrideRemainingMs;
  const base = "http://metadata.google.internal/computeMetadata/v1/";
  const runtimeToken = "synthetic-runtime-token";
  const storageToken = "synthetic-storage-token";
  const ports = createProductionGooglePorts({ now: () => f.now, request: async (url, init) => {
    if (url.startsWith(base)) {
      const headers = { "Metadata-Flavor": "Google" };
      const field = url.slice(base.length);
      if (field.endsWith("/token")) {
        assert.equal(field, "instance/service-accounts/" + productionRuntimePrincipal + "/token");
        return Response.json({ access_token: runtimeToken, token_type: "Bearer", expires_in: 300 }, { headers });
      }
      const value = { "project/project-id": "malignant-metro", "project/numeric-project-id": "969397424975",
        "instance/region": "projects/969397424975/regions/us-east1",
        "instance/service-accounts/default/email": productionRuntimePrincipal }[field];
      assert.ok(value);
      return new Response(value, { headers });
    }
    assert.match(url, /\/garmin-private-writer@malignant-metro\.iam\.gserviceaccount\.com:generateAccessToken$/);
    assert.equal(init.headers.authorization, "Bearer " + runtimeToken);
    const body = JSON.parse(init.body);
    mints.push(body);
    assert.deepEqual(body.scope, ["https://www.googleapis.com/auth/devstorage.read_write"]);
    const match = /^(\d+)s$/.exec(body.lifetime);
    assert.ok(match);
    const remaining = overrideRemainingMs ?? Number(match[1]) * 1000 + clockSkewMs;
    return Response.json({ accessToken: storageToken, expireTime: new Date(f.now + remaining).toISOString() });
  } });
  const persistence = createProductionPersistence({ ...f.config,
    getGcsCreateToken: signal => ports.accessToken("create-object", signal) });
  const witness = () => createPrivateObjectWitness({ key, cutoff, reconcileUntil: 8000,
    maxNormalizedBytes: 512, now: () => f.now, ...persistence.gcs, onWriteFailure: (code, http) => { stages.push(code); diagnostics.push(http); } });
  const first = witness();
  assert.equal((await first.create(key, contents)).generation, gen);
  assert.deepEqual(stages, []);
  assert.deepEqual(mints[0], { scope: ["https://www.googleapis.com/auth/devstorage.read_write"], lifetime: "570s" });
  assert.equal(f.writes[0].options.headers.authorization, "Bearer " + storageToken);

  const wrongWindow = witness();
  overrideRemainingMs = 600_001;
  await assert.rejects(wrongWindow.create(key, contents), /storage evidence unavailable/);
  await assert.rejects(wrongWindow.create(key, contents), /storage evidence unavailable/);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(stages, ["storage-write-credential"]);

  overrideRemainingMs = undefined;
  clockSkewMs = 1;
  f.writeStatus = 403;
  const forbidden = witness();
  await assert.rejects(forbidden.create(key, contents), { message: "Private workout storage evidence unavailable" });
  await assert.rejects(forbidden.create(key, contents), /storage evidence unavailable/);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(stages, ["storage-write-credential", "storage-write-http-auth"]);

  f.writeStatus = 412;
  await assert.rejects(witness().create(key, contents), /storage evidence unavailable/);
  assert.deepEqual(stages.slice(-1), ["storage-write-http-conflict"]);

  f.writeStatus = 200;
  f.metadataPatch = { timeFinalized: null };
  await assert.rejects(witness().create(key, contents), /storage evidence unavailable/);
  assert.deepEqual(stages.slice(-1), ["storage-write-acknowledgment"]);
  f.writeStatus = 400;
  f.errorBody = { error: { code: 400, status: "INVALID_ARGUMENT", message: "fixture secret must never leave response",
    errors: [{ reason: "invalidParameter", location: "fixture secret field" }] } };
  await assert.rejects(witness().create(key, contents), { message: "Private workout storage evidence unavailable" });
  assert.deepEqual(stages.slice(-1), ["storage-write-http-other"]);
  assert.deepEqual(diagnostics, [undefined, { status: 403 }, { status: 412 }, undefined,
    { status: 400, reason: "invalidParameter", canonical: "INVALID_ARGUMENT" }]);
  assert.equal(mints.length, 6);
  assert.equal(f.writes.length, 5);
  assert.equal(f.reads.length, 0);
});
