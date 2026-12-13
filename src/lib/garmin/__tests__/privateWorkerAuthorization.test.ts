// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createPrivateWorkerTransportIdentity, privateWorkerAudience, privateWorkerInvoker,
  type VerifiedVercelWorkerBinding } from "../privateWorkerTransportIdentity.server";
import { mintPrivateWorkerRequestPermit, verifyPrivateWorkerRequestPermit,
  type PrivateWorkerRequest } from "../privateWorkerRequestPermit.server";

const fixedTime = 1_800_000_000_000;
const config = {
  projectId: "prj_SyntheticProject", ownerId: "team_SyntheticOwner",
  issuer: "https://oidc.vercel.com/folstromjohn-1883s-projects",
  vercelTokenAudience: "https://vercel.com/folstromjohn-1883s-projects",
  stsProviderAudience: "//iam.googleapis.com/projects/969397424975/locations/global/workloadIdentityPools/vercel-training-web/providers/vercel",
  runAudience: privateWorkerAudience, serviceAccount: privateWorkerInvoker,
} as const satisfies VerifiedVercelWorkerBinding;
const request: PrivateWorkerRequest = {
  ownerUid: "synthetic-owner",
  target: `${privateWorkerAudience}/api/garmin/workouts`,
  method: "POST", scope: "workouts:sync",
  commandId: "00000000-0000-4000-8000-000000000001",
  dispatchId: "00000000-0000-4000-8000-000000000002",
  body: Buffer.from('{"action":"sync"}')
};

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(fixedTime); });
afterEach(() => vi.useRealTimers());

function jwt(claims: Record<string, unknown>) {
  return "eyJhbGciOiJSUzI1NiJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".synthetic-signature";
}
function assertion(overrides: Record<string, unknown> = {}) {
  return jwt({ iss: config.issuer, aud: config.vercelTokenAudience, project_id: config.projectId, owner_id: config.ownerId,
    environment: "production", exp: fixedTime / 1000 + 300, ...overrides });
}
function runToken(overrides: Record<string, unknown> = {}) {
  return jwt({ aud: privateWorkerAudience, iss: "https://accounts.google.com", email: privateWorkerInvoker,
    email_verified: true, exp: fixedTime / 1000 + 300, ...overrides });
}
const sts = () => Response.json({ token_type: "Bearer", access_token: "synthetic-access-token" });

it("exchanges only the verified production OIDC pins then mints one exact Google service invoker token", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(sts())
    .mockResolvedValueOnce(Response.json({ token: runToken() }));
  const configClone = { ...config } as { -readonly [P in keyof VerifiedVercelWorkerBinding]: VerifiedVercelWorkerBinding[P] };
  const mint = createPrivateWorkerTransportIdentity(configClone, transport);
  configClone.projectId = "prj_OtherProject";
  expect(await mint(assertion(), fixedTime + 4000)).toBe(runToken());
  expect(transport).toHaveBeenCalledTimes(2);
  const [stsUrl, opts] = transport.mock.calls[0];
  expect(stsUrl).toBe("https://sts.googleapis.com/v1/token");
  expect(opts).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
  expect(opts?.body).toBeInstanceOf(URLSearchParams);
  expect(Object.fromEntries(opts?.body as URLSearchParams)).toMatchObject({
    audience: config.stsProviderAudience, subject_token: assertion(),
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    scope: "https://www.googleapis.com/auth/cloud-platform"
  });
  const [iamUrl, iamOpts] = transport.mock.calls[1];
  expect(iamUrl).toBe(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${privateWorkerInvoker}:generateIdToken`);
  expect(iamOpts).toMatchObject({ method: "POST", redirect: "error", cache: "no-store",
    headers: { authorization: "Bearer synthetic-access-token" } });
  expect(JSON.parse(iamOpts?.body as string)).toEqual({ audience: privateWorkerAudience, includeEmail: true });
  expect(iamOpts?.signal).toBe(opts?.signal);
});

it.each([
  { project_id: "prj_OtherProject" }, { owner_id: "team_OtherOwner" }, { environment: "preview" },
  { iss: "https://example.invalid" }, { aud: "https://example.invalid" }, { exp: fixedTime / 1000 },
  { nbf: fixedTime / 1000 + 10 }
])("does not touch Google for an assertion with a mismatched pin: %j", async (patch) => {
  const transport = vi.fn<typeof fetch>();
  const mint = createPrivateWorkerTransportIdentity(config, transport);
  await expect(mint(assertion(patch), fixedTime + 4000)).rejects.toThrow("identity unavailable");
  expect(transport).not.toHaveBeenCalled();
});

it("rejects wrong startup pins, cancellation, and elapsed deadlines without dispatch", async () => {
  const transport = vi.fn<typeof fetch>();
  expect(() => createPrivateWorkerTransportIdentity({ ...config, runAudience: "https://other.invalid" } as never, transport)).toThrow();
  const issue = createPrivateWorkerTransportIdentity(config, transport);
  await expect(issue(assertion(), fixedTime)).rejects.toThrow();
  await expect(issue(assertion(), fixedTime + 4000, AbortSignal.abort())).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
});

it("does not retry, propagate secret-bearing errors, or advance after the deadline", async () => {
  const transport = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("synthetic-secret-do-not-leak"));
  const issue = createPrivateWorkerTransportIdentity(config, transport);
  await expect(issue(assertion(), fixedTime + 4000)).rejects.toThrow(/^Private worker transport identity unavailable$/);
  expect(transport).toHaveBeenCalledTimes(1);
  transport.mockClear().mockImplementationOnce(async () => { vi.setSystemTime(fixedTime + 4000); return sts(); });
  await expect(issue(assertion(), fixedTime + 4000)).rejects.toThrow();
  expect(transport).toHaveBeenCalledTimes(1);
});

it("fails closed on a redirect, bad STS body, or substituted minted identity", async () => {
  const transport = vi.fn<typeof fetch>();
  const issue = createPrivateWorkerTransportIdentity(config, transport);
  transport.mockResolvedValueOnce(Response.redirect("https://example.invalid"));
  await expect(issue(assertion(), fixedTime + 4000)).rejects.toThrow();
  transport.mockResolvedValueOnce(Response.json({ access_token: "synthetic", token_type: "Other" }));
  await expect(issue(assertion(), fixedTime + 4000)).rejects.toThrow();
  transport.mockResolvedValueOnce(sts()).mockResolvedValueOnce(Response.json({
    token: runToken({ email: "other@example.invalid" })
  }));
  await expect(issue(assertion(), fixedTime + 4000)).rejects.toThrow();
  expect(transport).toHaveBeenCalledTimes(4);
});

it("binds the exact verified owner, verb, target, scope, command, dispatch, and exact body bytes", () => {
  const kp = generateKeyPairSync("ed25519");
  const proof = mintPrivateWorkerRequestPermit(request, kp.privateKey, fixedTime + 30000);
  expect(verifyPrivateWorkerRequestPermit(proof, request, kp.publicKey)).toBe(true);
  for (const mismatched of [
    { ownerUid: "other-owner" }, { target: request.target + "?different=1" }, { method: "GET", scope: "workouts:status", body: Buffer.alloc(0) },
    { scope: "workouts:status" }, { commandId: "00000000-0000-4000-8000-000000000003" },
    { dispatchId: "00000000-0000-4000-8000-000000000003" }, { body: Buffer.from('{"action": "sync"}') }
  ]) expect(verifyPrivateWorkerRequestPermit(proof, { ...request, ...mismatched } as PrivateWorkerRequest, kp.publicKey)).toBe(false);
  expect(verifyPrivateWorkerRequestPermit(proof, request, generateKeyPairSync("ed25519").publicKey)).toBe(false);
  expect(verifyPrivateWorkerRequestPermit(proof + "=", request, kp.publicKey)).toBe(false);
});

it("requires a bounded not-yet-expired proof and explicitly does not consume it", () => {
  const kp = generateKeyPairSync("ed25519");
  expect(() => mintPrivateWorkerRequestPermit(request, kp.privateKey, fixedTime + 30_001)).toThrow();
  expect(() => mintPrivateWorkerRequestPermit(request, kp.publicKey, fixedTime + 1)).toThrow();
  expect(() => mintPrivateWorkerRequestPermit({ ...request, body: Buffer.alloc(8193) }, kp.privateKey, fixedTime + 1)).toThrow();
  const proof = mintPrivateWorkerRequestPermit(request, kp.privateKey, fixedTime + 20);
  expect(verifyPrivateWorkerRequestPermit(proof, request, kp.publicKey)).toBe(true);
  expect(verifyPrivateWorkerRequestPermit(proof, request, kp.publicKey)).toBe(true); // caller needs durable admission
  vi.setSystemTime(fixedTime + 20);
  expect(verifyPrivateWorkerRequestPermit(proof, request, kp.publicKey)).toBe(false);
});
