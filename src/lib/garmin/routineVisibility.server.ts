import type { KeyObject } from "node:crypto";
import type { createReceiptIssuer } from "../../../tools/garmin-private-worker/routineReceipt.mts";
import { receiptPayload } from "./routineReceiptPayload.server";
import { change, check, digest, requireR1, type Ledger, type Context } from "./routineContracts.server";
import { verifySeal } from "./routineIssuer.server";
import { planRoutineTerminalSettlement, sameRoutineTicket } from "./routineTerminalSettlement.server";
import { timely } from "./routinePublication.server";

import { publicationDecision } from "./routineOutdoor.server";

function head(s: Ledger, key: string, c: Context) {
  const a = s.commands[key],
    p = a?.publication,
    claim = p && s.mappings[p.canonicalKey];
  requireR1(
    p &&
      claim &&
      a.published &&
      !a.quarantine &&
      !a.withdrawn &&
      p.workoutId === a.workoutId &&
      p.headRevision === 1 &&
      claim.workoutId === a.workoutId &&
      claim.kind === "direct" &&
      claim.activityId === a.ticket.activityId &&
      claim.scope.uid === c.policy.ownerUid &&
      claim.scope.accountKey === c.policy.accountLineage &&
      s.reverse[a.workoutId] === p.canonicalKey &&
      s.heads[a.workoutId] === key &&
      sameRoutineTicket(s.claims[p.claimKey], a.ticket) &&
      digest(a.proofs[0]) === digest(p.compact) &&
      p.commandHash === digest(a.dispatched) &&
      p.meterSeal === a.meterSeal &&
      p.evidenceHash === digest(a.exact) &&
      p.acceptanceRevision === a.accepted &&
      p.terminal.commandKey === key &&
      p.fence === a.ticket.fence,
  );
  publicationDecision(c,a);
  timely(a.revision, p.authorizedMs, a.ticket.cutoff, c.now());
  timely(a.accepted, a.ticket.acceptedAt, a.ticket.cutoff, c.now());
  return a;
}
export function visible(s: Ledger, key: string, c: Context, publicKey: KeyObject) {
  const a = head(s, key, c);
  requireR1(
    s.active !== key &&
      timely(a.completionRevision, a.ticket.acceptedAt, a.ticket.cutoff, c.now()) >=
        timely(a.revision, a.ticket.acceptedAt, a.ticket.cutoff, c.now()),
  );
  requireR1(a.receipt && digest(verifySeal(a.receipt, "witness", publicKey)) === digest(receiptPayload(a)));
  return a;
}
export function settlement(c: Context, issue: ReturnType<typeof createReceiptIssuer>, publicKey: KeyObject) {
  return async (key: string, signal: AbortSignal) => {
    const initial = await c.store.read();
    const a = head(initial, key, c),
      t = a.ticket;
    if (a.receipt) return !!visible(initial, key, c, publicKey);
    const guard = async () => {
      const s = await c.store.read();
      check(c, s, signal, t.cutoff);
      requireR1(s.active === key && s.fence === t.fence && digest(head(s, key, c)) === digest(a));
    };
    await guard();
    const proof = await issue(key, signal, guard);
    return change(c, signal, t.cutoff, (s, now) => {
      const current = head(s, key, c);
      requireR1(
        digest(current) === digest(a) &&
          digest(verifySeal(proof, "witness", publicKey)) === digest(receiptPayload(current)),
      );
      const revision = current.reservationRevision!;
      const publication = { revision: current.revision!, value: current.publication!.terminal };
      const plan = planRoutineTerminalSettlement({
        expected: t,
        now,
        verifiedObjectWitnessDigest: publication.value.objectWitnessDigest,
        snapshot: {
          guard: { revision: current.guardRevision!, value: s.guard },
          active: { revision, value: { active: s.active, fence: s.fence } },
          command: { revision, value: current.ticket },
          claim: { revision, value: s.claims[t.claimKey] },
          publication,
        },
      });
      requireR1(plan);
      current.receipt = proof;
      s.guard = plan.writes.guard;
      s.active = plan.writes.active.active;
      s.current = null;
      s.version++;
      return true;
    });
  };
}
