import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { Firestore } from "@google-cloud/firestore";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { firestoreTraining265Reader } from "./firestoreReader";
import { firestoreRateLimiter, FirestoreTraining265Store } from "./firestoreStore";
import type { Training265Dependencies } from "./http";
import { Training265Pairing } from "./pairing";

function serviceCredentials(raw: string | undefined, projectId: string) {
  const data = JSON.parse(raw ?? "{}");
  if (data.project_id !== projectId || typeof data.client_email !== "string" ||
      !data.client_email.endsWith(`@${projectId}.iam.gserviceaccount.com`) || typeof data.private_key !== "string" ||
      !data.client_email || !data.private_key) throw new Error("Invalid Training 265 service configuration");
  return { client_email: data.client_email as string, private_key: data.private_key as string };
}

export function training265OwnerOrigin(value: string | undefined): string | undefined {
  const origin = URL.parse(value ?? "");
  return origin?.protocol === "https:" && origin.origin === value ? origin.origin : undefined;
}

function decodeKey(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return;
  const key = Buffer.from(value, "base64url");
  if (key.length === 32 && key.toString("base64url") === value) return key;
}

export function hostedTraining265(env: NodeJS.ProcessEnv): Training265Dependencies | undefined {
  if (env.NODE_ENV !== "production" || env.VERCEL_ENV !== "production" ||
      env.TRAINING_265_HOSTED_ENABLED !== "true" || env.FIRESTORE_EMULATOR_HOST ||
      env.FIREBASE_AUTH_EMULATOR_HOST) return;
  const registry = env.TRAINING_265_REGISTRY_PROJECT_ID;
  const training = env.TRAINING_265_TRAINING_PROJECT_ID;
  const projectId = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
  if (!registry || !training || registry === training || !projectId.test(registry) || !projectId.test(training) ||
      registry.startsWith("demo-") || training.startsWith("demo-")) return;
  const ownerOrigin = training265OwnerOrigin(env.TRAINING_265_OWNER_ORIGIN);
  if (!ownerOrigin) return;

  try {
    const active = env.TRAINING_265_ACTIVE_KEY_VERSION ?? "";
    const configured: unknown = JSON.parse(env.TRAINING_265_DERIVATION_KEYS ?? "{}");
    if (!configured || typeof configured !== "object" || Array.isArray(configured)) return;
    const entries = Object.entries(configured);
    if (entries.length < 1 || entries.length > 3) return;
    const keys = new Map<string, Buffer>();
    for (const [version, value] of entries) {
      const key = decodeKey(value);
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(version) || !key) return;
      keys.set(version, key);
    }
    const sourceKey = decodeKey(env.TRAINING_265_SOURCE_HMAC_KEY);
    if (!keys.has(active) || !sourceKey || [...keys.values()].some((key) => key.equals(sourceKey))) return;

    const writer = serviceCredentials(env.TRAINING_265_PRIVATE_SERVICE_ACCOUNT_JSON, registry);
    const reader = serviceCredentials(env.TRAINING_265_READER_SERVICE_ACCOUNT_JSON, training);
    const credentials = new Firestore({ projectId: registry, credentials: writer });
    const trainingData = new Firestore({ projectId: training, credentials: reader });
    const store = new FirestoreTraining265Store(credentials, true);
    return {
      ownerOrigin,
      verifyOwner: (request) => verifyHubOwner(request, async () => {
        // verifyIdToken uses the issuer project and Google's public signing keys.
        const name = `training-265-owner-${training}`;
        return getAuth(getApps().find((app) => app.name === name) ?? initializeApp({ projectId: training }, name));
      }),
      crossOriginOwner: true,
      pairing: new Training265Pairing(store, { active, keys }),
      reader: firestoreTraining265Reader(trainingData),
      rateLimit: firestoreRateLimiter(credentials),
      isAvailable: () => store.isAvailable(),
      observe(event) {
        console.info(JSON.stringify({ component: "training-265", ...event }));
      },
      requestSource(request) {
        // This deployment runs behind Vercel's managed ingress. Never trust a
        // caller-supplied X-Forwarded-For or use a missing header as a bypass.
        const address = request.headers.get("x-vercel-forwarded-for");
        if (!address || !isIP(address)) return undefined;
        const normalized = isIP(address) === 6 ? new URL(`http://[${address}]`).hostname : address;
        return createHmac("sha256", sourceKey).update("training-265-source\0").update(normalized).digest("hex");
      },
    };
  } catch {
    // No upstream error details, service identities or key material leave this boundary.
    return undefined;
  }
}
