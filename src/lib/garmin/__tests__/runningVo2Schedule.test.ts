// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockFirestore } from "./mockFirestore";
import * as proof from "../runningVo2Proof.server";
import * as gate from "../runningVo2Gate";
import { receiveRunningWindow, type RunningSession } from "../runningVo2Schedule.server";
import { runningJournal } from "../runningVo2Journal.server";
import { fixtureAccess, fixtureProof, fixtureResponse, fixtureScheduler } from "./runningVo2ActivationFixture";
import { shiftCalendarDate } from "../dailyHealthSync";
import { syncLimits, type SyncState } from "../scheduledSync.server";
import { GET } from "@/app/api/garmin/running-vo2/route";

const firstDate = "2028-03-01";
const access = fixtureAccess(firstDate);
const first = Date.parse(firstDate + "T16:00:00Z");
const window = { firstAuthorizedDate: firstDate, today: firstDate };
const row = { sport: "RUNNING", generic: { calendarDate: firstDate, vo2MaxPreciseValue: 46.72, vo2MaxValue: 47 } };
const enable = () => vi.spyOn(gate, "runningVo2ScheduleEnabled").mockReturnValue(true);
const signal = new AbortController().signal;
function setup(at = first, options = {}) {
  let now = at;
  const mock = mockFirestore();
  const sendOnce = vi.fn<RunningSession["sendOnce"]>(async () => fixtureResponse([row]));
  const session = { accountDigest: access.accountDigest, sendOnce };
  const { run, store, base } = fixtureScheduler(mock.firestore, access, () => now, session, options);
  const root = base + "running-vo2";
  Object.assign(mock.firestore, { projectId: access.projectId, databaseId: access.databaseId });
  mock.rows.set(root + "-proof", fixtureProof(mock.firestore, access));
  vi.spyOn(proof, "runningStoreTime").mockImplementation(() => now);
  const page = (date = firstDate) => mock.rows.get(root + "/days/" + date);
  const head = () => mock.rows.get(root) as { revision: number; slots: { receipt: string | null }[] };
  const state = () => mock.rows.get(base + "control") as SyncState;
  return { mock, root, head, state, page, sendOnce, session, run, store, move: (when: number) => { now = when; } };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("isolated continuation of ordinary scheduling", () => {
  it("is inert at all three hard gates and refuses the Web request before resolving any port", async () => {
    const h = setup();
    expect(gate.runningVo2ScheduleEnabled()).toBe(false);
    expect(gate.runningVo2ReadEnabled()).toBe(false);
    expect(gate.runningVo2WithdrawalEnabled()).toBe(false);
    expect((await GET(new Request("https://fixture.invalid/api/garmin/running-vo2"))).status).toBe(404);
    expect((await h.run("scheduled", signal)).status).toBe("nothing_new");
    expect(h.head()).toBeUndefined();
    expect(h.sendOnce).not.toHaveBeenCalled();
    const store = runningJournal(h.mock.firestore, access);
    await expect(store.read(access.uid)).rejects.toThrow();
    await expect(store.withdraw(access.uid, firstDate, 0, () => false)).rejects.toThrow();
    await expect(receiveRunningWindow(h.session, window, Date.now, signal)).rejects.toThrow();
  });

  it("atomically reserves after both ordinary checkpoints, then settles outside transport and transaction retries", async () => {
    enable();
    const h = setup();
    h.mock.beforeCommit(h.root, () => "retry");
    h.sendOnce.mockImplementation(async req => {
      expect(req).toMatchObject({ method: "GET", accept: "application/json", redirect: "error", maxBytes: 65536,
        path: "/metrics-service/metrics/maxmet/daily/2028-03-01/2028-03-01?sport=RUNNING" });
      expect(h.state().active).toBeNull();
      expect(h.head().slots[0].receipt).toBeNull();
      h.mock.beforeCommit(h.root, () => "retry");
      return fixtureResponse([row]);
    });
    const result = await h.run("scheduled", signal);
    expect(result.status).toBe("nothing_new");
    expect(h.state().estimatedMicros).toBe(syncLimits.minimumMonthlyReserve + syncLimits.discoveryReserve + 2 * syncLimits.healthReserve);
    expect(h.page()).toMatchObject({ outcome: { code: "received", results: [
      { sourceDate: firstDate, result: { value: 46.72, precision: "precise" } }] } });
    expect(await runningJournal(h.mock.firestore, access).reserve(result, first)).toBeNull();
    await h.run("scheduled", signal);
    expect(h.sendOnce).toHaveBeenCalledOnce();
    expect(h.state().dayAcquisitions).toBe(0);
  });

  it.each(["manual", "one_time", "failed-health", "paused", "budget", "no-session", "wrong-account",
    "early", "expired", "unverified", "aborted"] as const)("denies %s without charging a pilot slot", async condition => {
    enable();
    const h = setup(condition === "early" ? Date.parse(firstDate + "T14:06:59Z") :
      condition === "expired" ? first + 30 * 86400000 : first,
      { healthFails: condition === "failed-health", noSession: condition === "no-session" });
    if (condition === "wrong-account") h.session.accountDigest = "e".repeat(64);
    if (condition === "budget") await h.store.update(s => { s.estimatedMicros = syncLimits.stop - 2 * syncLimits.healthReserve; });
    if (condition === "paused") await h.store.update(s => { s.paused = true; });
    if (condition === "unverified") {
      expect(() => runningJournal(h.mock.firestore, { ...access, emailVerified: false })).toThrow();
    } else if (condition === "aborted") {
      await expect(h.run("scheduled", AbortSignal.abort())).rejects.toThrow();
    } else await h.run(condition === "manual" || condition === "one_time" ? condition : "scheduled", signal);
    expect(h.head()).toBeUndefined();
    expect(h.sendOnce).not.toHaveBeenCalled();
  });

  it("caps dates, clamps lookback, crosses DST and refuses a namespace reset", async () => {
    enable();
    const h = setup();
    h.sendOnce.mockImplementation(async () => fixtureResponse(undefined, 204));
    for (let i = 0; i < 33; i++) {
      h.move(first + i * 86400000);
      await h.run("scheduled", signal);
    }
    expect(h.sendOnce).toHaveBeenCalledTimes(30);
    expect(h.head().slots).toHaveLength(30);
    for (const [i, [req]] of h.sendOnce.mock.calls.entries()) {
      const start = shiftCalendarDate(firstDate, Math.max(0, i - 2)), end = shiftCalendarDate(firstDate, i);
      expect(req.path).toBe("/metrics-service/metrics/maxmet/daily/" + start + "/" + end + "?sport=RUNNING");
    }
    const changed = runningJournal(h.mock.firestore, { ...access, firstDate: "2028-04-01", revision: 2 });
    await expect(changed.reserve(h.state().last!, first + 32 * 86400000)).rejects.toThrow();
  });

  it.each(["reserve", "settlement"] as const)("keeps the charge after lost %s acknowledgment", async phase => {
    enable();
    const h = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    if (phase === "reserve") h.mock.loseAck(h.root);
    else h.sendOnce.mockImplementation(async () => { h.mock.loseAck(h.root); return fixtureResponse([row]); });
    const result = await h.run("scheduled", signal);
    expect(result.status).toBe("nothing_new");
    expect(h.head().slots).toHaveLength(1);
    expect(!!h.head().slots[0].receipt).toBe(phase === "settlement");
    expect(await runningJournal(h.mock.firestore, access).reserve(result, first)).toBeNull();
    await h.run("scheduled", signal);
    if (phase === "reserve") {
      h.move(first + 86400000);
      await h.run("scheduled", signal);
    }
    expect(h.sendOnce).toHaveBeenCalledTimes(phase === "reserve" ? 0 : 1);
  });

  it.each([401, 403, 429])("halts later attempts on HTTP %i", async status => {
    enable();
    const h = setup();
    h.sendOnce.mockImplementation(async () => fixtureResponse(undefined, status));
    await h.run("scheduled", signal);
    h.move(first + 86400000);
    await h.run("scheduled", signal);
    expect(h.sendOnce).toHaveBeenCalledOnce();
    expect(h.page()).toMatchObject({ outcome: { code: status === 429 ? "quota" : "denied" } });
  });
});

describe("one bounded borrowed session", () => {
  it.each([
    [[], "missing"], [[row], "measured"], [[{ ...row, sport: "CYCLING" }], "unsupported"],
    [[{ generic: row.generic }], "unsupported"], [[row, { ...row, generic: { ...row.generic, vo2MaxPreciseValue: 50 } }], "conflict"],
    [[{ ...row, generic: { ...row.generic, vo2MaxPreciseValue: 0 } }], "invalid"],
    [[{ ...row, generic: { ...row.generic, vo2MaxPreciseValue: null } }], "measured"], [{ unsupported: true }, "failed"],
  ] as const)("preserves sport and value qualification on input %#", async (rows, status) => {
    enable();
    const h = setup();
    h.sendOnce.mockImplementation(async () => fixtureResponse(rows));
    const out = await receiveRunningWindow(h.session, window, () => first, signal);
    expect(out.results[0].result.status).toBe(status);
    if (status === "measured") expect(out.results[0].result).toMatchObject(
      Array.isArray(rows) && rows[0].generic.vo2MaxPreciseValue === null
        ? { value: 47, precision: "rounded" } : { value: 46.72, precision: "precise" });
  });

  it.each([65536, 65537])("bounds streamed bytes at %i", async n => {
    enable();
    const h = setup();
    h.sendOnce.mockImplementation(async () => ({ status: 200, chunks: (async function* () {
      yield new TextEncoder().encode("[]");
      yield new Uint8Array(n - 2).fill(32);
    })() }));
    const out = await receiveRunningWindow(h.session, window, () => first, signal);
    expect(out.code).toBe(n === 65536 ? "received" : "oversize");
    expect(h.sendOnce).toHaveBeenCalledOnce();
  });

  it("times out without waiting on an uncooperative sender or exposing late bytes", async () => {
    enable();
    vi.useFakeTimers();
    const h = setup();
    h.sendOnce.mockImplementation(() => new Promise(() => {}));
    const pending = receiveRunningWindow(h.session, window, () => first, signal);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toMatchObject({ code: "timeout", results: [{ result: { status: "failed" } }] });
    expect(h.sendOnce.mock.calls[0][0].signal.aborted).toBe(true);
    expect(h.sendOnce).toHaveBeenCalledOnce();
  });
});
