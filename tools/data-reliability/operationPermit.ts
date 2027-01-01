import { verify, type KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { bounded, type Redemption } from "./reviewAuthority";

// No service, key or account registration. These roles belong to separately
// controlled custodians. Only public verifiers enter the mediator.
const roles = ["owner", "reviewer", "cost", "controller"] as const;
type Role = typeof roles[number];
export type Action = "assess" | "apply" | "reverse" | "verify" | "observe" | "delivery";
export type Budget = {
  documents: number; objects: number; bytes: number; writes: number; micros: number;
};
export type Decision = {
  mode: "isolated-emulator"; action: Action; scope: string; revision: string;
  operation: string; epoch: number; issued: number; expires: number;
  budget: Budget; incrementalMicros: 0; monthMicros: number; warningReviewed: boolean;
};
export type Permit = { decision: Decision; signatures: Record<Role, string> };
export type Controls = {
  verification: Record<Role, KeyObject>;
  // Returns the latest independently pinned decision. Never take the floor
  // from the mutable operational store or accept an operator-supplied fallback.
  floor(operation: string): { epoch: number; stamp: string } | null;
  withdrawn: AbortSignal;
  issuer: Redemption; witness: Redemption;
};
const hash = (x: string) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
export const decisionBytes = (role: Role, d: Decision) => Buffer.from(JSON.stringify(["tw-live/v1", role, d]));
export type Lease = { stop: AbortSignal; current(): void };

export async function admit(controls: Controls, signed: Permit, action: Action, scope: string,
  operation: string, revision: string, budget: Budget, cancel: AbortSignal): Promise<Lease | null> {
  try {
    const { decision: d, signatures } = structuredClone(signed);
    exact(d, "mode action scope revision operation epoch issued expires budget incrementalMicros monthMicros warningReviewed");
    exact(signatures, roles.join(" "));
    exact(d.budget, "documents objects bytes writes micros");
    check(d.mode === "isolated-emulator" && d.action === action && d.scope === scope && hash(scope) &&
      d.revision === revision && typeof revision === "string" && /^[0-9a-f]{40}$/.test(revision) &&
      d.operation === operation && hash(operation) && Number.isSafeInteger(d.epoch) && d.epoch > 0 &&
      Number.isSafeInteger(d.issued) && d.issued > 0 && Number.isSafeInteger(d.expires) &&
      d.expires > d.issued && d.expires - d.issued <= (action === "observe" ? 305000 : 60000));
    check(isDeepStrictEqual(d.budget, budget) && Object.values(budget).every(n => Number.isSafeInteger(n) && n >= 0) &&
      budget.documents <= 132 && budget.objects <= 22 && budget.bytes <= 33554432 && budget.writes <= 2 &&
      budget.micros > 0 && budget.micros <= 50000 && d.incrementalMicros === 0 &&
      Number.isSafeInteger(d.monthMicros) && d.monthMicros >= 0 && d.monthMicros + budget.micros < 8000000 &&
      typeof d.warningReviewed === "boolean" && (d.monthMicros + budget.micros < 5000000 || d.warningReviewed));
    const keys: KeyObject[] = [];
    for (const role of roles) {
      const key = controls.verification[role], signature = signatures[role];
      check(key.type === "public" && key.asymmetricKeyType === "ed25519" &&
        keys.every(k => !k.equals(key)) && typeof signature === "string" && /^[A-Za-z0-9_-]{86}$/.test(signature));
      const bytes = Buffer.from(signature, "base64url");
      check(bytes.toString("base64url") === signature && verify(null, decisionBytes(role, d), key, bytes));
      keys.push(key);
    }
    const { issuer, witness, withdrawn } = controls;
    check(issuer !== witness && withdrawn instanceof AbortSignal && cancel instanceof AbortSignal);
    const floor = controls.floor.bind(controls);
    const stamp = digest(d);
    let last = Date.now();
    check(d.issued <= last && last < d.expires);
    const stop = AbortSignal.any([cancel, withdrawn, AbortSignal.timeout(d.expires - last)]);
    const current = () => {
      const pin = floor(operation);
      const now = Date.now();
      check(!stop.aborted && pin && pin.epoch === d.epoch && pin.stamp === stamp &&
        Number.isSafeInteger(now) && now >= last && now < d.expires);
      last = now;
    };
    // Consume the same logical key across re-signing, crashes and epochs.
    // Either store alone prevents replay after rollback of the other. Both
    // must be durable and independent. An unknown response burns admission.
    current();
    const key = operation;
    for (const ledger of [issuer, witness]) {
      check(await bounded(ledger.consume(key, d.expires), stop) === true);
      current();
    }
    return Object.freeze({ stop, current });
  } catch { return null; }
}
