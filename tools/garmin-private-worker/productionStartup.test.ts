// @vitest-environment node
import { Buffer } from "node:buffer";
import { generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  createProductionHttpServer, initializeProductionWorker, productionWorkerTarget,
  type ProductionWorkerManifest, type ProductionWorkerPorts,
} from "./productionStartup.mts";

const at = 1_800_000_000_000;
const revision = productionWorkerTarget.service + "-00001-synthetic";
const keys = generateKeyPairSync("ed25519");
const someoneElse = generateKeyPairSync("ed25519");
const manifest: ProductionWorkerManifest = {
  version: 1, projectId: productionWorkerTarget.projectId, projectNumber: productionWorkerTarget.projectNumber,
  region: productionWorkerTarget.region, service: productionWorkerTarget.service, revision, origin: productionWorkerTarget.origin,
  serviceAccount: productionWorkerTarget.serviceAccount, notBefore: at - 1000, dispatchCutoff: at + 30_000,
  observeUntil: at + 90_000, configuration: Buffer.from('{"synthetic":true}').toString("base64url"),
};
const deployment = (value = manifest) => {
  const bytes = Buffer.from(JSON.stringify(value));
  return { manifest: bytes, signature: sign(null, bytes, keys.privateKey) };
};
const fixture = () => {
  let tick = at;
  const runtime = { platform: "linux", arch: "x64", node: "24.24.0", now: () => tick,
    env: { NODE_ENV: "production", K_SERVICE: manifest.service, K_CONFIGURATION: manifest.service, K_REVISION: revision } };
  const abort = new AbortController();
  const handler = vi.fn(async () => Response.json({ state: "completed" }));
  const ports = { ownerTrustAnchor: keys.publicKey, identifyRuntime: vi.fn(async () => ({
    projectId: manifest.projectId, projectNumber: manifest.projectNumber, region: manifest.region,
    serviceAccount: manifest.serviceAccount,
  })), buildHandler: vi.fn<ProductionWorkerPorts['buildHandler']>(() => handler) } satisfies ProductionWorkerPorts;
  const get = () => new Request(manifest.origin + productionWorkerTarget.path);
  const post = () => new Request(manifest.origin + productionWorkerTarget.path, { method: "POST" });
  return { runtime, abort, ports, handler, get, post, time: (v: number) => { tick = v; } };
};

it("defaults disabled without a build-pinned anchor or signed configuration; no metadata or ports", async () => {
  const f = fixture();
  for (const startup of [
    initializeProductionWorker(undefined, f.ports, f.abort.signal, f.runtime),
    initializeProductionWorker(deployment(), { ...f.ports, ownerTrustAnchor: undefined }, f.abort.signal, f.runtime),
  ]) {
    const handle = await startup;
    expect(await (await handle(f.get())).json()).toEqual({ state: "disabled" });
  }
  expect(f.ports.identifyRuntime).not.toHaveBeenCalled();
  expect(f.ports.buildHandler).not.toHaveBeenCalled();
});

it("rejects unchecked environment, wrong runtime, signature, revision, unsigned mutation, and noncanonical JSON", async () => {
  const f = fixture();
  const original = deployment();
  const nonCanonical = Buffer.from(JSON.stringify(manifest, null, 1));
  const cases = [
    { d: original, runtime: { ...f.runtime, env: { ...f.runtime.env, NODE_OPTIONS: "--import danger" } } },
    { d: original, runtime: { ...f.runtime, platform: "darwin" } },
    { d: original, runtime: { ...f.runtime, env: { ...f.runtime.env, K_REVISION: "unreviewed" } } },
    { d: { ...original, signature: sign(null, original.manifest, someoneElse.privateKey) } },
    { d: { ...original, manifest: Buffer.from(JSON.stringify({ ...manifest, observeUntil: at + 900_000 })) } },
    { d: { manifest: nonCanonical, signature: sign(null, nonCanonical, keys.privateKey) } },
    { d: deployment({ ...manifest, region: "us-west2" }) },
  ];
  for (const c of cases) {
    const handle = await initializeProductionWorker(c.d, f.ports, f.abort.signal, c.runtime ?? f.runtime);
    expect(await (await handle(f.get())).json()).toEqual({ state: "disabled" });
  }
  expect(f.ports.identifyRuntime).not.toHaveBeenCalled();
  expect(f.ports.buildHandler).not.toHaveBeenCalled();
});

it("read metadata once; mismatched project number/account do not compose runtime", async () => {
  const f = fixture();
  f.ports.identifyRuntime.mockResolvedValueOnce({
    projectId: manifest.projectId, projectNumber: "1234", region: manifest.region, serviceAccount: "wrong",
  });
  const handle = await initializeProductionWorker(deployment(), f.ports, f.abort.signal, f.runtime);
  expect(await (await handle(f.get())).json()).toEqual({ state: "disabled" });
  expect(f.ports.identifyRuntime).toHaveBeenCalledOnce();
  expect(f.ports.buildHandler).not.toHaveBeenCalled();
});

it("composes exact signed pins once; cutoff denies POST and observation deadline denies GET", async () => {
  const f = fixture();
  const handle = await initializeProductionWorker(deployment(), f.ports, f.abort.signal, f.runtime);
  expect(f.ports.buildHandler).toHaveBeenCalledExactlyOnceWith(manifest, f.abort.signal);
  expect(Object.isFrozen(f.ports.buildHandler.mock.calls[0][0])).toBe(true);
  expect(await (await handle(f.post())).json()).toEqual({ state: "completed" });
  f.time(manifest.dispatchCutoff);
  expect(await (await handle(f.post())).json()).toEqual({ state: "partial", issue: "review" });
  expect(await (await handle(f.get())).json()).toEqual({ state: "completed" });
  f.time(manifest.observeUntil);
  expect(await (await handle(f.get())).json()).toEqual({ state: "partial", issue: "review" });
  expect(f.handler).toHaveBeenCalledTimes(2);
});

it("can warm during the signed window while denying POST before the final 30 seconds", async () => {
  const f = fixture();
  const early = { ...manifest, notBefore: at - 60_000, dispatchCutoff: at + 10 * 60_000,
    observeUntil: at + 12 * 60_000 };
  const handle = await initializeProductionWorker(deployment(early), f.ports, f.abort.signal, f.runtime);
  expect(f.ports.identifyRuntime).toHaveBeenCalledOnce();
  expect(f.ports.buildHandler).toHaveBeenCalledOnce();
  expect(await (await handle(f.post())).json()).toEqual({ state: "partial", issue: "review" });
  expect(f.handler).not.toHaveBeenCalled();
  f.time(early.dispatchCutoff - 30_001);
  expect((await handle(f.post())).status).toBe(503);
  expect(f.handler).not.toHaveBeenCalled();
  f.time(early.dispatchCutoff - 30_000);
  expect(await (await handle(f.post())).json()).toEqual({ state: "completed" });
  expect(f.handler).toHaveBeenCalledOnce();
});

it("supports cold read-only observation after cutoff and never reopens writes even after a reset clock", async () => {
  const f = fixture();
  f.time(manifest.dispatchCutoff + 1);
  const handle = await initializeProductionWorker(deployment(), f.ports, f.abort.signal, f.runtime);
  expect((await handle(f.post())).status).toBe(503);
  expect(await (await handle(f.get())).json()).toEqual({ state: "completed" });
  f.time(at);
  expect((await handle(f.post())).status).toBe(503);
  expect(f.handler).toHaveBeenCalledOnce();
  const outside = fixture();
  outside.time(manifest.observeUntil);
  expect(await (await (await initializeProductionWorker(deployment(), outside.ports, outside.abort.signal, outside.runtime))(outside.get())).json())
    .toEqual({ state: "disabled" });
  expect(outside.ports.identifyRuntime).not.toHaveBeenCalled();
});

type HttpResult = { code: number; body: unknown; headers: Record<string, unknown> };
function http(server: ReturnType<typeof createProductionHttpServer>, config: {
  method?: string; path?: string; raw?: readonly string[]; chunks?: readonly Uint8Array[];
} = {}) {
  return new Promise<HttpResult>(resolve => {
    const raw = config.raw ?? ["Authorization", "Bearer fake"];
    const pairs: [string, string][] = [];
    for (let i = 0; i < raw.length; i += 2) pairs.push([raw[i].toLowerCase(), raw[i + 1]]);
    const input = Object.assign(Readable.from(config.chunks ?? []), {
      complete: true, method: config.method ?? "GET", url: config.path ?? productionWorkerTarget.path,
      rawHeaders: raw, headers: Object.fromEntries(pairs),
    });
    let code = 0, heads: Record<string, unknown> = {};
    const out = Object.assign(new EventEmitter(), {
      destroyed: false, writableEnded: false, headersSent: false,
      writeHead(status: number, headers: Record<string, unknown>) {
        this.headersSent = true;
        code = status;
        heads = headers;
        return this;
      },
      end(text: string) {
        this.writableEnded = true;
        resolve({ code, body: JSON.parse(text), headers: heads });
      },
    });
    server.emit("request", input, out);
  });
}

it("reconstructs fixed HTTPS target and allowlisted headers, and never forwards metadata or third-party headers", async () => {
  const handler = vi.fn(async (request: Request) => {
    expect(request.url).toBe(productionWorkerTarget.origin + productionWorkerTarget.path);
    expect(request.headers.get("x-forwarded-host")).toBeNull();
    expect(request.headers.get("cookie")).toBeNull();
    expect(request.headers.get("authorization")).toBe("Bearer fake");
    expect(await request.text()).toBe("{}");
    return Response.json({ state: "completed" }, { headers: { cookie: "do not expose" } });
  });
  const control = new AbortController();
  const server = createProductionHttpServer(handler, control.signal);
  const out = await http(server, { method: "POST", raw: ["Authorization", "Bearer fake", "Content-Length", "2",
    "Content-Type", "application/json", "X-Forwarded-Host", "ambient.invalid", "Cookie", "secret"],
  chunks: [Buffer.from("{}")] });
  expect(out).toMatchObject({ code: 200, body: { state: "completed" }, headers: { "cache-control": "private, no-store" } });
  expect(out.headers.cookie).toBeUndefined();
  expect(handler).toHaveBeenCalledOnce();
  control.abort();
  expect((await http(server)).code).toBe(503);
});

it("denies method, nonexact path, duplicate auth, GET body, and oversized fragmented POST before dispatch", async () => {
  const handler = vi.fn(async () => Response.json({ state: "completed" }));
  const server = createProductionHttpServer(handler, new AbortController().signal);
  for (const [config, expected] of [
    [{ method: "DELETE" }, 405],
    [{ path: productionWorkerTarget.path + "?" }, 404],
    [{ raw: ["Authorization", "Bearer one", "authorization", "Bearer two"] }, 400],
    [{ raw: ["Authorization", "Bearer one", "Content-Length", "2"] }, 400],
    [{ method: "POST", raw: ["Authorization", "Bearer one", "Transfer-Encoding", "chunked", "Content-Type", "application/json"],
      chunks: [Buffer.alloc(129), Buffer.alloc(128)] }, 413],
  ] as const) expect((await http(server, { ...config, ...("raw" in config && { raw: [...config.raw] }),
    ...("chunks" in config && { chunks: [...config.chunks] }) })).code).toBe(expected);
  expect(handler).not.toHaveBeenCalled();
});

it("does not tunnel secret fields in even an internal response", async () => {
  const server = createProductionHttpServer(async () => Response.json({ state: "completed", generation: "secret" }),
    new AbortController().signal);
  expect(await http(server)).toMatchObject({ code: 503, body: { state: "failed" } });
});
