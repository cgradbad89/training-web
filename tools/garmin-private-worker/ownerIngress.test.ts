// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createOwnerWorkerIngress, ownerIngressTarget } from "./ownerIngress.mts";
import { createDurablePrivateImport, type Generation, type ImportPin, type ImportStatus,
  type PrivateImportStore, type PrivateImportTransaction } from "./durableImport.mts";
import { mintPrivateWorkerRequestPermit } from "../../src/lib/garmin/privateWorkerRequestPermit.server";
import { privateWorkerAudience, privateWorkerInvoker } from "../../src/lib/garmin/privateWorkerTransportIdentity.server";

const key = generateKeyPairSync("ed25519");
const pin = (): ImportPin => ({
  owner: "fixture_owner", account: "fixture_account", workout: "fixture_workout",
  command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002",
  cutoff: Date.now() + 10_000,
});
const fixtureBody = (p: ImportPin) => JSON.stringify({ action: "sync", requestId: p.command });
const workload = () => ({
  iss: "https://accounts.google.com", aud: privateWorkerAudience, email: privateWorkerInvoker,
  sub: "101593071715521203217", email_verified: true, exp: Math.floor(Date.now() / 1000) + 60,
});
function request(p: ImportPin, options: {
  method?: "POST" | "GET" | "DELETE"; body?: string; proofOwner?: string; proofBody?: string;
  target?: string; abort?: AbortSignal; proof?: string; dispatch?: string; token?: string; length?: string;
} = {}) {
  const method = options.method ?? "POST";
  const body = method === "POST" ? (options.body ?? fixtureBody(p)) : undefined;
  const proof = options.proof ?? mintPrivateWorkerRequestPermit({
    ...(method === "POST" ? { method, scope: "workouts:sync" } as const : { method: "GET", scope: "workouts:status" } as const),
    ownerUid: options.proofOwner ?? p.owner, target: ownerIngressTarget, commandId: p.command,
    dispatchId: p.dispatch, body: Buffer.from(options.proofBody ?? body ?? "", "utf8"),
  }, key.privateKey, Date.now() + 5_000);
  const headers = new Headers({ authorization: "Bearer " + (options.token ?? "aaa.bbb.ccc") + "~" + proof });
  if (method === "POST") {
    headers.set("content-type", "application/json");
    headers.set("x-garmin-pilot-execution", options.dispatch ?? p.dispatch);
  }
  if (options.length) headers.set("content-length", options.length);
  return new Request(options.target ?? ownerIngressTarget, { method, body, headers, signal: options.abort });
}
function fixture(p = pin()) {
  const ledger = {
    import: vi.fn(async (): Promise<ImportStatus> => "published"),
    status: vi.fn(async () => ({ status: "published" as ImportStatus, generation: { digest: "never disclose" } })),
  };
  const verifyWorkload = vi.fn(async () => workload());
  const handle = createOwnerWorkerIngress({ pin: p, permitKey: key.publicKey, verifyWorkload, ledger });
  return { p, verifyWorkload, ledger, handle };
}
afterEach(() => vi.useRealTimers());

it("independent valid workload cannot substitute for the owner cryptographic proof", async () => {
  const f = fixture();
  for (const x of [request(f.p, { proofOwner: "other" }), request(f.p, { proof: "abc.abc" }),
    request(f.p, { proofBody: fixtureBody(f.p) + "\n" })]) {
    expect((await f.handle(x)).status).toBe(403);
  }
  expect(f.verifyWorkload).toHaveBeenCalledTimes(3);
  expect(f.ledger.import).not.toHaveBeenCalled();
  expect(f.ledger.status).not.toHaveBeenCalled();
});

it("valid owner proof cannot substitute for exact Google claims", async () => {
  const f = fixture();
  for (const override of [{ sub: "000000000000000000000" }, { email: "other" },
    { email_verified: false }, { aud: "https://other.example" }, { iss: "https://other.example" }, { exp: 1 }]) {
    f.verifyWorkload.mockResolvedValueOnce({ ...workload(), ...override });
    expect((await f.handle(request(f.p))).status).toBe(403);
  }
  expect(f.ledger.import).not.toHaveBeenCalled();
});

it("redacts valid status, GET never acquires, and POST uses the frozen owner target", async () => {
  const f = fixture();
  const status = await f.handle(request(f.p, { method: "GET" }));
  expect(await status.json()).toEqual({ state: "completed" });
  expect(status.headers.get("cache-control")).toBe("private, no-store");
  expect(f.ledger.import).not.toHaveBeenCalled();
  expect(await (await f.handle(request(f.p))).json()).toEqual({ state: "completed" });
  expect(f.ledger.import).toHaveBeenCalledTimes(1);
  expect(f.ledger.import).toHaveBeenCalledWith(f.p);
  expect(f.ledger.status).toHaveBeenCalledTimes(2);
});

it("acknowledgement cannot expose a workout when the durable read gate quarantines it", async () => {
  const f = fixture();
  f.ledger.status.mockResolvedValueOnce({ status: "quarantined", generation: { digest: "never disclose" } });
  const reply = await f.handle(request(f.p));
  expect(await reply.json()).toEqual({ state: "partial", issue: "review" });
  expect(f.ledger.import).toHaveBeenCalledTimes(1);
});

it("maps all unsettled, paused, missing and unknown states into the existing API without exposing payload", async () => {
  const f = fixture();
  for (const [status, expected] of [
    ["missing", { state: "idle" }], ["pending", { state: "running" }], ["cancelled", { state: "paused" }],
    ["quarantine-observed", { state: "partial", issue: "review" }],
    ["unexpected-provider-status", { state: "partial", issue: "review" }],
  ] as const) {
    f.ledger.status.mockResolvedValueOnce({ status: status as ImportStatus, generation: { digest: "never disclose" } });
    expect(await (await f.handle(request(f.p, { method: "GET" }))).json()).toEqual(expected);
  }
  f.ledger.import.mockResolvedValueOnce("missing");
  expect(await (await f.handle(request(f.p))).json()).toEqual({ state: "partial", issue: "review" });
});

it("POST completing its durable read at cutoff stays partial; later authenticated GET can confirm on-time evidence", async () => {
  const f = fixture();
  f.ledger.status.mockImplementationOnce(async () => {
    vi.setSystemTime(new Date(f.p.cutoff)); // registered timers have not fired: final absolute check must win
    return { status: "published", generation: { digest: "never disclose" } };
  });
  expect(await (await f.handle(request(f.p))).json()).toEqual({ state: "partial", issue: "review" });
  const later = await f.handle(request(f.p, { method: "GET" }));
  expect(await later.json()).toEqual({ state: "completed" });
  expect(f.ledger.import).toHaveBeenCalledTimes(1);
});

it("POST cannot return running when admission acknowledgement reaches cutoff", async () => {
  const f = fixture();
  f.ledger.import.mockImplementationOnce(async () => {
    vi.setSystemTime(new Date(f.p.cutoff)); // absolute deadline beats a delayed timer
    return "pending";
  });
  expect(await (await f.handle(request(f.p))).json()).toEqual({ state: "partial", issue: "review" });
  expect(f.ledger.status).not.toHaveBeenCalled();
});

it("wrong target, command body and dispatch, oversized body, and DELETE cannot reach ledger", async () => {
  const f = fixture();
  for (const [req, code] of [[request(f.p, { target: ownerIngressTarget + "?" }), 404],
    [request(f.p, { method: "DELETE" }), 405], [request(f.p, { body: '{"action":"retry"}' }), 400],
    [request(f.p, { dispatch: f.p.command }), 400], [request(f.p, { body: "z".repeat(257) }), 503],
    [request(f.p, { length: "9999" }), 503]] as const) expect((await f.handle(req)).status).toBe(code);
  expect(f.ledger.import).not.toHaveBeenCalled();
  expect(f.ledger.status).not.toHaveBeenCalled();
});

it("aborts or crosses cutoff/proof expiry before admission", async () => {
  const expired = fixture({ ...pin(), cutoff: Date.now() - 1 });
  expect((await expired.handle(request(expired.p))).status).toBe(403);
  expect(expired.verifyWorkload).not.toHaveBeenCalled();
  const f = fixture();
  const controller = new AbortController();
  controller.abort();
  expect((await f.handle(request(f.p, { abort: controller.signal }))).status).toBe(503);
  const pending = request(f.p);
  vi.setSystemTime(new Date(Date.now() + 6_000));
  expect((await f.handle(pending)).status).toBe(403);
  expect(f.ledger.import).not.toHaveBeenCalled();
});

it("valid duplicate requests cannot spend the actual synthetic legacy ledger twice", async () => {
  const p = pin();
  function stamp() {
    const ms = Date.now();
    return { seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1_000_000 };
  }
  function slot<T>() {
    let row: { data: T; create: ReturnType<typeof stamp>; update: ReturnType<typeof stamp> } | undefined;
    return {
      read: async () => row,
      save(data: T, when: ReturnType<typeof stamp>, replace = false) {
        if (Boolean(row) !== replace) throw new Error("precondition");
        row = { data, create: row?.create ?? when, update: when };
      },
    };
  }
  const receipt = slot<Parameters<PrivateImportTransaction["createReceipt"]>[0]>();
  const dispatch = slot<ImportPin>();
  const witness = slot<Parameters<PrivateImportTransaction["createWitness"]>[0]>();
  let writes: Array<(when: ReturnType<typeof stamp>) => void> = [];
  const store: PrivateImportStore = {
    async run(_owner, write, fn) {
      writes = [];
      const result = await fn({
        // This detached test intentionally uses a legacy, in-memory acquisition (no provider bytes
        // or signed acquisition seal). A profiled budget must use the required-mode integration tests.
        readAcquisitionBudget: async () => undefined,
        createAcquisitionBudget: () => { throw new Error("unexpected synthetic legacy budget creation"); },
        putAcquisitionBudget: () => { throw new Error("unexpected synthetic legacy budget mutation"); },
        readReceipt: receipt.read, readDispatch: dispatch.read, readWitness: witness.read,
        createReceipt: data => writes.push(when => receipt.save(data, when)),
        putReceipt: data => writes.push(when => receipt.save(data, when, true)),
        createDispatch: data => writes.push(when => dispatch.save(data, when)),
        createWitness: data => writes.push(when => witness.save(data, when)),
      });
      if (!write && writes.length) throw new Error("read-only");
      const ts = stamp();
      for (const apply of writes) apply(ts);
      return result;
    },
  };
  const policyKey = generateKeyPairSync("ed25519");
  const policy = sign(null, Buffer.from(JSON.stringify(["training-web-private-import-v1", "malignant-metro",
    "training-garmin-private", "POST private-import", p.owner, p.account, p.workout, p.command, p.dispatch, p.cutoff])),
  policyKey.privateKey);
  let generation: Generation | undefined;
  const acquire = vi.fn(async () => new Uint8Array([1]));
  const create = vi.fn(async (objectKey: string) => (generation = { key: objectKey, generation: "1",
    digest: "a".repeat(64), created: stamp() }));
  const ports = { acquire, create, stat: async () => generation };
  const make = () => createOwnerWorkerIngress({ pin: p, permitKey: key.publicKey,
    verifyWorkload: async () => workload(), ledger: createDurablePrivateImport({
      pin: p, signature: policy, publicKey: policyKey.publicKey, store, ports,
    }) });
  const first = await make()(request(p));
  const next = await make()(request(p));
  expect(await first.json()).toEqual({ state: "completed" });
  expect(await next.json()).toEqual({ state: "completed" });
  expect(acquire).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);
});
