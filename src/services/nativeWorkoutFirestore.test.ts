// @vitest-environment node
import { createHash } from "node:crypto";
import type { Firestore } from "@google-cloud/firestore";
import { expect, it } from "vitest";
import { createNativeWorkoutAdmission, type AdmissionPorts, type Membership, type Scope } from "./nativeWorkoutAdmission.server";
import { createNativeWorkoutFirestoreStore } from "./nativeWorkoutFirestore.server";
import { pageDigest, sealControl, type Control, type Page } from "./nativeWorkoutInventory.server";
import type { Decision } from "./nativeWorkoutReceipt.server";

const session = { ownerID: "a", epoch: "one", policyRevision: 1 };
const root = "users/a/";
const head = root + "nativeWorkoutControl/current";
const pages = root + "nativeWorkoutInventory/";
const receipts = root + "nativeWorkoutReceipts/";
const parents = root + "healthWorkouts/";
const uuid = (n: number) => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const unknown = { kind: "unknown" };
const absent = { kind: "authoritativelyAbsent" };
const held = { kind: "found", receipt: { outcome: { heldForReview: {} } } };
const accepted = { kind: "found", receipt: { outcome: { accepted: { generation: 7 } } } };
function op(n = 1, bytes = "abc", source = "hk", payloadRevision = 1) {
  const workoutID = uuid(n);
  return {
    workoutID, ownerID: "a", source, payloadRevision, policyRevision: 1, category: "workouts",
    operationID: ["v1", "YQ==", Buffer.from(source).toString("base64"), workoutID, payloadRevision].join("."),
    payload: Buffer.from(bytes).toString("base64"),
    payloadDigest: createHash("sha256").update(bytes).digest("base64"),
  };
}
function slot(n = 10, startMs = 1999): Membership {
  return { kind: "reservation", activity: "run", ownerID: "a", generation: 7, workoutID: uuid(n),
    key: n.toString(16).padStart(64, "0"), startMs, endMs: startMs + 10 };
}
const target = ({ ownerID, key, workoutID }: Membership): Scope => ({ ownerID, key, workoutID });

// Minimal Firestore primitives. No admission policy or interval decisions here.
class Ref {
  constructor(readonly path: string) {}
  get id() { return this.path.split("/").at(-1)!; }
  doc(id: string) { return new Ref(this.path + "/" + id); }
  collection(id: string) { return this.doc(id); }
  limit(size: number) { return { prefix: this.path + "/", size }; }
}

class Database {
  databaseId = "(default)";
  projectId = "demo-unit";
  records = new Map<string, unknown>();
  stamps = new Map<string, number>();
  sequence = 0;
  attempts = 0;
  commits = 0;
  abort = false;
  offline = false;

  constructor(rows: Membership[] = []) {
    const hashes: string[] = [];
    for (let offset = 0; offset < rows.length; offset += 100) {
      const index = offset / 100;
      const page = { ownerID: "a", index, rows: rows.slice(offset, offset + 100) };
      this.put(pages + String(index).padStart(2, "0"), page);
      hashes.push(pageDigest(page));
    }
    this.put(head, sealControl({ ...session, generation: 7, version: 1, historyRevision: 0,
      pages: hashes, count: rows.length, decisions: [] }));
  }

  get control() { return this.records.get(head) as Control; }
  change(patch: Partial<Control>) { this.put(head, sealControl({ ...this.control, ...patch })); }
  put(path: string, data: unknown) {
    this.records.set(path, structuredClone(data));
    this.stamps.set(path, ++this.sequence);
  }
  collection(id: string) { return new Ref(id); }
  store() { return createNativeWorkoutFirestoreStore(this as unknown as Firestore, "a"); }

  async runTransaction(work: (tx: unknown) => Promise<unknown>, options: { readOnly?: boolean; maxAttempts?: number }) {
    if (this.offline) throw Error("unavailable");
    if (!options.readOnly) {
      if (options.maxAttempts !== 1) throw Error("unexpected retry budget");
      this.attempts++;
    }
    const writes: [string, unknown][] = [];
    const read = (ref: Ref) => {
      if (writes.length) throw Error("read after write");
      const value = structuredClone(this.records.get(ref.path));
      return { ref, id: ref.id, exists: this.records.has(ref.path), data: () => value,
        updateTime: { seconds: this.stamps.get(ref.path), nanoseconds: 0 } };
    };
    const result = await work({
      getAll: async (...refs: Ref[]) => refs.map(read),
      get: async ({ prefix, size }: ReturnType<Ref["limit"]>) => ({
        docs: [...this.records.keys()].filter(path => path.startsWith(prefix)).sort()
          .slice(0, size).map(path => read(new Ref(path))),
      }),
      create: (ref: Ref, data: unknown) => {
        if (this.records.has(ref.path)) throw Error("already exists");
        writes.push([ref.path, data]);
      },
      update: (ref: Ref, data: unknown, condition: { lastUpdateTime: { seconds: number } }) => {
        if (condition.lastUpdateTime.seconds !== this.stamps.get(ref.path)) throw Error("stale update");
        writes.push([ref.path, data]);
      },
    });
    if (writes.length) {
      if (options.readOnly || this.abort) throw Error("aborted after staging");
      for (const [path, data] of writes) this.put(path, data);
      this.commits++;
    }
    return result;
  }
}

function service(db: Database, store: AdmissionPorts<null>["store"] = db.store()) {
  return createNativeWorkoutAdmission<null>({
    ownerID: "a", ownerEmail: "test@example.invalid", store,
    authenticate: async () => ({ ...session, email: "test@example.invalid", emailVerified: true }),
    decode(bytes) {
      const data = Buffer.from(bytes);
      if (data.equals(Buffer.from("abc"))) return { activity: "run", startMs: 1000, endMs: 2000 };
      if (data.equals(Buffer.from("lift"))) return { activity: "strength", startMs: 2000, endMs: 3000 };
      if (data.equals(Buffer.from("reject"))) return { reason: "excluded" };
      throw Error("unknown bytes");
    },
  });
}

function counts(db: Database, decisions: number, workouts: number, intervals: number, version: number, history: number) {
  const paths = [...db.records.keys()];
  expect(paths.filter(p => p.startsWith(receipts))).toHaveLength(decisions);
  expect(paths.filter(p => p.startsWith(parents))).toHaveLength(workouts);
  const rows = paths.filter(p => p.startsWith(pages)).flatMap(p => (db.records.get(p) as Page).rows);
  expect(rows).toHaveLength(intervals);
  expect(rows.filter(row => row.kind === "native")).toHaveLength(workouts);
  expect(db.control.decisions).toHaveLength(decisions);
  expect(db.control).toMatchObject({ count: intervals, version, historyRevision: history });
}

it("rejects unsafe owners, foreign scopes, noncanonical UUIDs, keys and wrong databases", async () => {
  const db = new Database();
  for (const id of ["", "a/b", ".", "..", "__reserved__", "a".repeat(129)]) {
    expect(() => createNativeWorkoutFirestoreStore(db as unknown as Firestore, id)).toThrow();
  }
  for (const patch of [{ ownerID: "b" }, { workoutID: "../a" }, { key: "a/b" }, { workoutID: "a".repeat(36) }]) {
    await expect(db.store().read({ ...target(slot()), ...patch })).rejects.toThrow();
  }
  db.databaseId = "private";
  expect(() => db.store()).toThrow();
  db.databaseId = "(default)";
  db.projectId = "real";
  expect(() => db.store()).toThrow();
});

it("requires explicit empty control and refuses offline or malformed negative reads", async () => {
  const db = new Database();
  expect(await service(db).lookup(null, op())).toEqual(absent);
  db.offline = true;
  expect(await service(db).lookup(null, op())).toEqual(unknown);
  db.offline = false;
  for (const bad of [{ ownerID: "b" }, { epoch: "" }, { digest: "bad" }, { count: 1 }, { version: 0 }]) {
    const fixture = new Database();
    fixture.put(head, { ...fixture.control, ...bad });
    expect(await service(fixture).lookup(null, op())).toEqual(unknown);
  }
  db.records.delete(head);
  expect(await service(db).submit(null, op())).toEqual(unknown);
  expect(db.commits).toBe(0);
});

it("atomically stores a synthetic parent and private original and deduplicates after restart", async () => {
  const db = new Database();
  const first = await service(db).submit(null, op());
  expect(first).toMatchObject(accepted);
  expect(await service(db).submit(null, op())).toEqual(first);
  const key = db.control.decisions[0].key;
  expect(db.records.get(parents + uuid(1))).toStrictEqual({ synthetic: true, workoutID: uuid(1), ownerID: "a", key, generation: 7 });
  expect(db.records.get(receipts + key)).toMatchObject({ original: op() });
  counts(db, 1, 1, 1, 2, 1);
  expect(db.attempts).toBe(1);
});

it("retains the D17 policy of holding even a different overlapping native UUID", async () => {
  const db = new Database();
  expect(await service(db).submit(null, op())).toMatchObject(accepted);
  expect(await service(db).submit(null, op(2))).toMatchObject(held);
  expect(await service(db).submit(null, op(3, "lift"))).toMatchObject(accepted);
  counts(db, 3, 2, 2, 4, 2);
});

it("stores rejection at history zero, replays it exactly and refuses changed originals", async () => {
  const db = new Database();
  const first = await service(db).submit(null, op(1, "reject"));
  expect(first).toMatchObject({ receipt: { historyRevision: 1, outcome: { rejected: { reason: "excluded" } } } });
  expect(await service(db).submit(null, op(1, "reject"))).toEqual(first);
  for (const changed of [op(), { ...op(1, "reject"), category: "another" }]) {
    expect(await service(db).lookup(null, changed)).toEqual(unknown);
    expect(await service(db).submit(null, changed)).toEqual(unknown);
  }
  counts(db, 1, 0, 0, 2, 0);
});

it("prevents new sources or revisions replacing the original UUID or bypassing its hold", async () => {
  const db = new Database([slot()]);
  for (const candidate of [op(), op(1, "lift", "different"), op(1, "lift", "hk", 2)]) {
    expect(await service(db).submit(null, candidate)).toMatchObject(held);
  }
  counts(db, 3, 0, 1, 4, 0);
});

it("refuses missing indexed decisions, corrupt checksums, foreign and legacy parents", async () => {
  for (const problem of ["missing", "checksum", "foreign", "legacy", "generation"]) {
    const db = new Database();
    await service(db).submit(null, op());
    const path = receipts + db.control.decisions[0].key;
    const parent = parents + uuid(1);
    if (problem === "missing") db.records.delete(path);
    if (problem === "checksum") db.put(path, { ...db.records.get(path) as Decision, checksum: "bad" });
    if (problem === "foreign") db.put(parent, { ...db.records.get(parent) as object, ownerID: "b" });
    if (problem === "legacy") db.put(parent, { entrySource: "manual" });
    if (problem === "generation") db.put(parent, { ...db.records.get(parent) as object, generation: 8 });
    expect(await service(db).lookup(null, op())).toEqual(unknown);
    expect(await service(db).submit(null, op(1, "lift", "different"))).toEqual(unknown);
    expect(db.commits).toBe(1);
  }
});

it("rechecks authority, generation, timing and key on reservation insertion", async () => {
  for (const patch of [{ generation: 8 }, { kind: "publication" as const }, { startMs: 1.5 }, { startMs: 2010 },
    { ownerID: "b" }, { key: slot(11).key }]) {
    const db = new Database();
    const store = db.store();
    const snapshot = await store.read(target(slot()));
    await expect(store.insertReservation(snapshot, session, { ...slot(), ...patch })).rejects.toThrow();
    counts(db, 0, 0, 0, 1, 0);
  }
});

it("fences insert then reversal and same-value control recreation", async () => {
  for (const reversal of [true, false]) {
    const db = new Database();
    const store = db.store();
    const original = db.control;
    const stale = await store.read(target(slot()));
    if (reversal) {
      const current = await store.read(target(slot(11)));
      expect(await store.insertReservation(current, session, slot(11))).toBe("committed");
      db.records.delete(pages + "00");
      db.change({ ...original, version: 3 });
    } else {
      db.records.delete(head);
      db.put(head, original);
    }
    expect(await store.insertReservation(stale, session, slot())).toBe("conflict");
    counts(db, 0, 0, 0, reversal ? 3 : 1, 0);
  }
});

it("rejects a stale epoch, stale policy and a reservation from another session", async () => {
  for (const patch of [{ epoch: "next" }, { policyRevision: 2 }]) {
    const db = new Database();
    const store = db.store();
    const stale = await store.read(target(slot()));
    db.change({ ...patch, version: 2 });
    expect(await store.insertReservation(stale, session, slot())).toBe("conflict");
    expect(await store.insertReservation(await store.read(target(slot())), session, slot())).toBe("conflict");
    expect(await service(db).submit(null, op())).toEqual(unknown);
    counts(db, 0, 0, 0, 2, 0);
  }
});

it("prevents a stale native acceptance after a real adapter reservation on an empty range", async () => {
  const db = new Database();
  const store = db.store();
  const serviceOne = service(db, { ...store, async commit(state, change) {
    const other = db.store();
    expect(await other.insertReservation(await other.read(target(slot())), session, slot())).toBe("committed");
    return store.commit(state, change);
  } });
  expect(await serviceOne.submit(null, op())).toEqual(unknown);
  expect(await service(db).lookup(null, op())).toEqual(absent);
  counts(db, 0, 0, 1, 2, 0);
});

it("checks a one millisecond native intersection and permits exact adjacency", async () => {
  const db = new Database();
  await service(db).submit(null, op());
  const store = db.store();
  expect(await store.insertReservation(await store.read(target(slot())), session, slot())).toBe("conflict");
  const next = slot(11, 2000);
  expect(await store.insertReservation(await store.read(target(next)), session, next)).toBe("committed");
  counts(db, 1, 1, 2, 3, 1);
});

it("does not leak staged writes on failure and never attempts a second mutation", async () => {
  const db = new Database();
  db.abort = true;
  expect(await service(db).submit(null, op())).toEqual(unknown);
  expect(db.attempts).toBe(1);
  counts(db, 0, 0, 0, 1, 0);
});

it("recovers an ambiguous committed response by exact lookup", async () => {
  const db = new Database();
  const store = db.store();
  const reply = await service(db, { ...store, async commit(state, change) {
    await store.commit(state, change);
    throw Error("lost reply");
  } }).submit(null, op());
  expect(reply).toMatchObject(accepted);
  expect(await service(db).lookup(null, op())).toStrictEqual(reply);
  expect(db.attempts).toBe(1);
  counts(db, 1, 1, 1, 2, 1);
});

it("rejects altered plans, generation substitution and cross-owner membership before staging", async () => {
  for (const patch of [{ ownerID: "b" }, { generation: 8 }, { key: slot().key }, { workoutID: uuid(2) }]) {
    const db = new Database();
    const store = db.store();
    const result = await service(db, { ...store, commit(state, change) {
      const create = change.create!;
      return store.commit(state, { ...change, create: { ...create, membership: { ...create.membership, ...patch } } });
    } }).submit(null, op());
    expect(result).toEqual(unknown);
    counts(db, 0, 0, 0, 1, 0);
  }
});

it("detects malformed rows, duplicate identities, reordered or missing pages and bad hashes", async () => {
  for (const rows of [[slot(), slot()], [slot(), { ...slot(11), workoutID: uuid(10) }],
    [slot(), { ...slot(11), key: slot().key }], [{ ...slot(), endMs: 1 }], [{ ...slot(), ownerID: "b" }]]) {
    expect(await service(new Database(rows)).lookup(null, op())).toEqual(unknown);
  }
  for (const issue of ["gap", "missing", "hash", "extra"]) {
    const db = new Database([slot()]);
    const page = db.records.get(pages + "00") as Page;
    if (issue === "gap" || issue === "extra") db.put(pages + "01", page);
    if (issue === "missing" || issue === "gap") db.records.delete(pages + "00");
    if (issue === "hash") db.put(pages + "00", { ...page, rows: [slot(11)] });
    expect(await service(db).lookup(null, op())).toEqual(unknown);
  }
});

it("rolls over at 100, accepts 3200 complete rows and refuses additions or overflow", async () => {
  const rows = Array.from({ length: 3201 }, (_, i) => slot(i + 10, 5000 + i * 10));
  const db = new Database(rows.slice(0, 100));
  expect(await service(db).submit(null, op())).toMatchObject(accepted);
  expect(db.control.pages).toHaveLength(2);
  counts(db, 1, 1, 101, 2, 1);
  const full = new Database(rows.slice(0, 3200));
  expect(await full.store().read(target(slot(4000)))).toMatchObject({ complete: true });
  expect(await service(full).submit(null, op())).toEqual(unknown);
  counts(full, 0, 0, 3200, 1, 0);
  expect(await service(new Database(rows)).lookup(null, op())).toEqual(unknown);
});

it("refuses unsafe version or history increments", async () => {
  for (const patch of [{ version: Number.MAX_SAFE_INTEGER }, { historyRevision: Number.MAX_SAFE_INTEGER }]) {
    const db = new Database();
    db.change(patch);
    expect(await service(db).submit(null, op())).toEqual(unknown);
    expect(db.commits).toBe(0);
  }
});

it("keeps the settled run and adjacent strength while holding the duplicate independently", async () => {
  const published = { ...slot(9, 1000), kind: "publication" as const, endMs: 2000 };
  const db = new Database([published]);
  db.change({ historyRevision: 1 });
  expect(await service(db).submit(null, op())).toMatchObject(held);
  expect(await service(db).submit(null, op(2, "lift"))).toMatchObject(accepted);
  const records = db.control.decisions.map(d => db.records.get(receipts + d.key) as Decision);
  expect(records.map(d => d.original)).toEqual([op(), op(2, "lift")]);
  const page = db.records.get(pages + "00") as Page;
  expect(page.rows).toEqual([published, expect.objectContaining({ activity: "strength", workoutID: uuid(2) })]);
  counts(db, 2, 1, 2, 3, 2);
});

it("coalesces two devices after both read the same empty inventory", async () => {
  const db = new Database();
  const store = db.store();
  const ready = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const pending = service(db, { ...store, async commit(state, change) {
    ready.resolve();
    await resume.promise;
    return store.commit(state, change);
  } }).submit(null, op());
  await ready.promise;
  const winner = await service(db).submit(null, op());
  resume.resolve();
  expect(winner).toMatchObject(accepted);
  expect(await pending).toStrictEqual(winner);
  expect(db.attempts).toBe(2);
  expect(db.commits).toBe(1);
  counts(db, 1, 1, 1, 2, 1);
});

it("fences the stale reservation writer when the native summary won first", async () => {
  const db = new Database();
  const writer = db.store();
  const basis = await writer.read(target(slot()));
  expect(await service(db).submit(null, op())).toMatchObject(accepted);
  expect(await writer.insertReservation(basis, session, slot())).toBe("conflict");
  expect(await writer.insertReservation(await writer.read(target(slot())), session, slot())).toBe("conflict");
  counts(db, 1, 1, 1, 2, 1);
});

it("replays history without treating an old generation as current detail authority", async () => {
  const db = new Database();
  const first = await service(db).submit(null, op());
  const path = parents + uuid(1);
  const previous = db.records.get(pages + "00") as Page;
  const page = { ...previous, rows: [{ ...previous.rows[0], generation: 8 }] };
  db.put(pages + "00", page);
  db.put(path, { ...db.records.get(path) as object, generation: 8 });
  db.change({ pages: [pageDigest(page)], historyRevision: 2, version: 3 });
  expect(await service(db).lookup(null, op())).toStrictEqual(first);
  expect(first).toMatchObject(accepted);
  expect((await db.store().read(target(page.rows[0]))).generation).toBe(8);
  counts(db, 1, 1, 1, 3, 2);
});
