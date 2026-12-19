// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { createRoutineManualRoute } from "@/app/api/garmin/workouts/manual/routeComposition";
import { createRoutineManualComposition } from "../routineManualComposition.server";
import { createRoutineManualFirestore } from "../routineManualFirestore.server";
import { createRoutineManualPersistence } from "../routineManualPersistence.server";

const at = Date.UTC(2026, 11, 13, 15);
const cutoff = at + 9_000;
const policy = { ownerUid: "synthetic-owner", epoch: "synthetic-epoch", accountLineage: "synthetic-lineage",
  opensAt: at - 1000, endsAt: at + 86_400_000 };
const activity = "9223372036854775807";
const requestId = "30246e30-2310-4320-b9de-5ca1b24b62cc";
const dispatchId = "30b06e30-2310-4320-b9de-5ca1b24b6299";
const domain = "training-web-routine-manual-v1";
const hash = (...values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const claimKey = hash(domain, "canonical-claim", policy.ownerUid, policy.accountLineage, activity);
const commandKey = hash(domain, "command", policy.ownerUid, requestId);
const base = "projects/malignant-metro/databases/training-garmin-private/documents";
const fixedEndpoint = "https://firestore.googleapis.com/v1/" + base + ":";
const prefix = base + "/garminPrivateRoutineOwners/" + hash("routine-manual-owner-v1", policy.ownerUid);
const guard = prefix + "/authority/operationalGuard";
const active = prefix + "/active/" + hash(domain, "owner-slot", policy.ownerUid);
const origin = "https://training.fixture.test";
const path = "/api/garmin/workouts/manual";
const opaque = "synthetic_read_only_reference_for_route";
const keys = generateKeyPairSync("ed25519");
const target = "not-a-live-worker";

const documentRow = (name: string, payload: unknown, time: number) => ({
  name, fields: { payload: { stringValue: JSON.stringify(payload) } }, updateTime: new Date(time).toISOString(),
});
type Row = ReturnType<typeof documentRow>;
type Write = { update: Row; currentDocument: { exists?: false; updateTime?: string } };

function fixture() {
  let time = at, transactionCount = 0, workerCalls = 0;
  let mode: "normal" | "aborted" | "lost" | "late-server" | "late-credential" | "guard-race" = "normal";
  let beforeCommitToken = false;
  const rows = new Map<string, Row>([[guard, documentRow(guard, "external-synthetic-hold-verifier", at - 2)]]);
  const txs = new Map<string, { snapshot: Map<string, Row>; reads: Set<string>; mode: string }>();
  const calls: string[] = [];
  const commitPayloads: Write[][] = [];
  const request: typeof fetch = async (url, init) => {
    expect(typeof url).toBe("string");
    expect(String(url).startsWith(fixedEndpoint)).toBe(true);
    expect(init).toMatchObject({ method: "POST", cache: "no-store", redirect: "error",
      headers: { authorization: "Bearer only-synthetic-token" } });
    expect(init?.signal?.aborted).toBe(false);
    const action = String(url).slice(fixedEndpoint.length);
    calls.push(action);
    const body = JSON.parse(String(init?.body));
    if (action === "beginTransaction") {
      const transaction = Buffer.from("test " + ++transactionCount).toString("base64");
      txs.set(transaction, { snapshot: new Map(rows), reads: new Set(), mode: Object.keys(body.options)[0] });
      return Response.json({ transaction });
    }
    const tx = txs.get(body.transaction)!;
    expect(tx).toBeDefined();
    if (action === "batchGet") {
      expect(body.documents).toHaveLength(1);
      const name: string = body.documents[0];
      expect(name.startsWith(prefix + "/")).toBe(true);
      tx.reads.add(name);
      const previous = tx.snapshot.get(name);
      if (mode === "late-credential" && tx.reads.size === 6) beforeCommitToken = true;
      return Response.json([previous ? { found: previous } : { missing: name }]);
    }
    if (action === "rollback") {
      txs.delete(body.transaction);
      return Response.json({});
    }
    expect(action).toBe("commit");
    expect(tx.mode).toBe("readWrite");
    expect(body.writes).toHaveLength(5);
    const writes: Write[] = body.writes;
    commitPayloads.push(writes);
    expect(tx.reads.has(guard)).toBe(true);
    expect([...tx.reads]).toHaveLength(6);
    expect(writes.every(w => w.update.name !== guard && tx.reads.has(w.update.name))).toBe(true);
    if (mode === "guard-race") rows.set(guard, documentRow(guard, "held", at - 1));
    if (mode === "aborted" || [...tx.reads].some(key => tx.snapshot.get(key) !== rows.get(key))) {
      return Response.json({ error: { status: "ABORTED" } }, { status: 409 });
    }
    const accepted = mode === "late-server" ? cutoff : time;
    for (const w of writes) {
      const prev = tx.snapshot.get(w.update.name);
      expect(w.currentDocument).toEqual(prev ? { updateTime: prev.updateTime } : { exists: false });
      rows.set(w.update.name, { ...w.update, updateTime: new Date(accepted).toISOString() });
    }
    txs.delete(body.transaction);
    if (mode === "lost") throw Error("synthetic ambiguous Commit response");
    return Response.json({ commitTime: new Date(accepted).toISOString(),
      writeResults: writes.map(() => ({ updateTime: new Date(accepted).toISOString() })) });
  };
  const adapter = () => createRoutineManualFirestore({ ownerUid: policy.ownerUid, request, now: () => time,
    token: async () => {
      if (beforeCommitToken) { beforeCommitToken = false; time = cutoff; }
      return "only-synthetic-token";
    },
  });
  const route = () => {
    const store = createRoutineManualPersistence({ ...policy, now: () => time, documents: adapter(),
      verifyOperationalGuard: (raw, expected) => raw === "external-synthetic-hold-verifier"
        ? { uid: expected.uid, epoch: expected.epoch, claimKey, commandKey, reserveBefore: cutoff, validUntil: at + 60_000 }
        : undefined });
    const dispatch = createRoutineManualComposition({ policy, executionTarget: target, now: () => time, store,
      dispatchOnce: async () => { workerCalls++; },
      verifyAcceptance: async pin => ({ state: "accepted", executionTarget: target,
        epoch: pin.ticket.epoch, commandKey: pin.ticket.commandKey, claimKey: pin.ticket.claimKey,
        fence: pin.ticket.fence, acceptedAt: time }),
    });
    const raw = Buffer.from(JSON.stringify(["training-web/routine-manual-selection/v1", opaque, policy.ownerUid,
      policy.accountLineage, policy.epoch, activity, at - 4000, requestId, dispatchId, target,
      policy.opensAt, cutoff, at]));
    const envelope = raw.toString("base64url") + "." + sign(null, raw, keys.privateKey).toString("base64url");
    const handler = createRoutineManualRoute({ origin, ...policy, epochOpensAt: policy.opensAt,
      epochEndsAt: policy.endsAt, executionTarget: target, authorityKey: keys.publicKey, now: () => time,
      owner: async () => ({ ok: true, uid: policy.ownerUid }), resolveSelection: async () => envelope, dispatch });
    return async () => await (await handler(new Request(origin + path, { method: "POST",
      headers: { origin, "content-type": "application/json", authorization: "Bearer synthetic" },
      body: JSON.stringify({ selectionRef: opaque }) }))).json();
  };
  return { rows, calls, commitPayloads, adapter, route, workerCalls: () => workerCalls,
    setMode: (next: typeof mode) => { mode = next; } };
}

it("walks the signed owner route through real REST adapter code, exact CAS and new-instance replay", async () => {
  const f = fixture();
  f.rows.set(active, documentRow(active, { fence: 5, active: null }, at - 1));
  expect(await f.route()()).toEqual({ status: "completed" });
  expect(f.commitPayloads).toHaveLength(1);
  expect(f.commitPayloads[0].find(w => w.update.name === active)?.currentDocument).toEqual({ updateTime: new Date(at - 1).toISOString() });
  expect(f.calls).toEqual(["beginTransaction", ...Array(6).fill("batchGet"), "commit", "beginTransaction", ...Array(4).fill("batchGet"), "rollback"]);
  expect(f.rows.size).toBe(6);
  expect(await f.route()()).toEqual({ status: "review" });
  expect(f.workerCalls()).toBe(1);
  expect(f.commitPayloads).toHaveLength(1);
});

it.each(["aborted", "guard-race"] as const)("does not retry or dispatch a worker after %s", async mode => {
  const f = fixture();
  f.setMode(mode);
  expect(await f.route()()).toEqual({ status: "review" });
  expect(f.commitPayloads).toHaveLength(1);
  expect(f.calls.filter(x => x === "beginTransaction")).toHaveLength(1);
  expect(f.calls).not.toContain("rollback"); // no conflicting follow-up after Commit dispatch
  expect(f.rows.size).toBe(1);
  expect(f.workerCalls()).toBe(0);
});

it.each(["lost", "late-server"] as const)("keeps %s landed rows but never dispatches or re-reserves after restart", async mode => {
  const f = fixture();
  f.setMode(mode);
  expect(await f.route()()).toEqual({ status: "review" });
  expect(f.rows.size).toBe(6);
  expect(f.calls).not.toContain("rollback");
  f.setMode("normal");
  expect(await f.route()()).toEqual({ status: "review" });
  expect(f.workerCalls()).toBe(0);
  expect(f.commitPayloads).toHaveLength(1);
});

it("checks cutoff again after credential issuance and does not send a late Commit", async () => {
  const f = fixture();
  f.setMode("late-credential");
  expect(await f.route()()).toEqual({ status: "pending" }); // the outer route elapsed too
  expect(f.rows.size).toBe(1);
  expect(f.commitPayloads).toHaveLength(0);
  expect(f.workerCalls()).toBe(0);
  expect(f.calls.at(-1)).toBe("batchGet");
});

it("rejects another owner's namespace before lookup and a read-only write attempt before Commit", async () => {
  const f = fixture();
  const options = { mode: "read-only", commitBefore: cutoff, signal: new AbortController().signal } as const;
  await expect(f.adapter().runOnce(options, async tx => {
    await tx.get(base + "/garminPrivateRoutineOwners/" + "b".repeat(64) + "/authority/operationalGuard");
    await tx.finish([]);
  })).rejects.toThrow("unavailable");
  expect(f.calls).toEqual(["beginTransaction", "rollback"]);
  await expect(f.adapter().runOnce(options, async tx => {
    await tx.get(guard);
    await tx.finish([{ name: active, expectedVersion: null, value: {} }]);
  })).rejects.toThrow("unavailable");
  expect(f.calls).not.toContain("commit");
});
