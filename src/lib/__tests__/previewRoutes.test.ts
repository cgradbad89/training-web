// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { deployment } from "../deployment";
import { serverDeployment } from "../deployment.server";

const all = "DELETE GET HEAD OPTIONS PATCH POST PUT";
// Every new endpoint and method requires a deliberate policy review.
const denied: Record<string, string> = {
  coach: "POST",
  "garmin/healthkit-link": "POST",
  "garmin/running-vo2": "GET",
  "garmin/workouts": "GET POST",
  "garmin/workouts/manual": "POST",
  "garmin/workouts/manual/detail": "POST",
  "garmin/workouts/manual/discover": "POST",
  "garmin/workouts/manual/freshness": "POST",
  "garmin/workouts/manual/history": "POST",
  "garmin/workouts/manual/pause": "POST",
  "garmin/workouts/manual/select": "POST",
  "garmin/workouts/manual/status": "POST",
  "garmin/workouts/qualified-summary": "GET",
  "garmin/workouts/runs-pilot": "GET",
  "garmin/workouts/settled-detail": "GET",
  "garmin/workouts/sync": "POST",
  "half-marathon-capture": "GET",
  "hub/summary": all,
  "manual-activities/guarded": "GET POST",
  "training-265/claim": all,
  "training-265/installations": all,
  "training-265/pairing": all,
  "training-265/summary": all,
  "workouts/derived": "POST",
  "workouts/native": "POST",
};
const routes = import.meta.glob<Record<string, (request: Request) => Promise<Response>>>(
  "/src/app/**/route.{js,jsx,ts,tsx,mjs,mts}"
);
const attempts = vi.hoisted(() => ({
  owner: vi.fn(async () => ({ ok: true, uid: "owner" })),
  oidc: vi.fn(), auth: vi.fn(), db: vi.fn(), fetch: vi.fn(), model: vi.fn(),
}));
vi.mock("@/lib/firebaseAdmin", () => ({ getAuth: attempts.auth, getFirestore: attempts.db }));
vi.mock("@/lib/hubOwnerAuth", async original => ({
  ...await original<typeof import("@/lib/hubOwnerAuth")>(), verifyHubOwner: attempts.owner,
}));
vi.mock("@vercel/oidc", () => ({ getVercelOidcTokenSync: attempts.oidc }));
vi.mock("ai", () => ({ streamText: attempts.model }));

beforeEach(() => {
  vi.stubGlobal("fetch", attempts.fetch);
  for (const [key, value] of Object.entries({
    VERCEL: "1", VERCEL_ENV: "preview", TW_BUILD_DEPLOYMENT: "preview",
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: "malignant-metro", NEXT_PUBLIC_GARMIN_D27: "true",
    GARMIN_D27_OWNER_UID: "owner", GARMIN_PILOT_ENABLED: "true", GARMIN_R1_WEB: "true",
    HM_CAPTURE_ENABLED: "true", PREDICTION_VALIDATION_ENABLED: "true",
    TRAINING_265_HOSTED_ENABLED: "true", GARMIN_GUARDED_WORKOUT_WRITES: "true",
    FIREBASE_SERVICE_ACCOUNT_JSON: "invalid", AI_GATEWAY_API_KEY: "",
  })) vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const fn of Object.values(attempts)) expect(fn).not.toHaveBeenCalled();
});

it("accounts for all route modules, including routes outside api", () => {
  expect(Object.keys(routes).sort()).toEqual(Object.keys(denied).map(p => "/src/app/api/" + p + "/route.ts").sort());
});

it.each(Object.entries(denied))("isolates %s and all its handlers before request inspection", async (path, methods) => {
  const mod = await routes["/src/app/api/" + path + "/route.ts"]();
  expect(Object.keys(mod).filter(k => /^[A-Z]+$/.test(k)).sort().join(" ")).toBe(methods);
  for (const method of all.split(" ")) {
    const request = new NextRequest("https://training.invalid/api/" + path + "?mode=validation-preflight", {
      method, headers: { authorization: "Bearer simulated.owner", "x-vercel-oidc-token": "mock",
        "x-vercel-env": "production", "content-type": "application/json" },
    });
    expect(proxy(request).status).toBe(404); // includes implicit OPTIONS / HEAD
    if (!methods.split(" ").includes(method)) continue;
    for (const runtime of ["preview", "production"]) {
      vi.stubEnv("VERCEL_ENV", runtime);
      const result = await mod[method](new Proxy(request, {
        get() { throw new Error("request inspected before admission"); },
      }));
      expect(result.status).toBe(404);
      expect(result.headers.get("cache-control")).toContain("no-store");
      expect(await result.json()).toEqual({});
    }
    vi.stubEnv("VERCEL_ENV", "preview");
  }
});

it("never selects hosted clients for next dev even with complete platform markers", () => {
  for (const tier of ["production", "preview"]) {
    expect(deployment({ VERCEL: "1", VERCEL_ENV: tier, VERCEL_TARGET_ENV: tier,
      VERCEL_GIT_COMMIT_REF: "main" }, true)).toBe("closed");
  }
});

it("requires matching server evidence despite client flags, NODE_ENV, partial or mixed targets", () => {
  const live = { VERCEL: "1", VERCEL_ENV: "production" };
  expect(deployment(live)).toBe("production");
  expect(deployment({}, true)).toBe("local");
  for (const env of [
    { NODE_ENV: "production", NEXT_PUBLIC_USE_PROD_FIRESTORE: "true" },
    { VERCEL_ENV: "production" }, { VERCEL: "1" }, { VERCEL_URL: "example.invalid" },
    { ...live, VERCEL_TARGET_ENV: "preview" }, { ...live, VERCEL_GIT_COMMIT_REF: "topic" },
    { VERCEL: "1", VERCEL_ENV: "staging" },
  ]) expect(deployment(env)).toBe("closed");
  expect(deployment({ VERCEL_URL: "unexpected" }, true)).toBe("closed");
  vi.stubEnv("TW_BUILD_DEPLOYMENT", "production");
  expect(serverDeployment()).toBe("closed");
  vi.stubEnv("VERCEL_ENV", "production");
  expect(serverDeployment()).toBe("production");
  vi.stubEnv("VERCEL_TARGET_ENV", "preview");
  expect(serverDeployment()).toBe("closed");
});
