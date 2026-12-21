// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { request } from "node:http";
import { syntheticRelease } from "./ownerRelease";

let stop: AbortController;
beforeEach(() => {
  vi.resetModules();
  stop = new AbortController();
});
afterEach(() => {
  stop.abort();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function closedHost({ owner = "closed-startup", expiredRelease = false } = {}) {
  const now = () => Date.UTC(2026, 11, 21, 16);
  const firestore = vi.fn();
  const release = syntheticRelease(owner, now, firestore, undefined, expiredRelease ? now() - 1 : undefined);
  release.state.admit = false;
  const web = {
    flags: () => ({ GARMIN_R1_WORKER: true }),
    providerTransport: vi.fn(),
    discovery: vi.fn(),
  };
  const worker = {
    provider: { credential: vi.fn(), sendOnce: vi.fn() },
    createObject: vi.fn(), readObject: vi.fn(), googleKeys: vi.fn(),
  };
  const { hostHarness } = await import("./ownerHostHarness");
  const host = await hostHarness({ ...release, now, web, worker, stop });
  const sdk = await import("../../../../tools/garmin-private-worker/ownerSdk.mts");
  const preflight = vi.spyOn(sdk, "qualifyOwnerSdk").mockResolvedValue(undefined);
  return { ...host, release, preflight, firestore, web, worker };
}

type Host = Awaited<ReturnType<typeof closedHost>>;
function noProtectedEffects(host: Host) {
  expect(["r1-owner-pins", "r1-owner-release", "r1-owner-status"])
    .toEqual(expect.arrayContaining(host.secretNames));
  expect(host.methods).toEqual([]);
  expect(host.web.discovery).not.toHaveBeenCalled();
  expect(host.web.providerTransport).not.toHaveBeenCalled();
  expect(host.worker.provider.credential).not.toHaveBeenCalled();
  expect(host.worker.provider.sendOnce).not.toHaveBeenCalled();
  expect(host.worker.createObject).not.toHaveBeenCalled();
  expect(host.worker.readObject).not.toHaveBeenCalled();
  expect(host.firestore).not.toHaveBeenCalled();
}

function invocation(host: Host) {
  return new Request(host.release.release.audience + "/r1/run", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + host.token() },
    body: "{}",
  });
}

it("boots with current signed closed admission", async () => {
  const host = await closedHost();
  await expect(host.boot()).resolves.toMatchObject({ audience: host.release.release.audience });
  expect(host.preflight).toHaveBeenCalledOnce();
  expect([...new Set(host.secretNames)].sort()).toEqual(["r1-owner-pins", "r1-owner-release", "r1-owner-status"]);
  noProtectedEffects(host);
});

it("denies execution and malformed requests on an actual isolated loopback listener", async () => {
  const host = await closedHost();
  const runtime = await host.boot();
  const { serverFor } = await import("../../../../tools/garmin-private-worker/routineEntry.mts");
  const listener = serverFor(runtime, stop.signal).listen(0, "127.0.0.1");
  try {
    await once(listener, "listening");
    const address = listener.address();
    if (!address || typeof address === "string") throw Error("Missing loopback address");
    expect(address.address).toBe("127.0.0.1");
    const run = async (method: string) => new Promise((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port: address.port, method, path: "/r1/run",
        headers: { authorization: "Bearer " + host.token(), "content-type": "application/json", "content-length": 2 },
      }, async (res) => {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve([res.statusCode, Buffer.concat(chunks).length, res.headers["cache-control"]]);
      });
      req.on("error", reject);
      req.end("{}");
    });
    await expect(run("POST")).resolves.toEqual([404, 0, "private, no-store"]);
    await expect(run("PUT")).resolves.toEqual([404, 0, "private, no-store"]);
    noProtectedEffects(host);
  } finally {
    const closed = once(listener, "close");
    stop.abort();
    await closed;
  }
});

it.each(["project", "email", "region", "revision", "service"] as const)("rejects a wrong runtime %s", async (field) => {
  const host = await closedHost();
  if (field === "revision" || field === "service") vi.stubEnv("K_" + field.toUpperCase(), "other");
  else host.observed[field] = "other";
  await expect(host.boot()).rejects.toThrow("Routine sync held");
  expect(host.preflight).not.toHaveBeenCalled();
  expect(host.methods).toEqual([]);
  expect(host.worker.provider.credential).not.toHaveBeenCalled();
});

it.each(["statusSignature", "expiredStatus", "releaseSignature", "policyBinding", "keyBinding", "revoked"] as const)(
  "rejects invalid signed release evidence (%s)",
  async (fault) => {
    const host = await closedHost();
    if (fault === "revoked") host.release.state.active = false;
    else host.bad[fault] = true;
    await expect(host.boot()).rejects.toThrow("Routine sync held");
    expect(host.preflight).not.toHaveBeenCalled();
    noProtectedEffects(host);
  },
);

it("refuses an absent factory before touching any external input", async () => {
  const host = await closedHost();
  vi.stubEnv("GARMIN_R1_WORKER", "false");
  await expect(host.boot()).rejects.toThrow("Routine sync held");
  expect(host.secretNames).toEqual([]);
  expect(host.preflight).not.toHaveBeenCalled();
});

it("refuses an expired signed release even with an unexpired signed status", async () => {
  const host = await closedHost({ expiredRelease: true });
  await expect(host.boot()).rejects.toThrow("Routine sync held");
  expect(host.preflight).not.toHaveBeenCalled();
  noProtectedEffects(host);
});

it.each(["cancelled", "conflict", "deadline", "revoked"] as const)("does not listen when readiness is %s during preflight", async (fault) => {
  const host = await closedHost();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  host.preflight.mockImplementationOnce(() => {
    started.resolve();
    return finish.promise;
  });
  const timeout = AbortSignal.timeout;
  const shortened = new AbortController();
  const timeouts = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    ms === 10000 ? shortened.signal : timeout(ms));
  const boot = host.boot();
  await started.promise;
  if (fault === "cancelled") stop.abort();
  if (fault === "deadline") shortened.abort(new DOMException("Startup deadline elapsed", "TimeoutError"));
  if (fault === "revoked") host.release.state.active = false;
  if (fault === "conflict") {
    const { installOwnerBinding } = await import("../../../../tools/garmin-private-worker/ownerBinding.mts");
    expect(() => installOwnerBinding({
      kind: "production-owner-factory/v1", ready: vi.fn(), load: vi.fn(),
    })).toThrow("Conflicting worker registration");
  }
  finish.resolve();
  await expect(boot).rejects.toThrow();
  expect(timeouts).toHaveBeenCalledWith(10000);
  noProtectedEffects(host);
});

it("refuses startup when SDK preflight fails", async () => {
  const host = await closedHost();
  host.preflight.mockRejectedValueOnce(Error("Synthetic SDK qualification failure"));
  await expect(host.boot()).rejects.toThrow("Synthetic SDK qualification failure");
  noProtectedEffects(host);
});

it("rejects a freshly signed different release with the same audience and revision before obtaining capabilities", async () => {
  const host = await closedHost();
  const runtime = await host.boot();
  vi.restoreAllMocks();
  const next = await closedHost({ owner: "different-release" });
  next.release.state.admit = true;
  expect(next.release.pins.releaseHash).not.toBe(host.release.pins.releaseHash);
  expect(next.release.release.audience).toBe(runtime.audience);
  expect(next.release.release.revision).toBe(host.release.release.revision);
  const response = await runtime.handle(invocation(next));
  expect([response.status, await response.text()]).toEqual([404, ""]);
  noProtectedEffects(next);
});

it("requires the independently pinned deployment ID to match even if the release has not changed", async () => {
  const host = await closedHost();
  const runtime = await host.boot();
  host.release.state.admit = true;
  host.observed.deploymentId = "dpl_other";
  expect((await runtime.handle(invocation(host))).status).toBe(404);
  noProtectedEffects(host);
});

it("restarts under fresh closed admission without reusing prior authority", async () => {
  const first = await closedHost();
  const prior = await first.boot();
  stop.abort();
  expect((await prior.handle(invocation(first))).status).toBe(404);
  noProtectedEffects(first);
  vi.restoreAllMocks();
  vi.resetModules();
  stop = new AbortController();
  const restarted = await closedHost();
  const current = await restarted.boot();
  expect((await current.handle(invocation(restarted))).status).toBe(404);
  noProtectedEffects(restarted);
});
