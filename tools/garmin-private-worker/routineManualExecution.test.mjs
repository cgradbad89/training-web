import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { firstRoutineManualLimits } from "../../src/lib/garmin/routineManualAdmission.server.ts";
import { createRoutineRecoveryWitnessIssuer } from "../../src/lib/garmin/routineBlockedRecovery.server.ts";
import { createRoutineManualExecution } from "../../src/lib/garmin/routineManualExecution.server.ts";
import { createRoutineManualFirestore } from "../../src/lib/garmin/routineManualFirestore.server.ts";
import { pendingFingerprint } from "../../src/lib/garmin/routineOperationalHold.server.ts";

const initialTime = Date.parse("2026-12-14T04:59:57Z");
const midnight = Date.parse("2026-12-14T05:00:00Z");
const policy = { ownerUid: "fixture-owner", accountLineage: "fixture-lineage", epoch: "fixture-epoch",
  opensAt: initialTime - 1000, endsAt: initialTime + 2 * 86_400_000 };
const executionTarget = "fixture-worker";
const hash = (...input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const nextSignal = () => new AbortController().signal;
const createSelection = (seed, time = initialTime, workout = seed) => ({ ownerUid: policy.ownerUid,
  accountLineage: policy.accountLineage, epoch: policy.epoch, executionTarget, requestId: id(seed * 2), dispatchId: id(seed * 2 + 1),
  activityId: String(workout), workoutStartMs: initialTime - 60_000, deadline: time + 20_000 });
const database = "projects/malignant-metro/databases/training-garmin-private/documents";
const endpoint = "https://firestore.googleapis.com/v1/" + database + ":";
const prefix = database + "/garminPrivateRoutineOwners/" + hash("routine-manual-owner-v1", policy.ownerUid) + "/";
const guard = prefix + "authority/operationalGuard";
const active = prefix + "active/" + hash("training-web-routine-manual-v1", "owner-slot", policy.ownerUid);
const kind = (name) => name.slice(prefix.length).split("/")[0];
const stamp = (time) => new Date(time).toISOString();
const subMillisecond = (revision, extraNanos) => revision.replace(/Z$/, String(extraNanos).padStart(6, "0") + "Z");
const row = (name, payload, time) => ({ name, fields: { payload: { stringValue: JSON.stringify(payload) } }, updateTime: stamp(time) });
const unpack = (stored) => stored && JSON.parse(stored.fields.payload.stringValue);
const objectEvidence = ({ bucket, key, generation, bytes, finalizedAt }) =>
  [bucket, key, generation, createHash("sha256").update(bytes).digest("hex"), finalizedAt];
const signed = (values, key) => {
  const body = Buffer.from(JSON.stringify(values));
  return body.toString("base64url") + "." + sign(null, body, key).toString("base64url");
};
const ticketFields = ["ownerUid", "requestId", "dispatchId", "activityId", "workoutStartMs", "epoch", "day", "epochKey",
  "dayKey", "ownerKey", "commandKey", "claimKey", "acceptedAt", "cutoff", "fence", "maxRequests", "maxBytes"];
const ticketDigest = ticket => hash("training-web/routine-ticket/v1", ...ticketFields.map(key => ticket[key]));
const recoveryDomain = "training-web/routine-blocked-recovery/v2";
const applyDomain = "training-web/routine-blocked-recovery-apply/v1";
const runFixture = (phase, checkpoint) => spawnSync(process.execPath, ["--experimental-transform-types", "--import",
  "./tools/garmin-hosted/bootstrap.mjs", fileURLToPath(import.meta.url), "--routine-fixture-child", phase, checkpoint],
{ encoding: "utf8", timeout: 10_000 });

function fixture(state, limits) {
  const privateKey = state?.fixtureKey
    ? createPrivateKey({ key: Buffer.from(state.fixtureKey, "base64"), format: "der", type: "pkcs8" })
    : generateKeyPairSync("ed25519").privateKey;
  const publicKey = createPublicKey(privateKey);
  const wrongKey = generateKeyPairSync("ed25519").privateKey;
  const rows = new Map(state?.rows ?? [[guard, row(guard, { state: "ready", ownerUid: policy.ownerUid, sequence: 0 }, initialTime - 1)]]);
  const objects = new Map(state?.objects ?? []);
  const transactions = new Map();
  const commits = [];
  const calls = [];
  const dispatches = [];
  let clock = state?.clock ?? initialTime;
  let sequence = 0;
  let mode = "normal";
  let onReservationCommit;
  let onHoldCommit;
  let sealedDispatchId;
  const stateNow = () => ({ clock, rows: [...rows], objects: [...objects], sealedDispatchId,
    fixtureKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") });
  const request = async (url, init) => {
    assert.ok(url.startsWith(endpoint));
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.authorization, "Bearer fixture-only");
    assert.equal(init.signal.aborted, false);
    const action = url.slice(endpoint.length);
    calls.push(action);
    const body = JSON.parse(init.body);
    if (action === "beginTransaction") {
      const transaction = Buffer.from("tx" + ++sequence).toString("base64");
      transactions.set(transaction, { snapshot: new Map(rows), reads: new Set(), writable: !!body.options.readWrite });
      return Response.json({ transaction });
    }
    const tx = transactions.get(body.transaction);
    assert.ok(tx);
    if (action === "batchGet") {
      assert.equal(body.documents.length, 1);
      const [name] = body.documents;
      assert.ok(name.startsWith(prefix));
      const found = tx.snapshot.get(name);
      tx.reads.add(name);
      return Response.json([found ? { found } : { missing: name }]);
    }
    transactions.delete(body.transaction);
    if (action === "rollback") return Response.json({});
    assert.equal(action, "commit");
    assert.ok(tx.writable && tx.reads.has(guard));
    const writes = body.writes.map(({ update, currentDocument }) => {
      assert.ok(tx.reads.has(update.name));
      const prior = tx.snapshot.get(update.name);
      assert.deepEqual(currentDocument, prior ? { updateTime: prior.updateTime } : { exists: false });
      return update;
    });
    commits.push(writes.map(({ name }) => kind(name)));
    if (writes.length === 2) {
      assert.deepEqual([...tx.reads].map(kind), ["authority", "active", "commands", "claims", "publications"]);
      if (mode === "publication-race") {
        const [name] = [...tx.reads].filter((name) => kind(name) === "publications");
        rows.set(name, { ...rows.get(name), updateTime: stamp(++clock) });
      }
      if (mode === "recovery-claim-race") {
        const name = [...tx.reads].find(name => kind(name) === "claims");
        rows.set(name, { ...rows.get(name), updateTime: subMillisecond(rows.get(name).updateTime, 1) });
      }
      if (mode === "terminal-unlanded") throw Error("terminal commit outcome unknown");
    }
    if (writes.length === 1 && unpack(writes[0]).state === "reconciled" && mode === "quota-unlanded") throw Error("quota commit outcome unknown");
    if ([...tx.reads].some((name) => rows.get(name) !== tx.snapshot.get(name))) return Response.json({}, { status: 409 });
    if (writes.length === 5 && mode === "reservation-unlanded") {
      onReservationCommit?.();
      throw Error("reservation commit outcome unknown");
    }
    const updateTime = writes.length === 2 && mode === "recovery-late"
      ? subMillisecond(stamp(clock + 2000), 1) : stamp(writes.length === 2 && mode === "terminal-late" ? midnight : ++clock);
    for (const update of writes) rows.set(update.name, { ...update, updateTime });
    if (writes.length === 1 && unpack(writes[0]).state === "pending") onHoldCommit?.();
    if (writes.length === 5 && mode === "reservation-landed") {
      onReservationCommit?.();
      throw Error("reservation reply lost");
    }
    if ((writes.length === 2 && mode === "terminal-landed") ||
        (writes.length === 1 && unpack(writes[0]).state === "reconciled" && mode === "quota-landed")) throw Error("settlement reply lost");
    if (writes.length === 5 && mode === "reserve-ack-at-cutoff") clock = midnight;
    return Response.json({ commitTime: updateTime, writeResults: writes.map(() => ({ updateTime })) });
  };
  const config = { ownerUid: policy.ownerUid, request, now: () => clock, token: async () => "fixture-only" };
  async function readTerminalEvidence({ ticket, publicationRevision }) {
    // The fixture verifier independently reads the durable receipt and exact object.
    const name = prefix + "publications/" + ticket.commandKey;
    const receipt = rows.get(name);
    const object = objects.get(name);
    if (!receipt || receipt.updateTime !== publicationRevision || !object || mode === "no-evidence") return;
    const { acceptedAt, pendingDigest } = unpack(receipt);
    const observed = { ...object };
    if (mode === "wrong-generation") observed.generation = "12346";
    if (mode === "wrong-bytes") observed.bytes = "different synthetic object bytes";
    if (mode === "wrong-finalized-time") observed.finalizedAt = stamp(ticket.cutoff);
    return signed(["training-web/routine-terminal-object/v1", ticketDigest(ticket),
      mode === "wrong-revision" ? stamp(clock - 1) : publicationRevision, executionTarget, pendingDigest, acceptedAt,
      ...objectEvidence(observed), clock, clock + 1000], mode === "wrong-key" ? wrongKey : privateKey);
  }
  const evidencePorts = { key: publicKey, read: readTerminalEvidence, accountLineage: policy.accountLineage, executionTarget };
  function execution() {
    return createRoutineManualExecution({ ...config, policy: limits ? { ...policy, limits } : policy, executionTarget, independentKey: publicKey,
      async dispatchOnce({ ticket, deadline }) {
        assert.notEqual(ticket.dispatchId, sealedDispatchId, "fixture authorization gate is sealed for the old attempt");
        dispatches.push({ ticket, deadline });
        if (mode === "worker-timeout") throw Error("unconfirmed worker acknowledgement");
        if (mode === "no-publication") return;
        if (mode === "slow-worker") clock += 6000;
        const name = prefix + "publications/" + ticket.commandKey;
        const object = { bucket: "malignant-metro-training-garmin-private", key: "private-import/" + hash("fixture-key", ticket.claimKey),
          generation: "12345", bytes: JSON.stringify({ syntheticActivity: ticket.activityId }), finalizedAt: subMillisecond(stamp(clock), 1) };
        objects.set(name, object);
        rows.set(name, row(name, { state: "accepted", executionTarget, epoch: ticket.epoch, commandKey: ticket.commandKey,
          claimKey: ticket.claimKey, fence: ticket.fence, acceptedAt: ++clock, pendingDigest: pendingFingerprint(unpack(rows.get(guard))),
          objectWitnessDigest: hash("training-web/routine-object/v1", ...objectEvidence(object)) }, mode === "late-publication" ? ticket.cutoff : clock));
      },
      readTerminalEvidence,
    });
  }
  return { rows, commits, calls, dispatches, request, stateNow, execution, adapter: () => createRoutineManualFirestore(config),
    setTime: (value) => { clock = value; }, setMode: (value) => { mode = value; },
    onReservation: (callback) => { onReservationCommit = callback; },
    onHold: (callback) => { onHoldCommit = callback; },
    seal: dispatchId => { sealedDispatchId = dispatchId; },
    issuer: readObservation => createRoutineRecoveryWitnessIssuer({ ...policy, executionTarget, readObservation, signingKey: privateKey, now: () => clock }),
    apply: (ticket, proof, authorization, privilege) => createRoutineManualFirestore(config)
      .applyBlockedRecovery(ticket, proof, authorization, nextSignal(), evidencePorts, privilege),
    witnessKey: publicKey,
    signRecovery: (fields, trusted = true) => signed(fields, trusted ? privateKey : wrongKey),
    submit: (seed, workout = seed) => execution().dispatch(createSelection(seed, clock, workout), nextSignal()),
    guard: () => unpack(rows.get(guard)), slot: () => unpack(rows.get(active)),
    reconcileProof(disposition = "reconciled-and-stopped") {
      return signed(["training-web/routine-hold-reconciliation/v1", policy.ownerUid, pendingFingerprint(unpack(rows.get(guard))),
        disposition, hash("independently observed stop"), clock, clock + 1000], privateKey);
    } };
}

function savedAttempt(state) {
  const rows = new Map(state.rows);
  const old = [...rows.values()].find(value => kind(value.name) === "commands");
  const ticket = unpack(old);
  const publication = rows.get(prefix + "publications/" + ticket.commandKey);
  return { rows, ticket, publication, object: new Map(state.objects).get(publication?.name) };
}

function reviewFixtureControls(state, exitCode) {
  const { rows, ticket, publication, object } = savedAttempt(state);
  const attempt = ticketDigest(ticket);
  assert.equal(exitCode, 137); // The parent observes a stopped executor process.
  const stopped = [stamp(midnight + 100), hash("observed stopped fixture", exitCode, attempt, ticket.dispatchId, ticket.fence)];
  if (!publication) {
    // The closed gate is a positive fixture control set before the request.
    assert.equal(state.sealedDispatchId, ticket.dispatchId);
    return { attempt, stopped, boundary: ["sealed-before-dispatch", subMillisecond(rows.get(active).updateTime, 1),
      hash("fixture gate refused all authorization", attempt, ticket.dispatchId), null] };
  }
  const digest = hash("training-web/routine-object/v1", ...objectEvidence(object));
  assert.equal(digest, unpack(publication).objectWitnessDigest);
  // Model the independent permanent exclusion of exactly this generation.
  const disposition = unpack(rows.get(guard)).state === "pending" ? "accepted-active-quarantined" : "late-settlement-quarantined";
  return { attempt, stopped, boundary: [disposition, stamp(midnight + 200),
    hash("fixture blocking exact generation", attempt, publication.updateTime, digest), digest] };
}

function recordTests() {
  test("a normal command re-arms atomically, common quota and replay refusals take bounded reads, and tomorrow admits at the next fence", async () => {
    const f = fixture();
    assert.deepEqual(await f.submit(1), { status: "completed" });
    assert.equal(f.dispatches[0].deadline, midnight);
    assert.deepEqual(f.commits, [["authority"], ["commands", "claims", "active", "days", "epochs"], ["authority", "active"]]);
    assert.deepEqual(f.slot(), { fence: 1, active: null });
    const immutable = [...f.rows].filter(([name]) => name !== guard && name !== active);
    const reports = f.calls.length;
    assert.deepEqual(await f.submit(2), { status: "review" });
    assert.equal(f.guard().state, "reconciled");
    assert.equal(f.commits.length, 3);
    assert.equal(f.calls.length - reports, 9); // Two snapshots, five exact reads, zero writes.
    assert.equal(f.dispatches.length, 1);
    for (const [name, prior] of immutable) assert.equal(f.rows.get(name), prior);

    // An older immutable claim can be replayed by another selected command. An
    // unrelated active row is outside this release, even when it exists.
    f.setTime(midnight + 1000);
    const cleared = f.rows.get(active);
    const unrelated = row(active, { fence: 1, active: hash("unrelated active slot") }, midnight);
    f.rows.set(active, unrelated);
    const beforeReplay = f.calls.length;
    assert.deepEqual(await f.submit(3, 1), { status: "review" });
    assert.equal(f.guard().state, "reconciled");
    assert.equal(f.rows.get(active), unrelated);
    assert.equal(f.commits.length, 3);
    assert.equal(f.calls.length - beforeReplay, 8); // Replay by claim stops before quota and slot reads.
    assert.equal(f.dispatches.length, 1);
    assert.deepEqual(await f.submit(4), { status: "review" });
    assert.equal(f.commits.length, 3); // The exact prior clear must still be present for a new activity.
    f.rows.set(active, row(active, { fence: 1, active: null }, midnight));
    assert.deepEqual(await f.submit(4), { status: "review" });
    assert.equal(f.commits.length, 3); // A vacant fence with a different revision is insufficient.
    f.rows.set(active, cleared);

    assert.deepEqual(await f.submit(5), { status: "completed" });
    assert.deepEqual(f.dispatches.map(({ ticket }) => [ticket.day, ticket.fence]), [["2026-12-13", 1], ["2026-12-14", 2]]);
    assert.deepEqual(f.slot(), { fence: 2, active: null });
    assert.deepEqual([...f.rows].filter(([name]) => kind(name) === "epochs").map(([, value]) => unpack(value)),
      [{ imports: 2, requests: 8, bytes: 16 * 1024 * 1024 }]);
    for (const [name, prior] of immutable) if (kind(name) !== "epochs") assert.equal(f.rows.get(name), prior);
  });

  test("an exhausted epoch on a fresh Eastern day stops at six exact reads and zero writes", async () => {
    const f = fixture(undefined, { ...firstRoutineManualLimits, imports: 1 });
    assert.equal((await f.submit(1)).status, "completed");
    f.setTime(midnight + 1000);
    const calls = f.calls.length;
    const rows = new Map(f.rows);
    assert.equal((await f.submit(2)).status, "review");
    assert.deepEqual(f.calls.slice(calls), ["beginTransaction", "batchGet", "rollback",
      "beginTransaction", "batchGet", "batchGet", "batchGet", "batchGet", "batchGet", "rollback"]);
    assert.deepEqual(f.rows, rows);
    assert.equal(f.commits.length, 3);
    assert.equal(f.dispatches.length, 1);
  });

  for (const mode of ["worker-timeout", "no-publication", "no-evidence", "wrong-key", "wrong-generation", "wrong-bytes", "wrong-revision",
    "wrong-finalized-time", "late-publication", "publication-race", "terminal-unlanded"]) {
    test(`${mode} leaves the exact hold and slot blocked after cutoff`, async () => {
      const f = fixture();
      f.setMode(mode);
      assert.deepEqual(await f.submit(1), { status: "pending" });
      assert.equal(f.guard().state, "pending");
      assert.equal(f.slot().active, f.guard().commandKey);
      const before = f.commits.length;
      f.setTime(midnight + 1000);
      f.setMode("normal");
      assert.deepEqual(await f.submit(2), { status: "review" });
      assert.equal(f.dispatches.length, 1);
      assert.equal(f.commits.length, before);
    });
  }

  test("an unconfirmed settlement reports pending even if the independently proven atomic clear landed", async () => {
    const f = fixture();
    f.setMode("terminal-landed");
    assert.deepEqual(await f.submit(1), { status: "pending" });
    assert.deepEqual(f.slot(), { fence: 1, active: null });
    assert.equal(f.guard().state, "reconciled");
    assert.equal(f.dispatches.length, 1);
    assert.deepEqual(await f.submit(1), { status: "review" });
    assert.equal(f.dispatches.length, 1);
  });

  test("a replay with no matching terminal publication stays held even when the admission receipt exists", async () => {
    const f = fixture();
    assert.equal((await f.submit(1)).status, "completed");
    const ticket = f.dispatches[0].ticket;
    f.rows.delete(prefix + "publications/" + ticket.commandKey);
    // Exercise the authoritative replay fallback if a claim appears after the
    // acquisition screen. No write or witness was needed to refuse an existing claim.
    const claim = prefix + "claims/" + ticket.claimKey;
    const existingClaim = f.rows.get(claim);
    f.rows.delete(claim);
    f.setTime(midnight + 1000);
    f.onHold(() => f.rows.set(claim, existingClaim));
    assert.equal((await f.submit(2, 1)).status, "review");
    assert.equal(f.guard().state, "pending");
    assert.deepEqual(f.slot(), { fence: 1, active: null });
    assert.deepEqual(f.commits.at(-1), ["authority"]);
    assert.equal(f.dispatches.length, 1);
  });

  test("a terminal replay found after acquisition only releases its own hold", async () => {
    const f = fixture();
    assert.equal((await f.submit(1)).status, "completed");
    f.setTime(midnight + 1000);
    const claim = prefix + "claims/" + f.dispatches[0].ticket.claimKey;
    const original = new Map(f.rows);
    f.rows.delete(claim);
    f.onHold(() => f.rows.set(claim, original.get(claim)));
    assert.equal((await f.submit(2, 1)).status, "review");
    assert.deepEqual(f.commits.slice(-2), [["authority"], ["authority"]]);
    assert.equal(f.guard().state, "reconciled");
    for (const [name, value] of original) if (name !== guard) assert.equal(f.rows.get(name), value);
    assert.equal(f.dispatches.length, 1);
  });

  for (const mode of ["quota-landed", "quota-unlanded"]) {
    test(`${mode} produces no worker call, refund or active-slot update`, async () => {
      const f = fixture();
      assert.equal((await f.submit(1)).status, "completed");
      const before = [...f.rows].filter(([name]) => name !== guard);
      // Race the authoritative cap in after the cheap screen. The regular day
      // check still decides and the scoped no-dispatch path is the only writer.
      const day = prefix + "days/" + f.dispatches[0].ticket.dayKey;
      const full = f.rows.get(day);
      f.rows.delete(day);
      f.onHold(() => f.rows.set(day, full));
      f.setMode(mode);
      assert.equal((await f.submit(2)).status, "review");
      assert.equal(f.guard().state, mode === "quota-landed" ? "reconciled" : "pending");
      assert.deepEqual(new Map([...f.rows].filter(([name]) => name !== guard)), new Map(before));
      assert.equal(f.dispatches.length, 1);
      assert.deepEqual(f.commits.slice(-2), [["authority"], ["authority"]]);
    });
  }

  test("guard CAS gives competing copies of one command only one reservation and one worker dispatch", async () => {
    const f = fixture();
    const results = await Promise.all([f.submit(1), f.submit(1)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), ["completed", "review"]);
    assert.equal(f.dispatches.length, 1);
    assert.equal(f.commits.filter(writes => writes.length === 5).length, 1);
    assert.deepEqual(f.slot(), { fence: 1, active: null });
  });

  test("a missing guard, wrong owner, stale revision, and fabricated no-dispatch proof cannot write", async () => {
    const f = fixture();
    const { holdStore, settleNoDispatch } = f.adapter();
    await assert.rejects(holdStore.read("another-owner", nextSignal(), midnight));
    await assert.rejects(settleNoDispatch({}));
    assert.equal(await holdStore.compareAndSet(policy.ownerUid, stamp(initialTime - 2), {}, midnight, nextSignal()), false);
    f.rows.delete(guard);
    assert.equal((await f.submit(1)).status, "review");
    assert.equal(f.rows.has(guard), false);
    assert.deepEqual(f.commits, []);
  });

  test("receipt absence and expiry keep the owner blocked until exact signed stopped evidence", async () => {
    const f = fixture();
    f.setMode("reservation-unlanded");
    assert.equal((await f.submit(1)).status, "review");
    f.setTime(midnight + 1000);
    f.setMode("normal");
    const recovered = f.execution();
    assert.equal((await f.submit(2)).status, "review");
    assert.equal(await recovered.reconcile(f.reconcileProof("receipt-absent"), nextSignal()), false);
    assert.equal(await recovered.reconcile(f.reconcileProof(), nextSignal()), true);
    assert.equal((await f.submit(3)).status, "completed");
    assert.equal(f.dispatches.length, 1);
  });

  test("guard-only reconciliation leaves a landed ambiguous reservation held at the exact active fence", async () => {
    const f = fixture();
    f.setMode("reservation-landed");
    assert.equal((await f.submit(1)).status, "review");
    f.setTime(midnight + 1000);
    f.setMode("normal");
    const held = f.guard();
    const fenced = f.slot();
    assert.equal(await f.execution().reconcile(f.reconcileProof(), nextSignal()), false);
    assert.deepEqual(f.guard(), held);
    assert.deepEqual(f.slot(), fenced);
    assert.equal(f.dispatches.length, 0);
  });

  test("read-only recovery requires the signed exact historical terminal witness and returns only reviewed revisions", async () => {
    const f = fixture();
    f.setMode("terminal-unlanded");
    assert.equal((await f.submit(1)).status, "pending");
    const { ticket } = f.dispatches[0];
    const reader = f.execution();
    assert.equal(await reader.inspectActiveFence(ticket, nextSignal()), undefined);
    f.setTime(midnight + 1000);
    const before = new Map(f.rows);
    const commits = f.commits.length;
    f.setMode("wrong-key");
    assert.equal(await reader.inspectActiveFence(ticket, nextSignal()), undefined);
    f.setMode("normal");
    assert.equal(await reader.inspectActiveFence({ ...ticket, fence: ticket.fence + 1 }, nextSignal()), undefined);
    assert.deepEqual(await reader.inspectActiveFence(ticket, nextSignal()), {
      fence: ticket.fence, guardRevision: before.get(guard).updateTime, activeRevision: before.get(active).updateTime,
      commandRevision: before.get(prefix + "commands/" + ticket.commandKey).updateTime,
      claimRevision: before.get(prefix + "claims/" + ticket.claimKey).updateTime,
      publicationRevision: before.get(prefix + "publications/" + ticket.commandKey).updateTime,
      proofDigest: hash("training-web/routine-normal-terminal/v1", pendingFingerprint(unpack(before.get(guard))),
        unpack(before.get(prefix + "publications/" + ticket.commandKey)).acceptedAt,
        unpack(before.get(prefix + "publications/" + ticket.commandKey)).objectWitnessDigest, ticket.fence,
        before.get(prefix + "publications/" + ticket.commandKey).updateTime),
    });
    assert.deepEqual(f.rows, before);
    assert.equal(f.commits.length, commits);
    assert.equal(f.dispatches.length, 1);
    f.rows.delete(prefix + "publications/" + ticket.commandKey);
    assert.equal(await reader.inspectActiveFence(ticket, nextSignal()), undefined);
  });

  test("the backend finishes generated work after six seconds and rejects a reservation acknowledged at the execution cutoff", async () => {
    const slow = fixture();
    slow.setTime(midnight + 1000);
    slow.setMode("slow-worker");
    assert.equal((await slow.submit(1)).status, "completed");
    assert.ok(slow.stateNow().clock - slow.dispatches[0].ticket.acceptedAt >= 6000);

    const closed = fixture();
    closed.setMode("reserve-ack-at-cutoff");
    assert.equal((await closed.submit(1)).status, "review");
    assert.equal(closed.guard().state, "pending");
    assert.ok(closed.slot().active);
    assert.equal((await closed.submit(2)).status, "review");
    assert.equal(closed.dispatches.length, 0);
  });

  for (const mode of ["reservation-landed", "reservation-unlanded"]) {
    test(`actual executor process exit and cold restart preserve ${mode} hold`, () => {
      const dir = mkdtempSync(join(tmpdir(), "routine-generated-restart-"));
      try {
        const checkpoint = join(dir, "db.json");
        const exited = runFixture(mode, checkpoint);
        assert.equal(exited.error, undefined);
        assert.equal(exited.status, 137, exited.stderr);
        const { rows } = JSON.parse(readFileSync(checkpoint, "utf8"));
        assert.equal(unpack(new Map(rows).get(guard)).state, "pending");
        assert.equal(new Map(rows).has(active), mode === "reservation-landed");
        const restart = runFixture("restart", checkpoint);
        assert.equal(restart.error, undefined);
        assert.equal(restart.status, 0, restart.stderr);
        assert.deepEqual(JSON.parse(restart.stdout), { same: "review", alternate: "review", commits: [], workerCalls: 0 });
      } finally { rmSync(dir, { recursive: true }); }
    });
  }

  for (const mode of ["terminal-landed", "terminal-late", "terminal-unlanded"]) {
    test(`cold restart allows a new activity only after a persisted pre-cutoff terminal clear (${mode})`, () => {
      const dir = mkdtempSync(join(tmpdir(), "routine-terminal-restart-"));
      try {
        const checkpoint = join(dir, "db.json");
        const exited = runFixture(mode, checkpoint);
        assert.equal(exited.error, undefined);
        assert.equal(exited.status, 137, exited.stderr);
        assert.deepEqual(JSON.parse(exited.stdout), { status: "pending", workerActivities: ["1"] });
        const recovered = runFixture("restart-terminal", checkpoint);
        assert.equal(recovered.error, undefined);
        assert.equal(recovered.status, 0, recovered.stderr);
        const landed = mode === "terminal-landed";
        assert.deepEqual(JSON.parse(recovered.stdout), { original: "review", duplicate: "review", alternate: landed ? "completed" : "review",
          workerActivities: landed ? ["2"] : [], originalPreserved: true, objectCount: landed ? 2 : 1, claimCount: landed ? 2 : 1,
          commitWidths: landed ? [1, 5, 2] : [] });
      } finally { rmSync(dir, { recursive: true }); }
    });
  }

  for (const [phase, expected] of [["recovery-reservation", "sealed-before-dispatch"], ["terminal-late", "late-settlement-quarantined"],
    ["terminal-unlanded", "accepted-active-quarantined"]]) {
    test(`cold recovery for ${expected} requires exact independent witness and one scoped approval`, () => {
      const dir = mkdtempSync(join(tmpdir(), "routine-blocked-recovery-"));
      try {
        const checkpoint = join(dir, "db.json");
        const exited = runFixture(phase, checkpoint);
        assert.equal(exited.error, undefined);
        assert.equal(exited.status, 137, exited.stderr);
        const state = JSON.parse(readFileSync(checkpoint, "utf8"));
        const controls = reviewFixtureControls(state, exited.status);
        writeFileSync(checkpoint + ".controls", JSON.stringify(controls), { mode: 0o600 });
        const review = runFixture("plan-recovery", checkpoint);
        assert.equal(review.error, undefined);
        assert.equal(review.status, 0, review.stderr);
        assert.deepEqual(JSON.parse(review.stdout), { disposition: expected, same: "review", duplicate: "review", alternate: "review",
          unchanged: true, applied: true, immutablePreserved: true, writes: [["authority", "active"]], workerCalls: 0 });
      } finally { rmSync(dir, { recursive: true }); }
    });
  }
}

if (process.argv[2] === "--routine-fixture-child") {
  const [phase, checkpoint] = process.argv.slice(3);
  if (phase === "restart") {
    const f = fixture(JSON.parse(readFileSync(checkpoint, "utf8")));
    f.setTime(midnight + 1000);
    const same = (await f.submit(1)).status;
    const alternate = (await f.submit(2)).status;
    console.log(JSON.stringify({ same, alternate, commits: f.commits, workerCalls: f.dispatches.length }));
  } else if (phase === "restart-terminal") {
    const checkpointState = JSON.parse(readFileSync(checkpoint, "utf8"));
    const f = fixture(checkpointState);
    f.setTime(midnight + 1000);
    const original = (await f.submit(1)).status;
    const duplicate = (await f.submit(3, 1)).status;
    const alternate = (await f.submit(2)).status;
    const { objects } = f.stateNow();
    console.log(JSON.stringify({ original, duplicate, alternate,
      workerActivities: f.dispatches.map(({ ticket }) => ticket.activityId),
      originalPreserved: checkpointState.rows.filter(([name]) => ["commands", "claims", "publications", "days"].includes(kind(name)))
        .every(([name, value]) => JSON.stringify(f.rows.get(name)) === JSON.stringify(value)) &&
        JSON.stringify(objects[0]) === JSON.stringify(checkpointState.objects[0]),
      objectCount: objects.length, claimCount: [...f.rows].filter(([name]) => kind(name) === "claims").length,
      commitWidths: f.commits.map(writes => writes.length) }));
  } else if (phase === "plan-recovery") {
    const state = JSON.parse(readFileSync(checkpoint, "utf8"));
    const controls = JSON.parse(readFileSync(checkpoint + ".controls", "utf8"));
    const f = fixture(state);
    const now = midnight + 1000;
    f.setTime(now);
    const { rows, ticket, publication } = savedAttempt(state);
    assert.equal(controls.attempt, ticketDigest(ticket));
    const [disposition, boundaryRevision, boundaryDigest, generationDigest] = controls.boundary;
    const versions = [rows.get(guard).updateTime, rows.get(active).updateTime, rows.get(prefix + "commands/" + ticket.commandKey).updateTime,
      rows.get(prefix + "claims/" + ticket.claimKey).updateTime, publication?.updateTime ?? null];
    const oldGuard = unpack(rows.get(guard));
    const pendingDigest = oldGuard.state === "pending" ? pendingFingerprint(oldGuard) : oldGuard.pendingDigest;
    const evidence = [...controls.stopped, boundaryRevision, boundaryDigest, generationDigest];
    const control = (revision, digest) => ({ ticketDigest: controls.attempt, fence: ticket.fence, revision, digest });
    const observed = { pendingDigest, revisions: versions, stopped: { ...control(...controls.stopped), state: "confirmed-stopped" },
      boundary: { ...control(boundaryRevision, boundaryDigest), ...(publication ? { state: "permanent-generation-exclusion",
        settlement: oldGuard.state === "pending" ? "active" : "late", objectWitnessDigest: generationDigest } : { state: "sealed-without-dispatch-grant" }) } };
    const proof = [recoveryDomain, disposition, controls.attempt, pendingDigest, ticket.fence, executionTarget, versions, evidence, now, now + 30_000];
    assert.equal(await f.issuer(async () => undefined)(ticket, nextSignal()), undefined);
    assert.equal(await f.issuer(async () => ({ ...observed, stopped: { ...observed.stopped, state: "timeout" } }))(ticket, nextSignal()), undefined);
    assert.equal(await f.issuer(async () => ({ ...observed, boundary: { ...observed.boundary, fence: ticket.fence + 1 } }))(ticket, nextSignal()), undefined);
    const proofEnvelope = await f.issuer(async pinned => { assert.deepEqual(pinned, ticket); return observed; })(ticket, nextSignal());
    assert.equal(proofEnvelope, f.signRecovery(proof));
    const replace = (items, index, value) => items.map((item, i) => i === index ? value : item);
    const planner = f.execution();
    const callsBefore = f.calls.length;
    for (const invalid of [undefined, f.signRecovery(proof, false), f.signRecovery(replace(proof, 1, "receipt-missing")),
      f.signRecovery(replace(proof, 4, ticket.fence + 1)), f.signRecovery(replace(proof, 5, "other-target")),
      f.signRecovery(replace(proof, 7, replace(evidence, 1, null))), f.signRecovery(replace(proof, 7, replace(evidence, 3, null))),
      f.signRecovery(replace(proof, 7, replace(evidence, 3, evidence[1]))),
      f.signRecovery(replace(proof, 7, publication
        ? [subMillisecond(stamp(midnight + 100), 8), evidence[1], subMillisecond(stamp(midnight + 100), 7), boundaryDigest, generationDigest]
        : replace(evidence, 2, subMillisecond(versions[2], 0)))),
      f.signRecovery(replace(proof, 9, now))]) assert.equal(await planner.planBlockedRecovery(ticket, invalid, nextSignal()), undefined);
    assert.equal(await planner.planBlockedRecovery({ ...ticket, activityId: "2" }, proofEnvelope, nextSignal()), undefined);
    assert.equal(f.calls.length, callsBefore);
    // A well-signed but different row revision is insufficient.
    const wrongVersions = f.signRecovery(replace(proof, 6, replace(versions, 0, stamp(midnight + 1))));
    assert.equal(await planner.planBlockedRecovery(ticket, wrongVersions, nextSignal()), undefined);
    if (publication) {
      f.setMode("no-evidence");
      assert.equal(await planner.planBlockedRecovery(ticket, proofEnvelope, nextSignal()), undefined);
      f.setMode("wrong-bytes");
      assert.equal(await planner.planBlockedRecovery(ticket, proofEnvelope, nextSignal()), undefined);
      f.setMode("normal");
      const bad = { ...oldGuard, proofDigest: hash("contradictory terminal marker") };
      f.rows.set(guard, row(guard, bad, Date.parse(versions[0])));
      assert.equal(await planner.planBlockedRecovery(ticket, proofEnvelope, nextSignal()), undefined);
      f.rows.set(guard, rows.get(guard));
      f.rows.set(publication.name, { ...publication, updateTime: stamp(ticket.cutoff) });
      const latePublication = f.signRecovery(replace(proof, 6, replace(versions, 4, stamp(ticket.cutoff))));
      assert.equal(await planner.planBlockedRecovery(ticket, latePublication, nextSignal()), undefined);
      f.rows.set(publication.name, publication);
    } else {
      const publicationName = prefix + "publications/" + ticket.commandKey;
      f.rows.set(publicationName, row(publicationName, { state: "contradictory-publication" }, midnight - 1));
      assert.equal(await planner.planBlockedRecovery(ticket, proofEnvelope, nextSignal()), undefined);
      f.rows.delete(publicationName);
    }
    const oldReads = f.calls.length;
    const plan = await planner.planBlockedRecovery(ticket, proofEnvelope, nextSignal());
    assert.deepEqual(f.calls.slice(oldReads), ["beginTransaction", ...Array(5).fill("batchGet"), "rollback"]);
    assert.equal(plan.applyBefore, now + 30_000);
    assert.deepEqual(Object.values(plan.compares), versions);
    assert.deepEqual(Object.values(plan.evidence), evidence);
    assert.deepEqual(Object.keys(plan.proposedWrites), ["guard", "active"]);
    assert.deepEqual(plan.proposedWrites.active, { fence: ticket.fence, active: null });
    assert.equal(plan.proposedWrites.guard.commandKey, ticket.commandKey);
    assert.equal(plan.proposedWrites.guard.dispatchId, ticket.dispatchId);
    assert.equal(plan.proposedWrites.guard.pendingDigest, pendingDigest);
    const same = (await f.submit(1)).status, duplicate = (await f.submit(3, 1)).status, alternate = (await f.submit(2)).status;
    const unchanged = JSON.stringify([...f.rows]) === JSON.stringify(state.rows) && JSON.stringify(f.stateNow().objects) === JSON.stringify(state.objects);
    assert.equal(f.commits.length, 0);

    const approval = generateKeyPairSync("ed25519");
    const permitBody = [applyDomain, hash(recoveryDomain, proofEnvelope), now, now + 2000];
    const permit = signed(permitBody, approval.privateKey);
    function privilege(suffix) {
      return { independentApprovalKey: approval.publicKey, async confirmAndConsume(scope, signal) {
        assert.equal(signal.aborted, false);
        assert.equal(scope.disposition, disposition);
        assert.deepEqual(Object.values(scope.evidence), evidence);
        assert.equal(scope.before, now + 2000);
        // Synthetic durable single-use approval ledger, independent of Firestore.
        try { writeFileSync(checkpoint + suffix + scope.attemptDigest, scope.permitDigest, { flag: "wx", mode: 0o600 }); return true; }
        catch (error) { if (error.code === "EEXIST") return false; throw error; }
      } };
    }
    assert.equal(await f.apply(ticket, proofEnvelope, undefined, privilege(".valid-")), false);
    assert.equal(await f.apply(ticket, proofEnvelope, signed(replace(permitBody, 1, hash("wrong proof")), approval.privateKey), privilege(".valid-")), false);
    assert.equal(await f.apply(ticket, proofEnvelope, f.signRecovery(permitBody), { ...privilege(".valid-"), independentApprovalKey: f.witnessKey }), false);
    assert.equal(await f.apply(ticket, proofEnvelope, permit, { ...privilege(".valid-"), confirmAndConsume: async () => false }), false);
    assert.equal(f.commits.length, 0);

    const raced = fixture(state);
    raced.setTime(now);
    raced.setMode("recovery-claim-race");
    await assert.rejects(raced.apply(ticket, proofEnvelope, permit, privilege(".race-")));
    assert.deepEqual(raced.slot(), unpack(rows.get(active)));
    assert.deepEqual(raced.guard(), oldGuard);
    const uncertain = fixture(state);
    uncertain.setTime(now);
    uncertain.setMode("terminal-unlanded");
    await assert.rejects(uncertain.apply(ticket, proofEnvelope, permit, privilege(".uncertain-")));
    const restarted = fixture(uncertain.stateNow());
    restarted.setTime(now);
    assert.equal(await restarted.apply(ticket, proofEnvelope, permit, privilege(".uncertain-")), false);
    assert.equal(restarted.commits.length, 0);

    const late = fixture(state);
    late.setTime(now);
    late.setMode("recovery-late");
    await assert.rejects(late.apply(ticket, proofEnvelope, permit, privilege(".late-")));
    assert.deepEqual(late.slot(), { fence: ticket.fence, active: null });
    late.setTime(now + 2001);
    assert.equal((await late.submit(2)).status, "review");
    assert.equal(late.dispatches.length, 0);
    assert.equal(late.commits.length, 1);

    const expired = fixture(state);
    expired.setTime(now);
    await assert.rejects(expired.apply(ticket, proofEnvelope, permit, { ...privilege(".expired-"), async confirmAndConsume() {
      expired.setTime(now + 2000);
      return true;
    } }));
    assert.equal(expired.commits.length, 0);

    const applied = await f.apply(ticket, proofEnvelope, permit, privilege(".valid-"));
    assert.equal(await f.apply(ticket, proofEnvelope, permit, privilege(".valid-")), false);
    assert.deepEqual(f.slot(), { fence: ticket.fence, active: null });
    assert.equal(f.guard().releaseBefore, now + 2000);
    assert.notEqual(f.guard().proofDigest, plan.proposedWrites.guard.proofDigest);
    assert.equal(f.rows.get(guard).updateTime, f.rows.get(active).updateTime);
    assert.equal((await f.submit(1)).status, "review");
    assert.equal((await f.submit(3, 1)).status, "review");
    assert.equal(readFileSync(checkpoint + ".controls", "utf8"), JSON.stringify(controls));
    const immutablePreserved = [...rows].filter(([name]) => name !== guard && name !== active)
      .every(([name, value]) => JSON.stringify(f.rows.get(name)) === JSON.stringify(value)) &&
      JSON.stringify(f.stateNow().objects) === JSON.stringify(state.objects);
    console.log(JSON.stringify({ disposition: plan.disposition, same, duplicate, alternate,
      unchanged, applied, immutablePreserved, writes: f.commits, workerCalls: f.dispatches.length }));
  } else if (phase.startsWith("terminal-")) {
    const f = fixture();
    f.setMode(phase);
    const { status } = await f.submit(1);
    writeFileSync(checkpoint, JSON.stringify(f.stateNow()), { mode: 0o600 });
    // Synchronous output records the initiating process's observed result.
    writeFileSync(1, JSON.stringify({ status, workerActivities: f.dispatches.map(({ ticket }) => ticket.activityId) }));
    process.exit(137);
  } else {
    const f = fixture();
    if (phase === "recovery-reservation") f.seal(createSelection(1).dispatchId);
    f.setMode(phase === "recovery-reservation" ? "reservation-landed" : phase);
    f.onReservation(() => {
      writeFileSync(checkpoint, JSON.stringify(f.stateNow()), { mode: 0o600 });
      process.exit(137);
    });
    await f.submit(1);
    assert.fail("executor did not exit at synthetic commit boundary");
  }
} else {
  recordTests();
}
