import { sign, verify, type KeyObject } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest, exact, requireR1 as check } from "@/lib/garmin/routineContracts.server";
import { firestoreRevisionInstant } from "@/lib/garmin/routineFirestoreTime.server";
import { charge, fits, meter, points, validate, type PointRequest, type Selection, type Source } from "./pointAdapter";

// Issuer-owned data. The operator never chooses paths, rates, membership or
// corrections. The exact authorization must come from a different principal.
export type Review = {
  selection: Selection;
  approval: string;
  revision: string;
  audience: string;
  controls: {
    head: string; checksum: string; settings: string; anchors: string;
    members: { workoutId: string; unique: true; withdrawn: false; override: string | null }[];
  };
};
export type Trust = {
  mode: "isolated-emulator"; project: string; source: Source; revision: string;
  audience: string; approval: string; approvedDigest: string; revoked: AbortSignal;
};
export type Ticket = { body: string; signature: string };
export type Redemption = {
  // Separate issuer-side control plane. Must be durable create-if-absent,
  // with the same approval key for all processes, even after an unknown ACK.
  consume(key: string, expires: number): Promise<boolean>;
};

export function reviewPlan(input: Review) {
  const { selection: s } = input;
  const root = "projects/" + s.project + "/databases/(default)/documents/users/" + s.source.owner + "/";
  const doc = (suffix: string, limit: number): PointRequest =>
    ({ kind: "document", name: root + suffix, limit });
  const shared = [doc("ownerWorkoutControl/d27", 131072), doc("settings/prefs", 32768)];
  const plan = [...shared];
  for (const target of s.targets) {
    const [claim, parent, receipt, object] = points(s, target);
    plan.push(claim, parent, receipt, doc("workoutOverrides/" + target.workoutId, 8192), object, parent);
  }
  plan.push(...shared);
  const reserved = meter();
  for (const p of plan) charge(reserved, p, s.rates);
  check(fits(reserved, s.caps));
  return { plan, reserved };
}

function approved(text: string, trust: Trust) {
  check(trust.mode === "isolated-emulator" && trust.revoked instanceof AbortSignal && !trust.revoked.aborted &&
    typeof text === "string" && Buffer.byteLength(text) <= 65536);
  const grant: Review = JSON.parse(text);
  exact(grant, "selection approval revision audience controls");
  const { selection: s, controls: c } = grant;
  check(JSON.stringify(grant) === text && digest(grant) === trust.approvedDigest &&
    typeof grant.approval === "string" && /^[a-f0-9]{64}$/.test(grant.approval) && grant.approval === trust.approval &&
    typeof grant.revision === "string" && /^[a-f0-9]{40}$/.test(grant.revision) && grant.revision === trust.revision &&
    typeof grant.audience === "string" && /^[a-f0-9]{64}$/.test(grant.audience) && grant.audience === trust.audience);
  validate(s, { ...trust, bucket: trust.project + ".invalid", manifestHash: trust.approvedDigest });
  const now = Date.now();
  check(Number.isSafeInteger(now) && s.issued <= now && now < s.expires);
  exact(c, "head checksum settings anchors members");
  const stamp = (v: string) => {
    const ns = firestoreRevisionInstant(v);
    return ns !== undefined && ns > BigInt(0) && ns <= BigInt(s.issued) * BigInt(1000000);
  };
  check(stamp(c.head) && stamp(c.settings) && [c.checksum, c.anchors].every(x =>
    typeof x === "string" && /^[0-9a-f]{64}$/.test(x)) &&
    Array.isArray(c.members) && c.members.length === s.targets.length);
  for (const [i, m] of c.members.entries()) {
    exact(m, "workoutId unique withdrawn override");
    check(m.unique === true && m.withdrawn === false && m.workoutId === s.targets[i].workoutId &&
      s.targets[i].membershipRevision === c.head && (m.override === null || stamp(m.override)));
  }
  reviewPlan(grant);
  return grant;
}

const message = (body: string) => Buffer.from("tw-zone-review/v2\n" + body);

// A sealed snapshot alone grants nothing. The issuer refuses to sign a
// different envelope even when its fields would otherwise be well formed.
export function issueReview(trust: Trust, snapshot: Review, key: KeyObject): Ticket | null {
  try {
    const body = JSON.stringify(snapshot);
    approved(body, trust);
    check(key.type === "private" && key.asymmetricKeyType === "ed25519");
    return Object.freeze({ body, signature: sign(null, message(body), key).toString("base64url") });
  } catch { return null; }
}

export async function redeemReview(trust: Trust, ticket: Ticket, verifier: KeyObject, bank: Redemption, signal: AbortSignal) {
  try {
    exact(ticket, "body signature");
    const { body, signature } = ticket;
    const grant = approved(body, trust);
    const { revoked } = trust;
    check(signal instanceof AbortSignal && !signal.aborted && verifier.type === "public" &&
      verifier.asymmetricKeyType === "ed25519" && typeof signature === "string" &&
      /^[A-Za-z0-9_-]{86}$/.test(signature));
    const bytes = Buffer.from(signature, "base64url");
    check(bytes.toString("base64url") === signature && verify(null, message(body), verifier, bytes));
    let last = Date.now();
    const { issued, expires } = grant.selection;
    check(last >= issued && last < expires);
    const abort = AbortSignal.any([signal, revoked, AbortSignal.timeout(expires - last)]);
    const current = () => {
      const now = Date.now();
      check(Number.isSafeInteger(now) && now >= last && now < expires && !abort.aborted);
      last = now;
    };
    current();
    const key = digest(["tw-zone-review/v2", grant.approval]);
    const spent = await bounded(bank.consume(key, expires), abort);
    current();
    check(spent === true && isDeepStrictEqual(grant, approved(body, trust)));
    return { grant, abort, current };
  } catch { return null; }
}

// Even an unresponsive port cannot release late evidence.
export function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(Error("Stopped"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
