// @vitest-environment node
import "@/lib/__tests__/productionDeployment";
import { mileageScope, includeMileage } from "../routineMileage.server";
import { deriveTrainingWeek } from "@/lib/hubTrainingWeek";
import { readTraining265Summary } from "@/lib/training265/summary";
import { annualWorkoutRecords } from "@/utils/reporting/annualActivity";
import { summarizeWeekActivity } from "@/utils/weekActivitySummary";
import { rearm } from "../routineRearm.server";
import { routineFirestore } from "../../../../tools/garmin-private-worker/routineFirestore.mts";
import { routineObjects, type Transport } from "../../../../tools/garmin-private-worker/routineTransport.mts";
import { spawnSync } from "node:child_process";
import { sign, createHmac, randomUUID, generateKeyPairSync, createHash, randomBytes } from "node:crypto";
import { expect, it, describe, beforeAll, afterAll, vi } from "vitest";
import { ownerGrantIssuer } from "../routineOwnerGrants.server";
import { freshness } from "../routineFreshness.server";
import { transitionOwner } from "../ownerTransition.server";
import { ownerConfigHash } from "../routineOwnerAuthority.server";
import { hostHarness } from "./ownerHostHarness";
import { syntheticRelease } from "./ownerRelease";
import { sharedDouble } from "./ownerEmulator";
import { productionOwnerInventory } from "@/services/ownerWorkoutInventory.server";
import { POST as nativeRoute } from "@/app/api/workouts/native/route";
import { ownerBucket, ownerOrigin, verifyOwnerRelease } from "../routineOwnerAuthority.server";
import type { ProductionOwnerWeb } from "../routineProductionWeb.server";
import { registerProductionWorker } from "../../../../tools/garmin-private-worker/ownerProduction.mts";
import * as sdk from "../../../../tools/garmin-private-worker/ownerSdk.mts";
import { assessProjection, type Observation } from "../outdoorPolicy";
import { issueOutdoor } from "../../../../tools/garmin-private-worker/ownerAssessment.mts";
import { verifyDecision, type OutdoorRequest } from "../routineOutdoor.server";
import * as decoder from "../../../../tools/garmin-private-worker/ordinaryFitDecode.mts";
import { withProductionOwner, withOwnerSync } from "../routineOwnerRegistration.server";
import { routineMembership } from "../routineMembership.server";
import { registerRoutineWorker } from "../../../../tools/garmin-private-worker/routineEntry.mts";
import { ownerWorkoutInventory } from "@/services/ownerWorkoutInventory.server";
import { syncNow } from "@/services/routineSyncAction";
import { registeredMileage } from "../routineMileage.server";
import { decodeOwnerSummary } from "@/services/ownerWorkoutParent.server";
import { ownerEmulator, ownerOperation, emulatorPort } from "./ownerEmulator";
import { matchPlanToActual } from "@/utils/planMatching";
import { totalShoeMileage } from "@/utils/shoeMileage";
import { POST as submit } from "@/app/api/garmin/workouts/manual/route";
import { POST as status } from "@/app/api/garmin/workouts/manual/status/route";
import { POST as select } from "@/app/api/garmin/workouts/manual/select/route";
import { POST as discoverRoute } from "@/app/api/garmin/workouts/manual/discover/route";
import { POST as history } from "@/app/api/garmin/workouts/manual/history/route";
import { POST as detail } from "@/app/api/garmin/workouts/manual/detail/route";
import { POST as pause } from "@/app/api/garmin/workouts/manual/pause/route";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { effectiveRunHistory, qualifyRun } from "@/utils/effectiveRunHistory";
import { activity, jwt } from "./fixtures";
import { decoded, sourceTimeZone, startMs as baseStart } from "./publicationFixtures";
import { normalizeFitProjection } from "../fitNormalization";
import { digest, type Context, type Release, type Policy } from "../routineContracts.server";
import { seal } from "../routineIssuer.server";
import { searchBounds } from "../routineDiscovery.server";
import { composeRoutine } from "../routineComposition.server";
import { createRoutinePublication } from "../routinePublication.server";

import { coverageIssuer } from "../routineCoverage.server";

import { isolateAttempt, isolationBasis, applyBlockedRecovery } from "../routineRecovery.server";
import { pendingFingerprint } from "../routineOperationalHold.server";
import { routineTicketFingerprint } from "../routineTerminalSettlement.server";
import { sealTuple } from "../routineIssuer.server";
import { withdraw } from "../routineWithdrawal.server";
import { ownerRoot, routineStore, type Broker, type Transaction, type Row } from "../routineStore.server";

import { boundRoutineContext, routineRoute, type RoutineRegistry } from "../routineRuntime.server";
import { keySetHash, policyRoot, type Keys } from "../../../../tools/garmin-private-worker/routineDeployment.mts";
import { createReceiptIssuer } from "../../../../tools/garmin-private-worker/routineReceipt.mts";
import type { ProviderPort } from "../../../../tools/garmin-private-worker/routineProvider.mts";
import { routineEntry } from "../../../../tools/garmin-private-worker/routineEntry.mts";
import { startRoutine, routineClient } from "../../../../tools/garmin-private-worker/routineStartup.mts";
import { initializeDirectProductionRuntime } from "../../../../tools/garmin-private-worker/directProductionRuntime.mts";
import { issueCommand, type Invocation } from "../../../../tools/garmin-private-worker/routineCommand.mts";

const day = 86400000;
const origin = "https://app.invalid",
  uid = "generated";
function fixture(physical?: Broker, transport?: Transport, uid = "generated", endsAt?: number, clock?: () => number, shifted = false) {
  const startMs = physical ? Math.floor((clock ?? Date.now)() / 1000) * 1000 - 3600000 : shifted ? Date.parse("2026-03-02T16:00:00Z") : baseStart;
  const pairs = Object.fromEntries(
    ["root", "dispatch", "budget", "outdoor", "witness", "coverage", "recovery", "selection"].map((k) => [
      k,
      generateKeyPairSync("ed25519"),
    ]),
  );
  const keys = Object.fromEntries(Object.entries(pairs).map(([k, v]) => [k, v.publicKey])) as Keys;
  const database = "r1-fixture",
    bucket = "demo-bucket",
    prefix = "r1/trial/";
  const release: Release = {
    v: "r1-deployment-1",
    mode: "fixture",
    project: "demo-training",
    region: "us-east1",
    service: "worker",
    revision: "synthetic",
    runtimePrincipal: "worker@demo.invalid",
    invokerPrincipal: "invoker@demo.invalid",
    audience: "https://worker.invalid",
    issuer: "fixture",
    subject: "invoker",
    ociDigest: "sha256:" + digest("image"),
    sourceTree: "a".repeat(40),
    configHash: digest("config"),
    policyRoot: digest("policy"),
    keySetHash: keySetHash(keys),
    storeBindingHash: digest(["demo-training", database, bucket, prefix]),
    validFromMs: startMs - 1000,
    expiresMs: endsAt ?? startMs + 6 * day,
  };

  const continuityKey = randomBytes(32);
  const p: Policy = {
    accountDigest: createHmac("sha256", continuityKey).update(JSON.stringify("generated-guid")).digest("hex"),
    ownerUid: uid,
    epoch: "fixture",
    accountLineage: "account",
    target: release.revision,
    opensAt: release.validFromMs,
    endsAt: release.expiresMs,
    grantExpiry: release.expiresMs,
    cutoverMs: startMs,
    namespace: "fixture",
    bindingRevision: "1",
    database,
    bucket,
    prefix,
    deploymentHash: digest(release),
  };
  release.policyRoot = policyRoot(p);
  p.deploymentHash = digest(release);
  const deployment = seal("deployment", release, pairs.root.privateKey);
  const f = {
    time: startMs + 3600000,
    start: startMs,
    count: 0,
    searches: 0,
    creates: 0,
    fail: "",
    id: "123",
    review: false,
    rows: new Map<string, Row>(),
    dispatch: undefined as Invocation | undefined,
    error: undefined as unknown,
    onToken: undefined as undefined | (() => Promise<void>),
  };
  const broker: Broker = physical ?? {
    database,
    async transact(write, run) {
      const reads = new Map<string, string | undefined>();
      const tx: Transaction = {
        async get(paths) {
          for (const k of paths) reads.set(k, f.rows.get(k)?.revision);
          return new Map(paths.filter((k) => f.rows.has(k)).map((k) => [k, f.rows.get(k)!]));
        },
        async commitOnce(writes, guard) {
          expect(write).toBe(true);
          for (const [k, v] of reads) if (f.rows.get(k)?.revision !== v) throw Error("Conflict");
          guard();
          for (const w of writes) if (w.expected !== f.rows.get(w.path)?.revision) throw Error("CAS");
          const publishing = writes.some((w) => w.path.includes("/publications/"));
          if (writes.some((w) => w.path.includes("/completions/")) && f.fail === "late-settlement")
            f.time += 31000;
          if (publishing && f.fail === "late") f.time += 31000;
          const revision = new Date(++f.time).toISOString();
          for (const w of writes) f.rows.set(w.path, { value: w.value, revision });
          if (
            f.fail === "guard-ack" &&
            writes.some((w) => w.path.endsWith("/operationalGuard") && w.value.includes('"pending"'))
          )
            throw Error("Lost guard ACK");
          if (publishing && f.fail === "lost") throw Error("Lost publication ACK");
        },
      };
      return run(tx);
    },
  };
  const base: Context = {
    store: routineStore(p, broker),
    now: () => (physical ? (f.time = (clock ?? Date.now)()) : f.time),
    policy: p,
    enabled: () => true,
  };
  const authority = { keys, deployment, identify: () => release };
  const c = boundRoutineContext(base, authority);
  const objects = new Map<string, { bytes: Buffer; meta: Record<string, string> }>();
  const get: Transport = async (q) => {
    const url = new URL(q.url),
      key = decodeURIComponent(url.pathname.split("/").pop()!);
    const obj = objects.get(key)!;
    expect(q.method).toBe("GET");
    expect(url.searchParams.get("ifGenerationMatch")).toBe(obj.meta.generation);
    expect(url.searchParams.get("generation")).toBe(obj.meta.generation);
    if (url.searchParams.get("alt") === "media") return f.fail === "corrupt" ? Buffer.from("bad") : obj.bytes;
    return Buffer.from(JSON.stringify(obj.meta));
  };
  const put: Transport = async (q) => {
    await q.guard?.();
    const url = new URL(q.url),
      key = url.searchParams.get("name")!,
      bytes = q.bytes!;
    expect(url.searchParams.get("ifGenerationMatch")).toBe("0");
    expect(q.method).toBe("POST");
    if (objects.has(key)) throw Error("Duplicate");
    const meta = {
      bucket: q.url.includes("/"+ownerBucket+"/") ? ownerBucket : bucket,
      name: key,
      generation: String(++f.creates),
      timeFinalized: new Date(physical ? base.now() : ++f.time).toISOString(),
      size: String(bytes.length),
      contentType: q.contentType!,
      md5Hash: createHash("md5").update(bytes).digest("base64"),
    };
    objects.set(key, { meta, bytes: Buffer.from(bytes) });
    if (f.fail === "create") throw Error("Lost create ACK");
    return Buffer.from(JSON.stringify(meta));
  };
  const { reader, writer } = routineObjects(p, get, put);
  const catalog = {
    keys: new Map([["v1", randomBytes(32)]]),
    current: "v1",
    historical: () => undefined,
    suppressed: () => undefined,
    currentFence: () => true,
  };
  const publish = createRoutinePublication(c, writer, reader, catalog);
  const cover = coverageIssuer(c, pairs.coverage.privateKey, async () => ({
    partition: "all",
    snapshot: "1",
    fenceRevision: "1",
    retirementDigest: digest("retired"),
    committedThrough: f.time,
    reconciledThrough: f.time,
    complete: true,
    rows: f.review ? [{ id: "native", start: f.start - 1, end: f.start + 1 }] : [],
  }));
  function token() {
    const [h, , sig] = jwt().split(".");
    const garmin_guid = f.fail === "wrong-account" ? "wrong" : "generated-guid";
    return [
      h,
      Buffer.from(JSON.stringify({ exp: Math.ceil((f.time + (f.fail === "expired-token" ? -1000 : 3600000)) / 1000), garmin_guid })).toString(
        "base64url",
      ),
      sig,
    ].join(".");
  }
  function response(value: string | Buffer) {
    return {
      status: 200,
      chunks: (async function* () {
        yield Buffer.from(value);
      })(),
    };
  }
  // Garmin's local timestamp follows the activity zone, even on a UTC runner.
  const localStamp = () => new Date(f.start).toLocaleString("sv-SE", { timeZone: sourceTimeZone });
  const utcStamp = () => new Date(f.start).toISOString().slice(0, 19);
  function provider(
    role: "discovery" | "import",
    handle: (step: string, start: number, signal: AbortSignal) => Promise<ReturnType<typeof response>>,
  ): ProviderPort {
    return {
      credential: () => ({ continuityKey, role, version: "1", accountLineage: "account", apiKey: "generated" }),
      async sendOnce(req) {
        const u = new URL(req.url);
        const step =
          req.method === "POST"
            ? "token"
            : u.pathname.includes("activitylist-service")
              ? "page"
              : u.pathname.endsWith("/workouts")
                ? "associated"
                : u.pathname.includes("download-service")
                  ? "fit"
                  : "detail";
        expect(req.redirect).toBe("error");
        expect(req.authorization.startsWith(step === "token" ? "ApiKey generated" : "Bearer ")).toBe(true);
        const result = await handle(step, Number(u.searchParams.get("start")), req.signal);
        return {
          status: result.status,
          headers: new Headers({ "content-type": req.accept }),
          body: result.chunks,
          close() {},
        };
      },
    };
  }
  const discover = provider("discovery", async (step, start) => {
    const q = { step, start };
    f.searches++;
    if (q.step === "token") return response(token());
    if (f.fail === "malformed-page") return response("[");
    const run = activity(f.id, localStamp(), utcStamp().replace("T", " "),
      f.fail === "unknown-class" ? "mystery_activity" : "running");
    return response(
      (q.start && f.fail !== "repeat") || f.fail === "empty"
        ? "[]"
        : "[" +
            run +
            (f.fail === "multi"
              ? "," + activity("444", localStamp(), utcStamp().replace("T", " "))
              : f.fail==="include-rejected"
                ? "," + activity("123",new Date(f.start-day).toLocaleString("sv-SE",{timeZone:sourceTimeZone}),
                    new Date(f.start-day).toISOString().slice(0,19).replace("T"," "))
                : "") +
            "]",
    );
  });
  const ports: Parameters<typeof initializeDirectProductionRuntime>[0] = {
    context: c,
    keys,
    deployment,
    identify: () => release,
    cover,
    publish,
    fresh: () => ({
      principal: "fixture-import",
      accountLineage: p.accountLineage,
      async send(step) {
        f.count++;
        if (step === "token") {
          await f.onToken?.();
          if (f.fail === "429") return { ...response("limited"), status: 429 };
          if (f.fail === "pause")
            await registry.control.pause((await c.store.read()).fence, new AbortController().signal);
          if (!physical) f.time += f.fail === "timeout" ? 31000 : 6000;
          return response(token());
        }
        if (step === "detail")
          return response(
            JSON.stringify({
              activityId: f.fail==="id-conflict" ? 9944 : Number(f.id),
              summaryDTO: {
                startTimeLocal: localStamp().replace(" ", "T") + ".000",
                startTimeGMT: utcStamp() + ".000",
                distance: 1609.344,
                elapsedDuration: 600,
                duration: clock || shifted ? 540 : 600,
              },
              metadataDTO: { manualActivity: f.fail==="manual-run", isOriginal: true },
              timeZoneUnitDTO: { timeZone: sourceTimeZone },
              activityTypeDTO: { typeKey: "running" },
            }),
          );
        if (step === "fit" && f.fail === "missing-fit") return { ...response("missing"),status:404 };
        return response(step === "associated" ? (f.fail==="structured-run" ? '[{"index":0,"steps":[]}]' : "[]") : Buffer.alloc(512));
      },
      async decode(bytes) {
        const startTime = (f.start - Date.UTC(1989, 11, 31)) / 1000;
        const result = normalizeFitProjection({
          environment: "outdoor",
          manual: false,
          sessions: [
            {
              sport: 1,
              startTime,
              avgHeartRate: 145,
              avgCadenceRpm: 85,
              elapsedSeconds: 600,
              timerSeconds: clock || shifted ? 540 : 600,
              distanceM: 1609.344,
            },
          ],
          events: [],
          laps: [],
          records: Array.from({ length: 21 }, (_, ordinal) => ({
            ordinal,
            timestamp: startTime + ordinal * 30,
            positionLat: 10000 + ordinal,
            positionLong: 10000,
            heartRate: 145,
            altitudeM: 10,
          })),
        });
        if (result.status !== "normalized") throw Error("fixture");
        return {
          ...result,
          evidence: {
            ...decoded(130, 21).evidence,
            ...result.evidence,
            archiveSha256: createHash("sha256").update(bytes).digest("hex"),
          },
        };
      },
    }),
  };
  const boot = () => initializeDirectProductionRuntime(ports);
  const caller = {
    issuer: release.issuer,
    subject: release.subject,
    audience: release.audience,
    email: release.invokerPrincipal,
    verified: true,
    expires: release.expiresMs,
  };
  const stop = new AbortController();
  const fixturePort = ports.fresh();
  const input = {
    ...ports,
    provider: provider(
      "import",
      (step, _, signal) =>
        fixturePort.send(step as Parameters<typeof fixturePort.send>[0], f.id, signal) as Promise<
          ReturnType<typeof response>
        >,
    ),
    decoder: fixturePort.decode,
    readObject: get,
    createObject: put,
    catalog,
    verifyToken: async (token: string) => {
      expect(token).toBe("generated");
      return caller;
    },
  };
  const local = startRoutine(input, stop.signal);
  const server = transport && routineEntry({ ...input, firestore: transport }, stop.signal);
  const worker = routineClient(
    ports,
    async () => "generated",
    async (req) => {
      if (!server) return local.handle(req);
      const addr = server.address();
      if (!addr || typeof addr === "string") throw Error();
      return fetch("http://127.0.0.1:" + addr.port + "/r1/run", {
        method: "POST",
        headers: req.headers,
        body: await req.text(),
        signal: req.signal,
        redirect: "error",
      });
    },
  );
  const registry: RoutineRegistry = composeRoutine({
    authority,
    origin,
    context: c,
    current: () => true,
    auth: async () => ({
      verifyIdToken: async () => ({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true }),
    }),
    flags: () => ({
      GARMIN_GUARDED_WORKOUT_WRITES: true,
      GARMIN_R1_WEB: true,
      GARMIN_R1_DISPATCH: true,
      GARMIN_R1_WORKER: true,
      GARMIN_R1_PUBLISH: true,
      GARMIN_R1_READ: true,
    }),
    reader,
    discover,
    selection: pairs.selection.privateKey,
    clear: () => !f.review,
    witness: createReceiptIssuer(c, reader, pairs.witness.privateKey, keys.witness),
    dispatch: async (pin, sig) => {
      try {
        if (f.fail === "unstarted") throw Error("Stopped");
        const invocation = await issueCommand(
          c,
          pin,
          sig,
          pairs.dispatch.privateKey,
          cover,
          async (selectionHash, pin) => ({
            outdoor: seal(
              "outdoor",
              { selectionHash, affirmative: true as const, deadline: pin.deadline },
              pairs.outdoor.privateKey,
            ),
            budget: seal(
              "budget",
              { pinHash: digest(pin), requests: 4 as const, bytes: 8388608 as const, deadline: pin.deadline },
              pairs.budget.privateKey,
            ),
          }),
        );

        f.dispatch = invocation;
        await worker(invocation, sig);
      } catch (e) {
        f.error = e;
        throw e;
      }
    },
  });
  const { read } = registry;
  const call = async (action: Parameters<typeof routineRoute>[0], value: unknown) => {
    const url = origin + "/api/garmin/workouts/manual" + (action === "manual" ? "" : "/" + action);
    const res = await routineRoute(
      action,
      registry,
    )(
      new Request(url, {
        method: "POST",
        headers: { origin, authorization: "Bearer synthetic", "content-type": "application/json" },
        body: JSON.stringify(value),
      }),
    );
    return res.json();
  };
  async function run() {
    const q = await call("discover", { intent: randomUUID() });
    expect(q.state).toBe("choose");
    const selection = await call("select", { choiceRef: q.choices[0].choiceRef });
    expect(selection.selectionRef).toBeDefined();
    const result = await call("manual", selection);
    if (!f.fail && !f.review && f.error) throw f.error;
    return { result, selection };
  }
  async function advance() {
    const s = await base.store.read();
    const at = (f.time = physical ? Date.now() : Math.max(f.time, p.endsAt) + 1000);
    const policy = { ...p, epoch: "second", opensAt: at, endsAt: at + day * 2, grantExpiry: at + day * 2 };
    const nextRelease = { ...release, validFromMs: at, expiresMs: policy.endsAt, policyRoot: policyRoot(policy) };
    const proof = seal("deployment", nextRelease, pairs.root.privateKey);
    policy.deploymentHash = digest(nextRelease);
    const next = { ...c, policy, store: routineStore(policy, broker) };
    const grant = seal(
      "rearm",
      {
        previous: digest(p),
        next: digest(policy),
        version: s.version,
        fence: s.fence,
        validFrom: at,
        expires: at + 30000,
      },
      pairs.recovery.privateKey,
    );
    const apply = async () =>
      rearm(
        base,
        { ...next, enabled: base.enabled },
        keys,
        deployment,
        proof,
        () => nextRelease,
        grant,
        stop.signal,
      );
    policy.accountLineage = "different";
    await expect(apply()).rejects.toThrow();
    policy.accountLineage = p.accountLineage;
    await apply();
    await expect(apply()).rejects.toThrow();
    Object.assign(p, policy);
    Object.assign(release, nextRelease);
    Object.assign(deployment, proof);
    Object.assign(c.store, next.store);
    caller.expires = policy.endsAt;
    f.start = Math.ceil(at / 1000) * 1000;
    f.time = f.start + 3600000;
    f.id = "987";
    f.fail = "";
    f.error = undefined;
  }
  return {
    base,
    input, authority, reader, discover, objects,
    advance,
    server,
    stop,
    broker,
    release,
    f,
    c,
    run,
    call,
    boot,
    caller,
    registry,
    read,
    pairs,
    deployment,
    keys,
  };
}
it("revokes a verified generation on new legacy overlap and never restores it", async () => {
  const { run, call, f } = fixture();
  const { result } = await run();
  const id = { workoutId: result.workoutId };
  const page = await call("detail", id);
  expect(page.rows[0].projection.geometry.values).toHaveLength(21);
  expect(qualifyRun(page.rows[0])).toMatchObject({ calories: null, avgHeartRate: 145, cadenceSPM: 170 });
  f.review = true;
  expect((await call("detail", id)).rows).toBeUndefined();
  f.review = false;
  expect((await call("detail", id)).removed).toBe(true);
});
it("retains old identity and visibility across a renewed epoch", async () => {
  const { run, call, advance } = fixture();
  const first = await run();
  await advance();
  await run();
  expect((await call("detail", { workoutId: first.result.workoutId })).rows[0].workoutId).toBe(
    first.result.workoutId,
  );
});
it("revokes two authenticated sessions and scoped totals without disclosing provider evidence", async () => {
  const { registry, run, f, c } = fixture();
  const { result } = await run(),
    id = result.workoutId;
  const listeners = new Set<() => void>();
  registry.subscribe = (notify) => {
    listeners.add(notify);
    notify();
    return () => listeners.delete(notify);
  };
  async function watch() {
    const res = await routineRoute(
      "freshness",
      registry,
    )(
      new Request(origin + "/api/garmin/workouts/manual/freshness", {
        method: "POST",
        body: "{}",
        headers: { origin, "content-type": "application/json", authorization: "Bearer synthetic" },
      }),
    );
    expect(res.status).toBe(200);
    return res.body!.getReader();
  }
  const sessions = await Promise.all([watch(), watch()]);
  const frame = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    JSON.parse(new TextDecoder().decode((await reader.read()).value));
  try {
    for (const reader of sessions) {
      const lease = await frame(reader);
      expect(lease.version).toBe(1);
      expect(Object.keys(lease)).toEqual(["version", "until"]);
    }
    const signal = new AbortController().signal;
    const scope = () => mileageScope(registry)(uid, 0, Number.MAX_SAFE_INTEGER, signal);
    const scoped = await scope();
    await scoped.verify();
    const rows = includeMileage([], scoped.rows, 500);
    const wires = await registry.read(signal, { from: 0, through: Number.MAX_SAFE_INTEGER, offset: 0 });
    const effective = effectiveRunHistory([], wires.rows.map(qualifyRun), {});
    expect(annualWorkoutRecords(effective, {}).records).toHaveLength(1);
    expect(summarizeWeekActivity(effective, new Date(f.start - 1000), new Date(f.time)).runMiles).toBe(1);
    const now = new Date(f.start);
    const hub = (workouts: typeof rows) =>
      deriveTrainingWeek({ plans: [], workouts, overrides: {}, now, timeZone: "America/New_York" }).data;
    expect(hub(rows).totals).toMatchObject({ miles: 1, runs: 1 });
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const weekday = now.getDay() || 7;
    const watchSummary = (workouts: typeof rows) =>
      readTraining265Summary(
        {
          async readPlans() {
            return [
              {
                id: "plan",
                data: {
                  name: "plan",
                  planType: "running",
                  createdAt: monday.toISOString(),
                  startDate: monday.toISOString().slice(0, 10),
                  isActive: true,
                  status: "active",
                  weeks: [
                    {
                      weekNumber: 1,
                      entries: [
                        {
                          id: "p",
                          dayOfWeek: weekday - 1,
                          weekIndex: 0,
                          weekday,
                          distanceMiles: 1,
                          runType: "outdoor",
                        },
                      ],
                    },
                  ],
                },
              },
            ];
          },
          async readMatchingInputs() {
            return { workouts, overrides: {} };
          },
          async readRaces() {
            return [];
          },
        },
        uid,
        now,
        signal,
      );
    const summary = await watchSummary(rows);
    expect(summary.today?.[0].status).toBe("completed");
    expect(JSON.stringify([hub(rows), summary])).not.toContain(id);
    f.review = true;
    for (const notify of listeners) notify();
    for (const reader of sessions) expect((await frame(reader)).version).toBe(-1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect((await c.store.read()).version).toBe(2);
    await expect(scoped.verify()).rejects.toThrow();
    f.review = false;
    const after = await scope();
    expect(hub(after.rows).totals.miles).toBe(0);
    expect((await watchSummary(after.rows)).today?.[0].status).toBe("planned");
    expect(f.count).toBe(4);
  } finally {
    for (const reader of sessions) await reader.cancel();
  }
  expect(listeners.size).toBe(0);
});
it("one boot admits two ET days, resolves exact receipts on reload and never spends on replay", async () => {
  const { f, c, run, call, boot, caller } = fixture();
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const { result, selection } = await run();
    expect(result.state).toBe("completed");
    ids.push(result.workoutId);
    expect(await call("manual", selection)).toMatchObject({ state: "completed", workoutId: result.workoutId });
    expect(await call("status", { operationRef: null })).toMatchObject({
      state: "completed",
      workoutId: result.workoutId,
    });
    await expect(boot()(f.dispatch!, caller, new AbortController().signal)).rejects.toThrow();
    f.id = "456";
    f.start += day;
    f.time += day;
  }
  expect(f.count).toBe(8);
  expect(f.creates).toBe(6);
  expect(f.searches).toBe(6);
  const history = () => call("history", { offset: 0, version: null, from: 0, through: f.time });
  const page = await history();
  const runs = effectiveRunHistory([], page.rows.map(qualifyRun), {});
  expect(runs.map((r) => r.workoutId)).toEqual([...ids].reverse());
  expect(runs.reduce((n, r) => n + r.distanceMiles, 0)).toBe(2);
  const s = await c.store.read();
  const cmd = { claim: s.reverse[ids[0]], workoutId: ids[0], revision: 1, generation: runs[1].activeGeneration! };
  const signal = new AbortController().signal;
  await expect(withdraw(c, uid, { ...cmd, generation: "wrong" }, signal)).rejects.toThrow();
  await withdraw(c, uid, cmd, signal);
  expect((await history()).rows).toHaveLength(1);
  expect(await call("detail", { workoutId: ids[0] })).toMatchObject({ rows: [], removed: true });
  expect((await c.store.read()).active).toBeNull();
});
it.each(["create", "late", "late-settlement", "timeout", "pause", "corrupt", "lost"])(
  "holds uncertain %s or reconciles exact timely publication",
  async (fail) => {
    const { f, run, call } = fixture();
    f.fail = fail;
    const { selection, result } = await run();
    const sends = f.count,
      creates = f.creates;
    expect(result.state === "completed").toBe(fail === "lost");
    await call("manual", selection);
    await call("status", { operationRef: null });
    expect([f.count, f.creates]).toEqual([sends, creates]);
    if (fail === "pause" || fail === "timeout") expect(sends).toBe(1);
  },
);
it("rejects the same already-started signed command in a fresh Node process before any second send", async () => {
  const { f, c, run, caller, deployment, keys } = fixture();
  f.fail = "create";
  await run();
  const rows = await c.store.read();
  expect(rows.commands[rows.active!].started).toBe(true);
  const input = JSON.stringify({
    rows,
    policy: c.policy,
    caller,
    deployment,
    command: f.dispatch,
    now: f.time,
    keys: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.export({ type: "spki", format: "pem" })])),
  });
  const replay = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--import",
      "./tools/garmin-hosted/bootstrap.mjs",
      "--input-type=module",
      "-e",
      `
    import {readFileSync} from "node:fs";
    import {createPublicKey} from "node:crypto";
    import {initializeDirectProductionRuntime} from "./tools/garmin-private-worker/directProductionRuntime.mts";
    const {rows,policy,caller,deployment,now,command,keys}=JSON.parse(readFileSync(0,"utf8"));
    let invoked=0,entered=0;
    const store={database:policy.database,read:async()=>rows,once:async(before,run)=>{entered++;const result=run(rows);before();return result;}};
    const boot=initializeDirectProductionRuntime({context:{store,policy,enabled:()=>true,now:()=>now},deployment,
      keys:Object.fromEntries(Object.entries(keys).map(([name,pem])=>[name,createPublicKey(pem)])),
      identify:()=>deployment.payload,fresh(){invoked++;throw Error("unexpected");}});
    try {await boot(command,caller,new AbortController().signal);process.exitCode=2;}
    catch {if(entered!==1 || invoked)process.exitCode=3;else process.stdout.write("spent");}
  `,
    ],
    { input, encoding: "utf8", timeout: 10000 },
  );
  expect(replay.status, replay.stderr).toBe(0);
  expect(replay.stdout).toBe("spent");
}, 15000);
it("requires stopped evidence plus independent single-use apply, preserves the charge and requires a signed epoch change", async () => {
  const { base, f, c, run, call, pairs, advance, keys, deployment } = fixture();
  f.fail = "unstarted";
  await run();
  const beforePause = await c.store.read();
  await call("pause", { fence: beforePause.fence });
  expect((await c.store.read()).paused).toBe(true);
  const s = await c.store.read(),
    key = s.active!,
    a = s.commands[key],
    t = a.ticket;
  const apply = pairs.root;
  const time = (f.time = c.policy.endsAt + 5000),
    stamp = (ms: number) => new Date(ms).toISOString();
  const domain = "training-web/routine-blocked-recovery/v2";
  const evidence = sealTuple(
    [
      domain,
      "sealed-before-dispatch",
      routineTicketFingerprint(t),
      pendingFingerprint(a.pending),
      t.fence,
      c.policy.target,
      [s.controlRevisions!.guard, s.controlRevisions!.active, a.reservationRevision, a.reservationRevision, null],
      [stamp(time - 1), digest("stop"), stamp(t.cutoff - 1), digest("sealed"), null],
      time,
      time + 30000,
    ],
    pairs.recovery.privateKey,
  );
  const permit = sealTuple(
    ["training-web/routine-blocked-recovery-apply/v1", digest([domain, evidence]), time, time + 20000],
    apply.privateKey,
  );
  const invoke = (approval: string) =>
    applyBlockedRecovery(base, key, keys, deployment, evidence, approval, null, new AbortController().signal);
  await expect(invoke(evidence)).rejects.toThrow();
  await invoke(permit);
  await expect(invoke(permit)).rejects.toThrow();
  const final = await c.store.read();
  expect(final.paused).toBe(true);
  expect(final.active).toBeNull();
  expect(final.days[t.dayKey]).toBe(1);
  expect(final.claims[t.claimKey]).toEqual(t);
  await call("discover", { intent: randomUUID() });
  expect(f.count).toBe(0);
  await advance();
  expect((await run()).result.state).toBe("completed");
  expect(f.count).toBe(4);
  expect([...f.rows.keys()].some((path) => path.endsWith("/claims/" + t.claimKey))).toBe(true);
});
it("refuses a wrong invocation identity before the import port", async () => {
  const { f, run, caller } = fixture();
  f.fail = "caller";
  caller.subject = "wrong";
  await run();
  expect(f.count + f.creates).toBe(0);
});
it.each(["guard-ack", "late", "create"])(
  "permanently isolates %s only under separate signed authority before rearm",
  async (fail) => {
    const { c, base, advance, run, f, pairs, keys, deployment } = fixture();
    f.fail = fail;
    await run();
    const s = await c.store.read(),
      k = s.active ?? s.unreserved!,
      a = s.commands[k];
    const t = (f.time = Math.max(f.time, a?.ticket.cutoff ?? f.time + 30000) + 5000);
    const proof = seal(
      "isolate",
      {
        basis: isolationBasis(s, k),
        stoppedAt: t - 2000,
        sealedAt: t - 1000,
        expires: t + 10000,
        stopDigest: digest("stop"),
        orphanInventory: digest("inventory"),
      },
      pairs.recovery.privateKey,
    );
    const permit = seal("apply-isolation", { evidence: digest(proof), expires: t + 8000 }, pairs.root.privateKey);
    const apply = () => isolateAttempt(base, k, keys, deployment, proof, permit, new AbortController().signal);
    await apply();
    await expect(apply()).rejects.toThrow();
    if (fail === "guard-ack") expect((await base.store.read()).paused).toBe(true);
    else expect((await base.store.read()).commands[k].quarantine).toBeDefined();
    await advance();
    expect((await run()).result.state).toBe("completed");
    expect([f.count, f.creates]).toEqual(fail === "guard-ack" ? [4, 3] : [8, fail === "late" ? 6 : 4]);
  },
);
it("denies a wrong account before any bearer send", async () => {
  const { f, call } = fixture();
  f.fail = "wrong-account";
  await call("discover", { intent: randomUUID() });
  expect([f.searches, f.count, f.creates]).toEqual([1, 0, 0]);
});
it("fails closed on a missing budget row", async () => {
  const { f, c, run } = fixture();
  await run();
  for (const path of f.rows.keys()) if (path.includes("/days/")) f.rows.delete(path);
  await expect(c.store.read()).rejects.toThrow();
});
it("requires coverage before acquisition", async () => {
  const { f, run } = fixture();
  f.review = true;
  await run();
  expect(f.count).toBe(0);
});
it.each(["empty", "repeat", "multi"])("freezes discovery %s and coalesces intent", async (fail) => {
  const { f, call } = fixture();
  f.fail = fail;
  const intent = randomUUID(),
    q = await call("discover", { intent }),
    n = f.searches;
  await call("discover", { intent });
  expect(f.searches).toBe(n);
  expect(q.state).toBe(fail === "repeat" ? "review" : fail === "multi" ? "choose" : "empty");
  if (fail === "multi") {
    expect(q.choices).toHaveLength(2);
    const first = await call("select", { choiceRef: q.choices[0].choiceRef });
    expect(first.selectionRef).toBeTruthy();
    expect((await call("select", { choiceRef: q.choices[1].choiceRef })).selectionRef).toBeUndefined();
  }
});
it("uses the shorter calendar window in spring and 48 elapsed hours in fall", () => {
  const at = Date.parse("2026-03-09T03:00:00Z");
  expect(searchBounds(at, 1).from).toBe(Date.parse("2026-03-07T05:00:00Z"));
  const fall = Date.parse("2026-11-02T04:59:59Z");
  expect(searchBounds(fall, 1).from).toBe(fall - 2 * day);
});

it("denies missing or mismatched registrations, origin, session and malformed bodies before effects", async () => {
  const { registry, f } = fixture();
  const request = (originHeader = origin, body = "{}") =>
    new Request(origin + "/api/garmin/workouts/manual/discover", {
      method: "POST",
      headers: { origin: originHeader, authorization: "Bearer fixture", "content-type": "application/json" },
      body,
    });
  for (const action of ["manual", "discover", "select", "pause", "status", "history", "detail"] as const) {
    const res = await routineRoute(action)(request());
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toContain("no-store");
  }
  const flags = registry.flags();
  for (const name of Object.keys(flags))
    expect(
      (await routineRoute("discover", { ...registry, flags: () => ({ ...flags, [name]: false }) })(request()))
        .status,
    ).toBe(404);
  const handle = routineRoute("discover", registry);
  expect((await handle(request("https://other.invalid"))).status).toBe(403);
  expect((await handle(request(origin, '{"intent":"1","intent":"2"}'))).status).toBe(400);
  registry.auth = async () => ({
    verifyIdToken: async () => ({ uid: "other", email: TRAINING_WEB_OWNER_EMAIL, email_verified: true }),
  });
  expect((await handle(request())).status).toBe(403);
  expect(f.rows.size + f.count + f.searches).toBe(0);
});
it("restores only the frozen choices and independently resolves the clicked reference on the server", async () => {
  const { f, c, call } = fixture();
  f.fail = "multi";
  const started = f.time;
  const q = await call("discover", { intent: randomUUID() });
  const searches = f.searches;
  expect(q.choices).toHaveLength(2);
  expect(q.choicesExpireAt).toBe(started + 60_000);
  f.time += 20_000;
  const restored = await call("status", { operationRef: null });
  expect(restored.choices).toEqual(q.choices);
  expect(restored.choicesExpireAt).toBe(q.choicesExpireAt);
  expect((await call("select", { choiceRef: "a".repeat(43) })).selectionRef).toBeUndefined();
  expect((await call("select", { choiceRef: restored.choices[1].choiceRef, activityId: "444" })).selectionRef).toBeUndefined();
  const selected = await call("select", { choiceRef: restored.choices[1].choiceRef });
  expect(selected.selectionRef).toBeTruthy();
  const ledger = await c.store.read();
  expect(ledger.searches[ledger.current!].selection?.selected.activityId).toBe("444");
  expect((await call("select", { choiceRef: restored.choices[0].choiceRef })).selectionRef).toBeUndefined();
  expect([f.searches, f.count, f.creates]).toEqual([searches, 0, 0]);
});

it("refuses expired options and rejects a changed deployment policy", async () => {
  const { f, c, call, boot } = fixture();
  const q = await call("discover", { intent: randomUUID() });
  f.time += 60000;
  expect((await call("select", { choiceRef: q.choices[0].choiceRef })).selectionRef).toBeUndefined();
  expect((await call("status", { operationRef: null })).state).toBe("expired");
  Object.assign(c.policy, { accountLineage: "other" });
  expect(boot).toThrow();
  expect(f.count).toBe(0);
});
it.skipIf(process.env.TW_GARMIN_LOOPBACK_E2E !== "1")(
  "compares server revisions and clears exactly once in the named emulator",
  async () => {
    expect(process.env.FIRESTORE_EMULATOR_HOST).toBe("127.0.0.1:18743");
    let commits = 0,
      mutations = 0,
      drop = "after",
      lateAt = 0;
    const transport: Transport = async (q) => {
      const url = new URL(q.url);
      expect(url.origin).toBe("https://firestore.googleapis.com");
      await q.guard?.();
      const writes = JSON.parse(q.bytes!.toString()).writes as { update: { name: string } }[] | undefined;
      const publishing = writes?.some((w) => w.update.name.includes("/publications/"));
      if (publishing && drop === "late")
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, lateAt - Date.now() + 40)));
      if (publishing && drop === "before") throw Error("Dropped before commit");
      const res = await fetch("http://127.0.0.1:18743" + url.pathname, {
        method: "POST",
        body: q.bytes!.toString(),
        headers: { "content-type": "application/json" },
        redirect: "error",
        signal: q.signal,
      });
      if (!res.ok) throw Error("Emulator " + res.status + " " + url.pathname);
      if (writes) {
        commits++;
        mutations += writes.length;
      }
      if (publishing && drop === "after") {
        drop = "";
        throw Error("Lost after durable commit");
      }
      return Buffer.from(await res.arrayBuffer());
    };
    const open = () => routineFirestore(uid, "demo-training", "r1-fixture", transport);
    const broker = open();
    const { run, c, call, f, server, stop, boot, caller } = fixture(broker, transport);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    try {
      f.fail = "ack";
      f.onToken = async () => {
        const other = boot();
        await expect(other(f.dispatch!, caller, new AbortController().signal)).rejects.toThrow();
      };
      const attempt = await run();
      const result = await call("status", { operationRef: null }),
        selection = attempt.selection;
      expect(drop).toBe("");
      expect(result.state).toBe("completed");
      const prior = commits;
      expect((await call("manual", selection)).workoutId).toBe(result.workoutId);
      expect(commits).toBe(prior);
      expect(f.count).toBe(4);
      const reload = await routineStore(c.policy, open()).read();
      expect(reload.active).toBeNull();
      expect(reload.commands[reload.heads[result.workoutId]].receipt).toBeDefined();
      expect([f.count, f.searches, f.creates]).toEqual([4, 3, 3]);
      const a = reload.commands[reload.heads[result.workoutId]];
      await withdraw(
        c,
        uid,
        {
          workoutId: a.workoutId,
          claim: a.publication!.canonicalKey,
          generation: a.publication!.detailGeneration,
          revision: 1,
        },
        new AbortController().signal,
      );
      expect((await call("detail", { workoutId: a.workoutId })).removed).toBe(true);
      console.info("Named durable replay, counts through withdrawal", {
        commits,
        mutations,
        importSends: f.count,
        discoverySends: f.searches,
        creates: f.creates,
      });
    } finally {
      stop.abort();
    }
    drop = "before";
    const another = "generated2";
    const orphan = fixture(
      routineFirestore(another, "demo-training", "r1-fixture", transport),
      transport,
      another,
    );
    await new Promise<void>((resolve) => orphan.server!.listen(0, "127.0.0.1", resolve));
    try {
      orphan.f.fail = "before";
      const attempt = await orphan.run();
      const state = await routineStore(
        orphan.c.policy,
        routineFirestore(another, "demo-training", "r1-fixture", transport),
      ).read();
      expect(state.active).toBeTruthy();
      expect(state.commands[state.active!].publication).toBeUndefined();
      await orphan.call("manual", attempt.selection);
      expect([orphan.f.count, orphan.f.creates]).toEqual([4, 3]);
    } finally {
      orphan.stop.abort();
    }
    const delayed = "generated3";
    lateAt = Date.now() + 7500;
    drop = "late";
    const late = fixture(
      routineFirestore(delayed, "demo-training", "r1-fixture", transport),
      transport,
      delayed,
      lateAt,
    );
    await new Promise<void>((resolve) => late.server!.listen(0, "127.0.0.1", resolve));
    try {
      late.f.fail = "lateCommit";
      await late.run();
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, lateAt - Date.now() + 400)));
      const state = await late.base.store.read();
      const key = state.active!,
        attempt = state.commands[key];
      expect(Date.parse(attempt.revision!)).toBeGreaterThanOrEqual(lateAt);
      expect(attempt.receipt).toBeUndefined();
      const time = Date.now();
      const evidence = seal(
        "isolate",
        {
          basis: isolationBasis(state, key),
          stoppedAt: time - 2,
          sealedAt: time - 1,
          expires: time + 10000,
          stopDigest: digest("stopped"),
          orphanInventory: digest("sealed-generations"),
        },
        late.pairs.recovery.privateKey,
      );
      const approval = seal(
        "apply-isolation",
        { evidence: digest(evidence), expires: time + 8000 },
        late.pairs.root.privateKey,
      );
      await isolateAttempt(
        late.base,
        key,
        late.keys,
        late.deployment,
        evidence,
        approval,
        new AbortController().signal,
      );
      await late.advance();
      const next = await late.c.store.read();
      expect(next.fence).toBeGreaterThan(state.fence);
      expect(next.days[attempt.ticket.dayKey]).toBe(1);
      expect((await late.call("detail", { workoutId: attempt.workoutId })).removed).toBe(true);
      expect(late.f.count).toBe(4);
    } finally {
      late.stop.abort();
    }
    // Two transactions attempt write skew. Each changes a row that the
    // other read but did not write. Both committing would violate isolation.
    const paths = ["a", "b"].map((id) => ownerRoot(uid) + "/intents/" + id);
    const race = (idx: number) =>
      open().transact(true, async (tx) => {
        const observed = await tx.get(paths);
        if (observed.size) throw Error("Changed read");
        // Stagger lock upgrades so the emulator can abort one contender
        // before both identical lock deadlines expire. Never retry either.
        if (idx) await new Promise((resolve) => setTimeout(resolve, 1000));
        await tx.commitOnce([{ path: paths[idx], value: JSON.stringify({ v: 1, data: "generated" }) }], () => {});
      });
    const outcomes = await Promise.allSettled([race(0), race(1)]);
    expect(outcomes.filter((o) => o.status === "fulfilled").length).toBe(1);
    const after = await open().transact(false, (tx) => tx.get(paths));
    expect(after.size).toBe(outcomes.filter((o) => o.status === "fulfilled").length);
    console.info("Independent read/write contenders committed", after.size);
  },
  45000,
);

async function assertConsumers(ids:string[],rows:ReturnType<typeof effectiveRunHistory>,
  post:(path:"detail",input:object)=>Promise<{rows:import("@/utils/effectiveRunHistory").RunWire[]}>,
  workouts:ReturnType<typeof includeMileage>,owner:string,start:number,now:number,signal:AbortSignal,timer:number) {

    expect(rows.map(r=>r.workoutId)).toEqual([...ids].reverse());
    for (const id of ids) {
      const wire=(await post("detail",{workoutId:id})).rows[0];
      expect(qualifyRun(wire)).toMatchObject({ distanceMiles:wire.distanceMeters/1609.344,avgPaceSecPerMile:timer,elapsedSeconds:600 });
    }
    expect(summarizeWeekActivity(rows,new Date(start-2*day),new Date(now)).runMiles).toBe(2);
    expect(totalShoeMileage({id:"s",name:"",brand:"",model:"",addedAt:"",isRetired:false,startMileageOffset:0},
      rows,Object.fromEntries(ids.map(id=>[id,"s"])))).toBe(2);
    const plan={ id:"p", name:"Plan", planType:"running" as const, startDate:"2026-03-02", isActive:true,
      status:"active" as const, createdAt:"2026-03-02",updatedAt:"2026-03-02",
      weeks:[{weekNumber:1,entries:ids.map((_,i)=>({id:String(i),weekIndex:0,dayOfWeek:i,weekday:i+1,distanceMiles:1,runType:"outdoor" as const}))}] };
    expect(matchPlanToActual(plan,rows).size).toBe(2);

    expect(deriveTrainingWeek({plans:[],workouts,overrides:{},now:new Date(start),timeZone:"America/New_York"}).data.totals)
      .toMatchObject({miles:2,runs:2});
    for (const row of rows) {
      const watch=await readTraining265Summary({readPlans:async()=>[{id:"p",data:plan}],
        readMatchingInputs:async()=>({workouts,overrides:{}}),readRaces:async()=>[]},owner,row.startDate,signal);
      expect(watch.today?.[0].status).toBe("completed");
    }
}

it("qualifies two private days in a cold Node process and checks the same consumer projections", async () => {
  const j = fixture(undefined,undefined,uid,undefined,undefined,true);
  const { f, c, keys, objects, deployment, call } = j;
  f.start = Date.parse("2026-03-02T16:00:00Z");
  f.time = f.start + 3600000;
  const ids: string[] = [];
  for (let i=0;i<2;i++) {
    if (i) {
      f.start+=day;
      f.time+=day;
      f.id="456";
    }
    const {result}=await j.run();
    expect(result.state).toBe("completed");
    ids.push(result.workoutId);
  }
  const page=await call("history",{version:null,offset:0,from:0,through:f.time});
  const scoped=await mileageScope(j.registry)(uid,0,f.time,j.stop.signal);
  await scoped.verify();
  await assertConsumers(ids,effectiveRunHistory([],page.rows.map(qualifyRun),{}),call,includeMileage([],scoped.rows,500),
    uid,f.start,f.time,j.stop.signal,540);
  // Transfer only durable row bytes, public verification material and
  // generation-pinned object data. No process-local qualification cache.
  const snapshot={
    rows:[...f.rows],objects:[...objects].map(([name,obj])=>[name,{meta:obj.meta,bytes:obj.bytes.toString("base64")}]),
    policy:c.policy,now:f.time,deployment,
    keys:Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,v.export({type:"spki",format:"pem"})])),
  };
  const cold=spawnSync(process.execPath,["--experimental-transform-types","--import","./tools/garmin-hosted/bootstrap.mjs",
    "./src/lib/garmin/__tests__/ownerColdStatus.mts"],{input:JSON.stringify(snapshot),encoding:"utf8",timeout:15000});
  expect(cold.status,cold.stderr).toBe(0);
  expect(JSON.parse(cold.stdout)).toMatchObject({state:"completed",workoutId:ids[1]});
  expect([f.count,f.searches,f.creates]).toEqual([8,6,6]);
});

describe.skipIf(process.env.D19_EMULATOR !== "isolated")("D19 owner Sync Now", () => {
  let env: Awaited<ReturnType<typeof ownerEmulator>>;
  beforeAll(async () => { env = await ownerEmulator(); });
  afterAll(async () => { await env?.db.terminate(); await env?.rpc.close(); });
  async function journey(owner: string) {
    const clock = { shift: Date.parse("2026-03-02T17:00:00Z") - Math.floor(Date.now()/1000)*1000, rollover: Infinity };
    const now = () => Date.now() + clock.shift + (Date.now() >= clock.rollover ? day : 0);
    const { send, faults } = emulatorPort(env,clock);
    const broker = () => routineFirestore(owner,"demo-training","r1-fixture",send);
    const fx = fixture(broker(),undefined,owner,undefined,now);
    expect((await fx.c.store.read()).version).toBe(0);
    const { f, base, keys, pairs, authority, input, reader, discover } = fx;
    const state = { active: true, admission: true, verified: true, exclusive: true };
    const open = () => ownerWorkoutInventory(env.db,{ project: env.project, ownerID: owner,
      epoch: base.policy.epoch, policyRevision: 1, now, current: () => state.active,
      exclusiveThrough: () => state.exclusive ? base.policy.endsAt : 0 });
    const inventory = open();
    await inventory.initialize({ expectedParents: 0, complete: true, authorized: () => true });
    function boot() {
      const inventory = open();
      const c = { ...base, store: routineStore(base.policy,broker()), enabled: () => state.active };
      const binding: Parameters<typeof withOwnerSync>[0] = {
        context: c, kind: "owner-sync/v1", inventory, origin, authority, releaseHash: c.policy.deploymentHash,
        auth: async () => ({ verifyIdToken: async () => ({ uid: owner,email: TRAINING_WEB_OWNER_EMAIL,email_verified: state.verified }) }),
        current: () => state.active, flags: () => ({...fx.registry.flags(),GARMIN_R1_DISPATCH: state.admission}),
        subscribe: notify => { notify(); return () => {}; }, reader, discover, selection: pairs.selection.privateKey,
        witness: createReceiptIssuer(c,reader,pairs.witness.privateKey,keys.witness),
        coverage: pairs.coverage.privateKey, dispatchKey: pairs.dispatch.privateKey,
        grants: async (selectionHash,pin) => ({
          outdoor: seal("outdoor",{selectionHash,affirmative:true as const,deadline:pin.deadline},pairs.outdoor.privateKey),
          budget: seal("budget",{pinHash:digest(pin),requests:4 as const,bytes:8388608 as const,deadline:pin.deadline},pairs.budget.privateKey),
        }),
        async invoke(command,signal) {
          // Read-only requests must not try to boot a worker with admission closed.
          const member = routineMembership(c,inventory,keys,pairs.coverage.privateKey);
          const worker = registerRoutineWorker({ ...input, context: c, kind: "owner-sync/v1", firestore: send,
            releaseHash: c.policy.deploymentHash, current: () => state.active && state.admission,
            reserved: member.reserved, cover: member.exact }, fx.stop.signal);
          const invoke = routineClient({ context: c, ...authority }, async () => "generated", req => worker.handle(req));
          f.dispatch = command;
          try { await invoke(command,signal); } catch (e) { f.error = e; throw e; }
        },
      };
      let selection: object | undefined;
      const routes = new Map(Object.entries({ "": submit, discover: discoverRoute, select, status, history, detail, pause }));
      function request(path: string, body: object, from = origin) {
        return new Request(origin + "/api/garmin/workouts/manual" + (path ? "/"+path : ""),{
          method:"POST",headers:{origin:from,"content-type":"application/json",authorization:"Bearer generated"},body:JSON.stringify(body),
        });
      }
      async function post(path: string, body: object) {
        if (!path) selection = body;
        const response = await withOwnerSync(binding,() => routes.get(path)!(request(path,body)));
        return response.json();
      }
      return { post, request, binding, sync: (choice?:string) => syncNow(post,choice),
        check: () => post("status",{operationRef:null}), replay: () => post("",selection!),
        page: () => post("history",{version:null,offset:0,from:0,through:now()}),
        async mileage() {
          const scoped = await withOwnerSync(binding,() => registeredMileage(owner,0,now(),fx.stop.signal));
          await scoped!.verify();
          return includeMileage([],scoped!.rows,500);
        },
      };
    }
    const native = inventory.native("owner@example.invalid",async () => ({ ...inventory.session,
      email:"owner@example.invalid", emailVerified:state.verified }));
    return { ...fx, boot, inventory, native, faults, state, now, clock, owner };
  }

  it("rejects absent, contradictory, unauthorized and revoked registrations without effects", async () => {
    const { boot, f, faults, inventory, state } = await journey("denied19");
    const { request, binding, post } = boot(), intent = {intent:randomUUID()};
    expect((await discoverRoute(request("discover",intent))).status).toBe(404);
    expect((await withOwnerSync(binding,() => discoverRoute(request("discover",intent,"https://other.invalid")))).status).toBe(403);
    expect((await withOwnerSync(binding,() => withOwnerSync(binding,() => discoverRoute(request("discover",intent))))).status).toBe(404);
    state.verified=false;
    expect((await post("discover",intent)).state).toBe("denied");
    state.verified=true;
    state.active=false;
    expect((await post("discover",intent)).state).toBe("disabled");
    state.active=true;
    binding.releaseHash = "0".repeat(64);
    expect((await post("discover",intent)).state).toBe("disabled");
    expect([f.searches,f.count,faults.commits,(await inventory.view()).version]).toEqual([0,0,0,1]);
  },20000);

  it("requires explicit choice, joins tabs, survives restart and counts two days exactly once before a late duplicate", async () => {
    const j = await journey("twoDays19");
    const { f, boot, inventory, native, c, owner, state, clock } = j;
    const ids: string[] = [];
    for (let i=0; i<2; i++) {
      const a=boot(), b=boot();
      f.fail="multi";
      const found = await a.sync();
      expect(found.state, JSON.stringify([f.searches,j.faults.commits,await a.check()])).toBe("choose");
      expect(found.choices).toHaveLength(2);
      expect(f.count).toBe(4*i);
      const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
      let acquiring = false;
      f.onToken = async () => {
        acquiring = true;
        started.resolve();
        await resume.promise;
        acquiring = false;
      };
      // Each browser enters its own server request scope. Never nest the
      // second registration in the first tab's authenticated token callback.
      const first = a.sync(found.choices![0].choiceRef);
      try {
        await Promise.race([started.promise,first.then(() => { throw f.error ?? Error("No acquisition"); })]);
        const active = await c.store.read();
        if (!("operationRef" in found) || typeof found.operationRef !== "string") throw Error("Missing search");
        const ref = active.searches[found.operationRef].selection!.ref;
        expect(active.active).toBeTruthy();
        expect(acquiring).toBe(true);
        const before = [f.count, j.faults.commits];
        expect(await b.post("",{selectionRef:ref})).toMatchObject({state:"pending"});
        expect(acquiring).toBe(true);
        expect([f.count, j.faults.commits]).toEqual(before);
        console.info("Owner day", i+1, "choice submitted, worker acquiring, sibling pending, duplicate writes 0");
      } finally { resume.resolve(); }
      const result = await first;
      if (f.error) throw f.error;
      expect(result.state).toBe("completed");
      ids.push(result.workoutId!);
      console.info("Owner day", i+1, "completed, sends", f.count, "creates", f.creates);
      const commits=j.faults.commits;
      expect(await a.replay()).toMatchObject({state:"completed",workoutId:ids[i]});
      state.admission=false;
      expect(await boot().check()).toMatchObject({state:"completed",workoutId:ids[i]});
      expect((await boot().page()).rows).toHaveLength(i+1);
      expect(j.faults.commits).toBe(commits);
      console.info("Owner day", i+1, "replay and closed-admission reads verified, additional commits 0");
      state.admission=true;
      if (!i) {
        await new Promise(resolve => setTimeout(resolve,5));
        clock.rollover=Date.now();
        f.start+=day;
        f.id="456";
      }
    }
    expect(new Set(ids).size).toBe(2);
    const ledger=await c.store.read();
    expect(Object.values(ledger.epochs)).toEqual([{imports:2,requests:8,bytes:16777216}]);
    expect(Object.values(ledger.days)).toEqual([1,1]);
    expect([f.count,f.creates,f.searches]).toEqual([8,6,6]);
    expect(Object.keys(ledger.claims)).toHaveLength(2);
    expect(Object.values(ledger.commands).filter(a=>a.receipt && a.publication)).toHaveLength(2);
    console.info("Owner totals", { debits: Object.values(ledger.days), sends: f.count, discovery: f.searches,
      creates: f.creates, distinct: new Set(ids).size });
    const client=boot();
    const page=await client.page();
    await assertConsumers(ids,effectiveRunHistory([],page.rows.map(qualifyRun),{}),client.post,await client.mileage(),
      owner,f.start,j.now(),j.stop.signal,540);
    // Separate cold-read regression against these exact databases. Only
    // synthetic boundary inputs travel by pipe, never the ledger or result IDs.
    const prior = await inventory.view();
    const cold = spawnSync(process.execPath,["--experimental-transform-types","--import",
      "./tools/garmin-hosted/bootstrap.mjs","./src/lib/garmin/__tests__/ownerColdStatus.mts"],{
      input: JSON.stringify({
        policy:c.policy, now:j.now(), clock, deployment:j.deployment,
        keys:Object.fromEntries(Object.entries(j.keys).map(([k,v])=>[k,v.export({type:"spki",format:"pem"})])),
        coverage:j.pairs.coverage.privateKey.export({type:"pkcs8",format:"der"}).toString("base64"),
        objects:[...j.objects].map(([name,obj])=>[name,{meta:obj.meta,bytes:obj.bytes.toString("base64")}]),
      }),
      encoding:"utf8",timeout:15000,
    });
    expect(cold.status,cold.stderr).toBe(0);
    expect(cold.pid).not.toBe(process.pid);
    expect(JSON.parse(cold.stdout)).toEqual({status:"completed",latest:digest(ids[1]),
      ids:digest([...ids].reverse()),miles:2,pace:[540,540],commits:0});
    expect(digest(await c.store.read())).toBe(digest(ledger));
    expect(digest(await inventory.view())).toBe(digest(prior));
    expect([f.count,f.creates,f.searches]).toEqual([8,6,6]);
    console.info("Owner cold process verified both IDs, 2 miles, 540 seconds per mile, unchanged stores");
    const late=ownerOperation(owner,randomUUID().toUpperCase(),f.start+599999);
    expect(await native.submit(null,late)).toMatchObject({receipt:{outcome:{heldForReview:{}}}});
    const lift=ownerOperation(owner,randomUUID().toUpperCase(),f.start+600000,true);
    expect(await native.submit(null,lift)).toMatchObject({receipt:{outcome:{accepted:{}}}});
    expect(await boot().check()).toMatchObject({state:"review",reviews:1});
    expect((await boot().page()).rows).toHaveLength(2);
    expect((await inventory.view()).rows.map(r=>r.kind)).toEqual(["publication","publication","native"]);
    const user=env.db.doc("users/"+owner);
    expect((await user.collection("healthWorkouts").get()).docs.map(d=>d.id)).toEqual([lift.workoutID]);
    expect((await user.collection("ownerWorkoutReceipts").get()).size).toBe(2);
    console.info("Owner late duplicate held, adjacent strength accepted, receipts 2, publications 2");
  },60000);

  it.each(["/publications/","/completions/"])("recovers a lost %s acknowledgement by status only",async drop=>{
    const j=await journey(drop.includes("publications")?"journal19":"settled19");
    j.faults.drop=drop;
    const a=j.boot();
    await a.sync();
    expect(j.faults.drop).toBe("");
    expect(await j.boot().check()).toMatchObject({state:"completed"});
    expect((await a.replay()).state).toBe("completed");
    expect([j.f.count,j.f.creates]).toEqual([4,3]);
    expect((await j.inventory.view()).rows.map(r=>r.kind)).toEqual(["publication"]);
  },30000);

  it.each(["pause","429","create","session"])("holds %s without orphan visibility or retry",async fault=>{
    const j=await journey("hold19"+fault);
    j.f.fail=fault;
    if (fault==="session") j.f.onToken=async()=>{ j.state.active=false; };
    const a=j.boot();
    expect((await a.sync()).state).not.toBe("completed");
    j.state.active=true;
    const count=j.f.count;
    expect(count).toBe(fault==="create"?4:1);
    expect((await j.boot().check()).state).not.toBe("completed");
    await a.replay();
    expect(j.f.count).toBe(count);
    expect((await j.inventory.view()).rows.map(r=>r.kind)).toEqual(["reservation"]);
    expect((await j.boot().page()).rows).toEqual([]);
  },30000);
});

function syntheticOriginal(start:number,bytes:Uint8Array,observation:Observation, fault:string) {
  const startTime=(start-Date.UTC(1989,11,31))/1000;
  const archiveSha256=createHash("sha256").update(bytes).digest("hex");
  // Simulate only the private SDK's scaled field projection. No verdict or normalized rows.
  return assessProjection({
    reportedSessions:1,manual:false,
    sessions:[{sport:1,subSport:fault==="treadmill"?1:0,startTime,avgHeartRate:145,avgCadenceRpm:85,
      elapsedSeconds:600,timerSeconds:540,distanceM:1609.344}],
    events:[],laps:[],records:Array.from({length:21},(_,ordinal)=>({
      ordinal,timestamp:startTime+ordinal*30,
      positionLat:10000+(fault==="stationary"?0:ordinal*8634),positionLong:10000,heartRate:145,altitudeM:10,
    })),
  },false,observation,{archiveSha256,archiveBytes:bytes.length,fitSha256:digest("generated"),
    compressedBytes:256,uncompressedBytes:256,fitProfileVersion:21184,protocolVersion:16,
    counts:{definitions:4,messages:23,fieldValues:88,records:21,events:0,laps:0,sessions:1}});
}

describe.skipIf(process.env.D19_EMULATOR !== "isolated")("D20 isolated Firestore production composition",()=>{
  let env: Awaited<ReturnType<typeof ownerEmulator>>;
  beforeAll(async()=>{ env=await ownerEmulator(); });
  afterAll(async()=>{ await env?.db.terminate(); await env?.rpc.close(); });

  const google=generateKeyPairSync("rsa",{modulusLength:2048});
  async function connect(owner:string, seedHistory: boolean | "overlapping" = false) {
    const clock={shift:Date.parse("2026-03-02T17:00:00Z")-Math.floor(Date.now()/1000)*1000,rollover:Infinity};
    const real=Date.now;
    const now=()=>real()+clock.shift+(real()>=clock.rollover?day:0);
    const {send,faults}=emulatorPort(env,clock,true);
    // Borrow only the provider, generated normalized projection and object
    // doubles. D20 has its own keys, signed release, store and listener.
    const fx=fixture(routineFirestore(owner,"demo-training","r1-fixture",async()=>{throw Error("wrong broker");}),
      undefined,owner,undefined,now);
    const {f,input,discover,stop}=fx;
    const {writer,state,pins,ports,release,pairs,keys,policy}=syntheticRelease(owner,now,send,fx.base.policy.accountDigest);
    const authority=verifyOwnerRelease(pins,ports), c=authority.context;
    const shared=sharedDouble(env);
    const expectedParents=seedHistory==="overlapping"?2:seedHistory?1:0;
    for (let i=0;i<expectedParents;i++) {
      const old=ownerOperation(owner,randomUUID().toUpperCase(),f.start-2*day+i*1000);
      const parent=env.db.doc("users/"+owner+"/healthWorkouts/"+old.workoutID);
      const data: Record<string,unknown> = {...decodeOwnerSummary(Buffer.from(old.payload,"base64"),old).parent,
        syncedAt:new Date(f.start-day),hasRoute:true};
      if(i===1){
        data.durationSeconds=600;
        data.endDate=new Date(f.start-2*day+1000+599500);
        delete data.distanceMiles;
        delete data.distanceMeters;
      }
      await parent.create(data);
      await parent.collection("route").doc("000").create({index:0});
    }
    const seed={complete:true as const,expectedParents,authorized:()=>true};
    await expect(productionOwnerInventory(shared,authority).initialize(seed)).rejects.toThrow();
    const preview=await productionOwnerInventory(shared,authority).preview();
    expect(preview).toEqual({expectedParents,expectedOverrides:0,
      inventoryHash:seedHistory?expect.stringMatching(/^[a-f0-9]{64}$/):digest([]),conflicts:0});
    const approval=seal("r1-owner-initialize/v1",{ownerUid:owner,releaseHash:pins.releaseHash,generation:1,
      expectedParents,expectedOverrides:0,inventoryHash:preview.inventoryHash,expiresMs:now()+10000},pairs.root.privateKey);
    await productionOwnerInventory(shared,authority,approval).initialize(seed);
    const inventory=productionOwnerInventory(shared,authority);
    const member=routineMembership(c,inventory,keys,pairs.coverage.privateKey);
    const {reader}=routineObjects(policy,input.readObject,input.createObject);
    function idToken() {
      const part=(x:object)=>Buffer.from(JSON.stringify(x)).toString("base64url");
      const iat=Math.floor(now()/1000);
      const text=part({kid:"generated",alg:"RS256",typ:"JWT"})+"."+part({iss:release.issuer,
        sub:release.subject,aud:release.audience,email:release.invokerPrincipal,email_verified:true,iat,exp:iat+300});
      return text+"."+sign("RSA-SHA256",Buffer.from(text),google.privateKey).toString("base64url");
    }
    const worker={
      ...ports,kind:"production-owner-worker/v1" as const,pins,provider:input.provider,
      catalog:input.catalog,readObject:input.readObject,createObject:input.createObject,
      current:()=>state.active && state.admit,cover:member.exact,reservation:member.attestReservation,
      outdoor:(data:OutdoorRequest, signal:AbortSignal)=>issueOutdoor(c,keys,pairs.outdoor.privateKey,data,signal),
      async googleKeys(url:RequestInfo | URL){
        expect(String(url)).toBe("https://www.googleapis.com/oauth2/v3/certs");
        return Response.json({keys:[{...google.publicKey.export({format:"jwk"}),kid:"generated",alg:"RS256",use:"sig"}]});
      },
    };
    let last:Request | undefined;
    const dispatch=vi.fn(async(request:Request)=>{
      expect(request.headers.get("x-serverless-authorization")).toBe(request.headers.get("authorization"));
      last=request.clone();
      const runtime=await registerProductionWorker(worker,stop.signal);
      const invalid=request.clone();
      invalid.headers.set("authorization","Bearer unauthorized");
      expect((await runtime.handle(invalid)).status).toBe(404);
      expect(f.count%4).toBe(0);
      return runtime.handle(request);
    });
    const web:ProductionOwnerWeb={
      ...ports,kind:"production-owner-web/v1",shared,
      watch:{projectId:release.project,databaseId:policy.database,doc:vi.fn()} as never,
      observedWeb:()=>({origin:ownerOrigin,project:"prj_4SL79DFdWu56fzRrLSzxCQeA8fRd",environment:"production",sha:pins.webSha}),
      flags:()=>({...fx.registry.flags(),GARMIN_R1_DISPATCH:state.admit}),
      auth:async()=>({verifyIdToken:async()=>({uid:owner,email:TRAINING_WEB_OWNER_EMAIL,email_verified:state.verified})}),
      selection:pairs.selection.privateKey,dispatchKey:pairs.dispatch.privateKey,coverage:pairs.coverage.privateKey,
      discovery:discover.credential,providerTransport:discover.sendOnce,objectRead:input.readObject,
      identityToken:async audience=>{expect(audience).toBe(release.audience);return idToken();},sendOnce:dispatch,
      witness:createReceiptIssuer(c,reader,pairs.witness.privateKey,keys.witness),
      grants:ownerGrantIssuer(authority,pairs.budget.privateKey,()=>state.admit),
    };
    const routes=new Map(Object.entries({"":submit,discover:discoverRoute,select,status,history,detail,pause,native:nativeRoute}));
    const scope=<T,>(run:()=>T)=>withProductionOwner(pins,async()=>web,run);
    const post=async(path:string,body:object,host=false)=>{
      const mobile=path==="native";
      const route=mobile?"/api/workouts/native":"/api/garmin/workouts/manual"+(path?"/"+path:"");
      const req=new Request(ownerOrigin+route,{method:"POST",body:JSON.stringify(body),headers:{
        ...(!mobile?{origin:ownerOrigin}:{}),"content-type":"application/json",authorization:"Bearer synthetic"}});
      return (await (host?routes.get(path)!(req):scope(()=>routes.get(path)!(req)))).json();
    };
    return {writer,state,web,worker,now,clock,f,c,faults,pins,pairs,ports,keys,inventory,objects:fx.objects,dispatch,scope,post,stop,
      sync:(choice?:string)=>syncNow(post,choice),status:()=>post("status",{operationRef:null}),
      async replay(){
        const runtime=await registerProductionWorker(worker,stop.signal);
        expect((await runtime.handle(last!.clone())).status).toBe(404);
      },
      simulateDecoder(sdkModule=sdk, decoderModule=decoder){
        vi.spyOn(sdkModule,"qualifyOwnerSdk").mockResolvedValue(undefined);
        return vi.spyOn(decoderModule,"decodeOwnerOriginal").mockImplementation(async (bytes,_cutoff,signal,observation)=>{
          signal.throwIfAborted();
          if (f.fail==="during-decode") state.active=false;
          return syntheticOriginal(f.start,bytes,observation,f.fail);
        });
      }
    };
  }

  it("D26 closed pulse checks two snapshots and updates only the lease head", async () => {
    const j = await connect("pulse26", "overlapping");
    j.state.admit = false;
    const page = j.web.shared.doc("users/pulse26/ownerWorkoutInventory/00");
    const before = await page.get();
    const transactions = vi.spyOn(j.web.shared, "runTransaction");
    const auth = vi.fn(async () => j.state.verified);
    const member = routineMembership(j.c, j.inventory, j.keys, j.pairs.coverage.privateKey);
    const reader = freshness(j.c, notify => { notify(); return () => {}; }, auth, j.stop.signal,
      async () => false, member.pulse).body!.getReader();
    try {
      const frame = JSON.parse(new TextDecoder().decode((await reader.read()).value));
      expect(frame).toMatchObject({ version: 0, shared: 1 });
      expect(frame.until).toBeGreaterThan(j.now());
      expect(transactions).toHaveBeenCalledTimes(2);
      expect(auth).toHaveBeenCalledTimes(2);
      expect((await page.get()).updateTime).toEqual(before.updateTime);
      expect(await j.inventory.view()).toMatchObject({ lease: frame.until, history: 1, version: 1 });
      expect([j.f.searches, j.f.count, j.faults.commits]).toEqual([0, 0, 0]);
    } finally { await reader.cancel(); j.stop.abort(); vi.restoreAllMocks(); }
  }, 15000);

  it("D26 pauses a pristine ledger and renews closed across a signed Web change without reseeding", async () => {
    const owner = "renew26", j = await connect(owner, "overlapping");
    j.state.admit = false;
    try {
      const prior = j.c.policy;
      expect((await j.c.store.read()).controlRevisions).toBeUndefined();
      const rows = (await j.inventory.view()).rows;
      expect(await j.post("pause", { fence: 0 })).toEqual({ state: "paused", fence: 1 });
      const paused = await j.c.store.read();
      expect(paused).toMatchObject({ paused: true, fence: 1, version: 0, days: {}, epochs: {} });
      expect(paused.controlRevisions).toBeDefined();
      const opensAt = prior.endsAt, endsAt = opensAt + 7 * day;
      const policy = { ...prior, epoch: "renewed26", opensAt, endsAt, grantExpiry: endsAt };
      const base = { ...j.pins, generation: 2, webSha: "c".repeat(40) };
      const release = { ...j.ports.identify(), policyRoot: policyRoot(policy), validFromMs: opensAt,
        expiresMs: endsAt, configHash: ownerConfigHash(base) };
      policy.deploymentHash = digest(release);
      const pins = Object.freeze({ ...base, releaseHash: policy.deploymentHash });
      const root = j.pairs.root.privateKey;
      const next = verifyOwnerRelease(pins, { ...j.ports, policy, now: () => opensAt + 1,
        identify: () => release, deployment: seal("deployment", release, root),
        writers: () => seal("r1-owner-writers/v1", { ...j.ports.writers().payload, issuedMs: opensAt,
          exclusiveThrough: opensAt + 30000, generation: 2, releaseHash: pins.releaseHash }, j.writer.privateKey) });
      const permit = seal("rearm", { previous: digest(prior), next: digest(policy), fence: paused.fence,
        version: paused.version, validFrom: opensAt, expires: opensAt + 30000 }, j.pairs.recovery.privateKey);
      const head = (await j.web.shared.doc("users/" + owner + "/ownerWorkoutControl/current").get()).get("checksum");
      const handoff = seal("r1-owner-handoff/v1", { previous: digest(prior), next: digest(policy),
        approval: digest(permit), head, expires: opensAt + 60000 }, root);
      const advance = (sha: string) => transitionOwner("begin", j.web.shared, j.ports.firestore, next,
        prior, j.ports.deployment, permit, handoff, j.stop.signal, sha);
      await expect(advance("d".repeat(40))).rejects.toThrow();
      expect(j.faults.commits).toBe(1);
      await expect(advance(j.pins.webSha)).resolves.toBe(2);
      expect(await next.context.store.read()).toMatchObject({ fence: 2, version: 1, days: {}, epochs: {}, active: null });
      expect(await productionOwnerInventory(j.web.shared, next).view()).toMatchObject({ rows, history: 2 });
      expect([j.f.searches, j.f.count, j.faults.commits]).toEqual([0, 0, 2]);
    } finally { j.stop.abort(); }
  }, 15000);

  it("retains signed historical overlaps and blocks a reservation or edit that adds overlap",async()=>{
    const j=await connect("legacyOverlap25c","overlapping");
    try {
      const before=await j.inventory.view();
      const [first,second]=[...before.rows].sort((a,b)=>a.startMs-b.startMs);
      expect(before.conflicts).toEqual([]);
      expect(second.endMs).toBe(second.startMs+600000);
      const reservation={workoutID:randomUUID(),activity:"running",startMs:first.startMs+1,
        endMs:second.endMs,key:digest("overlap reservation"),binding:digest("overlap binding")};
      await expect(j.inventory.reserve(reservation,()=>true)).rejects.toThrow();
      await expect(j.web.shared.runTransaction(async tx=>{
        (await j.inventory.edit(tx,first.workoutID,()=>true)).override(601);
      })).rejects.toThrow();
      expect((await j.inventory.view()).rows).toEqual(before.rows);
      j.simulateDecoder();
      const done=await j.sync();
      expect(done.state).toBe("completed");
      expect((await j.inventory.view()).rows).toEqual(expect.arrayContaining(before.rows));
      expect((await j.inventory.view()).rows.map(row=>row.kind)).toEqual(["native","native","publication"]);
      expect(j.f.count).toBe(4);
    } finally { j.stop.abort();vi.restoreAllMocks(); }
  },30000);

  it.each(["wrong","timeout","budget"] as const)("D21 blocks %s at the issuer and keeps the unresolved reservation",async fault=>{
    const j=await connect("issuer21"+fault);
    try {
      const host=await hostHarness(j);
      host.bad[fault]=true;
      const post=(path:string,body:object)=>j.post(path,body,true);
      await syncNow(post);
      await post("status",{operationRef:null});
      await syncNow(post);
      expect(host.dispatch).not.toHaveBeenCalled();
      expect([j.f.searches,j.f.count,j.f.creates]).toEqual([3,0,0]);
      expect((await j.inventory.view()).rows.map(r=>r.kind)).toEqual(["reservation"]);
      expect(Object.values((await j.c.store.read()).days)).toEqual([1]);
      expect(host.methods.filter(m=>m==="grants")).toHaveLength(1);
    } finally { j.stop.abort();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks(); }
  },20000);

  it("D21 boots both hosts and authenticated issuer roles for two days and all seven consumers",async()=>{
    const real=Date.now;
    const owner="integration21",j=await connect(owner);
    const {f,c,state,clock}=j;
    const post=(path:string,body:object)=>j.post(path,body,true);
    const sync=(choice?:string)=>syncNow(post,choice);
    const decode=j.simulateDecoder(),ids:string[]=[];
    try {
      const host=await hostHarness(j);
      state.admit=false;
      const runtime=await host.boot();
      expect(host.methods).toEqual([]);
      expect([...new Set(host.secretNames)].sort()).toEqual(["r1-owner-pins","r1-owner-release","r1-owner-status"]);
      state.admit=true;
      for(const k of ["artifact","rules","iam"] as const) {
        host.bad[k]=true;
        expect((await sync()).state).toBe("disabled");
        host.bad[k]=false;
      }
      expect([f.count,f.searches,f.creates]).toEqual([0,0,0]);
      expect((await post("native",{})).kind).toBe("unknown");
      state.verified=false;
      expect((await sync()).state).toBe("denied");
      state.verified=true;
      state.guarded=false;
      expect((await sync()).state).toBe("disabled");
      state.guarded=true;
      expect([f.searches,f.count]).toEqual([0,0]);
      for(let i=0;i<2;i++){
        f.fail="multi";
        const choice=await sync();
        expect(choice.state).toBe("choose");
        const start=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
        f.onToken=async()=>{start.resolve();await resume.promise;};
        const result=sync(choice.choices![0].choiceRef);
        try {
          await Promise.race([start.promise,result.then(r=>{throw Error("No token "+r.state);})]);
          const ledger=await c.store.read();
          const selectionRef=ledger.searches[ledger.current!].selection!.ref;
          expect((await post("",{selectionRef})).state).toBe("pending");
          expect((await j.inventory.view()).rows.at(-1)?.kind).toBe("reservation");
        } finally { resume.resolve(); }
        const done=await result;
        expect(done.state).toBe("completed");
        ids.push(done.workoutId!);

        state.admit=false;
        expect(await post("status",{operationRef:null})).toMatchObject({state:"completed",workoutId:ids[i]});
        state.admit=true;
        expect((await sync()).state).toBe("completed");
        expect([f.searches,f.count,f.creates]).toEqual([3*(i+1),4*(i+1),3*(i+1)]);
        if (!i) {
          await new Promise(resolve=>setTimeout(resolve,10));
          clock.rollover=real(); host.rotate(); f.start+=day; f.time=j.now(); f.id="456";
        }
      }
      expect(host.dispatch).toHaveBeenCalledTimes(2);
      const attempts=Object.values((await c.store.read()).commands);
      const [one,two]=attempts;
      expect(verifyDecision(c,one,j.keys,one.decision!).state).toBe("eligible");
      expect(()=>verifyDecision(c,two,j.keys,one.decision!)).toThrow();
      expect(()=>verifyDecision(c,one,j.keys,{...one.decision!,payload:{...one.decision!.payload,
        release:digest("other")}})).toThrow();
      expect(()=>verifyDecision(c,{...one,acquired:digest("altered")},j.keys,one.decision!)).toThrow();
      expect(()=>verifyDecision(c,one,j.keys,one.dispatched as never)).toThrow();
      for (const a of attempts) {
        expect(a.dispatched?.payload.v).toBe("r1-acquire-2");
        expect(a.dispatched?.payload).not.toHaveProperty("outdoorGrantHash");
        expect(a.publication?.outdoor).toEqual(a.decision);
      }
      expect(decode).toHaveBeenCalledTimes(4);
      const ledger=await c.store.read();
      expect(Object.values(ledger.days)).toEqual([1,1]);
      expect(Object.values(ledger.epochs)).toEqual([{imports:2,requests:8,bytes:16777216}]);
      expect(Object.values(ledger.commands).filter(a=>a.receipt && a.publication)).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
      const page=await post("history",{version:null,offset:0,from:0,through:j.now()});
      const mileage=await registeredMileage(owner,0,j.now(),j.stop.signal);
      await mileage!.verify();
      await assertConsumers(ids,effectiveRunHistory([],page.rows.map(qualifyRun),{}),post,
        includeMileage([],mileage!.rows,500),owner,f.start,j.now(),j.stop.signal,540);
      const cold=spawnSync(process.execPath,["--experimental-transform-types","--import","./tools/garmin-hosted/bootstrap.mjs",
        "./src/lib/garmin/__tests__/ownerColdStatus.mts"],{encoding:"utf8",timeout:15000,input:JSON.stringify({
          policy:c.policy,clock,deployment:j.ports.deployment,writers:j.ports.writers(),now:j.now(),
          pins:{...j.pins,root:undefined,writerKey:j.pins.writerKey.export({format:"pem",type:"spki"})},
          keys:Object.fromEntries(Object.entries(j.keys).map(([k,v])=>[k,v.export({type:"spki",format:"pem"})])),
          coverage:j.pairs.coverage.privateKey.export({type:"pkcs8",format:"der"}).toString("base64"),
          objects:[...j.objects].map(([name,obj])=>[name,{meta:obj.meta,bytes:obj.bytes.toString("base64")}]),
        })});
      expect(cold.status,cold.stderr).toBe(0);
      expect(JSON.parse(cold.stdout)).toEqual({status:"completed",latest:digest(ids[1]),
        ids:digest([...ids].reverse()),miles:2,pace:[540,540],commits:0});
      console.info("D21 cold process, 2 settled miles, 540 s/mile, 6 discovery sends, 8 import sends, zero recovery commits");
      for(const method of ["initial","outdoor","grants","exact","witness"])
        expect(host.methods.filter(m=>m===method)).toHaveLength(2);
      expect(host.methods.filter(m=>m==="reservation")).toHaveLength(12);
      const methodCount=host.methods.length, secretCount=host.secretNames.length, objectCreates=f.creates;
      state.admit=false;
      const denied=await runtime.handle(new Request(runtime.audience+"/r1/run",{
        method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+host.token()},body:"{}",
      }));
      expect([denied.status,await denied.text()]).toEqual([404,""]);
      expect(host.methods).toHaveLength(methodCount);
      expect([...new Set(host.secretNames.slice(secretCount))].sort())
        .toEqual(["r1-owner-pins","r1-owner-release","r1-owner-status"]);
      expect([f.count,f.creates]).toEqual([8,objectCreates]);
      expect((await j.inventory.view()).decisions).toHaveLength(0);
      const opensAt=c.policy.endsAt,endsAt=opensAt+day;
      const policy={...c.policy,epoch:"second21",opensAt,endsAt,grantExpiry:endsAt};
      const base={...j.pins,generation:2};
      const release={...j.ports.identify(),policyRoot:policyRoot(policy),validFromMs:opensAt,expiresMs:endsAt,
        configHash:ownerConfigHash(base)};
      policy.deploymentHash=digest(release);
      const pins=Object.freeze({...base,releaseHash:policy.deploymentHash});
      const next=verifyOwnerRelease(pins,{...j.ports,policy,now:()=>opensAt+1,identify:()=>release,
        deployment:seal("deployment",release,j.pairs.root.privateKey),
        writers:()=>seal("r1-owner-writers/v1",{...j.ports.writers().payload,issuedMs:opensAt,
          exclusiveThrough:opensAt+30000,generation:2,releaseHash:pins.releaseHash},j.writer.privateKey)});
      const permit=seal("rearm",{previous:digest(c.policy),next:digest(policy),fence:ledger.fence,
        version:ledger.version,validFrom:opensAt,expires:opensAt+30000},j.pairs.recovery.privateKey);
      const head=(await j.web.shared.doc("users/"+owner+"/ownerWorkoutControl/current").get()).get("checksum");
      const handoff=seal("r1-owner-handoff/v1",{previous:digest(c.policy),next:digest(policy),approval:digest(permit),
        head,expires:opensAt+30000},j.pairs.root.privateKey);
      const advance=()=>transitionOwner("begin",j.web.shared,j.ports.firestore,next,c.policy,j.ports.deployment,
        permit,handoff,j.stop.signal);
      await advance();
      await expect(advance()).rejects.toThrow();
      await expect(j.inventory.view()).rejects.toThrow();
      const renewed=productionOwnerInventory(j.web.shared,next);
      const member=routineMembership(next.context,renewed,j.keys,j.pairs.coverage.privateKey);
      const later=await next.context.store.read();
      expect(later.fence).toBe(ledger.fence+1);
      expect(await member.verify(later,j.stop.signal)).toBe((await renewed.view()).history);
      expect((await renewed.view()).rows.map(r=>r.workoutID)).toEqual(ids);
    } finally { j.stop.abort();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks(); }
  },60000);

  it("imports two days, joins tabs, reboots, verifies all consumers and fences delayed native writes",async()=>{
    const owner="integration20",j=await connect(owner);
    const {f,c,state,post,clock}=j;
    const decode=j.simulateDecoder(),ids:string[]=[];
    try {
      state.verified=false;
      expect((await j.sync()).state).toBe("denied");
      state.verified=true;
      state.guarded=false;
      expect((await j.sync()).state).toBe("disabled");
      state.guarded=true;
      expect([f.searches,f.count]).toEqual([0,0]);
      for(let i=0;i<2;i++){
        f.fail="multi";
        const choice=await j.sync();
        expect(choice.state).toBe("choose");
        const start=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
        f.onToken=async()=>{start.resolve();await resume.promise;};
        const result=j.sync(choice.choices![0].choiceRef);
        try {
          await Promise.race([start.promise,result.then(r=>{throw Error("No token "+r.state);})]);
          const ledger=await c.store.read();
          const selectionRef=ledger.searches[ledger.current!].selection!.ref;
          expect((await post("",{selectionRef})).state).toBe("pending");
          expect((await j.inventory.view()).rows.at(-1)?.kind).toBe("reservation");
        } finally { resume.resolve(); }
        const done=await result;
        expect(done.state).toBe("completed");
        ids.push(done.workoutId!);
        await j.replay();
        state.admit=false;
        expect(await j.status()).toMatchObject({state:"completed",workoutId:ids[i]});
        state.admit=true;
        expect((await j.sync()).state).toBe("completed");
        expect([f.searches,f.count,f.creates]).toEqual([3*(i+1),4*(i+1),3*(i+1)]);
        if (!i) {
          await new Promise(resolve=>setTimeout(resolve,10));
          clock.rollover=Date.now(); f.start+=day; f.time=j.now(); f.id="456";
        }
      }
      expect(j.dispatch).toHaveBeenCalledTimes(2);
      expect(decode).toHaveBeenCalledTimes(4);
      const ledger=await c.store.read();
      expect(Object.values(ledger.days)).toEqual([1,1]);
      expect(Object.values(ledger.epochs)).toEqual([{imports:2,requests:8,bytes:16777216}]);
      expect(Object.values(ledger.commands).filter(a=>a.receipt && a.publication)).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
      const page=await post("history",{version:null,offset:0,from:0,through:j.now()});
      const mileage=await j.scope(()=>registeredMileage(owner,0,j.now(),j.stop.signal));
      await mileage!.verify();
      await assertConsumers(ids,effectiveRunHistory([],page.rows.map(qualifyRun),{}),post,
        includeMileage([],mileage!.rows,500),owner,f.start,j.now(),j.stop.signal,540);
      const cold=spawnSync(process.execPath,["--experimental-transform-types","--import","./tools/garmin-hosted/bootstrap.mjs",
        "./src/lib/garmin/__tests__/ownerColdStatus.mts"],{encoding:"utf8",timeout:15000,input:JSON.stringify({
          policy:c.policy,clock,deployment:j.ports.deployment,writers:j.ports.writers(),now:j.now(),
          pins:{...j.pins,root:undefined,writerKey:j.pins.writerKey.export({format:"pem",type:"spki"})},
          keys:Object.fromEntries(Object.entries(j.keys).map(([k,v])=>[k,v.export({type:"spki",format:"pem"})])),
          coverage:j.pairs.coverage.privateKey.export({type:"pkcs8",format:"der"}).toString("base64"),
          objects:[...j.objects].map(([name,obj])=>[name,{meta:obj.meta,bytes:obj.bytes.toString("base64")}]),
        })});
      expect(cold.status,cold.stderr).toBe(0);
      expect(JSON.parse(cold.stdout)).toEqual({status:"completed",latest:digest(ids[1]),
        ids:digest([...ids].reverse()),miles:2,pace:[540,540],commits:0});
      console.info("D20 cold process, 2 settled miles, 540 s/mile, 6 discovery sends, 8 import sends, zero recovery commits");
      for (const strength of [false,true]) {
        const operation=ownerOperation(owner,randomUUID().toUpperCase(),f.start+(strength?600000:599999),strength);
        const answer=await post("native",{action:"submit",operation});
        expect(answer.receipt.outcome).toHaveProperty(strength?"accepted":"heldForReview");
        expect(await post("native",{action:"lookup",operation})).toEqual(answer);
        expect(await post("native",{action:"submit",operation})).toEqual(answer);
      }
      expect((await j.inventory.view()).decisions).toHaveLength(2);
      expect((await j.status()).state).toBe("review");
      expect([f.count,f.searches]).toEqual([8,6]);
    } finally { vi.restoreAllMocks(); }
  },60000);

  it.each([["malformed-page",2],["unknown-class",3],["expired-token",1]] as const)(
    "holds %s and coalesces the next intent without a provider retry",async(fault,sends)=>{
      const j=await connect("discovery20"+fault);
      j.f.fail=fault;
      expect((await j.sync()).state).toBe("review");
      expect((await j.sync()).state).toBe("review");
      expect([j.f.searches,j.f.count]).toEqual([sends,0]);
      expect(Object.values((await j.c.store.read()).discoveryDays!)).toEqual([1]);
    },15000);

  it("closes discovery after two empty searches and refuses missing acquisition authority",async()=>{
    const j=await connect("empty20");
    j.f.fail="empty";
    expect((await j.sync()).state).toBe("empty");
    expect((await j.sync()).state).toBe("empty");
    expect((await j.sync()).state).not.toBe("choose");
    expect([j.f.searches,j.f.count]).toEqual([4,0]);
    expect(Object.values((await j.c.store.read()).discoveryDays!)).toEqual([2]);
    const denied=await connect("outdoor20");
    denied.web.grants=async()=>{throw Error("no budget authority");};
    await denied.sync();
    expect(denied.dispatch).not.toHaveBeenCalled();
    expect([denied.f.searches,denied.f.count]).toEqual([3,0]);
    expect((await denied.inventory.view()).rows.map(r=>r.kind)).toEqual(["reservation"]);
  },20000);

  it("refuses an expired command, a stale writer and a failed original decoder startup",async()=>{
    const j=await connect("startup20");
    j.state.lag=30000;
    await expect(registerProductionWorker(j.worker,j.stop.signal)).rejects.toThrow();
    j.state.lag=0;
    const sdkCheck=vi.spyOn(sdk,"qualifyOwnerSdk").mockRejectedValue(Error("missing SDK"));
    try {
      await expect(registerProductionWorker(j.worker,j.stop.signal)).rejects.toThrow("missing SDK");
      sdkCheck.mockResolvedValue(undefined);
      const send=j.web.sendOnce;
      j.web.sendOnce=async request=>{j.clock.shift+=31000;return send(request);};
      await j.sync();
      expect(j.dispatch).toHaveBeenCalledOnce();
      expect([j.f.searches,j.f.count,j.f.creates]).toEqual([3,0,0]);
    } finally { vi.restoreAllMocks(); }
  },20000);

  it.each(["/publications/","/completions/","429","lost","revoked","wrong-account","missing-fit"])(
    "retains exact charges without reacquisition after %s",async fault=>{
      const j=await connect("fault20"+fault.replaceAll("/",""));
      j.simulateDecoder();
      const ack=fault.startsWith("/");
      if (ack) j.faults.drop=fault;
      else if (fault==="wrong-account") j.f.onToken=async()=>{j.f.fail=fault;};
      else j.f.fail=fault;
      if (fault==="lost") j.f.onToken=async()=>{throw Error("response lost");};
      if (fault==="revoked") j.f.onToken=async()=>{j.state.active=false;};
      try {
        await j.sync();
        j.state.active=true;
        const sent=ack || fault==="missing-fit"?4:1;
        expect(j.f.count).toBe(sent);
        expect(j.faults.drop).toBe("");
        const outcome=await j.status();
        expect(outcome.state==="completed").toBe(ack);
        await j.status();
        await j.replay();
        expect(j.f.count).toBe(sent);
        expect(j.dispatch).toHaveBeenCalledOnce();
        expect(Object.values((await j.c.store.read()).days)).toEqual([1]);
        expect((await j.inventory.view()).rows.map(r=>r.kind)).toEqual([ack?"publication":"reservation"]);
      } finally { vi.restoreAllMocks(); }
    },30000);
  it("D21 restarts with a held reservation, refuses missing SDK and never reacquires on lost participation",async()=>{
    const j=await connect("restart21");
    const post=(path:string,body:object)=>j.post(path,body,true);
    const reset=()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks();vi.resetModules();};
    try {
      reset();
      const start=async()=>{
        const {hostHarness}=await import("./ownerHostHarness");
        return hostHarness(j);
      };
      const initial=await start();
      await expect(initial.boot()).rejects.toMatchObject({code:"ENOENT"});
      expect([j.f.count,j.f.creates,j.f.searches]).toEqual([0,0,0]);
      reset();
      const held=await start();
      const mocked=await import("../../../../tools/garmin-private-worker/ownerSdk.mts");
      vi.spyOn(mocked,"qualifyOwnerSdk").mockResolvedValue(undefined);
      await held.boot();
      j.f.onToken=async()=>{ j.state.guarded=false; };
      await syncNow(post);
      expect(held.dispatch).toHaveBeenCalledTimes(1);
      expect([j.f.count,j.f.creates,j.f.searches]).toEqual([1,0,3]);
      reset();
      j.state.guarded=true;
      const restarted=await start();
      const reloaded=await import("../../../../tools/garmin-private-worker/ownerSdk.mts");
      vi.spyOn(reloaded,"qualifyOwnerSdk").mockResolvedValue(undefined);
      await restarted.boot();
      expect((await post("status",{operationRef:null})).state).toBe("pending");
      await syncNow(post);
      expect(restarted.dispatch).not.toHaveBeenCalled();
      expect([j.f.count,j.f.creates,j.f.searches]).toEqual([1,0,3]);
      expect((await j.inventory.view()).rows.map(r=>r.kind)).toEqual(["reservation"]);
    } finally {reset();j.stop.abort();}
  },30000);

  function unload() {
    vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks();vi.resetModules();
  }
  async function coldBoot(j:Awaited<ReturnType<typeof connect>>) {
    unload();
    const harness=await import("./ownerHostHarness");
    const host=await harness.hostHarness(j);
    const decode=j.simulateDecoder(await import("../../../../tools/garmin-private-worker/ownerSdk.mts"),
      await import("../../../../tools/garmin-private-worker/ordinaryFitDecode.mts"));
    await host.boot();
    return {host,decode};
  }
  it.each(["outdoor","tamper","forge","stationary","id-conflict","during-decode","revoked"] as const)(
    "D22 holds %s through restart without publication or an automatic retry",async fault=>{
      const j=await connect("held22"+fault);
      try {
        const {host}=await coldBoot(j);
        if (fault==="outdoor" || fault==="tamper" || fault==="forge") host.bad[fault]=true;
        if (fault==="revoked") j.f.onToken=async()=>{j.state.active=false;};
        else j.f.fail=fault==="forge"?"stationary":fault;
        const post=(path:string,body:object)=>j.post(path,body,true);
        await syncNow(post);
        j.state.active=true;
        const count=fault==="revoked"?1:fault==="id-conflict"?2:4;
        expect([j.f.searches,j.f.count,j.f.creates]).toEqual([3,count,0]);
        expect(host.dispatch).toHaveBeenCalledOnce();
        const ledger=await j.c.store.read();
        expect(ledger.active).toBeTruthy();
        const a=ledger.commands[ledger.active!];
        if (fault==="stationary") expect(a.decision?.payload.state).toBe("uncertain");
        else expect(a.decision).toBeUndefined();
        expect(a.publication).toBeUndefined();
        expect(a.rejected).toBeUndefined();
        expect(Object.values(ledger.days)).toEqual([1]);
        expect(j.objects.size).toBe(0);
        const {host:restart}=await coldBoot(j);
        const status=await post("status",{operationRef:null});
        expect(status.state).toBe(fault==="stationary"?"review":"pending");
        await syncNow(post);
        expect(restart.dispatch).not.toHaveBeenCalled();
        expect([j.f.searches,j.f.count,j.f.creates]).toEqual([3,count,0]);
        expect((await j.inventory.view()).rows.map(r=>r.kind)).toEqual(["reservation"]);
      } finally {j.stop.abort();unload();}
    },30000);

  it.each([["manual-run",2],["structured-run",3],["treadmill",4]] as const)(
    "D22 terminal %s keeps its charge, recovers lost acknowledgement and allows a later day",async(fault,count)=>{
      const real=Date.now;
      const owner="rejected22"+fault;
      const j=await connect(owner,true);
      const history=(await j.inventory.view()).rows;
      expect(history).toHaveLength(1);
      const parent=env.db.doc("users/"+owner+"/healthWorkouts/"+history[0].workoutID);
      const child=parent.collection("route").doc("000");
      const prior=[(await parent.get()).updateTime,(await child.get()).updateTime];
      const {c,f,clock}=j;
      try {
        const {host,decode}=await coldBoot(j);
        f.fail=fault;
        j.faults.drop="/rejections/";
        const post=(path:string,body:object)=>j.post(path,body,true);
        await syncNow(post);
        expect(j.faults.drop).toBe("");
        expect(host.dispatch).toHaveBeenCalledOnce();
        expect(decode).toHaveBeenCalledTimes(count===4?2:0);
        const status=await post("status",{operationRef:null});
        expect(status.state).toBe("rejected");
        const ledger=await c.store.read();
        expect(ledger.active).toBeNull();
        expect(ledger.current).toBeNull();
        expect(Object.values(ledger.days)).toEqual([1]);
        expect(Object.values(ledger.epochs)).toEqual([{imports:1,requests:4,bytes:8388608}]);
        const [a]=Object.values(ledger.commands);
        expect(a.rejected?.proof).toBe(digest(a.decision));
        expect(a.decision?.payload.state).toBe("ineligible");
        expect(a.receipt || a.publication).toBeUndefined();
        expect(ledger.intervals).toEqual([]);
        expect((await j.inventory.view()).rows).toEqual(history);
        expect([(await parent.get()).updateTime,(await child.get()).updateTime]).toEqual(prior);
        expect((await post("history",{version:null,offset:0,from:0,through:j.now()})).rows).toEqual([]);
        expect(j.objects.size).toBe(0);
        const cold=spawnSync(process.execPath,["--experimental-transform-types","--import","./tools/garmin-hosted/bootstrap.mjs",
          "./src/lib/garmin/__tests__/ownerColdStatus.mts"],{encoding:"utf8",timeout:15000,input:JSON.stringify({
            rejection:true,policy:c.policy,clock:{...clock,rollover:Number.MAX_SAFE_INTEGER},deployment:j.ports.deployment,writers:j.ports.writers(),now:j.now(),
            pins:{...j.pins,root:undefined,writerKey:j.pins.writerKey.export({format:"pem",type:"spki"})},
            keys:Object.fromEntries(Object.entries(j.keys).map(([k,v])=>[k,v.export({type:"spki",format:"pem"})])),
            coverage:j.pairs.coverage.privateKey.export({type:"pkcs8",format:"der"}).toString("base64"),
            objects:[],
          })});
        expect(cold.status,cold.stderr).toBe(0);
        expect(JSON.parse(cold.stdout)).toEqual({status:"rejected",miles:0,commits:0});
        const {host:restart}=await coldBoot(j);
        expect((await syncNow(post)).state).toBe("rejected");
        expect(restart.dispatch).not.toHaveBeenCalled();
        expect([f.searches,f.count,f.creates]).toEqual([3,count,0]);
        if (fault==="treadmill") {
          await new Promise(resolve=>setTimeout(resolve,10));
          clock.rollover=real();restart.rotate();
          f.fail="include-rejected";f.start+=day;f.id="456";f.time=j.now();
          expect((await syncNow(post)).state).toBe("completed");
          const later=await c.store.read();
          expect(Object.values(later.days)).toEqual([1,1]);
          expect(later.intervals).toHaveLength(1);
          expect([f.searches,f.count,f.creates]).toEqual([6,8,3]);
          expect(restart.dispatch).toHaveBeenCalledOnce();
          expect((await post("status",{operationRef:status.operationRef})).state).toBe("rejected");
        }
      } finally {j.stop.abort();unload();}
    },40000);
});
