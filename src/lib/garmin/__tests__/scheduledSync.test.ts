// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  createGarminSync, firstActivity, initialSyncState, rollCalendar, SyncFailure, syncLimits,
  type Candidate, type SyncState,
} from "../scheduledSync.server";

const start = Date.parse("2026-12-23T17:00:00Z");
const candidate: Candidate = { id: "25474794652", startMs: start + 60_000, type: "running" };
const signal = new AbortController().signal;

function harness(ready = true) {
  let now = start;
  const state = initialSyncState(now);
  if (ready) Object.assign(state, { firstArmed: true, firstStarted: true, firstSettled: true, routineFromMs: start,
    paused: false, hourly: true });
  const store = { async update<T>(apply: (s: SyncState) => T) { return apply(state); } };
  const discover = vi.fn(async (_from: string, _through: string) => [candidate]);
  const decided = new Set<string>();
  const settle = vi.fn(async (row: Candidate, reserve: () => Promise<string | undefined>) => {
    if (decided.has(row.id)) return { state: "skipped", reason: "already_imported" } as const;
    if (await reserve()) return { state: "deferred", reason: "acquisition_limit" } as const;
    decided.add(row.id);
    return { state: "imported" } as const;
  });
  const run = createGarminSync({ store, now: () => now, discover, settle });
  return { state, run, discover, settle, advance: (ms: number) => { now += ms; } };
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

  it("serializes manual and hourly entry and gives a prior publication no new debit", async () => {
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

  it("leaves the checkpoint on incomplete or failed discovery and catches up a missed day", async () => {
    const { state, run, discover, advance } = harness();
    advance(3 * 86_400_000);
    discover.mockRejectedValueOnce(new SyncFailure("incomplete_discovery")).mockResolvedValueOnce([]);
    expect(await run("scheduled", signal)).toMatchObject({ errorCode: "incomplete_discovery" });
    expect(state.scanDate).toBe("2026-12-23");
    advance(3_600_000);
    await run("scheduled", signal);
    expect(discover).toHaveBeenLastCalledWith("2026-12-23", "2026-12-23", expect.any(AbortSignal), expect.any(Function));
    expect(state.scanDate).toBe("2026-12-24");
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
