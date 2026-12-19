import { routineRelease, isRoutineGuardTransition, readRoutinePendingHold } from "./routineOperationalHold.server";
import { randomUUID } from "node:crypto";
import { change, check, digest, requireR1, type Context } from "./routineContracts.server";
import { createRoutineManualComposition, type RoutineDispatchPin } from "./routineManualComposition.server";
import type { RoutineRouteCommand } from "@/app/api/garmin/workouts/manual/routeComposition";
import {
  nextRoutineCharges,
  routineEasternDay,
  firstRoutineManualLimits,
  type RoutineManualAdmissionStore,
} from "./routineManualAdmission.server";
import { sameRoutineTicket } from "./routineTerminalSettlement.server";

export async function reserveAndExecute(
  c: Context,
  selected: RoutineRouteCommand,
  signal: AbortSignal,
  dispatchOnce: (pin: RoutineDispatchPin, signal: AbortSignal) => Promise<void>,
  settle: (key: string, signal: AbortSignal) => Promise<boolean>,
) {
  const { ownerUid, accountLineage, opensAt, endsAt, epoch, target } = c.policy;
  const derive = (...parts: string[]) => digest(["training-web-routine-manual-v1", ...parts]);
  // Persist the guard first. An ambiguous acknowledgement leaves no authority to dispatch.
  await change(c, signal, selected.deadline, (s, issuedAt) => {
    const q = s.current && s.searches[s.current];
    requireR1(
      !s.active &&
        q &&
        !q.key &&
        !q.review &&
        q.fence === s.fence &&
        q.selection &&
        digest(q.selection.selected) === digest(selected) &&
        q.complete === digest([q.job, q.pages, q.choices]),
    );
    const day = derive("date", ownerUid, routineEasternDay(issuedAt));
    requireR1(
      nextRoutineCharges(
        s.epochs[derive("epoch", ownerUid, epoch)] ?? { imports: 0, requests: 0, bytes: 0 },
        s.days[day] ?? 0,
        c.policy.limits ?? firstRoutineManualLimits,
      ),
    );
    const next = {
      state: "pending" as const,
      ownerUid,
      sequence: (routineRelease(s.guard, ownerUid)?.sequence ?? 0) + 1,
      accountLineage,
      epoch,
      commandKey: derive("command", ownerUid, selected.requestId),
      claimKey: derive("canonical-claim", ownerUid, accountLineage, selected.activityId),
      dispatchId: selected.dispatchId,
      executionTarget: target,
      workoutStartMs: selected.workoutStartMs,
      issuedAt,
      reserveBefore: selected.deadline,
      validUntil: selected.deadline,
    };
    requireR1(
      isRoutineGuardTransition(
        s.guard ?? { state: "ready", ownerUid, sequence: 0 },
        next,
        ownerUid,
        selected.deadline,
      ),
    );
    s.guard = next;
  });
  const store: RoutineManualAdmissionStore = {
    transactionOnce(run, signal, before) {
      return change(c, signal, before, (s) => {
        const q = s.current && s.searches[s.current];
        requireR1(
          q &&
            !q.review &&
            q.fence === s.fence &&
            q.selection &&
            digest(q.selection.selected) === digest(selected) &&
            q.complete === digest([q.job, q.pages, q.choices]),
        );
        return run({
          epoch: (k) => s.epochs[k],
          day: (k) => s.days[k],
          slot: () => ({ active: s.active, fence: s.fence }),
          command: (k) => s.commands[k]?.ticket,
          claim: (k) => s.claims[k],
          admit(ticket, counters, daily) {
            requireR1(!q.key && ticket.cutoff === selected.deadline);
            const { commandKey, claimKey, dispatchId, cutoff, fence } = ticket;
            const pending = readRoutinePendingHold(s.guard, ownerUid);
            requireR1(
              pending &&
                pending.commandKey === commandKey &&
                pending.claimKey === claimKey &&
                pending.dispatchId === dispatchId &&
                pending.sequence <= fence &&
                fence === s.fence + 1 &&
                pending.reserveBefore === cutoff,
            );
            s.commands[commandKey] = {
              ticket,
              ref: q.ref,
              pending,
              workoutId: randomUUID(),
              steps: [],
              bytes: 0,
              proofs: [],
            };
            s.claims[claimKey] = ticket;
            s.epochs[ticket.epochKey] = counters;
            s.days[ticket.dayKey] = daily;
            s.guard = pending;
            s.active = q.key = commandKey;
            s.fence = fence;
          },
        });
      });
    },
    async readCurrent(ticket, signal) {
      const s = await c.store.read();
      check(c, s, signal, ticket.cutoff);
      return (
        s.active === ticket.commandKey &&
        s.fence === ticket.fence &&
        sameRoutineTicket(s.commands[ticket.commandKey].ticket, ticket) &&
        sameRoutineTicket(s.claims[ticket.claimKey], ticket)
      );
    },
  };
  return createRoutineManualComposition({
    policy: {
      ownerUid,
      accountLineage,
      opensAt,
      endsAt,
      epoch,
      ...(c.policy.limits ? { limits: c.policy.limits } : {}),
    },
    executionTarget: target,
    store,
    now: c.now,
    dispatchOnce,
    async verifyAcceptance({ ticket }, signal) {
      if (await settle(ticket.commandKey, signal))
        return (await c.store.read()).commands[ticket.commandKey]?.publication?.terminal;
    },
  })(selected, signal);
}
