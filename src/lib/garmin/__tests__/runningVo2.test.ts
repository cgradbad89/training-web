import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunningVo2Context, RunningVo2Evidence } from "@/components/insights/RunningVo2Evidence";
import { readGarminDailyResponse } from "../dailyHealthEndpoints";
import { readDailyHealthBatch } from "../dailyHealthSync";
import { mergeDailyHealth } from "@/utils/garminDailyHealthMerge";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createDailyHealthStore } from "../dailyHealthStore";
import { dailyHealthEvidence } from "./dailyHealthFixtures";
import { mockFirestore } from "./mockFirestore";
import { explicitRunningEvidence, readRunningVo2Projection, reviewRunningVo2, runningVo2Plan, runningVo2Policy } from "../runningVo2Review.server";
import { orderedRunningVo2, runningVo2Limit, runningVo2Source, selectRunningVo2,
  type RunningVo2History, type RunningVo2Revision } from "../runningVo2";

const uid = "fixture-owner";
const scope = { mode: "synthetic", firstAuthorizedDate: "2028-03-01", today: "2028-03-13" } as const;
const date = "2028-03-12"; // US DST change
const observedAt = +new Date(2028, 2, 13, 12);
const availableAt = observedAt + 100;
const generic = { calendarDate: date, vo2MaxPreciseValue: 46.72, vo2MaxValue: 47 };
const row = { sport: "RUNNING", generic };
const bytes = (rows: unknown) => new TextEncoder().encode(JSON.stringify(rows));
const read = (...rows: unknown[]) => reviewRunningVo2(scope, observedAt, bytes(rows))[1].result;
const measured = { status: "measured", value: 46.72, precision: "precise" } as const;
const point = { ...runningVo2Source, ...measured, sourceDate: date, observedAt, availableAt, checkedAt: observedAt,
  sourceStale: false, revision: 1, observationRevision: 1 } as const;
const original: RunningVo2History = { uid, events: [point] };
const view = (history = original, now = availableAt) => selectRunningVo2(history, uid, scope.today, new Date(now), 14)!;

async function fixture() {
  const { firestore, rows } = mockFirestore();
  const binding = { accountKey: "fixture-account", namespace: "fixture-running" };
  const receipts = dailyHealthEvidence({ uid, ...binding });
  let clock = availableAt;
  const store = createDailyHealthStore({
    fixture: true, firestore, scope: binding, owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
    readEvidence: explicitRunningEvidence(receipts.readEvidence, scope.firstAuthorizedDate),
    readWithdrawal: receipts.readWithdrawal, now: () => clock,
  });
  await store.appendPolicy({ version: runningVo2Policy, approvedAt: observedAt - 1000, effectiveFrom: scope.firstAuthorizedDate,
    zone: "America/New_York", metricOwners: { vo2Max: { provider: "garmin", supported: true } } });
  const provide = (sequence: number, source: Record<string, unknown>, sourceUpdatedAt?: number) =>
    receipts.provide({ sourceDate: date, observedAt: observedAt + sequence - 1, civilDay: "closed", sourceUpdatedAt,
      responses: [{ query: runningVo2Plan(scope)!.query, rows: [source] }] }, "vo2Max");
  const events: RunningVo2Revision[] = [];
  const project = async () => {
    clock = availableAt + events.length;
    await store.projectDay(date, events.length);
    const event = await readRunningVo2Projection(store, uid, date);
    if (!event) throw Error("Missing projection");
    events.push(event);
    return event;
  };
  return { store, provide, rows, events, project, authorize: receipts.authorizeWithdrawal };
}

describe("offline maxmet window and qualification", () => {
  it("has no active default or retrospective cursor and uses the existing RUNNING path", () => {
    expect(runningVo2Plan()).toBeNull();
    expect(runningVo2Plan({ ...scope, mode: "live" } as unknown as typeof scope)).toBeNull();
    expect(runningVo2Plan({ ...scope, firstAuthorizedDate: "2028-03-14" })).toBeNull();
    expect(runningVo2Plan(scope)?.path).toBe("/metrics-service/metrics/maxmet/daily/2028-03-11/2028-03-13?sport=RUNNING");
    expect(runningVo2Plan({ ...scope, firstAuthorizedDate: scope.today })?.query.startDate).toBe(scope.today);
  });

  it("projects only source-qualified observations, with gaps left as attempts", () => {
    expect(reviewRunningVo2(scope, observedAt, bytes([row]))).toEqual([
      { sourceDate: "2028-03-11", result: { status: "missing" } },
      { sourceDate: date, result: measured },
      { sourceDate: scope.today, result: { status: "missing" } },
    ]);
    expect(reviewRunningVo2(scope, observedAt, null).every(d => d.result.status === "missing")).toBe(true);
    expect(read({ calendarDate: date, generic: { sport: "RUNNING", vo2MaxValue: 47 } }))
      .toEqual({ status: "measured", value: 47, precision: "rounded" });
    expect(read({ ...row, generic: { ...generic, vo2MaxPreciseValue: null } })).toMatchObject({ precision: "rounded" });
  });

  it.each([0, -1, 151, "46.72", false, {}])("never converts invalid precise %j to rounded", value => {
    expect(read({ ...row, generic: { ...generic, vo2MaxPreciseValue: value } })).toEqual({ status: "invalid" });
  });

  it.each([
    { sport: "CYCLING", generic }, { generic }, { ...row, generic: { ...generic, sport: "CYCLING" } },
    { calendarDate: date, fitnessAge: 35, sport: "RUNNING" }, { sport: "RUNNING", calendarDate: date, vo2_max: 44 },
  ])("does not infer running from a query, activity or other metric %j", source => {
    expect(read(source)).toEqual({ status: "unsupported" });
  });

  it("rejects fractional fallback and distinguishes missing values", () => {
    expect(read({ ...row, generic: { calendarDate: date, vo2MaxValue: 47.4 } })).toEqual({ status: "invalid" });
    expect(read({ ...row, generic: { calendarDate: date } })).toEqual({ status: "missing" });
  });

  it("collapses exact duplicates without averaging conflicting values or precision", () => {
    expect(read(row, row)).toEqual(measured);
    for (const other of [{ ...generic, vo2MaxPreciseValue: 48 }, { calendarDate: date, vo2MaxValue: 47 }]) {
      expect(read(row, { ...row, generic: other })).toEqual({ status: "conflict" });
      expect(read({ ...row, generic: other }, row)).toEqual({ status: "conflict" });
    }
  });

  it.each([{}, [null], [{ ...row, calendarDate: "2028-03-11" }], [{ ...row, generic: { ...generic, calendarDate: "2028-03-14" } }],
    [{ ...row, generic: { ...generic, calendarDate: "2028-02-31" } }], Array(7).fill(row)])("rejects malformed or out-of-window payload %#", payload => {
    expect(reviewRunningVo2(scope, observedAt, bytes(payload)).every(d => d.result.status === "failed")).toBe(true);
  });
  it("fails closed on invalid JSON keys or oversize bytes", () => {
    for (const raw of [new TextEncoder().encode('[{"sport":"RUNNING","sport":"CYCLING"}]'), new Uint8Array(65537)]) {
      expect(reviewRunningVo2(scope, observedAt, raw)[0].result.status).toBe("failed");
    }
  });
});

describe("separate revision and read contract", () => {
  it("keeps the daily publisher closed and Apple data intact on the same day", () => {
    const daily = { source: "garmin" as const, date, steps: 200, fetchedAt: new Date(observedAt).toISOString() };
    expect(() => readDailyHealthBatch([{ ...daily, runningVo2: original.events[0] }])).toThrow();
    expect(() => readDailyHealthBatch([{ ...daily, vo2_max: 99 }])).toThrow();
    const apple = { date, vo2_max: 42.1 };
    expect(mergeDailyHealth([apple], [daily], "2026-11-30")).toEqual([{ ...apple, steps: 200 }]);
    expect(view().readings[0]).toMatchObject({ ...runningVo2Source, ...measured, sourceDate: date });
  });

  it("renders a sparse reviewed response through the receipt, projection and scoped reader", async () => {
    const raw = bytes([row]);
    const reviewed = reviewRunningVo2(scope, observedAt, raw);
    const response = readGarminDailyResponse(runningVo2Plan(scope)!.query, raw);
    const { store, provide, project, events } = await fixture();
    await store.recordObservation({ sequence: 1, expectedRevision: 0, ...provide(1, response.rows[0]) });
    expect(await project()).toMatchObject(reviewed[1].result);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(availableAt);
      const html = renderToStaticMarkup(createElement(RunningVo2Context.Provider, {
        value: { state: "ready", uid, epoch: 2, history: { uid, events }, staleAfterDays: null },
      }, createElement(RunningVo2Evidence, { uid, epoch: 2, isSessionCurrent: epoch => epoch === 2, end: scope.today })));
      expect(html).toContain("46.72 mL/kg/min");
      expect(html).toContain("Precise estimate");
      expect(html).toContain('dateTime="2028-03-12"');
      expect(html).toContain("Freshness not assessed");
      expect(html).not.toContain('dateTime="2028-03-13"');
    } finally { vi.useRealTimers(); }
  });

  it("checks explicit running receipts, owner, replay, revisions and ordered correction before recovery", async () => {
    const { store, provide, project, authorize, events, rows } = await fixture();
    const first = { sequence: 1, expectedRevision: 0, ...provide(1, row, observedAt - 100) };
    await expect(store.recordObservation({ ...first, ...provide(1, { generic }) })).rejects.toThrow();
    await expect(store.recordObservation(first)).resolves.toEqual({ state: "recorded", revision: 1 });
    await expect(store.recordObservation(first)).resolves.toEqual({ state: "replay", revision: 1 });
    await expect(readRunningVo2Projection(store, "other", date)).rejects.toThrow();
    await expect(readRunningVo2Projection(store, uid, date)).resolves.toBeNull();
    expect(await project()).toEqual(point);
    const revised = { sport: "RUNNING", generic: { calendarDate: date, vo2MaxValue: 45 } };
    const correction = { sequence: 2, expectedRevision: 1, correction: "correct", ...provide(2, revised, observedAt) } as const;
    await expect(store.recordObservation({ ...correction, expectedRevision: 0 })).resolves.toMatchObject({ state: "conflict" });
    await expect(store.recordObservation(correction)).resolves.toMatchObject({ state: "recorded", revision: 2 });
    expect(await project()).toMatchObject({ precision: "rounded", value: 45 });
    const receipt = { metric: "vo2Max", date, expectedRevision: 2, sourceUpdatedAt: observedAt + 1 } as const;
    const withdrawal = { ...receipt, sequence: 3, observedAt: observedAt + 2, correction: "withdraw" } as const;
    await expect(store.recordObservation(withdrawal)).rejects.toThrow();
    await store.recordObservation({ ...withdrawal, evidenceRef: authorize(receipt) });
    expect(await project()).toMatchObject({ status: "withdrawn" });
    await store.recordObservation({ sequence: 4, expectedRevision: 3, observedAt: observedAt + 3,
      metric: "vo2Max", date, correction: "restore", restoresRevision: 1 });
    expect(await project()).toMatchObject({ observedAt, observationRevision: 4 });
    expect(view({ uid, events }, availableAt - 1).readings).toHaveLength(0);
    expect(view({ uid, events }).readings[0].value).toBe(46.72);
    expect(view({ uid, events }, availableAt + 1).readings[0].value).toBe(45);
    expect(view({ uid, events }, availableAt + 2)).toMatchObject({ readings: [], issue: "withdrawn" });
    expect(view({ uid, events: [...events].reverse() }, availableAt + 3).readings[0].revision).toBe(4);
    expect([...rows.keys()].filter(k => k.includes("/versions/"))).toHaveLength(4);
    expect([...rows.keys()].some(k => /\/(healthMetrics|garminDailyHealth)\//.test(k))).toBe(false);
    expect(JSON.stringify(events)).not.toMatch(/accountKey|fixture-owner|evidenceRef/);
  });

  it("recovers an interrupted publication and reuses the ready projection on replay", async () => {
    const { store, provide, project, events, rows } = await fixture();
    const first = { sequence: 1, expectedRevision: 0, ...provide(1, row) };
    await store.recordObservation(first); // Interrupted after the private commit.
    const settle = async () => {
      expect((await store.recordObservation(first)).state).toBe("replay");
      return (await readRunningVo2Projection(store, uid, date)) ?? project();
    };
    expect(await settle()).toEqual(point);
    const before = Array.from(rows.entries());
    expect(await settle()).toEqual(point);
    await expect(store.projectDay(date, 0)).rejects.toThrow();
    expect(Array.from(rows.entries())).toEqual(before);
    expect(events).toEqual([point]);
  });

  it("rejects unordered change and makes an uncorroborated head visibly stale", async () => {
    const { store, provide, project, events } = await fixture();
    await store.recordObservation({ sequence: 1, expectedRevision: 0, ...provide(1, row) });
    await project();
    await expect(store.recordObservation({ sequence: 2, expectedRevision: 1, ...provide(2,
      { ...row, generic: { ...generic, vo2MaxPreciseValue: 53 } }) })).resolves.toEqual({ state: "conflict", revision: 1 });
    await project();
    expect(view({ uid, events }, availableAt + 1)).toMatchObject({ stale: true, readings: [measured] });
  });

  it("uses the provider date for order, local reporting midnight for availability and no assumed freshness", () => {
    const midnight = +new Date(2028, 2, 13);
    const past = { ...point, observedAt: midnight - 2, checkedAt: midnight - 2, availableAt: midnight - 1 };
    const both = { uid, events: [past, { ...point, value: 49, revision: 2, observationRevision: 2,
      observedAt: midnight - 1, checkedAt: midnight - 1, availableAt: midnight }] };
    const now = new Date(2028, 2, 28, 12);
    expect(selectRunningVo2(both, uid, date, now, null)).toMatchObject({ readings: [measured], stale: null, ageDays: 0 });
    expect(selectRunningVo2(both, uid, "2028-03-26", now, 14)).toMatchObject({ ageDays: 14, stale: false, readings: [{ value: 49 }] });
    expect(selectRunningVo2(both, uid, "2028-03-27", now, 14)).toMatchObject({ ageDays: 15, stale: true });
    expect(selectRunningVo2(both, uid, "2028-03-29", now, 14)).toBeNull();
    expect(selectRunningVo2(both, uid, "2028-02-30", now, 14)).toBeNull();
  });

  it("does not relabel prior points or expose later reports", () => {
    const latest = { uid, events: [point, { ...point, sourceDate: scope.today }] };
    expect(view(latest).readings.map(x => x.sourceDate)).toEqual([scope.today, date]);
    expect(selectRunningVo2(latest, uid, date, new Date(availableAt), null)?.readings).toHaveLength(0);
    expect(view(original).readings.map(x => x.sourceDate)).toEqual([date]);
  });

  it.each([{ schema: 2 }, { sport: "CYCLING" }, { source: "apple" }, { endpoint: "other" },
    { unit: "L/min" }, { precision: "rounded" }, { value: Infinity }, { value: 0 }, { revision: 2 },
    { availableAt: observedAt - 1 }, { token: "forbidden" }, { sourceDate: "2028-02-30" }])(
    "fails closed on corrupt stored data %j", mutation => {
      const events = [{ ...original.events[0], ...mutation }] as unknown as RunningVo2History["events"];
      expect(orderedRunningVo2({ uid, events }, uid)).toBeNull();
    });
  it("keeps the actual prior date on a later gap and withholds the disputed date", () => {
    const gap = { ...runningVo2Source, sourceDate: scope.today, observedAt, availableAt, checkedAt: observedAt,
      sourceStale: false, revision: 1, observationRevision: null, status: "missing" } as const;
    expect(view({ uid, events: [point, gap] })).toMatchObject({
      issue: "missing", ageDays: 1, readings: [{ sourceDate: date, value: 46.72 }],
    });
    expect(view({ uid, events: [point, { ...gap, sourceDate: date, revision: 2,
      availableAt: availableAt + 1, observationRevision: 1, status: "conflict" }] }, availableAt + 1))
      .toMatchObject({ issue: "conflict", readings: [] });
  });

  it("rejects cross-owner data, duplicate revisions and oversized input", () => {
    expect(orderedRunningVo2(original, "someone-else")).toBeNull();
    expect(orderedRunningVo2({ uid, events: [...original.events, ...original.events] }, uid)).toBeNull();
    expect(orderedRunningVo2({ uid, events: Array(runningVo2Limit + 1).fill(original.events[0]) }, uid)).toBeNull();
  });
});
