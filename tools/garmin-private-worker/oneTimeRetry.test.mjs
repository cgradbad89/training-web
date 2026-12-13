import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { createDurablePrivateImport, privateImportApprovalBytes, privateImportObjectKey,
  privateImportPriorDigest, validPrivateRetryPredecessor } from "./durableImport.mts";
import { createPrivateImportFirestore } from "./durableImportFirestore.mts";
import { digestAcquisition, stepFingerprint } from "./acquisitionEvidence.mts";

const steps = ["associated", "detail", "fit", "token"];
const pin = Object.freeze({
  owner: "fixture-owner", account: "fixture-account", workout: "12345", cutoff: 15000,
  command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002",
  acquisition: { authorityDigest: "1".repeat(64), steps },
});
const next = Object.freeze({ ...pin, cutoff: 20000,
  command: "00000003-0000-4000-a000-000000000003", dispatch: "00000004-0000-4000-a000-000000000004",
  acquisition: { authorityDigest: "2".repeat(64), steps },
});
const payload = Buffer.from('{"synthetic":true}');
const session = "3".repeat(64);
const stamp = ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6 });
const asDoc = (data, begin, end = begin) => ({ data, create: stamp(begin), update: stamp(end) });
function sealed(p) {
  const keys = steps.map(step => stepFingerprint(p, p.acquisition.authorityDigest, step));
  return { pin: p, authorityDigest: p.acquisition.authorityDigest, session,
    attempts: Object.fromEntries(keys.map(k => [k, 1])), bytes: 4, closed: true,
    completed: keys, seal: { digest: digestAcquisition(payload), bytes: payload.byteLength } };
}
function prior() {
  return [
    asDoc({ pin, state: "quarantined" }, 12000, 14250),
    asDoc(pin, 14100), undefined, asDoc(sealed(pin), 12100, 14000),
  ];
}
const proof = snapshot => ({ priorSnapshotDigest: privateImportPriorDigest(snapshot), priorObjectKey: privateImportObjectKey(pin) });
const keys = generateKeyPairSync("ed25519");

test("same owner/account/activity, exact immutable sealed snapshot only; wrong digest, timing, receipt, seal or existing publication denied", () => {
  const snapshot = prior();
  const r = proof(snapshot);
  assert.equal(validPrivateRetryPredecessor(next, r, snapshot, 16000), true);
  for (const [changed, evidence, clock] of [
    [{ ...next, account: "different" }, snapshot, 16000],
    [{ ...next, owner: "different" }, snapshot, 16000],
    [{ ...next, workout: "23456" }, snapshot, 16000],
    [{ ...next, command: pin.command }, snapshot, 16000],
    [{ ...next, cutoff: pin.cutoff }, snapshot, 16000],
    [next, snapshot, 14999],
    [next, [asDoc({ pin, state: "published" }, 12000, 14250), ...snapshot.slice(1)], 16000],
    [next, [asDoc({ pin, state: "quarantined", generation: {} }, 12000, 14250), ...snapshot.slice(1)], 16000],
    [next, [snapshot[0], snapshot[1], asDoc({}, 14200), snapshot[3]], 16000],
    [next, [snapshot[0], snapshot[1], undefined, asDoc({ ...sealed(pin), closed: false }, 12100, 14000)], 16000],
  ]) assert.equal(validPrivateRetryPredecessor(changed, proof(evidence), evidence, clock), false);
  const updated = [asDoc({ pin, state: "quarantined" }, 12000, 14300), ...snapshot.slice(1)];
  assert.equal(validPrivateRetryPredecessor(next, r, updated, 16000), false);
  assert.equal(validPrivateRetryPredecessor(next, { ...r, priorObjectKey: privateImportObjectKey(next) }, snapshot, 16000), false);
});

function storeFixture(snapshot = prior(), existing = false) {
  const root = "projects/malignant-metro/databases/training-garmin-private/documents/garminPrivateImportOwners/";
// Use the same HTTP adapter and pin/receipt mapping as production. Server fixture serializes transactions.
  const db = new Map();
  const records = ["receipt", "dispatch", "publication", "acquisitionBudget"];
  const f = { now: 16000, writes: [], requests: [], acquire: 0, create: 0, db };
  const toIso = s => new Date(s.seconds * 1000 + s.nanoseconds / 1e6).toISOString();
  const remote = (name, stored) => ({ name, fields: { payload: { stringValue: JSON.stringify(stored.data) } },
    createTime: toIso(stored.create), updateTime: toIso(stored.update) });
  let tail = Promise.resolve();
  let unlock;
  let initial = true;
  const config = {
    now: () => f.now, retry: { pin: next, prior: proof(snapshot) }, token: async () => "fixture-credential",
    async fetch(url, init) {
      const method = url.slice(url.lastIndexOf(":") + 1);
      const request = JSON.parse(init.body);
      f.requests.push(method);
      if (method === "beginTransaction") {
        let done;
        const resumed = new Promise(resolve => { done = resolve; });
        const prev = tail;
        tail = prev.then(() => resumed);
        await prev;
        unlock = done;
        return Response.json({ transaction: "eA==" });
      }
      if (method === "batchGet") {
        assert.equal(request.documents.length, 8);
        const paths = request.documents;
        assert(paths.every(n => n.startsWith(root)));
        assert.deepEqual(paths.map(x => x.split("/").slice(-2).join("/")),
          [...records.map(k => "oneTimeRetry/" + k), ...records.map(k => "oneTime/" + k)]);
        if (initial) {
          initial = false;
          snapshot.forEach((d, i) => { if (d) db.set(paths[i + 4], remote(paths[i + 4], d)); });
        }
        return Response.json(paths.map(n => db.has(n) ? { found: db.get(n) } : { missing: n }));
      }
      if (method === "commit") {
        const t = new Date(++f.now).toISOString();
        for (const w of request.writes) {
          const n = w.update.name;
          assert(n.includes("/oneTimeRetry/"));
          assert.equal(db.has(n), w.currentDocument.exists);
          db.set(n, { name: n, fields: w.update.fields, createTime: db.get(n)?.createTime ?? t, updateTime: t });
          f.writes.push(n);
        }
        unlock();
        return Response.json({ commitTime: t });
      }
      assert.equal(method, "rollback");
      unlock();
      return Response.json({});
    },
  };
  const store = createPrivateImportFirestore(config);
  let object = existing ? { key: config.retry.prior.priorObjectKey, generation: "1", created: stamp(14500),
    digest: digestAcquisition(payload) } : undefined;
  const ports = {
    async acquire() {
      f.acquire++;
      await store.run(next.owner, true, async tx => tx.createAcquisitionBudget(sealed(next)), next.cutoff);
      return payload;
    },
    async create(key) {
      f.create++;
      assert.equal(key, config.retry.prior.priorObjectKey);
      assert.notEqual(key, privateImportObjectKey(next));
      if (object) throw Error("synthetic provider precondition 412");
      f.now++;
      return (object = { key, generation: "2", created: stamp(f.now), digest: digestAcquisition(payload) });
    },
    async stat(key, generation) {
      return object?.key === key && object.generation === generation ? object : undefined;
    },
  };
  f.store = store;
  f.make = (signedProof = config.retry.prior, approval = sign(null, privateImportApprovalBytes(next, signedProof), keys.privateKey)) =>
    createDurablePrivateImport({ pin: next, retry: signedProof, signature: approval, publicKey: keys.publicKey,
      store, ports, now: () => f.now, acquisitionBudget: { acknowledgedSeal: () => session } });
  return f;
}

test("signed scoped retry crosses the real REST ledger adapter, once across instances; existing evidence unchanged", async () => {
  const f = storeFixture();
  const signOriginal = sign(null, privateImportApprovalBytes(next), keys.privateKey);
  assert.throws(() => f.make(proof(prior()), signOriginal), /invalid private import policy/);
  await assert.rejects(f.store.run("other", false, tx => tx.readReceipt()), /invalid retry owner/);
  assert.equal(f.requests.length, 0);
  const attempts = await Promise.all(Array.from({ length: 5 }, () => f.make().import(next)));
  assert.equal(attempts.filter(x => x === "published").length, 1);
  assert.deepEqual([f.acquire, f.create], [1, 1]);
  assert.equal([...f.db.keys()].filter(p => p.includes("/oneTime/")).length, 3);
  assert(!f.writes.some(p => p.includes("/oneTime/")));
  assert.equal((await f.make().status(next)).status, "published");
});

test("old generation wins create-if-absent race: no additional object or accepted workout, retry slot stays spent", async () => {
  const f = storeFixture(prior(), true);
  assert.equal(await f.make().import(next), "quarantined");
  assert.equal(await f.make().import(next), "quarantined");
  assert.deepEqual([f.acquire, f.create], [1, 1]);
  assert(!f.writes.some(p => p.endsWith("/publication")));
});

test("accepted predecessor, admission at prior lead time, and passed retry cutoff create nothing", async () => {
  const p = prior();
  p[2] = asDoc({}, 14222);
  const accepted = storeFixture(p);
  assert.equal(await accepted.make().import(next), "quarantined");
  assert.deepEqual([accepted.acquire, accepted.create, accepted.writes.length], [0, 0, 0]);
  const tooSoon = storeFixture();
  tooSoon.now = pin.cutoff - 1;
  assert.equal(await tooSoon.make().import(next), "quarantined");
  assert.deepEqual([tooSoon.acquire, tooSoon.create, tooSoon.writes.length], [0, 0, 0]);
  const expired = storeFixture();
  expired.now = next.cutoff;
  assert.equal(await expired.make().import(next), "quarantined");
  assert.deepEqual([expired.acquire, expired.create, expired.writes.length], [0, 0, 0]);
});

test("offline signing proof must use the exact prior owner paths, native nanosecond timestamps, and old key", async () => {
  const { createHash } = await import("node:crypto");
  const { preparePrivateImportRetryProof } = await import("./oneTimeRetryProof.mts");
  const root = "projects/malignant-metro/databases/training-garmin-private/documents/garminPrivateImportOwners/" +
    createHash("sha256").update(next.owner).digest("hex") + "/oneTime/";
  const p = prior();
  // Fractional nanosecond information must survive independently of JS Date truncation.
  p[0].update.nanoseconds += 251;
  const iso = s => new Date(s.seconds * 1000).toISOString().slice(0, -5) + "." + String(s.nanoseconds).padStart(9, "0") + "Z";
  const rows = ["receipt", "dispatch", "publication", "acquisitionBudget"].map((key, i) => {
    const name = root + key;
    const d = p[i];
    return d ? { found: { name, createTime: iso(d.create), updateTime: iso(d.update), fields: { payload: { stringValue: JSON.stringify(d.data) } } } } :
      { missing: name };
  });
  const retry = proof(p);
  assert.deepEqual(preparePrivateImportRetryProof(next, [...rows].reverse(), retry.priorObjectKey, 16000), retry);
  assert.throws(() => preparePrivateImportRetryProof(next, rows, privateImportObjectKey(next), 16000), /unavailable/);
  const bad = structuredClone(rows);
  bad[0].found.name = bad[0].found.name.replace("/oneTime/", "/oneTimeRetry/");
  assert.throws(() => preparePrivateImportRetryProof(next, bad, retry.priorObjectKey, 16000), /unavailable/);
  assert.throws(() => preparePrivateImportRetryProof(next, rows.slice(0, 3), retry.priorObjectKey, 16000), /unavailable/);
});

test("production manifest parser preserves clean legacy format, binds retry only to final exact proof field", async () => {
  const { parseProductionWorkerConfig } = await import("./productionComposition.mts");
  const attachment = Buffer.alloc(64, 7).toString("base64url");
  const manifest = {
    owner: next.owner, account: next.account, workout: next.workout, command: next.command, dispatch: next.dispatch,
    workoutStartMs: Date.UTC(2024, 0, 1), permitSpki: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    continuityKey: Buffer.alloc(32, 3).toString("base64url"),
    credentialDigest: "3".repeat(64), garminAccountDigest: "4".repeat(64),
    secretResource: "projects/969397424975/secrets/garmin-private-test/versions/1", secretSha256: "5".repeat(64),
    keyExpiresAt: Date.UTC(2027, 0, 1), importSignature: attachment, workerSignature: attachment, outdoorSignature: attachment,
  };
  const cutoff = Date.UTC(2026, 11, 31);
  const rev = "training-web-garmin-private-synthetic";
  const encode = c => Buffer.from(JSON.stringify(c)).toString("base64url");
  assert.equal(parseProductionWorkerConfig(encode(manifest), cutoff, rev).retry, undefined);
  const proofValue = proof(prior());
  assert.deepEqual(parseProductionWorkerConfig(encode({ ...manifest, retry: proofValue }), cutoff, rev).retry, proofValue);
  assert.throws(() => parseProductionWorkerConfig(encode({ retry: proofValue, ...manifest }), cutoff, rev), /configuration unavailable/);
  for (const retry of [{}, null, { ...proofValue, priorObjectKey: "wrong" }, { ...proofValue, secondRetry: 1 }]) {
    assert.throws(() => parseProductionWorkerConfig(encode({ ...manifest, retry }), cutoff, rev), /configuration unavailable/);
  }
});
