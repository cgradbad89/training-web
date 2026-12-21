// @vitest-environment node
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import {
  createNativeWorkoutAdmission, type AdmissionPorts, type Change, type Membership, type Scope, type Snapshot,
} from "./nativeWorkoutAdmission.server";
import type { Decision, SummaryOperation } from "./nativeWorkoutReceipt.server";

function operation(id: number, bytes: string, payloadRevision = 1, source = "hk"): SummaryOperation {
  const workoutID = "00000000-0000-0000-0000-" + String(id).padStart(12, "0");
  return {
    ownerID: "a", source, workoutID, category: "workouts", payloadRevision, policyRevision: 1,
    operationID: ["v1", "YQ==", Buffer.from(source).toString("base64"), workoutID, payloadRevision].join("."),
    payload: Buffer.from(bytes).toString("base64"),
    payloadDigest: createHash("sha256").update(bytes).digest("base64"),
  };
}

const run = operation(1, "abc");
const lift = operation(2, "lift");
const rejected = operation(3, "excluded");
const held = { heldForReview: {} };
const unknown = { kind: "unknown" };
const absent = { kind: "authoritativelyAbsent" };
const garmin: Membership = {
  ownerID: "a", key: "existing", workoutID: "direct", kind: "publication", generation: 1,
  startMs: 1000, endMs: 2000, activity: "run",
};
const decode: AdmissionPorts<string>["decode"] = bytes => {
  const data = Buffer.from(bytes);
  if (data.equals(Buffer.from("abc"))) return { startMs: 1000, endMs: 2000, activity: "run" };
  if (data.equals(Buffer.from("lift"))) return { startMs: 2000, endMs: 3000, activity: "strength" };
  if (data.equals(Buffer.from("excluded"))) return { reason: "excluded" };
  throw Error("unknown bytes");
};

class Memory {
  session = { ownerID: "a", policyRevision: 1, epoch: "current" };
  version = 1;
  generation = 7;
  historyRevision = 0;
  inventory: Membership[] = [];
  parents = new Map<string, NonNullable<Snapshot["parent"]>>();
  decisions = new Map<string, Decision>();
  reads = 0;
  attempts = 0;
  receipts = 0;
  workouts = 0;
  complete = true;
  unavailable = false;
  fault: "abort" | "lose" | "disconnect" | null = null;
  beforeCommit?: () => Promise<void>;

  service() {
    return createNativeWorkoutAdmission<string>({
      ownerID: "a", ownerEmail: "owner@example.invalid", store: this, decode,
      authenticate: async device => ["one", "two"].includes(device)
        ? { ownerID: "a", email: "owner@example.invalid", emailVerified: true, epoch: "current", policyRevision: 1 }
        : null,
    });
  }

  private snapshot(scope: Scope): Snapshot {
    if (scope.ownerID !== "a") throw Error("wrong owner");
    const parent = this.parents.get(scope.workoutID) ?? null;
    return structuredClone({
      scope, parent, generation: parent?.generation ?? this.generation, prior: this.decisions.get(scope.key) ?? null,
      decisionKeys: [...this.decisions].filter(([, row]) => row.original.workoutID === scope.workoutID)
        .map(([key]) => key),
      session: this.session, version: this.version, authoritative: true, complete: this.complete,
      historyRevision: this.historyRevision, inventory: this.inventory,
    });
  }

  async read(scope: Scope) {
    this.reads++;
    if (this.unavailable) throw Error("offline");
    return this.snapshot(scope);
  }

  // Storage only. Compare the full read set and install the staged changes
  // synchronously, with no suspension between comparison and publication.
  async commit(expected: Snapshot, change: Change) {
    this.attempts++;
    const pause = this.beforeCommit;
    this.beforeCommit = undefined;
    if (pause) await pause();
    const { scope } = expected;
    if (!isDeepStrictEqual(expected, this.snapshot(scope)) || this.decisions.has(scope.key) ||
        (change.create && this.parents.has(scope.workoutID))) return "conflict" as const;

    const { decision, create } = structuredClone(change);
    if (this.fault === "abort") throw Error("abort");
    this.decisions.set(scope.key, decision);
    this.receipts++;
    if (create) {
      this.parents.set(scope.workoutID, create.parent);
      this.inventory.push(create.membership);
      this.historyRevision = create.historyRevision;
      this.workouts++;
    }
    this.version++;
    if (this.fault === "disconnect") this.unavailable = true;
    if (this.fault) throw Error("lost acknowledgement");
    return "committed" as const;
  }

  pauseNext() {
    const reached = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    this.beforeCommit = () => {
      reached.resolve();
      return resume.promise;
    };
    return { reached: reached.promise, resume: resume.resolve };
  }
}

function counts(db: Memory, attempts: number, receipts: number, workouts: number) {
  expect([db.attempts, db.receipts, db.workouts]).toEqual([attempts, receipts, workouts]);
  expect(db.decisions.size).toBe(receipts);
  expect(db.parents.size).toBe(workouts);
  expect(db.inventory.filter(row => row.kind === "native")).toHaveLength(workouts);
}

it("keeps one published run, holds a delayed duplicate and admits exactly one strength contribution", async () => {
  const db = new Memory();
  db.inventory.push(garmin);
  db.historyRevision = 5;
  const service = db.service();
  const first = await service.submit("one", run);
  const second = await service.submit("one", lift);
  const [duplicate, strength] = [...db.decisions.values()];
  expect(first).toStrictEqual({ kind: "found", receipt: duplicate.receipt });
  expect(second).toStrictEqual({ kind: "found", receipt: strength.receipt });
  expect(duplicate.original).toStrictEqual(run);
  expect(strength.original).toStrictEqual(lift);
  expect(duplicate.receipt).toMatchObject({ outcome: held, historyRevision: 5 });
  expect(strength.receipt).toMatchObject({ outcome: { accepted: { generation: 7 } }, historyRevision: 6 });
  expect(db.inventory).toStrictEqual([garmin, {
    ...db.parents.get(lift.workoutID), kind: "native", activity: "strength", startMs: 2000, endMs: 3000,
  }]);
  expect(db.parents.has(run.workoutID)).toBe(false);
  expect(db.parents.get(lift.workoutID)?.generation).toBe(7);
  expect(db.historyRevision).toBe(6);
  const restarted = db.service();
  for (const [op, result] of [[run, first], [lift, second]] as const) {
    expect(await restarted.lookup("two", op)).toStrictEqual(result);
    expect(await restarted.submit("two", op)).toStrictEqual(result);
  }
  counts(db, 2, 2, 1);
});

it("deduplicates two devices reading the same empty state before either commits", async () => {
  const db = new Memory();
  const gate = db.pauseNext();
  const pending = db.service().submit("one", run);
  await gate.reached;
  counts(db, 1, 0, 0);
  const winner = await db.service().submit("two", run);
  gate.resume();
  expect(winner).toMatchObject({ kind: "found", receipt: { outcome: { accepted: { generation: 7 } } } });
  expect(await pending).toStrictEqual(winner);
  counts(db, 2, 1, 1);
  expect(db.historyRevision).toBe(1);
  expect(db.reads).toBe(3);
});

it("never substitutes a concurrent winner's receipt for a different original", async () => {
  const db = new Memory();
  const gate = db.pauseNext();
  const pending = db.service().submit("one", run);
  await gate.reached;
  const changed = operation(1, "lift");
  await db.service().submit("two", changed);
  gate.resume();
  expect(await pending).toEqual(unknown);
  expect(await db.service().lookup("one", run)).toEqual(unknown);
  expect([...db.decisions.values()][0].original).toEqual(changed);
  counts(db, 2, 1, 1);
});

it("binds category, policy and exact bytes on submit and lookup without replacing evidence", async () => {
  const db = new Memory();
  const first = await db.service().submit("one", run);
  const original = structuredClone(db.decisions);
  for (const changed of [{ ...run, category: "other" }, { ...run, policyRevision: 2 }, operation(1, "lift")]) {
    expect(await db.service().submit("one", changed)).toEqual(unknown);
    expect(await db.service().lookup("two", changed)).toEqual(unknown);
  }
  expect(await db.service().submit("two", run)).toStrictEqual(first);
  expect(db.decisions).toStrictEqual(original);
  counts(db, 1, 1, 1);
});

it("rejects a different policy under the same ID even when the new session permits it", async () => {
  const db = new Memory();
  await db.service().submit("one", run);
  db.session.policyRevision = 2;
  db.version++;
  const service = createNativeWorkoutAdmission({
    ownerID: "a", ownerEmail: "owner@example.invalid", store: db, decode,
    authenticate: async () => ({ ...db.session, email: "owner@example.invalid", emailVerified: true }),
  });
  const changed = { ...run, policyRevision: 2 };
  expect(await service.lookup("two", changed)).toEqual(unknown);
  expect(await service.submit("two", changed)).toEqual(unknown);
  expect([...db.decisions.values()][0].original).toStrictEqual(run);
  counts(db, 1, 1, 1);
});

it("holds new revisions, changed sources and overlapping new UUIDs without overwriting native history", async () => {
  const db = new Memory();
  await db.service().submit("one", run);
  const saved = structuredClone(db.inventory);
  for (const candidate of [operation(1, "lift", 2), operation(1, "lift", 1, "other"), operation(4, "abc")]) {
    expect(await db.service().submit("two", candidate)).toMatchObject({ kind: "found", receipt: { outcome: held } });
  }
  expect(db.inventory).toStrictEqual(saved);
  expect(db.historyRevision).toBe(1);
  counts(db, 4, 4, 1);
});

it("respects both adjacent endpoints and one millisecond of overlap across classes", async () => {
  for (const kind of ["reservation", "publication"] as const) {
    for (const [startMs, endMs, overlaps] of [
      [1000, 2000, false], [3000, 4000, false], [1000, 2001, true], [2999, 4000, true],
    ] as const) {
      const db = new Memory();
      const existing = { ...garmin, kind, startMs, endMs };
      db.inventory.push(existing);
      const result = await db.service().submit("one", lift);
      expect(result).toMatchObject({ kind: "found", receipt: {
        historyRevision: 1, outcome: overlaps ? held : { accepted: { generation: 7 } },
      } });
      expect(db.inventory[0]).toStrictEqual(existing);
      expect(db.historyRevision).toBe(overlaps ? 0 : 1);
      counts(db, 1, 1, overlaps ? 0 : 1);
    }
  }
});

it("matches the exact Swift held and rejected receipt shapes", async () => {
  const db = new Memory();
  db.inventory.push({ ...garmin, kind: "reservation", endMs: 2001 });
  expect(await db.service().submit("one", lift)).toStrictEqual({ kind: "found", receipt: {
    historyRevision: 1, operationID: "v1.YQ==.aGs=.00000000-0000-0000-0000-000000000002.1",
    outcome: { heldForReview: {} }, ownerID: "a", payloadDigest: "U2S5LlCxlE8z0Q9mKxyQoYoATtjaFDQ3bEHN6Pkgrt4=",
    payloadRevision: 1, policyRevision: 1, workoutID: "00000000-0000-0000-0000-000000000002",
  } });
  expect(await db.service().submit("one", rejected)).toStrictEqual({ kind: "found", receipt: {
    historyRevision: 1, operationID: "v1.YQ==.aGs=.00000000-0000-0000-0000-000000000003.1",
    outcome: { rejected: { reason: "excluded" } }, ownerID: "a",
    payloadDigest: "z6WtlvW+T8KQ9ZG4r9lXVRMVq7sKaM33ZghJ2IKdZE8=",
    payloadRevision: 1, policyRevision: 1, workoutID: "00000000-0000-0000-0000-000000000003",
  } });
  expect(db.historyRevision).toBe(0);
  counts(db, 2, 2, 0);
});

it("preserves the initial hold after reservation removal and never counts it", async () => {
  const db = new Memory();
  db.inventory.push({ ...garmin, kind: "reservation" });
  const result = await db.service().submit("one", run);
  expect(result).toMatchObject({ receipt: { outcome: held, historyRevision: 1 } });
  expect(db.historyRevision).toBe(0);
  db.inventory = [];
  db.version++;
  expect(await db.service().submit("two", run)).toStrictEqual(result);
  expect(db.inventory).toEqual([]);
  counts(db, 1, 1, 0);
});

it("holds a replacement under another source even after the original reservation disappears", async () => {
  const db = new Memory();
  db.inventory.push({ ...garmin, kind: "reservation" });
  await db.service().submit("one", run);
  db.inventory = [];
  db.version++;
  const replacement = operation(1, "lift", 2, "other");
  expect(await db.service().submit("two", replacement)).toMatchObject({ receipt: { outcome: held } });
  expect([...db.decisions.values()].map(row => row.original)).toStrictEqual([run, replacement]);
  expect(db.historyRevision).toBe(0);
  counts(db, 2, 2, 0);
});

it("durably rejects only explicit exclusions and leaves effective history unchanged", async () => {
  const db = new Memory();
  const result = await db.service().submit("one", rejected);
  expect(result).toMatchObject({ kind: "found", receipt: { historyRevision: 1, outcome: { rejected: { reason: "excluded" } } } });
  expect(await db.service().lookup("two", rejected)).toStrictEqual(result);
  expect(await db.service().submit("two", rejected)).toStrictEqual(result);
  expect([...db.decisions.values()][0].original).toStrictEqual(rejected);
  expect(db.historyRevision).toBe(0);
  expect(db.inventory).toEqual([]);
  counts(db, 1, 1, 0);
});

it("fences a reservation inserted into an initially empty range without an inline retry", async () => {
  const db = new Memory();
  const gate = db.pauseNext();
  const pending = db.service().submit("one", run);
  await gate.reached;
  db.inventory.push({ ...garmin, kind: "reservation" });
  db.version++;
  gate.resume();
  expect(await pending).toEqual(unknown);
  counts(db, 1, 0, 0);
  expect(db.historyRevision).toBe(0);
  expect(await db.service().lookup("two", run)).toEqual(absent);
  expect(await db.service().submit("two", run)).toMatchObject({ receipt: { outcome: held } });
  counts(db, 2, 1, 0);
});

it("revalidates the epoch, policy, generation, history and empty range fence at commit", async () => {
  for (const change of [
    (db: Memory) => db.session.epoch = "other", (db: Memory) => db.session.policyRevision++,
    (db: Memory) => db.generation++, (db: Memory) => db.historyRevision++, (db: Memory) => db.version++,
    (db: Memory) => db.complete = false,
  ]) {
    const db = new Memory();
    const gate = db.pauseNext();
    const pending = db.service().submit("one", run);
    await gate.reached;
    change(db);
    gate.resume();
    expect(await pending).toEqual(unknown);
    counts(db, 1, 0, 0);
  }
});

it("leaves no partial writes after an abort and distinguishes absence from unavailable reads", async () => {
  const db = new Memory();
  db.fault = "abort";
  expect(await db.service().submit("one", run)).toEqual(unknown);
  expect(db.historyRevision).toBe(0);
  counts(db, 1, 0, 0);
  db.unavailable = true;
  expect(await db.service().lookup("one", run)).toEqual(unknown);
  db.unavailable = false;
  db.complete = false;
  expect(await db.service().lookup("one", run)).toEqual(unknown);
  db.complete = true;
  expect(await db.service().lookup("one", run)).toEqual(absent);
  db.fault = null;
  await db.service().submit("one", run);
  counts(db, 2, 1, 1);
});

it("recovers lost acknowledgement by one exact read, or later lookup if disconnected", async () => {
  for (const fault of ["lose", "disconnect"] as const) {
    const db = new Memory();
    db.fault = fault;
    const result = await db.service().submit("one", run);
    const found = { kind: "found", receipt: [...db.decisions.values()][0].receipt };
    expect(result).toStrictEqual(fault === "lose" ? found : unknown);
    expect(db.reads).toBe(2);
    db.unavailable = false;
    expect(await db.service().lookup("two", run)).toStrictEqual(found);
    expect(await db.service().submit("two", run)).toStrictEqual(found);
    counts(db, 1, 1, 1);
  }
});

it("refuses corrupt receipts, missing originals and orphaned parents even on lookup", async () => {
  const db = new Memory();
  await db.service().submit("one", run);
  const [key, record] = [...db.decisions][0];
  for (const receipt of [
    { ...record.receipt, historyRevision: 0 }, { ...record.receipt, extra: true },
    { ...record.receipt, outcome: { accepted: { generation: 8 } } },
    { ...record.receipt, outcome: { accepted: { generation: 0 } } },
    { ...record.receipt, outcome: { heldForReview: {} } },
  ]) {
    db.decisions.set(key, { ...record, receipt });
    expect(await db.service().lookup("two", run)).toEqual(unknown);
    expect(await db.service().submit("two", run)).toEqual(unknown);
  }
  db.decisions.set(key, { ...record, original: undefined } as unknown as Decision);
  expect(await db.service().lookup("two", run)).toEqual(unknown);
  counts(db, 1, 1, 1);
  db.decisions.delete(key);
  expect(await db.service().lookup("two", run)).toEqual(unknown);
  expect(await db.service().submit("two", run)).toEqual(unknown);
  expect(db.attempts).toBe(1);
});

it("does not replay a contradictory generation at the same history revision", async () => {
  const db = new Memory();
  await db.service().submit("one", run);
  db.parents.set(run.workoutID, { ...db.parents.get(run.workoutID)!, generation: 8 });
  db.inventory[0] = { ...db.inventory[0], generation: 8 };
  expect(await db.service().lookup("two", run)).toEqual(unknown);
  expect(await db.service().submit("two", run)).toEqual(unknown);
  counts(db, 1, 1, 1);
});

it("replays historical generation seven after newer history without granting generation eight", async () => {
  const db = new Memory();
  const original = await db.service().submit("one", run);
  await db.service().submit("one", lift);
  const parent = db.parents.get(run.workoutID)!;
  db.parents.set(run.workoutID, { ...parent, generation: 8 });
  db.inventory[0] = { ...db.inventory[0], generation: 8 };
  db.historyRevision++;
  db.version++;
  expect(await db.service().lookup("two", run)).toStrictEqual(original);
  expect(await db.service().submit("two", run)).toStrictEqual(original);
  expect(original).toMatchObject({ receipt: { historyRevision: 1, outcome: { accepted: { generation: 7 } } } });
  expect(db.historyRevision).toBe(3);
  expect(db.parents.get(run.workoutID)?.generation).toBe(8);
  counts(db, 2, 2, 2);
});
