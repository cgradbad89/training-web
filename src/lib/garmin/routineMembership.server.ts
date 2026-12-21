import { createPublicKey, type KeyObject } from "node:crypto";
import type { OwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { check, digest, requireR1, type Attempt, type Context, type Ledger } from "./routineContracts.server";
import { coverageIssuer } from "./routineCoverage.server";
import { verifySeal } from "./routineIssuer.server";
import type { Keys } from "./routineDeployment.server";
import type { RoutineDispatchPin } from "./routineManualComposition.server";
import { visible } from "./routineVisibility.server";

type View = Awaited<ReturnType<OwnerInventory["view"]>>;
type Slot = View["rows"][number];
const receipt = (row: Slot) => digest(["owner-reservation/v1", row.ownerID, row.key, row.binding,
  row.workoutID, row.generation, row.startMs, row.reservedThrough]);
const binding = (a: Attempt) => digest([a.ticket, a.workoutId, a.reservationRevision]);
const proof = (a: Attempt) => digest([a.ticket, a.publication, a.revision, a.completionRevision, a.receipt]);

export function routineMembership(c: Context, inventory: OwnerInventory, keys: Keys, coverageKey: KeyObject) {
  const { ownerUid, epoch } = c.policy;
  requireR1(inventory.session.ownerID === ownerUid && inventory.session.epoch === epoch &&
    createPublicKey(coverageKey).equals(keys.coverage));

  function match(view: View, a: Attempt) {
    const row = view.rows.find(r => r.key === a.ticket.commandKey);
    requireR1(!view.conflicts.length && row && row.ownerID === ownerUid && row.workoutID === a.workoutId &&
      row.binding === binding(a) && row.startMs === a.ticket.workoutStartMs && a.ticket.epoch === epoch);
    return row;
  }
  // The conservative receipt is included in both signed coverage envelopes.
  // Its revision stays stable when an unrelated parent is admitted.
  async function cover(pin: RoutineDispatchPin, end: number, signal: AbortSignal, initial = false) {
    const s = await c.store.read();
    check(c,s,signal,pin.deadline);
    const a = s.commands[pin.ticket.commandKey], q = s.searches[a.ref];
    requireR1(s.active === pin.ticket.commandKey && a.reservationRevision && digest(a.ticket) === digest(pin.ticket));
    const max = Math.min(q.through,pin.ticket.workoutStartMs + 21600000);
    if (initial) {
      requireR1(!a.dispatched && end === max);
      await inventory.reserve({ workoutID: a.workoutId, activity: "running", startMs: pin.ticket.workoutStartMs,
        endMs: max, key: pin.ticket.commandKey, binding: binding(a) },
        () => !signal.aborted && c.enabled() && c.now() < pin.deadline);
    }
    const view = await inventory.view();
    const slot = match(view,a);
    requireR1(slot.kind === "reservation" && slot.endMs === max && end <= max &&
      (initial || a.dispatched?.payload.evidence.payload.fenceRevision === receipt(slot)));
    return coverageIssuer(c, coverageKey, async () => ({
      partition: digest([ownerUid,epoch]), snapshot: String(view.version), fenceRevision: receipt(slot),
      retirementDigest: digest(inventory.session), committedThrough: q.through, reconciledThrough: q.through,
      complete: true,
      // The private interval index supplies the direct partition.
      rows: view.rows.filter(r => r.kind === "native" || (r.kind === "reservation" && r !== slot))
        .map(r => ({ id: r.workoutID, start: r.startMs, end: Math.max(r.endMs,r.protectedEndMs ?? 0) })),
    }))(pin,end,signal);
  }
  function settled(s: Ledger, view: View, key: string) {
    const a = visible(s,key,c,keys.witness), slot = match(view,a);
    const cmd = verifySeal(a.dispatched!, "dispatch",keys.dispatch);
    const before = verifySeal(cmd.evidence,"coverage",keys.coverage);
    const exact = verifySeal(a.exact!,"coverage",keys.coverage);
    requireR1(digest(cmd.admission.ticket) === digest(a.ticket) && cmd.deploymentHash === c.policy.deploymentHash &&
      before.fenceRevision === receipt(slot) && exact.fenceRevision === receipt(slot) &&
      before.throughMs === slot.reservedThrough && exact.fromMs === slot.startMs &&
      exact.throughMs === a.publication!.endMs && a.publication!.startMs === slot.startMs);
    return { a, slot };
  }
  function validate(s: Ledger, view: View) {
    requireR1(s.intervals && !s.barrier && !s.held && !view.conflicts.length);
    const rows = s.intervals.filter(r => !r.removed && !s.unsettled?.has(r.key));
    requireR1(rows.length === view.rows.filter(r => r.kind === "publication").length);
    for (const row of rows) {
      const { a, slot } = settled(s,view,row.key);
      requireR1(slot.kind === "publication" && slot.settlement === proof(a) &&
        slot.startMs === row.start && slot.endMs === row.end && slot.workoutID === row.id);
    }
  }
  return {
    inventory,
    initial: (pin: RoutineDispatchPin,end: number,signal: AbortSignal) => cover(pin,end,signal,true),
    exact: (pin: RoutineDispatchPin,end: number,signal: AbortSignal) => cover(pin,end,signal),
    async reserved(a: Attempt) {
      const row = match(await inventory.view(),a);
      requireR1(row.kind === "reservation" && a.dispatched?.payload.evidence.payload.fenceRevision === receipt(row));
    },
    // Only explicit settlement/status can promote. No reads, watches or
    // collision probes perform repairs or withdrawals.
    async promote(key: string, signal: AbortSignal) {
      const s = await c.store.read();
      check(c,s,signal,Infinity,true);
      const view = await inventory.view();
      const { a, slot } = settled(s,view,key);
      if (slot.kind === "publication") {
        requireR1(slot.settlement === proof(a));
        return true;
      }
      if (s.paused || s.barrier || s.held || !(await inventory.drain())) return false;
      const fresh = await c.store.read();
      check(c,fresh,signal,Infinity);
      requireR1(fresh.version === s.version && proof(visible(fresh,key,c,keys.witness)) === proof(a));
      await inventory.promote(slot,a.publication!.endMs,proof(a),() => c.enabled() && !signal.aborted);
      const confirmed = match(await inventory.view(),a);
      return confirmed.kind === "publication" && confirmed.settlement === proof(a);
    },
    async verify(s: Ledger, signal: AbortSignal) {
      const view = await inventory.view();
      check(c,s,signal,Infinity,true);
      validate(s,view);
      return view.history;
    },
    async pulse(version: number, until: number, signal: AbortSignal, current: () => boolean) {
      const inspect = async () => {
        const s = await c.store.read();
        requireR1(current() && s.version === version && !s.active);
        const view = await inventory.view();
        check(c,s,signal,Infinity,true);
        requireR1(current());
        validate(s,view);
        return view;
      };
      const first = await inspect();
      await inventory.lease(first.version,until,current);
      const second = await inspect();
      requireR1(first.version === second.version && second.lease >= until);
      return second.history;
    },
  };
}
export type RoutineMembership = ReturnType<typeof routineMembership>;
