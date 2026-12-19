import test from "node:test";
import assert from "node:assert/strict";
import { completedRun } from "./binding.mts";
const evidence = generateKeyPairSync("ed25519");
const target = {
  ownerUid: "demo",
  accountLineage: "test",
  activityId: "42",
  start: Date.parse("2026-12-19T13:00:00Z"),
  end: Date.parse("2026-12-19T13:42:00Z"),
  opensAt: Date.parse("2026-12-19T17:00:00Z"),
};
const {
  legacySnapshot,
  limits,
  pinned,
  windowPin: w,
  supervise,
  supervisedDispatch,
  supervisedManual,
  guardedRead,
} = completedRun(target, evidence.publicKey);

import { nextRoutineCharges } from "../../src/lib/garmin/routineManualAdmission.server.ts";
const time = (t) => ({ seconds: t / 1000, nanoseconds: 0 });
const proof = {
  targetHash: w.targetHash,
  checkedAt: w.opensAt,
  expiresAt: w.opensAt + 30000,
  sourcesIsolated: true,
  queuesDrained: true,
  writersGuarded: true,
  claimsClear: true,
  ownerUid: "demo",
  revision: "draft",
  reconciledThrough: w.opensAt,
  retirementDigest: "b".repeat(64),
};
const row = (a, b) => ({ id: "one", get: (k) => (k === "startDate" ? a : b) });
const db = (docs) => ({
  projectId: "malignant-metro",
  databaseId: "(default)",
  collection(path) {
    assert.equal(path, "users/demo/healthWorkouts");
    return {
      select(...f) {
        assert.deepEqual(f, ["startDate", "endDate"]);
        return {
          limit(n) {
            assert.equal(n, 3201);
            return { get: async () => ({ docs, readTime: time(w.opensAt) }) };
          },
        };
      },
    };
  },
});
const scan = (docs, observe = async () => proof) =>
  legacySnapshot(
    db(docs),
    "demo",
    async () =>
      seal("completed-run-writers", await observe(), evidence.privateKey),
    () => w.opensAt,
  )();
test("one epoch charge even after day rollover", () => {
  pinned(
    Object.freeze({ ...w, ...supervisedTarget, grantExpiry: w.endsAt, limits }),
  );
  assert.throws(() =>
    pinned(
      Object.freeze({
        ...w,
        grantExpiry: w.endsAt,
        limits: Object.freeze({ ...limits, imports: 2 }),
      }),
    ),
  );
  const first = nextRoutineCharges(
    { imports: 0, bytes: 0, requests: 0 },
    0,
    limits,
  );
  assert.deepEqual(first.counters, { imports: 1, requests: 4, bytes: 8388608 });
  assert.equal(nextRoutineCharges(first.counters, 0, limits), undefined);
});
test("all workout types and exact boundaries", async () => {
  assert.equal(
    (await scan([row(time(w.cutoverMs - 1000), time(w.cutoverMs))])).rows
      .length,
    1,
  );
  await scan([row(time(w.protectedUntil), time(w.protectedUntil + 1000))]);
  await assert.rejects(
    scan([
      row(time(w.cutoverMs - 1000), {
        ...time(w.cutoverMs),
        nanoseconds: 1000,
      }),
    ]),
  );
});
test("missing and truncated evidence", async () => {
  await assert.rejects(scan([row(time(w.cutoverMs), undefined)]));
  await assert.rejects(scan(new Array(3201)));
  await assert.rejects(
    scan([], async () => ({ ...proof, reconciledThrough: w.opensAt + 1 })),
  );
});
test("wrong target, pending writer or changed evidence", async () => {
  assert.throws(() =>
    legacySnapshot({ ...db([]), databaseId: "demo" }, "demo"),
  );
  await assert.rejects(
    scan([], async () => ({ ...proof, queuesDrained: false })),
  );
  let n = 0;
  await assert.rejects(
    scan([], async () => ({ ...proof, revision: String(++n) })),
  );
});

import { generateKeyPairSync, randomUUID } from "node:crypto";
import {
  digest,
  supervisedTarget,
} from "../../src/lib/garmin/routineContracts.server.ts";
import { seal } from "../../src/lib/garmin/routineIssuer.server.ts";
import {
  keySetHash,
  policyRoot,
  verifyDeployment,
} from "../../src/lib/garmin/routineDeployment.server.ts";

test("local signed release, fixed discovery, ambiguity, revision drift and expiry", async (suite) => {
  const root = generateKeyPairSync("ed25519");
  const secrets = {};
  const keys = Object.fromEntries(
    "dispatch coverage budget outdoor witness selection recovery"
      .split(" ")
      .map((k) => [k, (secrets[k] = generateKeyPairSync("ed25519")).publicKey]),
  );
  keys.root = root.publicKey;
  const intent = randomUUID(),
    project = supervisedTarget.project,
    p = {
      accountLineage: "test",
      bindingRevision: "demo",
      epoch: w.epoch,
      cutoverMs: w.cutoverMs,
      opensAt: w.opensAt,
      endsAt: w.endsAt,
      grantExpiry: w.endsAt,
      limits,
      database: supervisedTarget.database,
      bucket: supervisedTarget.bucket,
      prefix: supervisedTarget.prefix,
      ownerUid: "demo",
      accountDigest: digest("demo"),
      target: "r1-supervised-demo",
      deploymentHash: "",
    };
  const d = {
    v: "r1-deployment-1",
    mode: "production",
    project,
    region: "us-east1",
    service: "r1-supervised",
    revision: p.target,
    runtimePrincipal: supervisedTarget.runtimePrincipal,
    invokerPrincipal: supervisedTarget.invokerPrincipal,
    audience: "https://demo.run.app",
    issuer: "https://accounts.google.com",
    subject: "12345678901",
    ociDigest: "sha256:" + digest("example"),
    sourceTree: "a".repeat(40),
    configHash: digest([w, intent]),
    policyRoot: policyRoot(p),
    keySetHash: keySetHash(keys),
    storeBindingHash: digest([project, p.database, p.bucket, p.prefix]),
    validFromMs: w.opensAt,
    expiresMs: w.endsAt,
  };
  p.deploymentHash = digest(d);
  const choice = { start: w.cutoverMs, id: "42" },
    choices = [choice],
    signal = new AbortController().signal;
  let now = w.opensAt,
    observed = d,
    forwarded = 0;
  const reg = supervise(
    {
      context: {
        policy: Object.freeze(p),
        trust: Object.freeze({
          releaseHash: digest(d),
          keysHash: keySetHash(keys),
        }),
        now: () => now,
        enabled: () => true,
        store: {
          database: p.database,
          read: async () => ({
            current: "q",
            intents: { [intent]: "q" },
            searches: { q: { choices } },
          }),
        },
      },
      authority: {
        keys,
        deployment: seal("deployment", d, root.privateKey),
        identify: () => observed,
      },
      current: () => true,
      search: { discover: async (id) => id },
      execute: async () => ++forwarded,
    },
    () => scan([]),
    intent,
  );
  now = w.opensAt - 1;
  await assert.rejects(reg.search.discover(intent, signal));
  now = w.opensAt;
  assert.equal(await reg.search.discover(randomUUID(), signal), intent);
  const command = { activityId: "42", workoutStartMs: choice.start };
  choices.push(choice);
  await assert.rejects(reg.execute(command, signal));
  choices.pop();
  await assert.rejects(reg.execute({ ...command, activityId: "43" }, signal));
  const original = choice.id;
  choice.id = "43";
  await assert.rejects(reg.execute({ ...command, activityId: "43" }, signal));
  choice.id = original;
  await reg.execute(command, signal);
  observed = { ...d, revision: "unexpected" };
  await assert.rejects(reg.execute(command, signal));
  observed = d;
  await suite.test(
    "two competing issuers, lost response and new dispatcher cannot send twice",
    async () => {
      const deadline = now + 30000;
      const ticket = {
        ownerUid: "demo",
        requestId: randomUUID(),
        dispatchId: randomUUID(),
        activityId: "42",
        workoutStartMs: choice.start,
        epoch: p.epoch,
        day: "2026-12-19",
        epochKey: "ep",
        dayKey: "day",
        ownerKey: "owner",
        commandKey: "cmd",
        claimKey: "claim",
        acceptedAt: now,
        cutoff: deadline,
        fence: 1,
        maxRequests: 4,
        maxBytes: 8388608,
      };
      const pin = { ticket, executionTarget: p.target, deadline };
      const q = {
        intent,
        ref: "q",
        choices,
        selection: { selected: { ...command, deadline } },
        key: "cmd",
        through: now,
        job: {},
        pages: [],
      };
      q.complete = digest([q.job, q.pages, q.choices]);
      let state = {
        active: "cmd",
        current: "q",
        fence: 1,
        searches: { q },
        commands: { cmd: { ref: "q", ticket } },
        claims: { claim: ticket },
        version: 1,
        lastMs: now,
        policyHash: digest(p),
        intervals: [],
      };
      const c = {
        ...reg.context,
        store: {
          database: p.database,
          read: async () => structuredClone(state),
          once: async (guard, fn) => {
            const copy = structuredClone(state);
            const ret = fn(copy);
            guard();
            state = copy;
            return ret;
          },
        },
      };
      let sends = 0;
      const { coverageIssuer } = await import(
        "../../src/lib/garmin/routineCoverage.server.ts"
      );
      const make = () =>
        supervisedDispatch(
          { context: c, ...reg.authority },
          intent,
          secrets.dispatch.privateKey,
          coverageIssuer(c, secrets.coverage.privateKey, () => scan([])),
          async (selectionHash) => ({
            outdoor: seal(
              "outdoor",
              { selectionHash, affirmative: true, deadline },
              secrets.outdoor.privateKey,
            ),
            budget: seal(
              "budget",
              { pinHash: digest(pin), requests: 4, bytes: 8388608, deadline },
              secrets.budget.privateKey,
            ),
          }),
          async () => "demo",
          async (req) => {
            sends++;
            assert.equal(req.url, d.audience + "/r1/run");
            throw Error("lost response");
          },
          () => scan([]),
        );
      const results = await Promise.allSettled([
        make()(pin, signal),
        make()(pin, signal),
      ]);
      assert.equal(
        results.filter((r) => r.reason?.message === "lost response").length,
        1,
        JSON.stringify(results.map((r) => r.reason?.stack)),
      );
      assert.ok(state.commands.cmd.dispatched);
      await assert.rejects(make()(pin, signal));
      assert.equal(sends, 1);
    },
  );
  await suite.test(
    "recovery inspection still reads after expiry and rejects binding drift",
    async () => {
      const { recoveryInspector } = await import("./production.mts");
      let reads = 0;
      const c = {
        ...reg.context,
        now: () => w.endsAt + 1000,
        store: {
          database: p.database,
          read: async () => {
            reads++;
            return { policyHash: digest(p) };
          },
        },
      };
      assert.deepEqual(await recoveryInspector(c, reg.authority)(signal), {
        state: "no-command",
      });
      await assert.rejects(
        recoveryInspector(
          { ...c, trust: Object.freeze({ ...c.trust, releaseHash: "wrong" }) },
          reg.authority,
        )(signal),
      );
      assert.equal(reads, 1);
    },
  );
  await suite.test(
    "production worker rejects a mismatched release before opening a listener",
    async () => {
      const { assembleWorker } = await import("./worker.mts");
      const target = completedRun(
        {
          ownerUid: p.ownerUid,
          accountLineage: p.accountLineage,
          activityId: "42",
          start: w.cutoverMs,
          end: Date.parse("2026-12-19T13:42:00Z"),
          opensAt: w.opensAt,
        },
        evidence.publicKey,
      );
      let credentials = 0;
      const access = async () => {
        credentials++;
        throw Error("unexpected access");
      };
      assert.throws(
        () =>
          assembleWorker(
            {
              target,
              intent,
              context: reg.context,
              ...reg.authority,
              identify: () => ({ ...d, revision: "unapproved" }),
              firestoreAccess: access,
              objectCreateAccess: access,
              objectReadAccess: access,
            },
            signal,
          ),
        /Routine sync held/,
      );
      assert.equal(credentials, 0);
    },
  );
  await suite.test(
    "signed supervised release refuses alternate stores, roles and repeat imports",
    () => {
      for (const [policyChange, releaseChange] of [
        [{ database: "(default)" }, {}],
        [{ bucket: "malignant-metro-training-garmin-private" }, {}],
        [{ prefix: "r1/other/" }, {}],
        [{ limits: { ...p.limits, imports: 2 } }, {}],
        [
          {},
          {
            runtimePrincipal:
              "other@tw-r1-qual-jf-261218.iam.gserviceaccount.com",
          },
        ],
        [{}, { service: "alias" }],
      ]) {
        const policy = { ...p, ...policyChange };
        const release = {
          ...d,
          ...releaseChange,
          policyRoot: policyRoot(policy),
          storeBindingHash: digest([
            d.project,
            policy.database,
            policy.bucket,
            policy.prefix,
          ]),
        };
        policy.deploymentHash = digest(release);
        const c = {
          ...reg.context,
          policy,
          store: { database: policy.database },
          trust: Object.freeze({
            ...reg.context.trust,
            releaseHash: digest(release),
          }),
        };
        assert.throws(() =>
          verifyDeployment(
            c,
            seal("deployment", release, root.privateKey),
            keys,
            release,
          ),
        );
      }
    },
  );
  now = w.endsAt;
  await assert.rejects(reg.search.discover(intent, signal));
  assert.equal(forwarded, 1);
});

test("privileged manual create, edit, delete and stale revision", async () => {
  let count = 0;
  const existing = {
    revision: "current",
    start: time(w.cutoverMs - 30000),
    end: time(w.cutoverMs),
  };
  const mediate = supervisedManual(
    "demo",
    async () => ++count,
    (x, zone) => {
      assert.equal(zone, "America/New_York");
      return new Date(x.start);
    },
    async () => existing,
  );
  const call = (
    action,
    start = w.cutoverMs - 30000,
    expectedRevision = "current",
  ) =>
    mediate(
      "demo",
      {
        workoutId: "manual_" + randomUUID(),
        action,
        expectedRevision,
        input: { start, durationSeconds: 30 },
      },
      new AbortController().signal,
    );
  await call("create");
  await call("edit");
  await call("delete");
  await assert.rejects(call("create", w.cutoverMs));
  await assert.rejects(call("edit", w.cutoverMs - 15000));
  await assert.rejects(call("delete", undefined, "old"));
  existing.end = time(w.cutoverMs + 1000);
  await assert.rejects(call("delete"));
  await assert.rejects(call("edit"));
  assert.equal(count, 3);
});

test("completed activity approval excludes yesterday, future completion, invalid ID and stale window", () => {
  for (const patch of [
    { start: Date.parse("2026-12-18T23:00:00Z") },
    { end: Date.parse("2026-12-19T15:00:00Z") },
    { activityId: "0" },
    { opensAt: target.end },
    { opensAt: target.start + 48 * 3600000 },
  ])
    assert.throws(() =>
      completedRun({ ...target, ...patch }, evidence.publicKey),
    );
});
test("verified writer proof denies wrong activity, stale status, unresolved writers and missing claims", async () => {
  for (const patch of [
    { targetHash: "other" },
    { expiresAt: w.opensAt },
    { sourcesIsolated: false },
    { writersGuarded: false },
    { claimsClear: false },
  ])
    await assert.rejects(scan([], async () => ({ ...proof, ...patch })));
});
test("read held when a late native copy arrives during read", async () => {
  let reads = 0;
  await assert.rejects(
    guardedRead(
      async () => 1,
      () =>
        scan(++reads === 1 ? [] : [row(time(target.start), time(target.end))]),
    ),
  );
  assert.equal(reads, 2);
});
test("exact worker coverage rejects elapsed time drift", async () => {
  const issue = completedRun(target, evidence.publicKey).exactCoverage(
    async () => true,
  );
  const pin = {
    ticket: {
      ownerUid: target.ownerUid,
      workoutStartMs: target.start,
      activityId: target.activityId,
    },
  };
  assert.throws(() => issue(pin, target.end + 1000));
  assert.equal(await issue(pin, target.end), true);
});

test("withdrawal changes only the approved settled generation", async () => {
  const { withdrawExactHead } = await import(
    "../../src/lib/garmin/routineWithdrawal.server.ts"
  );
  const exact = {
    workoutId: "this-run",
    claim: "this-claim",
    revision: 1,
    generation: "15",
  };
  const state = {
    commands: {
      k: {
        receipt: {},
        publication: {
          workoutId: exact.workoutId,
          canonicalKey: exact.claim,
          headRevision: 1,
          detailGeneration: "15",
        },
      },
      history: { keep: true },
    },
    heads: { "this-run": "k" },
    reverse: { "this-run": "this-claim" },
    tombstones: [],
    version: 8,
  };
  const before = structuredClone(state);
  assert.throws(() =>
    withdrawExactHead(state, { ...exact, generation: "16" }, w.endsAt),
  );
  assert.deepEqual(state, before);
  assert.equal(withdrawExactHead(state, exact, w.endsAt), 9);
  assert.deepEqual(state.commands.history, before.commands.history);
  assert.deepEqual(state.commands.k.withdrawn, {
    revision: 2,
    generation: "15",
    at: w.endsAt,
  });
  assert.throws(() => withdrawExactHead(state, exact, w.endsAt));
});

test("FIT milliseconds define exact supervised coverage even when the timer event has whole seconds", async () => {
  const { normalizeFitProjection } = await import(
    "../../src/lib/garmin/fitNormalization.ts"
  );
  const startTime = 1_100_000_000;
  const elapsedSeconds = 4328.848;
  const start = Date.parse("1989-12-31T00:00:00Z") + startTime * 1000;
  const normalized = normalizeFitProjection({
    environment: "outdoor",
    manual: false,
    reportedSessions: 1,
    sessions: [
      {
        sport: 1,
        subSport: 0,
        startTime,
        timerSeconds: elapsedSeconds,
        elapsedSeconds,
        distanceM: 10000,
      },
    ],
    laps: [],
    events: [
      { ordinal: 1, timestamp: startTime, event: 0, eventType: 0, group: 0 },
      {
        ordinal: 2,
        timestamp: startTime + 4328,
        event: 0,
        eventType: 4,
        group: 0,
      },
    ],
    records: [
      { ordinal: 3, timestamp: startTime, positionLat: 0, positionLong: 0 },
    ],
  });
  assert.equal(normalized.status, "normalized");
  const [session] = normalized.detail.sessions;
  const elapsedMs = Math.round(session.elapsedSeconds * 1000);
  assert.equal(session.startMs, start);
  assert.equal(elapsedMs, 4328848);
  assert.equal(normalized.detail.coverage.pauseState, "resolved");

  const approved = { ...target, end: target.start + elapsedMs };
  const { exactCoverage } = completedRun(approved, evidence.publicKey);
  const issue = exactCoverage(async (_pin, end) => end);
  const pin = {
    ticket: {
      ownerUid: approved.ownerUid,
      activityId: approved.activityId,
      workoutStartMs: approved.start,
    },
  };
  assert.equal(await issue(pin, approved.end), approved.end);
  assert.throws(() => issue(pin, approved.end - 848));
  assert.throws(() => issue(pin, approved.end + 152));
});

test("isolated transports bind the physical database and the exact object prefix", async () => {
  const { routineFirestore } = await import(
    "../garmin-private-worker/routineFirestore.mts"
  );
  const { routineObjects } = await import(
    "../garmin-private-worker/routineTransport.mts"
  );
  const seen = [];
  const broker = routineFirestore(
    "demo",
    supervisedTarget.project,
    supervisedTarget.database,
    async ({ url }) => {
      seen.push(url);
      return Buffer.from(
        url.endsWith(":beginTransaction")
          ? '{"transaction":"synthetic"}'
          : "{}",
      );
    },
  );
  assert.equal(await broker.transact(false, async () => "ok"), "ok");
  assert.deepEqual(
    seen,
    ["beginTransaction", "rollback"].map(
      (method) =>
        "https://firestore.googleapis.com/v1/projects/" +
        supervisedTarget.project +
        "/databases/" +
        supervisedTarget.database +
        "/documents:" +
        method,
    ),
  );
  assert.throws(() =>
    routineFirestore("demo", supervisedTarget.project, "(default)", async () =>
      Buffer.from("{}"),
    ),
  );
  const unused = async () => {
    throw Error("unexpected object request");
  };
  assert.throws(() =>
    routineObjects(
      { ...supervisedTarget, prefix: "r1/wrong/" },
      unused,
      unused,
    ),
  );
  const { reader } = routineObjects(supervisedTarget, unused, unused);
  assert.throws(
    () =>
      reader.metadata(
        {
          bucket: supervisedTarget.bucket,
          key: "r1/wrong/manifest/" + "1".repeat(64),
          generation: "10",
          ifGenerationMatch: "10",
        },
        AbortSignal.timeout(1000),
      ),
    /Routine sync held/,
  );
});
