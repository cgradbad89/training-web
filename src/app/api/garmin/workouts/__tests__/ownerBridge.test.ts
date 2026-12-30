// @vitest-environment node

import "@/lib/__tests__/productionDeployment";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../route";
import { createTrainingWebGarminRoutes } from "../serverBridge";
import { garminExecutionHeader, isGarminManualRequestId } from "@/lib/garmin/manualWorkoutStatus";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";

const h = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock("@/lib/firebaseAdmin", () => ({ getAuth: () => ({ verifyIdToken: h.verify }) }));

const browserOrigin = "https://training-web.synthetic.example";
const browserPath = browserOrigin + "/api/garmin/workouts";
const browserToken = "fixture.firebase.owner";
const uid = "fixture-training-web-uid";
const requestId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const dispatchId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const fixtureGoogleId = "fixture.synthetic.google";
const proof = Buffer.alloc(32, 73).toString("base64url");
const digest = createHash("sha256").update(Buffer.from(proof, "base64url")).digest("hex");
const pin = {
  synthetic: true as const,
  browserOrigin,
  projectId: "synthetic-local-project",
  projectNumber: "123456789012",
  region: "us-east4",
  invokerPrincipal: "synthetic-fixture-invoker@synthetic-local-project.iam.gserviceaccount.com",
  requestId,
  dispatchId,
  ownerProofSha256: digest,
};
const audience = "https://training-web-garmin-private-123456789012.us-east4.run.app";
const owner = (actualUid = uid, verified = true, email = TRAINING_WEB_OWNER_EMAIL) =>
  h.verify.mockResolvedValue({ uid: actualUid, email, email_verified: verified });

function request(data?: unknown, options: { token?: boolean; origin?: string; signal?: AbortSignal; url?: string;
  headers?: Record<string, string> } = {}) {
  const headers = {
    ...(options.token !== false && { Authorization: "Bearer " + browserToken }),
    ...(data !== undefined && { "Content-Type": "application/json", Origin: options.origin ?? browserOrigin }),
    ...options.headers,
  };
  return new Request(options.url ?? browserPath, {
    method: data === undefined ? "GET" : "POST",
    headers, signal: options.signal,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}
const sync = (id = requestId) => ({ action: "sync", requestId: id });
function fixture(options: {
  pinnedUid?: () => string | undefined;
  readProof?: () => string;
  pin?: Partial<typeof pin>;
  makeTimeout?: (ms: number) => AbortSignal;
} = {}) {
  const fetchWorker = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ state: "idle" }));
  const issueGoogleIdToken = vi.fn(async () => fixtureGoogleId);
  const transport = {
    pin: { ...pin, ...options.pin },
    fetchWorker,
    issueGoogleIdToken,
    readIndependentProof: options.readProof ?? (() => proof),
    makeTimeout: options.makeTimeout,
  };
  const routes = createTrainingWebGarminRoutes({
    readPinnedOwnerUid: options.pinnedUid ?? (() => uid),
    fixture: transport,
  });
  return { routes, fetchWorker, issueGoogleIdToken, transport };
}

afterEach(() => {
  h.verify.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("deployed route owner sign-in and hard disable", () => {
  it("authenticates through Firebase Admin while legacy enable flags cannot wire a worker", async () => {
    const stray = vi.fn();
    vi.stubGlobal("fetch", stray);
    vi.stubEnv("GARMIN_PRIVATE_WEB_OWNER_UID", uid);
    vi.stubEnv("GARMIN_PILOT_ENABLED", "true");
    vi.stubEnv("GARMIN_PRIVATE_WEB_ENABLED", "true");
    owner();

    expect(await (await GET(request())).json()).toEqual({ state: "disabled" });
    const result = await POST(request(sync()));
    expect(await result.json()).toEqual({ state: "disabled" });
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(h.verify).toHaveBeenNthCalledWith(1, browserToken);
    expect(h.verify).toHaveBeenNthCalledWith(2, browserToken);
    expect(stray).not.toHaveBeenCalled();
  });

  it("returns generic anonymous, invalid-token, wrong email, unverified email and wrong pinned UID denials", async () => {
    vi.stubEnv("GARMIN_PRIVATE_WEB_OWNER_UID", uid);
    expect((await GET(request(undefined, { token: false }))).status).toBe(401);
    expect(h.verify).not.toHaveBeenCalled();
    h.verify.mockRejectedValueOnce(new Error("discarded-verifier-detail"));
    const invalid = await GET(request());
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toEqual({ error: "Unauthorized" });
    owner(uid, true, "different-owner@example.test");
    expect((await GET(request())).status).toBe(403);
    owner(uid, false);
    expect((await GET(request())).status).toBe(403);
    owner("different-owner-same-email");
    expect((await GET(request())).status).toBe(403);
    owner();
    vi.stubEnv("GARMIN_PRIVATE_WEB_OWNER_UID", "../never-a-uid");
    const badConfig = await GET(request());
    expect(badConfig.status).toBe(500);
    expect(await badConfig.json()).toEqual({ error: "Garmin synchronization is unavailable" });
  });

  it("retains the authenticated disabled state before the UID is configured and rejects malformed commands", async () => {
    vi.stubEnv("GARMIN_PRIVATE_WEB_OWNER_UID", undefined);
    owner();
    expect(await (await GET(request())).json()).toEqual({ state: "disabled" });
    expect((await POST(request({ ...sync(), account: "caller-account" }))).status).toBe(400);
    expect((await POST(request(new Array(257).fill("a").join("")))).status).toBe(400);
    expect((await GET(request(undefined, { url: browserPath + "?account=other" }))).status).toBe(400);
  });
});

describe("local-only R9 transport on the real route/auth seam", () => {
  it("pins Cloud Run audience, invoker, dual proof, method, origin, body and redacts the complete upstream payload", async () => {
    owner();
    const { routes, fetchWorker, issueGoogleIdToken } = fixture();
    fetchWorker.mockResolvedValueOnce(Response.json({
      state: "idle",
      lastAttemptAt: -1,
      lastSuccessAt: 100,
      issue: "unreviewed-secret",
      covert: "sensitive-upstream-value",
    })).mockResolvedValueOnce(Response.json({
      state: "completed", issue: "review", nextAttemptAt: 200, secret: "drop",
    }));

    expect(await (await routes.GET(request(undefined, {
      headers: { "x-vercel-oidc-token": "ignored-inbound", "X-Serverless-Authorization": "ignored" },
    }))).json()).toEqual({ state: "idle", lastSuccessAt: 100 });
    expect(await (await routes.POST(request(sync(), {
      headers: { [garminExecutionHeader]: "caller-owned-dispatch-must-not-forward" },
    }))).json()).toEqual({
      state: "completed", issue: "review", nextAttemptAt: 200,
    });
    expect(issueGoogleIdToken).toHaveBeenCalledTimes(2);
    expect(issueGoogleIdToken).toHaveBeenNthCalledWith(1, {
      audience, principal: pin.invokerPrincipal, signal: expect.any(AbortSignal),
    });
    const [status, command] = fetchWorker.mock.calls;
    expect(status[0]).toBe(audience + "/api/garmin/workouts");
    expect(status[1]).toMatchObject({
      method: "GET", credentials: "omit", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal),
      headers: {
        "X-Serverless-Authorization": "Bearer " + fixtureGoogleId,
        Authorization: "Bearer " + fixtureGoogleId + "~" + proof, Origin: audience,
      },
    });
    expect(status[1]?.body).toBeUndefined();
    expect(command[0]).toBe(status[0]);
    expect(command[1]?.method).toBe("POST");
    expect(JSON.parse(command[1]?.body as string)).toEqual(sync());
    expect(isGarminManualRequestId(new Headers(command[1]?.headers).get(garminExecutionHeader))).toBe(true);
    expect(new Headers(command[1]?.headers).get(garminExecutionHeader)).toBe(dispatchId);
    expect(JSON.stringify(fetchWorker.mock.calls)).not.toContain(browserToken);
    expect(JSON.stringify(fetchWorker.mock.calls)).not.toContain("ignored-inbound");
  });

  it("does not mint or forward for wrong owner, no configured UID, malformed body, cross-site origin or unpinned command", async () => {
    const { routes, fetchWorker, issueGoogleIdToken } = fixture();
    owner("wrong-pinned-owner");
    expect((await routes.POST(request(sync()))).status).toBe(403);
    owner();
    expect((await routes.POST(request(sync(), { origin: "https://another.synthetic.example" }))).status).toBe(403);
    expect((await routes.GET(request(undefined, { headers: { "Sec-Fetch-Site": "cross-site" } }))).status).toBe(403);
    expect((await routes.POST(request({ ...sync(), url: "https://caller.synthetic.example" }))).status).toBe(400);
    expect((await routes.POST(request({ action: "pause", requestId }))).status).toBe(400);
    expect((await routes.POST(request(sync("aaaaaaa0-1111-4222-8333-444444444444")))).status).toBe(400);
    expect(fetchWorker).not.toHaveBeenCalled();
    expect(issueGoogleIdToken).not.toHaveBeenCalled();
    const noUid = fixture({ pinnedUid: () => undefined });
    expect(await (await noUid.routes.POST(request(sync()))).json()).toEqual({ state: "disabled" });
    expect(noUid.issueGoogleIdToken).not.toHaveBeenCalled();
  });

  it("requires a canonical independent proof before minting even a validly shaped Google identity", async () => {
    owner();
    const wrong = fixture({ readProof: () => Buffer.alloc(32, 74).toString("base64url") });
    expect((await wrong.routes.GET(request())).status).toBe(503);
    expect(wrong.issueGoogleIdToken).not.toHaveBeenCalled();
    expect(wrong.fetchWorker).not.toHaveBeenCalled();
    expect(() => fixture({ pin: { ownerProofSha256: "0".repeat(64) } })).toThrow();
    expect(() => fixture({ pin: { invokerPrincipal: "role@another-project.iam.gserviceaccount.com" } })).toThrow();
    expect(() => fixture({ pin: { projectNumber: "not-a-project" } })).toThrow();
    expect(() => fixture({ pin: { dispatchId: requestId } })).toThrow();
    expect(() => fixture({ pin: { browserOrigin: "https://valid.example/extra" } })).toThrow();
  });

  it("keeps replay keyed to the single signed command without retrying an ambiguous result", async () => {
    owner();
    const { routes, fetchWorker } = fixture();
    fetchWorker.mockRejectedValueOnce(new Error("lost acknowledgement with sensitive details"));
    const unknown = await routes.POST(request(sync()));
    expect(unknown.status).toBe(503);
    expect(await unknown.json()).toEqual({ error: "Garmin synchronization is unavailable" });
    expect(fetchWorker).toHaveBeenCalledTimes(1);
    fetchWorker.mockResolvedValueOnce(Response.json({ state: "completed", lastSuccessAt: 200 }));
    expect(await (await routes.GET(request())).json()).toEqual({ state: "completed", lastSuccessAt: 200 });
    fetchWorker.mockResolvedValueOnce(Response.json({ state: "completed", lastSuccessAt: 200 }));
    expect(await (await routes.POST(request(sync()))).json()).toEqual({ state: "completed", lastSuccessAt: 200 });
    expect(fetchWorker).toHaveBeenCalledTimes(3);
    const first = fetchWorker.mock.calls[0][1];
    const third = fetchWorker.mock.calls[2][1];
    expect(first?.body).toBe(third?.body);
    expect(new Headers(first?.headers).get(garminExecutionHeader)).toBe(dispatchId);
    expect(new Headers(third?.headers).get(garminExecutionHeader)).toBe(dispatchId);
    expect(fetchWorker.mock.calls[1][1]?.method).toBe("GET");
    expect(fetchWorker.mock.calls[1][1]?.body).toBeUndefined();
  });

  it("bounds identity minting and worker response time; cancelled commands never forward late", async () => {
    owner();
    const mintDeadline = new AbortController();
    const mint = fixture({ makeTimeout: ms => ms === 5_000 ? mintDeadline.signal : new AbortController().signal });
    const mintStarted = Promise.withResolvers<void>();
    const mintMayFinish = Promise.withResolvers<string>();
    mint.issueGoogleIdToken.mockImplementationOnce(() => { mintStarted.resolve(); return mintMayFinish.promise; });
    const first = mint.routes.GET(request());
    await mintStarted.promise;
    mintDeadline.abort();
    expect((await first).status).toBe(503);
    mintMayFinish.resolve(fixtureGoogleId);
    expect(mint.fetchWorker).not.toHaveBeenCalled();

    const workerDeadline = new AbortController();
    const downstream = fixture({ makeTimeout: ms => ms === 35_000 ? workerDeadline.signal : new AbortController().signal });
    const workerStarted = Promise.withResolvers<void>();
    const workerMayFinish = Promise.withResolvers<Response>();
    downstream.fetchWorker.mockImplementationOnce(() => { workerStarted.resolve(); return workerMayFinish.promise; });
    const command = downstream.routes.POST(request(sync()));
    await workerStarted.promise;
    workerDeadline.abort();
    expect((await command).status).toBe(503);
    workerMayFinish.resolve(Response.json({ state: "completed" }));
    expect(downstream.fetchWorker).toHaveBeenCalledTimes(1);
    expect(downstream.fetchWorker.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const client = new AbortController();
    client.abort();
    const beforeDispatch = fixture();
    expect((await beforeDispatch.routes.POST(request(sync(), { signal: client.signal }))).status).toBe(400);
    expect(beforeDispatch.issueGoogleIdToken).not.toHaveBeenCalled();
  });

  it.each([
    () => new Response("private upstream HTML", { status: 500 }),
    () => Response.json({ state: "private unsupported state" }),
    () => Response.json({ state: "idle", oversized: "x".repeat(2048) }),
    () => new Response("{not json", { headers: { "Content-Type": "application/json" } }),
  ])("rejects unsafe upstream responses without leaking or repeating the request", async makeResponse => {
    owner();
    const { routes, fetchWorker } = fixture();
    fetchWorker.mockResolvedValueOnce(makeResponse());
    const result = await routes.GET(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: "Garmin synchronization is unavailable" });
    expect(fetchWorker).toHaveBeenCalledTimes(1);
  });

  it("cannot construct the fixture connection in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => fixture()).toThrow();
  });
});
