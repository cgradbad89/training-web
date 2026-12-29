import { randomUUID, createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isAddedKind } from "../../src/lib/garmin/activityKinds";
import { parseStoredDetail } from "../../src/lib/garmin/d27Detail.server";
import { serializeNormalizedFitDetail } from "../../src/lib/garmin/fitNormalization";
import { requireR1 } from "../../src/lib/garmin/routineContracts.server";
import type { ProviderContext, ProviderPort } from "../../src/lib/garmin/routineProvider.server";
import { ineligible, syncLimits } from "../../src/lib/garmin/scheduledSync.server";
import type { scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import { acquireScheduled } from "../garmin-private-worker/d27Provider.mts";
import { decodeAddedOriginal, decodeOwnerOriginal, decodeRunOriginal } from "../garmin-private-worker/ordinaryFitDecode.mts";
import type { EvidenceRequest } from "./d27MetricsWorkflow.mts";

export async function verifiedArchive({ target, record, stored }: EvidenceRequest, archive: Buffer, signal: AbortSignal) {
  const { kind } = stored;
  const { startMs: start, timerSeconds: timer, elapsedSeconds: elapsed, distanceMeters } = record.summary;
  const cutoff = Date.now() + syncLimits.acquisitionElapsed;
  requireR1(target.energy === "original" && archive.length <= syncLimits.bytesPerAcquisition &&
    createHash("sha256").update(archive).digest("hex") === target.archiveSha256);
  const base = { start, timer, elapsed, meters: distanceMeters ?? 0 };
  const outcome = "v" in stored
    ? await decodeRunOriginal(archive, cutoff, signal, { ...base, kind: stored.kind })
    : "compact" in stored ? await decodeOwnerOriginal(archive, cutoff, signal, base)
      : await decodeAddedOriginal(archive, cutoff, signal, { ...base, kind: stored.kind });
  requireR1((outcome.state === "eligible" || outcome.state === "verified") && outcome.energy &&
    (!("v" in stored) || ("distanceSource" in outcome && "route" in outcome && "structured" in outcome &&
      outcome.distanceSource === "file" &&
      stored.distanceSource === "file" && stored.structured === outcome.structured && stored.route === outcome.route)));
  const detail = outcome.state === "eligible" ? outcome.fit.detail : outcome.detail;
  requireR1(serializeNormalizedFitDetail(detail) === serializeNormalizedFitDetail(stored.detail));
  return { ...outcome.energy, kind, policy: "fit-original-session-kcal/v1", api: "absent" } as const;
}

type Store = Pick<ReturnType<typeof scheduledSyncStore>, "read" | "reserveMetric" | "update" | "metricActivation">;
export async function reacquireMetric(request: EvidenceRequest, store: Store, context: ProviderContext,
  provider: ProviderPort, signal: AbortSignal) {
  const { target, row, record, operation, stored } = request;
  const lease = randomUUID();
  const allRuns = "v" in stored || !!row.backfillDate || "compact" in stored;
  const addedFromMs = isAddedKind(stored.kind) && !("v" in stored) ? await store.metricActivation() : undefined;
  const window = { allRuns, addedFromMs };
  requireR1(target.energy === "acquire" && !ineligible(row, window) && context.enabled());
  await store.reserveMetric(record.claim, row, operation, lease, context.enabled);
  try {
    async function check() {
      const state = await store.read();
      requireR1(context.enabled() && !state.paused && state.active?.id === lease &&
        state.active.until > context.now() && state.estimatedMicros <= syncLimits.stop);
    }
    const value = await acquireScheduled(context, provider, row, signal, check, window, [stored.kind]);
    requireR1(value.state === "normalized");
    try {
      const parsed = parseStoredDetail(value.bytes.toString(), row);
      const { energy, ...base } = parsed;
      requireR1(energy && isDeepStrictEqual(base, stored));
      await check();
      return energy;
    } finally { value.bytes.fill(0); }
  } finally {
    await store.update(state => { if (state.active?.id === lease) state.active = null; });
  }
}
