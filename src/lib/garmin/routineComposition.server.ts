import { createPublicKey, type KeyObject } from "node:crypto";
import { boundRoutineContext, type RoutineRegistry } from "./routineRuntime.server";
import { createDiscovery } from "./routineDiscovery.server";
import { createRoutineRead } from "./routineRead.server";
import { createStatus } from "./routineStatus.server";
import { settlement } from "./routineVisibility.server";
import { reserveAndExecute } from "./routineReservation.server";
import { requireR1 } from "./routineContracts.server";
import { discoveryPort, type ProviderPort } from "./routineProvider.server";

// Explicit server capabilities. Keep the witness signing key, deployment root,
// provider import credential and object create access out of the Web registry.
export function composeRoutine(
  input: Pick<RoutineRegistry, "authority" | "context" | "origin" | "flags" | "auth" | "current" | "subscribe" | "renew"> & {
    membership?: import("./routineMembership.server").RoutineMembership;
    selection: KeyObject;
    discover: ProviderPort;
    reader: Parameters<typeof createRoutineRead>[1];
    clear: Parameters<typeof createRoutineRead>[3];
    witness: Parameters<typeof settlement>[1];
    dispatch: Parameters<typeof reserveAndExecute>[3];
  },
): RoutineRegistry {
  const {
    context,
    authority,
    origin,
    flags,
    auth,
    current,
    subscribe,
    reader,
    clear,
    selection,
    discover,
    witness,
    dispatch,
  } = input;
  const { keys } = authority;
  requireR1(selection.type === "private" && createPublicKey(selection).equals(keys.selection));
  const c = boundRoutineContext(
    {
      ...context,
      enabled: () => context.enabled() && current() && flags().GARMIN_R1_WEB && flags().GARMIN_R1_READ,
    },
    authority,
  );
  const admit = {
    ...c,
    enabled: () => {
      const f = flags();
      return (
        c.enabled() &&
        f.GARMIN_R1_DISPATCH &&
        f.GARMIN_R1_PUBLISH &&
        f.GARMIN_R1_WORKER &&
        f.GARMIN_GUARDED_WORKOUT_WRITES
      );
    },
  };
  const { membership } = input;
  const read = createRoutineRead(c, reader, keys.witness, clear, membership);
  const settle = settlement(membership ? admit : c, witness, keys.witness);
  const control = createStatus(
    c,
    settle,
    async (id, signal) =>
      (await read(signal, { from: 0, through: Number.MAX_SAFE_INTEGER, offset: 0 }, id)).rows[0],
    membership,
  );
  const search = createDiscovery(admit, () => discoveryPort(admit, discover), selection);
  return {
    context: c,
    membership,
    origin,
    auth,
    flags,
    current,
    authority,
    authorityKey: keys.selection,
    subscribe,
    renew:input.renew,
    control,
    search,
    read,
    execute: (selected, signal) => reserveAndExecute(admit, selected, signal, dispatch, settle),
  };
}
