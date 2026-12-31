// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { afterEach, expect, it, vi } from "vitest";
import { cachedAccess, canonical, metadataGoogle, secret } from "../ownerCloud.server";
import { installProductionOwner, routeOwnerRegistration } from "../routineOwnerRegistration.server";
import { syntheticRelease } from "./ownerRelease";
import { ownerCaller } from "../../../../tools/garmin-private-worker/ownerCaller.mts";
import { generateKeyPairSync, sign } from "node:crypto";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(["absent", "off", "partial", "invalid"])(
  "D21 %s configuration in a fresh bundle makes no external request",
  async (mode) => {
    vi.resetModules();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("GARMIN_OWNER_TRUST", mode === "absent" ? undefined : "{}");
    vi.stubEnv("GARMIN_R1_READ", mode === "off" ? "false" : "true");
    vi.stubEnv("GARMIN_R1_WEB", mode === "partial" ? "false" : "true");
    const { POST } = await import("@/app/api/garmin/workouts/manual/discover/route");
    const response = await POST(
      new Request("https://training-web-rho.vercel.app/api/garmin/workouts/manual/discover", {
        method: "POST",
        headers: { authorization: "Bearer arbitrary", "x-vercel-oidc-token": "arbitrary" },
      }),
    );
    expect(response.status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  },
);
it("D21 discards expired access and rotates without sharing scopes or ignoring cancellation", async () => {
  let at = 100000;
  vi.spyOn(Date, "now").mockImplementation(() => at);
  const load = vi.fn(async () => ({ token: "token" + at, expires: at + 120000 }));
  const access = cachedAccess(load);
  const signal = new AbortController().signal;
  expect(await access("read", signal)).toBe("token100000");
  await access("read", signal);
  await access("datastore", signal);
  expect(load).toHaveBeenCalledTimes(2);
  at += 120000;
  expect(await access("read", signal)).toBe("token220000");
  await expect(access("read", AbortSignal.abort())).rejects.toThrow();
  await expect(
    cachedAccess(async () => ({ token: "invalid", expires: at }))("read", signal),
  ).rejects.toThrow();
});
it("D21 rejects ambiguous wire encodings, wrong secret custody, missing metadata proof and redirects", async () => {
  expect(() => canonical('{"active":true,"active":false}')).toThrow();
  const fetch = vi.fn(async () =>
    Response.json({ name: "projects/other/secrets/r1-owner-status/versions/1", payload: {} }),
  );
  vi.stubGlobal("fetch", fetch);
  const google = { access: async () => "generated", id: vi.fn() };
  const signal = new AbortController().signal;
  await expect(secret(google, "../another", signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await expect(secret(google, "r1-owner-status", signal)).rejects.toThrow();
  await expect(metadataGoogle().observe(signal)).rejects.toThrow();
  expect(
    fetch.mock.calls.every((args) => (args as unknown as [string, RequestInit])[1].redirect === "error"),
  ).toBe(true);
});
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
it.each(["audience", "subject", "issuer", "expired", "wrong-key", "principal", "cancelled"])(
  "D21 refuses Google %s without using claimed URLs",
  async (fault) => {
    const now = 1800000000000,
      audience = "https://test.run.app";
    const identity = {
      audience,
      issuer: "https://accounts.google.com",
      subject: "123456789012",
      invokerPrincipal: "user@example.invalid",
    };
    const encode = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const token =
      encode({ alg: "RS256", kid: "key", typ: "JWT" }) +
      "." +
      encode({
        iss: fault === "issuer" ? "https://invalid.example" : identity.issuer,
        aud: fault === "audience" ? "other" : audience,
        sub: fault === "subject" ? "wrong" : identity.subject,
        email: fault === "principal" ? "other" : identity.invokerPrincipal,
        email_verified: true,
        iat: now / 1000 - 10,
        exp: now / 1000 + (fault === "expired" ? 0 : 300),
      });
    const fetch = vi.fn(async (url: RequestInfo | URL) => {
      expect(url).toBe("https://www.googleapis.com/oauth2/v3/certs");
      return Response.json({
        keys: [
          {
            ...pair.publicKey.export({ format: "jwk" }),
            kid: fault === "wrong-key" ? "other" : "key",
            use: "sig",
            alg: "RS256",
          },
        ],
      });
    });
    const jwt = token + "." + sign("RSA-SHA256", Buffer.from(token), pair.privateKey).toString("base64url");
    await expect(
      ownerCaller(identity, () => now, fetch)(
        jwt,
        audience,
        fault === "cancelled" ? AbortSignal.abort() : AbortSignal.timeout(1000),
      ),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(["wrong-key", "expired"].includes(fault) ? 1 : 0);
  },
);
it("D21 permanently closes conflicting installation without loading either factory", async () => {
  const { pins } = syntheticRelease("generated", Date.now, vi.fn());
  const load = vi.fn();
  installProductionOwner(pins, load);
  expect(() => installProductionOwner(pins, load)).toThrow();
  expect(await routeOwnerRegistration()!(AbortSignal.timeout(1000))).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
});
