import { AsyncLocalStorage } from "node:async_hooks";
import type { RoutineRouteCommand, RoutineRouteResult } from "@/app/api/garmin/workouts/manual/routeComposition";
import { createRoutineManualAdmission, type RoutineDefiniteNoDispatch, type RoutineManualAdmissionStore, type RoutineManualPolicy,
  type RoutineManualTicket } from "./routineManualAdmission.server";

export type RoutineDispatchPin = Readonly<{ ticket: RoutineManualTicket; executionTarget: string; deadline: number }>;
export type RoutinePublicationWitness = Readonly<{
  state: "accepted";
  executionTarget: string;
  epoch: string;
  commandKey: string;
  claimKey: string;
  fence: number;
  acceptedAt: number;
}>;
type Ports = Readonly<{
  policy: RoutineManualPolicy;
  executionTarget: string;
  store: RoutineManualAdmissionStore;
  /** The dedicated worker must honor the absolute deadline on every provider/commit dispatch. */
  dispatchOnce: (pin: RoutineDispatchPin, signal: AbortSignal) => Promise<void>;
  /** Exact authenticated durable publication read; NOT a worker response or fallback lookup. */
  verifyAcceptance: (pin: RoutineDispatchPin, signal: AbortSignal) => Promise<RoutinePublicationWitness | undefined>;
  settleNoDispatch?: (command: RoutineRouteCommand, outcome: RoutineDefiniteNoDispatch, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}>;

const pending = Object.freeze({ status: "pending" } as const);
const review = Object.freeze({ status: "review" } as const);
const denied = Object.freeze({ status: "denied" } as const);
const completed = Object.freeze({ status: "completed" } as const);
const validTime = (value: number) => Number.isSafeInteger(value) && value > 0;

function bounded<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(Error("Routine execution ended"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Detached reviewed-port composition; no live configuration, transport or release. */
export function createRoutineManualComposition({ policy: input, executionTarget, store, dispatchOnce,
  verifyAcceptance, settleNoDispatch, now = Date.now }: Ports): (command: RoutineRouteCommand, caller: AbortSignal) => Promise<RoutineRouteResult> {
  const policy = Object.freeze({ ...input, ...(input.limits ? { limits: Object.freeze({ ...input.limits }) } : {}) });
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(executionTarget)) throw Error("Invalid routine execution target");
  const operation = new AsyncLocalStorage<{ deadline: number }>();
  function requireOpen(signal: AbortSignal, cutoff = Number.MAX_SAFE_INTEGER) {
    const context = operation.getStore();
    const at = observed();
    if (!context || signal.aborted || !validTime(cutoff) || at >= Math.min(context.deadline, cutoff)) {
      throw Error("Routine storage window closed");
    }
    return Math.min(context.deadline, cutoff);
  }
  const admission = createRoutineManualAdmission({ policy, now, store: {
    transactionOnce(run, signal, policyCutoff) {
      const commitBefore = requireOpen(signal, policyCutoff);
      return store.transactionOnce(tx => {
        requireOpen(signal, commitBefore);
        return run({
          epoch: key => tx.epoch(key),
          day: key => tx.day(key),
          slot: key => tx.slot(key),
          command: key => tx.command(key),
          claim: key => tx.claim(key),
          admit: (...args) => {
            requireOpen(signal, commitBefore);
            tx.admit(...args);
          },
        });
      }, signal, commitBefore);
    },
    readCurrent(ticket, signal) {
      requireOpen(signal);
      return store.readCurrent(ticket, signal);
    },
  } });
  // A wall-clock rollback closes this configured instance permanently rather
  // than giving an earlier deadline a second opportunity.
  let last = 0;
  let closed = false;
  function observed() {
    const value = now();
    if (closed || !validTime(value) || value < last) {
      closed = true;
      throw Error("Routine execution clock unavailable");
    }
    last = value;
    return value;
  }

  return async (command, caller) => {
    let invoked = false;
    try {
      const { ownerUid, accountLineage, epoch, deadline, requestId, dispatchId, activityId, workoutStartMs } = command;
      if (ownerUid !== policy.ownerUid || accountLineage !== policy.accountLineage || epoch !== policy.epoch ||
          command.executionTarget !== executionTarget || !validTime(deadline) || deadline > policy.endsAt || caller.aborted) return denied;
      const at = observed();
      if (at < policy.opensAt || at >= deadline || deadline - at > 30_000) return denied;
      const requestSignal = AbortSignal.any([caller, AbortSignal.timeout(deadline - at)]);
      const reserved = await bounded(operation.run({ deadline }, () => admission.admit(
        { ownerUid, requestId, dispatchId, activityId, workoutStartMs }, requestSignal, deadline)), requestSignal);
      if (settleNoDispatch && (reserved.status === "replay" || reserved.status === "quota")) {
        if (requestSignal.aborted || observed() >= deadline) return review;
        await bounded(settleNoDispatch(command, reserved, requestSignal), requestSignal);
      }
      if (reserved.status !== "admitted") return reserved.status === "busy" ? pending : review;
      const { ticket } = reserved;
      const cutoff = Math.min(deadline, ticket.cutoff, policy.endsAt);
      const afterReservation = observed();
      if (requestSignal.aborted || afterReservation >= cutoff) return review;
      const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(cutoff - afterReservation)]);
      if (!await bounded(operation.run({ deadline: cutoff }, () => admission.claimDispatch(ticket, signal)), signal)) return review;
      if (signal.aborted || observed() >= cutoff) return review;
      const pin = Object.freeze({ ticket, executionTarget, deadline: cutoff });
      invoked = true;
      await bounded(dispatchOnce(pin, signal), signal);
      if (signal.aborted || observed() >= cutoff) return pending;
      const witness = await bounded(verifyAcceptance(pin, signal), signal);
      if (signal.aborted || observed() >= cutoff) return pending;
      if (!witness || witness.state !== "accepted" || witness.executionTarget !== executionTarget ||
          witness.epoch !== ticket.epoch || witness.commandKey !== ticket.commandKey ||
          witness.claimKey !== ticket.claimKey || witness.fence !== ticket.fence ||
          !validTime(witness.acceptedAt) || witness.acceptedAt < ticket.acceptedAt ||
          witness.acceptedAt >= cutoff || witness.acceptedAt > last) return pending;
      return completed;
    } catch { return invoked ? pending : review; }
  };
}
