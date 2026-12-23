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

export async function discoverScheduled(context: ProviderContext, provider: ProviderPort, from: string,
  through: string, signal: AbortSignal, check: () => Promise<void>) {
  let exchangingKey = true;
  const candidates = new Map<string, Candidate>();
  try {
    const port = discoveryPort(context, provider);
    await searchPages(port, from, port.principal === "production-discovery", through, signal, async (i, _cursor, bytes) => {
      if (bytes === undefined) {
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
  const port = importPort(context, provider);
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
