import type { KeyObject } from "node:crypto";
import {
  change,
  check,
  digest,
  exact,
  opaqueRef,
  requireR1,
  type Context,
  type Command,
  type Coverage,
  type Signed,
  type Ledger,
} from "../../src/lib/garmin/routineContracts.server";
import { verifyCoverage } from "../../src/lib/garmin/routineCoverage.server";
import { seal, verifySeal } from "../../src/lib/garmin/routineIssuer.server";
import { sameRoutineTicket } from "../../src/lib/garmin/routineTerminalSettlement.server";
import type { RoutineDispatchPin } from "../../src/lib/garmin/routineManualComposition.server";
import type { Keys } from "./routineDeployment.mts";

import { ownerV2 } from "../../src/lib/garmin/routineOutdoor.server";
export type Grants = {
  outdoor?: Signed<{ selectionHash: string; affirmative: true; deadline: number }>;
  budget: Signed<{ pinHash: string; requests: 4; bytes: 8388608; deadline: number }>;
};
export type Invocation = Grants & { command: Signed<Command> };
export function selectedAttempt(s: Ledger, pin: RoutineDispatchPin) {
  const t = pin.ticket,
    a = s.commands[t.commandKey],
    q = s.searches[a?.ref];
  requireR1(
    a &&
      q &&
      q.selection &&
      q.complete === digest([q.job, q.pages, q.choices]) &&
      q.key === t.commandKey &&
      s.active === t.commandKey &&
      s.current === q.ref &&
      s.fence === t.fence &&
      !a.publication &&
      !a.withdrawn &&
      sameRoutineTicket(a.ticket, t) &&
      sameRoutineTicket(s.claims[t.claimKey], t) &&
      pin.deadline === t.cutoff &&
      q.selection.selected.deadline === t.cutoff &&
      t.maxRequests === 4 &&
      t.maxBytes === 8388608,
  );
  return { a, q, selection: q.selection };
}
export async function issueCommand(
  c: Context,
  pin: RoutineDispatchPin,
  signal: AbortSignal,
  key: KeyObject,
  cover: (pin: RoutineDispatchPin, end: number, signal: AbortSignal) => Promise<Signed<Coverage>>,
  grant: (selectionHash: string, pin: RoutineDispatchPin, signal:AbortSignal) => Promise<Grants>,
): Promise<Invocation> {
  const rows = await c.store.read();
  check(c, rows, signal, pin.deadline);
  const { q, selection } = selectedAttempt(rows, pin);
  const selectionHash = digest(selection);
  const evidence = await cover(pin, Math.min(q.through, pin.ticket.workoutStartMs + 21600000), signal);
  const grants = await grant(selectionHash, pin, signal);
  return change(c, signal, pin.deadline, (s, issuedMs) => {
    const current = selectedAttempt(s, pin);
    requireR1(!current.a.dispatched && digest(current.selection) === selectionHash && s.version === rows.version);
    const command = seal<Command>(
      "dispatch",
      {
        v: ownerV2(c) ? "r1-acquire-2" : "r1-run-1",
        deploymentHash: c.policy.deploymentHash,
        policyHash: digest(c.policy),
        intent: q.intent,
        selectionHash,
        discoveryReceiptHash: q.complete!,
        selected: selection.selected,
        admission: pin,
        lineageHash: digest(c.policy.accountLineage),
        stableClaim: pin.ticket.claimKey,
        bindingRevision: c.policy.bindingRevision,
        evidence,
        ...(!ownerV2(c) ? { outdoorGrantHash: digest(grants.outdoor) } : {}),
        budgetGrantHash: digest(grants.budget),
        issuedMs,
        deadlineMs: pin.deadline,
        nonce: opaqueRef(),
      },
      key,
    );
    current.a.dispatched = command;
    return { command, ...grants };
  });
}
export function authorize(c: Context, s: Ledger, input: Invocation, keys: Keys) {
  const owner = ownerV2(c);
  exact(input, owner ? "command budget" : "command budget outdoor");
  const cmd = verifySeal(input.command, "dispatch", keys.dispatch);
  exact(
    cmd,
    "v deploymentHash policyHash intent selectionHash discoveryReceiptHash selected admission lineageHash stableClaim bindingRevision evidence" + (owner ? "" : " outdoorGrantHash") + " budgetGrantHash issuedMs deadlineMs nonce",
  );
  const pin = cmd.admission,
    p = c.policy,
    t = pin.ticket;
  exact(pin, "ticket executionTarget deadline");
  const { a, q, selection } = selectedAttempt(s, pin);
  const budget = verifySeal(input.budget,owner ? "r1-acquisition-budget/v2" : "budget",keys.budget);
  if (!owner) {
    const outdoor = verifySeal(input.outdoor!, "outdoor", keys.outdoor);
    exact(outdoor,"selectionHash affirmative deadline");
    requireR1(cmd.outdoorGrantHash===digest(input.outdoor) && outdoor.affirmative===true &&
      outdoor.selectionHash===cmd.selectionHash && outdoor.deadline===pin.deadline);
  }
  exact(budget, "pinHash requests bytes deadline");
  requireR1(
    cmd.v === (owner ? "r1-acquire-2" : "r1-run-1") &&
      !a.rejected && (!a.decision || a.decision.payload.state==="eligible") &&
      digest(a.dispatched) === digest(input.command) &&
      cmd.policyHash === digest(p) &&
      cmd.deploymentHash === p.deploymentHash &&
      cmd.intent === q.intent &&
      cmd.selectionHash === digest(selection) &&
      cmd.discoveryReceiptHash === q.complete &&
      digest(cmd.selected) === digest(selection.selected) &&
      cmd.lineageHash === digest(p.accountLineage) &&
      cmd.stableClaim === t.claimKey &&
      cmd.bindingRevision === p.bindingRevision &&
      pin.executionTarget === p.target &&
      t.ownerUid === p.ownerUid &&
      t.epoch === p.epoch &&
      cmd.deadlineMs === pin.deadline &&
      cmd.issuedMs >= t.acceptedAt &&
      cmd.issuedMs <= c.now() &&
      /^[\w-]{43}$/.test(cmd.nonce) &&
      cmd.budgetGrantHash === digest(input.budget) &&
      budget.pinHash === digest(pin) &&
      budget.deadline === pin.deadline &&
      budget.requests === 4 &&
      budget.bytes === 8388608,
  );
  verifyCoverage(c, cmd.evidence, keys.coverage, pin, Math.min(q.through, t.workoutStartMs + 21600000), s.version);
  return a;
}
