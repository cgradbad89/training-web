// @vitest-environment node
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { digest } from "@/lib/garmin/routineContracts.server";
import { fixtures, selection, signal } from "./reviewFixtures";
import { fixtureControls } from "./permitFixtures";
import { settlementWitness, workerSource, witnessMessage, type WitnessPlan } from "./settlementWitness";
import { receiptTerms, prepareObserver, recordDelivery, type Invocation } from "./receiptBinding";
import { observation, revision, when } from "./observerFixtures";
import { observe } from "./receiptObserver";

const keys = generateKeyPairSync("ed25519");
const { project, source } = selection();
const day = { date: "2027-01-03", source: "garmin", fetchedAt: new Date(when).toISOString(), steps: 321 };
const stamp = new Date(when).toISOString();
const path = "projects/" + project + "/databases/(default)/documents/users/" + source.owner + "/garminDailyHealth/" + day.date;
function example() {
  const app = fixtureControls();
  const scope = { mode: "isolated-emulator" as const, service: "d27-worker" as const,
    ownerDigest: digest(source.owner), sourceDigest: digest(workerSource(source)) };
  const pin: Invocation = { scope, slot: { job: "d27", scheduledAt: when, attempt: 1 }, revision, instance: digest("job") };
  const terms = receiptTerms(pin);
  const { execution } = terms;
  const plan: WitnessPlan = { issued: when, expires: when + 5000, execution, selection: null,
    days: [{ date: day.date, revision: stamp, checksum: digest(day) }] };
  const fields = { date: { stringValue: day.date }, source: { stringValue: day.source },
    fetchedAt: { stringValue: day.fetchedAt }, steps: { integerValue: String(day.steps) } };
  const wire = { name: path, updateTime: stamp, fields };
  const get = vi.fn(async () => Buffer.from(JSON.stringify(wire)));
  const proof = vi.fn(async () => {
    const body = JSON.stringify(plan);
    return { body, signature: sign(null,witnessMessage(project,source,body),keys.privateKey).toString("base64url") };
  });
  const service = { project, source, key: keys.publicKey, get, proof };
  const stop = new AbortController();
  const verify = () => settlementWitness(service,execution,{ stop: stop.signal, current: () => stop.signal.throwIfAborted() });
  return { ...app, pin, terms, plan, wire, get, proof, service, execution, verify, stop };
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(when); });
afterEach(() => { vi.useRealTimers(); });

it("verifies a single exact stored day and releases no health fields", async () => {
  const f = example(), read = f.verify();
  const result = await read(f.execution,signal());
  expect(result).toEqual({ execution: f.execution, imports: [], days: [{ date: day.date, storedAt: when, checksum: digest(day) }] });
  expect(await read(f.execution,signal())).toBeNull();
  expect(f.get).toHaveBeenCalledExactlyOnceWith(path,16384,expect.any(AbortSignal));
  expect(JSON.stringify(result)).not.toContain("steps");
});
it.each(["execution","signature","expired","too-many","duplicate","date","claims","cancel"])(
  "rejects %s before witness points", async reason => {
    const f = example();
    if (reason === "execution") f.plan.execution = digest("other");
    if (reason === "signature") f.proof.mockResolvedValue({ body: JSON.stringify(f.plan), signature: "A".repeat(86) });
    if (reason === "expired") f.plan.expires = when;
    if (reason === "too-many") f.plan.days = Array(32).fill(f.plan.days[0]);
    if (reason === "duplicate") f.plan.days.push(f.plan.days[0]);
    if (reason === "date") f.plan.days[0].date = "../../other";
    if (reason === "claims") f.plan.selection = { ...selection(project,[0,1,2,3,4,5,6]), expires: f.plan.expires };
    if (reason === "cancel") f.stop.abort();
    expect(await f.verify()(f.execution,signal())).toBeNull();
    expect(f.get).not.toHaveBeenCalled();
  });
it.each(["wrong","revision","oversize","changed","throw","late"])("stops on %s readback without retry", async reason => {
  const f = example();
  if (reason === "wrong") f.wire.name += "1";
  if (reason === "revision") f.wire.updateTime = new Date(when - 1).toISOString();
  if (reason === "oversize") f.get.mockResolvedValue(Buffer.alloc(16385));
  if (reason === "changed") f.wire.fields.steps.integerValue = "4321";
  if (reason === "throw") f.get.mockRejectedValue(Error("hidden"));
  if (reason === "late") f.get.mockImplementation(async () => {
    vi.setSystemTime(when + 5001);
    return Buffer.from(JSON.stringify(f.wire));
  });
  expect(await f.verify()(f.execution,signal())).toBeNull();
  expect(f.get).toHaveBeenCalledTimes(1);
});
it.each(["unretained","wrong-service","changed-account","no-witness","closed","revoked"])(
  "holds the %s observer before any receipt I/O", async reason => {
    const f = example(), permit = f.permit("observe",revision,f.terms);
    const port = { load: vi.fn(), exchange: vi.fn() };
    if (reason === "revoked") f.withdrawal.abort();
    if (reason === "wrong-service") f.pin.scope.service = "half-marathon-capture";
    if (reason === "changed-account") f.pin.scope.sourceDigest = digest("changed");
    expect(await prepareObserver(reason === "closed" ? undefined : { controls: f.controls, port,
      witness: reason === "no-witness" ? undefined : f.service, stop: signal(), retain: () => reason !== "unretained" },
      {}, f.pin, permit)).toBeNull();
    expect(port.load).not.toHaveBeenCalled();
    expect(port.exchange).not.toHaveBeenCalled();
    expect(f.proof).not.toHaveBeenCalled();
  });
it("binds delivery to its own grant and preserves the receipt through closure", async () => {
  const world = observation("half-marathon", ["synthetic"]);
  try {
    vi.setSystemTime(world.slot.scheduledAt);
    const pin = { scope: world.binding.scope, slot: world.slot, revision, instance: world.binding.instance };
    const req = {}, app = fixtureControls(), delivery = fixtureControls();
    const shared = { port: world.binding.port, stop: world.stop.signal };
    const token = delivery.permit("delivery",revision,receiptTerms(pin,"acknowledged"));
    expect(await recordDelivery({ ...shared,controls: delivery.controls },pin,"rejected",token)).toBe("unconfirmed");
    expect(await recordDelivery({ ...shared,controls: delivery.controls },pin,"acknowledged",token)).toBe("recorded");
    expect(await world.reopen()).toMatchObject({ delivery: "acknowledged", status: "missing" });
    const permit = app.permit("observe",revision,receiptTerms(pin));
    const service = { ...shared, controls: app.controls, retain: (p: Promise<void>) => !!world.tasks.push(p) };
    const resolver = await prepareObserver(service,req,pin,permit);
    expect(resolver?.resolve({})).toBeNull();
    const bound = resolver!.resolve(req);
    const observer = observe(bound,"half-marathon","fixture",["synthetic"],revision);
    expect(resolver!.resolve(req)).toBeNull();
    observer!.interrupt();
    const row = await world.reopen();
    expect(row).toMatchObject({ delivery: "acknowledged", status: "interrupted", lastSuccessAt: null });
    expect(await prepareObserver(service,req,pin,permit)).toBeNull();
    app.withdrawal.abort();
    expect(await world.reopen()).toEqual(row);
  } finally { world.close(); }
});

function fieldsOf(row: Record<string,unknown>): Record<string,unknown> {
  return Object.fromEntries(Object.entries(row).map(([k,v]) => [k, tagged(v)]));
}
function tagged(x: unknown): unknown {
  if (x === null) return { nullValue: null };
  if (typeof x === "string") return { stringValue: x };
  if (typeof x === "number") return { doubleValue: x };
  if (typeof x === "boolean") return { booleanValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(tagged) } };
  if (x instanceof Date) return { timestampValue: x.toISOString() };
  return { mapValue: { fields: fieldsOf(x as Record<string,unknown>) } };
}

it.each(["current","withdrawn","claim","revision","foreign"])("cross-checks the %s publication with no detail fetch", async mode => {
  const f = example(), { pin, context } = fixtures.selected[0];
  f.plan.days = [];
  const s = f.plan.selection = selection();
  s.expires = f.plan.expires;
  const target = s.targets[0];
  target.parentStamp = target.receiptStamp = target.claimStamp = stamp;
  const parent = JSON.parse(await fixtures.reader.get("parent",pin,signal())).data;
  const receipt = JSON.parse(await fixtures.reader.get("receipt",pin,signal())).data;
  const claim = structuredClone(context.imported);
  parent.startDate = new Date(parent.startDate);
  parent.endDate = new Date(parent.endDate);
  if (mode === "withdrawn") receipt.outcome = "withdrawn";
  if (mode === "revision") parent.publicationRevision++;
  if (mode === "claim") claim.id = "23";
  if (mode === "foreign") s.source.owner = "elsewhere";
  const names: string[] = [];
  const service = { ...f.service, async get(name: string) {
    names.push(name);
    const data = name.includes("/d27Claims/") ? claim : name.includes("/healthWorkouts/") ? parent : receipt;
    return Buffer.from(JSON.stringify({ name, fields: fieldsOf(data), updateTime: stamp }));
  } };
  const read = settlementWitness(service,f.execution,{ current() {}, stop: signal() });
  const outcome = await read(f.execution,signal());
  if (mode === "current") {
    expect(outcome?.imports).toMatchObject([{ id: pin.id, state: "imported", outcome: "published",
      fingerprint: pin.receiptFingerprint, activeGeneration: pin.object.sha256 }]);
    expect(names).toHaveLength(3);
  } else expect(outcome).toBeNull();
  expect(names.length).toBeLessThanOrEqual(3);
  expect(names.every(n => n.includes("/documents/") && !n.includes(".json"))).toBe(true);
  if (mode === "foreign") expect(names).toHaveLength(0);
});
