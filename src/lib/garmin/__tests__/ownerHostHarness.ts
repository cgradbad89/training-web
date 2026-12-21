import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { vi, expect } from "vitest";
import { roles, type Role, type Trust } from "../ownerHost.server";
import { issuerHandler } from "../ownerIssuer.server";
import { crc32c } from "../routineSupervisedRegistration.server";
import { digest } from "../routineContracts.server";
import { seal } from "../routineIssuer.server";
import { ownerHttps } from "../routineProductionWeb.server";
import * as client from "../client";
import * as database from "../ownerDatabase.server";
import * as identity from "../ownerWebIdentity.server";
import * as transport from "../../../../tools/garmin-private-worker/routineTransport.mts";
import type { syntheticRelease } from "./ownerRelease";
import type { ProductionOwnerWeb } from "../routineProductionWeb.server";
import type { ProductionOwnerWorker } from "../../../../tools/garmin-private-worker/ownerProduction.mts";

const encode = (key: KeyObject) =>
  key.export({ format: "der", type: key.type === "private" ? "pkcs8" : "spki" }).toString("base64");
const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");

// Only replace external HTTP, SDK, clock and emulator boundaries. No registration hook.
export async function hostHarness(
  j: Pick<ReturnType<typeof syntheticRelease>, "pins" | "ports" | "pairs" | "writer" | "keys" | "state"> & {
    now: () => number;
    web: { flags: () => Partial<ReturnType<ProductionOwnerWeb["flags"]>> } &
      Pick<ProductionOwnerWeb, "providerTransport" | "discovery"> &
      Partial<Pick<ProductionOwnerWeb, "auth" | "shared" | "watch">>;
    worker: Pick<ProductionOwnerWorker, "provider" | "createObject" | "readObject" | "googleKeys">;
    stop: AbortController;
  },
) {
  const { pins, ports, pairs, keys, state, now } = j;
  const { policy } = ports,
    release = ports.identify();
  const observer = generateKeyPairSync("ed25519");
  const google = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const callers = Object.fromEntries(
    ["web", "worker", "budget", "coverage", "outdoor", "witness", "recovery", "operator"].map((name, i) => [
      name,
      {
        email: "r1-owner-" + name + "@malignant-metro.iam.gserviceaccount.com",
        subject: String(123456789012 + i),
      },
    ]),
  ) as Trust["callers"];
  callers.web.email = release.invokerPrincipal;
  callers.worker.email = release.runtimePrincipal;
  const trust: Trust = {
    root: encode(keys.root),
    observer: encode(observer.publicKey),
    web: "r1-web@malignant-metro.iam.gserviceaccount.com",
    callers,
    provider:
      "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/owner/providers/test",
    endpoints: Object.fromEntries(
      roles.map((r) => [r, "https://generated-" + r + ".run.app"]),
    ) as Trust["endpoints"],
  };
  const project = "projects/malignant-metro";
  const rules = { name: project + "/releases/cloud.firestore", rulesetName: project + "/rulesets/synthetic" };
  const service = project + "/locations/" + release.region + "/services/" + release.service;
  const revision = service + "/revisions/" + release.revision;
  const catalog = { keys: { v1: randomBytes(32).toString("base64") }, suppressed: [], historical: [] };
  const observed = {
    project: release.project,
    region: release.region,
    email: release.runtimePrincipal,
    deploymentId: "dpl_synthetic",
  };
  const oidc = () =>
    part({}) +
    "." +
    part({
      iss: "https://oidc.vercel.com/folstromjohn-1883s-projects",
      aud: "https://vercel.com/folstromjohn-1883s-projects",
      project_id: "prj_4SL79DFdWu56fzRrLSzxCQeA8fRd",
      owner_id: "team_tsBCiUJBISkxn8eXQuT6EXkx",
      deployment_id: observed.deploymentId,
      environment: "production",
      exp: Math.floor(now() / 1000) + 3600,
    }) +
    ".generated";
  const env = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    VERCEL_GIT_COMMIT_SHA: pins.webSha,
    VERCEL_OIDC_TOKEN: oidc(),
    GARMIN_OWNER_PROJECT_NUMBER: "123456789",
    GARMIN_OWNER_TRUST: JSON.stringify(trust),
    K_REVISION: release.revision,
    K_SERVICE: release.service,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  for (const key of Object.keys(j.web.flags())) vi.stubEnv(key, "true");
  vi.spyOn(Date, "now").mockImplementation(now);
  const bad = {
    rules: false,
    iam: false,
    artifact: false,
    outdoor: false,
    tamper:false,
    forge:false,
    budget: false,
    wrong: false,
    timeout: false,
    statusSignature: false,
    expiredStatus: false,
    releaseSignature: false,
    policyBinding: false,
    keyBinding: false,
  };
  const id = (caller: keyof typeof callers, aud: string) => {
    const { email, subject } = callers[caller],
      iat = Math.floor(now() / 1000);
    const raw =
      part({ kid: "generated", alg: "RS256", typ: "JWT" }) +
      "." +
      part({
        iss: release.issuer,
        sub: subject,
        aud,
        email,
        email_verified: true,
        iat,
        exp: iat + 300,
      });
    return raw + "." + sign("RSA-SHA256", Buffer.from(raw), google.privateKey).toString("base64url");
  };
  const methods: string[] = [];
  const secretNames: string[] = [];
  const services = new Map(
    roles.map((role) => [
      trust.endpoints[role],
      issuerHandler(role, trust, {
        access: async () => "generated",
        id: async (aud) => id(role as keyof typeof callers, aud),
      }),
    ]),
  );
  async function record(name: string) {
    if (name === "pins")
      return seal(
        "r1-owner-pins/v1",
        {
          ownerUid: pins.ownerUid,
          webSha: pins.webSha,
          generation: pins.generation,
          claimVersion: pins.claimVersion,
          writerKey: encode(pins.writerKey),
          releaseHash: pins.releaseHash,
          deploymentId: observed.deploymentId,
          trustHash: digest(trust),
        },
        pairs.root.privateKey,
      );
    if (name === "release")
      return {
        policy: bad.policyBinding ? { ...policy, namespace: "other" } : policy,
        deployment: bad.releaseSignature ? { ...ports.deployment, signature: "generated" } : ports.deployment,
        keys: Object.fromEntries(Object.entries(keys).map(([k, v]) => [
          k, encode(bad.keyBinding && k === "dispatch" ? observer.publicKey : v),
        ])),
      };
    if (name === "status")
      return seal(
        "r1-owner-status/v1",
        {
          releaseHash: pins.releaseHash,
          observation: release,
          active: state.active,
          admit: state.admit,
          validFrom: policy.opensAt,
          expires: bad.expiredStatus ? now() - 1 : policy.endsAt,
          ruleDigest: digest([rules.name, rules.rulesetName]),
          iamDigest: digest([project, "approved"]),
          drainedAt: policy.opensAt,
          bypassDenied: state.guarded,
          privilegedGuarded: true,
          catalogHash: digest(catalog),
        },
        bad.statusSignature ? pairs.root.privateKey : observer.privateKey,
      );
    if (name === "web")
      return { selection: encode(pairs.selection.privateKey), dispatch: encode(pairs.dispatch.privateKey) };
    if (name === "catalog") return catalog;
    if (name === "import" || name === "discovery") {
      const value = name === "import" ? j.worker.provider.credential() : j.web.discovery();
      return { ...value, continuityKey: Buffer.from(value.continuityKey).toString("base64") };
    }
    if (name === "spending")
      return seal(
        "r1-owner-spending/v1",
        {
          releaseHash: pins.releaseHash,
          limits: digest(policy.limits),
          expires: bad.budget ? 0 : policy.endsAt,
        },
        pairs.root.privateKey,
      );
    const role = name.replace(/-key$/, "") as Role;
    expect(roles).toContain(role);
    return { key: encode(role === "writer" ? j.writer.privateKey : pairs[role].privateKey) };
  }
  vi.spyOn(database, "database").mockImplementation((name) => {
    const db = name === "(default)" ? j.web.shared : j.web.watch;
    if (!db) throw Error("Unexpected application database access");
    return db;
  });
  vi.spyOn(identity, "firebaseOwner").mockImplementation(async () => (await j.web.auth!()) as never);
  vi.spyOn(transport, "singleAttempt").mockImplementation((host) =>
    host === "firestore.googleapis.com"
      ? ports.firestore
      : (q) => (q.method === "POST" ? j.worker.createObject(q) : j.worker.readObject(q)),
  );
  vi.spyOn(client, "garminHttpsTransport").mockImplementation(j.worker.provider.sendOnce);
  vi.spyOn(ownerHttps, "providerTransport").mockImplementation(j.web.providerTransport);
  let runtime: Awaited<
    ReturnType<typeof import("../../../../tools/garmin-private-worker/ownerMain.mts").bootOwner>
  >;
  const dispatch = vi.fn(async (req: Request) => {
    expect(req.url).toBe(release.audience + "/r1/run");
    expect(req.headers.get("authorization")).toBe(req.headers.get("x-serverless-authorization"));
    return runtime.handle(req);
  });
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (url instanceof Request) return dispatch(url);
    const u = new URL(String(url));
    expect(init.redirect).toBe("error");
    const h = new Headers(init.headers);
    if (u.hostname === "metadata.google.internal") {
      expect(h.get("metadata-flavor")).toBe("Google");
      const key = u.pathname.split("/").at(-1);
      const value =
        key === "project-id"
          ? observed.project
          : key === "region"
            ? observed.region
            : key === "email"
              ? observed.email
              : key === "identity"
                ? id("worker", u.searchParams.get("audience")!)
                : JSON.stringify({ access_token: "generated", token_type: "Bearer", expires_in: 600 });
      return new Response(value, { headers: { "metadata-flavor": "Google" } });
    }
    if (u.hostname === "www.googleapis.com")
      return j.worker.googleKeys(url, init).then(() =>
        Response.json({
          keys: [
            { ...google.publicKey.export({ format: "jwk" }), kid: "generated", alg: "RS256", use: "sig" },
          ],
        }),
      );
    if (u.hostname === "sts.googleapis.com")
      return Response.json({
        access_token: "sts",
        expires_in: 600,
        token_type: "Bearer",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      });
    if (u.hostname === "iamcredentials.googleapis.com") {
      expect(h.get("authorization")).toBe("Bearer sts");
      const body = JSON.parse(String(init.body));
      return Response.json(
        body.audience
          ? { token: id("web", body.audience) }
          : { accessToken: "generated", expireTime: new Date(now() + 600000).toISOString() },
      );
    }
    if (u.hostname === "firebaserules.googleapis.com")
      return Response.json(bad.rules ? { ...rules, rulesetName: "other" } : rules);
    if (u.hostname === "cloudresourcemanager.googleapis.com")
      return Response.json({ etag: bad.iam ? "changed" : "approved" });
    if (u.hostname === "run.googleapis.com")
      return Response.json(
        u.pathname.endsWith("/" + revision)
          ? {
              name: revision,
              serviceAccount: release.runtimePrincipal,
              containers: [{ image: "registry/image@" + (bad.artifact ? "other" : release.ociDigest) }],
            }
          : {
              name: service,
              uri: release.audience,
              terminalCondition: { state: "CONDITION_SUCCEEDED" },
              latestReadyRevision: revision,
              latestCreatedRevision: revision,
              trafficStatuses: [{ revision: release.revision, percent: 100 }],
            },
      );
    if (u.hostname === "secretmanager.googleapis.com") {
      expect(h.get("authorization")).toBe("Bearer generated");
      const name = u.pathname.split("/")[5];
      secretNames.push(name);
      const bytes = Buffer.from(JSON.stringify(await record(name.slice(9))));
      return Response.json({
        name: "projects/123456789/secrets/" + name + "/versions/1",
        payload: { data: bytes.toString("base64"), dataCrc32c: String(crc32c(bytes)) },
      });
    }
    const handler = services.get(u.origin);
    if (!handler) throw Error("Unexpected destination");
    const method = JSON.parse(String(init.body)).method;
    methods.push(method);
    if (method === "grants" && bad.timeout) throw new DOMException("Timeout", "TimeoutError");
    if (method === "grants" && bad.wrong) h.set("authorization", "Bearer " + id("worker", u.origin));
    if (method==="outdoor" && bad.outdoor) throw Error("Issuer unavailable");
    if (method==="outdoor" && bad.tamper) {
      const body=JSON.parse(String(init.body));
      body.input.archive="AQID";
      init.body=JSON.stringify(body);
    }
    const result=await handler(new Request(u, { ...init, headers: h }));
    if (method==="outdoor" && bad.forge && result.ok) {
      const body=await result.json();
      body.value.payload.state="eligible";
      body.value.payload.normalized=digest("forged");
      return Response.json(body);
    }
    return result;
  });
  async function boot() {
    await import("../../../../tools/garmin-private-worker/ownerPreload.mts");
    const { bootOwner } = await import("../../../../tools/garmin-private-worker/ownerMain.mts");
    runtime = await bootOwner(j.stop.signal);
    expect(runtime.audience).toBe(release.audience);
    return runtime;
  }
  return { boot, bad, observed, methods, secretNames, dispatch, token: () => id("web", release.audience),
    rotate: () => vi.stubEnv("VERCEL_OIDC_TOKEN", oidc()) };
}
