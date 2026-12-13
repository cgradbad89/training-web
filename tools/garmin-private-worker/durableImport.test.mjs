import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createDurablePrivateImport } from "./durableImport.mts";
import { createDurableImportBudget, durableProviderAuthorityDigest } from "./durableImportBudget.mts";
import { digestAcquisition } from "./acquisitionEvidence.mts";
import { createPrivateImportFirestore } from "./durableImportFirestore.mts";

const pin = {
  owner: "fixture_owner", account: "fixture_account", workout: "fixture_workout",
  command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002", cutoff: 4000,
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const signed = p => sign(null, Buffer.from(JSON.stringify([
  p.acquisition ? "training-web-private-import-profiled-v1" : "training-web-private-import-v1",
  "malignant-metro", "training-garmin-private", "POST private-import", p.owner, p.account, p.workout, p.command, p.dispatch, p.cutoff,
  ...(p.acquisition ? [p.acquisition.authorityDigest, p.acquisition.steps] : []),
])), privateKey);
const stamp = ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6 });
const wait = () => {
  let resume;
  const pause = new Promise(resolve => { resume = resolve; });
  return { resume, pause };
};
function fixture() {
  const f = { now: 1000, acquired: 0, created: 0, stats: 0, docs: {}, writes: 0 };
  let tail = Promise.resolve();
  const store = f.store = {
    run(owner, write, fn, commitBefore) {
      assert.equal(owner, pin.owner);
      const run = tail.then(async () => {
        const buffer = [];
        const put = (name, data, create) => {
          assert.equal(write, true);
          buffer.push(() => {
            if (create && f.docs[name]) throw Error("already exists");
            return [name, { data: structuredClone(data), create: f.docs[name]?.create ?? stamp(f.forcedCommitTime ?? f.now), update: stamp(f.forcedCommitTime ?? f.now) }];
          });
        };
        const result = await fn({
          readAcquisitionBudget: async () => structuredClone(f.docs.budget),
          createAcquisitionBudget: data => put("budget", data, true),
          putAcquisitionBudget: data => put("budget", data, false),
          readReceipt: async () => structuredClone(f.docs.receipt),
          readDispatch: async () => structuredClone(f.docs.dispatch),
          readWitness: async () => structuredClone(f.docs.witness),
          createReceipt: data => put("receipt", data, true),
          putReceipt: data => put("receipt", data, false),
          createDispatch: data => put("dispatch", data, true),
          createWitness: data => put("witness", data, true),
        });
        if (buffer.length) {
          assert.equal(commitBefore, pin.cutoff);
          if (f.now >= commitBefore) throw Error("mutation was not physically dispatched");
          f.writes++;
          await f.beforeCommit?.();
          Object.assign(f.docs, Object.fromEntries(buffer.map(x => x())));
          await f.afterCommit?.();
        }
        return result;
      });
      tail = run.catch(() => {});
      return run;
    },
  };
  const ports = {
    async acquire() { f.acquired++; await f.perAcquire?.(); return f.payload ?? {}; },
    async create(key) {
      f.created++;
      await f.perCreate?.();
      f.blob = { key, generation: "551", digest: f.payload instanceof Uint8Array ? digestAcquisition(f.payload) : "a".repeat(64), created: stamp(f.now) };
      await f.afterCreate?.();
      return structuredClone(f.blob);
    },
    async stat(key, generation) {
      f.stats++;
      return f.perStat ? f.perStat(key, generation) :
        f.blob?.key === key && f.blob.generation === generation ? structuredClone(f.blob) : undefined;
    }
  };
  f.make = (p = pin, signature = signed(p)) => createDurablePrivateImport({ pin: p, signature, publicKey, store, ports, now: () => f.now, acquisitionBudget: f.ledger });
  return f;
}

test("exact signature, owner, account, workout, command, dispatch and cutoff; no acquisition on mismatches", async () => {
  const f = fixture();
  const svc = f.make();
  for (const k of Object.keys(pin)) {
    const other = { ...pin, [k]: k === "cutoff" ? 5000 : k === "command" || k === "dispatch" ? pin.command.replace("0001-", "0003-") : "other" };
    if (other[k] === pin[k]) continue;
    assert.equal(await svc.import(other), "missing");
    assert.throws(() => f.make(other, signed(pin)), /invalid private import policy/);
  }
  assert.deepEqual([f.writes, f.acquired, f.created], [0, 0, 0]);
});

test("one durable command across instances, duplicate races and a higher signed command never rearm it", async () => {
  const f = fixture();
  const values = await Promise.all(Array.from({ length: 12 }, () => f.make().import(pin)));
  assert.equal(values.filter(v => v === "published").length, 1);
  assert.deepEqual([f.acquired, f.created], [1, 1]);
  const svc = f.make();
  assert.deepEqual(await svc.status(pin), { status: "published", generation: f.blob });
  const newer = { ...pin, command: "00000003-0000-4000-a000-000000000003", cutoff: 5000 };
  assert.equal(await f.make(newer).import(newer), "quarantined");
  assert.deepEqual([f.acquired, f.created], [1, 1]);
});

test("expired before admission, admission acknowledgement crossing, and cancellation before any work", async () => {
  const a = fixture(); a.now = pin.cutoff;
  assert.equal(await a.make().import(pin), "quarantined");
  assert.deepEqual([a.writes, a.acquired, a.created], [0, 0, 0]);
  const b = fixture(); b.beforeCommit = () => { b.now = pin.cutoff; };
  assert.equal(await b.make().import(pin), "quarantined");
  assert.deepEqual([b.acquired, b.created], [0, 0]);
  const c = fixture();
  assert.equal(await c.make().cancel(pin), "cancelled");
  assert.equal(await c.make().import(pin), "cancelled");
  assert.deepEqual([c.acquired, c.created], [0, 0]);
});

test("cross-instance cancellation during provider phase removes eligibility to dispatch", async () => {
  const f = fixture(); const started = wait(); const end = wait();
  f.perAcquire = async () => { started.resume(); await end.pause; };
  const pending = f.make().import(pin);
  await started.pause;
  assert.equal(await f.make().cancel(pin), "cancelled");
  end.resume();
  assert.equal(await pending, "cancelled");
  assert.deepEqual([f.acquired, f.created], [1, 0]);
});

test("late dispatch-transaction acknowledgement never starts object write", async () => {
  const f = fixture();
  f.afterCommit = () => { if (f.writes === 2) f.now = pin.cutoff; };
  assert.equal(await f.make().import(pin), "quarantined");
  assert.deepEqual([f.acquired, f.created], [1, 0]);
});

test("an already-dispatched object can settle late; stable exact reconciliation cannot publish or rearm it", async () => {
  const f = fixture(); const started = wait(); const end = wait();
  f.perCreate = async () => { started.resume(); await end.pause; };
  const svc = f.make();
  const pending = svc.import(pin);
  await started.pause;
  f.now = pin.cutoff;
  assert.deepEqual(await f.make().status(pin), { status: "quarantined" });
  end.resume();
  assert.equal(await pending, "quarantined");
  const statKey = f.blob.key;
  assert.equal(await svc.reconcile(pin, { ...f.blob, key: statKey + "other" }), "quarantined");
  assert.equal(await svc.reconcile(pin, { ...f.blob, generation: "552" }), "quarantined");
  assert.equal(await svc.reconcile(pin, f.blob), "quarantine-observed");
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
  assert.equal(await f.make().import(pin), "quarantined");
  assert.deepEqual([f.acquired, f.created], [1, 1]);
  assert.equal(f.docs.witness, undefined);
});

test("publish RPC authorized early but committed at exact cutoff is never selected", async () => {
  const f = fixture(); f.beforeCommit = () => { if (f.writes === 3) f.now = pin.cutoff; };
  const svc = f.make();
  assert.equal(await svc.import(pin), "quarantined");
  assert.ok(f.docs.witness);
  assert.deepEqual(await f.make().status(pin), { status: "quarantined" });
  assert.equal(await svc.reconcile(pin, f.blob), "quarantine-observed");
  assert.equal(await f.make().import(pin), "quarantined");
});

test("lost admission ACK and ambiguous object ACK never retry", async () => {
  const f = fixture(); f.afterCommit = () => { throw Error("unknown transaction result"); };
  assert.equal(await f.make().import(pin), "quarantined");
  assert.equal(await f.make().import(pin), "pending");
  assert.deepEqual([f.writes, f.acquired, f.created], [1, 0, 0]);
  const g = fixture(); g.afterCreate = () => { throw Error("unknown storage result"); };
  assert.equal(await g.make().import(pin), "quarantined");
  assert.equal(await g.make().import(pin), "quarantined");
  assert.deepEqual([g.acquired, g.created], [1, 1]);
  g.now = pin.cutoff;
  assert.equal(await g.make().reconcile(pin, g.blob), "quarantine-observed");
  assert.deepEqual(await g.make().status(pin), { status: "quarantined" });
});

test("publish lost ACK without late commit becomes visible only after independent immutable stable status proof", async () => {
  const f = fixture();
  f.afterCommit = () => { if (f.writes === 3) throw Error("lost ACK"); };
  const svc = f.make();
  assert.equal(await svc.import(pin), "quarantined");
  f.perStat = () => f.stats % 2 ? { ...f.blob, digest: "b".repeat(64) } : f.blob;
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
  f.perStat = undefined;
  assert.deepEqual(await svc.status(pin), { status: "published", generation: f.blob });
  assert.deepEqual([f.acquired, f.created], [1, 1]);
});

test("tampered immutable witness, later update, or unstable storage cannot be selected", async () => {
  const f = fixture();
  const svc = f.make();
  assert.equal(await svc.import(pin), "published");
  const good = structuredClone(f.docs.witness);
  f.docs.witness.data.pin.account = "other";
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
  f.docs.witness = { ...good, update: stamp(1001) };
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
  f.docs.witness = good;
  f.perStat = () => ({ ...f.blob, generation: "888" });
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
});

function restHarness({ closeAtCommit = false, loseCommit = false, resultRows } = {}) {
  const calls = [];
  let time = 1000;
  let tokenCalls = 0;
  const config = {
    now: () => time,
    async token() {
      tokenCalls++;
      if (closeAtCommit && tokenCalls === 3) time = pin.cutoff;
      return "synthetic.opaque";
    },
    async fetch(url, init) {
      assert.match(url, /^https:\/\/firestore\.googleapis\.com\/v1\/projects\/malignant-metro\/databases\/training-garmin-private\/documents:(?:beginTransaction|batchGet|commit|rollback)$/);
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.equal(init.headers.authorization, "Bearer synthetic.opaque");
      const method = url.split(":").at(-1);
      const body = JSON.parse(init.body);
      calls.push({ method, body });
      if (method === "beginTransaction") return Response.json({ transaction: "AQ==" });
      if (method === "batchGet") return Response.json(resultRows ?? body.documents.map(name => ({ missing: name, readTime: "1970-01-01T00:00:01Z" })));
      if (method === "commit" && loseCommit) throw Error("DO NOT REFLECT internal failure detail");
      return Response.json({});
    }
  };
  return { calls, config };
}

test("Firestore explicit transport uses fixed named target, locked private snapshot, one Commit and atomic preconditions", async () => {
  const { calls, config } = restHarness();
  assert.throws(() => createPrivateImportFirestore({ ...config, database: "(default)" }), /cannot be overridden/);
  assert.throws(() => createPrivateImportFirestore({ ...config, project: "another-project" }), /cannot be overridden/);
  const store = createPrivateImportFirestore(config);
  await store.run(pin.owner, true, async t => {
    assert.equal(await t.readReceipt(), undefined);
    t.createReceipt({ pin, state: "dispatched" });
    t.createDispatch(pin);
  }, pin.cutoff);
  assert.deepEqual(calls.map(c => c.method), ["beginTransaction", "batchGet", "commit"]);
  assert.deepEqual(calls[0].body, { options: { readWrite: {} } });
  assert.equal(calls[1].body.transaction, "AQ==");
  assert.ok(calls[1].body.documents.every(p => /\/garminPrivateImportOwners\/[a-f0-9]{64}\/oneTime\/(?:receipt|dispatch|publication|acquisitionBudget)$/.test(p)));
  const { transaction, writes } = calls[2].body;
  assert.equal(transaction, "AQ==");
  assert.deepEqual(writes.map(w => w.currentDocument), [{ exists: false }, { exists: false }]);
  assert.deepEqual(JSON.parse(writes[1].update.fields.payload.stringValue), pin);
});

test("transport rechecks cutoff after token acquisition and never sends or retries ambiguous Commit", async () => {
  for (const scenario of [ { closeAtCommit: true }, { loseCommit: true } ]) {
    const { calls, config } = restHarness(scenario);
    let entered = 0;
    await assert.rejects(createPrivateImportFirestore(config).run(pin.owner, true, async t => {
      entered++;
      t.createReceipt({ pin, state: "admitted" });
    }, pin.cutoff), { message: "private Firestore transaction unavailable" });
    assert.equal(entered, 1);
    assert.deepEqual(calls.map(c => c.method), scenario.loseCommit ? ["beginTransaction", "batchGet", "commit"] : ["beginTransaction", "batchGet"]);
  }
});

test("no writes from incomplete snapshots or read paths, malformed token, or unmapped target", async () => {
  const wrong = restHarness({ resultRows: [{ missing: "unrelated" }] });
  await assert.rejects(createPrivateImportFirestore(wrong.config).run(pin.owner, true, () => {
    assert.fail("invalid snapshot passed");
  }, pin.cutoff));
  assert.deepEqual(wrong.calls.map(c => c.method), ["beginTransaction", "batchGet"]);
  const read = restHarness();
  await assert.rejects(createPrivateImportFirestore(read.config).run(pin.owner, false, async tx => {
    tx.createReceipt({ pin, state: "admitted" });
  }));
  assert.deepEqual(read.calls.map(c => c.method), ["beginTransaction", "batchGet"]);
  const invalid = restHarness();
  await assert.rejects(createPrivateImportFirestore({ ...invalid.config, token: async () => "bad\ntoken" }).run(pin.owner, false, async () => true));
  assert.deepEqual(invalid.calls, []);
});

test("withdrawal after physical dispatch never selects the settled generation", async () => {
  const f = fixture(); const started = wait(); const end = wait();
  f.perCreate = async () => { started.resume(); await end.pause; };
  const pending = f.make().import(pin);
  await started.pause;
  assert.equal(await f.make().cancel(pin), "quarantined");
  end.resume();
  assert.equal(await pending, "quarantined");
  assert.deepEqual(await f.make().status(pin), { status: "quarantined" });
  assert.deepEqual([f.acquired, f.created], [1, 1]);
});

test("object timestamp at cutoff blocks publication even when local time is early", async () => {
  const f = fixture();
  f.afterCreate = () => { f.blob.created = stamp(pin.cutoff); };
  assert.equal(await f.make().import(pin), "quarantined");
  assert.equal(f.docs.witness, undefined);
  assert.deepEqual([f.acquired, f.created], [1, 1]);
});

test("missing receipt with any surviving write marker quarantines before reads or writes across instances", async () => {
  for (const surviving of [["dispatch"], ["witness"], ["dispatch", "witness"], ["budget"], ["budget", "dispatch"], ["budget", "witness"]]) {
    const f = fixture();
    for (const name of surviving) {
      f.docs[name] = { data: name === "dispatch" ? pin : { pin, generation: {} }, create: stamp(1200), update: stamp(1200) };
    }
    for (let restart = 0; restart < 2; restart++) {
      const svc = f.make();
      assert.deepEqual(await svc.status(pin), { status: "quarantined" });
      assert.equal(await svc.import(pin), "quarantined");
      assert.equal(await svc.cancel(pin), "quarantined");
    }
    assert.deepEqual([f.writes, f.acquired, f.created], [0, 0, 0]);
  }
});

test("cutoff is read only for default cancel, status, reconcile and repeated import", async () => {
  const f = fixture();
  const start = wait(); const end = wait();
  const svc = f.make();
  f.perCreate = async () => { start.resume(); await end.pause; };
  const result = svc.import(pin);
  await start.pause;
  f.now = pin.cutoff;
  const writesBefore = f.writes;
  assert.equal(await f.make().cancel(pin), "quarantined");
  end.resume();
  assert.equal(await result, "quarantined");
  assert.equal(await f.make().reconcile(pin, f.blob), "quarantine-observed");
  assert.equal(await f.make().cancel(pin), "quarantined");
  assert.deepEqual(await f.make().status(pin), { status: "quarantined" });
  assert.equal(await f.make().import(pin), "quarantined");
  assert.equal(f.writes, writesBefore);
  assert.equal(f.docs.receipt.data.state, "dispatched");
});

test("absent after an unacknowledged admission is never reported missing or retried by that instance", async () => {
  const f = fixture(); const svc = f.make();
  f.beforeCommit = () => { throw Error("uncertain admission"); };
  assert.equal(await svc.import(pin), "quarantined");
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
  assert.equal(await svc.import(pin), "quarantined");
  assert.deepEqual([f.writes, f.acquired, f.created], [1, 0, 0]);
  f.now = pin.cutoff;
  assert.deepEqual(await f.make().status(pin), { status: "quarantined" });
});

test("every Firestore mutation requires an absolute cutoff, including cancellation and quarantine", async () => {
  const { calls, config } = restHarness();
  await assert.rejects(createPrivateImportFirestore(config).run(pin.owner, true, async t => {
    t.createReceipt({ pin, state: "cancelled" });
  }), /requires cutoff/);
  assert.deepEqual(calls, []);
});

test("late result requires exact immutable publication witness before reporting quarantine-observed", async () => {
  const f = fixture(); f.beforeCommit = () => { if (f.writes === 3) f.now = pin.cutoff; };
  const svc = f.make();
  assert.equal(await svc.import(pin), "quarantined");
  const good = structuredClone(f.docs.witness);
  const writes = f.writes;
  for (const invalid of [
    undefined,
    { ...good, data: { ...good.data, pin: { ...pin, account: "other" } } },
    { ...good, data: { ...good.data, generation: { ...f.blob, generation: "552" } } },
    { ...good, update: stamp(pin.cutoff + 1) },
    { ...good, create: stamp(pin.cutoff + 1), update: stamp(pin.cutoff + 1) },
  ]) {
    f.docs.witness = invalid;
    assert.equal(await svc.reconcile(pin, f.blob), "quarantined");
  }
  f.docs.witness = good;
  const receipt = structuredClone(f.docs.receipt);
  f.docs.receipt.data.state = "quarantined";
  assert.equal(await svc.reconcile(pin, f.blob), "quarantined");
  f.docs.receipt = receipt;
  assert.equal(await svc.reconcile(pin, f.blob), "quarantine-observed");
  assert.deepEqual(await svc.status(pin), { status: "quarantined" });
  assert.equal(await f.make().import(pin), "quarantined");
  assert.equal(f.writes, writes);
});

const providerAdmission = {
  authority: { uid: pin.owner, accountKey: pin.account, namespace: "local", category: "workouts",
    policyVersion: "v1", workerKey: "worker", fence: 1, executionId: pin.dispatch },
  credentialVersion: "key-v1", activityId: pin.workout, garminAccountDigest: "f".repeat(64),
  cutoff: pin.cutoff, maxAttempts: 2, maxBytes: 10
};
function budgetFixture(admission = providerAdmission) {
  const f = fixture();
  f.docs.receipt = { data: { pin, state: "admitted" }, create: stamp(f.now - 1), update: stamp(f.now - 1) };
  f.ledger = () => createDurableImportBudget({ pin, expected: admission, store: f.store, now: () => f.now });
  f.signal = new AbortController().signal;
  return f;
}
test("durable reservation is exact and single-owner, honors attempts and aggregates accepted bytes", async () => {
  const f = budgetFixture(); const one = f.ledger(); const two = f.ledger();
  assert.equal(await one.current(providerAdmission, f.signal), true);
  assert.equal(await one.reserve({ ...providerAdmission, authority: { ...providerAdmission.authority, fence: 2 } }, "token", f.signal), false);
  assert.equal(await one.reserve(providerAdmission, "token", f.signal), true);
  assert.equal(await one.reserve(providerAdmission, "token", f.signal), false);
  assert.equal(await two.reserve(providerAdmission, "detail", f.signal), false);
  assert.equal(await two.debitBytes(providerAdmission, "token", 3, f.signal), false);
  assert.equal(await one.debitBytes(providerAdmission, "token", 2, f.signal), true);
  assert.equal(await one.debitBytes(providerAdmission, "token", 3, f.signal), true);
  assert.equal(await one.reserve(providerAdmission, "detail", f.signal), true);
  assert.equal(await one.debitBytes(providerAdmission, "detail", 5, f.signal), true);
  assert.equal(await one.reserve(providerAdmission, "fit", f.signal), false);
  assert.equal(f.docs.budget.data.bytes, 10);
  assert.deepEqual(Object.values(f.docs.budget.data.attempts), [5, 5]);
  assert.equal((await f.make().status(pin)).status, "pending");
});
test("duplicate racing reservation spends one attempt and exhausted overflow seals the ledger", async () => {
  const f = budgetFixture(); const a = f.ledger(); const b = f.ledger();
  const result = await Promise.all([a.reserve(providerAdmission, "detail", f.signal), b.reserve(providerAdmission, "detail", f.signal)]);
  assert.equal(result.filter(Boolean).length, 1);
  const winner = result[0] ? a : b;
  assert.equal(await winner.debitBytes(providerAdmission, "detail", 11, f.signal), false);
  assert.equal(f.docs.budget.data.closed, true);
  assert.equal(f.docs.budget.data.bytes, 10);
  assert.equal(await f.ledger().reserve(providerAdmission, "fit", f.signal), false);
  assert.equal(Object.keys(f.docs.budget.data.attempts).length, 1);
});
test("lost reservation or byte-debit acknowledgements never allow reopen or additional charges", async () => {
  for (const losesOn of [1, 2]) {
    const f = budgetFixture(); const a = f.ledger();
    f.afterCommit = () => { if (f.writes === losesOn) throw Error("ambiguous commit"); };
    assert.equal(await a.reserve(providerAdmission, "token", f.signal), losesOn === 2);
    if (losesOn === 2) assert.equal(await a.debitBytes(providerAdmission, "token", 3, f.signal), false);
    assert.equal(await a.reserve(providerAdmission, "detail", f.signal), false);
    assert.equal(await a.debitBytes(providerAdmission, "token", 3, f.signal), false);
    assert.equal(await f.ledger().reserve(providerAdmission, "detail", f.signal), false);
    assert.equal(f.writes, losesOn);
    assert.equal(f.docs.budget.data.bytes, losesOn === 2 ? 3 : 0);
  }
});
test("cancellation, missing receipt, already dispatched, cutoff and aborted signal deny budget writes", async () => {
  for (const condition of ["cancelled", "missing", "dispatched", "cutoff", "aborted"]) {
    const f = budgetFixture();
    let signal = f.signal;
    if (condition === "missing") delete f.docs.receipt;
    if (condition === "cutoff") f.now = pin.cutoff;
    if (condition === "aborted") signal = AbortSignal.abort();
    if (condition === "cancelled" || condition === "dispatched") f.docs.receipt.data.state = condition;
    assert.equal(await f.ledger().reserve(providerAdmission, "token", signal), false);
    assert.equal(f.writes, 0);
  }
});
test("fixed Firestore budget sibling is atomic and a late server Commit is not a successful reserve", async () => {
  const { config, calls } = restHarness();
  const baselineFetch = config.fetch;
  config.fetch = async (url, init) => {
    const response = await baselineFetch(url, init);
    if (url.endsWith(":batchGet")) {
      const docs = await response.json();
      const name = docs[0].missing;
      docs[0] = { found: { name, createTime: "1970-01-01T00:00:00.999000000Z", updateTime: "1970-01-01T00:00:00.999000000Z",
        fields: { payload: { stringValue: JSON.stringify({ pin, state: "admitted" }) } } } };
      return Response.json(docs);
    }
    if (url.endsWith(":commit")) return Response.json({ commitTime: "1970-01-01T00:00:04.000000000Z" });
    return response;
  };
  const ledger = createDurableImportBudget({ pin, expected: providerAdmission, store: createPrivateImportFirestore(config), now: config.now });
  assert.equal(await ledger.reserve(providerAdmission, "token", new AbortController().signal), false);
  assert.equal(await ledger.reserve(providerAdmission, "token", new AbortController().signal), false);
  assert.deepEqual(calls.map(c => c.method), ["beginTransaction", "batchGet", "commit"]);
  const budgetName = calls[1].body.documents[3];
  assert.match(budgetName, /\/oneTime\/acquisitionBudget$/);
  assert.equal(calls[2].body.writes.length, 1);
  assert.equal(calls[2].body.writes[0].update.name, budgetName);
  assert.deepEqual(calls[2].body.writes[0].currentDocument, { exists: false });
});

function profiledFixture() {
  const f = fixture();
  const expected = { ...providerAdmission, maxAttempts: 3 };
  const profiled = { ...pin, acquisition: { authorityDigest: durableProviderAuthorityDigest(expected), steps: ["detail", "fit", "token"] } };
  const signal = new AbortController().signal;
  const ledger = f.ledger = createDurableImportBudget({ pin: profiled, expected, store: f.store, now: () => f.now });
  f.payload = new Uint8Array([2, 4]);
  async function meter({ skip, skipComplete, lose, late } = {}) {
    for (const op of ["token", "detail", "fit"]) {
      if (op === skip) continue;
      assert.equal(await ledger.reserve(expected, op, signal), true);
      assert.equal(await ledger.debitBytes(expected, op, 1, signal), true);
      if (op !== skipComplete) assert.equal(await ledger.complete(expected, op, 1, signal), true);
    }
    if (lose || late) f.afterCommit = () => {
      if (f.docs.budget?.data.seal) {
        if (late) f.now = pin.cutoff;
        if (lose) throw Error("lost seal acknowledgement");
      }
    };
    return ledger.seal(f.payload, signal);
  }
  return { f, profiled, meter };
}

test("signed profiled mode cannot downgrade, bypass the meter, omit operations, or omit successful drain", async () => {
  for (const mode of ["bypass", "no-fit", "partial"]) {
    const { f, profiled, meter } = profiledFixture();
    assert.throws(() => f.make(pin, signed(profiled)), /invalid private import policy/);
    assert.throws(() => f.make({ ...profiled, acquisition: { ...profiled.acquisition, steps: ["associated", ...profiled.acquisition.steps] } }, signed(profiled)), /invalid private import policy/);
    f.perAcquire = async () => {
      if (mode === "no-fit") assert.equal(await meter({ skip: "fit" }), false);
      if (mode === "partial") assert.equal(await meter({ skipComplete: "fit" }), false);
    };
    assert.equal(await f.make(profiled).import(profiled), "quarantined");
    assert.equal(f.docs.dispatch, undefined);
    assert.deepEqual([f.created, f.acquired], [0, 1]);
  }
});

test("a lost seal ACK, late acknowledgement, mismatched compact data or post-cutoff seal cannot dispatch", async () => {
  for (const mode of ["lost", "late-ack", "late-commit", "changed"]) {
    const { f, profiled, meter } = profiledFixture();
    f.perAcquire = async () => {
      if (mode === "late-commit") f.beforeCommit = () => {
        if (f.writes === 11) f.forcedCommitTime = pin.cutoff;
      };
      const result = f.sealResult = await meter({ lose: mode === "lost", late: mode === "late-ack" });
      if (mode === "changed") {
        assert.equal(result, true);
        f.payload = new Uint8Array([4, 2]);
      }
    };
    assert.equal(await f.make(profiled).import(profiled), "quarantined");
    assert.equal(f.docs.dispatch, undefined);
    assert.deepEqual([f.created, f.acquired], [0, 1]);
    assert.equal(f.sealResult, mode === "late-commit" || mode === "changed");
    if (mode === "late-commit") {
      assert.deepEqual(f.docs.budget.update, stamp(pin.cutoff));
      assert.ok(f.now < pin.cutoff);
    }
  }
});

test("observed publication requires the exact immutable profiled seal and same-session budget", async () => {
  const { f, profiled, meter } = profiledFixture();
  f.perAcquire = async () => assert.equal(await meter(), true);
  assert.equal(await f.make(profiled).import(profiled), "published");
  assert.equal((await f.make(profiled).status(profiled)).status, "published");
  const original = structuredClone(f.docs.budget);
  for (const mutated of [
    undefined,
    { ...original, data: { ...original.data, session: "9".repeat(64) } },
    { ...original, data: { ...original.data, completed: [] } },
    { ...original, data: { ...original.data, attempts: { ...original.data.attempts, extra: 1 } } },
    { ...original, update: stamp(pin.cutoff) },
  ]) {
    f.docs.budget = mutated;
    assert.deepEqual(await f.make(profiled).status(profiled), { status: "quarantined" });
  }
});
