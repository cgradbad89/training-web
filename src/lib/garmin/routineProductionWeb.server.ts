import type { Firestore } from "@google-cloud/firestore";
import { createPublicKey, type KeyObject } from "node:crypto";
import { productionOwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { garminHttpsTransport, type GarminTransport } from "./client";
import { composeRoutine } from "./routineComposition.server";
import { digest, requireR1 } from "./routineContracts.server";
import { controlWatch } from "./routineFreshness.server";
import { routineMembership } from "./routineMembership.server";
import { ownerOrigin, verifyOwnerRelease, type OwnerPins, type OwnerRelease } from "./routineOwnerAuthority.server";
import type { ProviderPort } from "./routineProvider.server";
import type { RoutineRegistry } from "./routineRuntime.server";
import { authorize, issueCommand } from "../../../tools/garmin-private-worker/routineCommand.mts";
import { routineObjects, type Transport } from "../../../tools/garmin-private-worker/routineTransport.mts";

export type ProductionOwnerWeb = OwnerRelease & {
  kind: "production-owner-web/v1";
  observedWeb(): { sha: string; origin: string; project: string; environment: string };
  shared: Firestore;
  watch: Parameters<typeof controlWatch>[1];
  auth: NonNullable<RoutineRegistry["auth"]>;
  flags: RoutineRegistry["flags"];
  selection: KeyObject;
  dispatchKey: KeyObject;
  coverage: Parameters<typeof routineMembership>[3];
  renew?(signal:AbortSignal):Promise<void>;
  discovery: ProviderPort["credential"];
  providerTransport: GarminTransport;
  objectRead: Transport;
  grants: Parameters<typeof issueCommand>[5];
  witness: Parameters<typeof composeRoutine>[0]["witness"];
  identityToken(audience: string, signal: AbortSignal): Promise<string>;
  sendOnce(request: Request): Promise<Response>;
};

export const ownerHttps = {
  providerTransport: garminHttpsTransport,
  sendOnce: (request: Request) => fetch(request),
};

// Per request. Neither the release root nor the witness, budget, outdoor or
// import secrets are Web signing capabilities.
export function productionOwnerWeb(pins: OwnerPins, b: ProductionOwnerWeb) {
  requireR1(b.kind === "production-owner-web/v1" &&
    [b.observedWeb,b.flags,b.auth,b.grants,b.witness,b.discovery,b.providerTransport,b.objectRead,
      b.identityToken,b.sendOnce,b.watch.doc,b.shared.runTransaction].every(fn => typeof fn === "function"));
  const current = () => {
    const web = b.observedWeb();
    return b.current() === true && web.origin === ownerOrigin && web.sha === pins.webSha &&
      web.project === "prj_4SL79DFdWu56fzRrLSzxCQeA8fRd" && web.environment === "production" &&
      b.flags().GARMIN_R1_READ === true && b.flags().GARMIN_R1_WEB === true;
  };
  const release = verifyOwnerRelease(pins,{ ...b, current });
  const { context: c, authority } = release;
  const inventory = productionOwnerInventory(b.shared,release);
  inventory.guard();
  const { keys, deployment } = authority;
  requireR1(createPublicKey(b.dispatchKey).equals(keys.dispatch));
  const membership = routineMembership(c,inventory,keys,b.coverage);
  const { reader } = routineObjects(c.policy,b.objectRead,async () => { throw Error("Read only"); });
  const admit = { ...c, enabled() {
    const f = b.flags();
    return c.enabled() && f.GARMIN_R1_WORKER === true && f.GARMIN_R1_DISPATCH === true &&
      f.GARMIN_R1_PUBLISH === true && f.GARMIN_GUARDED_WORKOUT_WRITES === true;
  } };
  return composeRoutine({
    origin: ownerOrigin, context: c, authority, current, membership, reader,
    flags: b.flags, renew:b.renew, auth: b.auth, subscribe: controlWatch(c,b.watch), selection: b.selection,
    discover: { credential: b.discovery, sendOnce: b.providerTransport },
    witness: b.witness,
    clear: () => { throw Error("Membership required"); },
    async dispatch(pin, parent) {
      const remaining = pin.deadline - c.now();
      requireR1(admit.enabled() && remaining > 0 && remaining <= 30000);
      const signal = AbortSignal.any([parent,AbortSignal.timeout(remaining)]);
      const command = await issueCommand(admit,pin,signal,b.dispatchKey,membership.initial,b.grants);
      const { audience } = deployment.payload;
      const token = await b.identityToken(audience,signal);
      requireR1(/^[\w.-]{1,8192}$/.test(token));
      const state = await c.store.read();
      const attempt = authorize(c,state,command,keys);
      requireR1(!attempt.started && !state.paused && !state.held && !state.barrier);
      await membership.reserved(attempt);
      const body = JSON.stringify(command);
      requireR1(Buffer.byteLength(body) <= 24576 && digest(deployment.payload) === pins.releaseHash &&
        admit.enabled() && !signal.aborted && c.now() < pin.deadline);
      // Cloud Run consumes the serverless header. Preserve the original JWT
      // for independent signature and caller verification by the listener.
      const bearer = "Bearer " + token;
      const response = await b.sendOnce(new Request(audience + "/r1/run", {
        method: "POST", headers: { "content-type":"application/json", authorization:bearer,
          "x-serverless-authorization":bearer }, body, signal, cache:"no-store", credentials:"omit", redirect:"error",
      }));
      requireR1(!response.redirected && response.status === 202);
    },
  });
}
