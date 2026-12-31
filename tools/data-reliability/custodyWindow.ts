import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { canonicalParent } from "./zoneAssessment";
import { custody, recover, type Mandate } from "./zoneCustody";
import { admit, type Controls, type Permit } from "./operationPermit";
import type { Ledger } from "./reviewTransport";

// Only the sealed, independently restored vault can supply a recovery image.
// Reconstruct the typed parent for comparison, never for whole-document writes.
function restored(node: unknown, depth = 0): unknown {
  check(depth < 32);
  if (!Array.isArray(node)) {
    check(node === null || typeof node === "string" || typeof node === "boolean" || Number.isFinite(node));
    return node;
  }
  check(node.length === 2);
  const [tag, value] = node;
  if (tag === "timestamp") {
    check(typeof value === "string" && new Date(value).toISOString() === value);
    return new Date(value);
  }
  check(Array.isArray(value));
  if (tag === "array") return value.map(x => restored(x, depth + 1));
  check(tag === "map");
  return Object.fromEntries(value.map(pair => {
    check(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string");
    return [pair[0], restored(pair[1], depth + 1)];
  }));
}

export function proveRestore(primary: Ledger, backup: Ledger, seal: string) {
  check(primary !== backup && !primary.isTransaction && !backup.isTransaction);
  const c = recover(primary, seal);
  check(isDeepStrictEqual(c, recover(backup, seal)));
  const parent = restored(JSON.parse(c.parent));
  check(parent && typeof parent === "object" && !Array.isArray(parent) &&
    canonicalParent(parent as Record<string, unknown>) === c.parent &&
    !Object.hasOwn(parent, "d27HrZones"));
  return digest(["typed-restore/v1", seal, c.scope, c.parent]);
}

export type Exclusion = {
  window: string; scope: string; seal: string; action: Mandate["action"];
  claims: string; generation: string; membership: string; controls: string; fenceStamp: string;
  restored: string; pilot: string; previousVerification: string | null;
};
type Services = {
  primary: Ledger; restoredCopy: Ledger; controls: Controls;
  // Independent controller must attest all writers drained and keep the
  // exclusion continuously through reconciliation, including lost replies.
  current(): Exclusion | null;
  released: AbortSignal;
};
// Controller records this pin only after a separate verifier has observed
// the pilot and journal together. Its signature and live floor are mandatory.
export const pilotEvidence = (window: string, approval: string, pilot: string) =>
  digest(["pilot-verified/v1", window, approval, pilot, "applied"]);
export function custodyTerms(m: Mandate, lock: Exclusion) {
  const { stop: _stop, ...target } = m;
  void _stop;
  const writes = m.action === "verify" ? 0 : 2;
  return {
    scope: digest(["field-only/v1", target, lock]),
    operation: digest(["field-only/v1", m.approval, m.seal, m.action,
      m.action === "verify" ? m.fenceStamp : "once"]),
    budget: { documents: 7, objects: 0, bytes: 7 * 1048576, writes, micros: 14 + 5 * writes },
  };
}

export async function fencedAction(input: Services | undefined, request: Mandate, signed: Permit) {
  let pending = false;
  try {
    check(input && request.mode === "isolated-emulator");
    const { stop, ...fields } = request;
    const m = { ...structuredClone(fields), stop };
    const lock = structuredClone(input.current());
    check(lock);
    exact(lock, "window scope seal action claims generation membership controls fenceStamp restored pilot previousVerification");
    const { primary, restoredCopy, controls, released } = input;
    const current = input.current.bind(input);
    check(signed.decision.issued >= m.issued && signed.decision.expires <= m.expires);
    const { scope, operation, budget } = custodyTerms(m, lock);
    const lease = await admit(controls, signed, m.action, scope, operation, m.revision, budget,
      AbortSignal.any([released, stop]));
    check(lease);
    const guard = () => {
      lease.current();
      check(isDeepStrictEqual(current(), lock));
    };
    guard();
    const c = recover(primary, m.seal);
    const t = c.target;
    check(c.scope === lock.scope && lock.action === m.action && m.seal === lock.seal &&
      m.fenceStamp === lock.fenceStamp && typeof lock.window === "string" && /^[0-9a-f]{64}$/.test(lock.window) &&
      lock.claims === digest([t.claim, t.claimStamp, t.sourceRevision]) && lock.generation === digest(t.object) &&
      lock.membership === digest([t.membershipRevision, c.headChecksum, t.workoutId]) &&
      lock.controls === digest([c.settingsStamp, c.anchors, t.receiptStamp, null, false]) &&
      lock.restored === proveRestore(primary, restoredCopy, m.seal) &&
      typeof lock.pilot === "string" && /^[0-9a-f]{64}$/.test(lock.pilot) &&
      (lock.pilot === m.seal ? lock.previousVerification === null :
        lock.previousVerification === pilotEvidence(lock.window,m.approval,lock.pilot)));
    guard();
    pending = m.action !== "verify";
    const result = await custody({ ...m, stop: lease.stop }, m.action === "verify" ? restoredCopy : primary, guard);
    guard();
    return result;
  } catch { return pending ? "unknown" as const : "held" as const; }
}
