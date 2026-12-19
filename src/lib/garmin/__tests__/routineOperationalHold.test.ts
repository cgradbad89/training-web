// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { createRoutineOperationalHold, type RoutineOperationalHoldStore } from "../routineOperationalHold.server";
import { createRoutineManualPersistence, type RoutinePrivateDocuments } from "../routineManualPersistence.server";
import { createRoutineManualAdmission } from "../routineManualAdmission.server";
import { createRoutineManualComposition } from "../routineManualComposition.server";
import type { RoutineRouteCommand } from "@/app/api/garmin/workouts/manual/routeComposition";

const start = Date.UTC(2026, 11, 13, 15);
const reserveBefore = start + 9000;
const validUntil = reserveBefore + 30_000;
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const otherKey = generateKeyPairSync("ed25519").privateKey;
const intent: RoutineRouteCommand = Object.freeze({
  ownerUid: "synthetic-owner", accountLineage: "synthetic-account", epoch: "synthetic-epoch",
  executionTarget: "synthetic-worker", requestId: "30246e30-2310-4320-b9de-5ca1b24b62cc",
  dispatchId: "30b06e30-2310-4320-b9de-5ca1b24b6299", deadline: reserveBefore,
  activityId: "9223372036854775807", workoutStartMs: start - 3600_000,
});
const abortSignal = () => new AbortController().signal;
const alt = (a: Partial<RoutineRouteCommand> = {}) => ({ ...intent, requestId: "cf4875f2-a0c1-4b42-b292-8d4046154f4b",
  dispatchId: "073f8c32-b919-411c-beed-466477750f80", ...a });
type Row = Parameters<RoutineOperationalHoldStore["compareAndSet"]>[2];
type Pending = Extract<Row, { state: "pending" }>;
const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const pendingDigest = (r: Pending) => digest("training-web/routine-pending-hold/v1", r.ownerUid, r.sequence,
  r.accountLineage, r.epoch, r.commandKey, r.claimKey, r.dispatchId, r.executionTarget, r.workoutStartMs, r.issuedAt, r.reserveBefore, r.validUntil);

function fixture() {
  let clock = start;
  let row: Row | undefined = { state: "ready", ownerUid: intent.ownerUid, sequence: 0 };
  let revision = 1;
  let casCalls = 0, workerDispatches = 0, reserves = 0;
  let mode: "normal" | "lost-ack" | "late-ack" | "ack-delay" | "race" = "normal";
  let lostReserve = false;
  const writes = new Map<string, { value: object; version: string; name: string }>();
  const store: RoutineOperationalHoldStore = {
    async read(uid) {
      expect(uid).toBe(intent.ownerUid);
      return row ? { value: structuredClone(row), revision: String(revision) } : null;
    },
    async compareAndSet(uid, expected, next, deadline, signal) {
      expect(uid).toBe(intent.ownerUid);
      expect(clock).toBeLessThan(deadline);
      expect(signal.aborted).toBe(false);
      casCalls++;
      if (expected !== String(revision)) return false;
      if (mode === "race") { revision++; return false; }
      row = structuredClone(next);
      revision++;
      if (mode === "lost-ack") throw Error("synthetic lost hold acknowledgement");
      if (mode === "late-ack") clock = deadline;
      if (mode === "ack-delay") clock += 1000;
      return true;
    },
  };
  const run = (pins: Partial<RoutineRouteCommand> = {}) => createRoutineOperationalHold({ ...intent, ...pins, independentKey: publicKey,
    store, now: () => clock });
  function composition(hold: ReturnType<typeof run>) {
    const documents: RoutinePrivateDocuments = {
      async runOnce(options, evaluator) {
        if (options.mode === "reserve") reserves++;
        return evaluator({
          get: async name => name.endsWith("/authority/operationalGuard") && row
            ? { name, value: structuredClone(row), version: String(revision) } : writes.get(name) ?? null,
          async finish(changes) {
            if (lostReserve) throw Error("no visible reservation, outcome unknown");
            for (const change of changes) writes.set(change.name, { name: change.name, version: "synthetic", value: change.value });
          },
        });
      },
    };
    const native = createRoutineManualPersistence({ ownerUid: intent.ownerUid, epoch: intent.epoch, documents, now: () => clock,
      verifyOperationalGuard: hold.verifyOperationalGuard });
    const composed = createRoutineManualComposition({ policy: { ownerUid: intent.ownerUid, accountLineage: intent.accountLineage, epoch: intent.epoch,
      opensAt: start - 1000, endsAt: start + 86_400_000 },
      store: hold.bindAdmissionStore(native), executionTarget: intent.executionTarget, now: () => clock,
      dispatchOnce: async () => { workerDispatches++; },
      verifyAcceptance: async pin => ({ state: "accepted", executionTarget: intent.executionTarget, epoch: pin.ticket.epoch,
        commandKey: pin.ticket.commandKey, claimKey: pin.ticket.claimKey, fence: pin.ticket.fence, acceptedAt: clock }),
    });
    return { dispatch: (cmd: RoutineRouteCommand, signal: AbortSignal) => composed(cmd, signal), native, writeCount: () => writes.size };
  }
  function proof({ key = privateKey, stamp = clock, expires = clock + 10_000, overrideDigest, disposition = "reconciled-and-stopped" }:
    { key?: typeof privateKey; stamp?: number; expires?: number; overrideDigest?: string; disposition?: string } = {}) {
    if (row?.state !== "pending") throw Error("missing synthetic hold");
    const body = Buffer.from(JSON.stringify(["training-web/routine-hold-reconciliation/v1", row.ownerUid,
      overrideDigest ?? pendingDigest(row), disposition, "1".repeat(64), stamp, expires]));
    return body.toString("base64url") + "." + sign(null, body, key).toString("base64url");
  }
  return { run, composition, proof, counts: () => [casCalls, reserves, workerDispatches], row: () => row,
    time: (next: number) => { clock = next; }, mode: (next: typeof mode) => { mode = next; },
    loseReservation: () => { lostReserve = true; }, clearRow: () => { row = undefined; } };
}

it("first durably sets PENDING, rejects bypass, and grants only one exact reservation plus current-fence proof", async () => {
  const f = fixture(), hold = f.run();
  expect(await f.composition(hold).dispatch(intent, abortSignal())).toEqual({ status: "review" });
  expect(f.counts()).toEqual([0, 0, 0]);
  const c = f.composition(hold);
  f.mode("ack-delay");
  expect(await hold.runForExactIntent(intent, validUntil, abortSignal(), async signal => {
    expect(f.row()?.state).toBe("pending");
    // Raw persistence cannot use the guard outside the bound physical phase.
    expect(hold.verifyOperationalGuard(f.row(), { uid: intent.ownerUid, epoch: intent.epoch, purpose: "reserve" })).toBeUndefined();
    const result = await c.dispatch(intent, signal);
    expect(await c.dispatch(intent, signal)).toEqual({ status: "review" });
    return result;
  })).toEqual({ status: "completed" });
  expect(c.writeCount()).toBe(5);
  expect(f.counts()).toEqual([1, 1, 1]);
  expect(await f.composition(f.run()).dispatch(intent, abortSignal())).toEqual({ status: "review" });
});

it("blocks on startup row absence, on a lost hold acknowledgement, and after a late acknowledgement", async () => {
  const missing = fixture(); missing.clearRow();
  await expect(missing.run().runForExactIntent(intent, validUntil, abortSignal(), async () => {})).rejects.toThrow("unavailable");
  expect(missing.counts()).toEqual([0, 0, 0]);
  for (const mode of ["lost-ack", "late-ack"] as const) {
    const f = fixture(); f.mode(mode);
    await expect(f.run().runForExactIntent(intent, validUntil, abortSignal(), async () => { throw Error("wrong dispatch"); }))
      .rejects.toThrow();
    expect(f.row()?.state).toBe("pending");
    await expect(f.run().runForExactIntent(alt({ deadline: validUntil }), validUntil, abortSignal(), async () => {}))
      .rejects.toThrow("unavailable");
    expect(f.counts()).toEqual([1, 0, 0]);
  }
});

it("holds after an uncertain reservation with no visible receipt, even across shutdown, accounts and epochs", async () => {
  const f = fixture(), hold = f.run(), c = f.composition(hold);
  f.loseReservation();
  expect(await hold.runForExactIntent(intent, validUntil, abortSignal(), sig => c.dispatch(intent, sig))).toEqual({ status: "review" });
  expect(c.writeCount()).toBe(0);
  f.time(validUntil + 2000);
  for (const pin of [{}, { epoch: "new-epoch" }, { accountLineage: "other-account" }]) {
    await expect(f.run(pin).runForExactIntent(alt({ ...pin, deadline: validUntil + 9000 }), validUntil + 10_000,
      abortSignal(), async () => {})).rejects.toThrow("unavailable");
  }
  expect(f.counts()).toEqual([1, 1, 0]);
});

it("requires positive independently signed evidence for this exact stopped hold, and preserves CAS/replay fencing", async () => {
  const f = fixture(), hold = f.run();
  await hold.runForExactIntent(intent, validUntil, abortSignal(), async () => {});
  expect(await hold.reconcile(f.proof(), abortSignal())).toBe(false); // still inside old validity
  f.time(validUntil + 1000);
  for (const bad of [{ key: otherKey }, { overrideDigest: "0".repeat(64) }, { disposition: "receipt-absent" },
    { stamp: validUntil - 1 }, { expires: validUntil }]) expect(await hold.reconcile(f.proof(bad), abortSignal())).toBe(false);
  const proof = f.proof();
  f.mode("race");
  expect(await hold.reconcile(proof, abortSignal())).toBe(false);
  expect(f.row()?.state).toBe("pending");
  f.mode("normal");
  expect(await f.run({ epoch: "later-epoch" }).reconcile(proof, abortSignal())).toBe(true);
  expect(f.row()).toMatchObject({ state: "reconciled", sequence: 1 });
  expect(await hold.reconcile(proof, abortSignal())).toBe(false);
  await expect(hold.runForExactIntent({ ...intent, deadline: validUntil + 9000 }, validUntil + 15_000, abortSignal(), async () => {}))
    .rejects.toThrow("unavailable");
  await hold.runForExactIntent(alt({ deadline: validUntil + 9000 }), validUntil + 15_000, abortSignal(), async () => {});
  expect(f.row()).toMatchObject({ state: "pending", sequence: 2 });
  expect(await hold.reconcile(proof, abortSignal())).toBe(false);
});

it("allows only the winner of concurrent initial CAS attempts to receive a reserve context", async () => {
  const f = fixture();
  const admitted: string[] = [];
  const go = (cmd: RoutineRouteCommand) => f.run().runForExactIntent(cmd, validUntil, abortSignal(), async () => {
    admitted.push(cmd.requestId);
  });
  const result = await Promise.allSettled([go(intent), go(alt())]);
  expect(result.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(admitted).toHaveLength(1);
  expect(f.row()).toMatchObject({ state: "pending", sequence: 1 });
});

it("rejects a physical reservation for a different command/claim inside an allowed scope", async () => {
  const f = fixture(), hold = f.run(), c = f.composition(hold);
  const result = await hold.runForExactIntent(intent, validUntil, abortSignal(),
    async signal => {
      const wrong = await c.dispatch(alt({ activityId: "123456789" }), signal);
      const subsequent = await c.dispatch(intent, signal);
      return [wrong, subsequent];
    });
  expect(result).toEqual([{ status: "review" }, { status: "review" }]);
  expect(c.writeCount()).toBe(0);
  expect(f.counts()).toEqual([1, 1, 0]);
});

it("invalidates scoped authority when its caller cancels or the scoped operation ends", async () => {
  const f = fixture(), hold = f.run(), c = f.composition(hold);
  const abort = new AbortController();
  let leaked: AbortSignal | undefined;
  await hold.runForExactIntent(intent, validUntil, abort.signal, async signal => {
    leaked = signal;
    abort.abort();
    expect(await c.dispatch(intent, signal)).toEqual({ status: "denied" });
  });
  expect(leaked?.aborted).toBe(true);
  expect(await f.composition(hold).dispatch(intent, abortSignal())).toEqual({ status: "review" });
  expect(f.row()?.state).toBe("pending");
  expect(f.counts()).toEqual([1, 0, 0]);
});

it("rejects coercible pins, UUID objects, numerical IDs and getter-backed inputs before storage", async () => {
  const f = fixture(), hold = f.run();
  const neverCoerce = () => { throw Error("coercion attempted"); };
  const deceptive = { toString: neverCoerce };
  expect(() => f.run({ ownerUid: deceptive as unknown as string })).toThrow("unavailable");
  const raw = [
    { ...intent, requestId: deceptive },
    { ...intent, dispatchId: deceptive },
    { ...intent, activityId: 12345 },
    { ...intent, get activityId() { return neverCoerce(); } },
  ];
  for (const wrong of raw) await expect(hold.runForExactIntent(wrong as unknown as RoutineRouteCommand, validUntil,
    abortSignal(), async () => { throw Error("unexpected reservation"); })).rejects.toThrow("unavailable");
  expect(f.row()?.state).toBe("ready");
  expect(f.counts()).toEqual([0, 0, 0]);
});

it.each([{ dispatchId: "073f8c32-b919-411c-beed-466477750f80" }, { workoutStartMs: intent.workoutStartMs + 1 }])(
  "rejects altered exact intent at the physical admit boundary (%j) without creating any reservation",
  async change => {
    const f = fixture(), hold = f.run(), c = f.composition(hold);
    expect(await hold.runForExactIntent(intent, validUntil, abortSignal(), sig => c.dispatch({ ...intent, ...change }, sig)))
      .toEqual({ status: "review" });
    expect(c.writeCount()).toBe(0);
    expect(f.counts()).toEqual([1, 1, 0]);
  },
);

it("rejects a forged current-fence read for the same keys but other dispatch or start", async () => {
  const f = fixture(), hold = f.run(), c = f.composition(hold);
  const bound = hold.bindAdmissionStore(c.native);
  const admission = createRoutineManualAdmission({
    policy: { ownerUid: intent.ownerUid, accountLineage: intent.accountLineage, epoch: intent.epoch,
      opensAt: start - 1000, endsAt: start + 86_400_000 }, now: () => start, store: bound,
  });
  const request = { ownerUid: intent.ownerUid, requestId: intent.requestId, dispatchId: intent.dispatchId,
    activityId: intent.activityId, workoutStartMs: intent.workoutStartMs };
  await hold.runForExactIntent({ ...intent, deadline: start + 30_000 }, start + 30_000, abortSignal(), async signal => {
    const reserved = await admission.admit(request, signal);
    if (reserved.status !== "admitted") throw Error(reserved.status);
    expect(await bound.readCurrent({ ...reserved.ticket, dispatchId: alt().dispatchId }, signal)).toBe(false);
    expect(await bound.readCurrent({ ...reserved.ticket, workoutStartMs: intent.workoutStartMs + 1 }, signal)).toBe(false);
    expect(await admission.claimDispatch(reserved.ticket, signal)).toBe(true);
  });
  expect(f.counts()).toEqual([1, 1, 0]);
});
