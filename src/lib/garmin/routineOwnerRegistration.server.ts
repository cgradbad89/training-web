import { AsyncLocalStorage } from "node:async_hooks";
import { createPublicKey, type KeyObject } from "node:crypto";
import { composeRoutine } from "./routineComposition.server";
import { digest, requireR1 } from "./routineContracts.server";
import { verifyDeployment } from "./routineDeployment.server";
import { firstRoutineManualLimits } from "./routineManualAdmission.server";
import { routineMembership } from "./routineMembership.server";
import type { RoutineRegistry } from "./routineRuntime.server";
import type { OwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { issueCommand, type Invocation } from "../../../tools/garmin-private-worker/routineCommand.mts";

type Resolver = (signal: AbortSignal) => Promise<RoutineRegistry | undefined>;
const registrations = new AsyncLocalStorage<Resolver>();
export const ownerRegistration = () => registrations.getStore();

type Binding = Omit<Parameters<typeof composeRoutine>[0],"dispatch"|"membership"|"clear"> & {
  kind: "owner-sync/v1";
  inventory: OwnerInventory;
  // Independently pinned by the host. Never taken from HTTP or the environment.
  releaseHash: string;
  coverage: KeyObject;
  dispatchKey: KeyObject;
  grants: Parameters<typeof issueCommand>[5];
  invoke(command: Invocation, signal: AbortSignal): Promise<void>;
};

// This candidate accepts the isolated issuer only. No production binding or
// fallback to a December grant. Scope the selected dependencies to the server
// request chain so concurrent registrations never share read evidence.
export function withOwnerSync<T>(b: Binding, run: () => T) {
  const conflict = !!ownerRegistration();
  return registrations.run(async signal => {
    try {
      signal.throwIfAborted();
      const { context, authority, releaseHash, inventory, flags } = b;
      const { policy: p } = context;
      const current = () => {
        const deployment = verifyDeployment(context,authority.deployment,authority.keys,authority.identify());
        inventory.guard();
        return !conflict && b.kind === "owner-sync/v1" && b.current() === true && deployment.mode === "fixture" &&
          !context.trust && releaseHash === digest(deployment) && p.deploymentHash === releaseHash &&
          b.origin === "https://app.invalid" && p.database === "r1-fixture" &&
          p.opensAt <= context.now() && context.now() < Math.min(p.grantExpiry,p.endsAt) &&
          p.endsAt - p.opensAt <= firstRoutineManualLimits.epochMs &&
          (!p.limits || digest(p.limits) === digest(firstRoutineManualLimits)) &&
          [b.auth,b.subscribe,b.grants,b.invoke,b.witness,b.discover.credential,b.discover.sendOnce,
            b.reader.media,b.reader.metadata].every(port => typeof port === "function") && flags().GARMIN_R1_READ === true && flags().GARMIN_R1_WEB === true;
      };
      requireR1(current() && createPublicKey(b.dispatchKey).equals(authority.keys.dispatch));
      const c = { ...context, enabled: current };
      const membership = routineMembership(c,inventory,authority.keys,b.coverage);
      const admission = { ...c, enabled: () => current() && flags().GARMIN_R1_WORKER &&
        flags().GARMIN_R1_DISPATCH && flags().GARMIN_R1_PUBLISH && flags().GARMIN_GUARDED_WORKOUT_WRITES };
      const registry = composeRoutine({
        ...b, context: c, current, membership,
        clear: () => { throw Error("Owner reads require transaction evidence"); },
        async dispatch(pin,signal) {
          const command = await issueCommand(admission,pin,signal,b.dispatchKey,membership.initial,b.grants);
          requireR1(admission.enabled() && !signal.aborted && c.now() < pin.deadline);
          await b.invoke(command,signal);
        },
      });
      return registry;
    } catch { return undefined; }
  },run);
}
