import { Firestore } from "@google-cloud/firestore";
import { GoogleAuth } from "google-auth-library";
import { createGarminPilotOwnerVerifier } from "../../src/lib/garmin/hostedAuth";
import { garminPilotSetting, pilotOrigin } from "../../src/lib/garmin/hostedGateway";
import { createGarminManualWorkoutRoute } from "../../src/lib/garmin/manualWorkoutRoute";
import type { GarminOwnerOperations } from "../../src/lib/garmin/manualWorkoutSync";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { composeGarminHostedWorker } from "./composition.mts";
import { claimKeyVersion, credentialVersion, fixtureCredential, syntheticDecoder, syntheticTransport, target } from "./synthetic.mts";

import { listen } from "./listener.mts";
import { workerIdentity } from "./identity.mts";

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
    firestore = new Firestore({ projectId, databaseId: "(default)", maxIdleChannels: 0 });
    operations = composeGarminHostedWorker({
      firestore, scope: { uid, accountKey, namespace: "garmin-hosted-synthetic-v1", category: "workouts" },
      policyVersion: "gar-host-synthetic-v1", target, maxInvocations: 3,
      cloud: {
        bucket, reader: workerIdentity(auth, projectId, "read"), writer: workerIdentity(auth, projectId, "stage"), request: (input, init) =>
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

  listen(origin, routes, shutdown, () => { void firestore?.terminate().catch(() => undefined); });
}

try {
  start();
} catch {
  console.error("Garmin synthetic worker configuration invalid");
  process.exitCode = 1;
}
