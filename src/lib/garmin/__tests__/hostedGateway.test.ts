// @vitest-environment node

import { afterEach, expect, it, vi } from "vitest";
import { createFixtureDetailReader, type DetailFixture } from "@/utils/workoutDetailFixtures";
import { GarminExecution } from "../execution";
import { createGarminRevisionDetailReader } from "../firestoreConsumption";
import type { PrivateWorkoutProjection } from "../firestorePublication";
import { decodeGarminOriginal } from "../fitIntake";
import { fitLimits } from "../fitLimits.mjs";
import { serializeNormalizedFitDetail } from "../fitNormalization";
import { createGarminHostedGateway } from "../hostedGateway";
import { garminExecutionHeader, isGarminManualRequestId } from "../manualWorkoutStatus";
import { GARMIN_STAGING_LIMITS, sha256, type GarminStagingManifest } from "../stagingCodec";
import { makeZip, recordingFit } from "./fitFixtures";
import { scope } from "./fixtures";
import { manualRequest, manualWorld } from "./manualWorkoutFixtures";
import { fitStart, startMs } from "./publicationFixtures";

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

function pilotEnv() {
  for (const [key, value] of Object.entries({
    VERCEL: "1", GARMIN_PILOT_FIXTURES_ENABLED: "1", GARMIN_PILOT_ORIGIN: origin, GARMIN_PILOT_OWNER_UID: scope.uid,
    GARMIN_PILOT_FIREBASE_PROJECT_ID: "training-web-gar-pilot-abc123", GARMIN_PILOT_BROKER_URL: worker,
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

it.runIf(optedIn).each(["dense", "sparse", "paused"] as const)(
  "exchanges only status for a six-hour %s recording and preserves both private reader layouts", async shape => {
    const elapsed = fitLimits.elapsedSeconds;
    const pause = shape === "paused" ? [7_200, 7_800] as const : undefined;
    const samples: number[] = [];
    for (let second = 0; second < elapsed; second += shape === "sparse" ? 3 + samples.length % 6 : 1) {
      if (!pause || second < pause[0] || second >= pause[1]) samples.push(second);
    }
    const { fit, timer, distanceM } = recordingFit({ start: fitStart, elapsed, samples, pause });
    const archive = makeZip(fit, { method: 8 });
    const world = manualWorld({ hostedWorker: true, ownerToken: "pilot-owner", origin, archive,
      summary: { distance: distanceM, duration: timer, elapsedDuration: elapsed } });
    let decodeMs = 0;
    world.decode.mockImplementation(async ({ original, signal }) => {
      const start = performance.now();
      // The mocked broker shares a process with the gateway. The local-only
      // decode port belongs to the worker and checks its environment on entry.
      vi.stubEnv("VERCEL", "");
      const pending = decodeGarminOriginal(original, { environment: "outdoor", manual: false, structured: false }, { signal });
      vi.stubEnv("VERCEL", "1");
      const result = await pending;
      decodeMs = performance.now() - start;
      return { result, verifiedOutdoor: true };
    });
    pilotEnv();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
      const target = new URL(String(url));
      if (target.hostname === "sts.googleapis.com") return Response.json({ access_token: "federated-token" });
      if (target.hostname === "iamcredentials.googleapis.com") return Response.json({ token: "cloud.run.token" });
      expect(target.href).toBe(worker + "/api/garmin/workouts");
      expect(new Headers(init?.headers).get("X-Serverless-Authorization")).toBe("Bearer cloud.run.token");
      return world.routes.POST(new Request(target, init));
    }));
    const gateway = createGarminHostedGateway(() => undefined);
    const before = performance.now();
    const reply = await gateway(command("pilot-owner"), "POST");
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ state: "completed", lastAttemptAt: world.fixture.now, lastSuccessAt: world.fixture.now });
    const coldCommandMs = performance.now() - before;
    const coldDecodeMs = decodeMs;
    const coldPeakRssKiB = process.resourceUsage().maxRSS;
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

    let warmCommandMs: number | undefined;
    let warmDecodeMs: number | undefined;
    let warmPeakRssKiB: number | undefined;
    if (shape === "dense") {
      const warm = performance.now();
      expect(await (await gateway(command("pilot-owner", origin, undefined, undefined, "sync", 2), "POST")).json())
        .toMatchObject({ state: "completed" });
      warmCommandMs = performance.now() - warm;
      warmDecodeMs = decodeMs;
      warmPeakRssKiB = process.resourceUsage().maxRSS;
      expect(manifests()).toEqual([[manifests()[0][0], manifest]]);
      expect(world.db.rows.get(projections[0][0])).toEqual(projection);
      expect(world.stored.size).toBe(manifest.parts.length);
    }

    const admitted = await world.control.begin(scope.uid, "sync", manualRequest(3), new AbortController().signal);
    if (!admitted.run) throw new Error("Expected fixture read lease");
    const { authority, limits, deadline } = admitted.run;
    const execution = new GarminExecution(authority, world.admission, world.clock, limits, undefined, deadline);
    const reader = createGarminRevisionDetailReader(world.readerConfig, execution, world.stagedDetail);
    const startRead = performance.now();
    const read = await reader.read(identity);
    expect(read.status).toBe("complete");
    if (read.status !== "complete") throw new Error("Expected complete exact-generation detail");
    const readMs = performance.now() - startRead;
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
    for (const layout of layouts) {
      const view = createFixtureDetailReader(() => ({ ...identity, publicationStatus: "published" }), async () => layout);
      const loaded = await view.read(identity);
      expect(loaded.status).toBe("complete");
      if (loaded.status !== "complete") throw new Error("Expected complete fixture detail");
      expect(sha256(serializeNormalizedFitDetail(loaded.detail))).toBe(manifest.evidence.normalizedSha256);
      expect(loaded.projection).toEqual(read.projection);
      expect(loaded.projection.mileHR.status).toBe("unavailable");
    }
    if (process.env.GAR_SYNC_02_MEASURE === "1") console.info(JSON.stringify({ shape, records: samples.length,
      archiveBytes: archive.length, fitBytes: fit.length, canonicalBytes: manifest.uncompressedBytes,
      gzipBytes: manifest.compressedBytes, parts: manifest.parts.length, objectRequests: world.objectRequests.mock.calls.length,
      coldCommandMs, coldDecodeMs, coldPeakRssKiB, warmCommandMs, warmDecodeMs, warmPeakRssKiB, readMs,
      peakRssKiB: process.resourceUsage().maxRSS }));
  }, 30_000);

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
