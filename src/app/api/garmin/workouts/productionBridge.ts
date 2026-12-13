/** Server-only, one-command bridge. An absent/invalid compiled release stays closed. */
import { createHash, createPrivateKey, createPublicKey, verify, type KeyObject } from "node:crypto";
import { getVercelOidcTokenSync } from "@vercel/oidc";
import { GarminFailure } from "@/lib/garmin/execution";
import { garminExecutionHeader } from "@/lib/garmin/manualWorkoutStatus";
import { createGarminManualWorkoutRoute } from "@/lib/garmin/manualWorkoutRoute";
import { createPrivateWorkerOwnerTransport } from "@/lib/garmin/privateWorkerOwnerTransport.server";
import { privateWorkerAudience, privateWorkerInvoker } from "@/lib/garmin/privateWorkerTransportIdentity.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { createTrainingWebGarminRoutes } from "./serverBridge";

const admissionWindowMs = 30_000;
const appOrigin = "https://training-web-rho.vercel.app";
export type ProductionAppRelease = Readonly<{
  ownerUid: string;
  commandId: string;
  dispatchId: string;
  cutoff: number;
  observeUntil: number;
  projectId: string;
  ownerId: string;
  permitSpkiSha256: string;
}>;

type Options = Readonly<{
  readPinnedOwnerUid(): string | undefined;
  // This complete envelope is supplied by reviewed server composition, never an environment flag or caller.
  approval?: Readonly<{ record: ProductionAppRelease; signature: Uint8Array; trustedRoot: KeyObject; permitKey: KeyObject }>;
  verifyOwner?: typeof verifyHubOwner;
  googleTransport?: typeof fetch;
  workerTransport?: typeof fetch;
}>;

export function productionAppReleaseBytes(record: ProductionAppRelease) {
  return Buffer.from(JSON.stringify(["training-web-garmin-production-app-v1", appOrigin,
    privateWorkerAudience, privateWorkerInvoker, record.ownerUid, record.commandId, record.dispatchId,
    record.cutoff, record.observeUntil, record.projectId, record.ownerId, record.permitSpkiSha256]));
}

const isProduction = () => process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production";

function obtainVercelAssertion(signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!isProduction()) throw new Error("Platform identity unavailable");
  return Promise.resolve(getVercelOidcTokenSync());
}

export function createProductionGarminRoutes(options: Options) {
  const { approval, readPinnedOwnerUid, verifyOwner = verifyHubOwner } = options;
  const closed = () => createTrainingWebGarminRoutes({ readPinnedOwnerUid, verifyOwner });
  if (!approval || !isProduction() || typeof window !== "undefined") return closed();
  try {
    const { signature, trustedRoot, permitKey } = approval;
    const record = Object.freeze({ ...approval.record });
    if (trustedRoot.type !== "public" || trustedRoot.asymmetricKeyType !== "ed25519" ||
        permitKey.type !== "private" || permitKey.asymmetricKeyType !== "ed25519" ||
        signature.byteLength !== 64 || !verify(null, productionAppReleaseBytes(record), trustedRoot, signature) ||
        /^__.*__$/.test(record.ownerUid) || readPinnedOwnerUid() !== record.ownerUid) {
      return closed();
    }
    // Compare only the derived public SPKI, never serialize private material.
    if (createHash("sha256").update(createPublicKey(permitKey).export({ format: "der", type: "spki" })).digest("hex") !== record.permitSpkiSha256 ||
        !Number.isSafeInteger(record.observeUntil) || Date.now() >= record.observeUntil) return closed();
    const verifiedOwner = new WeakMap<Request, { ok: true; uid: string }>();
    const transport = createPrivateWorkerOwnerTransport(record, {
      verifyOwner: async req => verifiedOwner.get(req) ?? { ok: false, status: 403, error: "Forbidden" },
      readPlatformAssertion: obtainVercelAssertion,
      permitSigningKey: permitKey,
      binding: {
        projectId: record.projectId, ownerId: record.ownerId,
        issuer: "https://oidc.vercel.com/folstromjohn-1883s-projects",
        vercelTokenAudience: "https://vercel.com/folstromjohn-1883s-projects",
        stsProviderAudience: "//iam.googleapis.com/projects/969397424975/locations/global/workloadIdentityPools/vercel-training-web/providers/vercel",
        runAudience: privateWorkerAudience, serviceAccount: privateWorkerInvoker,
      },
      googleTransport: options.googleTransport ?? fetch,
      workerTransport: options.workerTransport ?? fetch,
    });
    function handle(request: Request, method: "GET" | "POST") {
      if (!isProduction() || Date.now() >= record.observeUntil || readPinnedOwnerUid() !== record.ownerUid) return closed()[method](request);
      const route = createGarminManualWorkoutRoute({
        async verifyOwner(req) {
          const owner = await verifyOwner(req);
          if (!owner.ok) return owner;
          if (owner.uid !== record.ownerUid) return { ok: false, status: 403, error: "Forbidden" };
          verifiedOwner.set(req, owner);
          return owner;
        },
        origin: appOrigin,
        operations: () => ({
          ownerUid: record.ownerUid,
          status: () => transport.status(request),
          command: async action => {
            if (action !== "sync" || request.headers.has(garminExecutionHeader)) throw new GarminFailure("input");
            // The browser UUID was syntax-validated by the app route, but never supplies dispatch authority.
            if (Date.now() < record.cutoff - admissionWindowMs) return { state: "partial", issue: "review" };
            return transport.sync(request, { action, requestId: record.commandId });
          },
        }),
      });
      return route[method](request).finally(() => { verifiedOwner.delete(request); });
    }
    return { GET: (request: Request) => handle(request, "GET"), POST: (request: Request) => handle(request, "POST") };
  } catch {
    return closed();
  }
}

type AppRoutes = ReturnType<typeof createProductionGarminRoutes>;
const signedKeys = ["ownerUid", "commandId", "dispatchId", "cutoff", "observeUntil", "projectId", "ownerId", "permitSpkiSha256"] as const;

function decodeBase64url(value: string | undefined, limit: number) {
  if (!value || value.length > limit || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid release configuration");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("Invalid release configuration");
  return bytes;
}

/** The anchor argument comes only from immutable reviewed package source. Env cannot supply it. */
export function createPinnedProductionGarminRoutes(anchorSpki: string) {
  const readPinnedOwnerUid = () => process.env.GARMIN_PRIVATE_WEB_OWNER_UID;
  const disabled = createProductionGarminRoutes({ readPinnedOwnerUid });
  let active: AppRoutes | undefined;
  function select(): AppRoutes {
    if (!anchorSpki || !isProduction()) return disabled;
    if (active) return active;
    try {
      const trustedRoot = createPublicKey({ key: decodeBase64url(anchorSpki, 100), format: "der", type: "spki" });
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(decodeBase64url(process.env.GARMIN_PRIVATE_WEB_RELEASE, 2048));
      const record = JSON.parse(raw) as ProductionAppRelease;
      if (!record || Object.getPrototypeOf(record) !== Object.prototype || JSON.stringify(record) !== raw ||
          Object.keys(record).length !== signedKeys.length || !signedKeys.every(key => Object.hasOwn(record, key))) {
        return disabled;
      }
      const signature = decodeBase64url(process.env.GARMIN_PRIVATE_WEB_RELEASE_SIGNATURE, 100);
      const pkcs8 = decodeBase64url(process.env.GARMIN_PRIVATE_WEB_PERMIT_PKCS8, 100);
      try {
        const permitKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
        active = createProductionGarminRoutes({ readPinnedOwnerUid, approval: { record, signature, trustedRoot, permitKey } });
        return active;
      } finally { pkcs8.fill(0); }
    } catch {
      return disabled;
    }
  }
  return {
    GET: (request: Request) => select().GET(request),
    POST: (request: Request) => select().POST(request),
  };
}
