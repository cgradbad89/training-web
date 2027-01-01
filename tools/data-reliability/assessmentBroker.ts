import type { KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { routineEasternDay } from "@/lib/garmin/routineManualAdmission.server";
import { issueReview, reviewPlan, type Ticket, type Review, type Trust } from "./reviewAuthority";
import { openReview } from "./reviewTransport";
import { admit, type Controls, type Lease, type Permit } from "./operationPermit";

export type Roster = {
  basis: "contemporaneous" | "owner-selected"; evidence: string;
  source: string; members: string[]; cutoff: number;
};
export const memberPin = (target: Review["selection"]["targets"][number]) =>
  digest(["original-source/v1", target.id, target.startMs, target.type, target.sourceRevision,
    target.claim, target.workoutId, target.object, target.publicationRevision, target.fingerprint, target.settlement]);

// This receives a protected custodian's exact pins, never a request to
// enumerate current records. Counts and dates cannot generate a roster.
export function assessmentTerms(grant: Review, roster: Roster) {
  const s = grant.selection;
  exact(roster, "basis evidence source members cutoff");
  check((roster.basis === "contemporaneous" && s.targets.length === 22 || roster.basis === "owner-selected") &&
    s.targets.length > 0 && s.targets.length <= 22 && typeof roster.evidence === "string" &&
    /^[a-f0-9]{64}$/.test(roster.evidence) && roster.source === digest(s.source) &&
    Number.isSafeInteger(roster.cutoff) && roster.cutoff <= s.issued &&
    isDeepStrictEqual(roster.members, s.targets.map(memberPin)));
  for (const t of s.targets) {
    const date = routineEasternDay(t.startMs);
    check(date >= "2026-11-09" && date <= "2026-12-31" && t.startMs <= roster.cutoff);
  }
  const { reserved } = reviewPlan(grant);
  check(reserved.documents === s.targets.length * 5 + 4 && reserved.objects === s.targets.length);
  return {
    operation: digest(["tw-zone-review/v2", grant.approval]),
    scope: digest(["read-only", grant, roster]),
    budget: { ...reserved, writes: 0 },
  };
}

// Separate issuer process. Keep the private signer there. The broker below
// never receives a signer, database, arbitrary URL or application principal.
export function issueSelection(trust: Trust, grant: Review, roster: Roster, rosterDigest: string, signer: KeyObject) {
  try {
    const copy = structuredClone(grant);
    check(digest(roster) === rosterDigest);
    assessmentTerms(copy, roster);
    return issueReview(trust, copy, signer);
  } catch { return null; }
}

type Ports = NonNullable<Parameters<typeof openReview>[0]>;
type Broker = {
  trust: Trust; verifier: KeyObject; controls: Controls; roster: Roster; rosterDigest: string;
  generation: Ports["generation"]; inbox?: Ports["inbox"];
};

export async function assessSelection(input: Broker | undefined, sealed: Ticket, signed: Permit, cancel: AbortSignal) {
  try {
    check(input && typeof sealed.body === "string" && Buffer.byteLength(sealed.body) <= 65536);
    const ticket = structuredClone(sealed);
    const grant: Review = JSON.parse(ticket.body);
    const { trust, controls, verifier, generation, inbox } = input;
    check(trust.mode === "isolated-emulator" && digest(grant) === trust.approvedDigest &&
      digest(input.roster) === input.rosterDigest && !Object.values(controls.verification).some(k => verifier.equals(k)));
    const { operation, scope, budget } = assessmentTerms(grant, input.roster);
    const signal = AbortSignal.any([cancel, trust.revoked, controls.withdrawn]);
    let lease: Lease | null = null;
    const bank = {
      async consume(key: string, expires: number) {
        check(!lease && key === digest(["tw-zone-review/v2", grant.approval]) && expires === grant.selection.expires &&
          signed.decision.issued >= grant.selection.issued && signed.decision.expires <= expires);
        lease = await admit(controls, signed, "assess", scope, operation, grant.revision, budget, signal);
        return !!lease;
      },
    };
    const current = () => { check(lease); lease.current(); };
    const access = await openReview({ trust, verifier, generation, bank, current, inbox }, ticket, signal);
    check(access);
    current();
    const result = await access.assess();
    current();
    return result;
  } catch { return { status: "denied" } as const; }
}
