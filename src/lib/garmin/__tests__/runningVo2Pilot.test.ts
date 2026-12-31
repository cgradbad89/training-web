import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { RunningVo2Context, RunningVo2Evidence } from "@/components/insights/RunningVo2Evidence";
import { selectRunningVo2 } from "../runningVo2";
import { initialRunningHead, reserveRunningSlot, type RunningPilot } from "../runningVo2Pilot.server";
import { mockFirestore } from "./mockFirestore";
import { runningPilotFixture } from "./runningVo2PilotStore";

const uid = "invented";
const date = (n: number) => "2028-03-" + String(n).padStart(2, "0");
const now = (n: number) => Date.parse(date(n) + "T16:00Z");
const pilot = { mode: "synthetic", owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
  accountKey: "fixture", namespace: "review", firstDate: date(1), cadenceDays: 1 } as const;
const slot = (n: number) => ({ trigger: "scheduled", ordinarySucceeded: true, sameSession: true,
  reservedBudget: true, at: now(n) } as const);
const precise = (n: number, value = 48.125) => ({ sport: "RUNNING",
  generic: { calendarDate: date(n), vo2MaxPreciseValue: value, vo2MaxValue: 48 } });
const rounded = (n: number) => ({ sport: "RUNNING", generic: { calendarDate: date(n), vo2MaxValue: 46 } });
const reply = (rows: unknown[]) => ({ status: 200, bytes: new TextEncoder().encode(JSON.stringify(rows)) } as const);

function fixture(config: RunningPilot = pilot) {
  const db = mockFirestore();
  const store = runningPilotFixture(config, db.firestore);
  const run = async (n: number, rows: unknown[]) => {
    const r = await store.scheduled(slot(n), reply(rows), now(n) + 1, now(n) + 2);
    return r?.request;
  };
  const read = async (n: number) => {
    const feed = await store.read(uid, 7, now(n) + 3, 7);
    if (feed.state !== "ready") throw Error("Expected history");
    return selectRunningVo2(feed.history, uid, date(n), new Date(now(n) + 3), 7)!;
  };
  return { db, store, run, read };
}

describe("disabled running pilot", () => {
  it("requires the verified owner, ordinary schedule, reusable session and budget", () => {
    expect(initialRunningHead()).toBeNull();
    expect(initialRunningHead({ ...pilot, owner: { ...pilot.owner, emailVerified: false } })).toBeNull();
    expect(initialRunningHead({ ...pilot, mode: "live" } as unknown as RunningPilot)).toBeNull();
    const head = initialRunningHead(pilot)!;
    for (const change of [{ trigger: "manual" }, { ordinarySucceeded: false }, { sameSession: false },
      { reservedBudget: false }, { at: now(31) }, { at: Date.parse("2028-02-29T15:00Z") }]) {
      expect(reserveRunningSlot(pilot, head, { ...slot(1), ...change } as ReturnType<typeof slot>)).toBeNull();
    }
    expect(reserveRunningSlot({ ...pilot, namespace: "other" }, head, slot(2))).toBeNull();
  });

  it.each(["2028-03-11T14:07Z", "2028-03-12T13:07Z"])("honors Eastern 09:07 at %s", instant => {
    const at = Date.parse(instant);
    const plan = (t: number) => reserveRunningSlot(pilot, initialRunningHead(pilot)!, { ...slot(1), at: t });
    expect(plan(at - 1)).toBeNull();
    expect(plan(at)?.request.path).toMatch(/maxmet\/daily\/.*\?sport=RUNNING$/);
  });

  it.each([[1, 30, 30], [3, 10, 28], [7, 5, 13]] as const)("compares the same 30 dates at cadence %i", async (cadenceDays, count, dates) => {
    const { run, read, db } = fixture({ ...pilot, cadenceDays });
    let requests = 0;
    for (let n = 1; n <= 30; n++) {
      const start = Math.max(1, n - 2);
      const query = await run(n, Array.from({ length: n - start + 1 }, (_, i) => precise(start + i)));
      if (query) {
        expect(query.query).toMatchObject({ startDate: date(start), endDate: date(n) });
        requests++;
      }
      expect(await run(n, [])).toBeUndefined();
    }
    expect(requests).toBe(count);
    expect((await read(30)).readings).toHaveLength(dates);
    expect(db.rows.size).toBe(1 + 2 * requests);
    expect([...db.rows.keys()].every(key => key.startsWith("fixtureRunningHistory/"))).toBe(true);
  });

  it("recovers a day two uploads late, never invents a gap or leaks a future publication", async () => {
    const { run, read, store } = fixture();
    await run(1, [rounded(1)]);
    await run(2, []);
    await run(4, [precise(2)]);
    await run(5, [precise(2)]); // Earlier than the three-day query, fail the response.
    const feed = await store.read(uid, 7, now(10), 7);
    if (feed.state !== "ready") throw Error("No feed");
    expect(selectRunningVo2(feed.history, uid, date(3), new Date(now(10)), 7)?.readings.map(r => r.value)).toEqual([46]);
    expect(selectRunningVo2(feed.history, uid, date(4), new Date(now(4) + 1), 7)?.readings.map(r => r.value)).toEqual([46]);
    expect((await read(9)).stale).toBe(false);
    expect(await read(10)).toMatchObject({ ageDays: 8, stale: true, issue: "failed",
      readings: [{ value: 48.125, availableAt: now(4) + 2, sourceDate: date(2) }, { value: 46 }] });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now(10));
      const html = renderToStaticMarkup(createElement(RunningVo2Context.Provider, { value: feed },
        createElement(RunningVo2Evidence, { uid, epoch: 7, end: date(10), isSessionCurrent: () => true })));
      for (const text of ["48.125 mL/kg/min", date(2), "2028-03-04 16:00:00 UTC", "Rounded estimate", "Stale estimate"])
        expect(html).toContain(text);
      expect(html).not.toContain("fixture");
    } finally { vi.useRealTimers(); }
  });

  it("withholds an unordered change without modifying the earlier report", async () => {
    const { run, read, store } = fixture();
    await run(1, [precise(1)]);
    await run(2, [precise(1, 51)]);
    await run(3, [precise(1)]);
    expect(await read(3)).toMatchObject({ readings: [], issue: "conflict" });
    const feed = await store.read(uid, 7, now(4), null);
    if (feed.state !== "ready") throw Error("No feed");
    expect(selectRunningVo2(feed.history, uid, date(1), new Date(now(4)), null)?.readings[0].value).toBe(48.125);
  });

  it("reserves before simulated delivery, resolves concurrency and survives lost acknowledgement", async () => {
    const { db, store, read } = fixture();
    const attempts = await Promise.all([store.reserve(slot(1)), store.reserve(slot(1))]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    const { booking } = attempts.find(Boolean)!;
    await expect(store.publish({ ...booking, reservedAt: 1 }, reply([]), now(1), now(1))).rejects.toThrow();
    db.loseAck(store.root);
    const publish = () => store.publish(booking, reply([rounded(1)]), now(1), now(1) + 1);
    await expect(publish()).rejects.toThrow("Lost acknowledgement");
    const saved = Array.from(db.rows.entries());
    expect(await store.reserve(slot(1))).toBeNull();
    expect(await publish()).toBe("replay");
    expect(Array.from(db.rows.entries())).toEqual(saved);
    expect((await read(1)).readings[0].value).toBe(46);
  });

  it("rejects a stale booking, cross-day publication and malformed response clocks", async () => {
    const { store, run } = fixture();
    const old = (await store.reserve(slot(1)))!;
    await expect(store.publish(old.booking, reply([]), now(1), now(2))).rejects.toThrow();
    await expect(store.publish(old.booking, reply([]), now(1) + 2, now(1))).rejects.toThrow();
    await run(2, [rounded(2)]);
    await expect(store.publish(old.booking, reply([]), now(1), now(1))).rejects.toThrow();
    expect(await store.reserve(slot(1))).toBeNull();
  });

  it("withholds cycling-only observations without copying Apple or changing a prior estimate", async () => {
    const { run, read } = fixture();
    await run(1, [rounded(1)]);
    await run(2, [{ ...precise(2), sport: "CYCLING" }]);
    expect(await read(2)).toMatchObject({ issue: "unsupported", readings: [{ sourceDate: date(1), value: 46 }] });
  });

  it("protects a lost reserve, handles failure and 204 without retry or fabricated evidence", async () => {
    const { store, db, read } = fixture();
    db.loseAck();
    await expect(store.reserve(slot(1))).rejects.toThrow("Lost acknowledgement");
    expect(await store.reserve(slot(1))).toBeNull();
    for (const n of [2, 3]) {
      const { booking } = (await store.reserve(slot(n)))!;
      await store.publish(booking, { status: n === 2 ? "failure" : 204 }, now(n), now(n) + 1);
      expect(await read(n)).toMatchObject({ issue: n === 2 ? "failed" : "missing", readings: [] });
      expect(await store.reserve(slot(n))).toBeNull();
    }
  });

  it.each(["lost", "swapped", "changed", "newer", "extra"])("fails closed on %s persisted input", async mutation => {
    const { store, db, run } = fixture();
    await run(1, [precise(1)]);
    await run(2, [rounded(2)]);
    expect((await store.read("foreign", 1, now(3), 1)).state).toBe("failed");
    const key = store.root + "/pages/1";
    const page = db.rows.get(key) as { results: { result: { value: number } }[] };
    if (mutation === "lost") db.rows.delete(key);
    if (mutation === "swapped") db.rows.set(key, db.rows.get(store.root + "/pages/2"));
    if (mutation === "changed") page.results[0].result.value++;
    if (mutation === "extra") Object.assign(page, { unsupported: true });
    expect((await store.read(uid, 7, now(mutation === "newer" ? 1 : 3), 7)).state).toBe("failed");
  });
});
