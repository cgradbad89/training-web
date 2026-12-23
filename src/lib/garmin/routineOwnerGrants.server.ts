import { createPublicKey, type KeyObject } from "node:crypto";
import { check, digest, requireR1 } from "./routineContracts.server";
import { requireOwnerAuthority, type OwnerAuthority } from "./routineOwnerAuthority.server";
import { seal } from "./routineIssuer.server";
import type { RoutineDispatchPin } from "./routineManualComposition.server";
import { selectedAttempt, type Grants } from "../../../tools/garmin-private-worker/routineCommand.mts";

// Run in the budget issuer's trust domain. The Web process receives only
// the RPC capability. Outdoor evidence is signed by a different principal.
export function ownerGrantIssuer(release: OwnerAuthority, budgetKey: KeyObject,
  spendingOpen: () => boolean) {
  requireOwnerAuthority(release);
  const { context: c, authority: { keys } } = release;
  requireR1(createPublicKey(budgetKey).equals(keys.budget));
  return async (selectionHash: string, pin: RoutineDispatchPin): Promise<Grants> => {
    const remaining = pin.deadline - c.now();
    requireR1(remaining > 0 && remaining <= 30000);
    const signal = AbortSignal.timeout(remaining);
    async function authorized() {
      requireR1(spendingOpen() === true && c.enabled());
      const s = await c.store.read();
      check(c,s,signal,pin.deadline);
      const { a, selection } = selectedAttempt(s,pin);
      const t = a.ticket;
      const usage = s.epochs[t.epochKey];
      requireR1(spendingOpen() === true && !a.dispatched && !a.started && a.reservationRevision &&
        t.ownerUid === c.policy.ownerUid && t.epoch === c.policy.epoch && digest(selection) === selectionHash &&
        s.days[t.dayKey] === 1 && usage.imports >= 1 && usage.imports <= 7 &&
        usage.requests === 4*usage.imports && usage.bytes === 8388608*usage.imports);
    }
    await authorized();
    return { budget:seal<Grants["budget"]["payload"]>("r1-acquisition-budget/v2",
      {pinHash:digest(pin),requests:4,bytes:8388608,deadline:pin.deadline},budgetKey) };
  };
}
