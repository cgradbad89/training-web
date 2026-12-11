import { Firestore } from "@google-cloud/firestore";
import { GoogleAuth } from "google-auth-library";
import { garminHttpsTransport } from "../../../src/lib/garmin/client";
import { GarminFailure } from "../../../src/lib/garmin/execution";
import { decodeGarminPilotOriginal } from "../../../src/lib/garmin/fitIntake";
import { createGarminPilotOwnerVerifier } from "../../../src/lib/garmin/hostedAuth";
import { garminPilotSetting, pilotOrigin } from "../../../src/lib/garmin/hostedGateway";
import { createGarminManualWorkoutRoute } from "../../../src/lib/garmin/manualWorkoutRoute";
import { composeGarminHostedWorker } from "../composition.mts";
import { workerIdentity } from "../identity.mts";
import { listen } from "../listener.mts";
import { createGarminA1Acquisition } from "../liveAcquisition.mts";
import { bucket, commandId, keyBytes, livePins, policy, project, readProof } from "./policy.mts";

type Identity = ReturnType<typeof workerIdentity>;
async function secret(ref: string, identity: Identity, shutdown: AbortSignal) {
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(4_000)]);
  const token = await identity.accessToken(signal);
  const response = await fetch("https://secretmanager.googleapis.com/v1/" + ref + ":access", {
    headers: { Authorization: "Bearer " + token }, signal, redirect: "error", cache: "no-store",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new GarminFailure("continuity");
  }
  const { name, payload } = await response.json();
  if (ref !== name || typeof payload?.data !== "string" || payload.data.length > 16_384) throw new GarminFailure("continuity");
  return Buffer.from(payload.data, "base64").toString("utf8");
}

async function compose(uid: string, db: Firestore, shutdown: AbortSignal) {
  const pins = livePins(process.env);
  const auth = new GoogleAuth({ projectId: project, scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  const acquire = workerIdentity(auth, project, "acquire");
  const claim = workerIdentity(auth, project, "claim");
  const proof = readProof(await secret(pins.proof, acquire, shutdown), uid, pins);
  const keys = new Map<string, Uint8Array>();
  for (const [version, ref] of pins.claims) {
    const key = keyBytes(await secret(ref, claim, shutdown));
    if (key.equals(proof.continuityKey) || [...keys.values()].some(existing => key.equals(existing))) throw new GarminFailure("policy");
    keys.set(version, key);
  }
  const guard = createGarminA1Acquisition({ ...proof, targetId: proof.target.activityId, endDate: proof.target.end },
    () => secret(pins.credential, acquire, shutdown), garminHttpsTransport);
  const root = db.doc("garminPrivate/" + uid);
  return composeGarminHostedWorker({
    ...guard, firestore: db, scope: proof.scope, policyVersion: policy, target: proof.target, keys,
    expectedBinding: { ...proof.scope, credentialVersion: proof.credentialVersion, claimKeyVersion: pins.current },
    singleSyncId: commandId, maxInvocations: 1,
    cloud: { bucket, reader: workerIdentity(auth, project, "read"), writer: workerIdentity(auth, project, "stage"),
      request: (input, init) => fetch(input, { ...init, signal: AbortSignal.any([init?.signal ?? shutdown, AbortSignal.timeout(4_000)]) }) },
    async decode({ original, detail, associated, signal }) {
      if (original.activityId !== proof.target.activityId || detail.activityId !== original.activityId ||
          detail.timeZone !== "America/New_York" || detail.typeKey !== "running" || detail.manualActivity !== false ||
          associated.length || detail.isOriginal === false) throw new GarminFailure("continuity");
      const result = await decodeGarminPilotOriginal(original, { environment: "outdoor", manual: false, structured: false }, { signal });
      if (result.status === "normalized" && result.evidence.fitSha256 !== proof.fitSha256) throw new GarminFailure("continuity");
      return { verifiedOutdoor: true, result };
    },
    history: {
      history(read, id) {
        // Owner-authored negative history assessment for this sealed, private pilot namespace.
        const evidence = read<{ activityId: string; accountKey: string; policy: string; noCandidates: boolean }>(
          root.collection("historyReviews").doc(commandId));
        const complete = id === proof.target.activityId && evidence?.activityId === id &&
          evidence.accountKey === proof.scope.accountKey && evidence.policy === policy && evidence.noCandidates === true;
        return { revision: commandId, candidateIds: [], complete, hasOwnerConflicts: !complete };
      },
      nativeWorkout: (read, id) => read(root.collection("nativeWorkouts").doc(id)),
    },
  });
}

async function start() {
  const env = process.env;
  if (process.platform !== "linux" || process.arch !== "x64" || process.versions.node.split(".")[0] !== "24" ||
      env.K_SERVICE !== "gar-live-worker" || env.NODE_ENV !== "production" || env.GARMIN_PILOT_FIREBASE_PROJECT_ID !== project ||
      env.GARMIN_PILOT_BUCKET !== bucket || env.GOOGLE_APPLICATION_CREDENTIALS || env.FIRESTORE_EMULATOR_HOST ||
      env.FIREBASE_AUTH_EMULATOR_HOST || env.VERCEL || env.CI || ![undefined, "0"].includes(env.GARMIN_PILOT_FIXTURES_ENABLED) ||
      ![undefined, "false", "true"].includes(env.GARMIN_PILOT_ENABLED)) throw new GarminFailure("policy");
  const uid = garminPilotSetting("GARMIN_PILOT_OWNER_UID", /^[A-Za-z0-9_-]{1,128}$/);
  const origin = pilotOrigin();
  const shutdown = new AbortController();
  const db = env.GARMIN_PILOT_ENABLED === "true" ? new Firestore({ projectId: project, databaseId: "(default)", maxIdleChannels: 0 }) : undefined;
  const operations = db && await compose(uid, db, shutdown.signal);
  listen(origin, createGarminManualWorkoutRoute({ verifyOwner: createGarminPilotOwnerVerifier(project, uid, false),
    origin, operations: () => operations, hostedWorker: true }), shutdown, () => { void db?.terminate().catch(() => undefined); });
}
try { await start(); } catch {
  console.error("Garmin private worker configuration invalid");
  process.exitCode = 1;
}
