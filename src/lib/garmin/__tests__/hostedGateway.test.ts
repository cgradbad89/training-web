// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest";
import { createGarminHostedGateway } from "../hostedGateway";
import { garminExecutionHeader, isGarminManualRequestId } from "../manualWorkoutStatus";
import { manualRequest } from "./manualWorkoutFixtures";

vi.mock("../hostedAuth", () => ({
  createGarminPilotOwnerVerifier: (_project: string, uid: string) => async (request: Request) =>
    request.headers.get("Authorization") === "Bearer pilot-owner" ? { ok: true, uid } : { ok: false, status: 401 },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const origin = "https://garmin-pilot.example";
const worker = "https://gar-live-worker-abc.us-east4.run.app";

function pilotEnv() {
  for (const [key, value] of Object.entries({
    VERCEL: "1", GARMIN_PILOT_FIXTURES_ENABLED: "1", GARMIN_PILOT_ORIGIN: origin, GARMIN_PILOT_OWNER_UID: "pilot-owner",
    GARMIN_PILOT_FIREBASE_PROJECT_ID: "training-web-gar-pilot-abc123", GARMIN_PILOT_BROKER_URL: worker,
    GARMIN_PILOT_GCP_PROJECT_NUMBER: "1234567890", GARMIN_PILOT_WIF_POOL: "gar-live-pilot", GARMIN_PILOT_WIF_PROVIDER: "vercel-gar-live",
  })) vi.stubEnv(key, value);
}

const command = (token: string, caller = origin, federation = "project.oidc.token", signal?: AbortSignal, action = "sync") =>
  new Request(origin + "/api/garmin/workouts", {
    method: "POST", signal, headers: { Authorization: "Bearer " + token, Origin: caller, "Content-Type": "application/json",
      "x-vercel-oidc-token": federation },
    body: JSON.stringify({ action, requestId: manualRequest(1) }),
  });

it("authenticates the owner before federation and sends separate Cloud Run and Firebase tokens", async () => {
  pilotEnv();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
    .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
    .mockResolvedValueOnce(Response.json({ state: "completed", providerSecret: "fixture-canary" }));
  vi.stubGlobal("fetch", fetcher);
  const route = createGarminHostedGateway(() => undefined);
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


it.each(["cancelled", "completed-before-cancellation", "published-before-cancellation", "unknown"])(
  "dispatches cancellation on a live signal and reports the worker outcome %s",
  async outcome => {
    pilotEnv();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const tasks: Promise<void>[] = [];
    const route = createGarminHostedGateway(work => { tasks.push(work()); });
    const upstream = Promise.withResolvers<RequestInit>();
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
      .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
      .mockImplementationOnce(async (_url, options) => {
        upstream.resolve(options!);
        return new Promise((_, reject) => options!.signal!.addEventListener("abort", () => reject(new Error("Disconnected"))));
      })
      .mockImplementationOnce(async (_url, options) => {
        expect(options?.signal?.aborted).toBe(false);
        if (outcome === "unknown") throw new Error("Lost cancellation response");
        return Response.json({ cancellation: outcome, privateDetail: "redacted" });
      });
    vi.stubGlobal("fetch", fetcher);
    const browser = command("pilot-owner", origin, "project.oidc.token", controller.signal);
    browser.headers.set(garminExecutionHeader, manualRequest(900));
    const request = route(browser, "POST");
    const dispatch = new Headers((await upstream.promise).headers).get(garminExecutionHeader);
    expect(isGarminManualRequestId(dispatch)).toBe(true);
    expect(dispatch).not.toBe(manualRequest(900));
    controller.abort();
    expect((await request).status).toBe(503);
    await Promise.all(tasks);
    const [url, cancellation] = fetcher.mock.calls[3];
    expect(url).toBe(worker + "/api/garmin/workouts");
    expect(cancellation).toMatchObject({ method: "DELETE", headers: {
      [garminExecutionHeader]: dispatch, Authorization: "Bearer pilot-owner",
      "X-Serverless-Authorization": "Bearer cloud.run.token", Origin: origin,
    } });
    expect(log).toHaveBeenCalledWith("Garmin pilot browser cancellation", outcome);
  },
);

it("keeps explicit Pause able to resolve after the browser disconnects", async () => {
  pilotEnv();
  const tasks: Promise<void>[] = [];
  const route = createGarminHostedGateway(work => { tasks.push(work()); });
  const upstream = Promise.withResolvers<RequestInit>();
  const release = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
    .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
    .mockImplementationOnce(async (_url, options) => {
      upstream.resolve(options!);
      return release.promise;
    });
  vi.stubGlobal("fetch", fetcher);
  const controller = new AbortController();
  const pause = route(command("pilot-owner", origin, "project.oidc.token", controller.signal, "pause"), "POST");
  const request = await upstream.promise;
  controller.abort();
  expect(request.signal?.aborted).toBe(false);
  expect(new Headers(request.headers).has(garminExecutionHeader)).toBe(false);
  release.resolve(Response.json({ state: "paused" }));
  expect(await (await pause).json()).toEqual({ state: "paused" });
  await Promise.all(tasks);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("enables the live owner path only for the isolated pilot with fixture admission off", async () => {
  pilotEnv();
  vi.stubEnv("GARMIN_PILOT_ENABLED", "true");
  expect(() => createGarminHostedGateway(() => undefined)).toThrow();
  vi.stubEnv("GARMIN_PILOT_FIXTURES_ENABLED", "0");
  expect(() => createGarminHostedGateway(() => undefined)).toThrow();
  vi.stubEnv("GARMIN_PILOT_FIREBASE_PROJECT_ID", "training-web-gar-pilot-7q2k6m");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: "fixture" }))
    .mockResolvedValueOnce(Response.json({ token: "fixture.jwt.token" })).mockResolvedValueOnce(Response.json({ state: "completed" }));
  vi.stubGlobal("fetch", fetcher);
  expect(await (await createGarminHostedGateway(() => undefined)(command("pilot-owner"), "POST")).json()).toEqual({ state: "completed" });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("serves disabled owner status without federation, acquisition or publication by default", async () => {
  pilotEnv();
  vi.stubEnv("GARMIN_PILOT_FIXTURES_ENABLED", undefined);
  vi.stubEnv("GARMIN_PILOT_ENABLED", undefined);
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  const result = await createGarminHostedGateway(() => undefined)(command("pilot-owner"), "POST");
  expect(await result.json()).toEqual({ state: "disabled" });
  expect(fetcher).not.toHaveBeenCalled();
});
