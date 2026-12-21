import type { KeyObject } from "node:crypto";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { bounded, readReference, select } from "@/app/api/garmin/workouts/manual/routeComposition";
import { check, requireR1, supervisedTarget, type Context } from "./routineContracts.server";
import type { createDiscovery } from "./routineDiscovery.server";
import type { createStatus } from "./routineStatus.server";
import type { createRoutineRead } from "./routineRead.server";
import type { reserveAndExecute } from "./routineReservation.server";
import { parseProviderJson, providerObject } from "./providerResponses";

import { verifyDeployment, type Keys } from "./routineDeployment.server";
import type { Signed, Release } from "./routineContracts.server";
export type WebAuthority = { keys: Keys; deployment: Signed<Release>; identify: () => Release };
export function boundRoutineContext(base: Context, authority: WebAuthority): Context {
  const { keys, deployment, identify } = authority;
  const enabled = () => {
    try {
      verifyDeployment(base, deployment, keys, identify());
      return true;
    } catch {
      return false;
    }
  };
  requireR1(enabled());
  return { ...base, enabled };
}
import { freshness, type Subscribe } from "./routineFreshness.server";
import { resolveSupervisedRoutine } from "./routineSupervisedRegistration.server";
type Action = "freshness" | "manual" | "discover" | "select" | "status" | "pause" | "history" | "detail";
export type RoutineRegistration =
  | RoutineRegistry
  | ((signal: AbortSignal) => Promise<RoutineRegistry | undefined>);
export type RoutineRegistry = {
  origin: string;
  context: Context;
  authority: WebAuthority;
  authorityKey: KeyObject;
  flags: () => Record<
    | "GARMIN_R1_WEB"
    | "GARMIN_R1_DISPATCH"
    | "GARMIN_R1_PUBLISH"
    | "GARMIN_R1_WORKER"
    | "GARMIN_R1_READ"
    | "GARMIN_GUARDED_WORKOUT_WRITES",
    boolean
  >;
  current: () => boolean;
  auth: Parameters<typeof verifyHubOwner>[1];
  subscribe?: Subscribe;
  renew?(signal:AbortSignal):Promise<void>;
  membership?: import("./routineMembership.server").RoutineMembership;
  search: ReturnType<typeof createDiscovery>;
  control: ReturnType<typeof createStatus>;
  read: ReturnType<typeof createRoutineRead>;
  execute: (
    selected: Parameters<typeof reserveAndExecute>[1],
    signal: AbortSignal,
  ) => ReturnType<typeof reserveAndExecute>;
};
const reply = (status: number, body: unknown) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff" },
  });
const opaque = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
async function body(request: Request, signal: AbortSignal) {
  const reader = request.body?.getReader();
  requireR1(reader);
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const item = await bounded(reader.read(), signal);
      if (item.done) break;
      length += item.value.length;
      requireR1(length <= 512);
      chunks.push(item.value);
    }
    const n = request.headers.get("content-length");
    requireR1(n === null || n === String(length));
    return providerObject(
      parseProviderJson(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))),
    );
  } finally {
    void reader.cancel().catch(() => {});
  }
}
export function routineRoute(action: Action, registration?: RoutineRegistration) {
  const disabled = () => reply(404, action === "manual" ? { status: "disabled" } : { state: "disabled" });
  return async (request: Request) => {
    let sent = false;
    try {
      const r =
        typeof registration === "function"
          ? await registration(AbortSignal.any([request.signal, AbortSignal.timeout(5000)])).catch(() => undefined)
          : registration;
      if (!r) return disabled();
      const { context: c, origin, authorityKey } = r,
        p = c.policy;
      const admission = ["manual", "discover", "select"].includes(action);
      const enabled = () => {
        const { keys, deployment, identify } = r.authority;
        verifyDeployment(c, deployment, keys, identify());
        requireR1(authorityKey.equals(keys.selection));
        const f = r.flags();
        return (
          f.GARMIN_R1_WEB === true &&
          f.GARMIN_R1_READ === true &&
          (!admission ||
            (f.GARMIN_GUARDED_WORKOUT_WRITES === true &&
              f.GARMIN_R1_WORKER === true &&
              f.GARMIN_R1_PUBLISH === true &&
              f.GARMIN_R1_DISPATCH === true))
        );
      };
      if (
        !r.current() ||
        !c.enabled() ||
        !enabled() ||
        !r.auth ||
        !(c.trust
          ? Object.isFrozen(c.trust) &&
            c.trust.releaseHash === p.deploymentHash &&
            (p.database === "training-garmin-private" || p.database === supervisedTarget.database) &&
            origin === c.trust.webOrigin &&
            new URL(origin).origin === origin &&
            origin.startsWith("https://")
          : origin === "https://app.invalid" && p.database === "r1-fixture") ||
        c.store.database !== p.database ||
        p.endsAt - p.opensAt > 7 * 86400000 ||
        p.endsAt <= p.opensAt ||
        ![p.opensAt, p.endsAt, p.cutoverMs, p.grantExpiry].every(Number.isSafeInteger) ||
        ![p.ownerUid, p.epoch, p.namespace, p.accountLineage, p.bindingRevision, p.target].every((x) =>
          /^[\w-]{1,128}$/.test(x),
        ) ||
        !/^[a-f0-9]{64}$/.test(p.deploymentHash) ||
        authorityKey.type !== "public" ||
        authorityKey.asymmetricKeyType !== "ed25519"
      )
        return disabled();
      const path = "/api/garmin/workouts/manual" + (action === "manual" ? "" : "/" + action);
      const h = request.headers;
      if (
        request.method !== "POST" ||
        request.url !== origin + path ||
        h.get("origin") !== origin ||
        (h.has("sec-fetch-site") && h.get("sec-fetch-site") !== "same-origin")
      )
        return reply(403, { state: "denied" });
      if (!/^Bearer [A-Za-z0-9_.~-]{1,8192}$/.test(h.get("authorization") ?? ""))
        return reply(401, { state: "denied" });
      const at = c.now(),
        entry = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      if (!Number.isSafeInteger(at) || at < p.opensAt || at >= Math.min(p.endsAt, p.grantExpiry))
        return disabled();
      const auth = await bounded(verifyHubOwner(request, r.auth), entry);
      if (!auth.ok || auth.uid !== p.ownerUid) return reply(auth.ok ? 403 : auth.status, { state: "denied" });
      if (h.get("content-type") !== "application/json" || h.has("content-encoding"))
        return reply(400, { state: "invalid" });
      let data;
      try {
        data =
          action === "manual" ? { selectionRef: await readReference(request, entry) } : await body(request, entry);
      } catch {
        return reply(400, { state: "invalid" });
      }
      const keys = Object.keys(data).sort().join(",");
      const now = c.now();
      if (!enabled() || !r.current() || !c.enabled()) return disabled();
      requireR1(now >= at && now < at + 5000 && !entry.aborted);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30000)]);
      async function read(range: Parameters<RoutineRegistry["read"]>[1], id?: string) {
        const result = await r!.read(signal, range, id);
        const owner = await bounded(verifyHubOwner(request, r!.auth), signal);
        requireR1(owner.ok && owner.uid === p.ownerUid && enabled() && r!.current() && c.enabled());
        const state = await c.store.read({ controlOnly: true });
        check(c, state, signal, Infinity, true);
        requireR1(state.version === result.version && !state.barrier);
        return result;
      }
      if (action === "freshness") {
        if (keys !== "" || !r.subscribe) return disabled();
        return freshness(
          c,
          r.subscribe,
          async () => {
            const owner = await verifyHubOwner(request, r.auth);
            return enabled() && r.current() && owner.ok && owner.uid === p.ownerUid;
          },
          request.signal,
          () => r.read.reconcile(request.signal),
          r.membership?.pulse,
          r.renew,
        );
        // The signal never grants provider access.
      }
      if (r.membership && admission) {
        const view = await r.membership.inventory.view();
        if (view.reviews) {
          const state = await c.store.read({controlOnly:true});
          check(c,state,entry,at+5000,true);
          return reply(409,{ state:"review", reviews:view.reviews, fence:state.fence });
        }
        requireR1(enabled() && r.current() && c.enabled() && !entry.aborted && c.now() < at + 5000);
      }
      let ref: string | null = null;
      if (
        action === "discover" &&
        keys === "intent" &&
        typeof data.intent === "string" &&
        uuid.test(data.intent)
      ) {
        sent = true;
        ref = await r.search.discover(data.intent, signal);
      } else if (
        action === "select" &&
        keys === "choiceRef" &&
        typeof data.choiceRef === "string" &&
        opaque.test(data.choiceRef)
      ) {
        return reply(200, { selectionRef: await r.search.select(data.choiceRef, entry) });
      } else if (action === "manual" && typeof data.selectionRef === "string") {
        const s = await bounded(c.store.read({ selection: data.selectionRef }), entry),
          t = check(c, s, entry, at + 5000);
        const q = Object.values(s.searches).find((x) => x.selection?.ref === data.selectionRef);
        requireR1(q?.selection);
        ref = q.ref;
        if (!q.key && !q.review) {
          const selected = select(
            q.selection.envelope,
            data.selectionRef,
            {
              origin,
              authorityKey,
              ownerUid: p.ownerUid,
              accountLineage: p.accountLineage,
              epoch: p.epoch,
              epochOpensAt: p.opensAt,
              epochEndsAt: p.endsAt,
              executionTarget: p.target,
            },
            t,
          );
          if (!enabled() || !r.current()) return disabled();
          if (!selected || s.current !== q.ref || entry.aborted) return reply(409, { state: "review" });
          sent = true;
          const result = await r.execute(selected, signal);
          if (result.status === "review" || result.status === "denied") return reply(409, { state: "review" });
        }
      } else if (
        action === "pause" &&
        keys === "fence" &&
        typeof data.fence === "number" &&
        Number.isSafeInteger(data.fence)
      ) {
        return reply(200, await r.control.pause(data.fence, entry));
      } else if (
        action === "history" &&
        keys === "from,offset,through,version" &&
        typeof data.from === "number" &&
        typeof data.through === "number" &&
        typeof data.offset === "number" &&
        (data.version === null || typeof data.version === "number")
      ) {
        return reply(
          200,
          await read({
            from: data.from,
            through: data.through,
            offset: data.offset,
            version: data.version ?? undefined,
          }),
        );
      } else if (
        action === "detail" &&
        keys === "workoutId" &&
        typeof data.workoutId === "string" &&
        uuid.test(data.workoutId)
      ) {
        return reply(200, await read({ from: 0, through: Number.MAX_SAFE_INTEGER, offset: 0 }, data.workoutId));
      } else if (
        action === "status" &&
        keys === "operationRef" &&
        (data.operationRef === null || (typeof data.operationRef === "string" && opaque.test(data.operationRef)))
      )
        ref = data.operationRef;
      else return reply(400, { state: "invalid" });
      const outcome = await r.control.status(ref, signal);
      if (r.membership) {
        const { reviews } = await r.membership.inventory.view();
        const owner = await bounded(verifyHubOwner(request, r.auth), signal);
        requireR1(owner.ok && owner.uid === p.ownerUid && r.current() && c.enabled());
        if (reviews) return reply(409,{ state: "review", fence: outcome.fence, reviews });
      }
      return reply(outcome.state === "pending" ? 202 : outcome.state === "review" ? 409 : 200, outcome);
    } catch {
      return sent ? reply(202, { state: "pending" }) : reply(503, { state: "unavailable" });
    }
  };
}
// The host selects a server binding before handling a request. A failed
// candidate never falls through to the historical supervised registration.
import { routeOwnerRegistration } from "./routineOwnerRegistration.server";
export const registeredRoutine: RoutineRegistration = async (signal) => {
  const selected = routeOwnerRegistration();
  return selected ? selected(signal) : resolveSupervisedRoutine(signal);
};
