// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { Buffer } from "node:buffer";
import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GarminTransport, GarminTransportRequest } from "../../src/lib/garmin/client";
import type { FitDecodeResult } from "../../src/lib/garmin/fitIntake";
import { createPrivateWorkerOwnerTransport } from "../../src/lib/garmin/privateWorkerOwnerTransport.server";
import { privateWorkerAudience, privateWorkerInvoker } from "../../src/lib/garmin/privateWorkerTransportIdentity.server";
import * as ownerAuth from "../../src/lib/hubOwnerAuth";
import * as appRelease from "../../src/lib/garmin/runsPilotRelease.server";
import { composeRunsPilot } from "./productionPersistence.mts";
import { GET as disabledGET } from "../../src/app/api/garmin/workouts/runs-pilot/route";
import { fetchPilot, pilotPath } from "../../src/lib/garmin/runsPilot";
import { nativeApproval, pilotApproval, withdrawalApproval, type PilotGrant } from "./runsPilot.mts";
import { privateImportObjectKey, privateImportPriorDigest, type PriorRetrySnapshot } from "./durableImport.mts";
import { digestAcquisition, inspectAcquisitionSeal, stepFingerprint } from "./acquisitionEvidence.mts";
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

function fixture(workoutStart = at - 90_000) {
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
  return { candidate, importKeys, signed, touches, send, readKey, acquire, compact, consumePorts, association, gcsFetch, issueCreateToken,
    issueReadToken, verifyWorkload, connect,
    committed: (snapshot: PriorRetrySnapshot) => { [receipt, dispatch, witness, budget] = snapshot; },
    next: () => ++tick, docs: () => ({ receipt, dispatch, witness, budget, object }) };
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

// The closed original and retry are generated independently of the pilot.
function historical(pin: ImportPin, number: number, key?: string): PriorRetrySnapshot {
  const t = at - (4 - number) * 1000000;
  const p = { ...pin, workout: "111", cutoff: t + 10000,
    command: pin.command.replace(/^0/, String(number)), dispatch: pin.dispatch.replace(/^0/, String(number)) };
  const doc = <T,>(data: T, n: number, created = n) => ({ data, create: stamp(t + created), update: stamp(t + n) });
  const profile = p.acquisition!;
  const completed = profile.steps.map(s => stepFingerprint(p, profile.authorityDigest, s));
  const budget = doc({ pin: p, authorityDigest: profile.authorityDigest, session: "a".repeat(64),
    attempts: Object.fromEntries(completed.map(f => [f, 1])), bytes: 4, closed: true, completed,
    seal: { bytes: 212, digest: "b".repeat(64) } }, 2);
  const dispatch = doc(p, 3);
  if (!key) return [doc<Receipt>({ pin: p, state: "quarantined" }, 5, 1), dispatch, undefined, budget];
  const acquisitionSeal = inspectAcquisitionSeal(p, budget, stamp(t + 1))!.identity;
  const witness = { pin: p, acquisitionSeal, generation: { key, generation: "4", digest: "b".repeat(64), created: stamp(t + 4) } };
  return [doc<Receipt>({ ...witness, state: "published" }, 5, 1), dispatch, doc(witness, 5), budget];
}

function pilotFixture(boundMs = 501000) {
  const start = at - 600000;
  const f = fixture(start);
  const { pin } = f.candidate;
  const original = historical(pin, 1);
  const retry = historical(pin, 2, privateImportObjectKey(original[0]!.data.pin));
  const keys = f.importKeys;
  const grant: PilotGrant = { pin, start, endBound: start + boundMs, workoutId: "a107bf24-dc2c-4e7c-8611-1a61651fbca5",
    originalDigest: privateImportPriorDigest(original), retryDigest: privateImportPriorDigest(retry), observeUntil };
  const signature = sign(null, pilotApproval(grant), keys.privateKey);
  const binding = digestAcquisition(pilotApproval(grant));
  const root = "projects/malignant-metro/databases/training-garmin-private/documents/garminPrivateImportOwners/" +
    digestAcquisition(pin.owner) + "/";
  const siblings = ["receipt", "dispatch", "publication", "acquisitionBudget"];
  const paths = ["runsPilot", "oneTime", "oneTimeRetry"].flatMap(slot => siblings.map(n => root + slot + "/" + n));
  paths.push(root + "runsPilot/visibility");
  const docs = new Map<string, Doc<unknown>>();
  [...original, ...retry].forEach((d,i) => { if (d) docs.set(paths[i+4], d); });
  const snapshot = () => paths.slice(0,4).map(p => docs.get(p)) as unknown as PriorRetrySnapshot;
  let revision = 0;
  const transactions = new Map<string, number>();
  const iso = (s: Doc<unknown>["create"]) => new Date(s.seconds * 1000 + s.nanoseconds / 1e6).toISOString();
  const faults = { lose: "", corrupt: false, incomplete: false, overlap: false, pending: false, stale: false, wrongKey: false, expired: false, nativeRevision: 1 };
  const commits: string[][] = [];
  const begins: string[] = [];
  let onNextPrivateRead: (() => void) | undefined;
  const wire: typeof fetch = async (url, init) => {
    const method = String(url).split(":").at(-1);
    const b = JSON.parse(String(init?.body));
    if (method === "beginTransaction") {
      begins.push(Object.keys(b.options)[0]);
      const transaction = String(transactions.size + 1);
      transactions.set(transaction, revision);
      return Response.json({ transaction });
    }
    if (!transactions.has(b.transaction)) throw Error("unknown transaction");
    if (method === "rollback") return Response.json({});
    if (method === "batchGet") {
      expect(b.documents).toEqual(paths);
      const change = onNextPrivateRead;
      onNextPrivateRead = undefined;
      change?.();
      return Response.json(paths.map(name => {
        const doc = docs.get(name);
        return doc ? { found: { name, createTime: iso(doc.create), updateTime: iso(doc.update),
          fields: { payload: { stringValue: JSON.stringify(doc.data) } } } } : { missing: name };
      }).reverse());
    }
    if (method !== "commit" || transactions.get(b.transaction) !== revision) throw Error("aborted");
    const time = stamp(f.next());
    const names: string[] = [];
    for (const { update, currentDocument } of b.writes) {
      const name = update.name;
      const old = docs.get(name);
      if (!name.startsWith(root + "runsPilot/") || !paths.includes(name) ||
          (currentDocument.updateTime ? !old || iso(old.update) !== currentDocument.updateTime :
            currentDocument.exists !== !!old)) throw Error("precondition");
      names.push(name.split("/").at(-1));
    }
    for (const { update } of b.writes) docs.set(update.name, { create: docs.get(update.name)?.create ?? time,
      update: time, data: JSON.parse(update.fields.payload.stringValue) });
    revision++;
    commits.push(names);
    f.committed(snapshot());
    if (names.includes(faults.lose)) throw Error("lost ACK after durable commit");
    return Response.json({ commitTime: iso(time) });
  };
  const native = generateKeyPairSync("ed25519");
  const current = vi.fn(async (_binding: string, nonce: string) => {
    const snapshot = {
      owner: pin.owner, binding, challenge: faults.stale ? "old" : nonce, revision: String(faults.nativeRevision),
      issuedAt: Date.now() - (faults.expired ? 10000 : 0),
      exhausted: !faults.incomplete as true, pending: faults.pending as false,
      rows: faults.overlap ? [{ id: "MEA-other-id", start: start + 1, end: at }] : [],
    };
    return { snapshot, signature: sign(null, nativeApproval(snapshot), faults.wrongKey ? keys.privateKey : native.privateKey) };
  });
  const readExact = vi.fn(async () => faults.corrupt ? Buffer.from("changed") : f.docs().object?.data);
  const transport: typeof fetch = async (url, init) => {
    if (String(url).startsWith("https://firestore.googleapis.com/")) return wire(String(url), init);
    const response = await f.gcsFetch(String(url), init);
    if (String(url).includes("alt=media")) return new Response(new Uint8Array((await readExact())!));
    return response;
  };
  const boot = (candidate = grant) => composeRunsPilot(f.candidate, {
    grant: candidate, signature, current, nativeAnchor: native.publicKey,
  }, {
    cutoff, getFirestoreToken: async () => "fixture", getGcsCreateToken: f.issueCreateToken,
    getGcsReadToken: f.issueReadToken, readRequest: transport,
  }, deadline => async (url, init) => {
    if (Date.now() >= deadline) throw Error("cutoff");
    return transport(String(url), init);
  });
  const sync = () => f.connect(boot().worker).sync();
  const signal = new AbortController().signal;
  const read = async (uid = pin.owner) => {
    const display = appRelease.currentDisplay({ cutoff, observeUntil, read: boot().read });
    const release = vi.spyOn(appRelease, "currentDisplay").mockReturnValue(display);
    const auth = vi.spyOn(ownerAuth, "verifyHubOwner").mockResolvedValue({ ok: true, uid });
    try {
      return await fetchPilot("synthetic", signal, async (url, init) => {
        expect(init?.cache).toBe("no-store");
        return disabledGET(new Request("https://fixture.invalid" + String(url), init));
      });
    } finally { release.mockRestore(); auth.mockRestore(); }
  };
  const withdraw = (wrong = false) => {
    const receipt = privateImportPriorDigest(snapshot());
    const until = Date.now() + 2000;
    return boot().withdraw(receipt, until, sign(null, withdrawalApproval(binding,
      wrong ? "0".repeat(64) : receipt, until), keys.privateKey), signal);
  };
  return { f, boot, grant, sync, read, withdraw, snapshot, faults, docs, paths, commits, readExact, current, begins,
    duringFinal(change: () => void) {
      const signed = current.getMockImplementation()!;
      current.mockImplementationOnce(async (...args) => {
        const observation = await signed(...args);
        onNextPrivateRead = change;
        return observation;
      });
    },
  };
}

it("isolates the sole successor across concurrent signed commands, worker reconstruction and fresh owner reads", async () => {
  const p = pilotFixture();
  const history = p.paths.slice(4,12).map(n => p.docs.get(n));
  expect((await disabledGET(new Request("https://fixture.invalid" + pilotPath))).status).toBe(404);
  expect(await p.read()).toBeNull();
  const answers = await Promise.all([p.sync(), p.sync()]);
  expect(answers.some(a => a.state === "completed")).toBe(true);
  const count = p.commits.length;
  expect(await p.sync()).toEqual({ state: "completed" });
  expect(p.f.send).toHaveBeenCalledTimes(4);
  expect(p.f.issueCreateToken).toHaveBeenCalledOnce();
  expect(p.commits).toHaveLength(count);
  expect(p.paths.slice(4,12).map(n => p.docs.get(n))).toEqual(history);
  p.readExact.mockClear();
  expect(await p.read("foreign")).toBeNull();
  expect(p.readExact).not.toHaveBeenCalled();
  p.begins.length = 0;
  const row = { workoutId: p.grant.workoutId, revision: 1, summary: { source: "Garmin", sport: "outdoor-running",
    startUtc: new Date(p.grant.start).toISOString(), recordedDistanceM: 1500, timerSeconds: 479, elapsedSeconds: 500 } };
  expect(await p.read()).toEqual(row);
  expect(p.begins).toEqual(["readOnly", "readOnly"]);
  vi.setSystemTime(cutoff + 1);
  expect(await p.read()).toEqual(row);
  p.faults.overlap = true;
  expect(await p.read()).toBeNull();
  expect(await p.f.connect(p.boot().worker).status()).toMatchObject({ state: "partial" });
  expect(p.f.send).toHaveBeenCalledTimes(4);
  p.faults.overlap = false;
  p.faults.corrupt = true;
  expect(await p.read()).toBeNull();
  expect(p.commits).toHaveLength(count);
});

it("withdraws exactly the display head while bytes are staged, retains the receipt and rejects replay", async () => {
  const p = pilotFixture();
  await p.sync();
  const before = structuredClone(p.snapshot());
  expect(await p.withdraw(true)).toBe(false);
  const bytes = p.f.docs().object!.data;
  p.readExact.mockImplementationOnce(async () => {
    expect(await p.withdraw()).toBe(true);
    return bytes;
  });
  expect(await p.read()).toBeNull();
  expect(p.commits.at(-1)).toEqual(["visibility"]);
  expect(await p.withdraw()).toBe(false);
  expect(await p.read()).toBeNull();
  await p.sync();
  expect(p.f.send).toHaveBeenCalledTimes(4);
  expect(p.snapshot()).toEqual(before);
  expect(p.docs.get(p.paths[12])?.data).toMatchObject({ visible: false, revision: 2 });
});

it("preserves the admission lock on lost ACK, including a fresh worker and changed authorization", async () => {
  const p = pilotFixture();
  expect(() => p.boot({ ...p.grant, endBound: at })).toThrow();
  p.faults.lose = "receipt";
  await p.sync();
  p.faults.lose = "";
  await p.sync();
  expect(p.commits).toEqual([["receipt"]]);
  expect(p.f.send).not.toHaveBeenCalled();
  expect(await p.read()).toBeNull();
});

it.each(["overlap", "pending", "stale", "wrongKey", "expired", "incomplete", "history"] as const)("rejects %s before charging or dispatch", async fault => {
  const p = pilotFixture();
  if (fault === "history") p.docs.delete(p.paths[9]);
  else p.faults[fault] = true;
  await p.sync();
  expect(p.commits).toEqual([]);
  expect(p.f.send).not.toHaveBeenCalled();
});

it("a lost withdrawal ACK cannot restore visibility even after import cutoff", async () => {
  const p = pilotFixture();
  await p.sync();
  vi.setSystemTime(cutoff + 1);
  p.faults.lose = "visibility";
  expect(await p.withdraw()).toBe(false);
  expect(await p.read()).toBeNull();
  expect(p.snapshot()[0]?.data.state).toBe("published");
  expect(p.commits.at(-1)).toEqual(["visibility"]);
});

it.each(["match", "ABA"] as const)("rejects a native %s arriving during final private observation", async kind => {
  const p = pilotFixture();
  await p.sync();
  expect(await p.read()).not.toBeNull();
  p.duringFinal(() => {
    p.faults.nativeRevision += 2;
    p.faults.overlap = kind === "match";
  });
  expect(await p.read()).toBeNull();
  expect(p.snapshot()[0]?.data.state).toBe("published");
  expect(p.f.send).toHaveBeenCalledTimes(4);
});

it("rejects FIT outside the signed upper bound before publication without another acquisition", async () => {
  const p = pilotFixture(499999);
  expect(await p.sync()).toMatchObject({ state: "partial" });
  expect(await p.sync()).toMatchObject({ state: "partial" });
  expect(p.snapshot()[0]?.data.state).toBe("quarantined");
  expect(p.snapshot()[2]).toBeUndefined();
  expect(p.f.issueCreateToken).not.toHaveBeenCalled();
  expect(await p.read()).toBeNull();
  expect(p.f.send).toHaveBeenCalledTimes(4);
});

it("stops when MEA arrives after acquisition and before acceptance", async () => {
  const p = pilotFixture();
  const acquire = p.f.acquire.getMockImplementation()!;
  p.f.acquire.mockImplementationOnce(async (...args) => {
    const bytes = await acquire(...args);
    p.faults.overlap = true;
    return bytes;
  });
  expect(await p.sync()).toMatchObject({ state: "partial" });
  expect(p.f.issueCreateToken).not.toHaveBeenCalled();
  expect(p.snapshot()[2]).toBeUndefined();
  expect(p.f.send).toHaveBeenCalledTimes(4);
});

it("does not extend read authorization at or beyond the #144 observation deadline", async () => {
  const p = pilotFixture();
  await p.sync();
  const display = { read: p.boot().read, cutoff, observeUntil };
  expect(appRelease.currentDisplay({ ...display, observeUntil: cutoff + 900001 })).toBeUndefined();
  vi.setSystemTime(observeUntil);
  const old = p.begins.length;
  expect(await p.read()).toBeNull();
  expect(await display.read(p.grant.pin.owner, new AbortController().signal)).toBeUndefined();
  expect(p.begins).toHaveLength(old);
});
