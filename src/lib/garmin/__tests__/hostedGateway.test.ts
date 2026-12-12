// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest";
import { compatibilityFixture, compatibilityShapes, createCompatibilitySource } from "../../../../tools/garmin-hosted/compatibility.mts";
import { authorizeCompatibilityHost, compatibilityFirestore,
  compatibilityStorageRequest } from "../../../../tools/garmin-hosted/compatibilityHost.mts";
import { composeGarminHostedWorker, pilotLimits } from "../../../../tools/garmin-hosted/composition.mts";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createFixtureDetailReader, type DetailFixture } from "@/utils/workoutDetailFixtures";
import { GARMIN_FIXTURE_LIMITS, GarminExecution } from "../execution";
import { createGarminRevisionDetailReader } from "../firestoreConsumption";
import { createGarminFirestoreManualControl } from "../firestoreManualWorkouts";
import type { PrivateWorkoutProjection } from "../firestorePublication";
import { createGarminFirestoreStagingReader } from "../firestoreStaging";
import { createGarminFirestoreAcquisition, garminDigest } from "../firestoreState";
import { serializeNormalizedFitDetail } from "../fitNormalization";
import { createGarminGcsParts } from "../gcsParts";
import { createGarminPilotOwnerVerifier } from "../hostedAuth";
import { createGarminHostedGateway } from "../hostedGateway";
import { createGarminManualWorkoutRoute } from "../manualWorkoutRoute";
import { garminExecutionHeader, isGarminManualRequestId } from "../manualWorkoutStatus";
import { stageGarminDetail, stagingContext } from "../staging";
import { GARMIN_STAGING_LIMITS, partObjectKey, sha256, verifiedGarminEvidence, type GarminStagingManifest } from "../stagingCodec";
import { scope } from "./fixtures";
import { manualRequest, manualWorld } from "./manualWorkoutFixtures";
import { decoded, sourceDate, startMs } from "./publicationFixtures";

vi.mock("../hostedAuth", () => ({
  createGarminPilotOwnerVerifier: (_project: string, uid: string) => async (request: Request) =>
    request.headers.get("Authorization") === "Bearer pilot-owner" ? { ok: true, uid } : { ok: false, status: 401 },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const origin = "https://garmin-pilot.example";
const worker = "https://gar-live-worker-abc.us-east4.run.app";
const fixtureProject = "training-web-gar-pilot-abc123";

function pilotEnv() {
  for (const [key, value] of Object.entries({
    VERCEL: "1", GARMIN_PILOT_FIXTURES_ENABLED: "1", GARMIN_PILOT_ORIGIN: origin, GARMIN_PILOT_OWNER_UID: scope.uid,
    GARMIN_PILOT_FIREBASE_PROJECT_ID: fixtureProject, GARMIN_PILOT_BROKER_URL: worker,
    GARMIN_PILOT_GCP_PROJECT_NUMBER: "1234567890", GARMIN_PILOT_WIF_POOL: "gar-live-pilot", GARMIN_PILOT_WIF_PROVIDER: "vercel-gar-live",
  })) vi.stubEnv(key, value);
}

const command = (token: string, caller = origin, federation = "project.oidc.token", signal?: AbortSignal, action = "sync", id = 1) =>
  new Request(origin + "/api/garmin/workouts", {
    method: "POST", signal, headers: { Authorization: "Bearer " + token, Origin: caller, "Content-Type": "application/json",
      "x-vercel-oidc-token": federation },
    body: JSON.stringify({ action, requestId: manualRequest(id) }),
  });

const optedIn = process.env.P08B_LOCAL_FIT_SDK === "1" && !process.env.CI && !process.env.GITHUB_ACTIONS && !process.env.VERCEL;

it.runIf(optedIn).each(compatibilityShapes)(
  "exchanges only status for a six-hour %s recording and preserves both private reader layouts", async shape => {
    const { fit, archive, timer, distanceM, elapsed, samples, pause } = compatibilityFixture(shape);
    const world = manualWorld();
    const fixture = createCompatibilitySource(scope.uid, shape);
    const { uid, accountKey, namespace, category } = fixture.scope;
    const binding = fixture.expectedBinding;
    world.db.rows.clear();
    world.db.rows.set(`${world.root}/bindings/${garminDigest([accountKey, namespace, category])}`, {
      binding, continuity: binding, claimKeyVersions: [binding.claimKeyVersion],
      owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
    });
    const base = { firestore: compatibilityFirestore(fixture.scope, world.db.firestore), scope: fixture.scope, expectedBinding: binding,
      expectedClaimVersions: [binding.claimKeyVersion], now: Date.now, approved: true } as const;
    const policyVersion = "gar-compat-synthetic-v1";
    const objectRequests: { objectKey: string | null; generation: string | null; media: boolean; method?: string }[] = [];
    const requestObject = world.objectRequests.getMockImplementation()!;
    world.objectRequests.mockImplementation((url, init) => {
      // The adapter reuses the URL for metadata and media, so capture its state at dispatch.
      const objectKey = init.method === "POST" ? url.searchParams.get("name") : decodeURIComponent(url.pathname.split("/").at(-1)!);
      expect(new Headers(init.headers).get("Authorization")).toBe(init.method === "POST" ? "Bearer fixture-create" : "Bearer fixture-read");
      objectRequests.push({ objectKey, generation: url.searchParams.get("generation"), media: url.searchParams.get("alt") === "media",
        method: init.method });
      return requestObject(url, init);
    });
    const bucket = "training-fixture-dedicated";
    const readerIdentity = { principal: "fixture-read", accessToken: async () => "fixture-read" };
    const writerIdentity = { principal: "fixture-create", accessToken: async () => "fixture-create" };
    const request = compatibilityStorageRequest(fixture.scope, bucket, world.objectRequests as unknown as typeof fetch);
    const decodeDurationsMs: number[] = [];
    const operations = composeGarminHostedWorker({
      ...fixture, firestore: base.firestore, policyVersion, maxInvocations: 3,
      cloud: { bucket, request, reader: readerIdentity, writer: writerIdentity },
      history: { history: () => ({ revision: "empty-compat", candidateIds: [], complete: true, hasOwnerConflicts: false }),
        nativeWorkout: () => undefined },
      async decode(input) {
        const start = performance.now();
        const result = await fixture.decode(input);
        decodeDurationsMs.push(performance.now() - start);
        return result;
      },
    });
    const routes = createGarminManualWorkoutRoute({ verifyOwner: createGarminPilotOwnerVerifier(fixtureProject, uid, true),
      origin, operations: () => operations, hostedWorker: true });
    pilotEnv();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
      const target = new URL(String(url));
      if (target.hostname === "sts.googleapis.com") return Response.json({ access_token: "federated-token" });
      if (target.hostname === "iamcredentials.googleapis.com") return Response.json({ token: "cloud.run.token" });
      expect(target.href).toBe(worker + "/api/garmin/workouts");
      expect(new Headers(init?.headers).get("X-Serverless-Authorization")).toBe("Bearer cloud.run.token");
      return routes.POST(new Request(target, init));
    }));
    const gateway = createGarminHostedGateway(() => undefined);
    const before = performance.now();
    const reply = await gateway(command("pilot-owner"), "POST");
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ state: "completed", lastAttemptAt: expect.any(Number), lastSuccessAt: expect.any(Number) });
    const coldCommandMs = performance.now() - before;
    const coldDecodeEnd = decodeDurationsMs.length;
    const highWaterAfterColdKiB = process.resourceUsage().maxRSS;
    const coldObjectEnd = objectRequests.length;
    const manifests = () => [...world.db.rows.entries()].filter(([path]) => path.startsWith(`${world.root}/stagedGenerations/`));
    expect(manifests()).toHaveLength(1);
    const manifest = manifests()[0][1] as GarminStagingManifest;
    const projections = [...world.db.rows.entries()].filter(([path]) => path.startsWith(`${world.root}/workouts/`));
    expect(projections).toHaveLength(1);
    const projection = projections[0][1] as PrivateWorkoutProjection;
    const identity = { workoutId: projection.head.content!.summary.workoutId,
      activeGeneration: manifest.generation, publicationRevision: 1 };
    const maxGap = samples.reduce((max, second, index) => index ? Math.max(max, second - samples[index - 1]) : max, 0);
    expect(manifest).toMatchObject({ complete: true, validationState: "verified", density: { maxRecordGapMs: maxGap * 1_000, equalTimestampPairs: 0 },
      pauseCount: pause ? 1 : 0, evidence: { fitSha256: sha256(fit), counts: { records: samples.length, sessions: 1, laps: 1, events: pause ? 4 : 2 } } });
    expect(manifest.parts).toHaveLength(Math.ceil(manifest.uncompressedBytes / GARMIN_STAGING_LIMITS.partDecodedBytes));
    expect(world.stored.size).toBe(manifest.parts.length);
    if (shape !== "sparse") expect(manifest.uncompressedBytes).toBeGreaterThan(2 * 1024 * 1024);
    const exactGenerations = new Map(manifest.parts.map(part => [part.objectKey, part.objectGeneration]));
    const expectPinnedReads = (requests: typeof objectRequests) => {
      for (const { method, objectKey, generation } of requests) {
        expect(method).toBe("GET");
        expect(generation).toBe(objectKey === null ? undefined : exactGenerations.get(objectKey));
      }
    };
    expectPinnedReads(objectRequests.slice(0, coldObjectEnd).filter(request => request.method === "GET"));

    const manifestBeforeWarm = structuredClone(manifests()[0]);
    const headBeforeWarm = structuredClone(projection);
    const warm = performance.now();
    const warmStatus = await (await gateway(command("pilot-owner", origin, undefined, undefined, "sync", 2), "POST")).json();
    expect(warmStatus).toMatchObject({ state: "completed" });
    const warmCommandMs = performance.now() - warm;
    const warmDecodeEnd = decodeDurationsMs.length;
    const highWaterAfterWarmKiB = process.resourceUsage().maxRSS;
    const warmRequests = objectRequests.slice(coldObjectEnd);
    expectPinnedReads(warmRequests);
    expect(manifests()).toEqual([manifestBeforeWarm]);
    expect(world.db.rows.get(projections[0][0])).toEqual(headBeforeWarm);
    expect(world.stored.size).toBe(manifest.parts.length);

    const control = createGarminFirestoreManualControl({ ...base, role: "control", principal: "fixture-control", policyVersion,
      limits: pilotLimits, windowDays: pilotLimits.windowDays, fixedEndDate: fixture.target.end, maxInvocations: 3 });
    const admitted = await control.begin(uid, "sync", manualRequest(3), new AbortController().signal);
    if (!admitted.run) throw new Error("Expected fixture read lease");
    const { authority, limits, deadline } = admitted.run;
    const { admission } = createGarminFirestoreAcquisition({ ...base, role: "acquisition", principal: "fixture-acquisition" });
    const execution = new GarminExecution(authority, admission, { now: Date.now, random: () => 0 }, limits, undefined, deadline);
    const authorize = async () => true;
    const readerConfig = { ...base, role: "reader", principal: readerIdentity.principal, authorize } as const;
    const storage = createGarminFirestoreStagingReader(readerConfig, createGarminGcsParts({
      scope: fixture.scope, approved: true, now: Date.now, bucket, reader: readerIdentity, authorize, request,
    }));
    const reader = createGarminRevisionDetailReader(readerConfig, execution, { authorize, storage });
    const exactReadStart = objectRequests.length;
    const startRead = performance.now();
    const read = await reader.read(identity);
    const exactReadMs = performance.now() - startRead;
    const highWaterAfterExactReadKiB = process.resourceUsage().maxRSS;
    const exactReadRequests = objectRequests.slice(exactReadStart);
    expect(read.status).toBe("complete");
    if (read.status !== "complete") throw new Error("Expected complete exact-generation detail");
    expectPinnedReads(exactReadRequests);
    expect(new Set(exactReadRequests.filter(request => request.media).map(request => request.objectKey)))
      .toEqual(new Set(exactGenerations.keys()));
    const { detail } = read;
    const canonical = serializeNormalizedFitDetail(detail);
    expect(sha256(canonical)).toBe(manifest.evidence.normalizedSha256);
    expect(Buffer.byteLength(canonical)).toBe(manifest.uncompressedBytes);
    expect(detail.coverage).toEqual(manifest.coverage);
    for (const [channel, coverage] of Object.entries(detail.coverage)) {
      if (channel === "pauseState") expect(coverage).toBe("resolved");
      else expect(coverage).toMatchObject({ validCount: samples.length, eligibleRecordCount: samples.length, availability: "measured" });
    }
    expect(detail.records.map(row => row.tMs)).toEqual(samples.map(second => startMs + second * 1_000));
    expect(detail.sessions[0]).toMatchObject({ startMs, timerSeconds: timer, elapsedSeconds: elapsed, recordedDistanceM: distanceM });
    expect(detail.laps[0].derivedEndMs).toBe(startMs + elapsed * 1_000);
    expect(detail.pauseIntervals.map(row => [row.fromMs, row.toMs])).toEqual(pause ? [pause.map(second => startMs + second * 1_000)] : []);
    const header = { identity, activityScope: "single-session-outdoor-run", complete: true, expectedRecords: samples.length } as const;
    const { records, ...sections } = detail;
    const parts = Array.from({ length: Math.ceil(records.length / 250) }, (_, partIndex) => ({
      identity, partIndex, firstRecordOffset: partIndex * 250, records: records.slice(partIndex * 250, (partIndex + 1) * 250),
    }));
    const layouts: DetailFixture[] = [{ ...header, layout: "object", envelope: detail },
      { ...header, layout: "chunks", envelope: sections, expectedParts: parts.length, parts }];
    const normalizedReadersStart = objectRequests.length;
    let normalizedReadersMs = 0;
    for (const layout of layouts) {
      const view = createFixtureDetailReader(() => ({ ...identity, publicationStatus: "published" }), async () => layout);
      const start = performance.now();
      const loaded = await view.read(identity);
      normalizedReadersMs += performance.now() - start;
      expect(loaded.status).toBe("complete");
      if (loaded.status !== "complete") throw new Error("Expected complete fixture detail");
      expect(sha256(serializeNormalizedFitDetail(loaded.detail))).toBe(manifest.evidence.normalizedSha256);
      expect(loaded.projection).toEqual(read.projection);
      expect(loaded.projection.mileHR.status).toBe("unavailable");
    }
    const normalizedReaderRequests = objectRequests.slice(normalizedReadersStart);
    expect(normalizedReaderRequests).toHaveLength(0);
    if (process.env.GAR_SYNC_02_MEASURE === "1") {
      const countRequests = (phase: typeof objectRequests) => {
        let uploads = 0;
        let metadataReads = 0;
        let mediaReads = 0;
        for (const { method, media } of phase) {
          if (method === "POST") uploads++;
          else if (media) mediaReads++;
          else metadataReads++;
        }
        return { uploads, metadataReads, mediaReads, total: phase.length };
      };
      const summarizeDecode = (times: number[]) => ({ calls: times.length, ms: times.reduce((total, time) => total + time, 0) });
      console.info(JSON.stringify({ shape, records: samples.length,
        archiveBytes: archive.length, fitBytes: fit.length, canonicalBytes: manifest.uncompressedBytes,
        gzipBytes: manifest.compressedBytes, parts: manifest.parts.length,
        maxGzipPartBytes: Math.max(...manifest.parts.map(part => part.compressedBytes)),
        mockedObjectRequests: {
          coldCommand: countRequests(objectRequests.slice(0, coldObjectEnd)), warmCommand: countRequests(warmRequests),
          exactPrivateRead: countRequests(exactReadRequests), normalizedReaders: countRequests(normalizedReaderRequests),
        },
        coldCommandMs, warmCommandMs, exactReadMs, normalizedReadersMs,
        coldDecode: summarizeDecode(decodeDurationsMs.slice(0, coldDecodeEnd)),
        warmDecode: summarizeDecode(decodeDurationsMs.slice(coldDecodeEnd, warmDecodeEnd)),
        processLifetimeHighWaterRssKiB: {
          afterColdCommand: highWaterAfterColdKiB, afterWarmCommand: highWaterAfterWarmKiB,
          afterExactPrivateRead: highWaterAfterExactReadKiB, afterNormalizedReaders: process.resourceUsage().maxRSS,
        } }));
    }
  }, 30_000);

it("requires the reviewed host, exact fixture identity and fixture-only runtime settings", () => {
  const approved = { service: "fixture-worker", revision: "fixture-worker-compat-review", uid: "fixture-owner",
    projectId: fixtureProject, databaseId: "fixture-workouts", origin: "https://fixture-gateway.example.test",
    bucket: "fixture-bucket", shape: "dense", readerPrincipal: `fixture-reader@${fixtureProject}.iam.gserviceaccount.com`,
    writerPrincipal: `fixture-writer@${fixtureProject}.iam.gserviceaccount.com`,
    excludedA1: { projectId: "training-web-gar-pilot-demo01", origin: "https://excluded-gateway.example.test", bucket: "excluded-bucket" } } as const;
  const runtime = { platform: "linux", arch: "x64", versions: { node: "24.24.0" } };
  const env = { K_SERVICE: approved.service, K_REVISION: approved.revision, NODE_ENV: "production",
    GARMIN_PILOT_ENABLED: "false", GARMIN_PILOT_FIXTURES_ENABLED: "1", GARMIN_PILOT_FIREBASE_PROJECT_ID: approved.projectId,
    GARMIN_PILOT_ORIGIN: approved.origin, GARMIN_PILOT_OWNER_UID: approved.uid, GARMIN_PILOT_BUCKET: approved.bucket };
  const host = authorizeCompatibilityHost(approved, env, runtime);
  expect(host).toEqual(approved);
  expect(Object.isFrozen(host) && Object.isFrozen(host.excludedA1)).toBe(true);
  expect(() => authorizeCompatibilityHost(undefined, env, runtime)).toThrow();
  expect(() => authorizeCompatibilityHost(approved, env, { ...runtime, arch: "arm64" })).toThrow();
  for (const changes of [{ databaseId: "(default)" }, { origin: "https://fixture-gateway.example.test/path" },
    { excludedA1: { ...approved.excludedA1, projectId: approved.projectId } },
    { excludedA1: { ...approved.excludedA1, origin: approved.origin } },
    { excludedA1: { ...approved.excludedA1, bucket: approved.bucket } },
    { readerPrincipal: `gar-live-read@${fixtureProject}.iam.gserviceaccount.com` },
    { writerPrincipal: `fixture-writer@${approved.excludedA1.projectId}.iam.gserviceaccount.com` },
    { writerPrincipal: approved.readerPrincipal }]) {
    expect(() => authorizeCompatibilityHost({ ...approved, ...changes }, env, runtime)).toThrow();
  }
  for (const changes of [{ K_REVISION: "fixture-worker-live" }, { GARMIN_PILOT_OWNER_UID: "unreviewed-owner" },
    { GARMIN_PILOT_ENABLED: "true" }, { GARMIN_PILOT_FIXTURES_ENABLED: "0" }, { GARMIN_PILOT_BUCKET: "unreviewed-bucket" },
    { GARMIN_PILOT_FIREBASE_PROJECT_ID: "unreviewed-project" }, { GARMIN_A1_CREDENTIAL_REF: "invented-pin" },
    { GARMIN_PILOT_DATABASE_ID: "unreviewed-database" }, { GARMIN_PILOT_ORIGIN: "https://unreviewed-gateway.example.test" },
    { GARMIN_PILOT_SYNTHETIC_ACCOUNT: "different-account" }, { GOOGLE_APPLICATION_CREDENTIALS: "/fixture/ambient" },
    { FIRESTORE_EMULATOR_HOST: "localhost:8080" }, { GCE_METADATA_HOST: "metadata.example.test" }]) {
    expect(() => authorizeCompatibilityHost(approved, { ...env, ...changes }, runtime)).toThrow();
  }
});

it("rejects other Firestore scopes, malformed paths, unmanaged references and enrollment writes", async () => {
  const fixture = createCompatibilitySource(scope.uid, "sparse");
  const world = manualWorld();
  const firestore = compatibilityFirestore(fixture.scope, world.db.firestore);
  const digest = garminDigest([fixture.scope.accountKey, fixture.scope.namespace, fixture.scope.category]);
  const bindingPath = `${world.root}/bindings/${digest}`;
  const statusPath = `${world.root}/manualStatus/workouts`;
  const suppressionPath = `${world.root}/workoutSuppressions/${manualRequest(5)}`;
  expect(() => compatibilityFirestore({ ...fixture.scope, namespace: "garmin-personal-workouts-v1" }, world.db.firestore)).toThrow();
  for (const path of ["garminPrivate/another-uid/manualStatus/workouts", `${world.root}/bindings/${sha256("other binding")}`,
    `${world.root}/jobs/not-a-digest`, `${world.root}/jobs/${digest}/../${digest}`, `${world.root}/workouts/${digest}`]) {
    expect(() => firestore.doc(path)).toThrow();
  }
  expect(() => firestore.collection(`${world.root}/jobs/${digest}/unreviewed`)).toThrow();
  expect(() => firestore.collection(`${world.root}/jobs/${digest}/candidates`).where("state", "==", "queued").limit(22)).toThrow();
  expect(firestore.doc(statusPath).set).toBeUndefined();
  for (const ref of [firestore.doc(bindingPath), firestore.doc(suppressionPath), world.db.firestore.doc(statusPath)]) {
    await expect(firestore.runTransaction(async tx => { tx.set(ref, { state: "unexpected" }); })).rejects.toMatchObject({ code: "policy" });
  }
  const status = firestore.doc(statusPath);
  await expect(firestore.runTransaction(async tx => { tx.delete(status); })).rejects.toMatchObject({ code: "policy" });
  await firestore.runTransaction(async tx => { tx.set(status, { state: "idle" }); });
  expect(world.db.rows.get(statusPath)).toEqual({ state: "idle" });
});

it("allows unpinned metadata once after a same-object create-only conflict in that operation", async () => {
  const fixture = createCompatibilitySource(scope.uid, "sparse");
  const send = vi.fn<typeof fetch>();
  const request = compatibilityStorageRequest(fixture.scope, "fixture-bucket", send);
  const fixtureKey = partObjectKey(fixture.scope, sha256("fixture-generation"), 0);
  const otherKey = partObjectKey({ ...fixture.scope, namespace: "garmin-personal-workouts-v1" }, sha256("other-generation"), 0);
  const endpoint = "https://storage.googleapis.com/storage/v1/b/fixture-bucket/o/";
  const read = { method: "GET", redirect: "error", signal: new AbortController().signal } as const;
  const unpinned = new URL(endpoint + encodeURIComponent(fixtureKey));
  const upload = new URL("https://storage.googleapis.com/upload/storage/v1/b/fixture-bucket/o");
  upload.search = new URLSearchParams({ name: fixtureKey, ifGenerationMatch: "0", uploadType: "media" }).toString();
  for (const url of [endpoint + encodeURIComponent(otherKey) + "?generation=7&alt=media",
    endpoint + encodeURIComponent(fixtureKey) + "?alt=media",
    endpoint + encodeURIComponent(fixtureKey) + "?generation=0&alt=media", unpinned.href,
    endpoint.replace("/fixture-bucket/", "/unreviewed-bucket/") + encodeURIComponent(fixtureKey) + "?generation=7",
    endpoint.replace("storage.googleapis.com", "storage.example.test") + encodeURIComponent(fixtureKey) + "?generation=7"]) {
    await expect(request(new URL(url), read)).rejects.toMatchObject({ code: "policy" });
  }
  const overwrite = new URL(upload);
  overwrite.searchParams.set("ifGenerationMatch", "7");
  await expect(request(overwrite, { ...read, method: "POST" })).rejects.toMatchObject({ code: "policy" });
  expect(send).not.toHaveBeenCalled();

  send.mockResolvedValueOnce(new Response(null, { status: 200 }));
  await request(upload, { ...read, method: "POST" });
  await expect(request(unpinned, read)).rejects.toMatchObject({ code: "policy" });

  send.mockResolvedValueOnce(new Response(null, { status: 412 }));
  await request(upload, { ...read, method: "POST" });
  await expect(request(unpinned, { ...read, signal: new AbortController().signal })).rejects.toMatchObject({ code: "policy" });
  const differentFixturePart = partObjectKey(fixture.scope, sha256("fixture-generation"), 1);
  await expect(request(new URL(endpoint + encodeURIComponent(differentFixturePart)), read)).rejects.toMatchObject({ code: "policy" });
  // An intervening request in the same operation consumes the one-use conflict grant.
  await expect(request(unpinned, read)).rejects.toMatchObject({ code: "policy" });

  send.mockResolvedValueOnce(new Response(null, { status: 412 })).mockResolvedValueOnce(Response.json({ generation: "7" }));
  await request(upload, { ...read, method: "POST" });
  await expect(request(unpinned, read)).resolves.toHaveProperty("status", 200);
  await expect(request(unpinned, read)).rejects.toMatchObject({ code: "policy" });
  expect(send).toHaveBeenCalledTimes(4);
});

it("recovers a lost create acknowledgement through a conflict and exact-generation verification", async () => {
  const world = manualWorld();
  const fixture = createCompatibilitySource(scope.uid, "sparse");
  const { scope: boundScope, expectedBinding } = fixture;
  const timer = () => world.fixture.now;
  const execution = (fence: number) => new GarminExecution({ ...boundScope, policyVersion: "fixture-policy",
    executionId: manualRequest(fence), workerKey: "fixture-worker", fence }, {
    inspect: async () => ({ binding: expectedBinding, continuity: expectedBinding,
      owner: { uid: boundScope.uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
      policyVersion: "fixture-policy", enabled: true, workerKey: "fixture-worker", fence, leaseUntil: timer() + 10_000 }),
    debit: async () => null,
  }, { now: timer, random: () => 0 }, GARMIN_FIXTURE_LIMITS);

  const bucket = "training-fixture-dedicated";
  const trace: { objectKey: string | null; method?: string; generation: string | null; precondition: string | null; media: boolean }[] = [];
  const send = world.objectRequests.getMockImplementation()!;
  let loseAck = true;
  const request = compatibilityStorageRequest(boundScope, bucket, (async (url: URL, init: RequestInit) => {
    const objectKey = init.method === "POST" ? url.searchParams.get("name") : decodeURIComponent(url.pathname.split("/").at(-1)!);
    trace.push({ objectKey, method: init.method, generation: url.searchParams.get("generation"),
      precondition: url.searchParams.get("ifGenerationMatch"), media: url.searchParams.get("alt") === "media" });
    const reply = await send(url, init);
    if (loseAck && init.method === "POST") {
      loseAck = false;
      throw new Error("fixture lost upload acknowledgement");
    }
    return reply;
  }) as typeof fetch);
  const parts = createGarminGcsParts({ scope: boundScope, bucket, approved: true, now: timer, authorize: async () => true, request,
    reader: { principal: "fixture-read", accessToken: async () => "fixture-read" },
    writer: { principal: "fixture-create", accessToken: async () => "fixture-create" } });
  let manifest: GarminStagingManifest | undefined;
  const result = decoded();
  const writer = { authorize: async () => ({ scope: boundScope, jobKey: sha256("job"), activityId: fixture.target.activityId,
    source: { activityKey: sha256("activity"), sourceDate }, evidence: verifiedGarminEvidence(result.evidence) }),
  storage: { ...parts, protectCandidate: async () => true, getManifest: async () => manifest,
    async createComplete(_context: unknown, _jobKey: string, next: GarminStagingManifest) { manifest = next; return "created" as const; } } };
  const input = { receiptKey: sha256("receipt"), activityId: fixture.target.activityId, result };
  await expect(stageGarminDetail(writer, execution(1), input)).resolves.toMatchObject({ status: "failed", code: "storage" });
  expect(manifest).toBeUndefined();
  expect(world.stored.size).toBe(1);
  const replay = execution(2);
  const retry = await stageGarminDetail(writer, replay, input);
  if (retry.status !== "staged") throw new Error("Expected recovered manifest");
  const [{ objectKey, objectGeneration }] = retry.manifest.parts;
  expect(trace).toEqual([
    { objectKey, method: "POST", generation: null, precondition: "0", media: false },
    { objectKey, method: "POST", generation: null, precondition: "0", media: false },
    { objectKey, method: "GET", generation: null, precondition: null, media: false },
    { objectKey, method: "GET", generation: objectGeneration, precondition: null, media: false },
    { objectKey, method: "GET", generation: objectGeneration, precondition: null, media: true },
  ]);
  expect(world.stored.size).toBe(1);
  const context = await stagingContext(replay);
  const staleGeneration = (BigInt(objectGeneration) + BigInt(1)).toString();
  await expect(parts.getExactPart(context, { objectKey, generation: staleGeneration }, 160_000)).resolves.toBeUndefined();
  expect(trace.at(-1)).toEqual({ objectKey, method: "GET", generation: staleGeneration, precondition: null, media: false });
  expect(trace).toHaveLength(6);
});

it.runIf(optedIn)("rejects other fixture inputs and retires an interrupted compatibility decode", async () => {
  const fixture = createCompatibilitySource(scope.uid, "sparse");
  const { archive } = compatibilityFixture("sparse");
  const activityId = fixture.target.activityId;
  const detail = { activityId, typeKey: "running", timeZone: "America/New_York", summaryDTO: {}, isOriginal: true,
    manualActivity: false, startTimeLocal: fixture.target.startsLocal.replace(" ", "T") + ".000",
    startTimeGMT: fixture.target.startsUtc.replace(" ", "T") + ".000" };
  const original = { activityId, contentType: "application/x-zip-compressed", bytes: archive } as const;
  const controller = new AbortController();
  const input = { original, detail, associated: [], signal: controller.signal };
  const otherArchive = Buffer.from(archive);
  otherArchive[otherArchive.length - 1] ^= 1;
  await expect(fixture.decode({ ...input, original: { ...original, bytes: otherArchive } })).rejects.toMatchObject({ code: "response" });
  await expect(fixture.decode({ ...input, detail: { ...detail, manualActivity: true } })).rejects.toMatchObject({ code: "response" });
  await expect(fixture.credentials.read({ ...fixture.scope, accountKey: "unreviewed-account" }, fixture.expectedBinding.credentialVersion))
    .rejects.toMatchObject({ code: "continuity" });
  expect(() => fixture.transport({ url: "https://provider.example.test/activity-service/activity/" + activityId,
    method: "GET", redirect: "error", accept: "application/json", authorization: "Bearer non-fixture", signal: controller.signal }))
    .toThrow();
  await expect(fixture.transport({ url: "https://personal.connectapi.garmin.com/activity-service/activity/" + activityId,
    method: "GET", redirect: "error", accept: "application/json", authorization: "Bearer non-fixture", signal: controller.signal }))
    .rejects.toMatchObject({ code: "policy" });
  const inFlight = fixture.decode(input);
  await expect(fixture.decode(input)).resolves.toMatchObject({ result: { status: "rejected", code: "busy" } });
  controller.abort();
  await expect(inFlight).resolves.toMatchObject({ result: { status: "rejected", code: "cancelled" } });
  await expect(fixture.decode({ ...input, signal: new AbortController().signal })).resolves.toMatchObject({ result: { status: "normalized" } });
});

it("authenticates the owner before federation and sends separate Cloud Run and Firebase tokens", async () => {
  pilotEnv();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
    .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
    .mockResolvedValueOnce(Response.json({ state: "completed", providerSecret: "fixture-canary" }));
  vi.stubGlobal("fetch", fetcher);
  const route = createGarminHostedGateway(() => undefined);
  expect((await route(command("other-owner"), "POST")).status).toBe(401);
  expect((await route(command("pilot-owner", "https://foreign.example"), "POST")).status).toBe(403);
  expect((await route(command("pilot-owner", origin, "missing-signed-token"), "POST")).status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
  const result = await route(command("pilot-owner"), "POST");
  expect(await result.json()).toEqual({ state: "completed" });
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  const [[sts, exchange], [iam, credentials], [broker, request]] = fetcher.mock.calls;
  expect(sts).toBe("https://sts.googleapis.com/v1/token");
  expect(JSON.parse(String(exchange?.body))).toMatchObject({ subjectToken: "project.oidc.token",
    audience: "//iam.googleapis.com/projects/1234567890/locations/global/workloadIdentityPools/gar-live-pilot/providers/vercel-gar-live" });
  expect(String(iam)).toContain("gar-live-invoke@training-web-gar-pilot-abc123.iam.gserviceaccount.com:generateIdToken");
  expect(JSON.parse(String(credentials?.body))).toMatchObject({ audience: worker });
  expect(broker).toBe(worker + "/api/garmin/workouts");
  expect(request?.headers).toMatchObject({
    Authorization: "Bearer pilot-owner", "X-Serverless-Authorization": "Bearer cloud.run.token", Origin: origin,
  });
});


it.each(["cancelled", "completed-before-cancellation", "published-before-cancellation", "unknown"])(
  "dispatches cancellation on a live signal and reports the worker outcome %s",
  async outcome => {
    pilotEnv();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const tasks: Promise<void>[] = [];
    const route = createGarminHostedGateway(work => { tasks.push(work()); });
    const upstream = Promise.withResolvers<RequestInit>();
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
      .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
      .mockImplementationOnce(async (_url, options) => {
        upstream.resolve(options!);
        return new Promise((_, reject) => options!.signal!.addEventListener("abort", () => reject(new Error("Disconnected"))));
      })
      .mockImplementationOnce(async (_url, options) => {
        expect(options?.signal?.aborted).toBe(false);
        if (outcome === "unknown") throw new Error("Lost cancellation response");
        return Response.json({ cancellation: outcome, privateDetail: "redacted" });
      });
    vi.stubGlobal("fetch", fetcher);
    const browser = command("pilot-owner", origin, "project.oidc.token", controller.signal);
    browser.headers.set(garminExecutionHeader, manualRequest(900));
    const request = route(browser, "POST");
    const dispatch = new Headers((await upstream.promise).headers).get(garminExecutionHeader);
    expect(isGarminManualRequestId(dispatch)).toBe(true);
    expect(dispatch).not.toBe(manualRequest(900));
    controller.abort();
    expect((await request).status).toBe(503);
    await Promise.all(tasks);
    const [url, cancellation] = fetcher.mock.calls[3];
    expect(url).toBe(worker + "/api/garmin/workouts");
    expect(cancellation).toMatchObject({ method: "DELETE", headers: {
      [garminExecutionHeader]: dispatch, Authorization: "Bearer pilot-owner",
      "X-Serverless-Authorization": "Bearer cloud.run.token", Origin: origin,
    } });
    expect(log).toHaveBeenCalledWith("Garmin pilot browser cancellation", outcome);
  },
);

it("keeps explicit Pause able to resolve after the browser disconnects", async () => {
  pilotEnv();
  const tasks: Promise<void>[] = [];
  const route = createGarminHostedGateway(work => { tasks.push(work()); });
  const upstream = Promise.withResolvers<RequestInit>();
  const release = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "federated-token" }))
    .mockResolvedValueOnce(Response.json({ token: "cloud.run.token" }))
    .mockImplementationOnce(async (_url, options) => {
      upstream.resolve(options!);
      return release.promise;
    });
  vi.stubGlobal("fetch", fetcher);
  const controller = new AbortController();
  const pause = route(command("pilot-owner", origin, "project.oidc.token", controller.signal, "pause"), "POST");
  const request = await upstream.promise;
  controller.abort();
  expect(request.signal?.aborted).toBe(false);
  expect(new Headers(request.headers).has(garminExecutionHeader)).toBe(false);
  release.resolve(Response.json({ state: "paused" }));
  expect(await (await pause).json()).toEqual({ state: "paused" });
  await Promise.all(tasks);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("enables the live owner path only for the isolated pilot with fixture admission off", async () => {
  pilotEnv();
  vi.stubEnv("GARMIN_PILOT_ENABLED", "true");
  expect(() => createGarminHostedGateway(() => undefined)).toThrow();
  vi.stubEnv("GARMIN_PILOT_FIXTURES_ENABLED", "0");
  expect(() => createGarminHostedGateway(() => undefined)).toThrow();
  vi.stubEnv("GARMIN_PILOT_FIREBASE_PROJECT_ID", "training-web-gar-pilot-7q2k6m");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: "fixture" }))
    .mockResolvedValueOnce(Response.json({ token: "fixture.jwt.token" })).mockResolvedValueOnce(Response.json({ state: "completed" }));
  vi.stubGlobal("fetch", fetcher);
  expect(await (await createGarminHostedGateway(() => undefined)(command("pilot-owner"), "POST")).json()).toEqual({ state: "completed" });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("serves disabled owner status without federation, acquisition or publication by default", async () => {
  pilotEnv();
  vi.stubEnv("GARMIN_PILOT_FIXTURES_ENABLED", undefined);
  vi.stubEnv("GARMIN_PILOT_ENABLED", undefined);
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  const result = await createGarminHostedGateway(() => undefined)(command("pilot-owner"), "POST");
  expect(await result.json()).toEqual({ state: "disabled" });
  expect(fetcher).not.toHaveBeenCalled();
});
