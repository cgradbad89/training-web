import { digest, requireR1, exact, type Context, type Signed, type Release } from "./routineContracts.server";
import { verifySeal } from "./routineIssuer.server";
import { routineRelease } from "./routineOperationalHold.server";
import { routineEasternDay } from "./routineManualAdmission.server";
import { derive } from "./routinePrivateRows.server";
import {
  keySetHash, policyRoot,
  verifyDeployment,
  type Keys,
} from "./routineDeployment.server";

export type Permit = {
  previous: string;
  next: string;
  fence: number;
  version: number;
  validFrom: number;
  expires: number;
};
// Offline operator capability. Neither a worker invocation nor a Web route can
// create this grant. The old policy may have expired, but never overlaps the new.
export function rearm(
  previous: Context,
  next: Context,
  keys: Keys,
  prior: Signed<Release>,
  deployment: Signed<Release>,
  observe: () => Release,
  permit: Signed<Permit>,
  signal: AbortSignal,
) {
  const a = previous.policy,
    b = next.policy;
  const approval = structuredClone(permit);
  function validate() {
    signal.throwIfAborted();
    const old = verifySeal(prior, "deployment", keys.root);
    const r = verifyDeployment(next, deployment, keys, observe());
    const grant = verifySeal(approval, "rearm", keys.recovery);
    exact(grant, "previous next fence version validFrom expires");
    const t = next.now();
    requireR1(
      previous.enabled() &&
        previous.store.database === a.database &&
        old.mode === r.mode &&
        old.policyRoot === policyRoot(a) &&
        old.project === r.project &&
        digest(old) === a.deploymentHash &&
        old.keySetHash === keySetHash(keys) &&
        grant.previous === digest(a) &&
        grant.next === digest(b) &&
        a.accountDigest === b.accountDigest &&
        a.ownerUid === b.ownerUid &&
        a.accountLineage === b.accountLineage &&
        a.cutoverMs === b.cutoverMs &&
        a.namespace === b.namespace &&
        a.bucket === b.bucket &&
        a.prefix === b.prefix &&
        a.database === b.database &&
        a.bindingRevision === b.bindingRevision &&
        a.epoch !== b.epoch &&
        /^[\w-]{1,128}$/.test(b.epoch) &&
        a.endsAt <= b.opensAt &&
        b.opensAt <= t &&
        b.endsAt - b.opensAt <= 604800000 &&
        [grant.validFrom, grant.expires, b.opensAt, b.endsAt, t].every(Number.isSafeInteger) &&
        grant.validFrom <= t &&
        t < Math.min(b.endsAt, b.grantExpiry, grant.expires) &&
        grant.expires - grant.validFrom <= 30000,
    );
    return grant;
  }
  const g = validate();
  return previous.store.once(validate, (s) => {
    const released = routineRelease(s.guard, a.ownerUid);
    requireR1(
      s.policyHash === g.previous &&
        s.fence === g.fence &&
        s.version === g.version &&
        !s.active &&
        !s.barrier &&
        (!s.held || (released && s.commands[released.commandKey]?.quarantine && s.paused)) &&
        (released || digest(s.guard) === digest({ state: "ready", ownerUid: a.ownerUid, sequence: 0 })) &&
        next.now() >= s.lastMs &&
        Number.isSafeInteger(s.fence + 1),
    );
    s.version++;
    s.fence++;
    s.current = null;
    s.latest = null;
    s.paused = false;
    s.held = false;
    s.policyHash = g.next;
    s.lastMs = next.now();
    s.transition = {
      carryDay: routineEasternDay(b.opensAt),
      previous: g.previous,
      next: g.next,
      epoch: derive("epoch", b.ownerUid, b.epoch),
      approval: digest(approval),
      fence: s.fence,
    };
  });
}
