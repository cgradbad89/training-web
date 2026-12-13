// @vitest-environment node
import { Buffer } from "node:buffer";
import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GarminTransport, GarminTransportRequest } from "../../src/lib/garmin/client";
import type { FitDecodeResult } from "../../src/lib/garmin/fitIntake";
import { createPrivateWorkerOwnerTransport } from "../../src/lib/garmin/privateWorkerOwnerTransport.server";
import { privateWorkerAudience, privateWorkerInvoker } from "../../src/lib/garmin/privateWorkerTransportIdentity.server";
import { acquisitionScope } from "./acquisitionEvidence.mts";
import { encodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { PRIVATE_IMPORT_TARGET, type Doc, type ImportPin, type PrivateImportStore, type Receipt, type Witness } from "./durableImport.mts";
import { durableProviderAuthorityDigest, type AcquisitionBudgetRow } from "./durableImportBudget.mts";
import { createLocalOwnerWorker, localOwnerWorkerManifest, type LocalOwnerWorkerCandidate } from "./localOwnerWorkerFactory.mts";

const at = 1_800_000_000_000;
const workoutStart = at - 90_000;
const cutoff = at + 30_000;
const observeUntil = at + 90_000;
const origin = "https://personal.connectapi.garmin.com";
const web = "https://training-web-rho.vercel.app/api/garmin/workouts";
const tokenPath = origin + "/personalapitoken-service/personal-api/personal-api-key/token";
const fixtureKey = "fixture-key-never-network";
const generatedGuid = "generated-owner-guid";
const jwt = (claims: Record<string, unknown>) =>
  [Buffer.from('{"alg":"RS256"}'), Buffer.from(JSON.stringify(claims)), Buffer.from("fixture-signature")]
    .map(part => part.toString("base64url")).join(".");
const token = jwt({ exp: at / 1000 + 180, garmin_guid: generatedGuid });
const stamp = (ms: number) => ({ seconds: Math.floor(ms / 1000), nanoseconds: ms % 1000 * 1e6 });

function fixture() {
  const authority = { uid: "fixture-owner", accountKey: "fixture-account", namespace: "fixture-private", category: "workouts",
    policyVersion: "fixture-policy", workerKey: "fixture-worker", fence: 1,
    executionId: "00000002-0000-4000-a000-000000000002" } as const;
  const continuityKey = Buffer.alloc(32, 11);
  const hmac = (value: string) => createHmac("sha256", continuityKey).update(JSON.stringify(value)).digest("hex");
  const provider = { authority, credentialVersion: "fixture", activityId: "9001", garminAccountDigest: hmac(generatedGuid),
    cutoff, maxAttempts: 4, maxBytes: 4096, keyExpiresAt: cutoff, continuityKey, credentialDigest: hmac(fixtureKey) };
  const pin: ImportPin = { owner: authority.uid, account: authority.accountKey, workout: provider.activityId,
    command: "00000001-0000-4000-a000-000000000001", dispatch: authority.executionId, cutoff,
    acquisition: { authorityDigest: durableProviderAuthorityDigest(provider), steps: ["associated", "detail", "fit", "token"] } };
  const importKeys = generateKeyPairSync("ed25519");
  const proofKeys = generateKeyPairSync("ed25519");
  const signed = (p: ImportPin) => sign(null, Buffer.from(JSON.stringify([
    p.acquisition ? "training-web-private-import-profiled-v1" : "training-web-private-import-v1",
    PRIVATE_IMPORT_TARGET.project, PRIVATE_IMPORT_TARGET.database, PRIVATE_IMPORT_TARGET.operation,
    ...JSON.parse(acquisitionScope(p)) as unknown[],
  ])), importKeys.privateKey);
  let tick = at;
  let receipt: Doc<Receipt> | undefined, dispatch: Doc<ImportPin> | undefined,
    witness: Doc<Witness> | undefined, budget: Doc<AcquisitionBudgetRow> | undefined;
  const touches = vi.fn();
  const store: PrivateImportStore = { async run(owner, write, fn, writeUntil) {
    expect(owner).toBe(pin.owner);
    touches(write);
    const queued: (() => void)[] = [];
    const current = stamp(++tick);
    const data = <T>(row: T, before?: Doc<T>): Doc<T> =>
      ({ data: structuredClone(row), create: before?.create ?? current, update: current });
    const change = (action: () => void) => { expect(write && writeUntil === cutoff).toBe(true); queued.push(action); };
    const out = await fn({
      readReceipt: async () => receipt, readDispatch: async () => dispatch, readWitness: async () => witness,
      readAcquisitionBudget: async () => budget,
      createReceipt: row => change(() => { expect(receipt).toBeUndefined(); receipt = data(row); }),
      putReceipt: row => change(() => { expect(receipt).toBeDefined(); receipt = data(row, receipt); }),
      createDispatch: row => change(() => { expect(dispatch).toBeUndefined(); dispatch = data(row); }),
      createWitness: row => change(() => { expect(witness).toBeUndefined(); witness = data(row); }),
      createAcquisitionBudget: row => change(() => { expect(budget).toBeUndefined(); budget = data(row); }),
      putAcquisitionBudget: row => change(() => { expect(budget).toBeDefined(); budget = data(row, budget); }),
    });
    for (const write of queued) write();
    return out;
  } };
  const verifyWorkload = vi.fn<LocalOwnerWorkerCandidate["verifyWorkload"]>();
  const association = { body: "[ ]", status: 200 };
  const send = vi.fn<GarminTransport>(async request => {
    expect(receipt?.data.state).toBe("admitted");
    const route = request.url;
    const value = route === tokenPath ? token : route.includes("download-service") ? "generated-fit" : route.endsWith("/workouts") ? association.body : "{}";
    return { status: route.endsWith("/workouts") ? association.status : 200, headers: { get: name => name === "content-type" ?
      (route === tokenPath ? "text/plain" : route.includes("download-service") ? "application/x-zip-compressed" : "application/json") : null },
    body: (async function* () { yield Buffer.from(value); })(), close() { /* generated response */ } };
  });
  const readKey = vi.fn(async () => fixtureKey);
  const compact = () => encodeCompactWorkout({ workoutId: pin.workout, startMs: workoutStart },
    { workoutId: pin.workout, environment: "outdoor", manual: false, structured: false }, {
      status: "normalized", detail: { schemaVersion: 1, records: [{}], sessions: [{ sport: "running", startMs: workoutStart,
        elapsedSeconds: 500, timerSeconds: 479, recordedDistanceM: 1500 }] },
      evidence: { counts: { sessions: 1, records: 1 }, normalizerVersion: "garmin-fit-detail-v1",
        classificationVersion: "garmin-outdoor-run-v1", clockPolicyVersion: "garmin-session-elapsed-v1" },
    } as FitDecodeResult);
  async function consumePorts(ports: Parameters<LocalOwnerWorkerCandidate["acquireCompact"]>[0], signal: AbortSignal, includeAssociation = true) {
    const secret = await ports.credentials.read(authority, provider.credentialVersion);
    const requests = [
      { method: "POST", url: tokenPath, accept: "text/plain", authorization: `ApiKey ${secret.apiKey}` },
      { method: "GET", url: origin + "/activity-service/activity/" + pin.workout, accept: "application/json", authorization: `Bearer ${token}` },
      { method: "GET", url: origin + "/activity-service/activity/" + pin.workout + "/workouts",
        accept: "application/json", authorization: `Bearer ${token}` },
      { method: "GET", url: origin + "/download-service/files/activity/" + pin.workout,
        accept: "application/x-zip-compressed", authorization: `Bearer ${token}` },
    ] as const;
    for (const part of requests) {
      if (!includeAssociation && part.url.endsWith("/workouts")) continue;
      const response = await ports.transport({ ...part, redirect: "error", signal } satisfies GarminTransportRequest);
      const seen: Uint8Array[] = [];
      for await (const bytes of response.body) seen.push(bytes);
      expect(Buffer.concat(seen).byteLength).toBeGreaterThan(0);
      if (part.url.endsWith("/workouts")) expect(Buffer.concat(seen).toString()).toBe(association.body);
    }
  }
  const acquire = vi.fn<LocalOwnerWorkerCandidate["acquireCompact"]>(async (ports, signal) => {
    await consumePorts(ports, signal);
    return compact();
  });
  const issueCreateToken = vi.fn(async () => "synthetic-object-creator");
  const issueReadToken = vi.fn(async () => "synthetic-object-reader");
  let object: { key: string; data: Buffer; finalized: string } | undefined;
  const gcsFetch = vi.fn<typeof fetch>(async (url, init) => {
    const u = new URL(String(url)); const hdr = new Headers(init?.headers);
    expect(u.origin).toBe("https://storage.googleapis.com");
    expect(init?.redirect).toBe("error");
    if (init?.method === "POST") {
      expect(hdr.get("authorization")).toBe("Bearer synthetic-object-creator");
      expect(u.searchParams.get("ifGenerationMatch")).toBe("0");
      expect(object).toBeUndefined();
      expect(dispatch?.data).toEqual(pin);
      expect(budget?.data.closed).toBe(true);
      expect(budget?.data.completed).toHaveLength(4);
      object = { key: u.searchParams.get("name")!, data: Buffer.from(init.body as Uint8Array), finalized: new Date(++tick).toISOString() };
    } else {
      expect(hdr.get("authorization")).toBe("Bearer synthetic-object-reader");
      expect(u.searchParams.get("generation")).toBe("12");
      expect(u.searchParams.get("ifGenerationMatch")).toBe("12");
      expect(decodeURIComponent(u.pathname.split("/").at(-1)!)).toBe(object?.key);
    }
    if (!object) return new Response(null, { status: 404 });
    if (u.searchParams.get("alt") === "media") return new Response(new Uint8Array(object.data));
    return Response.json({ bucket: "malignant-metro-training-garmin-private", name: object.key,
      generation: "12", timeFinalized: object.finalized, size: String(object.data.byteLength),
      md5Hash: createHash("md5").update(object.data).digest("base64"), contentType: "application/json" });
  });
  const candidate: LocalOwnerWorkerCandidate = { pin, signature: signed(pin),
    manifestSignature: sign(null, localOwnerWorkerManifest(pin, workoutStart, observeUntil, proofKeys.publicKey, provider), importKeys.privateKey),
    importPublicKey: importKeys.publicKey,
    permitPublicKey: proofKeys.publicKey, provider, workoutStartMs: workoutStart, observeUntil, store,
    verifyWorkload, providerSend: send, readSyntheticOrApprovedKey: readKey, acquireCompact: acquire,
    gcs: { issueCreateToken, issueReadToken, request: gcsFetch } };
  const googleToken = jwt({ iss: "https://accounts.google.com", aud: privateWorkerAudience, sub: "101593071715521203217",
    email: privateWorkerInvoker, email_verified: true, exp: at / 1000 + 300 });
  verifyWorkload.mockImplementation(async (supplied, audience) => supplied === googleToken && audience === privateWorkerAudience
    ? { iss: "https://accounts.google.com", aud: audience, sub: "101593071715521203217",
      email: privateWorkerInvoker, email_verified: true, exp: at / 1000 + 300 } : undefined);
  const binding = { projectId: "prj_SyntheticProject", ownerId: "team_SyntheticOwner",
    issuer: "https://oidc.vercel.com/folstromjohn-1883s-projects", vercelTokenAudience: "https://vercel.com/folstromjohn-1883s-projects",
    stsProviderAudience: "//iam.googleapis.com/projects/969397424975/locations/global/workloadIdentityPools/vercel-training-web/providers/vercel",
    runAudience: privateWorkerAudience, serviceAccount: privateWorkerInvoker } as const;
  const assertion = jwt({ iss: binding.issuer, aud: binding.vercelTokenAudience, project_id: binding.projectId,
    owner_id: binding.ownerId, environment: "production", exp: at / 1000 + 300 });
  function connect(c = candidate) {
    const worker = createLocalOwnerWorker(c);
    const workerTransport = vi.fn<typeof fetch>((input, init) => worker(new Request(input, init)));
    const app = createPrivateWorkerOwnerTransport({ ownerUid: pin.owner, commandId: pin.command, dispatchId: pin.dispatch, cutoff, observeUntil }, {
      binding, permitSigningKey: proofKeys.privateKey,
      verifyOwner: async () => ({ ok: true, uid: pin.owner }), readPlatformAssertion: async () => assertion,
      googleTransport: async url => url === "https://sts.googleapis.com/v1/token"
        ? Response.json({ token_type: "Bearer", access_token: "synthetic_access_token" }) : Response.json({ token: googleToken }),
      workerTransport,
    });
    return { worker, app, workerTransport,
      sync: () => app.sync(new Request(web, { method: "POST", headers: { Origin: "https://training-web-rho.vercel.app" } }),
        { action: "sync", requestId: pin.command }),
      status: () => app.status(new Request(web)) };
  }
  return { candidate, signed, touches, send, readKey, acquire, compact, consumePorts, association, gcsFetch, issueCreateToken,
    issueReadToken, verifyWorkload, connect, docs: () => ({ receipt, dispatch, witness, budget, object }) };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(at); });
afterEach(() => vi.useRealTimers());

it("is disabled without a reviewed configuration and invokes no ports", async () => {
  const noClock = vi.fn(() => { throw Error("never inspected"); });
  const worker = createLocalOwnerWorker(undefined, noClock);
  const result = await worker(new Request(privateWorkerAudience + "/api/garmin/workouts", { method: "POST" }));
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual({ state: "disabled" });
  expect(noClock).not.toHaveBeenCalled();
});

it("rejects unprofiled/signature/profile/scope faults before provider, Firestore or GCS I/O", () => {
  const f = fixture();
  const p = f.candidate.pin;
  const { acquisition: _profile, ...unprofiled } = p; void _profile;
  const discovery = { ...p, acquisition: { authorityDigest: p.acquisition!.authorityDigest,
    steps: ["associated", "detail", "fit", "page", "token"] as const } };
  for (const candidate of [
    { ...f.candidate, pin: unprofiled, signature: f.signed(unprofiled) },
    { ...f.candidate, pin: discovery, signature: f.signed(discovery) },
    { ...f.candidate, signature: Buffer.alloc(64) },
    { ...f.candidate, provider: { ...f.candidate.provider, activityId: "5" } },
    { ...f.candidate, permitPublicKey: f.candidate.importPublicKey },
    { ...f.candidate, permitPublicKey: generateKeyPairSync("ed25519").publicKey },
    { ...f.candidate, workoutStartMs: workoutStart + 1 },
    { ...f.candidate, observeUntil: observeUntil + 1 },
    { ...f.candidate, provider: { ...f.candidate.provider, credentialDigest: "b".repeat(64) } },
    { ...f.candidate, provider: { ...f.candidate.provider, keyExpiresAt: cutoff + 1 } },
    { ...f.candidate, manifestSignature: Buffer.alloc(64) },
  ]) expect(() => createLocalOwnerWorker(candidate)).toThrow();
  for (const port of [f.touches, f.send, f.readKey, f.gcsFetch, f.issueReadToken, f.verifyWorkload]) {
    expect(port).not.toHaveBeenCalled();
  }
});

it("signs the frozen owner POST, acquires the exact four steps, seals compact and verifies exact immutable GCS readback", async () => {
  const f = fixture();
  const c = f.connect();
  expect(await c.sync()).toEqual({ state: "completed" });
  expect(f.send).toHaveBeenCalledTimes(4);
  expect(f.issueCreateToken).toHaveBeenCalledOnce();
  expect(f.docs().witness?.data.acquisitionSeal).toMatch(/^[a-f0-9]{64}$/);
  expect(f.docs().receipt?.data.acquisitionSeal).toBe(f.docs().witness?.data.acquisitionSeal);
  expect(f.docs().object?.data.equals(f.compact())).toBe(true);
  vi.setSystemTime(cutoff + 1);
  expect(await c.status()).toEqual({ state: "completed" });
  expect(f.send).toHaveBeenCalledTimes(4);
  expect(f.issueCreateToken).toHaveBeenCalledOnce();
  vi.setSystemTime(observeUntil);
  expect(await c.status()).toEqual({ state: "partial", issue: "review" });
  expect(c.workerTransport).toHaveBeenCalledTimes(2);
});

it("rejects attempted meter bypass and only writes an isolated quarantine receipt", async () => {
  const f = fixture();
  f.acquire.mockResolvedValueOnce(f.compact());
  expect(await f.connect().sync()).toEqual({ state: "partial", issue: "review" });
  expect(f.docs().receipt?.data.state).toBe("quarantined");
  expect(f.docs().dispatch).toBeUndefined();
  expect(f.docs().witness).toBeUndefined();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.gcsFetch).not.toHaveBeenCalled();
});

it("rejects noncanonical compact bytes after a complete meter but before storage or publication", async () => {
  const f = fixture();
  f.acquire.mockImplementationOnce(async (ports, signal) => {
    await f.consumePorts(ports, signal);
    return Buffer.from(f.compact().toString("utf8") + " ");
  });
  expect(await f.connect().sync()).toEqual({ state: "partial", issue: "review" });
  expect(f.send).toHaveBeenCalledTimes(4);
  expect(f.docs().budget?.data.closed).toBe(false);
  expect(f.docs().receipt?.data.state).toBe("quarantined");
  expect(f.docs().witness).toBeUndefined();
  expect(f.gcsFetch).not.toHaveBeenCalled();
});

it("cannot synthesize empty association merely by skipping the verified association request", async () => {
  const f = fixture();
  f.acquire.mockImplementationOnce(async (ports, signal) => {
    await f.consumePorts(ports, signal, false);
    return f.compact();
  });
  expect(await f.connect().sync()).toEqual({ state: "partial", issue: "review" });
  expect(f.send).toHaveBeenCalledTimes(3);
  expect(f.docs().dispatch).toBeUndefined();
  expect(f.gcsFetch).not.toHaveBeenCalled();
});

it.each([{ body: "[", status: 200 }, { body: "[]", status: 206 }, { body: '[{"index":0,"steps":[]}]', status: 200 }])
  ("fails closed for incomplete or nonempty associated evidence: %j", async association => {
    const f = fixture();
    Object.assign(f.association, association);
    expect(await f.connect().sync()).toEqual({ state: "partial", issue: "review" });
    expect(f.send).toHaveBeenCalledTimes(3);
    expect(f.docs().receipt?.data.state).toBe("quarantined");
    expect(f.docs().dispatch).toBeUndefined();
    expect(f.gcsFetch).not.toHaveBeenCalled();
  });

it("does not send even one discovery page from the trusted callback", async () => {
  const f = fixture();
  f.acquire.mockImplementationOnce(async (ports, signal) => {
    await expect(ports.transport({ method: "GET", url: origin + "/activitylist-service/activities/search/activities",
      accept: "application/json", authorization: `Bearer ${token}`, redirect: "error", signal })).rejects.toThrow();
    return f.compact();
  });
  expect(await f.connect().sync()).toEqual({ state: "partial", issue: "review" });
  expect(f.send).not.toHaveBeenCalled();
  expect(f.docs().dispatch).toBeUndefined();
  expect(f.gcsFetch).not.toHaveBeenCalled();
});

it("reports only one categorical storage failure and keeps the full owner path quarantined without retry", async () => {
  const f = fixture();
  const onWriteFailure = vi.fn(() => { throw new Error("reporting unavailable"); });
  f.issueCreateToken.mockRejectedValueOnce(new Error("fixture raw credential failure, must never propagate"));
  const c = f.connect({ ...f.candidate, gcs: { ...f.candidate.gcs, onWriteFailure } });
  expect(await c.sync()).toEqual({ state: "partial", issue: "review" });
  expect(f.docs().receipt?.data.state).toBe("quarantined");
  expect(f.docs().dispatch?.data).toEqual(f.candidate.pin);
  expect(f.docs().budget?.data.completed).toHaveLength(4);
  expect(f.docs().witness).toBeUndefined();
  expect(f.docs().object).toBeUndefined();
  expect(await c.sync()).toEqual({ state: "partial", issue: "review" });
  expect(await c.status()).toEqual({ state: "partial", issue: "review" });
  expect(f.send).toHaveBeenCalledTimes(4);
  expect(f.issueCreateToken).toHaveBeenCalledOnce();
  expect(f.gcsFetch).not.toHaveBeenCalled();
  expect(onWriteFailure.mock.calls).toEqual([["storage-write-credential"]]);
});
