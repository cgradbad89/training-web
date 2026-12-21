import { productionOwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { ownerCaller } from "../../../tools/garmin-private-worker/ownerCaller.mts";
import { selectedAttempt } from "../../../tools/garmin-private-worker/routineCommand.mts";
import { createReceiptIssuer } from "../../../tools/garmin-private-worker/routineReceipt.mts";
import { routineObjects } from "../../../tools/garmin-private-worker/routineTransport.mts";
import {
  canonical,
  deadline,
  now,
  publicKey,
  readBounded,
  secret,
  signingKey,
  type Google,
} from "./ownerCloud.server";
import { observeExclusion } from "./ownerObservation.server";
import { database } from "./ownerDatabase.server";
import {
  dataPorts,
  loadHost,
  roles,
  target,
  type Host,
  type Method,
  type Role,
  type Trust,
} from "./ownerHost.server";
import { check, digest, exact, requireR1, type Signed } from "./routineContracts.server";
import { seal, verifySeal } from "./routineIssuer.server";
import type { RoutineDispatchPin } from "./routineManualComposition.server";
import { routineMembership } from "./routineMembership.server";
import type { Participation } from "./routineOwnerAuthority.server";
import { ownerGrantIssuer } from "./routineOwnerGrants.server";
import { isolationBasis, type Isolation } from "./routineRecovery.server";

import { maxOutdoorRequest, type OutdoorRequest } from "./routineOutdoor.server";
import { issueOutdoor } from "../../../tools/garmin-private-worker/ownerAssessment.mts";

type Input = {
  participation: Record<string, never>;
  initial: { pin: RoutineDispatchPin; end: number };
  exact: { pin: RoutineDispatchPin; end: number };
  reservation: { key: string; nonce: string };
  grants: { pin: RoutineDispatchPin; selectionHash: string };
  outdoor: OutdoorRequest;
  witness: { key: string };
  isolation: { key: string };
};
type RequestBody = {
  [M in Method]: { method: M; input: Input[M]; nonce: string; releaseHash: string; at: number };
}[Method];
const allowed: Record<Method, (keyof Trust["callers"])[]> = {
  participation: ["worker", "web", "coverage", "witness", "budget", "outdoor", "recovery"],
  initial: ["web"],
  reservation: ["worker"],
  exact: ["worker"],
  grants: ["web"],
  outdoor: ["worker"],
  witness: ["web"],
  isolation: ["operator"],
};
async function issue(host: Host, q: RequestBody, signal: AbortSignal, worker: boolean) {
  const { google, pins, keys, policy, admitted } = host;
  if ("key" in q.input) requireR1(typeof q.input.key === "string" && /^[a-f0-9]{64}$/.test(q.input.key));
  const role = target[q.method];
  const raw = await secret<{ key: string }>(google, "r1-owner-" + role + "-key", signal);
  exact(raw, "key");
  const key = signingKey(raw.key, role === "writer" ? pins.writerKey : keys[role]);
  const { firestore, read } = dataPorts(google);
  if (q.method === "participation") {
    requireR1(JSON.stringify(q.input) === "{}");
    await observeExclusion(host, signal, !worker && host.admitted());
    const status = host.status(),
      issuedMs = now();
    // Both effective fencing and the commit drain were independently attested.
    // No local inventory observation can extend the signed exclusion deadline.
    const proof = seal<Participation>(
      "r1-owner-writers/v1",
      {
        releaseHash: pins.releaseHash,
        ownerUid: pins.ownerUid,
        generation: pins.generation,
        issuedMs,
        exclusiveThrough: Math.min(issuedMs + 30000, status.expires),
        clientsFenced: status.bypassDenied,
        privilegedGuarded: status.privilegedGuarded,
        legacyDrained: true,
      },
      key,
    );
    host.bind(firestore, () => proof);
    return proof;
  }
  requireR1(q.method === "isolation" ? !admitted() : admitted());
  const { authority } = await host.participate(firestore, signal);
  const c = authority.context;
  const s = await c.store.read();
  if (q.method === "isolation") {
    exact(q.input, "key");
    check(c, s, signal, Infinity, true);
    const fact = await secret<Signed<Isolation>>(google, "r1-owner-stopped", signal);
    const proof = verifySeal(fact, "r1-owner-stopped/v1", publicKey(host.trust.observer));
    exact(proof, "basis stoppedAt sealedAt stopDigest orphanInventory expires");
    requireR1(
      [proof.stoppedAt, proof.sealedAt, proof.expires].every(Number.isSafeInteger) &&
        proof.basis === isolationBasis(s, q.input.key) &&
        proof.stoppedAt < proof.sealedAt &&
        proof.sealedAt <= now() &&
        now() < proof.expires &&
        proof.expires - proof.sealedAt <= 30000 &&
        proof.stopDigest !== proof.orphanInventory &&
        [proof.orphanInventory, proof.stopDigest].every((h) => /^[a-f0-9]{64}$/.test(h)),
    );
    return seal("isolate", proof, key);
  }
  check(c, s, signal, Infinity);
  if (q.method === "outdoor") return issueOutdoor(c,keys,key,q.input,signal);
  if (q.method === "witness") {
    exact(q.input, "key");
    const id = q.input.key,
      a = s.commands[id];
    async function guard() {
      const rows = await c.store.read();
      check(c, rows, signal, a.ticket.cutoff);
      requireR1(
        admitted() &&
          rows.active === id &&
          rows.fence === a.ticket.fence &&
          a.publication &&
          !a.receipt &&
          digest(rows.commands[id]) === digest(a),
      );
    }
    await guard();
    const { reader } = routineObjects(policy, read, async () => {
      throw Error("Read only");
    });
    const proof = await createReceiptIssuer(c, reader, key, keys.witness)(id, signal, guard);
    await guard();
    return proof;
  }
  if (q.method === "reservation") {
    exact(q.input, "key nonce");
    const db = database("(default)", host.trust.callers.coverage.email, () => google);
    return routineMembership(c, productionOwnerInventory(db, authority), keys, key).attestReservation(
      q.input.key,
      q.input.nonce,
      signal,
    );
  }
  const { pin } = q.input;
  exact(pin, "ticket executionTarget deadline");
  const { a, selection } = selectedAttempt(s, pin);
  requireR1(
    pin.executionTarget === policy.target &&
      a.ticket.epoch === policy.epoch &&
      digest(a.ticket) === digest(pin.ticket) &&
      pin.deadline > now() &&
      pin.deadline <= now() + 30000,
  );
  if (q.method === "initial" || q.method === "exact") {
    exact(q.input, "pin end");
    requireR1(Number.isSafeInteger(q.input.end) && (q.method === "initial" ? !a.dispatched : !!a.started));
    const db = database("(default)", host.trust.callers.coverage.email, () => google);
    const membership = routineMembership(c, productionOwnerInventory(db, authority), keys, key);
    return membership[q.method](pin, q.input.end, signal);
  }
  exact(q.input, "selectionHash pin");
  const { selectionHash } = q.input;
  requireR1(!a.dispatched && !a.started && digest(selection) === selectionHash);
  const spending = verifySeal(
    await secret<Signed<{ releaseHash: string; limits: string; expires: number }>>(
      google,
      "r1-owner-spending",
      signal,
    ),
    "r1-owner-spending/v1",
    pins.root,
  );
  exact(spending, "releaseHash limits expires");
  return ownerGrantIssuer(
    authority,
    key,
    () =>
      !signal.aborted &&
      admitted() &&
      spending.releaseHash === pins.releaseHash &&
      spending.limits === digest(policy.limits) &&
      Number.isSafeInteger(spending.expires) &&
      pin.deadline <= spending.expires &&
      spending.expires <= policy.endsAt,
  )(selectionHash, pin);
}

// One role per runtime identity and secret ACL. Never route on a caller-supplied URL.
export function issuerHandler(role: Role, trust: Trust, google: Google) {
  requireR1(roles.includes(role));
  const audience = trust.endpoints[role];
  return async (request: Request) => {
    const headers = { "cache-control": "private, no-store" };
    try {
      const signal = deadline(request.signal, 5000);
      const auth = request.headers.get("authorization") ?? "";
      requireR1(
        request.url === audience + "/r1/issue" &&
          request.method === "POST" &&
          request.headers.get("content-type") === "application/json" &&
          !request.headers.has("content-encoding") &&
          /^Bearer [\w.-]{1,8192}$/.test(auth),
      );
      const q = canonical<RequestBody>(await readBounded(request.body, signal, role==="outdoor" ? maxOutdoorRequest : 24576));
      exact(q, "method nonce releaseHash at input");
      requireR1(
        Object.hasOwn(target, q.method) &&
          target[q.method] === role &&
          /^[\w-]{43}$/.test(q.nonce) &&
          Number.isSafeInteger(q.at) &&
          q.at <= now() &&
          now() < q.at + 5000,
      );
      const token = auth.slice(7);
      const email = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).email;
      const caller = allowed[q.method].map((name) => trust.callers[name]).find((c) => c.email === email);
      requireR1(caller);
      const identity = await ownerCaller(
        {
          audience,
          subject: caller.subject,
          invokerPrincipal: caller.email,
          issuer: "https://accounts.google.com",
        },
        now,
        fetch,
      )(token, audience, signal);
      const host = await loadHost(trust, google, signal);
      requireR1(host.pins.releaseHash === q.releaseHash);
      const value = await issue(host, q, signal, caller === trust.callers.worker);
      await host.refresh(signal);
      requireR1(identity.expires > now() && now() < q.at + 5000 && host.current());
      return Response.json({ nonce: q.nonce, releaseHash: q.releaseHash, value }, { headers });
    } catch {
      return new Response(null, { status: 403, headers });
    }
  };
}

export async function recoveryEvidence(host: Host, key: string, signal: AbortSignal) {
  requireR1(!host.admitted());
  const proof = await host.rpc<Signed<Isolation>>("isolation", { key }, signal);
  const value = verifySeal(proof, "isolate", host.keys.recovery);
  exact(value, "basis stoppedAt sealedAt stopDigest orphanInventory expires");
  requireR1(value.expires > now());
  return proof;
}
