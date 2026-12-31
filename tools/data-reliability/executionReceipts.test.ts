// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGarminSync, initialDailyState, initialSyncState, scheduledRetryDue, SyncFailure,
  type DailySyncState, type SyncResult, type SyncState } from "@/lib/garmin/scheduledSync.server";
import { pilotTarget, runScheduledCapture, type CaptureResult, type StoredCapture } from "../race-validation/scheduled-capture";
import { executionReceipts } from "./executionReceipts";

const revision = "a".repeat(40);
const day = 86400000;
const slot = { job: "d27", scheduledAt: Date.parse("2026-12-23T14:07:00Z"), attempt: 1 } as const;
const race = { job: "half-marathon", scheduledAt: Date.parse("2027-02-20T17:00:00Z"), attempt: 1 } as const;
const book = () => executionReceipts("synthetic-only")!;
const iso = () => new Date(Date.now()).toISOString();
const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);
function outcome(status: SyncResult["status"] = "imported") {
  const ids = status === "imported" ? ["987654321"] : [];
  return {
    job: "d27" as const, result: { status, ranAt: iso(), importedActivityIds: ids, issues: [] } as SyncResult,
    verifiedImports: [...ids], workoutCheckpoint: true, daily: "not-due" as const, daysStored: 0,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(slot.scheduledAt);
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("External access denied"); }));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("execution evidence is distinct from scheduler transport", () => {
  it("stays absent for all default, live and request-supplied modes", () => {
    expect(executionReceipts()).toBeNull();
    for (const input of [true, "live", "on", { mode: "synthetic-only" }])
      expect(executionReceipts(input as "synthetic-only")).toBeNull();
  });

  it("can observe a scheduler acknowledgement while the receipt is missing or the attempt unfinished", () => {
    const b = book();
    expect(b.read(slot)).toMatchObject({ status: "missing", lastSuccessAt: null, delivery: "unknown" });
    expect(b.delivery(slot, "acknowledged")).toBe(true);
    expect(b.delivery(slot, "rejected")).toBe(false);
    expect(b.read(slot)).toMatchObject({ delivery: "acknowledged", status: "missing", lastSuccessAt: null });
    const first = b.start(slot, revision)!;
    expect(b.read(slot)?.status).toBe("running");
    expect(b.start(slot, revision)).toBeNull();
    tick(120000);
    expect(b.read(slot)?.status).toBe("unfinished");
    expect(first.finish(outcome(), 200)).toBe(true);
    expect(b.read(slot)).toMatchObject({ status: "interrupted", durationMs: 120000, reason: "timeout", lastSuccessAt: null });
  });

  it("records the revision, timing and matched publication, even when delivery is unknown", () => {
    const b = book();
    tick(1500);
    const attempt = b.start(slot, revision)!;
    const result = outcome();
    tick(3519);
    expect(attempt.finish(result, 200)).toBe(true);
    expect(attempt.finish(result, 500)).toBe(false);
    const first = b.read(slot)!;
    expect(first).toMatchObject({ ...slot, revision, status: "succeeded", reason: "verified", delivery: "unknown",
      startedAt: slot.scheduledAt + 1500, endedAt: Date.now(), durationMs: 3519, lastSuccessAt: Date.now(),
      responseCode: 200, counts: { imported: 1, published: 1 } });
    first.counts!.published = 100;
    expect(b.read(slot)?.counts?.published).toBe(1);
    expect(JSON.stringify(first)).not.toContain("987654321");
    expect(b.delivery(slot, "rejected")).toBe(true);
    expect(b.read(slot)?.status).toBe("succeeded");
  });

  it.each(["paused", "deferred", "failed", "nothing_new", "imported"] as const)(
    "does not promote HTTP 200 with %s and no verified output", status => {
      const b = book();
      expect(b.start(slot, revision)!.finish({ ...outcome(status), verifiedImports: [] }, 200)).toBe(true);
      expect(b.read(slot)).toMatchObject({ lastSuccessAt: null, responseCode: 200,
        status: status === "paused" ? "held" : status === "nothing_new" ? "no-eligible" : "failed" });
    });

  it("does not label a source conflict as an empty queue or a successful daily pull as a verified import", () => {
    const b = book();
    const result = outcome("nothing_new");
    result.result.issues.push({ id: "private", startMs: Date.now(), state: "skipped", reason: "identity_changed" });
    expect(b.start(slot, revision)!.finish({ ...result, daily: "verified", daysStored: 2 }, 200)).toBe(true);
    expect(b.read(slot)).toMatchObject({ daily: "verified", status: "partial", reason: "unverified",
      counts: { skipped: 1, daysStored: 2, published: 0 }, lastSuccessAt: null });
  });

  it("preserves previous success across partial, budget, replay and missing attempts", () => {
    const b = book();
    const ok = Date.now();
    b.start(slot, revision)!.finish(outcome(), 200);
    for (const reason of ["daily", "checkpoint", "budget", "replay", undefined]) {
      tick(day);
      const next = { ...slot, scheduledAt: Date.now() };
      if (reason) {
        const x = outcome(reason === "budget" ? "deferred" : reason === "replay" ? "nothing_new" : "imported");
        if (reason === "budget") x.result.errorCode = "budget_limit";
        if (reason === "replay") x.result.issues.push({ id: "private", startMs: ok, state: "skipped", reason: "already_imported" });
        b.start(next, revision)!.finish({ ...x, daily: reason === "daily" ? "failed" : "not-due",
          workoutCheckpoint: reason !== "checkpoint" }, 200);
      }
      expect(b.read(next)).toMatchObject({ lastSuccessAt: ok, status: !reason ? "missing" :
        reason === "budget" ? "failed" : reason === "replay" ? "duplicate" : "partial" });
      expect(b.read(next)?.reason).toBe(reason);
    }
    tick(2 * day);
    expect(b.read(slot)).toBeNull();
    expect(b.read({ ...slot, scheduledAt: Date.now() })?.lastSuccessAt).toBeNull();
  });

  it("rejects wrong, repeated and stale imports and sanitized unknown causes never enter the result", () => {
    const b = book();
    const attempt = b.start(slot, revision)!;
    for (const verifiedImports of [["123"], ["987654321", "987654321"]])
      expect(attempt.finish({ ...outcome(), verifiedImports }, 200)).toBe(false);
    const stale = outcome();
    stale.result.ranAt = new Date(Date.now() - 1).toISOString();
    expect(attempt.finish(stale, 200)).toBe(false);
    const x = outcome();
    x.result.errorCode = "raw-private-provider-diagnostic" as "provider_unavailable";
    expect(attempt.finish(x, 503)).toBe(true);
    expect(b.read(slot)).toMatchObject({ status: "partial", reason: "processing" });
    expect(JSON.stringify(b.read(slot))).not.toMatch(/private|987654321/);
  });

  it("follows the existing bounded scheduler decisions without adding a send, retry or clock delay", async () => {
    const b = book();
    const state = { ...initialSyncState(Date.now()), firstStarted: true, firstSettled: true, firstArmed: true,
      routineFromMs: Date.now(), paused: false, hourly: true };
    const daily = initialDailyState(Date.now());
    const discover = vi.fn(async () => { throw new SyncFailure("provider_unavailable"); });
    const pullHealth = vi.fn(async () => []);
    const settle = vi.fn();
    const run = createGarminSync({
      store: { async update<T>(fn: (s: SyncState, d: DailySyncState) => T) { return fn(state, daily); } },
      now: Date.now, discover, pullHealth, settle,
    });
    const responses = [];
    for (let attempt = 1; attempt <= 4; attempt++) {
      const target = { ...slot, attempt };
      const record = b.start(target, revision)!;
      const result = await run("scheduled", new AbortController().signal);
      const code = scheduledRetryDue(state, daily, result, Date.now()) ? 503 : 200;
      responses.push(code);
      expect(record.finish({ ...outcome("failed"), result, daily: attempt === 1 ? "nothing-new" : "not-due" }, code)).toBe(true);
      expect(b.read(target)).toMatchObject({ status: "failed", durationMs: 0, lastSuccessAt: null, responseCode: code });
      expect(b.start({ ...slot, attempt: attempt + 1 }, revision)).toBeNull();
      tick(600000);
    }
    expect(responses).toEqual([503, 503, 503, 200]);
    expect(discover).toHaveBeenCalledTimes(4);
    expect(pullHealth).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
    expect(b.start({ ...slot, attempt: 5 }, revision)).toBeNull();
  });

  it("matches Eastern summer and winter slots and rejects arbitrary schedules or revisions", () => {
    for (const at of ["2026-07-18T13:07:00Z", "2026-11-01T14:07:00Z", "2026-03-08T13:07:00Z"]) {
      vi.setSystemTime(Date.parse(at));
      const b = book();
      const current = { ...slot, scheduledAt: Date.now() };
      expect(b.start(current, "unknown")).toBeNull();
      expect(b.start({ ...current, attempt: 2 }, revision)).toBeNull();
      expect(b.start({ ...current, scheduledAt: Date.now() - 3600000 }, revision)).toBeNull();
      expect(b.start(current, revision)).toBeTruthy();
      tick(-1);
      expect(b.read(current)).toBeNull();
    }
  });
});

describe("half-marathon checkpoint and validation receipts", () => {
  beforeEach(() => { vi.setSystemTime(race.scheduledAt); });

  it("consumes the real synthetic checkpoint handler result including retry, abstention and duplicate", async () => {
    const b = book();
    const target = pilotTarget("synthetic", "fixture");
    const secret = "synthetic-test-string-never-deployed";
    const config = { enabled: true, target, secret, authorization: "fixture", codeRevision: revision,
      retry: { retries: 2, delaysMs: [5000, 20000], budgetMs: 120000 } };
    const artifacts = new Map<string, StoredCapture>();
    const create = vi.fn(async (name: string, artifact: unknown) => {
      artifacts.set(name, { generation: "123456789", createdAt: iso(), artifact });
      return "created" as const;
    });
    const readSource = vi.fn(async () => ({
      capturedAt: iso(), reference: "synthetic-private", counts: { workouts: 0, races: 0, overrides: 0 },
      coverage: { workouts: "complete", races: "complete", overrides: "complete", workoutsFrom: "2026-01-01", limitations: [] },
      inputs: { workouts: [], races: [], overrides: [] },
    })).mockRejectedValueOnce(Error("private"));
    const sleep = vi.fn(async (ms: number) => { tick(ms); });
    const ports = { now: iso, readSource, sleep, store: {
      verifyPolicy: async () => {}, read: async (name: string) => artifacts.get(name) ?? null, create,
    } };
    for (const hour of [17, 21]) {
      const scheduledAt = race.scheduledAt + (hour - 17) * 3600000;
      vi.setSystemTime(scheduledAt);
      const targetSlot = { ...race, scheduledAt };
      const attempt = b.start(targetSlot, revision)!;
      const result = await runScheduledCapture("Bearer " + secret, config, ports);
      expect(result.status).toBe(hour === 17 ? "abstained" : "duplicate");
      expect(attempt.finish({ job: race.job, checkpoints: [result], validation: { status: "off" } }, 200)).toBe(true);
      const r = b.read(targetSlot);
      expect(r).toMatchObject({ reason: hour === 17 ? "abstained" : "replay",
        counts: { persisted: hour === 17 ? 1 : 0, sourceRetries: hour === 17 ? 1 : 0 },
        durationMs: hour === 17 ? 5000 : 0, lastSuccessAt: race.scheduledAt + 5000 });
      expect(JSON.stringify(r)).not.toMatch(/private|123456789|Bearer|secret|fixture/);
    }
    expect(sleep).toHaveBeenCalledOnce();
    expect(readSource).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
  });

  it.each(["incomplete", "in_progress", "failed", "missed"] as const)(
    "keeps validation %s distinct from a successfully stored checkpoint", status => {
      const b = book();
      const attempt = b.start(race, revision)!;
      const checkpoints: CaptureResult[] = [{ status: "captured", generation: "11", createdAt: iso() }];
      expect(attempt.finish({ job: race.job, checkpoints, validation: { status, generation: "12" } }, 200)).toBe(true);
      expect(b.read(race)).toMatchObject({ status: "partial", validation: status, lastSuccessAt: null,
        counts: { checkpoints: 1, persisted: status === "incomplete" ? 2 : 1 } });
    });

  it("refuses to credit an unverified validation generation", () => {
    const b = book();
    expect(b.start(race, revision)!.finish({ job: race.job, checkpoints: [{ status: "idle" }],
      validation: { status: "complete" } }, 200)).toBe(true);
    expect(b.read(race)).toMatchObject({ status: "failed", validation: "unverified", lastSuccessAt: null });
  });

  it("separates a failed enrollment from successful siblings and refuses missing persistence proof", () => {
    const b = book();
    const attempt = b.start(race, revision)!;
    const checkpoints: CaptureResult[] = [{ status: "captured" }, { status: "failed", reason: "storage_failed" },
      { status: "abstained", generation: "11", createdAt: iso() }];
    expect(attempt.finish({ job: race.job, checkpoints, validation: { status: "complete", generation: "21" } }, 500)).toBe(true);
    expect(b.read(race)).toMatchObject({ status: "partial", reason: "unverified", counts: { failed: 2, persisted: 2 } });
  });

  it.each([13, 14, 17, 21])("tracks the UTC %i slot independently, including no eligible captures", hour => {
    const scheduledAt = race.scheduledAt + (hour - 17) * 3600000;
    vi.setSystemTime(scheduledAt);
    const b = book();
    const target = { ...race, scheduledAt };
    expect(b.start({ ...target, scheduledAt: scheduledAt - 60000 }, revision)).toBeNull();
    const attempt = b.start(target, revision)!;
    expect(attempt.finish({ job: race.job, checkpoints: [{ status: "idle" }], validation: { status: "idle" } }, 200)).toBe(true);
    expect(b.read(target)).toMatchObject({ status: "no-eligible", lastSuccessAt: null, counts: { persisted: 0 } });
  });

  it("rejects malformed or cross-job completions and records interruption separately", () => {
    const b = book();
    const attempt = b.start(race, revision)!;
    expect(attempt.finish(outcome(), 200)).toBe(false);
    expect(attempt.finish({ job: race.job, checkpoints: [], validation: { status: "idle" } }, 200)).toBe(false);
    expect(attempt.finish({ job: race.job, checkpoints: [{ status: "failed", attempts: 4 }], validation: { status: "off" } }, 500)).toBe(false);
    expect(attempt.finish({ job: race.job, interrupted: true }, null)).toBe(true);
    expect(b.read(race)).toMatchObject({ status: "interrupted", reason: "cancelled", responseCode: null });
  });
});
