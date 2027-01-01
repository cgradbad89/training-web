import type { SyncResult } from "@/lib/garmin/scheduledSync.server";
// The worker source collector follows even type-only imports. Keep race
// sources out of its context and project only verified checkpoint fields.
export type CaptureResult = {
  status: "disabled" | "unauthorized" | "rejected" | "idle" | "captured" | "abstained" | "duplicate" | "missed" | "failed";
  attempts?: number; generation?: string; createdAt?: string;
};

type Job = "d27" | "half-marathon";
type Delivery = "acknowledged" | "rejected" | "unknown";
export type Slot = { job: Job; scheduledAt: number; attempt: number };
type D27 = {
  job: "d27";
  result: SyncResult;
  // Independently matched publication receipts for this attempt, never a
  // count inferred from the scheduler reply or the daily last-status cache.
  verifiedImports: string[];
  workoutCheckpoint: boolean;
  daily: "not-due" | "nothing-new" | "verified" | "failed" | "unknown";
  daysStored: number;
};
type Capture = {
  job: "half-marathon";
  // Internal per-enrollment outcomes after readback, before selecting the
  // primary HTTP status. The optional validation lane has its own disposition.
  checkpoints: CaptureResult[];
  validation: { status: "off" | "idle" | "complete" | "incomplete" | "duplicate" |
    "in_progress" | "missed" | "failed"; generation?: string };
};
export type Outcome = D27 | Capture | { job: Job; interrupted: true };
type Status = "succeeded" | "partial" | "failed" | "no-eligible" | "duplicate" | "held" | "interrupted";
type Reason = "verified" | "none-due" | "replay" | "unverified" | "paused" | "budget" | "deferred" |
  "daily" | "checkpoint" | "abstained" | "incomplete" | "in-progress" | "timeout" | "cancelled" | "processing";

export function emptyCounts() {
  return { imported: 0, published: 0, skipped: 0, deferred: 0, daysStored: 0,
    checkpoints: 0, persisted: 0, abstained: 0, duplicates: 0, failed: 0, sourceRetries: 0 };
}
type Counts = ReturnType<typeof emptyCounts>;
type Summary = { status: Status; reason: Reason; counts: Counts;
  daily?: D27["daily"]; validation?: Capture["validation"]["status"] | "unverified" };
type Start = { revision: string; startedAt: number };
export type End = Summary & { endedAt: number; durationMs: number; responseCode: number | null };
type Entry = Slot & { delivery: Delivery; start?: Start; end?: End };

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid receipt");
}

function d27(input: D27, start: number, end: number): Summary {
  const { result, verifiedImports, workoutCheckpoint, daily, daysStored } = input;
  const ids = result.importedActivityIds;
  const ranAt = Date.parse(result.ranAt);
  check(ranAt >= start && ranAt <= end);
  check(["imported", "nothing_new", "paused", "deferred", "failed"].includes(result.status));
  check(typeof workoutCheckpoint === "boolean" &&
    ["not-due", "nothing-new", "verified", "failed", "unknown"].includes(daily));
  check(Number.isSafeInteger(daysStored) && daysStored >= 0 && daysStored <= 124 &&
    (daily === "verified") === (daysStored > 0));
  check(Array.isArray(ids) && ids.length <= 80 && Object.keys(ids).length === ids.length && new Set(ids).size === ids.length &&
    Array.from(ids).every(id => typeof id === "string" && /^[1-9]\d{0,18}$/.test(id)) &&
    (result.status === "imported") === (ids.length > 0));
  check(Array.isArray(verifiedImports) && verifiedImports.length <= ids.length &&
    new Set(verifiedImports).size === verifiedImports.length && Array.from(verifiedImports).every(id => ids.includes(id)));
  check(Array.isArray(result.issues) && result.issues.length <= 80);
  const counts = { ...emptyCounts(), imported: ids.length, published: verifiedImports.length, daysStored };
  let unresolved = false;
  for (const issue of result.issues) {
    check(issue.state === "skipped" || issue.state === "deferred");
    counts[issue.state]++;
    if (issue.state === "skipped" && ["identity_changed", "file_mismatch", "over_limit", "attempts_exhausted"]
      .includes(issue.reason)) unresolved = true;
    if (issue.state === "skipped" && issue.reason === "already_imported") counts.duplicates++;
  }
  const work = counts.published + daysStored > 0;
  if (result.status === "paused") {
    check(!work);
    return { status: "held", reason: "paused", counts };
  }
  const failure = (reason: Reason): Summary => ({ status: work ? "partial" : "failed", reason, counts });
  if (unresolved || counts.published !== counts.imported) return failure("unverified");
  if (result.errorCode === "budget_limit") return failure("budget");
  if (result.status === "deferred" || counts.deferred) return failure("deferred");
  if (result.status === "failed" || result.errorCode !== undefined) return failure("processing");
  if (!workoutCheckpoint) return failure("checkpoint");
  if (daily === "unknown" || daily === "failed") return failure("daily");
  if (work) return { status: "succeeded", reason: "verified", counts };
  return counts.duplicates ? { status: "duplicate", reason: "replay", counts } :
    { status: "no-eligible", reason: "none-due", counts };
}

function capture(input: Capture, start: number, end: number): Summary {
  const counts = emptyCounts();
  const { checkpoints, validation } = input;
  check(Array.isArray(checkpoints) && checkpoints.length > 0 && checkpoints.length <= 32);
  let incomplete = false;
  function generation(value: unknown) {
    return typeof value === "string" && /^[1-9]\d{0,29}$/.test(value);
  }
  for (const checkpoint of checkpoints) {
    const { status, attempts = 1 } = checkpoint;
    check(Number.isSafeInteger(attempts) && attempts >= 1 && attempts <= 3);
    counts.sourceRetries += attempts - 1;
    if (status === "idle") continue;
    counts.checkpoints++;
    if (status === "captured" || status === "abstained" || status === "duplicate") {
      const created = Date.parse(checkpoint.createdAt ?? "");
      if (!generation(checkpoint.generation) || !Number.isFinite(created) || created > end ||
          (status !== "duplicate" && created < start)) { counts.failed++; continue; }
      if (status === "duplicate") counts.duplicates++;
      else counts.persisted++;
      if (status === "abstained") counts.abstained++;
    } else {
      check(["failed", "missed", "rejected", "unauthorized", "disabled"].includes(status));
      counts.failed++;
    }
  }
  const v = validation.status;
  if (v === "complete" || v === "incomplete" || v === "duplicate") {
    if (!generation(validation.generation)) {
      counts.failed++;
      return { status: counts.persisted || counts.duplicates ? "partial" : "failed",
        reason: "unverified", counts, validation: "unverified" };
    }
    if (v === "duplicate") counts.duplicates++;
    else { counts.persisted++; incomplete = v === "incomplete"; }
  } else if (v === "in_progress") counts.deferred++;
  else if (v === "missed" || v === "failed") counts.failed++;
  else check(v === "off" || v === "idle");
  const lane = { counts, validation: v };
  if (counts.failed || counts.deferred || incomplete) {
    return { status: counts.persisted || counts.duplicates ? "partial" : counts.failed ? "failed" : "held",
      reason: counts.failed ? "unverified" : counts.deferred ? "in-progress" : "incomplete", ...lane };
  }
  if (counts.persisted) return { status: "succeeded", reason: counts.abstained ? "abstained" : "verified", ...lane };
  return counts.duplicates ? { status: "duplicate", reason: "replay", ...lane } :
    { status: "no-eligible", reason: "none-due", ...lane };
}

const day = 86400000;
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export const duration = (job: Job) => job === "d27" ? 120000 : 300000;
const key = (slot: Slot) => [slot.job, slot.scheduledAt, slot.attempt].join("/");

export function validSlot({ job, scheduledAt, attempt }: Slot) {
  if (!Number.isSafeInteger(scheduledAt) || scheduledAt <= 0 || scheduledAt > 8640000000000000 ||
      scheduledAt % 60000 || !Number.isSafeInteger(attempt) || attempt < 1) return false;
  if (job === "d27") return attempt <= 4 && eastern.format(scheduledAt) === "09:07";
  return job === "half-marathon" && attempt === 1 &&
    scheduledAt % 3600000 === 0 && [13, 14, 17, 21].includes(new Date(scheduledAt).getUTCHours());
}

/** Shared projection for both synthetic stores. Never persist the inputs. */
export function completion(outcome: Outcome, responseCode: number | null, now: number, end: number): End {
  check(Number.isSafeInteger(now) && Number.isSafeInteger(end) && now <= end);
  check(responseCode === null || (Number.isSafeInteger(responseCode) && responseCode >= 100 && responseCode <= 599));
  const durationMs = end - now;
  const timeout = durationMs >= duration(outcome.job);
  const summary: Summary = timeout || "interrupted" in outcome ?
    { status: "interrupted", reason: timeout ? "timeout" : "cancelled", counts: emptyCounts() } :
    outcome.job === "d27" ? { ...d27(outcome, now, end), daily: outcome.daily } : capture(outcome, now, end);
  return { ...summary, endedAt: end, durationMs, responseCode };
}

/** Unwired simulation. No handler import, timer, status fetch, logger or
 * persisted collection. Discard after seven days by scheduled instant, with
 * a hard bound covering eight calendar dates across a DST transition. */
export function executionReceipts(mode?: "synthetic-only") {
  if (mode !== "synthetic-only") return null;
  const entries = new Map<string, Entry>();
  let last = 0;
  function clock() {
    const now = Date.now();
    check(Number.isSafeInteger(now) && now >= last);
    last = now;
    for (const [id, row] of entries) if (row.scheduledAt <= now - 7 * day) entries.delete(id);
    return now;
  }
  function select(slot: Slot, now: number) {
    check(validSlot(slot) && slot.scheduledAt <= now && slot.scheduledAt > now - 7 * day);
    const { job, scheduledAt, attempt } = slot;
    const id = key(slot);
    const existing = entries.get(id);
    if (existing) return existing;
    check(entries.size < 64);
    const row: Entry = { job, scheduledAt, attempt, delivery: "unknown" };
    entries.set(id, row);
    return row;
  }

  // No wrapping, delaying, retrying or changing an underlying handler.
  function start(slot: Slot, revision: string) {
    try {
      const now = clock();
      check(typeof revision === "string" && /^[0-9a-f]{40}$/.test(revision));
      check(validSlot(slot) && now - slot.scheduledAt < (slot.job === "d27" ? 4 * 3600000 : 3600000));
      if (slot.attempt > 1) {
        const previous = entries.get(key({ ...slot, attempt: slot.attempt - 1 }));
        check(previous?.start && now - previous.start.startedAt >= 600000);
        check(!previous.end || previous.end.responseCode === 503 || previous.delivery === "rejected" ||
          previous.end.status === "interrupted");
      }
      const entry = select(slot, now);
      if (entry.start) return null;
      entry.start = { startedAt: now, revision };
      return Object.freeze({
        finish(outcome: Outcome, responseCode: number | null) {
          try {
            const end = clock();
            check(entries.get(key(entry)) === entry && !entry.end && outcome.job === entry.job);
            entry.end = completion(outcome, responseCode, now, end);
            return true;
          } catch { return false; }
        },
      });
    } catch { return null; }
  }

  // Trusted delivery observation is independent of the worker's reply and
  // may exist without any processing evidence. Never infer it from HTTP 200.
  function delivery(slot: Slot, observed: Exclude<Delivery, "unknown">) {
    try {
      check(observed === "acknowledged" || observed === "rejected");
      const entry = select(slot, clock());
      if (entry.delivery !== "unknown" && entry.delivery !== observed) return false;
      entry.delivery = observed;
      return true;
    } catch { return false; }
  }

  function read(slot: Slot) {
    try {
      const now = clock();
      check(validSlot(slot) && slot.scheduledAt <= now && slot.scheduledAt > now - 7 * day);
      const row = entries.get(key(slot));
      let lastSuccessAt: number | null = null;
      for (const entry of entries.values()) {
        if (entry.job === slot.job && entry.end?.status === "succeeded")
          lastSuccessAt = Math.max(lastSuccessAt ?? 0, entry.end.endedAt);
      }
      const status = row?.end?.status ?? (!row?.start ? "missing" :
        now - row.start.startedAt >= duration(row.job) ? "unfinished" : "running");
      return structuredClone({ synthetic: true, job: slot.job, scheduledAt: slot.scheduledAt,
        attempt: slot.attempt, delivery: row?.delivery ?? "unknown", ...row?.start, ...row?.end, status, lastSuccessAt });
    } catch { return null; }
  }

  return Object.freeze({ start, delivery, read });
}
