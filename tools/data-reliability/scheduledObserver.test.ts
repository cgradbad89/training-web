// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sign, generateKeyPairSync } from "node:crypto";
import { witnessMessage } from "./settlementWitness";
import { digest } from "@/lib/garmin/routineContracts.server";
import { initialDailyState, initialSyncState, type SyncResult } from "@/lib/garmin/scheduledSync.server";
import * as gates from "./receiptGate";
import { fixtureControls } from "./permitFixtures";
import { prepareObserver, receiptTerms } from "./receiptBinding";
import { observation, owner, revision, when } from "./observerFixtures";
import { fixtures } from "./reviewFixtures";
import type { Settlement } from "./scheduledObserver";

const app = vi.hoisted(() => ({
  dispatch: undefined as unknown as (req: object, res: object) => Promise<void>,
  auth: vi.fn(), json: vi.fn(), run: vi.fn(), read: vi.fn(), daily: vi.fn(), reply: vi.fn(),
}));
vi.mock("node:http", async original => ({
  ...await original<typeof import("node:http")>(),
  createServer(dispatch: typeof app.dispatch) { app.dispatch = dispatch; return { listen: vi.fn() }; },
}));
vi.mock("../garmin-private-worker/d27Identity.mts", () => ({
  serviceIdentity: async () => ({ google: {}, audience: "fixture", uid: "fixture" }),
  account: () => "fixture", environment: (key: string) => key === "GARMIN_D27_ACCOUNT_DIGEST" ? digest(owner) : "fixture", coverageURL: () => "https://example.invalid",
  reply: app.reply, verifyCaller: () => app.auth, requestJson: app.json,
}));
vi.mock("../garmin-private-worker/ownerSdk.mts", () => ({ qualifyOwnerSdk: async () => {} }));
vi.mock("../garmin-private-worker/d27Trace.mts", () => ({ trace: { begin() {}, enter() {}, failed() {} } }));
vi.mock("@/lib/garmin/ownerDatabase.server", () => ({ database: () => ({}) }));
vi.mock("@/lib/garmin/scheduledSyncStore.server", () => ({
  scheduledSyncStore: () => ({ read: app.read, readDaily: app.daily }),
}));
vi.mock("@/lib/garmin/d27Detail.server", async original => ({
  ...await original<typeof import("@/lib/garmin/d27Detail.server")>(), detailObjects: () => ({}),
}));
vi.mock("@/lib/garmin/scheduledSync.server", async original => ({
  ...await original<typeof import("@/lib/garmin/scheduledSync.server")>(), createGarminSync: () => app.run,
}));

const parts = { accountLineage: owner, bindingRevision: owner, accountDigest: digest(owner) };
const open = () => observation("d27", [parts, owner, owner]);
const { pin, context } = fixtures.selected[0];
const time = () => new Date().toISOString();
function imported(): SyncResult {
  return { status: "imported", importedActivityIds: [pin.id], issues: [], ranAt: time() };
}
function proof(execution: string): Settlement {
  return { execution, imports: [{ id: pin.id, startMs: pin.startMs, claim: pin.claim, object: pin.object,
    fingerprint: pin.receiptFingerprint, settlement: context.settlement, activeGeneration: pin.object.sha256,
    publicationRevision: pin.publicationRevision, state: "imported", outcome: "published", claimedAt: when, withdrawn: false }],
    days: [{ date: "2027-01-02", storedAt: when, checksum: digest("persisted") }] };
}
let world: ReturnType<typeof open>;
function state(result: SyncResult, healthDone = true) {
  app.run.mockResolvedValue(result);
  app.read.mockResolvedValue({ ...initialSyncState(Date.now()), paused: false, hourly: true, firstSettled: true, last: result });
  app.daily.mockResolvedValue({ ...initialDailyState(Date.now()), scheduledAttempts: world.binding.slot.attempt,
    workoutsDone: true, healthDone, last: { ranAt: time(), days: 1, status: "stored" } });
}
const request = { url: "/d27/scheduled" };
async function invoke(code = 200, req = request) {
  const response = {};
  await app.dispatch(req, response);
  expect(app.reply).toHaveBeenLastCalledWith(response, code, expect.any(Object));
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(when);
  vi.stubEnv("GARMIN_D27_ALL_RUNS", "off");
  vi.stubEnv("GARMIN_D27_ADDED_KINDS", "off");
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  vi.spyOn(console, "log").mockImplementation(() => {});
  await import("../garmin-private-worker/d27Main.mts");
  vi.clearAllMocks();
  app.json.mockResolvedValue({});
  app.auth.mockResolvedValue(undefined);
  world = open();
  state(imported());
});
afterEach(() => {
  world?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
function bind() {
  return vi.spyOn(gates, "workerBinding").mockImplementation(r => r === request ? world.binding : null);
}
it("keeps the real scheduled handler closed, without a service call, additional reads or changed reply", async () => {
  expect(gates.workerBinding(request)).toBeNull();
  await invoke();
  expect(app.run).toHaveBeenCalledWith("scheduled", expect.any(AbortSignal));
  expect(app.read).toHaveBeenCalledTimes(2);
  expect(app.daily).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
  expect((await world.reopen())?.status).toBe("missing");
});
it("binds only after authentication and body validation, never for owner requests", async () => {
  const lookup = bind();
  app.auth.mockRejectedValueOnce(Error("synthetic"));
  await invoke(409);
  app.json.mockResolvedValueOnce({ enabled: true });
  await invoke(409);
  app.json.mockResolvedValueOnce({ action: "status" });
  await invoke(200, { url: "/d27/owner" });
  expect(lookup).not.toHaveBeenCalled();
  expect(app.run).not.toHaveBeenCalled();
});
it("recovers exact published and daily counts separately from ACK, suppressing duplicate observers only", async () => {
  bind();
  expect(await world.book.delivery(world.slot, "acknowledged")).toBe("recorded");
  expect(await world.reopen()).toMatchObject({ status: "missing", lastSuccessAt: null });
  world.binding.witness = vi.fn(async key => {
    vi.setSystemTime(when + 1500);
    return proof(key);
  });
  app.run.mockImplementationOnce(async () => {
    const r = imported();
    vi.setSystemTime(when + 35);
    return r;
  });
  await invoke();
  const saved = await world.reopen();
  expect(saved).toMatchObject({ revision, status: "succeeded", delivery: "acknowledged", responseCode: 200,
    durationMs: 35, endedAt: when + 35, lastSuccessAt: when + 35, totals: { processed: 2, updated: 2, skipped: 0 } });
  expect(JSON.stringify(saved)).not.toContain(pin.id);
  await invoke();
  expect(await world.reopen()).toEqual(saved);
  expect(app.run).toHaveBeenCalledTimes(2);
  expect(world.binding.witness).toHaveBeenCalledOnce();
});
it.each(["absent","stale","wrong-attempt","generation","duplicate","withdrawn","claim","daily","exception"])(
  "never reports successful publication from a 200 with %s proof", async kind => {
    bind();
    world.binding.witness = async key => {
      const p = proof(key);
      if (kind === "absent") return null;
      if (kind === "exception") throw Error("sensitive failure");
      if (kind === "wrong-attempt") p.execution = digest("other");
      if (kind === "stale") p.imports[0].claimedAt--;
      if (kind === "generation") p.imports[0].activeGeneration = digest("other");
      if (kind === "claim") p.imports[0].claim = digest("other");
      if (kind === "withdrawn") Object.assign(p.imports[0], { withdrawn: true });
      if (kind === "duplicate") p.imports.push(p.imports[0]);
      if (kind === "daily") p.days = [];
      return p;
    };
    await invoke();
    const saved = await world.reopen();
    expect(saved).toMatchObject({ delivery: "unknown", responseCode: 200, lastSuccessAt: null });
    expect(["failed","partial"]).toContain(saved?.status);
    expect(saved?.counts?.published).toBe(kind === "daily" ? 1 : 0);
  });
it("preserves 503 and retry timing, separate attempt identity, and no eligible work", async () => {
  bind();
  state(imported(), false);
  await invoke(503);
  expect(await world.reopen()).toMatchObject({ responseCode: 503, status: "failed" });
  vi.setSystemTime(when + 600000);
  world.binding.slot = { ...world.slot, attempt: 2 };
  world.binding.instance = digest(world.binding.slot);
  state({ ...imported(), status: "nothing_new", importedActivityIds: [] });
  app.daily.mockResolvedValue({ ...initialDailyState(Date.now()), scheduledAttempts: 2,
    workoutsDone: true, healthDone: true, last: { ranAt: time(), status: "nothing_new", days: 0 } });
  await invoke();
  expect(await world.reopen(world.binding.slot)).toMatchObject({ responseCode: 200, status: "no-eligible", attempt: 2 });
});
it("keeps interrupted execution separate from the error reply", async () => {
  bind();
  app.run.mockRejectedValueOnce(Error("sensitive failure"));
  await invoke(409);
  expect(await world.reopen()).toMatchObject({ status: "interrupted", lastSuccessAt: null, responseCode: null });
});
it.each(["lost","throw","revoke","unbound","mismatch","pending"])("isolates a %s observer without waiting or retrying the job", async kind => {
  const gate = bind();
  if (kind === "lost") world.binding.port = { ...world.binding.port, exchange: async () => { throw Error("lost"); } };
  if (kind === "throw") gate.mockImplementation(() => { throw Error(); });
  if (kind === "revoke") world.stop.abort();
  if (kind === "unbound") gate.mockReturnValue(null);
  if (kind === "mismatch") world.binding.scope.sourceDigest = digest("changed");
  if (kind === "pending") world.binding.port = { ...world.binding.port, load: () => new Promise(() => {}) };
  await invoke();
  world.stop.abort();
  expect(app.run).toHaveBeenCalledOnce();
  expect((await world.reopen())?.status).toBe("missing");
});

it("keeps the winning receipt under concurrent starts and an independent disable", async () => {
  const gate = bind();
  world.binding.witness = vi.fn(async key => proof(key));
  await Promise.all([invoke(), invoke()]);
  const prior = await world.reopen();
  expect(prior).toMatchObject({ status: "succeeded", totals: { updated: 2 } });
  expect(world.binding.witness).toHaveBeenCalledOnce();
  gate.mockReturnValue(null);
  await invoke();
  expect(app.run).toHaveBeenCalledTimes(3);
  expect(await world.reopen()).toEqual(prior);
});

it("authenticates before resolving one signed observer and requires a persisted daily point", async () => {
  const c = fixtureControls();
  const { slot, scope, instance, port, stop } = world.binding;
  const invocation = { slot, scope, revision, instance };
  const permit = c.permit("observe",revision,receiptTerms(invocation));
  const keys = generateKeyPairSync("ed25519");
  const source = { owner, account: owner, accountDigest: digest(owner), namespace: owner,
    bindingRevision: owner, claimVersion: owner, provider: "garmin" as const };
  const project = "demo-d18-000000000001";
  const date = "2027-01-02";
  const summary = { date, source: "garmin", fetchedAt: time(), steps: 765 };
  const read = vi.fn(async (name: string, limit: number) => {
    if (name !== "projects/"+project+"/databases/(default)/documents/users/fixture/garminDailyHealth/"+date ||
      limit !== 16384) throw Error("unexpected point");
    return Buffer.from(JSON.stringify({ name, updateTime: time(), fields: { date: { stringValue: date },
      source: { stringValue: "garmin" }, fetchedAt: { stringValue: time() }, steps: { integerValue: "765" } } }));
  });
  const resolver = await prepareObserver({ controls: c.controls, port, stop, retain: p => !!world.tasks.push(p),
    witness: { project, source, key: keys.publicKey, get: read, proof: async execution => {
      const body = JSON.stringify({ execution, issued: when, expires: when + 5000, selection: null,
        days: [{ date, revision: time(), checksum: digest(summary) }] });
      return { body, signature: sign(null,witnessMessage(project,source,body),keys.privateKey).toString("base64url") };
    } } },request,invocation,permit);
  expect(resolver).toBeTruthy();
  const lookup = vi.spyOn(gates,"workerBinding").mockImplementation(resolver!.resolve);
  app.auth.mockRejectedValueOnce(Error("denied"));
  await invoke(409);
  expect(lookup).not.toHaveBeenCalled();
  state({ status: "nothing_new", importedActivityIds: [], issues: [], ranAt: time() });
  await invoke();
  const row = await world.reopen();
  expect(row).toMatchObject({ status: "succeeded", delivery: "unknown", daily: "verified", totals: { updated: 1 } });
  expect(read).toHaveBeenCalledTimes(1);
  c.withdrawal.abort();
  expect(await world.reopen()).toEqual(row);
});
