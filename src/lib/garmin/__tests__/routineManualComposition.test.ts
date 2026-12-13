// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import { createRoutineManualRoute, type RoutineRouteCommand } from "@/app/api/garmin/workouts/manual/routeComposition";
import { createRoutineManualComposition, type RoutinePublicationWitness } from "../routineManualComposition.server";
import type { RoutineManualAdmissionStore, RoutineManualAdmissionTx, RoutineManualTicket } from "../routineManualAdmission.server";

const at = Date.parse("2027-03-14T04:59:55.000Z");
const origin = "https://training.fixture.test";
const target = "synthetic-worker";
const ref = "opaque_reference_used_only_in_fixture";
const signedDeadline = at + 10_000;
const requestId = "30246e30-2310-4320-b9de-5ca1b24b62cc";
const dispatchId = "30b06e30-2310-4320-b9de-5ca1b24b6299";
const policy = { ownerUid: "fixture-owner", accountLineage: "fixture-lineage", epoch: "fixture-epoch",
  opensAt: at - 1000, endsAt: at + 120_000 };
const selected: RoutineRouteCommand = { ownerUid: policy.ownerUid, accountLineage: policy.accountLineage,
  epoch: policy.epoch, deadline: signedDeadline, executionTarget: target, requestId, dispatchId,
  activityId: "9223372036854775807", workoutStartMs: at - 86_400_000 };
const keys = generateKeyPairSync("ed25519");
const url = origin + "/api/garmin/workouts/manual";
function browserRequest() {
  return new Request(url, { method: "POST", headers: { origin, "content-type": "application/json", authorization: "Bearer fixture" },
    body: JSON.stringify({ selectionRef: ref }) });
}
function sealed(command = selected) {
  const raw = Buffer.from(JSON.stringify(["training-web/routine-manual-selection/v1", ref, command.ownerUid, command.accountLineage,
    command.epoch, command.activityId, command.workoutStartMs, command.requestId, command.dispatchId, command.executionTarget,
    policy.opensAt, command.deadline, at - 100]));
  return raw.toString("base64url") + "." + sign(null, raw, keys.privateKey).toString("base64url");
}

function fixture() {
  let time = at;
  let lost = false;
  let reservations = 0;
  let reads = 0;
  let acceptanceReads = 0;
  let effectiveDeadline: number | undefined;
  let wrongProof = false;
  let afterReserve: number | undefined;
  let beforeReserve: number | undefined;
  let atLastRead: number | undefined;
  let beforeCommit: number | undefined;
  let physicalCutoff: number | undefined;
  let staged = 0;
  let afterDispatch: number | undefined;
  let ticket: RoutineManualTicket | undefined;
  let counts: Parameters<RoutineManualAdmissionTx["admit"]>[1] | undefined;
  let day: number | undefined;
  let reserveSignal: AbortSignal | undefined;
  const durable: RoutineManualAdmissionStore = {
    async transactionOnce(run, signal, commitBefore) {
      reserveSignal = signal;
      physicalCutoff = commitBefore;
      let write: Parameters<RoutineManualAdmissionTx["admit"]> | undefined;
      if (beforeReserve !== undefined) time = beforeReserve;
      const result = run({
        epoch: key => ticket?.epochKey === key ? counts : undefined,
        day: key => {
          if (atLastRead !== undefined) time = atLastRead;
          return ticket?.dayKey === key ? day : undefined;
        },
        slot: key => ticket?.ownerKey === key ? { active: ticket!.commandKey, fence: ticket!.fence } : undefined,
        command: key => ticket?.commandKey === key ? ticket : undefined,
        claim: key => ticket?.claimKey === key ? ticket : undefined,
        admit(...args) {
          expect(signal.aborted).toBe(false);
          staged++;
          write = args;
        },
      });
      if (beforeCommit !== undefined) time = beforeCommit;
      if (write) {
        // Model the physical immediate-before-dispatch fence, not a check after a commit.
        if (signal.aborted || time >= commitBefore) throw Error("synthetic physical commit fence");
        reservations++;
        [ticket, counts, day] = write;
      }
      if (afterReserve !== undefined) time = afterReserve;
      if (lost) throw Error("synthetic commit acknowledgment lost");
      return result;
    },
    async readCurrent(expected, signal) {
      expect(signal.aborted).toBe(false);
      reads++;
      return ticket === expected;
    },
  };
  let calls = 0;
  const composition = (executionTarget = target) => createRoutineManualComposition({ policy, executionTarget, store: durable, now: () => time,
    dispatchOnce: async (pin, signal) => {
      expect(signal.aborted).toBe(false);
      expect(pin.ticket).toBe(ticket);
      calls++;
      effectiveDeadline = pin.deadline;
      if (afterDispatch !== undefined) time = afterDispatch;
    },
    async verifyAcceptance(pin): Promise<RoutinePublicationWitness> {
      acceptanceReads++;
      const { ticket } = pin;
      return { state: "accepted", executionTarget, commandKey: ticket.commandKey,
        claimKey: ticket.claimKey, fence: ticket.fence + (wrongProof ? 1 : 0), epoch: ticket.epoch, acceptedAt: time };
    },
  });
  const route = (command = selected) => createRoutineManualRoute({ origin, ...policy, epochOpensAt: policy.opensAt, epochEndsAt: policy.endsAt,
    executionTarget: target, authorityKey: keys.publicKey, now: () => time,
    owner: async () => ({ ok: true, uid: policy.ownerUid }), resolveSelection: async () => sealed(command), dispatch: composition() });
  return { route, composition, counters: () => [reservations, reads, calls, acceptanceReads],
    lost: (value: boolean) => { lost = value; }, wrong: () => { wrongProof = true; },
    slowReserve: (value: number) => { beforeReserve = value; },
    delayReserve: (value: number) => { afterReserve = value; }, delayDispatch: (value: number) => { afterDispatch = value; },
    deadline: () => effectiveDeadline, signal: () => reserveSignal,
    atLastRead: (value: number) => { atLastRead = value; },
    beforeCommit: (value: number) => { beforeCommit = value; },
    physical: () => [staged, physicalCutoff] };
}

it("runs exact signed browser route through durable reservation, one fence and independent durable acceptance", async () => {
  const f = fixture();
  const route = f.route();
  expect(await (await route(browserRequest())).json()).toEqual({ status: "completed" });
  expect(f.deadline()).toBe(at + 5000); // Eastern midnight is earlier than the signed limit.
  expect(await (await route(browserRequest())).json()).toEqual({ status: "review" });
  expect(f.counters()).toEqual([1, 1, 1, 1]);
  const shorter = fixture();
  expect(await (await shorter.route({ ...selected, deadline: at + 1000 })(browserRequest())).json()).toEqual({ status: "completed" });
  expect(shorter.deadline()).toBe(at + 1000);
});

it("preserves a lost reservation and prevents worker calls on replay even after reconstructing the route", async () => {
  const f = fixture();
  f.lost(true);
  expect(await (await f.route()(browserRequest())).json()).toEqual({ status: "review" });
  f.lost(false);
  expect(await (await f.route()(browserRequest())).json()).toEqual({ status: "review" });
  expect(f.counters()).toEqual([1, 0, 0, 0]);
  expect(f.signal()).toBeInstanceOf(AbortSignal);
});

it("rejects target and epoch tampering before reservation and never dispatches across signed deadline", async () => {
  const f = fixture();
  expect(await (await f.route({ ...selected, executionTarget: "other" })(browserRequest())).json()).toEqual({ status: "review" });
  expect(await f.composition()({ ...selected, epoch: "other" }, new AbortController().signal)).toEqual({ status: "denied" });
  expect(f.counters()).toEqual([0, 0, 0, 0]);
  f.delayReserve(at + 1000);
  expect(await (await f.route({ ...selected, deadline: at + 1000 })(browserRequest())).json()).not.toEqual({ status: "completed" });
  expect(f.counters()).toEqual([1, 0, 0, 0]);
  const delayedStore = fixture();
  delayedStore.slowReserve(at + 1000);
  expect(await (await delayedStore.route({ ...selected, deadline: at + 1000 })(browserRequest())).json())
    .not.toEqual({ status: "completed" });
  expect(delayedStore.counters()).toEqual([0, 0, 0, 0]);
});

it("does not mark worker return without an exact durable witness, or a late worker, completed", async () => {
  const f = fixture();
  f.wrong();
  expect(await (await f.route()(browserRequest())).json()).toEqual({ status: "pending" });
  expect(f.counters()).toEqual([1, 1, 1, 1]);
  const late = fixture();
  late.delayDispatch(at + 5000);
  expect(await (await late.route()(browserRequest())).json()).toEqual({ status: "pending" });
  expect(late.counters()).toEqual([1, 1, 1, 0]);
});

it("stages and dispatches nothing if the last read crosses either absolute cutoff", async () => {
  for (const deadline of [at + 5000, at + 1000]) {
    const f = fixture();
    f.atLastRead(deadline);
    expect(await (await f.route({ ...selected, deadline })(browserRequest())).json()).not.toEqual({ status: "completed" });
    expect(f.counters()).toEqual([0, 0, 0, 0]);
    expect(f.physical()).toEqual([0, deadline]);
  }
});

it("forwards the tighter cutoff and suppresses an actual write when the clock crosses after staging", async () => {
  for (const [deadline, cutoff] of [[signedDeadline, at + 5000], [at + 1000, at + 1000]]) {
    const f = fixture();
    f.beforeCommit(cutoff);
    expect(await (await f.route({ ...selected, deadline })(browserRequest())).json()).not.toEqual({ status: "completed" });
    expect(f.counters()).toEqual([0, 0, 0, 0]);
    expect(f.physical()).toEqual([1, cutoff]);
  }
});
