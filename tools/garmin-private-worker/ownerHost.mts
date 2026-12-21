import {
  digest,
  exact,
  requireR1,
  type Coverage,
  type Signed,
} from "../../src/lib/garmin/routineContracts.server";
import { verifySeal } from "../../src/lib/garmin/routineIssuer.server";
import { binary, metadataGoogle, secret } from "../../src/lib/garmin/ownerCloud.server";
import {
  dataPorts,
  createPort,
  hostTrust,
  loadHost,
  providerSecret,
} from "../../src/lib/garmin/ownerHost.server";
import { garminHttpsTransport } from "../../src/lib/garmin/client";
import type { ProductionOwnerWorker } from "./ownerProduction.mts";

type CatalogRecord = { keys: Record<string, string>; suppressed: string[]; historical: string[] };
export async function loadWorker(signal: AbortSignal): Promise<ProductionOwnerWorker> {
  const trust = hostTrust();
  const google = metadataGoogle();
  const observation = await google.observe(signal);
  requireR1(observation.email === trust.callers.worker.email);
  const host = await loadHost(trust, google, signal);
  const { pins, admitted, rpc, refresh } = host;
  const release = host.identify();
  requireR1(
    admitted() &&
      observation.revision === release.revision &&
      observation.service === release.service &&
      observation.region === release.region,
  );
  const { firestore, read } = dataPorts(google);
  const [{ ports, authority }, credential, record] = await Promise.all([
    host.participate(firestore, signal),
    providerSecret(host, "import", signal),
    secret<CatalogRecord>(google, "r1-owner-catalog", signal),
  ]);
  exact(record, "keys suppressed historical");
  requireR1(
    digest(record) === host.status().catalogHash &&
      Array.isArray(record.suppressed) &&
      Array.isArray(record.historical) &&
      [...record.suppressed, ...record.historical].every((id) => typeof id === "string" && id),
  );
  const keys = new Map(
    Object.entries(record.keys).map(([v, bytes]) => {
      requireR1(/^[\w-]{1,128}$/.test(v));
      return [v, binary(bytes)];
    }),
  );
  const suppressed = new Set(record.suppressed.map((id) => id.toLowerCase()));
  const historical = new Set(record.historical.map((id) => id.toLowerCase()));
  let fence: Coverage | undefined;
  const create = createPort(google);
  return {
    ...ports,
    kind: "production-owner-worker/v1",
    pins,
    current: admitted,
    googleKeys: fetch,
    readObject: read,
    async createObject(q) {
      await refresh(q.signal);
      requireR1(admitted() && authority.context.enabled());
      return create(q);
    },
    provider: {
      credential,
      async sendOnce(request) {
        await refresh(request.signal);
        requireR1(admitted() && authority.context.enabled());
        return garminHttpsTransport(request);
      },
    },
    catalog: {
      keys,
      current: pins.claimVersion,
      // A match is a hard hold. Do not synthesize or disclose a historical parent.
      historical(id) {
        requireR1(!historical.has(id.toLowerCase()));
        return undefined;
      },
      suppressed: (id) => (suppressed.has(id.toLowerCase()) ? "held" : undefined),
      currentFence: (revision, snapshot) =>
        !!fence &&
        admitted() &&
        fence.fenceRevision === revision &&
        fence.snapshot === snapshot &&
        fence.expiresMs > host.now(),
    },
    outdoor: (input,parent) => rpc("outdoor",input,parent),
    reservation: (key, nonce, parent) => rpc("reservation", { key, nonce }, parent),
    async cover(pin, end, parent) {
      const proof = await rpc<Signed<Coverage>>("exact", { pin, end }, parent);
      fence = verifySeal(proof, "coverage", host.keys.coverage);
      return proof;
    },
  };
}
