import { createHash } from "node:crypto";
import { GarminFailure } from "../../src/lib/garmin/execution";
import { activityId, readActivityDetail, readToken } from "../../src/lib/garmin/providerResponses";
import { discoveryPort, importPort, type ProviderPort } from "../../src/lib/garmin/routineProvider.server";
import { searchPages } from "../../src/lib/garmin/routineSearch.server";
import { ineligible, SyncFailure, syncLimits, type Candidate, type SkipReason } from "../../src/lib/garmin/scheduledSync.server";
import { serializeNormalizedFitDetail } from "../../src/lib/garmin/fitNormalization";
import { encodeCompactWorkout } from "./compactWorkoutEnvelope.mts";
import { acquisitionStepCaps } from "./acquisitionEvidence.mts";
import { decodeOwnerOriginal } from "./ordinaryFitDecode.mts";
import { screenOrdinaryActivity } from "./ownerAssessment.mts";
import { trace } from "./d27Trace.mts";

type ProviderContext = Parameters<typeof importPort>[0];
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

export async function discoverScheduled(context: ProviderContext, provider: ProviderPort, from: string,
  through: string, signal: AbortSignal, check: () => Promise<void>) {
  let exchangingKey = true;
  let retries = 0;
  const candidates = new Map<string, Candidate>();
  try {
    const port = discoveryPort(context, traced(provider, async () => {
      retries++;
      await new Promise(resolve => setTimeout(resolve, syncLimits.tokenRetryDelay));
      signal.throwIfAborted();
      await check();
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

export type Acquisition =
  | { state: "skipped"; reason: SkipReason }
  | { state: "normalized"; bytes: Buffer; sha256: string };
export async function acquireScheduled(context: ProviderContext, provider: ProviderPort,
  candidate: Candidate, parent: AbortSignal, check: () => Promise<void>): Promise<Acquisition> {
  const reason = ineligible(candidate);
  if (reason) return { state: "skipped", reason };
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
    let screened = screenOrdinaryActivity(id, candidate.startMs, { detail, associated: Buffer.alloc(0) });
    if (screened === "associated")
      screened = screenOrdinaryActivity(id, candidate.startMs, { detail, associated: await consume("associated") });
    if (typeof screened !== "string") return {
      state: "skipped",
      reason: screened.state === "ineligible" ? "manual_or_structured" : "identity_changed",
    };
    if (screened !== "fit") throw new SyncFailure("provider_unavailable");
    const { elapsedDuration: elapsed, duration: timer, distance: meters } = readActivityDetail(detail, id).summaryDTO;
    if (!elapsed || !timer || !meters) return { state: "skipped", reason: "outdoor_unverified" };
    const outcome = await decodeOwnerOriginal(await consume("fit"), deadline, signal, {
      start: candidate.startMs, elapsed, timer, meters,
    });
    signal.throwIfAborted();
    if (outcome.state !== "eligible") return { state: "skipped", reason: "outdoor_unverified" };
    const normalized = serializeNormalizedFitDetail(outcome.fit.detail);
    const compact = encodeCompactWorkout({ workoutId: id, startMs: candidate.startMs },
      { workoutId: id, environment: "outdoor", manual: false, structured: false }, outcome.fit);
    const bytes = Buffer.from(JSON.stringify({ v: 1, compact: compact.toString("base64"), normalized }));
    if (bytes.length > syncLimits.bytesPerAcquisition) return { state: "skipped", reason: "outdoor_unverified" };
    return { state: "normalized", bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  } catch (error) {
    throw providerFailure(error, exchangingKey);
  } finally {
    for (const buffer of responses) buffer.fill(0);
  }
}
