// @vitest-environment node
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { makeZip, original, syntheticFit } from "../../src/lib/garmin/__tests__/fitFixtures.ts";
import type { GarminTransport, GarminTransportResponse } from "../../src/lib/garmin/client.ts";
import { createPrivateWorkoutProvider, type PrivateWorkoutProviderPin } from "../../src/lib/garmin/privateWorkoutProvider.server.ts";
import { decodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import type { ImportPin } from "./durableImport.mts";
import { durableProviderAuthorityDigest } from "./durableImportBudget.mts";
import { createTrustedOrdinaryAcquisition, trustedOutdoorConfirmationBytes } from "./trustedOrdinaryAcquisition.mts";

const fitStart = Date.UTC(1989, 11, 31) + 1_100_000_000 * 1000;
const id = original().activityId;
const secret = "generated-only-fixture-key";
const guid = "generated-only-fixture-identity";
const path = "/activity-service/activity/" + id;
const paths = ["/personalapitoken-service/personal-api/personal-api-key/token", path, path + "/workouts",
  "/download-service/files/activity/" + id];
const encoder = new TextEncoder();
const ownerKeys = generateKeyPairSync("ed25519");
const sdk = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI &&
  !process.env.GITHUB_ACTIONS && !process.env.VERCEL &&
  existsSync(new URL("../garmin-fit-local/node_modules/@garmin/fitsdk/package.json", import.meta.url));

function response(type: string, value: string | Uint8Array) {
  const bytes = typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
  return {
    status: 200, headers: { get: (name: string) => name === "content-type" ? type : null },
    body: (async function* () { yield bytes; })(), close: vi.fn(),
  } satisfies GarminTransportResponse;
}
function detail(overrides: object = {}) {
  const utc = new Date(fitStart).toISOString().slice(0, -1);
  return JSON.stringify({
    activityId: Number(id), summaryDTO: { startTimeGMT: utc, startTimeLocal: utc },
    activityTypeDTO: { typeKey: "running" }, metadataDTO: { isOriginal: true, manualActivity: false },
    timeZoneUnitDTO: { timeZone: "America/New_York" }, ...overrides,
  });
}
function fixture(associated = "[]", detailPayload = detail()) {
  const cutoff = Date.now() + 10_000;
  const base = { owner: "fixture_owner", account: "fixture_account", workout: id, cutoff,
    command: "00000001-0000-4000-a000-000000000001", dispatch: "00000002-0000-4000-a000-000000000002" };
  const continuityKey = Buffer.alloc(32, 7);
  const digest = (value: string) => createHmac("sha256", continuityKey).update(JSON.stringify(value)).digest("hex");
  const provider: PrivateWorkoutProviderPin = {
    authority: { uid: base.owner, accountKey: base.account, executionId: base.dispatch, category: "workouts",
      namespace: "fixture", policyVersion: "fixture", workerKey: "fixture", fence: 1 },
    keyExpiresAt: cutoff + 10_000, cutoff, credentialVersion: "fixture", continuityKey, activityId: id,
    garminAccountDigest: digest(guid), credentialDigest: digest(secret), maxAttempts: 4, maxBytes: 1_048_576,
  };
  const pin: ImportPin = { ...base, acquisition: { authorityDigest: durableProviderAuthorityDigest(provider),
    steps: ["associated", "detail", "fit", "token"] } };
  const token = [Buffer.from('{"alg":"RS256"}'), Buffer.from(JSON.stringify({
    garmin_guid: guid, exp: Math.floor(cutoff / 1000) + 10,
  })), Buffer.from("generated-token-signature")].map(b => b.toString("base64url")).join(".");
  const replies = [response("text/plain", token), response("application/json", detailPayload),
    response("application/json", associated), response("application/x-zip-compressed", makeZip(syntheticFit()))];
  const send = vi.fn<GarminTransport>();
  for (const reply of replies) send.mockResolvedValueOnce(reply);
  const legacyMeter = { current: vi.fn(async () => true), reserve: vi.fn(async () => true),
    debitBytes: vi.fn(async () => true), complete: vi.fn(async () => true) };
  const deps = { now: Date.now, readSecret: vi.fn(async () => secret), send, ledger: legacyMeter };
  const config = { pin, provider, startMs: fitStart, now: () => Date.now(), outdoorPublicKey: ownerKeys.publicKey,
    outdoorSignature: sign(null, trustedOutdoorConfirmationBytes(pin, fitStart), ownerKeys.privateKey) };
  return { create: () => createTrustedOrdinaryAcquisition(config), config, provider, deps, send, pin, replies, token,
    meter: createPrivateWorkoutProvider(provider, deps), signal: new AbortController().signal };
}
const unavailable = /^Private workout acquisition unavailable$/;
afterEach(() => vi.useRealTimers());

it.runIf(sdk)("calls exact fixed steps once, waits for observed empty associations, then projects only generated ordinary FIT", async () => {
  const f = fixture();
  const run = f.create();
  const bytes = await run(f.meter, f.signal);
  const decoded = decodeCompactWorkout({ workoutId: id, startMs: fitStart }, bytes);
  expect(decoded).toMatchObject({ type: "outdoor-running", startUtc: new Date(fitStart).toISOString(),
    elapsedSeconds: 10.25, timerSeconds: 8.25, recordedDistanceM: 22.21 });
  expect(Object.keys(decoded).sort()).toEqual(["elapsedSeconds", "recordedDistanceM", "startUtc", "timerSeconds", "type", "version", "workoutRef"]);
  expect(bytes.includes(secret)).toBe(false);
  expect(f.send.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual(paths);
  expect(f.deps.ledger.complete).toHaveBeenCalledTimes(4);
  await expect(run(f.meter, f.signal)).rejects.toThrow(unavailable);
  expect(f.send).toHaveBeenCalledTimes(4);
});

it("does not acquire FIT with present, malformed or unobservable associated workouts", async () => {
  for (const associated of ['[{"index":1,"steps":[]}]', "null", "[] trailing"]) {
    const f = fixture(associated);
    await expect(f.create()(f.meter, f.signal)).rejects.toThrow(unavailable);
    expect(f.send.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual(paths.slice(0, 3));
  }
});

it("stops before associated/FIT when exact start or original device metadata is not independently confirmed", async () => {
  for (const payload of [
    detail({ metadataDTO: { isOriginal: true } }),
    detail({ timeZoneUnitDTO: {} }),
    detail({ summaryDTO: { startTimeGMT: "2026-01-10T00:00:00.000", startTimeLocal: "2026-01-09T19:00:00.000" } }),
  ]) {
    const f = fixture("[]", payload);
    await expect(f.create()(f.meter, f.signal)).rejects.toThrow(unavailable);
    expect(f.send.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual(paths.slice(0, 2));
  }
});

it("rejects changed owner-attested start, invalid signature, and optional listing scope before credentials", () => {
  const f = fixture();
  expect(() => createTrustedOrdinaryAcquisition({ ...f.config, startMs: fitStart + 1 })).toThrow(unavailable);
  expect(() => createTrustedOrdinaryAcquisition({ ...f.config, outdoorSignature: new Uint8Array(64) })).toThrow(unavailable);
  expect(() => createTrustedOrdinaryAcquisition({ ...f.config, provider: { ...f.provider,
    discovery: { startDate: "2026-01-01", endDate: "2026-01-01", limit: 1 },
  } })).toThrow(unavailable);
  expect(f.deps.readSecret).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it("abort while acquiring credential cannot make a late token exchange", async () => {
  const f = fixture();
  let giveSecret!: (v: string) => void;
  const blocked = new Promise<string>(resolve => { giveSecret = resolve; });
  const control = new AbortController();
  const meter = createPrivateWorkoutProvider(f.provider, { ...f.deps, readSecret: () => blocked });
  const p = f.create()(meter, control.signal);
  control.abort();
  await expect(p).rejects.toThrow(unavailable);
  giveSecret(secret);
  await new Promise(r => setImmediate(r));
  expect(f.send).not.toHaveBeenCalled();
});

it("wipes metered response views on rejection and refuses another attempt", async () => {
  const f = fixture();
  const received = encoder.encode(f.token);
  const stream = {
    status: 200, headers: { get: () => "text/plain" }, body: (async function* () { yield received; })(), close: vi.fn(),
  };
  const transport = vi.fn().mockResolvedValueOnce(stream).mockRejectedValueOnce(Error("private injected details"));
  const meter = { credentials: { read: async () => ({ version: "fixture", apiKey: secret }) }, transport };
  const run = f.create();
  await expect(run(meter, f.signal)).rejects.toThrow(unavailable);
  expect(received.every(x => x === 0)).toBe(true);
  expect(stream.close).toHaveBeenCalledOnce();
  await expect(run(meter, f.signal)).rejects.toThrow(unavailable);
  expect(transport).toHaveBeenCalledTimes(2);
});

it("rejects at the absolute cutoff even while metered acquisition waits on a response", async () => {
  const f = fixture();
  const responseToken = encoder.encode(f.token);
  const paused = {
    status: 200, headers: { get: () => "text/plain" }, body: (async function* () {
      vi.setSystemTime(new Date(f.pin.cutoff)); // Clock crosses before timeout callback.
      yield responseToken;
    })(), close: vi.fn(),
  };
  const send = vi.fn().mockResolvedValueOnce(paused);
  await expect(f.create()({ credentials: { read: async () => ({ version: "fixture", apiKey: secret }) },
    transport: send }, f.signal)).rejects.toThrow(unavailable);
  expect(paused.close).toHaveBeenCalledOnce();
  expect(responseToken.every(x => x === 0)).toBe(true);
  expect(send).toHaveBeenCalledOnce();
});
