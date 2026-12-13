import { test } from "vitest";
import assert from "node:assert/strict";
import { createRoutineManualAdmission, firstRoutineManualLimits } from "../routineManualAdmission.server.ts";

const baseline = Date.parse("2027-03-14T04:59:50.000Z"); // 11:59:50 p.m. EST, DST spring-transition morning follows.
const ownerUid = "fixture-owner";
const policy = { ownerUid, epoch: "fixture-epoch", accountLineage: "same-canonical-account",
  opensAt: baseline - 10_000, endsAt: baseline + 3 * 86_400_000 };
const id = n => "d5a7e2a2-20b1-4cb6-8c6d-" + String(n).padStart(12, "0");
const input = (n, extras = {}) => ({ ownerUid, requestId: id(n), dispatchId: id(n + 100), activityId: String(n),
  workoutStartMs: baseline - 60_000, ...extras });
const signal = () => new AbortController().signal;
function fixture({ override, limits } = {}) {
  const epochs = new Map(), days = new Map(), slots = new Map(), commands = new Map(), claims = new Map();
  let now = baseline, failures = [], exactReads = 0, writes = 0, transactions = 0;
  const store = {
    async transactionOnce(fn) {
      ++transactions;
      const failure = failures.shift();
      if (failure === "before") throw Error("opaque");
      const result = fn({
        epoch: k => epochs.get(k), day: k => days.get(k), slot: k => slots.get(k),
        command: k => commands.get(k), claim: k => claims.get(k),
        admit(t, e, day) {
          ++writes;
          epochs.set(t.epochKey, e); days.set(t.dayKey, day); slots.set(t.ownerKey, { fence: t.fence, active: t.commandKey });
          commands.set(t.commandKey, t); claims.set(t.claimKey, t);
        },
      });
      if (failure === "after") throw Error("opaque");
      return result;
    },
    async readCurrent(t) {
      ++exactReads;
      if (failures.shift()) throw Error("opaque");
      const slot = slots.get(t.ownerKey);
      return slot?.active === t.commandKey && slot?.fence === t.fence &&
        commands.get(t.commandKey) === t && claims.get(t.claimKey) === t;
    },
  };
  const create = other => createRoutineManualAdmission({ policy: { ...policy, ...override, ...(limits === undefined ? {} : { limits }), ...other }, store, now: () => now });
  return { create, advance: t => { now = t; }, schedule: (...kinds) => { failures = kinds; },
    state: () => ({ writes, exactReads, transactions }), terminal(t) { slots.set(t.ownerKey, { fence: t.fence, active: null }); } };
}

test("only exact verified owner selection can create one immutable ticket and claim one dispatch", async () => {
  const f = fixture(); const p = f.create();
  for (const x of [input(1,{ ownerUid: "other" }), input(1,{ activityId: "9223372036854775808" }),
    input(1,{ workoutStartMs: baseline+1 }), input(1,{ requestId: id(101) })]) {
    assert.equal((await p.admit(x, signal())).status, "denied");
  }
  assert.equal(f.state().transactions, 0);
  const { status, ticket } = await p.admit(input(1), signal());
  assert.equal(status, "admitted");
  assert.equal(ticket.maxRequests, 4);
  assert.equal(ticket.maxBytes, 8 * 1024 * 1024);
  assert.equal(ticket.day, "2027-03-13");  // UTC and Eastern dates differ.
  assert.equal(ticket.cutoff, baseline + 10_000); // Actual Eastern midnight, not local-machine timezone.
  assert.equal(await p.claimDispatch({ ...ticket }, signal()), false);
  assert.equal(await f.create().claimDispatch(ticket, signal()), false);
  assert.equal(await p.claimDispatch(ticket, signal()), true);
  assert.equal(await p.claimDispatch(ticket, signal()), false);
  assert.equal((await p.admit(input(1), signal())).status, "replay");
  assert.equal((await p.admit(input(2), signal())).status, "busy");
  assert.equal((await p.admit(input(2,{ requestId: id(1) }), signal())).status, "conflict");
});
test("daily quota spans policy epochs; canonical hold spans credential/dispatch and policy epoch changes", async () => {
  const f = fixture(); const p = f.create();
  const first = await p.admit(input(1), signal());
  f.terminal(first.ticket);
  const q = f.create({ epoch: "renewed" });
  assert.equal((await q.admit(input(2), signal())).status, "quota");
  f.advance(baseline + 10_000);
  assert.equal((await q.admit(input(2,{ activityId:"1" }), signal())).status, "replay");
  assert.equal((await q.admit(input(2,{ activityId:"1", workoutStartMs:baseline-1 }), signal())).status, "conflict");
  const next = await q.admit(input(2), signal());
  assert.equal(next.status, "admitted");
  assert.equal(next.ticket.day, "2027-03-14");
  assert.equal(next.ticket.fence, 2);
});
test("independent aggregate request/byte/import reservations are worst-case and do not refund", async () => {
  for (const cap of [{ requests: 4 }, { bytes: 8 * 1024 * 1024 }, { imports: 1 }]) {
    const f = fixture({ limits: { ...firstRoutineManualLimits, ...cap } }); const p = f.create();
    const first = await p.admit(input(1), signal()); f.terminal(first.ticket);
    f.advance(baseline + 86_400_000);
    assert.equal((await p.admit(input(2), signal())).status, "quota");
    assert.equal(f.state().writes, 1);
  }
});
test("ambiguous post-commit never dispatches even after process recreation; no retries", async () => {
  const f = fixture(); f.schedule("after");
  const p = f.create();
  assert.equal((await p.admit(input(1), signal())).status, "review");
  assert.equal((await p.admit(input(2), signal())).status, "review");
  assert.equal(f.state().transactions, 1);
  assert.equal((await f.create().admit(input(1), signal())).status, "replay");
  assert.equal((await f.create().admit(input(2), signal())).status, "busy");
  assert.deepEqual(f.state(), { writes:1, exactReads:0, transactions:3 });
});
test("ambiguous/no current read, cutoff, cancellation or clock rollback cannot dispatch", async () => {
  for (const kind of ["readLost", "expired", "midnight", "abort", "clock"]) {
    const f = fixture(); const p = f.create();
    const first = await p.admit(input(1), signal());
    const controller = new AbortController();
    if (kind === "readLost") f.schedule("read");
    if (kind === "expired" || kind === "midnight") f.advance(first.ticket.cutoff);
    if (kind === "abort") controller.abort();
    if (kind === "clock") f.advance(baseline - 1);
    assert.equal(await p.claimDispatch(first.ticket, controller.signal), false, kind);
    assert.equal(await p.claimDispatch(first.ticket, signal()), false, kind);
  }
});
test("reject extra own fields, getters, prototype input and runtime ID coercions before any persistence", async () => {
  const f = fixture(); const p = f.create();
  let getterInvoked = false;
  const getter = { ...input(1) };
  Object.defineProperty(getter, "requestId", { get() { getterInvoked = true; return id(1); } });
  for (const extra of [
    { ...input(1), credential: "never persist" }, { ...input(1), arbitrary: undefined },
    { ...input(1), [Symbol("hidden")]: "synthetic" }, Object.create(input(1)), getter,
    { ...input(1), ownerUid: undefined }, { ...input(1), requestId: 12 },
    { ...input(1), dispatchId: new String(id(101)) }, { ...input(1), activityId: 123 },
    { ...input(1), workoutStartMs: String(baseline) }, null,
  ]) assert.equal((await p.admit(extra, signal())).status, "denied");
  assert.equal(getterInvoked, false);
  assert.equal(f.state().transactions, 0);
});
test("v1 allows only reductions on all eight policy knobs, no extras or undefined", () => {
  const f = fixture();
  for (const [key, n] of Object.entries(firstRoutineManualLimits)) {
    assert.throws(() => f.create({ limits: { ...firstRoutineManualLimits, [key]: n + 1 } }), key);
    assert.throws(() => f.create({ limits: { ...firstRoutineManualLimits, [key]: undefined } }), key);
    assert.throws(() => f.create({ limits: { ...firstRoutineManualLimits, [key]: String(n) } }), key);
  }
  for (const override of [
    { limits: undefined }, { limits: null }, { limits: { ...firstRoutineManualLimits, unsupported: 1 } },
    { ownerUid: new String(ownerUid) }, { epoch: 1 }, { accountLineage: undefined }, { extra: undefined },
  ]) assert.throws(() => f.create(override));
  assert.doesNotThrow(() => f.create({ limits: { ...firstRoutineManualLimits, imports: 2, requests: 8,
    bytes: 16 * 1024 * 1024, cutoffMs: 15_000, epochMs: 4 * 86_400_000 } }));
});
test("ambiguous unlanded attempt holds the originating instance without inventing a durable receipt", async () => {
  const f = fixture(); f.schedule("before");
  const p = f.create();
  assert.equal((await p.admit(input(1), signal())).status, "review");
  assert.equal((await p.admit(input(2), signal())).status, "review");
  assert.deepEqual(f.state(), { writes:0, exactReads:0, transactions:1 });
  // A hosted deployment must not restart admission from absence or infer a terminal outcome here.
});
