import { digest, requireR1, type Context } from "./routineContracts.server";
import { prepareRoutineBlockedRecovery, verifyRoutineRecoveryApply } from "./routineBlockedRecovery.server";
import { createRoutineTerminalVerifier } from "./routineTerminalSettlement.server";

// Offline, privileged, independently authorized operation. A successful recovery
// quarantines this attempt permanently and pauses the owner. No dispatch or rearm.
export async function applyBlockedRecovery(
  c: Context,
  key: string,
  authority: Keys,
  release: Signed<Release>,
  evidence: unknown,
  approval: unknown,
  terminal: unknown,
  signal: AbortSignal,
) {
  const { ownerUid, accountLineage, target: executionTarget, bucket, prefix } = c.policy;
  const r = verifySeal(release, "deployment", authority.root);
  requireR1(digest(r) === c.policy.deploymentHash && r.keySetHash === keySetHash(authority));
  const keys = { witness: authority.recovery, apply: authority.root, terminal: authority.witness };
  const initial = await c.store.read(),
    a = initial.commands[key],
    now = c.now();
  requireR1(a && !a.quarantine && !a.withdrawn);
  const proof = prepareRoutineBlockedRecovery({
    ticket: a.ticket,
    ownerUid,
    accountLineage,
    executionTarget,
    envelope: evidence,
    key: keys.witness,
    now,
  });
  requireR1(proof);
  const permit = verifyRoutineRecoveryApply(
    approval,
    keys.apply,
    keys.witness,
    proof.proofDigest,
    proof.expiresAt,
    now,
  );
  requireR1(permit);
  // A fresh stopped-work permit can retire the exact previous reservation
  // beyond its cutoff. It cannot issue commands or extend acquisition.
  const guard = () => {
    signal.throwIfAborted();
    const t = c.now();
    requireR1(
      c.enabled() &&
        c.store.database === c.policy.database &&
        t >= now &&
        t < Math.min(now + 5000, permit.expiresAt, proof.expiresAt),
    );
    return t;
  };
  return c.store.once(guard, (s) => {
    const at = guard();
    requireR1(at >= s.lastMs && s.policyHash === digest(c.policy));
    s.lastMs = at;
    const current = s.commands[key],
      revs = s.controlRevisions;
    requireR1(
      revs &&
        !s.barrier &&
        current &&
        !current.withdrawn &&
        !current.quarantine &&
        current.reservationRevision &&
        !Object.values(s.commands).some((x) => x.quarantine?.permit === permit.permitDigest),
    );
    const revision = current.reservationRevision,
      p = current.publication;
    const verifier = createRoutineTerminalVerifier(
      (_, b, k, g) =>
        !!p && b === bucket && k === prefix + "private-import/" + p.binding && g === p.compact.generation,
    );
    const plan = proof.plan(
      {
        guard: { revision: revs.guard, value: s.guard },
        active: { revision: revs.active, value: { active: s.active, fence: s.fence } },
        command: { revision, value: current.ticket },
        claim: { revision, value: s.claims[current.ticket.claimKey] },
        publication: p && current.revision ? { revision: current.revision, value: p.terminal } : null,
      },
      terminal,
      (input) => verifier({ ...input, key: keys.terminal }),
      at,
      permit.expiresAt,
    );
    requireR1(
      plan &&
        (proof.needsPublication ? !!p : !current.dispatched && !current.started && !current.steps.length && !p),
    );
    current.quarantine = {
      proof: proof.proofDigest,
      permit: permit.permitDigest,
      at,
      disposition: String(plan.disposition),
    };
    s.guard = plan.proposedWrites.guard;
    s.active = plan.proposedWrites.active.active;
    s.current = null;
    s.tombstones.push(current.ref);
    s.paused = true;
    s.held = true;
    s.version++;
  });
}

// An abandoned send or a publication committed after cutoff can never be
// promoted to a timely terminal receipt. Both authorities must attest to the
// stopped writers and permanent isolation of all possible orphan generations.
import { verifySeal } from "./routineIssuer.server";
import {
  readRoutinePendingHold,
  pendingFingerprint,
  isRoutineGuardTransition,
} from "./routineOperationalHold.server";
import { firestoreRevisionInstant, millisecondInstant } from "./routineFirestoreTime.server";
import { keySetHash, type Keys } from "./routineDeployment.server";
import { exact, type Signed, type Release, type Ledger } from "./routineContracts.server";
export type Isolation = {
  basis: string;
  stoppedAt: number;
  sealedAt: number;
  stopDigest: string;
  orphanInventory: string;
  expires: number;
};
type Apply = { evidence: string; expires: number };
export function isolationBasis(s: Ledger, k: string) {
  const a = s.commands[k];
  if (!a) {
    requireR1(s.unreserved === k && !s.active && !s.barrier && s.controlRevisions);
    return digest(["r1/unreserved-isolation/v1", s.policyHash, s.fence, s.version, s.controlRevisions, s.guard]);
  }
  requireR1(
    a &&
      s.active === k &&
      s.fence === a.ticket.fence &&
      !s.barrier &&
      !a.receipt &&
      !a.withdrawn &&
      !a.quarantine &&
      s.controlRevisions &&
      a.reservationRevision,
  );
  return digest(["r1/permanent-isolation/v1", s.policyHash, s.fence, s.version, s.controlRevisions, a]);
}
export function isolateAttempt(
  c: Context,
  k: string,
  keys: Keys,
  release: Signed<Release>,
  proof: Signed<Isolation>,
  permit: Signed<Apply>,
  signal: AbortSignal,
) {
  const p = c.policy;
  const evidence = verifySeal(structuredClone(proof), "isolate", keys.recovery);
  const apply = verifySeal(structuredClone(permit), "apply-isolation", keys.root);
  exact(evidence, "basis stoppedAt sealedAt stopDigest orphanInventory expires");
  exact(apply, "evidence expires");
  const { stoppedAt, sealedAt, stopDigest, orphanInventory, expires } = evidence;
  const proofHash = digest(proof),
    permitHash = digest(permit);
  const now = c.now();
  const verify = () => {
    signal.throwIfAborted();
    const t = c.now(),
      r = verifySeal(release, "deployment", keys.root);
    requireR1(
      c.enabled() &&
        p.database === c.store.database &&
        r.keySetHash === keySetHash(keys) &&
        p.deploymentHash === digest(r) &&
        [now, t, stoppedAt, sealedAt, expires, apply.expires].every(Number.isSafeInteger) &&
        t >= now &&
        t < Math.min(now + 5000, expires, apply.expires) &&
        stoppedAt < sealedAt &&
        sealedAt <= now &&
        expires - sealedAt <= 30000 &&
        apply.expires <= expires &&
        apply.evidence === proofHash &&
        [stopDigest, orphanInventory].every((h) => /^[a-f0-9]{64}$/.test(h)) &&
        stopDigest !== orphanInventory,
    );
    return t;
  };
  verify();
  return c.store.once(verify, (s) => {
    const at = verify();
    requireR1(at >= s.lastMs && s.policyHash === digest(p) && evidence.basis === isolationBasis(s, k));
    const a = s.commands[k];
    const hold = readRoutinePendingHold(s.guard, p.ownerUid);
    requireR1(hold && hold.commandKey === k && stoppedAt > hold.validUntil);
    if (a)
      requireR1(
        stoppedAt > a.ticket.cutoff &&
          a.dispatched &&
          (!a.publication ||
            (firestoreRevisionInstant(a.revision)! >= millisecondInstant(a.ticket.cutoff) &&
              firestoreRevisionInstant(a.revision)! < millisecondInstant(stoppedAt))),
      );
    const next = {
      state: "reconciled" as const,
      ownerUid: p.ownerUid,
      sequence: hold.sequence,
      pendingDigest: pendingFingerprint(hold),
      commandKey: k,
      dispatchId: hold.dispatchId,
      proofDigest: proofHash,
      releaseBefore: apply.expires,
      ...(a ? { terminalFence: a.ticket.fence } : {}),
    };
    requireR1(isRoutineGuardTransition(s.guard, next, p.ownerUid, apply.expires));
    s.lastMs = at;
    s.guard = next;
    s.active = null;
    s.current = null;
    s.held = !!a;
    s.paused = true;
    s.version++;
    if (!a) {
      s.guardRetired = { command: k, permit: permitHash, proof: proofHash, at };
      s.tombstones.push(k);
      return;
    }
    a.quarantine = { permit: permitHash, proof: proofHash, at, disposition: "permanently-isolated" };
    s.tombstones.push(a.ref);
  });
}
