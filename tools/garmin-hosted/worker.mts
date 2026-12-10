import { Firestore } from "@google-cloud/firestore";
import { GoogleAuth } from "google-auth-library";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { createGarminPilotOwnerVerifier } from "../../src/lib/garmin/hostedAuth";
import { garminPilotSetting, pilotOrigin } from "../../src/lib/garmin/hostedGateway";
import { createGarminManualWorkoutRoute } from "../../src/lib/garmin/manualWorkoutRoute";
import { garminExecutionHeader } from "../../src/lib/garmin/manualWorkoutStatus";
import type { GarminOwnerOperations } from "../../src/lib/garmin/manualWorkoutSync";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { composeGarminHostedWorker } from "./composition.mts";
import { claimKeyVersion, credentialVersion, fixtureCredential, syntheticDecoder, syntheticTransport, target } from "./synthetic.mts";

const path = "/api/garmin/workouts";

function start() {
  if (process.versions.node.split(".")[0] !== "24" || process.env.K_SERVICE !== "gar-live-worker" ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIRESTORE_EMULATOR_HOST ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.GARMIN_PILOT_ENABLED === "true") {
    throw new Error("Invalid worker boundary");
  }
  const projectId = garminPilotSetting("GARMIN_PILOT_FIREBASE_PROJECT_ID", /^training-web-gar-pilot-[a-z0-9]{6}$/);
  const uid = garminPilotSetting("GARMIN_PILOT_OWNER_UID", /^[A-Za-z0-9_-]{1,128}$/);
  const origin = pilotOrigin();
  const fixturesEnabled = process.env.GARMIN_PILOT_FIXTURES_ENABLED === "1";
  const verifyOwner = createGarminPilotOwnerVerifier(projectId, uid, fixturesEnabled);
  const shutdown = new AbortController();
  let operations: GarminOwnerOperations | undefined;
  let firestore: Firestore | undefined;
  const routes = createGarminManualWorkoutRoute({ verifyOwner, origin, operations: () => operations, hostedWorker: true });
  if (fixturesEnabled) {
    const accountKey = garminPilotSetting("GARMIN_PILOT_SYNTHETIC_ACCOUNT", /^synthetic-[a-z0-9-]{1,40}$/);
    const bucket = garminPilotSetting("GARMIN_PILOT_BUCKET", /^training-web-gar-live-01-[0-9]{6,20}$/);
    const stall = process.env.GARMIN_PILOT_FIXTURE_DELAY_MS ?? "0";
    if (!/^\d{1,5}$/.test(stall) || Number(stall) > 25_000) throw new Error("Invalid fixture timing");
    const auth = new GoogleAuth({ projectId, scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
    const identity = (role: "stage" | "read") => {
      const principal = "gar-live-" + role + "@" + projectId + ".iam.gserviceaccount.com";
      let cached: { token: string; expires: number } | undefined;
      return {
        principal,
        async accessToken(signal: AbortSignal) {
          signal.throwIfAborted();
          if (cached && cached.expires > Date.now() + 45_000) return cached.token;
          const token = await auth.getAccessToken();
          signal.throwIfAborted();
          if (!token) throw new Error("Worker identity unavailable");
          const result = await fetch("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + principal + ":generateAccessToken", {
            method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify({ scope: ["https://www.googleapis.com/auth/devstorage.read_write"], lifetime: "600s" }),
          });
          if (!result.ok) {
            void result.body?.cancel().catch(() => undefined);
            throw new Error("Worker identity unavailable");
          }
          const value = await result.json();
          const expires = Date.parse(value.expireTime);
          if (typeof value.accessToken !== "string" || !Number.isFinite(expires)) throw new Error("Worker identity unavailable");
          cached = { token: value.accessToken, expires };
          return cached.token;
        },
      };
    };
    firestore = new Firestore({ projectId, databaseId: "(default)", maxIdleChannels: 0 });
    operations = composeGarminHostedWorker({
      firestore, scope: { uid, accountKey, namespace: "garmin-hosted-synthetic-v1", category: "workouts" },
      policyVersion: "gar-host-synthetic-v1", target, maxInvocations: 3,
      cloud: {
        bucket, reader: identity("read"), writer: identity("stage"), request: (input, init) =>
          fetch(input, { ...init, signal: AbortSignal.any([init?.signal ?? shutdown.signal, AbortSignal.timeout(4_000)]) }),
      },
      credentials: { async read(_, version) {
        if (version !== credentialVersion) throw new GarminFailure("continuity");
        return { version, apiKey: fixtureCredential };
      } },
      keys: new Map([[claimKeyVersion, Buffer.alloc(32, 91)]]),
      transport: syntheticTransport, decode: syntheticDecoder(Number(stall)),
      history: { history: () => ({ revision: "empty-synthetic", candidateIds: [], complete: true, hasOwnerConflicts: false }),
        nativeWorkout: () => undefined },
    });
  }

  // Cloud Run authenticates the invoker with IAM before the owner JWT reaches this listener.
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 4_000, maxHeaderSize: 24_576 }, async (incoming, outgoing) => {
    const method = incoming.method;
    outgoing.setHeader("Cache-Control", "private, no-store");
    if (incoming.url !== path || (method !== "GET" && method !== "POST" && method !== "DELETE")) {
      outgoing.writeHead(404).end();
      return;
    }
    const disconnected = new AbortController();
    const cancel = () => disconnected.abort();
    outgoing.once("close", cancel);
    const signal = AbortSignal.any([disconnected.signal, shutdown.signal, AbortSignal.timeout(40_000)]);
    const onAbort = () => {
      if (!outgoing.destroyed && !outgoing.writableEnded) outgoing.writeHead(503).end();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const headers = new Headers();
      for (const field of ["authorization", "content-length", "content-type", "origin", garminExecutionHeader] as const) {
        const value = incoming.headers[field];
        if (typeof value === "string") headers.set(field, value);
      }
      const init: RequestInit & { duplex?: "half" } = { method, headers, signal };
      if (method === "POST") {
        init.body = Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>;
        init.duplex = "half";
      }
      const reply = await routes[method](new Request(origin + path, init));
      const body = await reply.text();
      if (signal.aborted) return;
      outgoing.writeHead(reply.status, Object.fromEntries(reply.headers)).end(body);
    } catch {
      if (!signal.aborted && !outgoing.headersSent) outgoing.writeHead(503).end();
    } finally {
      outgoing.removeListener("close", cancel);
      signal.removeEventListener("abort", onAbort);
    }
  });
  server.maxHeadersCount = 40;
  server.listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
  process.once("SIGTERM", () => {
    shutdown.abort();
    server.close(() => { void firestore?.terminate().catch(() => undefined); });
  });
}

try {
  start();
} catch {
  console.error("Garmin synthetic worker configuration invalid");
  process.exitCode = 1;
}
