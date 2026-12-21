import { digest, exact, requireR1, type Attempt, type Context, type Signed } from "./routineContracts.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import { verifySeal } from "./routineIssuer.server";
import type { Keys } from "./routineDeployment.server";

export const ownerV2 = (c: Context) => c.policy.database === "training-garmin-private";
export const policyVersion = "owner-outdoor-v2";
export const decisionDomain = "r1-owner-publication-eligibility/v2";
export const maxOutdoorRequest = 12 * 1024 * 1024;
export type OutdoorDecision = {
  policy: typeof policyVersion;
  command: string;
  selection: string;
  account: string;
  release: string;
  owner: string;
  epoch: string;
  activity: string;
  start: number;
  end: number | null;
  evidence: string;
  archive: string | null;
  normalized: string | null;
  state: "eligible" | "ineligible" | "uncertain";
  reason: string;
  issued: number;
  deadline: number;
};
export type OutdoorProof = Signed<OutdoorDecision>;
export type OutdoorRequest = {
  budget: import("../../../tools/garmin-private-worker/routineCommand.mts").Grants["budget"];
  key: string;
  detail: string;
  associated: string;
  archive: string;
};
export type OutdoorPort = (input: OutdoorRequest, signal: AbortSignal) => Promise<OutdoorProof>;
const hash = /^[0-9a-f]{64}$/;

export function subject(c: Context, a: Attempt) {
  const t = a.ticket,
    cmd = a.dispatched?.payload;
  requireR1(
    cmd?.v === "r1-acquire-2" &&
      ownerV2(c) &&
      a.acquired &&
      hash.test(a.acquired) &&
      c.policy.accountDigest &&
      t.ownerUid === c.policy.ownerUid &&
      digest(t) === digest(cmd.admission.ticket) &&
      cmd.deadlineMs === t.cutoff &&
      cmd.lineageHash === digest(c.policy.accountLineage),
  );
  return {
    policy: policyVersion,
    command: digest(a.dispatched),
    selection: cmd.selectionHash,
    account: c.policy.accountDigest,
    release: cmd.deploymentHash,
    owner: t.ownerUid,
    epoch: t.epoch,
    activity: t.activityId,
    start: t.workoutStartMs,
    evidence: a.acquired,
    deadline: t.cutoff,
  } as const;
}

export function verifyDecision(
  c: Context,
  a: Attempt,
  keys: Pick<Keys, "dispatch" | "outdoor">,
  proof: OutdoorProof,
  historical = false,
) {
  const cmd = verifySeal(a.dispatched!, "dispatch", keys.dispatch);
  const decision = verifySeal(proof, decisionDomain, keys.outdoor);
  const expected = subject(c, a);
  exact(decision, Object.keys(expected).join(" ") + " end archive normalized state reason issued");
  for (const key of Object.keys(expected) as (keyof typeof expected)[])
    requireR1(decision[key] === expected[key]);
  requireR1(
    Number.isSafeInteger(decision.issued) &&
      decision.issued >= cmd.issuedMs &&
      decision.issued < decision.deadline &&
      decision.issued <= c.now() &&
      (historical
        ? a.ticket.cutoff <= c.policy.opensAt
        : cmd.policyHash === digest(c.policy) &&
          cmd.deploymentHash === c.policy.deploymentHash &&
          a.ticket.epoch === c.policy.epoch) &&
      (decision.archive === null || hash.test(decision.archive)) &&
      a.started &&
      a.bytes > 0 &&
      a.bytes <= a.ticket.maxBytes &&
      digest(a.steps) === digest(["token", "detail", "associated", "fit"].slice(0, a.steps.length)) &&
      a.steps.length >= 2 &&
      !!decision.archive === (a.steps.length === 4),
  );
  if (a.decision) {
    const written = firestoreRevisionInstant(a.decisionRevision);
    requireR1(
      written !== undefined &&
        written >= millisecondInstant(decision.issued) &&
        written < millisecondInstant(decision.deadline) &&
        written <= millisecondInstant(c.now()),
    );
  }
  if (decision.state === "eligible") {
    requireR1(
      decision.reason === "" &&
        decision.archive &&
        decision.normalized &&
        hash.test(decision.normalized) &&
        decision.end &&
        Number.isSafeInteger(decision.end) &&
        decision.end > decision.start &&
        decision.end <= cmd.evidence.payload.throughMs,
    );
  } else {
    requireR1(
      decision.end === null &&
        decision.normalized === null &&
        ((decision.state === "ineligible" &&
          ["manual", "structured", "unsupported", "multisport"].includes(decision.reason)) ||
          (decision.state === "uncertain" &&
            ["identity", "clock", "route", "conflict", "original"].includes(decision.reason))),
    );
  }
  return decision;
}

// Re-verify independently at witness issuance, settlement and shared membership.
export function publicationDecision(c: Context, a: Attempt, keys = c.eligibilityKeys) {
  if (!ownerV2(c)) return;
  const p = a.publication;
  requireR1(keys && p && p.outdoor && !a.rejected && digest(p.outdoor) === digest(a.decision));
  const d = verifyDecision(c, a, keys, p.outdoor, a.ticket.epoch !== c.policy.epoch);
  requireR1(
    d.state === "eligible" &&
      d.end === p.endMs &&
      d.start === p.startMs &&
      d.issued <= p.authorizedMs &&
      p.authorizedMs < d.deadline &&
      p.meterSeal ===
        digest([
          a.dispatched!.payload,
          p.binding,
          d.archive,
          a.steps,
          a.bytes,
          d.normalized,
          digest(p.outdoor),
        ]),
  );
}
