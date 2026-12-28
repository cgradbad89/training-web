import { createServer } from "node:http";
import { binary, secret } from "../../src/lib/garmin/ownerCloud.server";
import { database } from "../../src/lib/garmin/ownerDatabase.server";
import { ownerDatabase } from "../../src/lib/garmin/routineOwnerAuthority.server";
import { garminClaimAlias } from "../../src/lib/garmin/canonicalClaims";
import { garminHttpsTransport } from "../../src/lib/garmin/client";
import { activityId } from "../../src/lib/garmin/providerResponses";
import { exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { detailObjects, parseStoredDetail, type StoredDetail } from "../../src/lib/garmin/d27Detail.server";
import { stageRun, settleRun } from "./d27RunClaims.mts";
import { allRunsEnabled, addedKindsEnabled, claimAfterSkip, createGarminSync, firstActivity, planScan, rollCalendar, rollDaily, scheduledRetryDue, SyncFailure, syncLimits,
  type Candidate, type HealthWindow, type DelayReason, type SyncOutcome } from "../../src/lib/garmin/scheduledSync.server";
import { account, coverageURL, environment, reply, requestJson, serviceIdentity, verifyCaller } from "./d27Identity.mts";
import { qualifyOwnerSdk } from "./ownerSdk.mts";
import { acquireScheduled, discoverScheduled, pullDailyHealth } from "./d27Provider.mts";
import { publicationBatches } from "../../src/lib/garmin/dailyHealthSync";
import type { GarminDailyHealth } from "../../src/types/garminDailyHealth";
import { trace } from "./d27Trace.mts";
import type { ProviderPort } from "../../src/lib/garmin/routineProvider.server";

const { google, audience, uid } = await serviceIdentity("worker", "training-web-garmin-private", AbortSignal.timeout(5000));
await qualifyOwnerSdk();
const coverage = coverageURL();
const web = verifyCaller(account("web-invoker"), environment("GARMIN_D27_WEB_SUBJECT", /^\d{10,30}$/), audience);
const scheduler = verifyCaller(account("scheduler"), environment("GARMIN_D27_SCHEDULER_SUBJECT", /^\d{10,30}$/), audience);
const parts = {
  accountLineage: environment("GARMIN_D27_ACCOUNT_LINEAGE", /^[\w-]{1,128}$/),
  bindingRevision: environment("GARMIN_D27_BINDING_REVISION", /^[\w-]{1,128}$/),
  accountDigest: environment("GARMIN_D27_ACCOUNT_DIGEST", /^[a-f0-9]{64}$/),
};
const claimVersion = environment("GARMIN_D27_CLAIM_VERSION", /^[\w-]{1,128}$/);
const scope = {
  uid, accountKey: parts.accountLineage,
  namespace: environment("GARMIN_D27_NAMESPACE", /^[\w-]{1,128}$/),
  category: "workouts" as const,
};
const store = scheduledSyncStore(database(ownerDatabase, account("worker"), () => google), uid);
const objects = detailObjects(google);
// With both switches off, only ordinary road runs can be acquired.
// The worker admits older non-runs only through the armed claim path.
const allRuns = allRunsEnabled(process.env.GARMIN_D27_ALL_RUNS);
const addedKinds = addedKindsEnabled(process.env.GARMIN_D27_ADDED_KINDS);
let addedFrom: number | undefined;
async function addedKindsFrom() {
  if (addedKinds) addedFrom ??= await store.addedKindsFrom(Date.now());
  return addedFrom;
}
// Record the first start with the switch on, without holding up startup. A
// failed write is tried again by the next run.
void addedKindsFrom().then(
  fromMs => console.log(JSON.stringify({ event: "garmin_d27_added_kinds", enabled: addedKinds, fromMs: fromMs ?? null })),
  () => console.warn(JSON.stringify({ event: "garmin_d27_added_kinds_unavailable" })));

async function credential(role: "discovery" | "import", signal: AbortSignal) {
  const value = await secret<Omit<ReturnType<ProviderPort["credential"]>, "continuityKey"> & { continuityKey: string }>(
    google, "r1-owner-" + role, signal);
  exact(value, "role accountLineage version apiKey continuityKey");
  requireR1(value.role === role && value.accountLineage === parts.accountLineage && value.version === parts.bindingRevision &&
    /^[!-~]{1,4096}$/.test(value.apiKey));
  const continuityKey = binary(value.continuityKey);
  requireR1(continuityKey.length >= 32 && continuityKey.length <= 128);
  return { ...value, continuityKey };
}

async function catalog(signal: AbortSignal) {
  const record = await secret<{ keys: Record<string, string>; suppressed: string[]; historical: string[] }>(
    google, "r1-owner-catalog", signal);
  exact(record, "keys suppressed historical");
  requireR1(Object.hasOwn(record.keys, claimVersion) && Array.isArray(record.suppressed) && Array.isArray(record.historical));
  const key = binary(record.keys[claimVersion]);
  requireR1(key.length >= 32 && key.length <= 128);
  return { key, ids: new Set([...record.suppressed, ...record.historical]) };
}

function workoutId(claim: string) {
  return claim.slice(0, 8) + "-" + claim.slice(8, 12) + "-4" + claim.slice(13, 16) +
    "-8" + claim.slice(17, 20) + "-" + claim.slice(20, 32);
}

async function publish(row: Candidate, claim: string, object: StoredDetail, signal: AbortSignal) {
  // Confirm immutable bytes independently of the create response. The
  // publisher checks the same generation again before its atomic commit.
  parseStoredDetail(await objects.read(claim, object, signal), row);
  const token = await google.id(coverage, signal);
  const response = await fetch(coverage + "/d27/publish", {
    method: "POST", signal, redirect: "error", cache: "no-store", credentials: "omit",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ id: row.id, startMs: row.startMs, claim, object,
      backfillDate: row.backfillDate, workoutId: workoutId(claim), importedMs: Date.now(), until: Date.now() + 20_000 }),
  });
  if (!response.ok) throw new SyncFailure("pending_settlement");
  const data: unknown = await response.json();
  exact(data, "outcome");
  const { outcome } = data as { outcome: unknown };
  if (outcome === "overlap") return "overlap";
  requireR1(outcome === "published");
  return "published";
}

async function recorded(startMs: number, signal: AbortSignal) {
  const token = await google.id(coverage, signal);
  const response = await fetch(coverage + "/d27/recorded", {
    method: "POST", signal, redirect: "error", cache: "no-store", credentials: "omit",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ startMs, until: Date.now() + 20_000 }),
  });
  if (!response.ok) throw new SyncFailure("pending_settlement");
  const data: unknown = await response.json();
  exact(data, "recorded");
  const result = (data as { recorded: unknown }).recorded;
  requireR1(typeof result === "boolean");
  return result;
}

async function acquire(row: Candidate, signal: AbortSignal, check: () => Promise<void>, queued: boolean) {
  const value = await trace.run("read_key", () => credential("import", signal));
  try {
    return await trace.run("garmin_token", () => acquireScheduled(
      { enabled: () => !signal.aborted, now: Date.now, policy: parts },
      { credential: () => value, sendOnce: garminHttpsTransport }, row, signal,
      () => trace.run("sync_state", check), queued ? { allRuns: true, addedFromMs: addedFrom } : addedFrom,
      process.env.GARMIN_D27_ENERGY_KINDS?.split(",")));
  } finally { value.continuityKey.fill(0); }
}

async function settle(row: Candidate, reserve: (() => Promise<DelayReason | undefined>) | undefined,
  signal: AbortSignal, check: () => Promise<void>, queued = false): Promise<SyncOutcome> {
  const { key, ids } = await trace.run("read_catalog", () => catalog(signal));
  const claim = garminClaimAlias(scope, activityId(row.id), claimVersion, key);
  key.fill(0);
  if (ids.has(row.id)) return { state: "skipped", reason: "excluded" };
  if (allRuns && queued && reserve) {
    return settleRun(claim, row, signal, {
      store, check, reserve, objects,
      recorded: startMs => recorded(startMs, signal),
      acquire: () => acquire(row, signal, check, true),
      publish: object => trace.run("publish", () => publish(row, claim, object, signal)),
    });
  }
  let prior = await store.claim(claim, row);
  if (prior?.state === "imported") return { state: "skipped", reason: "already_imported" };
  if (prior?.state === "skipped" && prior.reason) return { state: "skipped", reason: prior.reason };
  try {
    if (!prior || prior.state === "retryable") {
      if (!reserve) return { state: "deferred", reason: "pending_settlement" };
      const reason = await reserve();
      if (reason) return { state: "deferred", reason };
      // Record newly acquired non-runs so the run queue can filter them without re-reading detail.
      await store.changeClaim(claim, row, prior?.state, { state: "acquiring", ...(allRuns ? { type: row.type } : {}) });
      let observed;
      try {
        observed = await acquire(row, signal, check, false);
      } catch (error) {
        await store.changeClaim(claim, row, "acquiring", { state: "retryable" });
        throw error;
      }
      if (observed.state === "skipped") {
        await store.changeClaim(claim, row, "acquiring", claimAfterSkip(row, observed.reason));
        return observed;
      }
      try {
        await store.changeClaim(claim, row, "acquiring", { state: "awaiting_object", sha256: observed.sha256 });
        const { bytes, sha256 } = observed;
        const object = await trace.run("store_detail", () => objects.create(claim, bytes, sha256, signal));
        await store.changeClaim(claim, row, "awaiting_object", { state: "prepared", object });
      } finally { observed.bytes.fill(0); }
      prior = await store.claim(claim, row);
    }
    if (prior?.state === "awaiting_object" && prior.sha256) {
      const object = await objects.find(claim, prior.sha256, signal);
      if (!object) return { state: "deferred", reason: "pending_settlement" };
      await store.changeClaim(claim, row, "awaiting_object", { state: "prepared", object });
      prior = await store.claim(claim, row);
    }
    if (prior?.state !== "prepared" || !prior.object) return { state: "deferred", reason: "pending_settlement" };
    await check();
    const { object } = prior;
    const outcome = await trace.run("publish", () => publish(row, claim, object, signal));
    if (outcome === "overlap") {
      await store.changeClaim(claim, row, "prepared", { state: "skipped", reason: "overlaps_workout" });
      return { state: "skipped", reason: "overlaps_workout" };
    }
    await store.changeClaim(claim, row, "prepared", { state: "imported" });
    return { state: "imported" };
  } catch (error) {
    trace.failed(error);
    return { state: "deferred", reason: error instanceof SyncFailure ? error.reason : "pending_settlement" };
  }
}

async function publishHealth(days: GarminDailyHealth[], signal: AbortSignal) {
  const token = await google.id(coverage, signal);
  const response = await fetch(coverage + "/d27/daily-health", {
    method: "POST", signal, redirect: "error", cache: "no-store", credentials: "omit",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ days, until: Date.now() + 20_000 }),
  });
  if (!response.ok) throw new SyncFailure("pending_settlement");
  const data: unknown = await response.json();
  exact(data, "stored");
  requireR1((data as { stored: unknown }).stored === days.length);
}

const run = createGarminSync({
  store, settle, addedKindsFrom,
  runQueue: allRuns ? {
    ...store,
    async stage(rows, signal, check) {
      const { key, ids } = await trace.run("read_catalog", () => catalog(signal));
      try {
        const staged = [];
        for (const row of rows) {
          await check();
          if (ids.has(row.id)) staged.push({ state: "skipped", reason: "excluded" } as const);
          else staged.push(await stageRun(store, garminClaimAlias(scope, activityId(row.id), claimVersion, key), row));
        }
        return staged;
      } finally { key.fill(0); }
    },
  } : undefined,
  async pullHealth(windows: HealthWindow[], signal, check, confirmed) {
    const value = await trace.run("read_key", () => credential("discovery", signal));
    try {
      const batches = await trace.run("garmin_token", () => pullDailyHealth(
        { enabled: () => !signal.aborted, now: Date.now, policy: parts },
        { credential: () => value, sendOnce: garminHttpsTransport }, windows, signal,
        () => trace.run("sync_state", check)));
      for (const days of publicationBatches(batches.flat())) {
        await check();
        await trace.run("publish_daily_health", () => publishHealth(days, signal));
        confirmed(days[days.length - 1].date);
      }
      return batches.flat().map(day => day.date);
    } finally { value.continuityKey.fill(0); }
  },
  async discover(from, through, signal, check) {
    const value = await trace.run("read_key", () => credential("discovery", signal));
    try {
      return await trace.run("garmin_token", () => discoverScheduled(
        { enabled: () => !signal.aborted, now: Date.now, policy: parts },
        { credential: () => value, sendOnce: garminHttpsTransport }, from, through, signal,
        () => trace.run("sync_state", check)));
    } finally { value.continuityKey.fill(0); }
  },
});

async function status() {
  const [state, daily, backfill] = await Promise.all([store.read(), store.readDaily(), allRuns ? store.readBackfill() : null]);
  rollCalendar(state, Date.now());
  rollDaily(daily, Date.now());
  const scan = allRuns ? planScan(state.scanDate, state.day) : null;
  const catchUpFrom = scan?.catchUp?.from ?? null;
  const progress = backfill ? { throughDate: backfill.throughDate, nextDate: backfill.nextDate,
    waiting: await store.waitingCount(), catchUpFrom } : null;
  return {
    ...(progress ? { backfill: progress } : catchUpFrom ? { catchUpFrom } : {}),
    health: { last: daily.last, newestStored: daily.newestStored, monthPulls: daily.monthPulls },
    paused: state.paused, hourly: state.hourly, firstArmed: state.firstArmed, firstSettled: state.firstSettled, firstStarted: state.firstStarted,
    running: !!state.active && state.active.until > Date.now(), last: state.last, issues: state.issues,
    estimatedCost: state.estimatedMicros / 1_000_000, budgetMonth: state.month,
    budgetWarning: state.estimatedMicros >= syncLimits.warning, budgetStopped: state.estimatedMicros >= syncLimits.stop,
  };
}

createServer(async (request, response) => {
  const signal = AbortSignal.timeout(syncLimits.elapsed);
  trace.begin();
  try {
    if (request.url === "/d27/scheduled") {
      await scheduler(request, signal);
      trace.enter("sync_state");
      const body = await requestJson(request, signal, 32);
      requireR1(body && Object.getPrototypeOf(body) === Object.prototype && Object.keys(body).length === 0);
      const result = await run("scheduled", signal);
      const retry = scheduledRetryDue(await store.read(), await store.readDaily(), result, Date.now());
      // Cloud Scheduler calls again only after an error status.
      return reply(response, retry ? 503 : 200, await status());
    }
    if (request.url !== "/d27/owner") return reply(response, 404, {});
    await web(request, signal);
    trace.enter("sync_state");
    const raw = await requestJson(request, signal, 256);
    exact(raw, "action");
    const input = raw as { action: unknown };
    if (input.action === "manual" || input.action === "one_time") {
      const result = await run(input.action, signal);
      return reply(response, 200, { ...await status(), result });
    }
    if (input.action === "pause") await store.update(s => { s.paused = true; });
    else if (input.action === "resume") await store.update(s => {
      requireR1(s.firstSettled && s.hourly);
      s.paused = false;
    });
    else if (input.action === "reconcile_first") {
      const state = await store.read();
      requireR1(state.firstStarted && !state.firstSettled && !state.hourly && state.paused &&
        (!state.active || state.active.until <= Date.now()));
      const row = { ...firstActivity, type: "running" };
      const outcome = await settle(row, undefined, signal, async () => {
        const current = await store.read();
        requireR1(current.paused && !current.hourly && !current.firstSettled);
      });
      if (outcome.state === "imported" || (outcome.state === "skipped" && outcome.reason === "already_imported"))
        await store.update(s => {
          requireR1(s.paused && !s.hourly);
          s.firstSettled = true;
          s.routineFromMs = Date.now();
          s.last = { status: "imported", importedActivityIds: [firstActivity.id],
            issues: [], ranAt: new Date().toISOString() };
        });
    } else requireR1(input.action === "status");
    return reply(response, 200, await status());
  } catch (error) { trace.failed(error); reply(response, 409, { error: "Garmin Sync unavailable" }); }
}).listen(8080, "0.0.0.0");
