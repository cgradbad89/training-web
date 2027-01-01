// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { digest } from "@/lib/garmin/routineContracts.server";
import { durableReceipts, type ReceiptPort, type ReceiptScope } from "./receiptStore";
import type { Slot, Outcome } from "./executionReceipts";

const service: ReceiptScope = { mode: "isolated-emulator", service: "d27-worker",
  ownerDigest: digest("synthetic owner"), sourceDigest: digest("synthetic account and revision") };
const race: ReceiptScope = { ...service, service: "half-marathon-capture" };
const rev = "1".repeat(40), instance = digest("synthetic attempt");
const when = Date.parse("2027-01-03T14:07:00Z");
const day = 86400000;
const slot: Slot = { job: "d27", attempt: 1, scheduledAt: when };
const checkpoint: Slot = { job: "half-marathon", attempt: 1, scheduledAt: Date.parse("2027-01-03T17:00:00Z") };
const tick = (n: number) => vi.setSystemTime(Date.now() + n);
const time = () => new Date(Date.now()).toISOString();

function fixture() {
  const db = new Map<string,string>();
  const load = vi.fn<ReceiptPort["load"]>(async key => db.get(key) ?? null);
  const exchange = vi.fn<ReceiptPort["exchange"]>(async (key, expected, next) => {
    if ((db.get(key) ?? null) !== expected) return false;
    db.set(key, next);
    return true;
  });
  const open = (scope = service) => durableReceipts(scope, { load, exchange })!;
  return { db, load, exchange, open };
}

function result(): Extract<Outcome, { result: unknown }> {
  return { job: "d27", result: { ranAt: time(), status: "imported", importedActivityIds: ["1234567"],
    issues: [{ id: "8910", state: "skipped", startMs: when, reason: "already_imported" }] },
    verifiedImports: ["1234567"], workoutCheckpoint: true, daily: "verified", daysStored: 1 };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(when);
});
afterEach(() => { vi.useRealTimers(); });

describe("bounded restartable execution evidence", () => {
  it("has no default or operational registration and refuses malformed identity", async () => {
    const { load, exchange, open } = fixture();
    expect(durableReceipts()).toBeNull();
    for (const change of [{ mode: "enabled" }, { ownerDigest: "secret" }, { sourceDigest: null }, { service: "other" }])
      expect(durableReceipts({ ...service, ...change } as ReceiptScope, { load, exchange })).toBeNull();
    for (const input of [{ ...slot, attempt: 5 }, { ...slot, job: "half-marathon" }, { ...slot, scheduledAt: when - 1 },
      { ...slot, raw: "payload" }])
      expect(await open().start(input as Slot, rev, instance)).toBe("unconfirmed");
    expect(await open().start(slot, "other", instance)).toBe("unconfirmed");
    expect(await open().start(slot, rev, "unknown")).toBe("unconfirmed");
    expect(load).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
  });

  it("recovers a missing, running and terminal receipt across fresh instances, independently of ACK", async () => {
    const { db, open, exchange } = fixture();
    expect(await open().delivery(slot, "acknowledged")).toBe("recorded");
    expect(await open().read(slot)).toMatchObject({ status: "missing", delivery: "acknowledged", lastSuccessAt: null });
    tick(500);
    expect(await open().start(slot, rev, instance)).toBe("recorded");
    expect(await open().read(slot)).toMatchObject({ status: "running", revision: rev });
    expect(await open().start(slot, rev, instance)).toBe("unconfirmed");
    tick(3000);
    expect(await open().finish(slot, rev, digest("other"), result(), 200)).toBe("unconfirmed");
    expect(await open().finish(slot, "2".repeat(40), instance, result(), 200)).toBe("unconfirmed");
    expect(await open().finish(slot, rev, instance, result(), 200)).toBe("recorded");
    expect(await open().finish(slot, rev, instance, result(), 200)).toBe("unconfirmed");
    expect(await open().delivery(slot, "rejected")).toBe("unconfirmed");
    const evidence = await open().read(slot);
    expect(evidence).toMatchObject({ ...slot, service: "d27-worker", status: "succeeded", reason: "verified",
      totals: { processed: 3, skipped: 1, updated: 2 }, counts: { imported: 1, published: 1, daysStored: 1 },
      startedAt: when + 500, endedAt: Date.now(), durationMs: 3000, lastSuccessAt: Date.now() });
    expect(exchange).toHaveBeenCalledTimes(3);
    expect([...db.values()].join("")).not.toMatch(/1234567|8910|synthetic owner|synthetic account|importedActivityIds/);
    expect(JSON.stringify(evidence)).not.toContain(instance);
    for (const key of ["ownerDigest","sourceDigest"]) {
      expect(await open({ ...service, [key]: digest("new") }).read(slot)).toMatchObject({ status: "missing", lastSuccessAt: null });
    }
  });

  it("distinguishes a contention loss and an unknown write from failure of the underlying job", async () => {
    const { open, load, exchange, db } = fixture();
    const calls = await Promise.all([open().start(slot, rev, instance), open().start(slot, rev, digest("race"))]);
    expect(calls).toEqual(["recorded","conflict"]);
    exchange.mockImplementationOnce(async (k, _expected, next) => { db.set(k, next); throw Error("lost"); });
    expect(await open().finish(slot, rev, instance, result(), 200)).toBe("unconfirmed");
    expect(await open().read(slot)).toMatchObject({ status: "succeeded" });
    load.mockRejectedValueOnce(Error("private"));
    expect(await open().read(slot)).toBeNull();
    expect(exchange).toHaveBeenCalledTimes(3);
    expect(load).toHaveBeenCalledTimes(5);
  });

  it.each(["malformed","checksum","oversize","cross-job","unknown","false-success","clock"] as const)(
    "fails closed without replacing %s storage", async fault => {
      const { open, db, exchange } = fixture();
      await open().start(slot, rev, instance);
      await open().finish(slot, rev, instance, { ...result(), verifiedImports: [] }, 200);
      const [[k,v]] = db;
      const row = JSON.parse(v), data = row.book.rows[0];
      if (fault === "unknown") data.end.reason = "sensitive private error";
      if (fault === "cross-job") row.book.key = digest("other");
      if (fault === "false-success") { data.end.status = "succeeded"; data.end.reason = "verified"; }
      if (fault === "clock") tick(-1);
      row.checksum = fault === "checksum" ? "x" : digest(row.book);
      db.set(k, fault === "malformed" ? "{" : fault === "oversize" ? " ".repeat(65537) : JSON.stringify(row));
      expect(await open().read(slot)).toBeNull();
      expect(await open().delivery(slot, "acknowledged")).toBe("unconfirmed");
      expect(exchange).toHaveBeenCalledTimes(2);
    });

  it("separates retry, partial, interrupted, duplicate delivery and terminal HTTP 200", async () => {
    const { open } = fixture();
    for (let attempt = 1; attempt <= 4; attempt++) {
      const task = { ...slot, attempt }, id = digest(attempt);
      expect(await open().start(task, rev, id)).toBe("recorded");
      const r = result();
      r.verifiedImports = [];
      if (attempt === 4) { r.daily = "failed"; r.daysStored = 0; }
      if (attempt === 2) {
        tick(120000);
        expect(await open().read(task)).toMatchObject({ status: "unfinished", totals: null });
      }
      expect(await open().finish(task, rev, id, r, attempt === 4 ? 200 : 503)).toBe("recorded");
      expect(await open().read(task)).toMatchObject({ lastSuccessAt: null,
        status: attempt === 2 ? "interrupted" : attempt === 4 ? "failed" : "partial" });
      expect(await open().start({ ...task, attempt: attempt + 1 }, rev, digest(attempt + 1))).toBe("unconfirmed");
      tick(600000);
    }
  });

  it("bounds retention across restarts and can explicitly expire an idle cell without a job", async () => {
    const { open, db, exchange } = fixture();
    for (let i = 0; i < 10; i++) {
      const target = { ...slot, scheduledAt: Date.now() };
      const id = digest(i);
      expect(await open().start(target, rev, id)).toBe("recorded");
      expect(await open().finish(target, rev, id, result(), 200)).toBe("recorded");
      tick(day);
    }
    const rows = () => JSON.parse([...db.values()][0]).book.rows;
    expect(rows()).toHaveLength(7);
    expect(await open().read(slot)).toBeNull();
    tick(7 * day);
    expect(await open().read({ ...slot, scheduledAt: Date.now() })).toMatchObject({ lastSuccessAt: null });
    expect(exchange).toHaveBeenCalledTimes(20);
    expect(await open().expire()).toBe("recorded");
    expect(rows()).toHaveLength(0);
  });

  it.each(["no-eligible","duplicate","partial","succeeded","interrupted"] as const)(
    "keeps %s capture evidence distinct through reopen", async status => {
      vi.setSystemTime(checkpoint.scheduledAt);
      const { open } = fixture();
      const start = await open(race).start(checkpoint, rev, instance);
      expect(start).toBe("recorded");
      tick(5000);
      const capture: Outcome = status === "interrupted" ? { job: "half-marathon", interrupted: true } : {
        job: "half-marathon", checkpoints: [{ status: status === "duplicate" ? "duplicate" :
          status === "no-eligible" ? "idle" : "abstained", attempts: 2, createdAt: time(), generation: "123" }],
        validation: status === "partial" ? { status: "incomplete", generation: "124" } : { status: "idle" },
      };
      expect(await open(race).finish(checkpoint, rev, instance, capture, 200)).toBe("recorded");
      expect(await open(race).delivery(checkpoint, "acknowledged")).toBe("recorded");
      expect(await open(race).read(checkpoint)).toMatchObject({ status, durationMs: 5000, responseCode: 200,
        delivery: "acknowledged", lastSuccessAt: status === "succeeded" ? Date.now() : null });
      expect(await open(race).read(slot)).toBeNull();
      expect(await open().read(slot)).toMatchObject({ status: "missing" });
    });
});
