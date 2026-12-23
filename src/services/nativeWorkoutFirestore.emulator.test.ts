// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Firestore, Transaction } from "@google-cloud/firestore";
import { createNativeWorkoutAdmission, type AdmissionPorts, type Membership } from "./nativeWorkoutAdmission.server";
import { createNativeWorkoutFirestoreStore } from "./nativeWorkoutFirestore.server";
import { pageDigest, sealControl, type Control, type Page } from "./nativeWorkoutInventory.server";
import type { Decision } from "./nativeWorkoutReceipt.server";

// The external isolated launcher must verify process ownership, listener and
// network denial first. No SDK import or default settings on normal test runs.
const env = process.env;
const optedIn = env.D18_EMULATOR === "isolated";
let db: Firestore;
const uuid = (n: number) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const unknown = { kind: "unknown" };
const absent = { kind: "authoritativelyAbsent" };
const accepted = { kind: "found", receipt: { outcome: { accepted: { generation: 7 } } } };

async function fixture(ownerID: string, published = false) {
  const user = db.collection("users").doc(ownerID);
  const head = user.collection("nativeWorkoutControl").doc("current");
  const pages = user.collection("nativeWorkoutInventory");
  const parents = user.collection("healthWorkouts");
  const receipts = user.collection("nativeWorkoutReceipts");
  const session = { ownerID, policyRevision: 1, epoch: "current" };
  const scope = { ownerID, workoutID: uuid(9), key: "a".repeat(64) };
  const slot: Membership = { ...scope, generation: 7, kind: "reservation", activity: "run", startMs: 1999, endMs: 2200 };
  const page: Page = { ownerID, index: 0, rows: [{ ...slot, kind: "publication", startMs: 1000, endMs: 2000 }] };
  const control = sealControl({ ...session, version: 1, generation: 7, historyRevision: published ? 1 : 0,
    count: published ? 1 : 0, pages: published ? [pageDigest(page)] : [], decisions: [] });
  const seed = db.batch().create(head, control);
  if (published) seed.create(pages.doc("00"), page);
  await seed.commit();

  function op(n: number, bytes: string) {
    return {
      ownerID, workoutID: uuid(n), source: "hk", category: "workouts", payloadRevision: 1, policyRevision: 1,
      payload: Buffer.from(bytes).toString("base64"),
      payloadDigest: createHash("sha256").update(bytes).digest("base64"),
      operationID: ["v1", Buffer.from(ownerID).toString("base64"), "aGs=", uuid(n), 1].join("."),
    };
  }
  const store = () => createNativeWorkoutFirestoreStore(db, ownerID);
  const service = (port: AdmissionPorts<string>["store"] = store()) => createNativeWorkoutAdmission<string>({
    store: port, ownerID, ownerEmail: "owner@example.invalid",
    authenticate: async device => device === "one" || device === "two"
      ? { ...session, email: "owner@example.invalid", emailVerified: true } : null,
    decode(bytes) {
      const data = Buffer.from(bytes);
      if (data.equals(Buffer.from("abc"))) return { activity: "run", startMs: 1000, endMs: 2000 };
      if (data.equals(Buffer.from("lift"))) return { activity: "strength", startMs: 2000, endMs: 3000 };
      throw Error("unknown synthetic payload");
    },
  });

  async function inspect() {
    const [current, decisions, workouts, inventory] = await Promise.all([
      head.get(), receipts.limit(10).get(), parents.limit(10).get(), pages.limit(33).get(),
    ]);
    const c = current.data() as Control;
    const rows = inventory.docs.flatMap(doc => (doc.data() as Page).rows);
    return {
      control: c, rows, decisions: decisions.docs.map(d => d.data() as Decision),
      parents: workouts.docs.map(d => d.data()),
      counts: { receipts: decisions.size, parents: workouts.size, memberships: rows.length,
        native: rows.filter(row => row.kind === "native").length, version: c.version, history: c.historyRevision },
    };
  }

  function pause() {
    const real = store();
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    // Outside both transactions. The other writer can finish without a lock cycle.
    const first = service({ ...real, async commit(snapshot, change) {
      reached.resolve();
      await resume.promise;
      return real.commit(snapshot, change);
    } });
    const pending = first.submit("one", op(1, "abc"));
    return { pending, resume: resume.resolve, reached: Promise.race([reached.promise, pending.then(() => {
      throw Error("submission never reached conditional commit");
    })]) };
  }

  return { head, pages, receipts, parents, control, inspect, service, store, session, scope, slot, pause,
    run: op(1, "abc"), lift: op(2, "lift") };
}

const oneNative = { receipts: 1, parents: 1, memberships: 1, native: 1, version: 2, history: 1 };
const noWrites = { receipts: 0, parents: 0, memberships: 0, native: 0, version: 1, history: 0 };

describe.skipIf(!optedIn)("isolated Firestore native admission", () => {
  beforeAll(async () => {
    const { D18_PROJECT: projectId, D18_PORT: port, D18_DATABASE: databaseId, FIRESTORE_EMULATOR_HOST: host } = env;
    if (!optedIn || !projectId || !/^demo-d18-[0-9a-f]{12}$/.test(projectId) ||
        env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== projectId || !port || !/^\d{5}$/.test(port) ||
        Number(port) < 49152 || Number(port) > 65535 || host !== "127.0.0.1:" + port ||
        databaseId !== "(default)" || !/^[1-9]\d*$/.test(env.D18_PID ?? "") ||
        env.GOOGLE_APPLICATION_CREDENTIALS || env.FIREBASE_CONFIG || env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT) {
      throw Error("Isolated Firestore fixture required");
    }
    const sdk = await import("@google-cloud/firestore");
    db = new sdk.Firestore({ projectId, databaseId, host, ssl: false, preferRest: false });
  });
  afterAll(async () => { if (db) await db.terminate(); });

  it("stores both originals but contributes only the settled run and adjacent strength", async () => {
    const f = await fixture("mixed", true);
    expect(await f.service().submit("one", f.run)).toMatchObject({ receipt: { outcome: { heldForReview: {} } } });
    expect(await f.service().submit("two", f.lift)).toMatchObject(accepted);
    const result = await f.inspect();
    expect(result.counts).toEqual({ receipts: 2, parents: 1, memberships: 2, native: 1, version: 3, history: 2 });
    expect(result.rows.map(row => [row.kind, row.activity])).toEqual([["publication", "run"], ["native", "strength"]]);
    expect(result.decisions.map(d => d.original)).toEqual(expect.arrayContaining([f.run, f.lift]));
    expect(result.parents).toEqual([{ ownerID: "mixed", workoutID: uuid(2), key: result.rows[1].key,
      generation: 7, synthetic: true }]);
    expect(result.control.count).toBe(2);
  });

  it("resolves two devices with the same empty read to one immutable decision", async () => {
    const f = await fixture("devices");
    const first = f.pause();
    await first.reached;
    const winner = await f.service().submit("two", f.run);
    first.resume();
    expect(winner).toMatchObject(accepted);
    const late = await first.pending;
    expect(late.kind === "unknown" ? await f.service().lookup("one", f.run) : late).toStrictEqual(winner);
    const result = await f.inspect();
    expect(result.counts).toEqual(oneNative);
    expect(winner).toStrictEqual({ kind: "found", receipt: result.decisions[0].receipt });
  });

  it("fences an empty read when a one-millisecond reservation wins first", async () => {
    const f = await fixture("reservationFirst");
    const first = f.pause();
    await first.reached;
    const writer = f.store();
    const insert = await writer.insertReservation(await writer.read(f.scope), f.session, f.slot);
    first.resume();
    expect(insert).toBe("committed");
    expect(await first.pending).toEqual(unknown);
    expect(await f.service().lookup("two", f.run)).toEqual(absent);
    const result = await f.inspect();
    expect(result.counts).toEqual({ ...noWrites, memberships: 1, version: 2 });
    expect(result.rows).toEqual([f.slot]);
    expect(await f.service().submit("two", f.run)).toMatchObject({ receipt: { outcome: { heldForReview: {} } } });
    expect((await f.inspect()).counts).toEqual({ ...noWrites, receipts: 1, memberships: 1, version: 3 });
  });

  it("fences the stale reservation after native wins and accepts only the adjacent slot", async () => {
    const f = await fixture("nativeFirst");
    const writer = f.store();
    const stale = await writer.read(f.scope);
    expect(await f.service().submit("two", f.run)).toMatchObject(accepted);
    expect(await writer.insertReservation(stale, f.session, f.slot)).toBe("conflict");
    expect(await writer.insertReservation(await writer.read(f.scope), f.session, f.slot)).toBe("conflict");
    expect((await f.inspect()).counts).toEqual(oneNative);
    expect(await writer.insertReservation(await writer.read(f.scope), f.session, { ...f.slot, startMs: 2000 }))
      .toBe("committed");
    expect((await f.inspect()).counts).toEqual({ ...oneNative, memberships: 2, version: 3 });
  });

  it("recovers an acknowledgement lost after a real transaction without a second mutation", async () => {
    const f = await fixture("lost");
    const store = f.store();
    let commits = 0;
    const service = f.service({ ...store, async commit(state, change) {
      if (await store.commit(state, change) === "committed") commits++;
      throw Error("lost acknowledgement");
    } });
    const reply = await service.submit("one", f.run);
    expect(commits).toBe(1);
    expect(reply).toMatchObject(accepted);
    expect(await f.service().lookup("two", f.run)).toStrictEqual(reply);
    const result = await f.inspect();
    expect(result.counts).toEqual(oneNative);
    expect(reply).toStrictEqual({ kind: "found", receipt: result.decisions[0].receipt });
  });

  it("rejects a real create-only precondition after staging every write and rolls back the batch", async () => {
    const f = await fixture("abort");
    const sentinel = db.doc("users/abort/fixture/existing");
    await sentinel.create({ exists: true });
    const transact = db.runTransaction.bind(db);
    let staged = 0;
    let code: unknown;
    // Only inject a conflicting create. All reads, staged writes and commit
    // still go through the installed SDK and the emulator.
    const spy = vi.spyOn(db, "runTransaction").mockImplementation(async (work, options) => {
      if (options?.readOnly) return transact(work, options);
      try {
        return await transact(async (tx: Transaction) => {
          const result = await work(tx);
          tx.create(sentinel, { exists: false });
          staged++;
          return result;
        }, options);
      } catch (error) {
        code = (error as { code?: number }).code;
        throw error;
      }
    });
    try {
      expect(await f.service().submit("one", f.run)).toEqual(unknown);
    } finally {
      spy.mockRestore();
    }
    expect(staged).toBe(1);
    expect(code).toBe(6); // gRPC ALREADY_EXISTS
    expect((await f.inspect()).counts).toEqual(noWrites);
    expect((await f.head.get()).data()).toEqual(f.control);
    expect(await f.service().lookup("two", f.run)).toEqual(absent);
  });

  it("refuses stale session and policy evidence before any mutation", async () => {
    const f = await fixture("stale");
    const first = f.pause();
    await first.reached;
    await f.head.set(sealControl({ ...f.control, version: 2, epoch: "later", policyRevision: 2 }));
    first.resume();
    expect(await first.pending).toEqual(unknown);
    expect(await f.service().lookup("two", f.run)).toEqual(unknown);
    expect((await f.inspect()).counts).toEqual({ ...noWrites, version: 2 });
  });

  it("never reports absence after loss of an indexed receipt or an expected page", async () => {
    for (const issue of ["page", "receipt"]) {
      const f = await fixture(issue);
      expect(await f.service().submit("one", f.run)).toMatchObject(accepted);
      const result = await f.inspect();
      if (issue === "page") await f.pages.doc("00").delete();
      else await f.receipts.doc(result.control.decisions[0].key).delete();
      const corrupt = await f.inspect();
      expect(await f.service().lookup("two", f.run)).toEqual(unknown);
      expect(await f.service().submit("one", f.run)).toEqual(unknown);
      expect(await f.inspect()).toStrictEqual(corrupt);
    }
  });
});
