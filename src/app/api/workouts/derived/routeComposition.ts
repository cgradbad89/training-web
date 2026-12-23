import { standingInventoryMatches, type OwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { ownerOrigin } from "@/lib/garmin/routineOwnerAuthority.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { whileGuardedClientOpen } from "@/services/guardedClientDeadline";
import type { derivedService } from "@/services/workoutDerived.server";
export function derivedRoute(config?: {
  context?: import("@/lib/garmin/routineContracts.server").Context;
  standing?: OwnerInventory;
  origin: string;
  uid: string;
  enabled: () => boolean;
  auth: Parameters<typeof verifyHubOwner>[1];
  run: ReturnType<typeof derivedService>;
}) {
  const reply = (status: number, data: unknown = {}) =>
    Response.json(data, { status, headers: { "cache-control": "private, no-store" } });
  return async (request: Request) => {
    try {
      if (!config?.enabled() || !config.auth) return reply(404);
      const h = request.headers,
        signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      if (
        !(config.context?.trust
          ? config.context.enabled() &&
            config.context.policy.ownerUid === config.uid &&
            config.context.trust.releaseHash === config.context.policy.deploymentHash &&
            config.origin === config.context.trust.webOrigin &&
            Object.isFrozen(config.context.trust) &&
            new URL(config.origin).origin === config.origin &&
            config.origin.startsWith("https://")
          : config.standing
            ? standingInventoryMatches(config.standing) && config.origin === ownerOrigin &&
              config.uid === config.standing.session.ownerID
            : /^https:\/\/[a-z0-9.-]+\.invalid$/.test(config.origin)) ||
        request.url !== config.origin + "/api/workouts/derived" ||
        request.method !== "POST" ||
        h.get("origin") !== config.origin ||
        h.has("content-encoding") ||
        h.get("content-type") !== "application/json" ||
        (h.has("sec-fetch-site") && h.get("sec-fetch-site") !== "same-origin")
      )
        return reply(403);
      const owner = await whileGuardedClientOpen(signal, () => verifyHubOwner(request, config.auth));
      if (!owner.ok || owner.uid !== config.uid) return reply(403);
      const reader = request.body?.getReader();
      if (!reader) return reply(400);
      let n = 0;
      const chunks = [];
      try {
        for (;;) {
          const item = await whileGuardedClientOpen(signal, () => reader.read());
          if (item.done) break;
          n += item.value.length;
          if (n > 524288) return reply(413);
          chunks.push(item.value);
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      const payload = JSON.parse(raw);
      if (JSON.stringify(payload) !== raw) return reply(400);
      return reply(200, await config.run(owner.uid, payload, signal));
    } catch {
      return reply(409);
    }
  };
}

export async function guardedDerivedRoute(
  r: import("@/lib/garmin/routineRuntime.server").RoutineRegistry,
  db: import("firebase-admin/firestore").Firestore,
) {
  const { derivedStorage } = await import("@/services/workoutDerivedFirestore.server");
  const { derivedService } = await import("@/services/workoutDerived.server");
  const { context, read, origin, auth } = r;
  const enabled = () => context.enabled() && r.current() && r.flags().GARMIN_GUARDED_WORKOUT_WRITES;
  if (!enabled()) return derivedRoute();
  const derive = derivedService(derivedStorage(db, enabled, { context, read, membership: r.membership }));
  return derivedRoute({
    context,
    auth,
    origin,
    uid: context.policy.ownerUid,
    enabled,
    async run(uid, command, signal) {
      if (String(command.action) === "override" && r.membership) {
        const { ownerOverride } = await import("@/services/ownerWorkoutOverride.server");
        return ownerOverride(r,uid,command,signal);
      }
      return derive(uid,command,signal);
    },
  });
}


export async function standingDerivedRoute(
  authority: NonNullable<ReturnType<typeof import("@/services/workoutAuthority.server").workoutAuthority>>,
) {
  const { derivedStorage } = await import("@/services/workoutDerivedFirestore.server");
  const { derivedService } = await import("@/services/workoutDerived.server");
  const { standingOverride } = await import("@/services/ownerWorkoutOverride.server");
  const { inventory, current, auth, origin, uid } = authority;
  const derive = derivedService(derivedStorage(inventory.db, current, undefined, inventory));
  return derivedRoute({
    standing: inventory, auth, origin, uid, enabled: current,
    run: (owner, command, signal) => String(command.action) === "override"
      ? standingOverride(inventory, owner, command, () => !signal.aborted && current())
      : derive(owner, command, signal),
  });
}
