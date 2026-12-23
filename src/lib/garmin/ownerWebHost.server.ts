import { dataPorts, hostTrust, loadHost, providerSecret } from "./ownerHost.server";
import { secret, signingKey } from "./ownerCloud.server";
import { firebaseOwner, webIdentity } from "./ownerWebIdentity.server";
import { database } from "./ownerDatabase.server";
import { digest, exact, requireR1 } from "./routineContracts.server";
import { ownerDatabase } from "./routineOwnerAuthority.server";
import { ownerHttps, type ProductionOwnerWeb } from "./routineProductionWeb.server";
import { verifySeal } from "./routineIssuer.server";
import type { Grants } from "../../../tools/garmin-private-worker/routineCommand.mts";

export async function loadWeb(signal: AbortSignal) {
  const trust = hostTrust();
  const { google, deploymentId, observedWeb } = webIdentity(trust);
  const host = await loadHost(trust, google, signal);
  const { pins, keys, admitted, refresh, rpc } = host;
  requireR1(host.deploymentId === deploymentId && observedWeb().sha === pins.webSha);
  const flags = () => ({
    GARMIN_R1_WEB: process.env.GARMIN_R1_WEB === "true",
    GARMIN_R1_READ: process.env.GARMIN_R1_READ === "true",
    GARMIN_GUARDED_WORKOUT_WRITES: process.env.GARMIN_GUARDED_WORKOUT_WRITES === "true",
    GARMIN_R1_WORKER: admitted() && process.env.GARMIN_R1_WORKER === "true",
    GARMIN_R1_DISPATCH: admitted() && process.env.GARMIN_R1_DISPATCH === "true",
    GARMIN_R1_PUBLISH: admitted() && process.env.GARMIN_R1_PUBLISH === "true",
  });
  const { firestore, read } = dataPorts(google);
  const [{ ports: release, renew }, signers] = await Promise.all([
    host.participate(firestore, signal),
    secret<{ dispatch: string; selection: string }>(google, "r1-owner-web", signal),
  ]);
  exact(signers, "dispatch selection");
  const canSend = () => Object.values(flags()).every(Boolean);
  const identity = () => webIdentity(trust).google;
  const ports: ProductionOwnerWeb = {
    ...release,
    kind: "production-owner-web/v1",
    observedWeb,
    flags,
    shared: database("(default)", digest(trust), identity),
    watch: database(ownerDatabase, digest(trust), identity),
    auth: () => firebaseOwner(trust),
    objectRead: read,
    selection: signingKey(signers.selection, keys.selection),
    dispatchKey: signingKey(signers.dispatch, keys.dispatch),
    async renew(parent) {
      await Promise.all([refresh(parent), renew(parent)]);
    },
    discovery: canSend()
      ? await providerSecret(host, "discovery", signal)
      : () => {
          throw Error("Closed");
        },
    async providerTransport(request) {
      await Promise.all([refresh(request.signal), renew(request.signal)]);
      requireR1(canSend() && release.current() && release.writers().payload.exclusiveThrough > host.now());
      return ownerHttps.providerTransport(request);
    },
    coverage: (pin, end, parent) => rpc("initial", { pin, end }, parent),
    async grants(selectionHash, pin, parent) {
      const grants = await rpc<Grants>("grants", { selectionHash, pin }, parent);
      exact(grants, "budget");
      const budget = verifySeal(grants.budget, "r1-acquisition-budget/v2", keys.budget);
      exact(budget, "pinHash requests bytes deadline");
      requireR1(
          budget.pinHash === digest(pin) &&
          budget.requests === 4 &&
          budget.bytes === 8388608 &&
          budget.deadline === pin.deadline,
      );
      return grants;
    },
    async witness(key, parent, guard) {
      await guard();
      const value = await rpc<Awaited<ReturnType<ProductionOwnerWeb["witness"]>>>("witness", { key }, parent);
      await guard();
      verifySeal(value, "witness", keys.witness);
      return value;
    },
    identityToken(audience, parent) {
      requireR1(audience === host.identify().audience && canSend());
      return google.id(audience, parent);
    },
    async sendOnce(request) {
      await Promise.all([refresh(request.signal), renew(request.signal)]);
      requireR1(
        canSend() &&
          request.url === host.identify().audience + "/r1/run" &&
          release.writers().payload.exclusiveThrough > host.now(),
      );
      return ownerHttps.sendOnce(request);
    },
  };
  return { pins, ports };
}
