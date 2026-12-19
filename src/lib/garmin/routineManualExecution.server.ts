import type { KeyObject } from "node:crypto";
import type { RoutineRouteCommand, RoutineRouteResult } from "@/app/api/garmin/workouts/manual/routeComposition";
import { firstRoutineManualLimits, routineAdmissionCutoff, type RoutineManualPolicy, type RoutineManualTicket } from "./routineManualAdmission.server";
import { createRoutineManualComposition, type RoutineDispatchPin } from "./routineManualComposition.server";
import { createRoutineManualFirestore } from "./routineManualFirestore.server";
import { createRoutineManualPersistence } from "./routineManualPersistence.server";
import { createRoutineOperationalHold } from "./routineOperationalHold.server";
import type { ReadRoutineTerminalEvidence } from "./routineTerminalSettlement.server";

/** Unwired composition for an already authenticated, exact signed selection. All
 * transport and evidence come from injected ports. The worker receives one pin. */
export function createRoutineManualExecution({ policy: input, executionTarget, independentKey, token, request,
  dispatchOnce, readTerminalEvidence, now: wallTime = Date.now }: Readonly<{
  policy: RoutineManualPolicy; executionTarget: string; independentKey: KeyObject;
  token: (signal: AbortSignal) => Promise<string>; request: typeof fetch;
  dispatchOnce: (pin: RoutineDispatchPin, signal: AbortSignal) => Promise<void>;
  readTerminalEvidence: ReadRoutineTerminalEvidence; now?: () => number;
}>) {
  let last = 0;
  function now() {
    const at = wallTime();
    if (!Number.isSafeInteger(at) || at <= 0 || at < last) {
      last = Number.POSITIVE_INFINITY;
      throw Error("Routine execution clock unavailable");
    }
    last = at;
    return at;
  }
  const policy = Object.freeze({ ...input, ...(input.limits ? { limits: Object.freeze({ ...input.limits }) } : {}) });
  const { ownerUid, accountLineage, epoch, opensAt, endsAt } = policy;
  const documents = createRoutineManualFirestore({ ownerUid, token, request, now, limits: policy.limits });
  const hold = createRoutineOperationalHold({ ownerUid, accountLineage, epoch, executionTarget, independentKey, store: documents.holdStore, now });
  const store = createRoutineManualPersistence({ ownerUid, epoch, documents, verifyOperationalGuard: hold.verifyOperationalGuard, now });
  const evidence = Object.freeze({ key: independentKey, read: readTerminalEvidence, accountLineage, executionTarget });
  const execute = createRoutineManualComposition({ policy, executionTarget, now, store: hold.bindAdmissionStore(store), dispatchOnce,
    verifyAcceptance: (pin, signal) => documents.settleTerminal(hold.takeTerminalHold(pin.ticket, signal), pin.ticket,
      pin.deadline, signal, evidence),
    async settleNoDispatch(command, outcome, signal) {
      await documents.settleNoDispatch(hold.takeNoDispatchHold(command, outcome, signal), evidence);
    },
  });
  const review = Object.freeze({ status: "review" } as const);
  return Object.freeze({
    async dispatch(selected: RoutineRouteCommand, signal: AbortSignal): Promise<RoutineRouteResult> {
      try {
        const at = now();
        if (signal.aborted || !Number.isSafeInteger(at) || at < opensAt || at >= endsAt ||
            !Number.isSafeInteger(selected.deadline) || selected.deadline <= at) return review;
        const deadline = routineAdmissionCutoff(at, Math.min(selected.deadline, endsAt,
          at + (policy.limits ?? firstRoutineManualLimits).cutoffMs));
        const command = Object.freeze({ ...selected, deadline });
        return await hold.runForExactIntent(command, deadline, signal, scoped => execute(command, scoped));
      } catch { return review; }
    },
    reconcile: hold.reconcile,
    async inspectActiveFence(ticket: RoutineManualTicket, signal: AbortSignal) {
      try { return await documents.inspectActiveFence(ticket, signal, evidence); }
      catch { return undefined; }
    },
    async planBlockedRecovery(ticket: unknown, signedEvidence: unknown, signal: AbortSignal) {
      try { return await documents.planBlockedRecovery(ticket, signedEvidence, signal, evidence); }
      catch { return undefined; }
    },
  });
}
