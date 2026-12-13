// @vitest-environment node
import { Buffer } from "node:buffer";
import { generateKeyPairSync } from "node:crypto";
import type { HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPrivateWorkerOwnerTransport } from "../privateWorkerOwnerTransport.server";
import { verifyPrivateWorkerRequestPermit, type PrivateWorkerRequest } from "../privateWorkerRequestPermit.server";
import { privateWorkerAudience, privateWorkerInvoker, type VerifiedVercelWorkerBinding } from "../privateWorkerTransportIdentity.server";
import { garminExecutionHeader } from "../manualWorkoutStatus";

const now = 1_800_000_000_000;
const origin = "https://training-web-rho.vercel.app";
const appPath = "/api/garmin/workouts";
const workerTarget = `${privateWorkerAudience}${appPath}` as const;
const pin = { ownerUid: "synthetic-owner", commandId: "00000000-0000-4000-8000-000000000001",
  dispatchId: "00000000-0000-4000-8000-000000000002", cutoff: now + 30000, observeUntil: now + 90_000 };
const command = { action: "sync", requestId: pin.commandId };
const raw = JSON.stringify(command);
const binding = {
  projectId: "prj_SyntheticProject", ownerId: "team_SyntheticOwner",
  issuer: "https://oidc.vercel.com/folstromjohn-1883s-projects",
  vercelTokenAudience: "https://vercel.com/folstromjohn-1883s-projects",
  stsProviderAudience: "//iam.googleapis.com/projects/969397424975/locations/global/workloadIdentityPools/vercel-training-web/providers/vercel",
  runAudience: privateWorkerAudience, serviceAccount: privateWorkerInvoker,
} as const satisfies VerifiedVercelWorkerBinding;

function jwt(claims: Record<string, unknown>) {
  return "eyJhbGciOiJSUzI1NiJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".synthetic-signature";
}
const assertion = jwt({ iss: binding.issuer, aud: binding.vercelTokenAudience, project_id: binding.projectId,
  owner_id: binding.ownerId, environment: "production", exp: now / 1000 + 300 });
const googleToken = jwt({ aud: privateWorkerAudience, iss: "https://accounts.google.com", email: privateWorkerInvoker,
  email_verified: true, exp: now / 1000 + 300 });
function appRequest(method: "GET" | "POST", overrides: RequestInit = {}, url = origin + appPath) {
  return new Request(url, { method, ...(method === "POST" ? { body: "synthetic parsed body not forwarded" } : {}),
    headers: { origin, authorization: "Bearer browser-jwt-must-not-leak", "x-vercel-oidc-token": "untrusted-caller-value" },
    ...overrides });
}
function fixture() {
  const kp = generateKeyPairSync("ed25519");
  const verifyOwner = vi.fn<(_request: Request) => Promise<HubOwnerAuthResult>>()
    .mockResolvedValue({ ok: true, uid: pin.ownerUid });
  const readPlatformAssertion = vi.fn(async (_signal: AbortSignal) => { void _signal; return assertion; });
  const googleTransport = vi.fn<typeof fetch>().mockImplementation(async url =>
    url === "https://sts.googleapis.com/v1/token"
      ? Response.json({ token_type: "Bearer", access_token: "synthetic-access-token" })
      : Response.json({ token: googleToken }));
  const workerTransport = vi.fn<typeof fetch>();
  const transport = createPrivateWorkerOwnerTransport(pin,
    { verifyOwner, readPlatformAssertion, permitSigningKey: kp.privateKey, binding, googleTransport, workerTransport });
  return { ...transport, verifyOwner, readPlatformAssertion, googleTransport, workerTransport, kp };
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => vi.useRealTimers());

it("posts exactly one canonical detached ingress request with independent request proof and no browser credential", async () => {
  const f = fixture();
  const r = appRequest("POST");
  f.workerTransport.mockImplementationOnce(async (url, init) => {
    expect(url).toBe(workerTarget);
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", body: raw });
    const headers = new Headers(init?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get(garminExecutionHeader)).toBe(pin.dispatchId);
    expect(headers.get("x-serverless-authorization")).toBe(`Bearer ${googleToken}`);
    const [token, proof] = headers.get("authorization")!.slice(7).split("~");
    expect(token).toBe(googleToken);
    const request: PrivateWorkerRequest = { ownerUid: pin.ownerUid, target: workerTarget,
      method: "POST", scope: "workouts:sync", commandId: pin.commandId, dispatchId: pin.dispatchId, body: Buffer.from(raw) };
    expect(verifyPrivateWorkerRequestPermit(proof, request, f.kp.publicKey)).toBe(true);
    expect(verifyPrivateWorkerRequestPermit(proof, { ...request, body: Buffer.from('{"action":"resume"}') }, f.kp.publicKey)).toBe(false);
    expect(headers.has("x-vercel-oidc-token")).toBe(false);
    expect(JSON.stringify(init)).not.toContain("browser-jwt");
    return Response.json({ state: "completed" });
  });
  expect(await f.sync(r, { requestId: pin.commandId, action: "sync" })).toEqual({ state: "completed" });
  expect(f.verifyOwner).toHaveBeenCalledWith(r);
  expect(f.readPlatformAssertion.mock.calls[0]).toEqual([expect.any(AbortSignal)]);
  expect(f.googleTransport).toHaveBeenCalledTimes(2);
  expect(await f.sync(r, command)).toEqual({ state: "partial", issue: "review" });
  expect(f.workerTransport).toHaveBeenCalledOnce();
});

it("GET observes the frozen command after cutoff but sends no body or dispatch header", async () => {
  const f = fixture();
  vi.setSystemTime(pin.cutoff + 1);
  f.workerTransport.mockImplementationOnce(async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(url).toBe(workerTarget);
    expect(init?.method).toBe("GET");
    expect(init).not.toHaveProperty("body");
    expect(headers.has("content-type")).toBe(false);
    expect(headers.has(garminExecutionHeader)).toBe(false);
    const [, proof] = headers.get("authorization")!.slice(7).split("~");
    const statusRequest: PrivateWorkerRequest = {
      method: "GET", scope: "workouts:status", ownerUid: pin.ownerUid, target: workerTarget,
      commandId: pin.commandId, dispatchId: pin.dispatchId, body: Buffer.alloc(0),
    };
    expect(verifyPrivateWorkerRequestPermit(proof, statusRequest, f.kp.publicKey)).toBe(true);
    return Response.json({ state: "partial", issue: "review" });
  });
  expect(await f.status(appRequest("GET"))).toEqual({ state: "partial", issue: "review" });
  vi.setSystemTime(pin.observeUntil);
  expect(await f.status(appRequest("GET"))).toEqual({ state: "partial", issue: "review" });
  expect(f.workerTransport).toHaveBeenCalledOnce();
});

it("rejects wrong UID, missing verification, alternate origin, cross-site and unpinned command with no identity mint", async () => {
  const f = fixture();
  f.verifyOwner.mockResolvedValueOnce({ ok: false, status: 401, error: "not returned" });
  await expect(f.sync(appRequest("POST"), command)).rejects.toThrow(/^Garmin acquisition: owner$/);
  f.verifyOwner.mockResolvedValueOnce({ ok: true, uid: "other-uid" });
  await expect(f.status(appRequest("GET"))).rejects.toThrow(/^Garmin acquisition: owner$/);
  await expect(f.sync(appRequest("POST", { headers: { origin: "https://other.invalid" } }), command)).rejects.toThrow();
  await expect(f.sync(appRequest("POST", { headers: { origin, "sec-fetch-site": "cross-site" } }), command)).rejects.toThrow();
  await expect(f.sync(appRequest("POST", { headers: {} }), command)).rejects.toThrow();
  await expect(f.sync(appRequest("POST", {}, origin + appPath + "?different=true"), command)).rejects.toThrow();
  await expect(f.sync(appRequest("POST"), { ...command, action: "resume" })).rejects.toThrow(/^Garmin acquisition: input$/);
  await expect(f.sync(appRequest("POST"), { ...command, requestId: pin.dispatchId })).rejects.toThrow();
  await expect(f.sync(appRequest("POST"), { ...command, unknown: true })).rejects.toThrow();
  expect(f.readPlatformAssertion).not.toHaveBeenCalled();
  expect(f.googleTransport).not.toHaveBeenCalled();
  expect(f.workerTransport).not.toHaveBeenCalled();
});

it("never dispatches a late POST or after an assertion arrives past cutoff", async () => {
  const f = fixture();
  f.readPlatformAssertion.mockImplementationOnce(async () => { vi.setSystemTime(pin.cutoff); return assertion; });
  expect(await f.sync(appRequest("POST"), command)).toEqual({ state: "partial", issue: "review" });
  expect(await f.sync(appRequest("POST"), command)).toEqual({ state: "partial", issue: "review" });
  expect(f.googleTransport).not.toHaveBeenCalled();
  expect(f.workerTransport).not.toHaveBeenCalled();
});

it("does not retry, rekey, or auto-reconcile a missing worker acknowledgement", async () => {
  const f = fixture();
  f.workerTransport.mockRejectedValueOnce(new Error("private data must be dropped"));
  expect(await f.sync(appRequest("POST"), command)).toEqual({ state: "partial", issue: "review" });
  expect(await f.sync(appRequest("POST"), command)).toEqual({ state: "partial", issue: "review" });
  expect(f.workerTransport).toHaveBeenCalledOnce();
  expect(f.googleTransport).toHaveBeenCalledTimes(2);
});

it.each([
  [{ state: "idle" }, { state: "idle" }], [{ state: "running" }, { state: "running" }],
  [{ state: "paused" }, { state: "paused" }], [{ state: "completed" }, { state: "completed" }],
  [{ state: "partial", issue: "review" }, { state: "partial", issue: "review" }],
  [{ state: "unavailable" }, { state: "partial", issue: "review" }],
  [{ state: "pending" }, { state: "partial", issue: "review" }],
  [{ state: "cancelled" }, { state: "partial", issue: "review" }]
])("maps only canonical detached status %j", async (wire, expected) => {
  const f = fixture();
  f.workerTransport.mockResolvedValueOnce(Response.json(wire));
  expect(await f.status(appRequest("GET"))).toEqual(expected);
  expect(f.workerTransport).toHaveBeenCalledOnce();
});

it("drops unexpected/oversized/noncanonical response and treats a redirect as uncertain", async () => {
  const f = fixture();
  for (const response of [
    Response.json({ state: "completed", trace: "private" }),
    Response.json({ state: "partial", issue: "connection" }),
    new Response('{"state":"review","state":"completed"}', { headers: { "content-type": "application/json" } }),
    new Response("a".repeat(257), { headers: { "content-type": "application/json" } }),
    Response.redirect("https://example.invalid"),
    Response.json({ state: "completed" }, { status: 503 }),
  ]) {
    f.workerTransport.mockResolvedValueOnce(response);
    expect(await f.status(appRequest("GET"))).toEqual({ state: "partial", issue: "review" });
  }
  expect(f.workerTransport).toHaveBeenCalledTimes(6);
});

it("treats a reply at cutoff as uncertain even if its status says completed", async () => {
  const f = fixture();
  f.workerTransport.mockImplementationOnce(async () => { vi.setSystemTime(pin.cutoff); return Response.json({ state: "completed" }); });
  expect(await f.sync(appRequest("POST"), command)).toEqual({ state: "partial", issue: "review" });
  expect(f.workerTransport).toHaveBeenCalledOnce();
});
