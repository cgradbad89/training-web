import { classifyGarminRunKind } from "../../src/lib/garmin/activityKinds";
import { maxClaimAttempts, runImportPolicy, SyncFailure,
  type Acquisition, type Candidate, type DelayReason, type SkipReason, type SyncOutcome } from "../../src/lib/garmin/scheduledSync.server";
import { retryableSkip, type Claim, type scheduledSyncStore } from "../../src/lib/garmin/scheduledSyncStore.server";
import type { StoredDetail, detailObjects } from "../../src/lib/garmin/d27Detail.server";

type Store = Pick<ReturnType<typeof scheduledSyncStore>, "existingClaim" | "changeClaim" | "claim">;
type Objects = Pick<ReturnType<typeof detailObjects>, "find" | "create">;
const skipped = (reason: SkipReason) => ({ state: "skipped", reason } as const);

/** Persist the entire list before reserving an acquisition. Recheck state on
 * settlement, including after a conditional change by the owner tool. */
export async function stageRun(store: Store, key: string, row: Candidate) {
  const prior = await store.existingClaim(key, row);
  if (prior?.state === "imported") return skipped("already_imported");
  if (prior?.state === "skipped" && !retryableSkip(prior, runImportPolicy))
    return skipped(prior.reason ?? "file_mismatch");
  if (prior && (prior.startMs !== row.startMs || (prior.type && row.type && prior.type !== row.type))) {
    await store.changeClaim(key, { ...row, startMs: prior.startMs }, prior.state,
      { state: "skipped", reason: "identity_changed", policy: runImportPolicy });
    return skipped("identity_changed");
  }
  if (row.backfillDate && prior && !prior.backfillDate && prior.state !== "skipped") {
    // Upgrade an unfinished ordinary claim without losing its prepared object.
    await store.changeClaim(key, row, prior.state, { ...prior, type: row.type, policy: runImportPolicy,
      backfillDate: row.backfillDate });
  } else if (!prior || prior.state === "skipped") {
    await store.changeClaim(key, row, prior?.state, { state: "retryable", type: row.type || prior?.type,
      backfillDate: row.backfillDate ?? prior?.backfillDate,
      attempts: prior?.attempts ?? 0, policy: runImportPolicy });
  }
  return { state: prior ? "queued" : "new" } as const;
}

interface Ports {
  store: Store;
  objects: Objects;
  check(): Promise<void>;
  reserve(): Promise<DelayReason | undefined>;
  recorded(startMs: number): Promise<boolean>;
  acquire(): Promise<Acquisition>;
  publish(object: StoredDetail): Promise<"published" | "overlap">;
}

export async function settleRun(key: string, row: Candidate, signal: AbortSignal,
  { store, objects, check, reserve, recorded, acquire, publish }: Ports): Promise<SyncOutcome> {
  const prior = await store.claim(key, row);
  if (!prior) throw new SyncFailure("pending_settlement");
  if (prior.state === "imported") return skipped("already_imported");
  if (prior.state === "skipped") return skipped(prior.reason ?? "file_mismatch");
  let state: Claim["state"] = prior.state;
  // Ordinary non-runs were first saved at acquisition, even if the result
  // was retryable without a counter. Staged runs can still be unattempted.
  const acquiredWorkout = prior.type && !classifyGarminRunKind(prior.type);
  let attempts = prior.attempts ?? (state === "retryable" && !acquiredWorkout ? 0 : 1);
  async function change(next: Omit<Claim, "id" | "startMs">) {
    await check();
    await store.changeClaim(key, row, state, { ...next, type: row.type || prior?.type, policy: runImportPolicy, attempts });
    state = next.state;
  }
  async function stop(reason: SkipReason) {
    const result = skipped(reason);
    await change(result);
    return result;
  }
  let object = prior.object;
  if (state === "awaiting_object") {
    if (!prior.sha256) throw new SyncFailure("pending_settlement");
    object = await objects.find(key, prior.sha256, signal);
    if (object) await change({ state: "prepared", object });
  }
  // Only a definite 404 permits reacquisition. Prepared receipts always replay
  // the same bytes, even when publication succeeded but its reply was lost.
  if (state === "prepared" && !object) throw new SyncFailure("pending_settlement");
  if (!object) {
    if (attempts >= maxClaimAttempts) return stop("attempts_exhausted");
    if (await recorded(row.startMs)) return stop("already_recorded");
    const reason = await reserve();
    if (reason) return { state: "deferred", reason };
    attempts++;
    await change({ state: "acquiring" });
    let value: Acquisition;
    try {
      value = await acquire();
    } catch (error) {
      if (attempts >= maxClaimAttempts) return stop("attempts_exhausted");
      await change({ state: "retryable" });
      throw error;
    }
    if (value.state === "skipped") {
      if (row.backfillDate && value.reason === "recording_unverified" && attempts < maxClaimAttempts) {
        await change({ state: "retryable" });
        return { state: "deferred", reason: "pending_settlement" };
      }
      return stop(value.reason);
    }
    const { bytes, sha256 } = value;
    try {
      await change({ state: "awaiting_object", sha256 });
      object = await objects.create(key, bytes, sha256, signal);
      await change({ state: "prepared", object });
    } finally { bytes.fill(0); }
  }
  await check();
  if (await publish(object) === "overlap") return stop("overlaps_workout");
  await change({ state: "imported" });
  return { state: "imported" };
}
