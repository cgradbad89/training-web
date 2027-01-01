import { validEnergy, type SessionEnergy, type MetricKind } from "../../src/utils/garminMetrics";
import { createHash } from "node:crypto";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { activityId, parseProviderJson, readActivityDetail, readToken, utf8 } from "../../src/lib/garmin/providerResponses";
import { dailyHealthPort } from "../../src/lib/garmin/dailyHealthProvider.server";
import { discoveryPort, importPort, type ProviderPort } from "../../src/lib/garmin/routineProvider.server";
import { createRunningVo2Sync, type RunningSession } from "../../src/lib/garmin/runningVo2Schedule.server";
import { runningContinuation, type RunningWorker } from "./d27Running.mts";
import type { GarminDailyHealth } from "../../src/types/garminDailyHealth";
import { publicationBatches, combineDailyHealth, parseGarminDailySleep, parseGarminDailySummary } from "../../src/lib/garmin/dailyHealthSync";
import { searchPages } from "../../src/lib/garmin/routineSearch.server";
import { ineligible, SyncFailure, syncLimits, type Acquisition, type Candidate, type EligibilityWindow, type HealthWindow } from "../../src/lib/garmin/scheduledSync.server";
import { serializeNormalizedFitDetail } from "../../src/lib/garmin/fitNormalization";
import { encodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { acquisitionStepCaps } from "./acquisitionEvidence.mts";
import { runLimits } from "../../src/lib/garmin/runLimits";
import { classifyGarminActivity, classifyGarminRunKind } from "../../src/lib/garmin/activityKinds";
import { encodeAddedDetail, encodeRunDetail } from "../../src/lib/garmin/d27Detail.server";
import { decodeAddedOriginal, decodeOwnerOriginal, decodeRunOriginal } from "./ordinaryFitDecode.mts";
import { screenOrdinaryActivity, screenRunActivity } from "./ownerAssessment.mts";
import { trace } from "./d27Trace.mts";

type ProviderContext = Parameters<typeof importPort>[0];
// A Body Battery event in the daily summary may carry no activity. Nothing reads its ID.
const summaryNullableId = ["data", "[]", "bodyBattery", "activityEvents", "[]", "activityId"];
function providerFailure(error: unknown, exchangingKey: boolean) {
  if (error instanceof SyncFailure) return error;
  if (error instanceof GarminFailure) {
    if (error.code === "unauthorized" || error.code === "forbidden")
      return new SyncFailure(exchangingKey ? "credential_expired" : "access_token_expired");
    if (error.code === "deferred") return new SyncFailure("provider_rate_limited");
  }
  return new SyncFailure("provider_unavailable");
}

function requestStep({ method, url }: { method: string; url: string }) {
  if (method === "POST") return "garmin_token";
  const { pathname } = new URL(url);
  if (pathname.startsWith("/activitylist-service/")) return "garmin_activities";
  if (pathname.startsWith("/usersummary-service/")) return "garmin_daily_summary";
  if (pathname.startsWith("/sleep-service/")) return "garmin_daily_sleep";
  if (pathname.startsWith("/download-service/")) return "garmin_original";
  return pathname.endsWith("/workouts") ? "garmin_associated" : "garmin_detail";
}

// Given a retry, the token request gets one more attempt when Garmin sends no
// reply in time or a server error. A rejected key, a rate limit and every other
// request are never resent.
function traced(provider: ProviderPort, retry?: () => Promise<void>): ProviderPort {
  return { ...provider, async sendOnce(request) {
    for (let attempt = 1; ; attempt++) {
      trace.enter(requestStep(request), attempt);
      trace.reached("dns");
      const again = retry && request.method === "POST" && attempt === 1 ? retry : undefined;
      const late = new AbortController();
      const timer = retry && request.method === "POST"
        ? setTimeout(() => late.abort(), syncLimits.tokenAttemptElapsed) : undefined;
      let failure: unknown = new GarminFailure("unavailable");
      try {
        const response = await provider.sendOnce({
          ...request, signal: AbortSignal.any([request.signal, late.signal]), reached: trace.reached,
        });
        trace.reached("body", response.status);
        if (!again || (response.status !== 408 && response.status < 500)) return response;
        response.close();
      } catch (error) {
        if (!again || request.signal.aborted) throw error;
        failure = error;
      } finally { clearTimeout(timer); }
      trace.failed(failure, true);
      await again();
    }
  } };
}

function retryToken(signal: AbortSignal, check: () => Promise<void>) {
  return async () => {
    await new Promise(resolve => setTimeout(resolve, syncLimits.tokenRetryDelay));
    signal.throwIfAborted();
    await check();
  };
}

/**
 * One token, then a summary and a sleep request per window. Either request
 * failing fails the pull, so a day is never stored with half of its sources.
 */
export async function pullDailyHealth(context: ProviderContext, provider: ProviderPort, windows: HealthWindow[],
  signal: AbortSignal, check: () => Promise<void>,
  extension?: { uid: string; worker: RunningWorker; offer(session: RunningSession): void }) {
  let exchangingKey = true;
  try {
    const extra = extension && runningContinuation(extension.uid, context, extension.worker);
    const port = dailyHealthPort(context, traced(provider, retryToken(signal, check)), extra);
    async function read(query: Parameters<typeof port.send>[0], limit: number) {
      await check();
      signal.throwIfAborted();
      const response = await port.send(query, signal);
      const parts: Buffer[] = [];
      let length = 0;
      try {
        for await (const chunk of response.chunks) {
          length += chunk.length;
          if (length > limit) throw new SyncFailure("provider_unavailable");
          parts.push(Buffer.from(chunk));
        }
      } catch (error) {
        // Garmin answers 204 when it has no observation to return.
        if (response.status === 204 && !length) return [];
        throw error;
      }
      return query.endpoint === "token" ? undefined : parseProviderJson(utf8(Buffer.concat(parts)),
        query.endpoint === "wellnessV2" ? summaryNullableId : undefined);
    }
    await read({ endpoint: "token" }, 8 * 1024);
    exchangingKey = false;
    const batches = [];
    for (const window of windows) {
      const summary = parseGarminDailySummary(await read({ endpoint: "wellnessV2", ...window }, syncLimits.healthBytes));
      const sleep = parseGarminDailySleep(await read({ endpoint: "sleepRange", ...window }, syncLimits.healthBytes));
      batches.push(combineDailyHealth(summary, sleep, window, new Date(context.now()).toISOString()));
    }
    if (port.running) extension?.offer(port.running);
    return batches.filter(days => days.length);
  } catch (error) {
    throw providerFailure(error, exchangingKey);
  }
}

export async function discoverScheduled(context: ProviderContext, provider: ProviderPort, from: string,
  through: string, signal: AbortSignal, check: () => Promise<void>) {
  let exchangingKey = true;
  let retries = 0;
  const candidates = new Map<string, Candidate>();
  try {
    const retry = retryToken(signal, check);
    const port = discoveryPort(context, traced(provider, () => {
      retries++;
      return retry();
    }));
    await searchPages(port, from, port.principal === "production-discovery", through, signal, async (i, _cursor, bytes) => {
      if (bytes === undefined) {
        // A retried token request uses one of the same five sends.
        if (i + retries >= syncLimits.sendsPerDiscovery) throw new SyncFailure("incomplete_discovery");
        exchangingKey = i === 0;
        await check();
      }
    }, context.now, async page => {
      for (const row of page) {
        const candidate = { id: row.activityId, startMs: Date.parse(row.startTimeGMT.replace(" ", "T") + "Z"), type: row.typeKey };
        if (!Number.isSafeInteger(candidate.startMs) || candidates.has(candidate.id))
          throw new SyncFailure("incomplete_discovery");
        candidates.set(candidate.id, candidate);
      }
    });
    return [...candidates.values()];
  } catch (error) {
    if (error instanceof Error && error.message === "Missing terminal page")
      throw new SyncFailure("incomplete_discovery");
    throw providerFailure(error, exchangingKey);
  }
}

export type { Acquisition } from "../../src/lib/garmin/scheduledSync.server";
export async function acquireScheduled(context: ProviderContext, provider: ProviderPort,
  candidate: Candidate, parent: AbortSignal, check: () => Promise<void>, window?: number | EligibilityWindow,
  energyKinds: readonly string[] = []): Promise<Acquisition> {
  const legacy = typeof window === "object" && window.allRuns && candidate.type === "";
  const reason = ineligible(legacy ? { ...candidate, type: "running" } : candidate, window);
  let run = typeof window === "object" && window.allRuns ? classifyGarminRunKind(candidate.type) : null;
  let kind = classifyGarminActivity(candidate.type);
  if (reason || (!legacy && !kind && !run)) return { state: "skipped", reason: reason ?? "other_activity_type" };
  const signal = AbortSignal.any([parent, AbortSignal.timeout(syncLimits.acquisitionElapsed)]);
  const deadline = context.now() + syncLimits.acquisitionElapsed;
  const id = activityId(candidate.id);
  const port = importPort(context, traced(provider));
  const responses: Buffer[] = [];
  let used = 0;
  let sends = 0;
  let exchangingKey = true;
  async function consume(step: "token" | "detail" | "associated" | "fit") {
    await check();
    signal.throwIfAborted();
    if (++sends > syncLimits.sendsPerAcquisition || context.now() >= deadline)
      throw new SyncFailure("provider_unavailable");
    const response = await port.send(step, id, signal);
    const parts: Buffer[] = [];
    let length = 0;
    try {
      for await (const bytes of response.chunks) {
        signal.throwIfAborted();
        length += bytes.length;
        used += bytes.length;
        if (!bytes.length || length > acquisitionStepCaps[step] || used > syncLimits.bytesPerAcquisition)
          throw new SyncFailure("provider_unavailable");
        parts.push(Buffer.from(bytes));
      }
      const bytes = Buffer.concat(parts);
      responses.push(bytes);
      return bytes;
    } finally { parts.forEach(bytes => bytes.fill(0)); }
  }
  try {
    const token = readToken(await consume("token"), context.now());
    if (token.expiresAt < deadline) throw new SyncFailure("access_token_expired");
    exchangingKey = false;
    const detail = await consume("detail");
    const source = readActivityDetail(detail, id);
    function stage(bytes: Buffer, kind: MetricKind, fit?: SessionEnergy): Acquisition {
      const { calories, bmrCalories } = source.summaryDTO;
      const absent = calories === undefined && bmrCalories === undefined;
      if (fit && energyKinds.includes(kind) && !source.energyUnverified &&
          source.isOriginal === true && source.manualActivity === false &&
          (absent || (calories === fit.totalKcal && bmrCalories === fit.restingKcal))) {
        const energy = { ...fit, policy: "fit-original-session-kcal/v1", kind, api: absent ? "absent" : "matched" };
        if (validEnergy(energy, kind)) {
          const wrapped = Buffer.from(JSON.stringify({ v: 4, base: JSON.parse(bytes.toString()), energy }));
          if (wrapped.length <= syncLimits.bytesPerAcquisition) {
            bytes.fill(0);
            bytes = wrapped;
          } else wrapped.fill(0);
        }
      }
      return { state: "normalized", bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
    }
    if (legacy) {
      candidate = { ...candidate, type: source.typeKey };
      const reason = ineligible(candidate, window);
      if (reason) return { state: "skipped", reason };
      run = classifyGarminRunKind(candidate.type);
      kind = classifyGarminActivity(candidate.type);
    }
    if (run) {
      const screen = screenRunActivity(id, candidate.startMs, detail, candidate.type);
      if (screen.state === "refused") return { state: "skipped", reason: screen.reason };
      const { elapsedDuration: elapsed, duration: timer, distance: meters } = source.summaryDTO;
      if (!elapsed || !timer || !meters) return { state: "skipped", reason: "file_mismatch" };
      if (elapsed > runLimits.elapsedSeconds || meters > runLimits.distanceMeters)
        return { state: "skipped", reason: "over_limit" };
      const preferV1 = candidate.type === "running" && screen.local.sourceTimeZone === "America/New_York";
      const outcome = await decodeRunOriginal(await consume("fit"), deadline, signal,
        { kind: run, start: candidate.startMs, elapsed, timer, meters }, preferV1);
      if (outcome.state === "unavailable") throw new SyncFailure("decoder_unavailable");
      signal.throwIfAborted();
      if (outcome.state === "refused") return { state: "skipped", reason: outcome.reason === "limit" ? "over_limit"
        : outcome.reason === "file" ? "file_unsupported" : "file_mismatch" };
      if (outcome.state === "eligible") {
        if ((outcome.fit.detail.sessions[0].recordedDistanceM ?? 0) > runLimits.distanceMeters)
          return { state: "skipped", reason: "over_limit" };
        return roadBytes(outcome.fit, outcome.energy, stage);
      }
      const { structured, route, distanceSource } = outcome;
      const bytes = encodeRunDetail({ ...screen.local, kind: run, structured, route, distanceSource,
        correctedDistanceM: distanceSource === "corrected" ? meters : undefined }, outcome.detail);
      if (bytes.length > syncLimits.bytesPerAcquisition) return { state: "skipped", reason: "over_limit" };
      return stage(bytes, run, distanceSource === "file" ? outcome.energy : undefined);
    }
    if (!kind) return { state: "skipped", reason: "other_activity_type" };
    let screened = screenOrdinaryActivity(id, candidate.startMs, { detail, associated: Buffer.alloc(0) }, candidate.type);
    if (screened === "associated")
      screened = screenOrdinaryActivity(id, candidate.startMs, { detail, associated: await consume("associated") });
    if (typeof screened !== "string") return {
      state: "skipped",
      reason: screened.state === "ineligible" ? "manual_or_structured" : "identity_changed",
    };
    if (screened !== "fit") throw new SyncFailure("provider_unavailable");
    const { elapsedDuration: elapsed, duration: timer, distance: meters } = source.summaryDTO;
    if (kind !== "outdoor_run") {
      const refused = { state: "skipped", reason: "recording_unverified" } as const;
      if (!elapsed || !timer || (kind === "treadmill_run" && !meters)) return refused;
      const outcome = await decodeAddedOriginal(await consume("fit"), deadline, signal, {
        kind, start: candidate.startMs, elapsed, timer, meters,
      });
      signal.throwIfAborted();
      if (outcome.state !== "verified") return refused;
      const bytes = encodeAddedDetail(kind, outcome.detail);
      if (bytes.length > syncLimits.bytesPerAcquisition) return refused;
      return stage(bytes, kind, outcome.energy);
    }
    if (!elapsed || !timer || !meters) return { state: "skipped", reason: "outdoor_unverified" };
    const outcome = await decodeOwnerOriginal(await consume("fit"), deadline, signal, {
      start: candidate.startMs, elapsed, timer, meters,
    });
    signal.throwIfAborted();
    if (outcome.state !== "eligible") return { state: "skipped", reason: "outdoor_unverified" };
    return roadBytes(outcome.fit, outcome.energy, stage);
  } catch (error) {
    throw providerFailure(error, exchangingKey);
  } finally {
    for (const buffer of responses) buffer.fill(0);
  }

  function roadBytes(fit: import("../../src/lib/garmin/stagingCodec").GarminNormalizedResult,
    energy: SessionEnergy | undefined, stage: (bytes: Buffer, kind: MetricKind, fit?: SessionEnergy) => Acquisition): Acquisition {
    const normalized = serializeNormalizedFitDetail(fit.detail);
    const compact = encodeCompactWorkout({ workoutId: id, startMs: candidate.startMs },
      { workoutId: id, environment: "outdoor", manual: false, structured: false }, fit);
    const bytes = Buffer.from(JSON.stringify({ v: 1, compact: compact.toString("base64"), normalized }));
    if (bytes.length > syncLimits.bytesPerAcquisition) return { state: "skipped", reason: "outdoor_unverified" };
    return stage(bytes, "outdoor_run", energy);
  }
}

type Ordinary = Omit<Parameters<typeof createRunningVo2Sync>[0], "pullHealth">;
type Daily = {
  uid: string;
  policy: ProviderContext["policy"];
  credential(role: "discovery", signal: AbortSignal): Promise<ReturnType<ProviderPort["credential"]>>;
  sendOnce: ProviderPort["sendOnce"];
  publishHealth(days: GarminDailyHealth[], signal: AbortSignal): Promise<void>;
  running?: RunningWorker;
};

/** Actual worker composition. No optional source is registered in d27Main.
 * The extra capability lives only for the successful scheduled invocation. */
export function composeD27Sync(ports: Ordinary, daily: Daily) {
  return createRunningVo2Sync({ ...ports,
    async pullHealth(windows, signal, check, confirmed, attach) {
      const value = await trace.run("read_key", () => daily.credential("discovery", signal));
      try {
        const context = { enabled: () => !signal.aborted, now: ports.now ?? Date.now, policy: daily.policy };
        const source = attach && daily.running;
        const batches = await trace.run("garmin_token", () => pullDailyHealth(
          context, { credential: () => value, sendOnce: daily.sendOnce }, windows, signal,
          () => trace.run("sync_state", check), source && { uid: daily.uid, worker: source,
            offer: session => attach!({ access: source.access, db: source.db, live: source.live, session }) }));
        for (const days of publicationBatches(batches.flat())) {
          await check();
          await trace.run("publish_daily_health", () => daily.publishHealth(days, signal));
          confirmed(days[days.length - 1].date);
        }
        return batches.flat().map(day => day.date);
      } finally { value.continuityKey.fill(0); }
    },
  });
}
