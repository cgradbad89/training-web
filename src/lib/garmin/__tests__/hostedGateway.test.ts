// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest";
import { createGarminHostedGateway } from "../hostedGateway";
import { manualRequest } from "./manualWorkoutFixtures";

vi.mock("../hostedAuth", () => ({
  createGarminPilotOwnerVerifier: (_project: string, uid: string) => async (request: Request) =>
    request.headers.get("Authorization") === "Bearer pilot-owner" ? { ok: true, uid } : { ok: false, status: 401 },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("authenticates the owner before federation and sends separate Cloud Run and Firebase tokens", async () => {
  const origin = "https://garmin-pilot.example";
  const worker = "https://gar-live-worker-abc.us-east4.run.app";
  for (const [key, value] of Object.entries({
    VERCEL: "1", GARMIN_PILOT_FIXTURES_ENABLED: "1", GARMIN_PILOT_ORIGIN: origin, GARMIN_PILOT_OWNER_UID: "pilot-owner",
    GARMIN_PILOT_FIREBASE_PROJECT_ID: "training-web-gar-pilot-abc123", GARMIN_PILOT_BROKER_URL: worker,
    GARMIN_PILOT_GCP_PROJECT_NUMBER: "1234567890", GARMIN_PILOT_WIF_POOL: "gar-live-pilot", GARMIN_PILOT_WIF_PROVIDER: "vercel-gar-live",
  })) vi.stubEnv(key, value);

  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
    .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
    .mockResolvedValueOnce(Response.json({ state: "completed", providerSecret: "fixture-canary" }));
  vi.stubGlobal("fetch", fetcher);
  const route = createGarminHostedGateway();
  const command = (token: string, caller = origin, federation = "project.oidc.token") =>
    new Request(origin + "/api/garmin/workouts", {
      method: "POST", headers: { Authorization: "Bearer " + token, Origin: caller, "Content-Type": "application/json",
        "x-vercel-oidc-token": federation },
      body: JSON.stringify({ action: "sync", requestId: manualRequest(1) }),
    });

  expect((await route(command("other-owner"), "POST")).status).toBe(401);
  expect((await route(command("pilot-owner", "https://foreign.example"), "POST")).status).toBe(403);
  expect((await route(command("pilot-owner", origin, "missing-signed-token"), "POST")).status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
  const result = await route(command("pilot-owner"), "POST");
  expect(await result.json()).toEqual({ state: "completed" });
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  const [[sts, exchange], [iam, credentials], [broker, request]] = fetcher.mock.calls;
  expect(sts).toBe("https://sts.googleapis.com/v1/token");
  expect(JSON.parse(String(exchange?.body))).toMatchObject({ subjectToken: "project.oidc.token",
    audience: "//iam.googleapis.com/projects/1234567890/locations/global/workloadIdentityPools/gar-live-pilot/providers/vercel-gar-live" });
  expect(String(iam)).toContain("gar-live-invoke@training-web-gar-pilot-abc123.iam.gserviceaccount.com:generateIdToken");
  expect(JSON.parse(String(credentials?.body))).toMatchObject({ audience: worker });
  expect(broker).toBe(worker + "/api/garmin/workouts");
  expect(request?.headers).toMatchObject({
    Authorization: "Bearer pilot-owner", "X-Serverless-Authorization": "Bearer cloud.run.token", Origin: origin,
  });
});
