// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  allRunsEnabled, ineligible, planScan, type BackfillState, addedKindsEnabled, claimAfterSkip, createGarminSync, firstActivity, initialDailyState, initialSyncState, rollCalendar, scheduledRetryDue, SyncFailure,
  syncLimits, type Candidate, type DailySyncState, type HealthWindow, type SyncState,
} from "../scheduledSync.server";

const start = Date.parse("2026-12-23T17:00:00Z");
const candidate: Candidate = { id: "25474794652", startMs: start + 60_000, type: "running" };
const signal = new AbortController().signal;

function harness(ready = true, addedKindsFrom?: () => Promise<number | undefined>) {
  let now = start;
  const state = initialSyncState(now);
  if (ready) Object.assign(state, { firstArmed: true, firstStarted: true, firstSettled: true, routineFromMs: start,
    paused: false, hourly: true });
  const daily = initialDailyState(now);
  const store = { async update<T>(apply: (s: SyncState, d: DailySyncState) => T) { return apply(state, daily); } };
  const discover = vi.fn(async (_from: string, _through: string) => [candidate]);
  const decided = new Set<string>();
  const settle = vi.fn(async (row: Candidate, reserve: () => Promise<string | undefined>) => {
    if (decided.has(row.id)) return { state: "skipped", reason: "already_imported" } as const;
    if (await reserve()) return { state: "deferred", reason: "acquisition_limit" } as const;
    decided.add(row.id);
    return { state: "imported" } as const;
  });
  const pullHealth = vi.fn(async (windows: HealthWindow[]) => windows.map(window => window.endDate));
  const run = createGarminSync({ store, now: () => now, discover, settle, pullHealth, addedKindsFrom });
  const scheduled = async () => {
    const result = await run("scheduled", signal);
    return { result, retry: scheduledRetryDue(state, daily, result, now) };
  };
  return { state, daily, run, scheduled, discover, settle, pullHealth, advance: (ms: number) => { now += ms; } };
}

describe("D27 bounded sync", () => {
  it("imports only the armed first workout and keeps normal sync paused", async () => {
    const { state, run, discover, settle } = harness(false);
    expect(await run("one_time", signal)).toMatchObject({ status: "paused" });
    expect(await run("scheduled", signal)).toMatchObject({ errorCode: "first_import_required" });
    state.firstArmed = true;
    expect(await run("one_time", signal)).toMatchObject({ status: "imported", importedActivityIds: [firstActivity.id] });
    expect(await run("one_time", signal)).toMatchObject({ status: "paused" });
    expect(settle).toHaveBeenCalledTimes(1);
    expect(discover).not.toHaveBeenCalled();
    expect(state).toMatchObject({ firstSettled: true, paused: true, hourly: false });
  });

  it("serializes manual and scheduled entry and gives a prior publication no new debit", async () => {
    const { state, run, discover, advance } = harness();
    let release!: (rows: Candidate[]) => void;
    discover.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const manual = run("manual", signal);
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await run("scheduled", signal)).toMatchObject({ errorCode: "already_running" });
    release([candidate]);
    expect(await manual).toMatchObject({ status: "imported" });
    advance(3_600_000);
    expect(await run("scheduled", signal)).toMatchObject({ status: "nothing_new",
      issues: [{ id: candidate.id, reason: "already_imported" }] });
    expect(state.dayAcquisitions).toBe(1);
  });

  it("keeps the cutoff and both exceptions without sending an acquisition", async () => {
    const { run, discover, settle } = harness();
    discover.mockResolvedValueOnce([
      { ...candidate, id: "25474549910" }, { ...candidate, id: "25443734995" },
      { ...candidate, id: "454", startMs: Date.parse("2026-12-22T14:10:05.309Z") },
      { ...candidate, id: "455", type: "treadmill_running" },
    ]);
    const result = await run("scheduled", signal);
    expect(result.issues.map(issue => issue.reason)).toEqual(["before_cutoff", "excluded", "excluded", "other_activity_type"]);
    expect(settle).not.toHaveBeenCalled();
  });

  it("leaves the checkpoint on incomplete or failed discovery and catches up the missed days in one check", async () => {
    const { state, run, discover, advance } = harness();
    advance(3 * 86_400_000);
    discover.mockRejectedValueOnce(new SyncFailure("incomplete_discovery")).mockResolvedValueOnce([]);
    expect(await run("scheduled", signal)).toMatchObject({ errorCode: "incomplete_discovery" });
    expect(state.scanDate).toBe("2026-12-23");
    advance(3_600_000);
    await run("scheduled", signal);
    expect(discover).toHaveBeenLastCalledWith("2026-12-23", "2026-12-26", expect.any(AbortSignal), expect.any(Function));
    expect(state.scanDate).toBe("2026-12-25");
  });

  it("stays current on one check a day and works through a long backlog a week at a time", async () => {
    const { state, run, discover, advance } = harness();
    discover.mockResolvedValue([]);
    for (let i = 0; i < 4; i++) {
      await run("scheduled", signal);
      advance(86_400_000);
    }
    expect(discover.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ["2026-12-23", "2026-12-23"], ["2026-12-22", "2026-12-24"], ["2026-12-23", "2026-12-25"], ["2026-12-24", "2026-12-26"],
    ]);
    advance(16 * 86_400_000);
    await run("scheduled", signal);
    expect(discover).toHaveBeenLastCalledWith("2026-12-25", "2026-12-31", expect.any(AbortSignal), expect.any(Function));
    expect(state.scanDate).toBe("2027-01-01");
  });

  it.each(["credential_expired", "provider_unavailable", "provider_rate_limited"] as const)(
    "persists the actual provider outcome %s and clears the lock", async code => {
      const { state, run, discover, settle } = harness();
      discover.mockRejectedValueOnce(new SyncFailure(code));
      expect(await run("scheduled", signal)).toMatchObject({ status: "failed", errorCode: code });
      expect(state.last?.errorCode).toBe(code);
      expect(state.active).toBeNull();
      expect(settle).not.toHaveBeenCalled();
    },
  );

  it("stops new work while paused or over budget and resets on the Eastern calendar month", async () => {
    const { state, run, discover } = harness();
    state.paused = true;
    expect(await run("manual", signal)).toMatchObject({ status: "paused" });
    state.paused = false;
    state.estimatedMicros = syncLimits.stop;
    expect(await run("manual", signal)).toMatchObject({ errorCode: "budget_limit" });
    expect(discover).not.toHaveBeenCalled();
    state.storageBytes = 100;
    rollCalendar(state, Date.parse("2027-01-01T04:59:59Z"));
    expect(state.estimatedMicros).toBe(syncLimits.stop);
    rollCalendar(state, Date.parse("2027-01-01T05:00:00Z"));
    expect(state).toMatchObject({ month: "2027-01", estimatedMicros: syncLimits.minimumMonthlyReserve, storageBytes: 100 });
  });
});

describe("once-a-day schedule", () => {
  it("runs workouts and daily health once a day, whatever calls it again", async () => {
    const { state, daily, scheduled, discover, pullHealth, advance } = harness();
    expect(await scheduled()).toMatchObject({ result: { status: "imported" }, retry: false });
    advance(3_600_000);
    expect(await scheduled()).toMatchObject({ result: { status: "paused" }, retry: false });
    expect([discover.mock.calls.length, pullHealth.mock.calls.length, daily.scheduledAttempts]).toEqual([1, 1, 1]);
    expect(state.active).toBeNull();
    advance(86_400_000);
    await scheduled();
    expect([discover.mock.calls.length, pullHealth.mock.calls.length]).toEqual([2, 2]);
  });

  it("retries a failed workout check the same day without pulling daily health again", async () => {
    const { scheduled, discover, pullHealth, advance } = harness();
    discover.mockRejectedValueOnce(new SyncFailure("provider_unavailable"));
    expect((await scheduled()).retry).toBe(true);
    advance(600_000);
    expect(await scheduled()).toMatchObject({ result: { status: "imported" }, retry: false });
    expect([discover.mock.calls.length, pullHealth.mock.calls.length]).toEqual([2, 1]);
  });

  it("stops retrying after four attempts in one day", async () => {
    const { daily, scheduled, discover, advance } = harness();
    discover.mockRejectedValue(new SyncFailure("provider_unavailable"));
    const retries = [];
    for (let i = 0; i < 6; i++) {
      retries.push((await scheduled()).retry);
      advance(600_000);
    }
    expect(retries).toEqual([true, true, true, false, false, false]);
    expect([discover.mock.calls.length, daily.scheduledAttempts]).toEqual([4, 4]);
  });

  it("does not retry what another attempt cannot fix, or while paused", async () => {
    const rejected = harness();
    rejected.discover.mockRejectedValueOnce(new SyncFailure("credential_expired"));
    rejected.pullHealth.mockRejectedValueOnce(new SyncFailure("credential_expired"));
    expect((await rejected.scheduled()).retry).toBe(false);
    const paused = harness();
    paused.state.paused = true;
    expect(await paused.scheduled()).toMatchObject({ result: { status: "paused" }, retry: false });
    expect(paused.pullHealth).not.toHaveBeenCalled();
  });

  it("asks for a retry when Sync Now holds the lock, and Sync Now does not replace the scheduled run", async () => {
    const { state, scheduled, run, discover, advance } = harness();
    state.active = { id: "other", until: start + 60_000 };
    expect(await scheduled()).toMatchObject({ result: { errorCode: "already_running" }, retry: true });
    advance(120_000);
    await run("manual", signal);
    await scheduled();
    expect(discover).toHaveBeenCalledTimes(2);
  });
});

describe("import limits", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => ({ ...candidate, id: String(9000 + i), startMs: start + i }));

  it("imports six activities in one check and leaves the seventh to the daily cap", async () => {
    const { state, scheduled, discover, settle } = harness();
    discover.mockResolvedValue(many(7));
    const { result, retry } = await scheduled();
    expect(result.importedActivityIds).toHaveLength(6);
    expect(result.issues).toMatchObject([{ id: "9006", state: "deferred", reason: "acquisition_limit" }]);
    expect(settle).toHaveBeenCalledTimes(7);
    expect([state.dayAcquisitions, retry]).toEqual([6, false]);
  });

  it("still counts imports from earlier checks against the daily cap", async () => {
    const { state, run, discover } = harness();
    state.dayAcquisitions = 4;
    discover.mockResolvedValue(many(6));
    expect((await run("manual", signal)).importedActivityIds).toHaveLength(2);
    expect(state.dayAcquisitions).toBe(6);
  });

  it("starts no import it cannot finish, and the retry imports the rest", async () => {
    const { state, scheduled, discover, settle, advance } = harness();
    discover.mockResolvedValue(many(6));
    const original = settle.getMockImplementation()!;
    settle.mockImplementation(async (row, reserve) => {
      const outcome = await original(row, reserve);
      if (outcome.state === "imported") advance(20_000);
      return outcome;
    });
    const first = await scheduled();
    expect([first.result.importedActivityIds.length, first.retry]).toEqual([4, true]);
    advance(600_000);
    const second = await scheduled();
    expect([second.result.importedActivityIds.length, second.retry, state.dayAcquisitions]).toEqual([2, false, 6]);
  });
});

describe("daily health pulls", () => {
  it("pulls with Sync Now as well, from the cutover first and then the last three days", async () => {
    const { daily, run, scheduled, pullHealth, advance } = harness();
    await run("manual", signal);
    expect(pullHealth.mock.calls[0][0]).toEqual([{ startDate: "2026-11-30", endDate: "2026-12-23" }]);
    expect(daily).toMatchObject({ newestStored: "2026-12-23", last: { status: "stored", days: 1 } });
    advance(86_400_000);
    await scheduled();
    expect(pullHealth.mock.calls[1][0]).toEqual([{ startDate: "2026-12-22", endDate: "2026-12-24" }]);
  });

  it("keeps the workout outcome when the pull fails, and retries only the pull", async () => {
    const { state, daily, scheduled, discover, pullHealth, advance } = harness();
    pullHealth.mockRejectedValueOnce(new SyncFailure("provider_rate_limited"));
    const first = await scheduled();
    expect(first).toMatchObject({ result: { status: "imported", importedActivityIds: [candidate.id] }, retry: true });
    expect(first.result.errorCode).toBeUndefined();
    expect(state).toMatchObject({ active: null, last: { status: "imported" } });
    expect(daily).toMatchObject({ newestStored: null, last: { status: "failed", errorCode: "provider_rate_limited" } });
    advance(600_000);
    expect((await scheduled()).retry).toBe(false);
    expect([discover.mock.calls.length, pullHealth.mock.calls.length]).toEqual([1, 2]);
    expect(state.last).toMatchObject({ status: "imported" });
  });

  it("still pulls when the workout check fails", async () => {
    const { daily, run, discover } = harness();
    discover.mockRejectedValueOnce(new SyncFailure("provider_unavailable"));
    expect(await run("manual", signal)).toMatchObject({ status: "failed" });
    expect(daily.last?.status).toBe("stored");
  });

  it("uses its own counter and reserve, never the acquisition caps", async () => {
    const { state, daily, run, discover } = harness();
    discover.mockResolvedValue([]);
    state.dayAcquisitions = syncLimits.dailyAcquisitions;
    state.monthAcquisitions = syncLimits.monthlyAcquisitions;
    const before = state.estimatedMicros;
    await run("manual", signal);
    expect(daily).toMatchObject({ dayPulls: 1, monthPulls: 1, last: { status: "stored" } });
    expect([state.dayAcquisitions, state.monthAcquisitions]).toEqual([6, 100]);
    expect(state.estimatedMicros - before).toBe(syncLimits.discoveryReserve + syncLimits.healthReserve);
  });

  it("obeys the budget stop and gives workouts the last of the budget", async () => {
    const { state, run, discover, pullHealth, advance } = harness();
    discover.mockResolvedValue([]);
    state.estimatedMicros = syncLimits.stop - syncLimits.discoveryReserve;
    await run("manual", signal);
    expect([discover.mock.calls.length, pullHealth.mock.calls.length, state.estimatedMicros]).toEqual([1, 0, syncLimits.stop]);
    advance(syncLimits.manualCooldown);
    expect(await run("manual", signal)).toMatchObject({ errorCode: "budget_limit" });
    expect(pullHealth).not.toHaveBeenCalled();
  });

  it("splits a long first range and bounds one pull", async () => {
    const { daily, run, pullHealth, advance } = harness();
    advance(150 * 86_400_000);
    pullHealth.mockResolvedValueOnce([]);
    await run("manual", signal);
    const windows = pullHealth.mock.calls[0][0];
    expect(windows).toHaveLength(syncLimits.healthWindows);
    expect(windows[1].startDate).toBe("2026-12-31");
    expect(daily.newestStored).toBe(windows[3].endDate);
  });
});

describe("the treadmill, strength and Pilates switch", () => {
  const rows = (): Candidate[] => [
    { id: "501", startMs: start + 1_000, type: "treadmill_running" }, { id: "502", startMs: start + 2_000, type: "strength_training" },
    { id: "503", startMs: start + 3_000, type: "pilates" }, { id: "504", startMs: start + 4_000, type: "yoga" },
    { id: "505", startMs: start + 5_000, type: "running" },
  ];
  const on = async () => start;

  it("reads only on as on and refuses anything unclear", () => {
    expect([undefined, "", "off", "on"].map(addedKindsEnabled)).toEqual([false, false, false, true]);
    expect(() => addedKindsEnabled("true")).toThrow();
  });

  it.each([["without the switch", undefined], ["with the switch off", async () => undefined]])(
    "matches today's result %s", async (_name, port) => {
      const { run, state, discover, settle } = harness(true, port);
      discover.mockResolvedValueOnce(rows());
      expect(await run("scheduled", signal)).toEqual({
        status: "imported", importedActivityIds: ["505"], ranAt: new Date(start).toISOString(),
        issues: rows().slice(0, 4).map(({ id, startMs }) => ({ id, startMs, state: "skipped", reason: "other_activity_type" })),
      });
      // settle is the only place that stores a claim, so nothing was refused for good.
      expect(settle.mock.calls.map(([row]) => row.id)).toEqual(["505"]);
      expect(state.dayAcquisitions).toBe(1);
    });

  it("imports the three kinds after outdoor runs and keeps other types skipped", async () => {
    const { run, discover, settle } = harness(true, on);
    discover.mockResolvedValueOnce(rows());
    const result = await run("scheduled", signal);
    expect(settle.mock.calls.map(([row]) => row.id)).toEqual(["505", "501", "502", "503"]);
    expect(result.importedActivityIds).toEqual(["505", "501", "502", "503"]);
    expect(result.issues).toMatchObject([{ id: "504", state: "skipped", reason: "other_activity_type" }]);
  });

  it("does not import what started before the switch was first turned on", async () => {
    const { run, discover, settle } = harness(true, async () => start + 2_500);
    discover.mockResolvedValueOnce(rows());
    const { issues } = await run("scheduled", signal);
    expect(settle.mock.calls.map(([row]) => row.id)).toEqual(["505", "503"]);
    expect(issues.filter(issue => issue.reason === "before_activation").map(issue => issue.id)).toEqual(["501", "502"]);
  });

  it("reports one failing activity and still imports the others and pulls daily health", async () => {
    const { run, state, daily, discover, settle, pullHealth } = harness(true, on);
    discover.mockResolvedValueOnce(rows());
    const settled = settle.getMockImplementation()!;
    settle.mockImplementation(async (row, reserve) => {
      if (row.id === "501") throw Error("invented failure");
      return settled(row, reserve);
    });
    const result = await run("scheduled", signal);
    expect(result).toMatchObject({ status: "imported", importedActivityIds: ["505", "502", "503"] });
    expect(result.issues).toContainEqual({ id: "501", startMs: start + 1_000, state: "deferred", reason: "pending_settlement" });
    expect(pullHealth).toHaveBeenCalledOnce();
    expect(daily).toMatchObject({ healthDone: true, workoutsDone: false });
    // Held for a retry, because the failure is recent.
    expect(state.scanDate).toBe("2026-12-23");
  });

  it("stops holding the checkpoint for an activity that keeps failing", async () => {
    const { run, state, discover, settle, advance } = harness(true, on);
    const failing = [rows()[1]];
    settle.mockResolvedValue({ state: "deferred", reason: "provider_unavailable" } as never);
    discover.mockResolvedValue(failing);
    advance(2 * 86_400_000);
    await run("scheduled", signal);
    expect(state.scanDate).toBe("2026-12-23");
    advance(2 * 86_400_000);
    const result = await run("scheduled", signal);
    expect(state.scanDate).toBe("2026-12-26");
    expect(result.issues).toMatchObject([{ id: "502", state: "deferred" }]);
    // An outdoor run still holds it, as before.
    discover.mockResolvedValue([{ ...failing[0], type: "running" }]);
    advance(86_400_000);
    await run("scheduled", signal);
    expect(state.scanDate).toBe("2026-12-26");
  });

  it("keeps holding for an import limit, however old the activity is", async () => {
    const { run, state, discover, settle, advance } = harness(true, on);
    settle.mockResolvedValue({ state: "deferred", reason: "acquisition_limit" } as never);
    discover.mockResolvedValue([rows()[1]]);
    advance(5 * 86_400_000);
    await run("scheduled", signal);
    expect(state.scanDate).toBe("2026-12-23");
  });

  it("imports outdoor runs when the switch start time cannot be read", async () => {
    const { run, discover, settle } = harness(true, async () => { throw Error("invented outage"); });
    discover.mockResolvedValueOnce(rows());
    const result = await run("scheduled", signal);
    expect(settle.mock.calls.map(([row]) => row.id)).toEqual(["505"]);
    expect(result.issues.filter(issue => issue.state === "deferred").map(issue => issue.id)).toEqual(["501", "502", "503"]);
  });

  it("keeps a refused added kind open and an outdoor refusal final", () => {
    expect(claimAfterSkip(rows()[1], "recording_unverified")).toEqual({ state: "retryable" });
    expect(claimAfterSkip(rows()[4], "outdoor_unverified")).toEqual({ state: "skipped", reason: "outdoor_unverified" });
  });
});

describe("run queue", () => {
  function setup(rows: Candidate[] = [candidate]) {
    const { state, daily } = harness();
    state.scanDate = "2026-12-10";
    const backfill: BackfillState = { schema: "garmin-d27-backfill/v1", fromDate: "2026-11-30",
      throughDate: "2026-12-10", nextDate: "2026-11-30", armedMs: start };
    const past = { ...candidate, type: "virtual_run", id: "33", startMs: Date.parse("2026-12-01T16:00:00Z") };
    const discover = vi.fn(async (from: string) => from === backfill.fromDate ? [past] : rows);
    const staged: string[] = [];
    const attempted: string[] = [];
    const queue = {
      stage: async (items: Candidate[]) => items.map(r => {
        staged.push(r.id);
        return { state: "new" as const };
      }),
      unfinishedClaims: async () => [{ ...past, id: "22" }],
      retryableSkips: async () => [],
      readBackfill: async () => backfill,
      updateBackfill: async (fn: (s: BackfillState) => void) => fn(backfill),
    };
    const run = createGarminSync({ now: () => start, runQueue: queue, discover,
      store: { update: async fn => fn(state, daily) }, pullHealth: async () => [],
      settle: async (row, reserve) => {
        expect(staged).toContain(row.id);
        attempted.push(row.id);
        if (row.id === "11") throw new SyncFailure("decoder_unavailable");
        if (row.id === "12") return { state: "skipped", reason: "already_imported" };
        const reason = await reserve();
        return reason ? { state: "deferred", reason } : { state: "imported" };
      } });
    return { state, backfill, attempted, staged, discover, queue, run: () => run("scheduled", signal) };
  }
  it("does not move either cursor past a failed catch-up discovery", async () => {
    const h = setup();
    h.discover.mockResolvedValueOnce([]).mockRejectedValueOnce(new SyncFailure("incomplete_discovery"));
    expect(await h.run()).toMatchObject({ errorCode: "incomplete_discovery" });
    expect(h.state.scanDate).toBe("2026-12-10");
    expect(h.backfill.nextDate).toBe("2026-11-30");
  });
  it("keeps the gap when the listing cannot be durably staged", async () => {
    const h = setup([]);
    h.discover.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...candidate, id: "55" }]);
    vi.spyOn(h.queue, "stage").mockImplementationOnce(async () => [{ state: "new" }]).mockResolvedValueOnce([]);
    expect(await h.run()).toMatchObject({ errorCode: "pending_settlement" });
    expect(h.state.scanDate).toBe("2026-12-10");
  });
  it("leaves an unaffordable catch-up in place without another send", async () => {
    const h = setup([]);
    h.state.estimatedMicros = syncLimits.stop - syncLimits.discoveryReserve - syncLimits.healthReserve;
    expect(await h.run()).toMatchObject({ errorCode: "budget_limit" });
    expect(h.discover).toHaveBeenCalledTimes(1);
    expect(h.state.scanDate).toBe("2026-12-10");
  });
  it("reserves both extra windows, in order, and moves past a durable deferred claim", async () => {
    const h = setup();
    h.state.scanDate = "2026-12-03";
    h.state.dayAcquisitions = 6;
    h.discover.mockResolvedValueOnce([candidate]).mockResolvedValueOnce([{ ...candidate, id: "55" }]);
    const before = h.state.estimatedMicros;
    await h.run();
    expect(h.attempted).toEqual([candidate.id, "22", "55", "33"]);
    expect(h.state.estimatedMicros - before).toBe(3 * syncLimits.discoveryReserve + syncLimits.healthReserve);
    expect(h.state.scanDate).toBe("2026-12-10");
  });
  it("defaults off and honors the floor and exclusions for runs alone", () => {
    expect([undefined, "off", "on"].map(allRunsEnabled)).toEqual([false, false, true]);
    expect(() => allRunsEnabled("yes")).toThrow();
    const row = { ...candidate, type: "ultra_run", startMs: Date.parse("2026-11-30T05:00:00Z") };
    expect(ineligible(row)).toBe("before_cutoff");
    expect(ineligible(row, { allRuns: true })).toBeUndefined();
    expect(ineligible({ ...row, startMs: row.startMs - 1 }, { allRuns: true })).toBe("before_cutoff");
    expect(ineligible({ ...row, id: "25443734995" }, { allRuns: true })).toBe("excluded");
    expect(ineligible({ ...row, type: "strength_training" }, { allRuns: true })).toBe("before_cutoff");
  });
  it("finds a five-day late upload before queued work and one bounded backfill window", async () => {
    const row = { ...candidate, startMs: start - 5 * 86400000, type: "track_running" };
    const h = setup([row]);
    await h.run();
    expect(h.discover.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ["2026-12-17", "2026-12-23"], ["2026-12-10", "2026-12-16"], ["2026-11-30", "2026-12-06"],
    ]);
    expect(h.attempted).toEqual([row.id, "22", "33"]);
    expect(h.backfill.nextDate).toBe("2026-12-07");
  });
  it("advances past unfinished runs and clears issues for recorded imports", async () => {
    const h = setup([{ ...candidate, id: "11" }, { ...candidate, id: "12" }]);
    h.state.issues = [{ id: "12", state: "deferred", startMs: start, reason: "pending_settlement" }];
    expect((await h.run()).issues).toMatchObject([{ id: "11", reason: "decoder_unavailable" }]);
    expect(h.state.scanDate).toBe("2026-12-22");
    expect(h.state.issues.map(issue => issue.id)).toEqual(["11"]);
  });
  it.each([{ dayAcquisitions: 6 }, { monthAcquisitions: 100 }, { storageBytes: syncLimits.storageCeiling },
    { estimatedMicros: syncLimits.stop - 15_000 }])("stages every eligible run despite %j", async cap => {
    const h = setup();
    h.state.scanDate = "2026-12-22"; // This budget case covers recent + backfill only.
    Object.assign(h.state, cap);
    const result = await h.run();
    expect(h.staged).toEqual([candidate.id, "22", "33"]);
    expect(result.importedActivityIds).toEqual([]);
    expect(result.issues).toHaveLength(3);
    expect(h.state).toMatchObject("estimatedMicros" in cap ? {} : cap);
  });
  it("shares six imports across discovery, queue and backfill", async () => {
    const h = setup(Array.from({ length: 7 }, (_, i) => ({ ...candidate, id: String(100 + i) })));
    expect((await h.run()).importedActivityIds).toHaveLength(6);
    expect(h.staged).toHaveLength(9);
    expect(h.state.dayAcquisitions).toBe(6);
  });
});

describe("inclusive daily scan windows", () => {
  it("keeps a rolling seven-day search and the usual overlap without a gap", () => {
    expect(planScan("2026-12-17", "2026-12-23")).toEqual({
      recent: { from: "2026-12-17", through: "2026-12-23" }, catchUp: null,
      nextScanDate: "2026-12-22", nextScanDateIfCatchUpFails: "2026-12-22",
    });
  });
  it.each([
    ["2026-12-03", "2026-12-23", "2026-12-09", "2026-12-10"],
    ["2026-12-16", "2026-12-23", "2026-12-16", "2026-12-22"],
    ["2026-11-29", "2026-12-10", "2026-12-03", "2026-12-09"],
    ["2026-12-29", "2027-01-12", "2027-01-04", "2027-01-05"],
  ])("covers the oldest unsearched dates from %s through today %s", (from, through, last, next) => {
    expect(planScan(from, through)).toMatchObject({
      catchUp: { from, through: last }, nextScanDate: next, nextScanDateIfCatchUpFails: from,
    });
  });
});

it("advances the new fields from Sync Now despite a current legacy date", async () => {
  const {daily,run,pullHealth} = harness();
  daily.newestStored = "2026-12-23";
  await run("manual",signal);
  expect(pullHealth.mock.calls[0][0][0].startDate).toBe("2026-11-30");
  expect(daily).toMatchObject({fieldsVersion:2,backfilledThrough:"2026-12-23"});
});

it("restarts after the last confirmed POST when the next reply is lost", async () => {
  const {daily,scheduled,pullHealth,advance} = harness();
  const fail = async (_windows: HealthWindow[], _signal?: AbortSignal, _check?: unknown, confirm?: (date:string)=>void) => {
    confirm!("2026-12-09");
    throw new SyncFailure("pending_settlement");
  };
  pullHealth.mockImplementationOnce(fail);
  await scheduled();
  expect(daily).toMatchObject({fieldsVersion:1,backfilledThrough:"2026-12-09"});
  advance(600000);
  await scheduled();
  expect(pullHealth.mock.calls[1][0][0].startDate).toBe("2026-12-10");
  expect(daily.fieldsVersion).toBe(2);
});

it("does not advance fields without publication", async () => {
  const {daily,scheduled,pullHealth} = harness();
  pullHealth.mockResolvedValueOnce([]);
  await scheduled();
  expect(daily.backfilledThrough).toBeUndefined();
  expect(daily.fieldsVersion).toBeUndefined();
});
