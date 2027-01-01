// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/half-marathon-capture/route";
import { pilotTarget, type StoredCapture } from "../race-validation/scheduled-capture";
import * as gates from "./receiptGate";
import { fixtureControls } from "./permitFixtures";
import { prepareObserver, receiptTerms } from "./receiptBinding";
import { observation, owner, revision } from "./observerFixtures";

const ports = vi.hoisted(() => ({
  source: vi.fn(), active: vi.fn(), validation: vi.fn(), verifyPolicy: vi.fn(), read: vi.fn(), create: vi.fn(),
}));
vi.mock("../race-validation/capture-service", async original => {
  const service = await original<typeof import("../race-validation/capture-service")>();
  const handleCaptureRequest: typeof service.handleCaptureRequest = (request, deps, observer) =>
    service.handleCaptureRequest(request, { ...deps, sleep: async () => {},
      createFirestore: async () => ({ db: {} as never, async dispose() {} }) }, observer);
  return { ...service, handleCaptureRequest };
});
vi.mock("../race-validation/capture-source", () => ({
  createFirestoreCaptureReader: () => ports.source, createRaceMetadataReader: () => ({ active: ports.active }),
}));
vi.mock("../race-validation/capture-storage", () => ({ createPrivateCaptureStore: () => ports }));
vi.mock("../race-validation/capture-credentials", () => ({
  CAPTURE_SCOPES: {}, createImpersonatedCredential: () => ({}),
}));
vi.mock("../race-validation/prediction-service", () => ({ handlePredictionValidation: ports.validation }));

const config = {
  HM_CAPTURE_ENABLED: "true", CRON_SECRET: "synthetic-scheduler-test-no-credentials", HM_CAPTURE_PROJECT_ID: "demo",
  HM_CAPTURE_OWNER_UID: owner, HM_CAPTURE_SUBJECT: "synthetic", HM_CAPTURE_RACE_ID: "pilot",
  HM_CAPTURE_AUTHORIZATION: "trial", HM_CAPTURE_BUCKET: "synthetic", HM_CAPTURE_WIF_AUDIENCE: "fixture",
  HM_CAPTURE_WRITER_SA: "w", HM_CAPTURE_VERIFIER_SA: "v", HM_CAPTURE_READER_SA: "r", VERCEL_GIT_COMMIT_SHA: revision,
};
const source = ["demo", "synthetic", pilotTarget("synthetic", "pilot")];
const target = "https://example.invalid/api/half-marathon-capture";
const headers = { authorization: "Bearer " + config.CRON_SECRET };
const request = new Request(target, { headers });
let world: ReturnType<typeof observation>;
const bind = () => vi.spyOn(gates, "captureBinding").mockImplementation(r => r === request ? world.binding : null);
function due() {
  world.slot.scheduledAt = Date.parse("2027-02-20T17:00:00Z");
  vi.setSystemTime(world.slot.scheduledAt);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.resetAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Offline"); }));
  vi.spyOn(console, "info").mockImplementation(() => {});
  for (const [key,value] of Object.entries(config)) vi.stubEnv(key, value);
  world = observation("half-marathon", source);
  vi.setSystemTime(world.slot.scheduledAt);
  const objects = new Map<string,StoredCapture>();
  ports.verifyPolicy.mockResolvedValue({ retentionLocked: true });
  ports.read.mockImplementation(async name => objects.get(name) ?? null);
  ports.create.mockImplementation(async (name, artifact) => {
    vi.setSystemTime(Date.now() + 100);
    objects.set(name, { createdAt: new Date().toISOString(), generation: "123456", artifact });
    return "created";
  });
  ports.source.mockImplementation(async () => ({
    capturedAt: new Date().toISOString(), reference: "synthetic-read", counts: { workouts: 0, races: 0, overrides: 0 },
    coverage: { workouts: "complete", races: "complete", overrides: "complete", workoutsFrom: "2026-01-01", limitations: [] },
    inputs: { workouts: [], races: [], overrides: [] },
  }));
});
afterEach(() => {
  world.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps the deployed GET off and refuses unauthenticated or targeted requests", async () => {
  expect(gates.captureBinding(request)).toBeNull();
  const closed = await GET(request);
  expect(await closed.json()).toEqual({ status: "idle" });
  const lookup = bind();
  expect((await GET(new Request(target))).status).toBe(401);
  await GET(new Request(target + "?race=pilot", { headers }));
  expect(lookup).not.toHaveBeenCalled();
  expect(world.tasks).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});
it("distinguishes no eligible checkpoints from persisted work", async () => {
  bind();
  expect(await (await GET(request)).json()).toEqual({ status: "idle" });
  expect(await world.reopen()).toMatchObject({ status: "no-eligible", totals: { processed: 0, updated: 0 }, lastSuccessAt: null });
  expect(ports.create).not.toHaveBeenCalled();
});
it("retains the verified generation outcome after service restart without storing the generation or source", async () => {
  due();
  bind();
  ports.source.mockRejectedValueOnce(Error("outage"));
  const reply = await GET(request);
  expect(await reply.json()).toMatchObject({ status: "abstained", attempts: 2, generation: "123456" });
  const saved = await world.reopen();
  expect(saved).toMatchObject({ revision, status: "succeeded", delivery: "unknown", responseCode: 200,
    durationMs: 100, totals: { processed: 1, updated: 1 }, counts: { sourceRetries: 1, abstained: 1 } });
  expect(JSON.stringify(saved)).not.toMatch(/123456|pilot|synthetic-read|bucket|generation/);
  expect(ports.read).toHaveBeenCalledTimes(3);
  expect(ports.create).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});
it("keeps the original durable generation on a later duplicate slot", async () => {
  due();
  await GET(request);
  bind();
  world.slot.scheduledAt += 4 * 3600000;
  vi.setSystemTime(world.slot.scheduledAt);
  expect(await (await GET(request)).json()).toMatchObject({ status: "duplicate" });
  expect(await world.reopen()).toMatchObject({ status: "duplicate", totals: { skipped: 1, updated: 0 }, lastSuccessAt: null });
  expect(ports.create).toHaveBeenCalledOnce();
});
it("observes all enrolled checkpoints and the validation lane before reporting the combined outcome", async () => {
  due();
  bind();
  vi.stubEnv("HM_CAPTURE_AUTO_ENROLL", "true");
  vi.stubEnv("PREDICTION_VALIDATION_ENABLED", "true");
  ports.active.mockResolvedValue({ races: [{ id: "second", raceDate: "2027-03-20", raceDistance: "halfMarathon", isActive: true }], overflow: false });
  ports.validation.mockResolvedValue(Response.json({ status: "incomplete", generation: "777" }));
  const reply = await GET(request);
  const body = await reply.json();
  expect(body.checkpoint).toMatchObject({ tracked: 2 });
  expect(body.validation).toEqual({ status: "incomplete", generation: "777" });
  expect(await world.reopen()).toMatchObject({ status: "partial", reason: "incomplete", counts: { checkpoints: 2, persisted: 3 },
    responseCode: 200, lastSuccessAt: null });
});
it("does not count an unverified generation as durable", async () => {
  due();
  bind();
  ports.read.mockResolvedValue(null);
  expect((await GET(request)).status).toBe(500);
  expect(await world.reopen()).toMatchObject({ status: "failed", totals: { updated: 0 }, lastSuccessAt: null });
});
it("isolates a receipt failure and independent disable from capture and readback", async () => {
  due();
  const lookup = bind();
  world.binding.port = { ...world.binding.port, load: async () => { throw Error("private"); } };
  expect(await (await GET(request)).json()).toMatchObject({ status: "abstained" });
  lookup.mockReturnValue(null);
  expect(await (await GET(request)).json()).toMatchObject({ status: "duplicate" });
  expect(await world.reopen()).toMatchObject({ status: "missing" });
  expect(ports.create).toHaveBeenCalledOnce();
});
it("keeps a pending validation failure separate from checkpoint success and rethrows unchanged", async () => {
  due();
  bind();
  vi.stubEnv("PREDICTION_VALIDATION_ENABLED", "true");
  ports.validation.mockRejectedValue(Error("injected interruption"));
  await expect(GET(request)).rejects.toThrow("injected interruption");
  expect(await world.reopen()).toMatchObject({ status: "interrupted", lastSuccessAt: null });
});

it("collects a signed service-bound checkpoint on the authenticated GET and verifies it after reopening", async () => {
  due();
  const app = fixtureControls();
  const { slot, scope, instance, port, stop } = world.binding;
  const invocation = { slot, scope, revision, instance };
  const token = app.permit("observe",revision,receiptTerms(invocation));
  const resolver = await prepareObserver({ controls: app.controls, port, stop,
    retain: p => !!world.tasks.push(p) },request,invocation,token);
  expect(resolver).toBeTruthy();
  const lookup = vi.spyOn(gates,"captureBinding").mockImplementation(resolver!.resolve);
  expect((await GET(new Request(target))).status).toBe(401);
  expect(lookup).not.toHaveBeenCalled();
  expect((await GET(request)).status).toBe(200);
  const first = await world.reopen();
  expect(first).toMatchObject({ status: "succeeded", delivery: "unknown", totals: { updated: 1 } });
  app.withdrawal.abort();
  expect(await world.reopen()).toEqual(first);
  expect(ports.create).toHaveBeenCalledTimes(1);
});
