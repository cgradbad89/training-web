import { digest, exact, opaqueRef, requireR1, type Signed } from "../../src/lib/garmin/routineContracts.server";
import { singleAttempt } from "./routineTransport.mts";
import { ownerReadTransports, verifyOwnerRelease, type OwnerPins, type OwnerRelease } from "../../src/lib/garmin/routineOwnerAuthority.server";
import { verifySeal } from "../../src/lib/garmin/routineIssuer.server";
import { garminHttpsTransport } from "../../src/lib/garmin/client";
import { ownerCaller } from "./ownerCaller.mts";
import { qualifyOwnerSdk } from "./ownerSdk.mts";
import { startRoutine } from "./routineStartup.mts";

type Input = Parameters<typeof startRoutine>[0];
export type ProductionOwnerWorker = OwnerRelease & Pick<Input,
  "catalog" | "cover" | "readObject" | "createObject" | "provider"> & {
  kind: "production-owner-worker/v1";
  pins: OwnerPins;
  outdoor: import("../../src/lib/garmin/routineOutdoor.server").OutdoorPort;
  googleKeys: typeof fetch;
  reservation(commandKey: string, nonce: string, signal: AbortSignal): Promise<Signed<{
    nonce: string; releaseHash: string; ticketHash: string; fenceRevision: string;
  }>>;
};

type Access = Parameters<typeof singleAttempt>[1];
export function ownerWorkerTransports(datastore: Access, read: Access, create: Access,
  credential: Input["provider"]["credential"]) {
  const { firestore,objectRead } = ownerReadTransports(datastore,read);
  requireR1(typeof create === "function" && typeof credential === "function");
  return { firestore, readObject:objectRead, createObject:singleAttempt("storage.googleapis.com",create),
    googleKeys:fetch, provider:{ credential, sendOnce:garminHttpsTransport } };
}

export async function registerProductionWorker(b: ProductionOwnerWorker, stop: AbortSignal) {
  stop.throwIfAborted();
  requireR1(b.kind === "production-owner-worker/v1" && !("decoder" in b) &&
    [b.googleKeys,b.catalog.currentFence,b.catalog.historical,b.catalog.suppressed,b.cover,
      b.outdoor,b.reservation,b.provider.credential,b.provider.sendOnce,b.readObject,b.createObject]
      .every(fn => typeof fn === "function"));
  const { pins, catalog } = b;
  requireR1(catalog.current === pins.claimVersion && catalog.keys.has(catalog.current) &&
    catalog.keys.size <= 16 && [...catalog.keys.values()].every(k => k instanceof Uint8Array && k.byteLength >= 32));
  const { context, authority } = verifyOwnerRelease(pins,{ ...b, current: () => !stop.aborted && b.current() });
  await qualifyOwnerSdk();
  requireR1(context.enabled());
  // Do not forward arbitrary input properties (especially a decoder or
  // custom publication function) to the private execution runtime.
  return startRoutine({
    ...authority, context, catalog, outdoor:b.outdoor, verifyToken: ownerCaller(authority.deployment.payload,context.now,b.googleKeys), cover: b.cover, provider: b.provider,
    readObject: b.readObject, createObject: b.createObject,
    async reserved(a) {
      const remaining = a.ticket.cutoff - context.now();
      requireR1(context.enabled() && remaining > 0 && remaining <= 30000 && a.dispatched);
      const nonce = opaqueRef();
      const signal = AbortSignal.any([stop,AbortSignal.timeout(remaining)]);
      const proof = verifySeal(await b.reservation(a.ticket.commandKey,nonce,signal),
        "r1-owner-reservation/v1",authority.keys.coverage);
      exact(proof,"nonce releaseHash ticketHash fenceRevision");
      requireR1(proof.nonce === nonce && proof.releaseHash === pins.releaseHash &&
        proof.ticketHash === digest(a.ticket) &&
        proof.fenceRevision === a.dispatched.payload.evidence.payload.fenceRevision &&
        context.enabled() && !signal.aborted && context.now() < a.ticket.cutoff);
    },
  },stop);
}
