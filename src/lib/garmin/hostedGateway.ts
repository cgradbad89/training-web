import { randomUUID } from "node:crypto";
import { createGarminPilotOwnerVerifier } from "./hostedAuth";
import { createGarminManualWorkoutRoute } from "./manualWorkoutRoute";
import { garminCancellationOutcomes, garminExecutionHeader, garminWorkoutStates,
  type GarminCancellationOutcome, type GarminManualAction, type GarminWorkoutStatus } from "./manualWorkoutStatus";

export function garminPilotSetting(name: string, pattern: RegExp): string {
  const value = process.env[name];
  if (!value || !pattern.test(value)) throw new Error("Invalid Garmin pilot configuration");
  return value;
}

export const pilotOrigin = () => garminPilotSetting("GARMIN_PILOT_ORIGIN", /^https:\/\/[a-z0-9.-]+$/);
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const cloudScope = "https://www.googleapis.com/auth/cloud-platform";

async function cloudJson(url: string, body: Record<string, string | boolean>, signal: AbortSignal, token?: string) {
  const reply = await fetch(url, {
    method: "POST", redirect: "error", cache: "no-store", signal,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
  });
  if (!reply.ok) {
    void reply.body?.cancel().catch(() => undefined);
    throw new Error("Garmin pilot identity unavailable");
  }
  return reply.json();
}

export function createGarminHostedGateway(keepAlive: (work: () => Promise<void>) => void) {
  const origin = pilotOrigin();
  const uid = garminPilotSetting("GARMIN_PILOT_OWNER_UID", /^[A-Za-z0-9_-]{1,128}$/);
  const project = garminPilotSetting("GARMIN_PILOT_FIREBASE_PROJECT_ID", /^training-web-gar-pilot-[a-z0-9]{6}$/);
  const fixturesEnabled = process.env.GARMIN_PILOT_FIXTURES_ENABLED === "1";
  const liveEnabled = process.env.GARMIN_PILOT_ENABLED === "true";
  if (liveEnabled && (fixturesEnabled || project !== "training-web-gar-pilot-7q2k6m")) throw new Error("Invalid pilot admission");
  const verifyOwner = createGarminPilotOwnerVerifier(project, uid, fixturesEnabled);
  const broker = garminPilotSetting("GARMIN_PILOT_BROKER_URL", /^https:\/\/[a-z0-9-]+\.[a-z0-9.-]*run\.app$/);
  const number = garminPilotSetting("GARMIN_PILOT_GCP_PROJECT_NUMBER", /^[0-9]{6,20}$/);
  const pool = garminPilotSetting("GARMIN_PILOT_WIF_POOL", /^[a-z0-9-]{4,32}$/);
  const provider = garminPilotSetting("GARMIN_PILOT_WIF_PROVIDER", /^[a-z0-9-]{4,32}$/);
  const audience = "//iam.googleapis.com/projects/" + number + "/locations/global/workloadIdentityPools/" + pool + "/providers/" + provider;
  const invoker = "gar-live-invoke@" + project + ".iam.gserviceaccount.com";

  return async (request: Request, method: "GET" | "POST") => {
    const invoke = async (action?: GarminManualAction, requestId?: string, signal = request.signal): Promise<GarminWorkoutStatus> => {
      const vercelToken = request.headers.get("x-vercel-oidc-token") ?? "";
      if (process.env.VERCEL !== "1" || vercelToken.length > 8192 || !jwt.test(vercelToken)) throw new Error("Garmin pilot identity unavailable");
      const authSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      const federation = await cloudJson("https://sts.googleapis.com/v1/token", {
        audience, grantType: "urn:ietf:params:oauth:grant-type:token-exchange", scope: cloudScope,
        requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
        subjectTokenType: "urn:ietf:params:oauth:token-type:jwt", subjectToken: vercelToken,
      }, authSignal);
      if (typeof federation.access_token !== "string") throw new Error("Garmin pilot identity unavailable");
      const identity = await cloudJson("https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/" + invoker + ":generateIdToken",
        { audience: broker, includeEmail: true }, authSignal, federation.access_token);
      if (typeof identity.token !== "string" || !jwt.test(identity.token)) throw new Error("Garmin pilot identity unavailable");

      const dispatchId = action && action !== "pause" ? randomUUID() : undefined;
      const authorization = {
        Authorization: request.headers.get("Authorization") ?? "",
        "X-Serverless-Authorization": "Bearer " + identity.token,
      };
      const cancel = async (id: string) => {
        let outcome: GarminCancellationOutcome = "unknown";
        try {
          const reply = await fetch(broker + "/api/garmin/workouts", {
            method: "DELETE", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8_000),
            headers: { ...authorization, Origin: origin, [garminExecutionHeader]: id },
          });
          if (reply.ok) {
            const result = await reply.json();
            if (garminCancellationOutcomes.includes(result?.cancellation)) outcome = result.cancellation;
          } else {
            await reply.body?.cancel();
          }
        } catch {
          // Loss of the cancellation response says nothing about durable revocation.
        }
        console.info("Garmin pilot browser cancellation", outcome);
      };

      let complete = () => {};
      let onAbort = () => {};
      if (dispatchId) {
        signal.throwIfAborted();
        const disconnected = new Promise<boolean>(resolve => {
          onAbort = () => resolve(true);
          complete = () => resolve(false);
          signal.addEventListener("abort", onAbort, { once: true });
        });
        keepAlive(async () => { if (await disconnected) await cancel(dispatchId); });
      }

      try {
        const reply = await fetch(broker + "/api/garmin/workouts", {
          method, redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(42_000)]),
          headers: {
            ...authorization,
            ...(action && { Origin: origin, "Content-Type": "application/json" }),
            ...(dispatchId && { [garminExecutionHeader]: dispatchId }),
          },
          body: action ? JSON.stringify({ action, requestId }) : undefined,
        });
        if (!reply.ok) {
          void reply.body?.cancel().catch(() => undefined);
          throw new Error("Garmin pilot worker unavailable");
        }
        const status = await reply.json();
        if (!garminWorkoutStates.includes(status?.state)) throw new Error("Garmin pilot worker unavailable");
        return status;
      } finally {
        signal.removeEventListener("abort", onAbort);
        complete();
      }
    };

    const route = createGarminManualWorkoutRoute({
      verifyOwner, origin,
      operations: () => fixturesEnabled || liveEnabled ?
        {
          ownerUid: uid, status: () => invoke(),
          command(action, requestId, signal) {
            if (action !== "pause") return invoke(action, requestId, signal);
            const pause = invoke(action, requestId, AbortSignal.timeout(55_000));
            keepAlive(async () => { await pause.catch(() => undefined); });
            return pause;
          },
        } : undefined,
    });
    return route[method](request);
  };
}
