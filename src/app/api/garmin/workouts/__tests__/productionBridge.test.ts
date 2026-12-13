// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import { garminExecutionHeader } from "@/lib/garmin/manualWorkoutStatus";
import { privateWorkerAudience, privateWorkerInvoker } from "@/lib/garmin/privateWorkerTransportIdentity.server";
import { createPinnedProductionGarminRoutes, createProductionGarminRoutes, productionAppReleaseBytes } from "../productionBridge";

const readOidc = vi.hoisted(() => vi.fn<() => string>());
vi.mock("@vercel/oidc", () => ({ getVercelOidcTokenSync: readOidc }));
const now = 1_800_000_000_000;
const origin = "https://training-web-rho.vercel.app";
const routePath = "/api/garmin/workouts";
const commandId = "00000000-0000-4000-8000-000000000001";
const ownerUid = "synthetic-owner";
const browserId = "00000000-0000-4000-8000-000000000003";
const issuer = "https://oidc.vercel.com/folstromjohn-1883s-projects";
const aud = "https://vercel.com/folstromjohn-1883s-projects";
const jwt = (payload: object) => "eyJhbGciOiJSUzI1NiJ9." + Buffer.from(JSON.stringify(payload)).toString("base64url") + ".fixture";
function setup() {
  const release = generateKeyPairSync("ed25519");
  const permit = generateKeyPairSync("ed25519");
  const record = { ownerUid, commandId, dispatchId: "00000000-0000-4000-8000-000000000002", cutoff: now + 30_000,
    observeUntil: now + 90_000, projectId: "prj_FixtureProject", ownerId: "team_FixtureOwner",
    permitSpkiSha256: createHash("sha256").update(permit.publicKey.export({ format: "der", type: "spki" })).digest("hex") };
  const approval = { record, signature: sign(null, productionAppReleaseBytes(record), release.privateKey),
    trustedRoot: release.publicKey, permitKey: permit.privateKey };
  const assertion = jwt({ iss: issuer, aud, project_id: record.projectId, owner_id: record.ownerId,
    environment: "production", exp: now / 1000 + 300 });
  readOidc.mockReturnValue(assertion);
  const token = jwt({ aud: privateWorkerAudience, iss: "https://accounts.google.com", email: privateWorkerInvoker,
    email_verified: true, exp: now / 1000 + 300 });
  const googleTransport = vi.fn<typeof fetch>().mockImplementation(async (url, params) => {
    if (url === "https://sts.googleapis.com/v1/token") {
      expect((params?.body as URLSearchParams).get("subject_token")).toBe(assertion);
      return Response.json({ token_type: "Bearer", access_token: "fixture-access-token" });
    }
    return Response.json({ token });
  });
  const workerTransport = vi.fn<typeof fetch>().mockImplementation(async (url, params) => {
    expect(url).toBe(privateWorkerAudience + routePath);
    expect(String(new Headers(params?.headers).get("authorization"))).toMatch(/^Bearer .+~.+$/);
    expect(new Headers(params?.headers).get("x-vercel-oidc-token")).toBeNull();
    expect(JSON.stringify(params)).not.toContain("synthetic-browser-only");
    if (params?.method === "POST") expect(params.body).toBe(JSON.stringify({ action: "sync", requestId: commandId }));
    return Response.json({ state: "completed" });
  });
  const verifyOwner = vi.fn<(_request: Request) => Promise<HubOwnerAuthResult>>().mockResolvedValue({ ok: true, uid: ownerUid });
  return { approval, googleTransport, workerTransport, verifyOwner, readPinnedOwnerUid: () => ownerUid };
}

function request(method: "GET" | "POST", from = origin, action = "sync", requestId = browserId, dispatch?: string) {
  return new Request(origin + routePath, { method, headers: { origin: from, "content-type": "application/json",
    "authorization": "Bearer synthetic-browser-only", "x-vercel-oidc-token": "synthetic-browser-only", ...(dispatch ? { [garminExecutionHeader]: dispatch } : {}) },
  ...(method === "POST" ? { body: JSON.stringify({ action, requestId }) } : {}) });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  vi.stubEnv("VERCEL", "1"); vi.stubEnv("VERCEL_ENV", "production");
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); readOidc.mockReset(); });

it("keeps GET and valid POST disabled without a compiled approval, even in Vercel Production", async () => {
  const fixture = setup();
  const routes = createProductionGarminRoutes({ ...fixture, approval: undefined });
  for (const method of ["GET", "POST"] as const) {
    const res = await routes[method](request(method));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ state: "disabled" });
  }
  expect(readOidc).not.toHaveBeenCalled();
  expect(fixture.googleTransport).not.toHaveBeenCalled();
  expect(fixture.workerTransport).not.toHaveBeenCalled();
});

it("fails closed for altered signed binding, wrong permit key, or preview", async () => {
  const fixture = setup();
  const { approval } = fixture;
  for (const candidate of [
    { ...approval, record: { ...approval.record, projectId: "prj_OtherProject" } },
    { ...approval, permitKey: generateKeyPairSync("ed25519").privateKey },
  ]) {
    expect(await (await createProductionGarminRoutes({ ...fixture, approval: candidate }).GET(request("GET"))).json())
      .toEqual({ state: "disabled" });
  }
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(await (await createProductionGarminRoutes(fixture).GET(request("GET"))).json()).toEqual({ state: "disabled" });
  expect(readOidc).not.toHaveBeenCalled();
});

it("blocks anonymous, other owner, cross-origin, and supplied dispatch before platform OIDC", async () => {
  const f = setup();
  const routes = createProductionGarminRoutes(f);
  f.verifyOwner.mockResolvedValueOnce({ ok: false, status: 401, error: "Not signed in" });
  expect((await routes.GET(request("GET"))).status).toBe(401);
  f.verifyOwner.mockResolvedValueOnce({ ok: true, uid: "other-owner" });
  expect((await routes.POST(request("POST"))).status).toBe(403);
  expect((await routes.POST(request("POST", "https://other.example"))).status).toBe(403);
  expect((await routes.POST(request("POST", origin, "pause"))).status).toBe(400);
  expect((await routes.POST(request("POST", origin, "sync", browserId, f.approval.record.dispatchId))).status).toBe(400);
  expect(readOidc).not.toHaveBeenCalled();
  expect(f.workerTransport).not.toHaveBeenCalled();
});

it("uses only platform OIDC, dispatches exact command once, allows bounded status, then closes", async () => {
  const f = setup();
  const routes = createProductionGarminRoutes(f);
  vi.setSystemTime(now - 1);
  expect(await (await routes.POST(request("POST"))).json()).toEqual({ state: "partial", issue: "review" });
  expect(readOidc).not.toHaveBeenCalled();
  expect(f.workerTransport).not.toHaveBeenCalled();
  vi.setSystemTime(now);
  expect(await (await routes.POST(request("POST"))).json()).toEqual({ state: "completed" });
  expect(f.verifyOwner).toHaveBeenCalledTimes(2);
  expect(readOidc).toHaveBeenCalledWith();
  expect(await (await routes.POST(request("POST"))).json()).toEqual({ state: "partial", issue: "review" });
  expect(f.workerTransport).toHaveBeenCalledTimes(1);
  vi.setSystemTime(f.approval.record.cutoff);
  expect(await (await routes.GET(request("GET"))).json()).toEqual({ state: "completed" });
  vi.setSystemTime(f.approval.record.observeUntil);
  expect(await (await routes.GET(request("GET"))).json()).toEqual({ state: "disabled" });
  expect(f.workerTransport).toHaveBeenCalledTimes(2);
});

it("does not take a trust anchor from runtime environment or access platform OIDC for closed requests", async () => {
  const f = setup();
  vi.stubEnv("GARMIN_PRIVATE_WEB_RELEASE_ANCHOR_SPKI", f.approval.trustedRoot.export({ format: "der", type: "spki" }).toString("base64url"));
  vi.stubEnv("GARMIN_PRIVATE_WEB_RELEASE", Buffer.from(JSON.stringify(f.approval.record)).toString("base64url"));
  vi.stubEnv("GARMIN_PRIVATE_WEB_RELEASE_SIGNATURE", Buffer.from(f.approval.signature).toString("base64url"));
  const route = createPinnedProductionGarminRoutes("");
  expect((await route.GET(new Request(origin + routePath))).status).toBe(401);
  expect(readOidc).not.toHaveBeenCalled();
});
