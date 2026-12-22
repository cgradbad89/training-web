import { createPublicKey, type KeyObject } from "node:crypto";
import type { OwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { change, check, digest, requireR1, type Attempt, type Context, type Ledger, type Coverage, type Signed } from "./routineContracts.server";
import { coverageIssuer } from "./routineCoverage.server";
import { seal, verifySeal } from "./routineIssuer.server";
import type { Keys } from "./routineDeployment.server";
import type { RoutineDispatchPin } from "./routineManualComposition.server";
import { visible } from "./routineVisibility.server";

import { verifyDecision } from "./routineOutdoor.server";
import { isRoutineGuardTransition, pendingFingerprint } from "./routineOperationalHold.server";

type View = Awaited<ReturnType<OwnerInventory["view"]>>;
type Slot = View["rows"][number];
const receipt = (row: Slot) => digest(["owner-reservation/v1", row.ownerID, row.key, row.binding,
  row.workoutID, row.generation, row.startMs, row.reservedThrough]);
const binding = (a: Attempt) => digest([a.ticket, a.workoutId, a.reservationRevision]);
const proof = (a: Attempt) => digest([a.ticket, a.publication, a.revision, a.completionRevision, a.receipt]);

type Initial = (pin:RoutineDispatchPin,end:number,signal:AbortSignal)=>Promise<Signed<Coverage>>;
export function routineMembership(c: Context, inventory: OwnerInventory, keys: Keys, coverageKey: KeyObject | Initial) {
  const { ownerUid, epoch } = c.policy;
  requireR1(inventory.session.ownerID === ownerUid && inventory.session.epoch === epoch &&
    (typeof coverageKey==="function" || createPublicKey(coverageKey).equals(keys.coverage)));

  function match(view: View, a: Attempt) {
    const row = view.rows.find(r => r.key === a.ticket.commandKey);
    requireR1(!view.conflicts.length && row && row.ownerID === ownerUid && row.workoutID === a.workoutId &&
      row.binding === binding(a) && row.startMs === a.ticket.workoutStartMs &&
      (a.ticket.epoch === epoch || (row.kind==="publication" && a.ticket.cutoff<=c.policy.opensAt)));
    return row;
  }
  // The conservative receipt is included in both signed coverage envelopes.
  // Its revision stays stable when an unrelated parent is admitted.
  async function cover(pin: RoutineDispatchPin, end: number, signal: AbortSignal, initial = false) {
    requireR1(typeof coverageKey!=="function");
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
    requireR1(digest(cmd.admission.ticket) === digest(a.ticket) && cmd.policyHash===a.publication!.policyHash && a.ticket.epoch===a.publication!.epoch &&
      (a.ticket.epoch===epoch ? cmd.deploymentHash===c.policy.deploymentHash :
        slot.kind==="publication" && slot.settlement===proof(a) && cmd.deploymentHash!==c.policy.deploymentHash) &&
      before.fenceRevision === receipt(slot) && exact.fenceRevision === receipt(slot) &&
      before.throughMs === slot.reservedThrough && exact.fromMs === slot.startMs &&
      exact.throughMs === a.publication!.endMs && a.publication!.startMs === slot.startMs);
    return { a, slot };
  }
  async function validate(s: Ledger, view: View, signal:AbortSignal) {
    requireR1(s.intervals && !s.barrier && !s.held && !view.conflicts.length);
    const rows = s.intervals.filter(r => !r.removed && !s.unsettled?.has(r.key));
    requireR1(rows.length === view.rows.filter(r => r.kind === "publication").length);
    // The current epoch index need not contain earlier immutable publications.
    // Read missing evidence in bounded pages and reject concurrent revision changes.
    let page=s;
    const sorted=[...rows].sort((a,b)=>a.id.localeCompare(b.id));
    for (const [offset,row] of sorted.entries()) {
      if(!s.commands[row.key] && !page.commands[row.key]) {
        page=await c.store.read({offset,from:0,through:Number.MAX_SAFE_INTEGER});
        check(c,page,signal,Infinity,true);
        requireR1(page.version===s.version && !page.held && !page.barrier && digest(page.intervals)===digest(s.intervals));
      }
      const { a, slot } = settled(s.commands[row.key]?s:page,view,row.key);
      requireR1(slot.kind === "publication" && slot.settlement === proof(a) &&
        slot.startMs === row.start && slot.endMs === row.end && slot.workoutID === row.id);
    }
  }
  return {
    inventory,
    initial: (pin: RoutineDispatchPin,end: number,signal: AbortSignal) => typeof coverageKey==="function" ? coverageKey(pin,end,signal) : cover(pin,end,signal,true),
    exact: (pin: RoutineDispatchPin,end: number,signal: AbortSignal) => cover(pin,end,signal),
    async reserved(a: Attempt) {
      const row = match(await inventory.view(),a);
      requireR1(row.kind === "reservation" && a.dispatched?.payload.evidence.payload.fenceRevision === receipt(row));
    },
    async attestReservation(key: string, nonce: string, signal: AbortSignal) {
      const s = await c.store.read();
      const a = s.commands[key];
      requireR1(typeof coverageKey!=="function" && a?.dispatched && s.active === key && /^[\w-]{43}$/.test(nonce));
      check(c,s,signal,a.ticket.cutoff);
      const row = match(await inventory.view(),a);
      const fenceRevision = receipt(row);
      requireR1(row.kind === "reservation" && a.dispatched.payload.evidence.payload.fenceRevision === fenceRevision);
      check(c,s,signal,a.ticket.cutoff);
      return seal("r1-owner-reservation/v1", { nonce, releaseHash: c.policy.deploymentHash,
        ticketHash: digest(a.ticket), fenceRevision }, coverageKey);
    },
    async reject(key:string, signal:AbortSignal, search:string) {
      const s=await c.store.read({search});
      check(c,s,signal,Infinity);
      function checked(rows:Ledger) {
        const a=rows.commands[key];
        requireR1(a?.decision && !a.quarantine && !a.publication && !a.receipt && !a.published &&
          !a.prepared && !a.exact && !a.meterSeal && !a.proofs.length && !a.withdrawn &&
          !rows.intervals?.some(r=>r.key===key || r.id===a.workoutId) &&
          digest(rows.claims[a.ticket.claimKey])===digest(a.ticket) &&
          verifyDecision(c,a,keys,a.decision,a.ticket.epoch!==epoch).state==="ineligible");
        return a;
      }
      const a=checked(s);
      const proofHash=digest(a.decision);
      if (a.rejected) return a.rejected.proof===proofHash;
      function pending(rows:Ledger) {
        const same=checked(rows);
        requireR1(!same.rejected && digest(same)===digest(a) && rows.active===key && rows.current===a.ref &&
          rows.fence===a.ticket.fence && rows.version===s.version && a.ticket.epoch===epoch &&
          digest(rows.guard)===digest(a.pending) && rows.days[a.ticket.dayKey]===1);
      }
      pending(s);
      if (!(await inventory.drain())) return false;
      const fresh=await c.store.read();
      check(c,fresh,signal,Infinity);
      pending(fresh);
      await inventory.reject(key,proofHash,row=>row.binding===binding(a) && row.workoutID===a.workoutId &&
        row.startMs===a.ticket.workoutStartMs && receipt(row)===a.dispatched!.payload.evidence.payload.fenceRevision,
        ()=>c.enabled() && !signal.aborted);
      // The signed negative decision is already immutable and blocks all worker
      // effects. Only finish this exact receipt, including after a lost ACK.
      return change(c,signal,Infinity,(rows,at)=>{
        pending(rows);
        const next={state:"reconciled" as const,ownerUid,sequence:a.pending.sequence,
          pendingDigest:pendingFingerprint(a.pending),commandKey:key,dispatchId:a.ticket.dispatchId,
          proofDigest:proofHash,releaseBefore:a.ticket.cutoff};
        requireR1(isRoutineGuardTransition(rows.guard,next,ownerUid,a.ticket.cutoff));
        rows.commands[key].rejected={proof:proofHash,at};
        rows.guard=next;
        rows.active=null;
        rows.current=null;
        rows.version++;
        return true;
      });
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
      await validate(s,view,signal);
      return view.history;
    },
    async pulse(first: Ledger, until: number, signal: AbortSignal, current: () => boolean) {
      const verify = async (s: Ledger, view: View) => {
        check(c,s,signal,Infinity,true);
        requireR1(current() && !s.active && s.version === first.version);
        await validate(s,view,signal);
      };
      const version = await inventory.lease(view => verify(first, view), until, current);
      requireR1(current());
      const last = await c.store.read();
      requireR1(current() && last.version === first.version && !last.active);
      const second = await inventory.view();
      await verify(last, second);
      requireR1(version === second.version && second.lease >= until);
      return second.history;
    },
  };
}
export type RoutineMembership = ReturnType<typeof routineMembership>;
