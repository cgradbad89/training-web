import { createHash } from "node:crypto";
import { vi } from "vitest";
import { GarminClient, type GarminOriginal, type GarminTransport } from "../client";
import { createGarminFirestoreManualControl, createGarminFirestoreManualQueue } from "../firestoreManualWorkouts";
import { createGarminFirestorePublication } from "../firestorePublication";
import { createGarminFirestoreStaging, createGarminFirestoreStagingReader } from "../firestoreStaging";
import { createGarminFirestoreAcquisition, garminDigest } from "../firestoreState";
import { createGarminGcsParts } from "../gcsParts";
import { createGarminManualWorkoutRoute } from "../manualWorkoutRoute";
import { garminExecutionHeader } from "../manualWorkoutStatus";
import { createGarminManualWorkoutSync } from "../manualWorkoutSync";
import type { FitDecodeResult } from "../fitIntake";
import { GARMIN_FIXTURE_LIMITS, type GarminLimits } from "../execution";
import { activity, fixtureKey, Fixture, jwt, pageResponse, response, scope, tokenResponse } from "./fixtures";
import { mockFirestore } from "./mockFirestore";
import { decoded, id, sourceDate, sourceTimeZone, startMs, startTimeGMT, summaryDTO } from "./publicationFixtures";

export const ownerOrigin = "https://training-fixture.invalid";
export const manualRequest = (number: number) => `12345678-1234-4123-8123-${String(number).padStart(12, "0")}`;

export function manualWorld(options: {
  limits?: Partial<GarminLimits>; maxInvocations?: number; additionalActivity?: string; fixedEndDate?: string;
  hostedWorker?: boolean; ownerToken?: string; origin?: string; archive?: Uint8Array; summary?: typeof summaryDTO; typeKey?: string;
} = {}) {
  const fixture = new Fixture();
  fixture.now = startMs + 3_600_000;
  const db = mockFirestore();
  const root = `garminPrivate/${scope.uid}`;
  const bindingRef = `${root}/bindings/${garminDigest([scope.accountKey, scope.namespace, scope.category])}`;
  const clock = { now: () => fixture.now, random: () => 0 };
  const base = { firestore: db.firestore, scope, now: clock.now, approved: true } as const;
  const config = { ...base, role: "acquisition" as const, principal: "acquisition-fixture" };
  const authorize = async () => true;
  const bind = (continuous = true) => db.rows.set(bindingRef, {
    binding: fixture.binding, continuity: continuous ? fixture.binding : null, owner: fixture.owner,
    claimKeyVersions: [fixture.binding.claimKeyVersion],
  });
  bind();
  const state = createGarminFirestorePublication({ ...base, role: "publication", principal: "publication-fixture", authorize,
    history: () => ({ revision: "empty", candidateIds: [], complete: true, hasOwnerConflicts: false }), nativeWorkout: () => undefined });
  const keys = new Map([[fixture.binding.claimKeyVersion, Buffer.alloc(32, 4)]]);
  const stored = new Map<string, { bytes: Buffer; generation: string }>();
  const bucket = "training-fixture-dedicated";
  const objectRequests = vi.fn(async (input: URL, init: RequestInit) => {
    const key = init.method === "POST" ? input.searchParams.get("name")! : decodeURIComponent(input.pathname.split("/").at(-1)!);
    if (init.method === "POST") {
      if (stored.has(key)) return new Response(null, { status: 412 });
      stored.set(key, { bytes: Buffer.from(init.body as Uint8Array), generation: String(stored.size + 1) });
    }
    const row = stored.get(key);
    if (!row || (input.searchParams.has("generation") && input.searchParams.get("generation") !== row.generation)) {
      return new Response(null, { status: 404 });
    }
    if (input.searchParams.has("alt")) return new Response(row.bytes);
    return Response.json({ name: key, bucket, generation: row.generation, size: String(row.bytes.length),
      md5Hash: createHash("md5").update(row.bytes).digest("base64") });
  });
  const reader = { principal: "fixture-read", accessToken: async () => "fixture-read" };
  const writer = { principal: "fixture-create", accessToken: async () => "fixture-create" };
  const gcs = { scope, bucket, approved: true, now: clock.now, reader, authorize, request: objectRequests as unknown as typeof fetch } as const;
  const readerConfig = { ...base, role: "reader" as const, principal: "reader-fixture", authorize };
  const stagedDetail = { authorize, storage: createGarminFirestoreStagingReader(readerConfig, createGarminGcsParts(gcs)) };
  const staging = createGarminFirestoreStaging({ ...base, role: "staging", principal: "staging-fixture", authorize },
    stagedDetail.storage, createGarminGcsParts({ ...gcs, writer }));
  const activities = options.additionalActivity ? [id, options.additionalActivity] : [id];
  const baseTransport: GarminTransport = async request => {
    const url = new URL(request.url);
    if (request.method === "POST") return tokenResponse(jwt(fixture.now + 3_600_000));
    if (url.searchParams.has("start")) return url.searchParams.get("start") === "0" ?
      pageResponse(...activities.map(activityId => activity(activityId, `${sourceDate} 10:00:00`, `${sourceDate} 15:00:00`,
        options.typeKey))) : pageResponse();
    if (url.pathname.endsWith("/workouts")) return response("[]");
    if (url.pathname.startsWith("/download-service/")) return response(
      options.archive ? Buffer.from(options.archive) : "synthetic archive", 200, "application/x-zip-compressed");
    const detailId = activities.find(activityId => url.pathname.endsWith(`/${activityId}`));
    if (detailId) {
      const values = JSON.stringify({ activityTypeDTO: { typeKey: "running" }, timeZoneUnitDTO: { timeZone: sourceTimeZone },
        metadataDTO: { isOriginal: true, manualActivity: false },
        summaryDTO: { ...(options.summary ?? summaryDTO), startTimeLocal: `${sourceDate}T10:00:00.000`, startTimeGMT: `${startTimeGMT}.000` },
      });
      return response(`{"activityId":${detailId},${values.slice(1)}`);
    }
    throw new Error("Unexpected synthetic provider request");
  };
  const transport = vi.fn(baseTransport);
  const decode = vi.fn<(input: { original: GarminOriginal; signal: AbortSignal }) =>
    Promise<{ verifiedOutdoor: boolean; result: FitDecodeResult }>>(async () => ({ verifiedOutdoor: true, result: decoded() }));
  const createWorker = () => {
    const control = createGarminFirestoreManualControl({ ...base, role: "control", principal: "control-fixture", policyVersion: fixture.policyVersion,
      limits: { ...GARMIN_FIXTURE_LIMITS, ...options.limits }, windowDays: 2, fixedEndDate: options.fixedEndDate, maxInvocations: options.maxInvocations ?? 4 });
    const { admission, candidates, discovery, retry } = createGarminFirestoreAcquisition(config);
    const queue = createGarminFirestoreManualQueue(config);
    const client = new GarminClient(scope, { read: async (_scope, version) => ({ version, apiKey: fixtureKey }) }, transport, retry);
    const operations = createGarminManualWorkoutSync({ ownerUid: scope.uid, control, queue, admission, clock, client,
      discovery, candidates, decode, staging, stagedDetail, publication: state, keys, authorizeStage: authorize });
    return { control, admission, operations };
  };
  let worker = createWorker();
  const restart = () => { worker = createWorker(); };
  const routes = createGarminManualWorkoutRoute({ origin: options.origin ?? ownerOrigin, hostedWorker: options.hostedWorker, operations: () => worker.operations, verifyOwner: async req => {
    const token = req.headers.get("Authorization");
    if (token === `Bearer ${options.ownerToken ?? "owner"}`) return { ok: true, uid: scope.uid };
    if (token === "Bearer other") return { ok: true, uid: "different-uid" };
    return { ok: false, status: 401, error: "fixture unauthorized" };
  } });
  const request = (action: string, number: number, init: { token?: string; origin?: string; fields?: object; signal?: AbortSignal; dispatch?: number } = {}) =>
    routes.POST(new Request(`${ownerOrigin}/api/garmin/workouts`, {
      method: "POST", signal: init.signal, headers: { Authorization: `Bearer ${init.token ?? "owner"}`,
        Origin: init.origin ?? ownerOrigin, "Content-Type": "application/json",
        ...(init.dispatch && { [garminExecutionHeader]: manualRequest(init.dispatch) }) },
      body: JSON.stringify({ action, requestId: manualRequest(number), ...init.fields }),
    }));
  return { db, root, bindingRef, bind, fixture, routes, restart, request, transport, baseTransport, decode, state, keys,
    stored, objectRequests, readerConfig, stagedDetail, clock,
    get operations() { return worker.operations; }, get control() { return worker.control; }, get admission() { return worker.admission; } };
}
