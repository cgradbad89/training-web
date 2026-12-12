import { expect, it, vi } from "vitest";
import { buildDailyHealthReport } from "@/lib/dailyHealthReporting";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createOwnerDailyHealthReader, projectMeaActiveCalories } from "@/services/dailyHealth";
import { garminDailyMetrics, type ResolvedHealthDay } from "@/types/dailyHealth";
import { normalizeGarminHealthDay } from "../dailyHealthNormalization";
import { createDailyHealthStore } from "../dailyHealthStore";
import { mockFirestore } from "./mockFirestore";
import { dailyHealthEvidence, sleepResponse } from "./dailyHealthFixtures";

const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
vi.mock("@/lib/firebaseAdmin", () => ({ getAuth: () => ({ verifyIdToken }) }));

const date = "2040-01-04";
const nextDate = "2040-01-05";
const clock = Date.parse("2040-01-06T00:00:00Z");
const uid = "review-owner";
const dates = { sun: 7, mon: 7, tue: 7, wed: 7, thu: 7, fri: 7, sat: 7 };
const policy = {
  scoringPolicyVersion: "review-scoring-fixture", effectiveFrom: date, timeZone: "UTC", requiredCompleteness: "complete", partialSubtotal: "include",
  missing: "require", splitWeek: "withhold", comparable: [],
  goals: [{ version: "synthetic-goal", effectiveFrom: date, createdAt: 1,
    daily: { activeKcal: dates, steps: dates, sleepHours: dates }, weeklyIntensityTarget: 70 }],
} as const;

const binding = { uid, accountKey: "review-account", namespace: "review-namespace" };

async function storeFixture(effectiveFrom = date) {
  const db = mockFirestore();
  const evidence = dailyHealthEvidence(binding);
  const config = {
    fixture: true, firestore: db.firestore, owner: { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true },
    scope: binding, now: () => clock + 1_000, readEvidence: evidence.readEvidence, readWithdrawal: evidence.readWithdrawal,
  } as const;
  const store = createDailyHealthStore(config);
  const garmin = { provider: "garmin", supported: true } as const;
  await store.appendPolicy({
    version: "review-policy", effectiveFrom, approvedAt: clock, zone: "UTC",
    metricOwners: { activeKcal: garmin, sleepHours: garmin, awakeMinutes: garmin, weightedMinutes: garmin },
  });
  const active = (value: number, observedAt = clock, sourceUpdatedAt?: number, completeness?: "partial" | "unknown" | "complete") =>
    evidence.wellness({ sourceDate: date, observedAt, value, sourceUpdatedAt, completeness });
  return { store, active, evidence, config, ...db };
}

function resolvedActive(value: number, completeness: "complete" | "partial" | "unknown" = "complete"): ResolvedHealthDay {
  const [unit, definition] = garminDailyMetrics.activeKcal;
  const clocks = completeness === "unknown" ? undefined : {
    startAt: Date.parse(date), endAt: Date.parse(date) + (completeness === "complete" ? 24 : 12) * 3_600_000,
    startOffsetMinutes: 0, endOffsetMinutes: 0,
  };
  return {
    date, policyVersion: "review-policy", projectionRevision: 1, projectedAt: clock,
    metrics: { activeKcal: { sourceDate: date, sourceProvider: "garmin", civilDay: "closed",
      state: value === 0 ? "measuredZero" : "measured", value, completeness, window: { kind: "civil-day", clocks }, unit, definition,
      observedAt: clock, observationRevision: 1 } },
  };
}

const historical = { days: [], goals: [] };

it("keeps an ordered correction when a subsequent undated snapshot repeats the old value", async () => {
  const { store, active } = await storeFixture();
  await store.recordObservation({ sequence: 1, expectedRevision: 0,
    ...active(100, clock, clock - 2) });
  await store.recordObservation({ sequence: 2, expectedRevision: 1, correction: "correct",
    ...active(130, clock + 1, clock - 1) });
  await store.recordObservation({ sequence: 3, expectedRevision: 2, ...active(100, clock + 2) });
  expect((await store.projectDay(date, 0)).metrics.activeKcal).toMatchObject({ value: 130, observationRevision: 2 });
});

it("does not make a stale complete zero fresh based on a matching partial zero", async () => {
  const { store, active } = await storeFixture();
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(0) });
  await store.recordObservation({ sequence: 2, expectedRevision: 1, measurement: {
    sourceDate: date, metric: "activeKcal", endpoints: ["wellnessV2"], civilDay: "closed",
    state: "failed", observedAt: clock + 1,
  } });
  const missed = await store.projectDay(date, 0);
  expect(missed.metrics.activeKcal?.state).toBe("stale");
  await store.recordObservation({ sequence: 3, expectedRevision: 1,
    ...active(0, clock + 2, undefined, "partial") });
  expect((await store.projectDay(date, 1)).metrics.activeKcal?.state).toBe("stale");
});

it("does not verify zero main sleep from a wellness endpoint with no qualified clocks", async () => {
  const { store, active } = await storeFixture();
  const valid = active(0);
  await expect(store.recordObservation({ sequence: 1, expectedRevision: 0, ...valid, measurement: {
    ...valid.measurement, metric: "sleepHours", window: { kind: "main-sleep" },
  } } as Parameters<typeof store.recordObservation>[0])).rejects.toThrow("input");
  const day = await store.projectDay(date, 0);
  const report = buildDailyHealthReport({ asOf: Date.parse(date), period: { kind: "day" }, policy, daily: [day], historical });
  expect(report.daily[0].metrics.sleepHours.eligible).toBe(false);
});

it("counts a corrected local wake date for the same sleep interval only once", async () => {
  const { store, evidence } = await storeFixture();
  const endAt = Date.parse("2040-01-05T01:00:00Z");
  const startAt = endAt - 8 * 3_600_000;
  for (const [index, sourceDate] of [date, nextDate].entries()) {
    const offset = index === 0 ? -120 : 120;
    const sleep = evidence.provide({ sourceDate, civilDay: "closed", observedAt: clock + index,
      responses: [sleepResponse(sourceDate, startAt, endAt, offset, offset)] }, "sleepHours");
    const result = await store.recordObservation({ sequence: index + 1, expectedRevision: 0, ...sleep });
    expect(result.state).toBe(index === 0 ? "recorded" : "conflict");
  }
  const daily = await Promise.all([store.projectDay(date, 0), store.projectDay(nextDate, 0)]);
  const report = buildDailyHealthReport({ asOf: Date.parse(nextDate), period: { kind: "month" }, policy, daily, historical });
  expect(report.prospective?.rings.find(ring => ring.metric === "sleepHours")?.measuredSubtotal).toBe(7);
});

it("does not treat a submitted owner-shaped result as authentication", async () => {
  const config = {
    verifyOwner: vi.fn(async () => ({ ok: true, uid })),
    reader: vi.fn(() => ({ ownerUid: uid, readDay: async () => ({ state: "pending" as const }),
      status: async () => ({ state: "fresh" as const }) })),
  };
  const read = createOwnerDailyHealthReader(config);
  expect((await read(new Request("https://fixture.invalid"), date, date)).state).toBe("unauthorized");
  expect(config.verifyOwner).not.toHaveBeenCalled();
  expect(config.reader).not.toHaveBeenCalled();
});

it("allowlists reader output to keep private adapter properties out of owner payload", async () => {
  const active = resolvedActive(10);
  const cell = active.metrics.activeKcal!;
  const clocks = { ...cell.window.clocks!, adapterKey: "fixture-private-clock" };
  const energy = { ...cell, accountKey: "fixture-private-cell", window: { ...cell.window, clocks } };
  const apple = { ...cell, sourceProvider: "apple" as const, unit: "count" as const, definition: "apple.healthkit-steps",
    providerId: "fixture-private-apple" };
  const day = { ...active, privateObservation: "fixture-private",
    metrics: { activeKcal: energy, steps: apple, providerId: "fixture-private-metric" } };
  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  const read = createOwnerDailyHealthReader({
    reader: () => ({ ownerUid: uid,
      readDay: async () => ({ state: "ready", day, adapterId: "fixture-private-day" }),
      status: async () => ({ state: "fresh", lastSuccessAt: clock, extra: "fixture-private-sync" }),
    }),
  });
  const payload = await read(new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } }), date, date);
  expect(payload).toMatchObject({ state: "ready", days: [{ result: { day: { metrics: {
    activeKcal: { value: 10, observationRevision: 1, window: { clocks: { startAt: clocks.startAt } } },
    steps: { sourceProvider: "apple", value: 10 },
  } } } }], sync: { state: "fresh", lastSuccessAt: clock } });
  expect(JSON.stringify(payload)).not.toContain("fixture-private");
});

it("requires an explicit scoring policy before returning prospective achievement", () => {
  const incompletePolicy = { effectiveFrom: date, timeZone: "UTC", goals: policy.goals, comparable: [] };
  const result = buildDailyHealthReport({
    asOf: Date.parse(date), period: { kind: "day" }, policy: incompletePolicy as unknown as typeof policy,
    daily: [resolvedActive(10)], historical,
  });
  expect(result.prospective?.rings.find(ring => ring.metric === "activeKcal")?.achieved).toBeUndefined();
});

it("distinguishes unknown window completeness from approved partial subtotals", () => {
  const result = buildDailyHealthReport({
    asOf: Date.parse(date), period: { kind: "day" }, policy, daily: [resolvedActive(10, "unknown")], historical,
  });
  expect(result.prospective?.rings.find(ring => ring.metric === "activeKcal")).toMatchObject({
    measuredSubtotal: 0, coverage: { partial: 0, unknown: 1 },
  });
});

it("keeps malformed numeric energy out of the MEA compatibility field", () => {
  expect(projectMeaActiveCalories({ date, effectiveFrom: date, resolved: resolvedActive(-1) }).move_calories).toBeUndefined();
});

it("withholds an explicitly disputed device sleep confirmation across equivalent endpoints", () => {
  const endAt = Date.parse("2040-01-04T07:00:00Z");
  const startAt = endAt - 8 * 3_600_000;
  const night = {
    calendarDate: date, sleepFromDevice: true, sleepTimeSeconds: 7 * 3_600,
    sleepStartTimestampGMT: startAt, sleepEndTimestampGMT: endAt,
    sleepStartTimestampLocal: startAt, sleepEndTimestampLocal: endAt,
  };
  const observations = normalizeGarminHealthDay({
    sourceDate: date, civilDay: "closed", observedAt: clock,
    responses: [
      { query: { endpoint: "sleepDay", startDate: date, endDate: date },
        rows: [{ dailySleepDTO: { ...night, sleepWindowConfirmed: false } }] },
      { query: { endpoint: "sleepRange", startDate: date, endDate: date },
        rows: [{ dailySleepDTO: { ...night, sleepWindowConfirmed: true } }] },
    ],
  });
  expect(observations.find(observation => observation.metric === "sleepHours")?.state).not.toBe("measured");
});

it("accepts a semantically identical same-sequence replay independent of object insertion order", async () => {
  const { store, active } = await storeFixture();
  const { evidenceRef, measurement } = active(100);
  const first = { sequence: 1, expectedRevision: 0, measurement, evidenceRef };
  const reordered = Object.fromEntries(Object.entries(measurement).reverse()) as typeof measurement;
  await expect(store.recordObservation(first)).resolves.toEqual({ state: "recorded", revision: 1 });
  await expect(store.recordObservation({ measurement: reordered, evidenceRef, expectedRevision: 0, sequence: 1 }))
    .resolves.toEqual({ state: "replay", revision: 1 });
});

it("rejects forged values, coverage, clocks, definitions and evidence bound to another account", async () => {
  const { store, active, config, rows } = await storeFixture();
  const valid = active(10);
  const rejected = [
    { ...valid, evidenceRef: undefined },
    { ...valid, measurement: { ...valid.measurement, value: 11 } },
    { ...valid, measurement: { ...valid.measurement, completeness: "unknown" } },
    { ...valid, measurement: { ...valid.measurement, window: { kind: "civil-day" } } },
    { ...valid, measurement: { ...valid.measurement, observedAt: clock + 1 } },
    { ...valid, measurement: { ...valid.measurement, sourceUpdatedAt: clock - 1 } },
    { ...valid, measurement: { ...valid.measurement, endpoints: ["wellnessV2"] } },
    { ...valid, measurement: { ...valid.measurement, unit: "h", definition: "garmin.confirmed-main-sleep" } },
  ];
  for (const write of rejected) {
    await expect(store.recordObservation({ sequence: 1, expectedRevision: 0, ...write } as Parameters<typeof store.recordObservation>[0]))
      .rejects.toThrow("input");
  }
  const wrongAccount = createDailyHealthStore({ ...config, scope: { ...binding, accountKey: "other-account" } });
  await expect(wrongAccount.recordObservation({ sequence: 1, expectedRevision: 0, ...valid })).rejects.toThrow("owner");
  expect([...rows.keys()].filter(key => key.includes("/observations/"))).toEqual([]);
  await expect(store.recordObservation({ sequence: 1, expectedRevision: 0, ...valid }))
    .resolves.toEqual({ state: "recorded", revision: 1 });
});

it("preserves source ordering, records conflicts and accepts complete corroboration without issuing another revision", async () => {
  const { store, active, rows } = await storeFixture();
  const record = (sequence: number, value: number, sourceUpdatedAt?: number) =>
    store.recordObservation({ sequence, expectedRevision: sequence === 1 ? 0 : sequence === 2 ? 1 : 2,
      ...active(value, clock + sequence, sourceUpdatedAt) });
  await expect(record(1, 100, clock - 20)).resolves.toMatchObject({ revision: 1 });
  await expect(record(2, 130, clock - 10)).resolves.toMatchObject({ revision: 2 });
  await expect(record(3, 100, clock - 20)).resolves.toEqual({ state: "stale", revision: 2 });
  await expect(record(3, 100, clock - 10)).resolves.toEqual({ state: "conflict", revision: 2 });
  await expect(record(4, 100)).resolves.toEqual({ state: "conflict", revision: 2 });
  expect((await store.projectDay(date, 0)).metrics.activeKcal).toMatchObject({ state: "stale", value: 130, staleSince: clock + 3 });
  await expect(record(5, 130)).resolves.toEqual({ state: "recorded", revision: 2 });
  expect((await store.projectDay(date, 1)).metrics.activeKcal).toMatchObject({
    state: "measured", value: 130, observationRevision: 2, sourceUpdatedAt: clock - 10, lastCheckedAt: clock + 5,
  });
  expect([...rows.keys()].filter(key => key.includes("/versions/"))).toHaveLength(2);
});

it("replays a lost acknowledgement with reordered keys but rejects a material sequence collision", async () => {
  const { store, active, loseAck, rows } = await storeFixture();
  const { measurement, evidenceRef } = active(0);
  loseAck("garminPrivate/");
  await expect(store.recordObservation({ sequence: 1, expectedRevision: 0, measurement, evidenceRef }))
    .rejects.toThrow("Lost acknowledgement");
  const reordered = Object.fromEntries(Object.entries(measurement).reverse()) as typeof measurement;
  await expect(store.recordObservation({ evidenceRef, measurement: reordered, sequence: 1, expectedRevision: 0 }))
    .resolves.toEqual({ state: "replay", revision: 1 });
  await expect(store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(3) }))
    .resolves.toEqual({ state: "conflict", revision: 1 });
  expect([...rows.keys()].filter(key => key.includes("/versions/"))).toHaveLength(1);
});

it("moves exact UTC sleep across month and year boundaries with ordered evidence, fencing both projections and linked fields", async () => {
  const previous = "2039-12-31";
  const corrected = "2040-01-01";
  const { store, evidence, rows, loseAck } = await storeFixture(previous);
  const end = Date.parse(corrected) + 3_600_000;
  const start = end - 8 * 3_600_000;
  const night = (sourceDate: string, observedAt: number, sourceUpdatedAt: number | undefined,
    metric: "sleepHours" | "awakeMinutes" = "sleepHours") => evidence.provide({
    sourceDate, observedAt, sourceUpdatedAt, civilDay: "closed",
    responses: [sleepResponse(sourceDate, start, end, -300, sourceDate === previous ? -120 : 120)],
  }, metric);
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...night(previous, clock, clock - 100) });
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...night(previous, clock, clock - 100, "awakeMinutes") });
  const before = await store.projectDay(previous, 0);
  expect(before.metrics).toMatchObject({ sleepHours: { value: 7 }, awakeMinutes: { value: 60 } });
  await store.projectDay(corrected, 0);
  const move = { sequence: 2, expectedRevision: 0, correction: "correct", ...night(corrected, clock + 1, clock - 50) } as const;
  loseAck("garminPrivate/");
  const raced = await Promise.allSettled([
    store.recordObservation(move),
    store.recordObservation({ sequence: 3, expectedRevision: 1, ...night(previous, clock + 2, undefined) }),
  ]);
  expect(raced[0]).toMatchObject({ status: "rejected", reason: new Error("Lost acknowledgement") });
  expect(raced[1]).toMatchObject({ status: "fulfilled", value: { state: "conflict", revision: 1 } });
  await expect(store.recordObservation(move)).resolves.toEqual({ state: "replay", revision: 1 });
  await expect(store.readDay(previous)).resolves.toEqual({ state: "pending" });
  await expect(store.readDay(corrected)).resolves.toEqual({ state: "pending" });
  const oldProjection = await store.projectDay(previous, 1);
  const movedProjection = await store.projectDay(corrected, 1);
  expect(oldProjection.metrics).toMatchObject({ sleepHours: { state: "pending" }, awakeMinutes: { state: "pending" } });
  expect(movedProjection.metrics).toMatchObject({ sleepHours: { value: 7 }, awakeMinutes: { state: "pending" } });
  const subtotal = (through: string, kind: "month" | "yearToDate" | "rolling", daily: ResolvedHealthDay[]) =>
    buildDailyHealthReport({ asOf: Date.parse(through), period: kind === "rolling" ? { kind, days: 2 } : { kind },
      policy: { ...policy, effectiveFrom: previous }, daily, historical })
      .prospective?.rings.find(ring => ring.metric === "sleepHours")?.measuredSubtotal;
  expect(subtotal(previous, "month", [oldProjection, movedProjection])).toBe(0);
  expect(subtotal(corrected, "yearToDate", [oldProjection, movedProjection])).toBe(7);
  expect(subtotal(corrected, "rolling", [before, movedProjection])).toBe(0);
  for (const date of [previous, corrected]) {
    for (const period of [{ kind: "day" }, { kind: "week" }, { kind: "month" }, { kind: "rolling", days: 1 },
      { kind: "yearToDate" }] as const) {
      for (const daily of [[before, movedProjection], [date === previous ? before : movedProjection]]) {
        const report = buildDailyHealthReport({ asOf: Date.parse(date), period, daily, policy: { ...policy, effectiveFrom: previous },
          historical });
        expect(report.prospective?.rings.find(ring => ring.metric === "sleepHours")).toMatchObject({ measuredSubtotal: 0, achieved: undefined });
      }
    }
  }

  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  const reader = createOwnerDailyHealthReader({ reader: () => ({
    ownerUid: uid, readDay: async date => ({ state: "ready", day: date === previous ? before : movedProjection }),
    status: async () => ({ state: "fresh" }),
  }) });
  await expect(reader(new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } }), previous, corrected))
    .resolves.toMatchObject({ state: "ready", days: [
      { date: previous, result: { state: "pending" } }, { date: corrected, result: { state: "pending" } },
    ] });

  await store.recordObservation({ sequence: 2, expectedRevision: 0, ...night(corrected, clock + 1, clock - 50, "awakeMinutes") });
  expect((await store.projectDay(corrected, 2)).metrics.awakeMinutes?.value).toBe(60);
  await expect(store.recordObservation({ sequence: 4, expectedRevision: 1, correction: "restore",
    metric: "sleepHours", date: previous, observedAt: clock + 3, restoresRevision: 1 })).resolves.toMatchObject({ state: "conflict" });
  await store.recordObservation({ sequence: 4, expectedRevision: 1, correction: "withdraw",
    metric: "sleepHours", evidenceRef: evidence.authorizeWithdrawal({ metric: "sleepHours", date: corrected, expectedRevision: 1, sourceUpdatedAt: clock + 3 }),
    date: corrected, observedAt: clock + 4, sourceUpdatedAt: clock + 3 });
  expect((await store.projectDay(corrected, 3)).metrics).toMatchObject({
    sleepHours: { state: "missing" }, awakeMinutes: { state: "pending" },
  });
  await store.recordObservation({ sequence: 5, expectedRevision: 2, correction: "restore",
    metric: "sleepHours", date: corrected, observedAt: clock + 5, restoresRevision: 1 });
  const restored = await store.projectDay(corrected, 4);
  expect(restored.metrics).toMatchObject({ sleepHours: { value: 7, observationRevision: 3 }, awakeMinutes: { state: "pending" } });
  expect([...rows].filter(([key]) => key.includes("/versions/")).map(([, value]) => value)).toEqual(expect.arrayContaining([
    expect.objectContaining({ sourceDate: previous, revision: 1, action: "measure" }),
    expect.objectContaining({ sourceDate: corrected, revision: 1, action: "correct" }),
    expect.objectContaining({ sourceDate: corrected, revision: 2, action: "withdraw" }),
    expect.objectContaining({ sourceDate: corrected, revision: 3, action: "restore" }),
  ]));
  await expect(store.recordObservation({ sequence: 5, expectedRevision: 1, correction: "correct",
    ...night(previous, clock + 7, clock + 6) })).resolves.toEqual({ state: "recorded", revision: 2 });
  await expect(store.readDay(corrected)).resolves.toEqual({ state: "pending" });
  const returned = await store.projectDay(previous, 2);
  expect(returned.metrics).toMatchObject({ sleepHours: { value: 7, observationRevision: 2 }, awakeMinutes: { state: "pending" } });
});

it("keeps genuinely independent nights distinct and withholds a competing interval on an occupied date", async () => {
  const { store, evidence } = await storeFixture();
  const night = (sourceDate: string, hour: number) => {
    const end = Date.parse(sourceDate) + hour * 3_600_000;
    return evidence.provide({ sourceDate, civilDay: "closed", observedAt: clock + hour,
      responses: [sleepResponse(sourceDate, end - 8 * 3_600_000, end, 0, 0)] }, "sleepHours");
  };
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...night(date, 8) });
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...night(nextDate, 8) });
  for (const measuredDate of [date, nextDate]) {
    expect((await store.projectDay(measuredDate, 0)).metrics.sleepHours).toMatchObject({ value: 7, state: "measured" });
  }
  await expect(store.recordObservation({ sequence: 2, expectedRevision: 1, ...night(nextDate, 10) }))
    .resolves.toMatchObject({ state: "conflict", revision: 1 });
  expect((await store.projectDay(nextDate, 1)).metrics.sleepHours).toMatchObject({ state: "stale", observationRevision: 1 });
});

it("withholds a different UTC interval that overlaps a verified night on another wake date", async () => {
  const { store, evidence } = await storeFixture();
  const end = Date.parse(nextDate) - 3_600_000;
  const night = (sourceDate: string, end: number) => evidence.provide({
    sourceDate, civilDay: "closed", observedAt: clock,
    responses: [sleepResponse(sourceDate, end - 8 * 3_600_000, end, 0, 0)],
  }, "sleepHours");
  const writes = await Promise.all([
    store.recordObservation({ sequence: 1, expectedRevision: 0, ...night(date, end) }),
    store.recordObservation({ sequence: 2, expectedRevision: 0, ...night(nextDate, end + 2 * 3_600_000) }),
  ]);
  expect(writes).toEqual([{ state: "recorded", revision: 1 }, { state: "conflict", revision: 0 }]);
  expect((await store.projectDay(date, 0)).metrics.sleepHours).toMatchObject({ value: 7, state: "measured" });
  expect((await store.projectDay(nextDate, 0)).metrics.sleepHours?.state).toBe("pending");
  await store.recordObservation({ sequence: 3, expectedRevision: 1, correction: "withdraw", metric: "sleepHours",
    evidenceRef: evidence.authorizeWithdrawal({ metric: "sleepHours", date, expectedRevision: 1, sourceUpdatedAt: clock + 1 }),
    date, observedAt: clock + 2, sourceUpdatedAt: clock + 1 });
  await expect(store.recordObservation({ sequence: 4, expectedRevision: 0, ...night(nextDate, end + 2 * 3_600_000) }))
    .resolves.toEqual({ state: "recorded", revision: 1 });
  await expect(store.recordObservation({ sequence: 5, expectedRevision: 2, correction: "restore", metric: "sleepHours",
    date, observedAt: clock + 3, restoresRevision: 1 })).resolves.toEqual({ state: "conflict", revision: 2 });
});

it("keeps a stale head through unknown coverage and clears it only on complete corroboration", async () => {
  const { store, active } = await storeFixture();
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(0) });
  await store.recordObservation({ sequence: 2, expectedRevision: 1, measurement: {
    sourceDate: date, metric: "activeKcal", endpoints: ["wellnessV1"], civilDay: "closed", state: "failed", observedAt: clock + 1,
  } });
  await store.recordObservation({ sequence: 3, expectedRevision: 1, ...active(0, clock + 2, undefined, "partial") });
  await store.recordObservation({ sequence: 4, expectedRevision: 1, ...active(0, clock + 3, undefined, "unknown") });
  expect((await store.projectDay(date, 0)).metrics.activeKcal).toMatchObject({
    state: "stale", value: 0, staleSince: clock + 1, lastCheckedAt: clock + 3, observationRevision: 1,
  });
  await store.recordObservation({ sequence: 5, expectedRevision: 1, ...active(0, clock + 4) });
  expect((await store.projectDay(date, 1)).metrics.activeKcal).toMatchObject({
    state: "measuredZero", observedAt: clock, observationRevision: 1, lastCheckedAt: clock + 4,
  });
});

it("requires a valid Firebase token, the verified owner identity and a matching reader UID", async () => {
  const adapter = vi.fn((ownerUid: string) => ({ ownerUid, readDay: async () => ({ state: "pending" as const }),
    status: async () => ({ state: "fresh" as const }) }));
  const read = createOwnerDailyHealthReader({ reader: adapter });
  verifyIdToken.mockReset().mockImplementation(async (token: string) => {
    if (token === "invalid") throw new Error("auth/invalid-id-token");
    if (token === "expired") throw new Error("auth/id-token-expired");
    return { uid, email: token === "wrong-owner" ? "wrong@example.invalid" : TRAINING_WEB_OWNER_EMAIL,
      email_verified: token !== "unverified" };
  });
  const request = (authorization?: string) => new Request("https://fixture.invalid", {
    headers: authorization ? { Authorization: authorization } : {},
  });
  for (const header of [undefined, "Basic invalid", "Bearer two tokens", "Bearer invalid", "Bearer expired", "Bearer wrong-owner", "Bearer unverified"]) {
    await expect(read(request(header), date, date)).resolves.toEqual({ state: "unauthorized" });
  }
  expect(verifyIdToken.mock.calls.map(([token]) => token)).toEqual(["invalid", "expired", "wrong-owner", "unverified"]);
  expect(adapter).not.toHaveBeenCalled();
  await expect(read(request("bEaReR valid"), date, date)).resolves.toMatchObject({ state: "ready" });
  expect(adapter).toHaveBeenCalledWith(uid);
  const wrongReader = createOwnerDailyHealthReader({ reader: () => adapter("another-uid") });
  await expect(wrongReader(request("Bearer valid"), date, date)).resolves.toEqual({ state: "unauthorized" });
});

it("rejects invalid owner projection or sync metadata at the response boundary", async () => {
  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  const request = new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } });
  const active = resolvedActive(10);
  for (const day of [{ ...active, date: nextDate }, { ...active, projectionRevision: 0 }, resolvedActive(NaN),
    { ...active, projectedAt: clock - 1 }]) {
    const read = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid,
      readDay: async () => ({ state: "ready", day }), status: async () => ({ state: "fresh" }) }) });
    await expect(read(request, date, date)).resolves.toEqual({ state: "unavailable" });
  }
  const read = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid,
    readDay: async () => ({ state: "ready", day: active }), status: async () => ({ state: "fresh", lastAttemptAt: NaN }) }) });
  await expect(read(request, date, date)).resolves.toEqual({ state: "unavailable" });
});

it("projects only qualified managed active calories and preserves explicit zero and native history", () => {
  const base = { date, effectiveFrom: date, historical: { date, move_calories: 70 } };
  const full = resolvedActive(10);
  const cell = full.metrics.activeKcal!;
  expect(projectMeaActiveCalories({ ...base, resolved: resolvedActive(0) })).toMatchObject({ move_calories: 0, state: "measuredZero" });
  expect(projectMeaActiveCalories({ ...base, resolved: full })).toMatchObject({ move_calories: 10, state: "measured" });
  expect(projectMeaActiveCalories({ ...base, effectiveFrom: nextDate })).toMatchObject({ move_calories: 70, sourceProvider: "apple" });
  for (const activeKcal of [
    { ...cell, value: NaN }, { ...cell, value: Infinity }, { ...cell, value: 50_001 },
    { ...cell, state: "measuredZero" }, { ...cell, state: "measured", value: 0 },
    { ...cell, unit: "min" }, { ...cell, definition: "apple.healthkit-active-energy" },
    { ...cell, sourceDate: nextDate }, { ...cell, sourceProvider: "apple" },
    { ...cell, state: "stale", staleSince: clock }, { ...cell, state: "pending", value: undefined },
    { ...cell, window: { kind: "civil-day" } },
    resolvedActive(10, "partial").metrics.activeKcal, resolvedActive(10, "unknown").metrics.activeKcal,
  ] as ResolvedHealthDay["metrics"]["activeKcal"][]) {
    const result = projectMeaActiveCalories({ ...base, resolved: { ...full, metrics: { activeKcal } } });
    expect(result.move_calories).toBeUndefined();
    expect(result.state).not.toMatch(/^measured/);
  }
});

it("withholds malformed MEA snapshots while accepting a plain singleton or matching array entry", () => {
  const base = { date, effectiveFrom: date };
  const full = resolvedActive(10);
  const malformed = [
    null, undefined, 10, date, [], {},
    { ...full, date: undefined }, { ...full, date: "2040-02-30" }, { ...full, date: nextDate },
    Object.create(full), Object.assign(new Date(clock), full), Object.assign([], full),
    { ...full, get date() { throw new Error("unexpected accessor"); } },
  ] as unknown as Parameters<typeof projectMeaActiveCalories>[0]["resolved"][];
  for (const resolved of malformed) {
    expect(projectMeaActiveCalories({ ...base, resolved })).toMatchObject({ move_calories: undefined, state: "pending" });
  }
  expect(projectMeaActiveCalories({ ...base, resolved: full })).toMatchObject({ move_calories: 10, state: "measured" });
  const mixed = [null, {}, { ...full, date: nextDate }, full] as unknown as ResolvedHealthDay[];
  expect(projectMeaActiveCalories({ ...base, resolved: mixed })).toMatchObject({ move_calories: 10, state: "measured" });
});

it("reads only same-date Apple history for MEA before the effective date", () => {
  const input = { date, effectiveFrom: nextDate, resolved: [resolvedActive(10)] };
  expect(projectMeaActiveCalories({ ...input, historical: { date, move_calories: 0 } }))
    .toMatchObject({ sourceProvider: "apple", state: "measuredZero", move_calories: 0 });
  expect(projectMeaActiveCalories({ ...input, historical: { date: nextDate, move_calories: 70 } }))
    .toMatchObject({ sourceProvider: "apple", state: "missing", move_calories: undefined });
});

it("uses the same newest revision for ring energy and MEA across corrections, partial refresh and withdrawal", async () => {
  const { store, active, evidence } = await storeFixture();
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(90, clock, clock - 20) });
  const original = await store.projectDay(date, 0);
  await store.recordObservation({ sequence: 2, expectedRevision: 1, correction: "correct",
    ...active(0, clock + 1, clock - 10) });
  const corrected = await store.projectDay(date, 1);
  const read = (daily: readonly ResolvedHealthDay[]) => {
    const report = buildDailyHealthReport({ asOf: clock + 1000, policy, daily, historical,
      period: { kind: "rolling", days: 3 } });
    return {
      ring: report.daily.find(row => row.date === date)?.metrics.activeKcal,
      mea: projectMeaActiveCalories({ date, effectiveFrom: date, resolved: daily,
        historical: { date, move_calories: 999 } }),
    };
  };
  expect(read([corrected, original])).toMatchObject({
    ring: { state: "measuredZero", value: 0, target: 7 },
    mea: { state: "measuredZero", move_calories: 0, projectionRevision: 2, policyVersion: "review-policy" },
  });
  await store.recordObservation({ sequence: 3, expectedRevision: 2, measurement: {
    sourceDate: date, metric: "activeKcal", endpoints: ["wellnessV2"], civilDay: "closed",
    state: "failed", observedAt: clock + 2,
  } });
  await store.recordObservation({ sequence: 4, expectedRevision: 2, ...active(0, clock + 3, undefined, "partial") });
  const stale = await store.projectDay(date, 2);
  expect(read([original, stale, corrected])).toMatchObject({
    ring: { state: "stale", value: undefined, eligible: false },
    mea: { state: "stale", move_calories: undefined },
  });
  const bound = { date, metric: "activeKcal", expectedRevision: 2, sourceUpdatedAt: clock } as const;
  await store.recordObservation({ ...bound, correction: "withdraw", sequence: 5, observedAt: clock + 4,
    evidenceRef: evidence.authorizeWithdrawal(bound) });
  const withdrawn = await store.projectDay(date, 3);
  expect(read([original, withdrawn, stale, corrected])).toMatchObject({
    ring: { state: "missing", value: undefined, eligible: false },
    mea: { state: "missing", move_calories: undefined, projectionRevision: 4, sourceProvider: "garmin" },
  });
  const noEnergy = { ...corrected, projectionRevision: corrected.projectionRevision + 1, metrics: {} };
  expect(read([noEnergy, corrected, original])).toMatchObject({
    ring: { state: "pending", value: undefined, eligible: false },
    mea: { state: "pending", move_calories: undefined, sourceProvider: "garmin" },
  });
  for (const bad of [{ ...original, projectionRevision: corrected.projectionRevision }, { ...corrected, projectionRevision: NaN },
    { ...corrected, projectionRevision: 3, projectedAt: 0 }]) {
    expect(read([bad, corrected])).toMatchObject({ ring: { state: "pending", value: undefined },
      mea: { state: "pending", move_calories: undefined } });
  }
});

it("retains a dateless negative only within its verified single-day request", () => {
  const end = Date.parse(date) + 8 * 3_600_000;
  const positive = sleepResponse(date, end - 8 * 3_600_000, end, 0, 0);
  const range = { ...positive, query: { ...positive.query, endpoint: "sleepRange" as const } };
  const run = (responses: Parameters<typeof normalizeGarminHealthDay>[0]["responses"]) =>
    normalizeGarminHealthDay({ sourceDate: date, observedAt: clock, civilDay: "closed", responses });
  for (const negative of [{ sleepFromDevice: false }, { sleepWindowConfirmed: false }]) {
    const rows = [{ dailySleepDTO: negative }];
    expect(run([range, { query: positive.query, rows }]).every(cell => cell.state === "failed")).toBe(true);
    expect(() => run([positive, { query: range.query, rows }])).toThrow("response");
    expect(() => run([range, { query: positive.query, rows: [{ calendarDate: nextDate, dailySleepDTO: negative }] }]))
      .toThrow("response");
    expect(run([range, { query: { ...positive.query, startDate: nextDate, endDate: nextDate }, rows }])
      .find(cell => cell.metric === "sleepHours")?.state).toBe("measured");
  }
});

it("requires scoped withdrawal authority and compares correction, withdrawal and restoration receipts on retry", async () => {
  const { store, active, evidence, loseAck, config } = await storeFixture();
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(100, clock, clock - 20) });
  const correct = { sequence: 2, expectedRevision: 1, correction: "correct", ...active(120, clock + 1, clock - 10) } as const;
  loseAck();
  await expect(store.recordObservation(correct)).rejects.toThrow("Lost acknowledgement");
  expect(await store.recordObservation({ ...correct, ...active(120, clock + 1, clock - 10) })).toEqual({ state: "replay", revision: 2 });
  expect(await store.recordObservation({ ...correct, ...active(121, clock + 1, clock - 10) })).toEqual({ state: "conflict", revision: 2 });
  const bound = { date, metric: "activeKcal", expectedRevision: 2, sourceUpdatedAt: clock } as const;
  const withdraw = { ...bound, correction: "withdraw", sequence: 3, observedAt: clock + 2 } as const;
  await expect(store.recordObservation(withdraw)).rejects.toThrow("input");
  for (const change of [{ uid: "other" }, { accountKey: "other" }, { namespace: "other" }, { date: nextDate },
    { metric: "steps" as const }, { expectedRevision: 1 }, { sourceUpdatedAt: clock - 1 }]) {
    const misplaced = createDailyHealthStore({ ...config, readWithdrawal: async () => ({ ...binding, ...bound, ...change }) });
    await expect(misplaced.recordObservation({ ...withdraw, evidenceRef: "fixture" })).rejects.toThrow("input");
  }
  expect((await store.projectDay(date, 0)).metrics.activeKcal).toMatchObject({ value: 120, state: "measured", observationRevision: 2 });
  const authorized = { ...withdraw, evidenceRef: evidence.authorizeWithdrawal(bound) };
  loseAck();
  await expect(store.recordObservation(authorized)).rejects.toThrow("Lost acknowledgement");
  expect(await store.recordObservation({ ...authorized, evidenceRef: evidence.authorizeWithdrawal(bound) })).toEqual({ state: "replay", revision: 3 });
  const later = { ...bound, sourceUpdatedAt: clock + 1 };
  expect(await store.recordObservation({ ...authorized, ...later, evidenceRef: evidence.authorizeWithdrawal(later) }))
    .toEqual({ state: "conflict", revision: 3 });
  const restore = { correction: "restore", date, metric: "activeKcal", expectedRevision: 3, sequence: 4,
    observedAt: clock + 3, restoresRevision: 1 } as const;
  loseAck();
  await expect(store.recordObservation(restore)).rejects.toThrow("Lost acknowledgement");
  expect(await store.recordObservation({ ...restore })).toEqual({ state: "replay", revision: 4 });
  expect(await store.recordObservation({ ...restore, restoresRevision: 2 })).toEqual({ state: "conflict", revision: 4 });
  expect((await store.projectDay(date, 1)).metrics.activeKcal).toMatchObject({ value: 100, state: "measured" });
});

it("includes the normalized parent of a dependent-only score in an ambiguous acknowledgement", async () => {
  const { store, evidence, loseAck } = await storeFixture();
  const end = Date.parse(date) + 8 * 3_600_000;
  const receipt = (seconds: number, metric: "sleepHours" | "sleepScore") => {
    const sample = sleepResponse(date, end - 8 * 3_600_000, end, 0, 0);
    return evidence.provide({ sourceDate: date, observedAt: clock, civilDay: "closed", responses: [
      { ...sample, rows: [{ dailySleepDTO: { ...sample.rows[0].dailySleepDTO as object,
        sleepTimeSeconds: seconds, sleepScores: { overall: { value: 80 } } } }] },
    ] }, metric);
  };
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...receipt(25_200, "sleepHours") });
  const score = (seconds: number) => store.recordObservation({ sequence: 1, expectedRevision: 0, ...receipt(seconds, "sleepScore") });
  loseAck();
  await expect(score(25_200)).rejects.toThrow("Lost acknowledgement");
  expect(await score(25_200)).toEqual({ state: "replay", revision: 1 });
  expect(await score(21_600)).toEqual({ state: "conflict", revision: 1 });
});

it("compares contained, wider, overlapping and equivalent partial windows independently of retrieval time", async () => {
  const { store, evidence } = await storeFixture();
  function observed(sequence: number, revision: number, start: number, end: number, sourceUpdatedAt?: number) {
    const hour = (n: number) => date + "T" + String(n).padStart(2, "0") + ":00:00";
    return store.recordObservation({ sequence, expectedRevision: revision, ...evidence.provide({ sourceDate: date,
      observedAt: clock + sequence, sourceUpdatedAt, civilDay: "open", responses: [{
        query: { endpoint: "wellnessV1", startDate: date, endDate: date }, rows: [{ calendarDate: date, activeKilocalories: 0,
          wellnessStartTimeLocal: hour(start), wellnessStartTimeGmt: hour(start),
          wellnessEndTimeLocal: hour(end), wellnessEndTimeGmt: hour(end) }],
      }] }, "activeKcal") });
  }
  await observed(1, 0, 0, 12);
  await store.recordObservation({ sequence: 2, expectedRevision: 1, measurement: { metric: "activeKcal", sourceDate: date,
    state: "failed", endpoints: ["wellnessV1"], civilDay: "open", observedAt: clock + 2 } });
  await observed(3, 1, 0, 1, clock);
  await observed(4, 1, 5, 17, clock + 1);
  expect((await store.projectDay(date, 0)).metrics.activeKcal).toMatchObject({
    state: "stale", observationRevision: 1, staleSince: clock + 2, lastCheckedAt: clock + 4,
    window: { clocks: { startAt: Date.parse(date), endAt: Date.parse(date) + 12 * 3_600_000 } },
  });
  // The insufficient attempts did not advance the source watermark.
  expect(await observed(5, 1, 0, 15, clock - 1)).toEqual({ state: "recorded", revision: 2 });
  expect(await observed(6, 2, 0, 15)).toEqual({ state: "recorded", revision: 2 });
  expect((await store.projectDay(date, 1)).metrics.activeKcal).toMatchObject({
    state: "measuredZero", observationRevision: 2, observedAt: clock + 5, lastCheckedAt: clock + 6,
  });
});

const childMetrics = ["awakeMinutes", "deepSleepSeconds", "lightSleepSeconds", "remSleepSeconds",
  "sleepStart", "sleepEnd", "sleepScore"] as const;

it.each(childMetrics)("fences both dates and reuses the vacant date under a %s-only policy", async child => {
  const old = "2039-12-31";
  const current = "2040-01-01";
  const boundaryEnd = Date.parse(current) + 3_600_000;
  const { store, evidence } = await storeFixture(old);
  await store.appendPolicy({ version: "child-only", supersedes: "review-policy", effectiveFrom: old, approvedAt: clock,
    zone: "UTC", metricOwners: { [child]: { provider: "garmin", supported: true } } });
  function write(label: string, end: number, offset: number, sequence: number, expectedRevision: number,
    metric: typeof child | "sleepHours", correction?: "correct") {
    const sample = sleepResponse(label, end - 8 * 3_600_000, end, offset, offset);
    return store.recordObservation({ expectedRevision, sequence, correction, ...evidence.provide({
      sourceDate: label, observedAt: clock + sequence, sourceUpdatedAt: clock - 10 + sequence, civilDay: "closed",
      responses: [{ ...sample, rows: [{ dailySleepDTO: { ...sample.rows[0].dailySleepDTO as object,
        deepSleepSeconds: 7_200, lightSleepSeconds: 14_400, remSleepSeconds: 3_600, sleepScores: { overall: { value: 80 } } } }] }],
    }, metric) });
  }
  await write(old, boundaryEnd, -120, 1, 0, "sleepHours");
  await write(old, boundaryEnd, -120, 1, 0, child);
  const before = await store.projectDay(old, 0);
  await write(current, boundaryEnd, 120, 2, 0, "sleepHours", "correct");
  await write(current, boundaryEnd, 120, 2, 0, child);
  const moved = await store.projectDay(current, 0);
  expect(before.metrics.sleepHours).toBeUndefined();
  expect(moved.metrics[child]?.state).toBe("measured");
  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  const read = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid, status: async () => ({ state: "fresh" }),
    readDay: async label => ({ state: "ready", day: label === old ? before : moved }) }) });
  const token = new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } });
  expect(await read(token, old, current)).toMatchObject({ days: [{ result: { state: "pending" } }, { result: { state: "pending" } }] });
  expect(await write(old, boundaryEnd, -120, 1, 0, "sleepHours")).toEqual({ state: "stale", revision: 1 });
  expect(await write(old, boundaryEnd, -120, 1, 0, child)).toEqual({ state: "stale", revision: 1 });
  const independentEnd = Date.parse(old) + 8 * 3_600_000;
  const race = await Promise.all([
    write(old, independentEnd, 0, 3, 1, "sleepHours", "correct"),
    write(old, boundaryEnd, -120, 4, 1, "sleepHours", "correct"),
  ]);
  expect(race).toEqual([{ state: "recorded", revision: 2 }, { state: "conflict", revision: 2 }]);
  expect(await write(old, independentEnd, 0, 3, 1, child)).toEqual({ state: "recorded", revision: 2 });
  expect(await store.recordObservation({ date: old, metric: "sleepHours", correction: "restore", sequence: 5,
    expectedRevision: 2, observedAt: clock + 5, restoresRevision: 1 })).toEqual({ state: "conflict", revision: 2 });
  expect((await store.projectDay(old, 1)).metrics[child]?.state).toBe("measured");
  expect((await store.readDay(current)).state).toBe("ready");
});

it("binds weighted credit to the normalized pair and the corroborating component windows", async () => {
  const { store, evidence, loseAck } = await storeFixture();
  function receipt(metric: "moderateMinutes" | "vigorousMinutes" | "weightedMinutes", moderate: number, vigorous: number,
    completeness: "partial" | "complete" = "complete") {
    return evidence.wellness({ sourceDate: date, observedAt: clock, metric, value: 0, completeness,
      intensity: { moderate, vigorous } });
  }
  const submit = (metric: "moderateMinutes" | "vigorousMinutes" | "weightedMinutes", moderate: number, vigorous: number,
    completeness: "partial" | "complete" = "complete") =>
    store.recordObservation({ sequence: 1, expectedRevision: 0, ...receipt(metric, moderate, vigorous, completeness) });
  loseAck();
  await expect(submit("weightedMinutes", 20, 5)).rejects.toThrow("Lost acknowledgement");
  expect(await submit("weightedMinutes", 20, 5)).toEqual({ state: "replay", revision: 1 });
  expect(await submit("weightedMinutes", 10, 10)).toEqual({ state: "conflict", revision: 1 });
  await submit("moderateMinutes", 20, 5, "partial");
  await submit("vigorousMinutes", 20, 5);
  expect((await store.projectDay(date, 0)).metrics.weightedMinutes).toMatchObject({ state: "stale", value: 30 });
});

it("rechecks stored projection content against its current observation basis", async () => {
  const { rows, store, active } = await storeFixture();
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(10) });
  const projected = await store.projectDay(date, 0);
  const path = "users/" + uid + "/resolvedHealthDays/" + date;
  const stored = rows.get(path) as ResolvedHealthDay;
  rows.set(path, { ...stored, metrics: { ...projected.metrics, activeKcal: { ...projected.metrics.activeKcal, value: 11 } } });
  expect(await store.readDay(date)).toEqual({ state: "pending" });
});

it("permits a newly ordered night after withdrawal and fences restoration of the displaced interval", async () => {
  const { store, evidence } = await storeFixture();
  const night = (hour: number, seq: number) => {
    const end = Date.parse(date) + hour * 3_600_000;
    return evidence.provide({ sourceDate: date, observedAt: clock + seq, sourceUpdatedAt: clock - 10 + seq, civilDay: "closed",
      responses: [sleepResponse(date, end - 8 * 3_600_000, end, 0, 0)] }, "sleepHours");
  };
  const first = { sequence: 1, expectedRevision: 0, ...night(8, 1) };
  await store.recordObservation(first);
  const sourceUpdatedAt = clock - 8;
  const evidenceRef = evidence.authorizeWithdrawal({ date, metric: "sleepHours", expectedRevision: 1, sourceUpdatedAt });
  await store.recordObservation({ sequence: 2, expectedRevision: 1, date, metric: "sleepHours",
    correction: "withdraw", observedAt: clock + 2, sourceUpdatedAt, evidenceRef });
  expect((await store.projectDay(date, 0)).sleepMembership).toEqual({ state: "vacant" });
  expect(await store.recordObservation(first)).toEqual({ state: "stale", revision: 2 });
  expect(await store.recordObservation({ sequence: 3, expectedRevision: 2, ...night(20, 3) })).toEqual({ state: "recorded", revision: 3 });
  expect(await store.recordObservation({ sequence: 4, expectedRevision: 3, date, metric: "sleepHours",
    observedAt: clock + 4, correction: "restore", restoresRevision: 1 })).toEqual({ state: "conflict", revision: 3 });
  expect((await store.projectDay(date, 1)).sleepMembership).toMatchObject({ state: "assigned",
    endAt: Date.parse(date) + 20 * 3_600_000, observationRevision: 3 });
});

it("keeps historical Apple energy and Apple-owned step values under their source definitions", async () => {
  expect(projectMeaActiveCalories({ date, effectiveFrom: nextDate, historical: { date, move_calories: 50_001 } }))
    .toMatchObject({ move_calories: 50_001, state: "measured", sourceProvider: "apple" });
  const day = resolvedActive(1);
  const steps = { ...day.metrics.activeKcal!, sourceProvider: "apple" as const, definition: "apple.healthkit-steps",
    unit: "count" as const, state: "measured" as const, value: 200_001 };
  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  const read = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid, status: async () => ({ state: "fresh" }),
    readDay: async () => ({ state: "ready", day: { ...day, metrics: { steps } } }) }) });
  expect(await read(new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } }), date, date))
    .toMatchObject({ days: [{ result: { day: { metrics: { steps: { value: 200_001 } } } } }] });
});

it("withholds overlapping mixed snapshots after withdrawal and reassignment to a distinct interval", async () => {
  const { store, evidence } = await storeFixture();
  const end = Date.parse(nextDate) - 3_600_000;
  const night = (label: string, wake: number, seq: number) => evidence.provide({ sourceDate: label,
    observedAt: clock + seq, civilDay: "closed", responses: [sleepResponse(label, wake - 8 * 3_600_000, wake, 0, 0)] }, "sleepHours");
  await store.recordObservation({ expectedRevision: 0, sequence: 1, ...night(date, end, 1) });
  const old = await store.projectDay(date, 0);
  const withdrawal = { metric: "sleepHours", date, expectedRevision: 1, sourceUpdatedAt: clock } as const;
  await store.recordObservation({ ...withdrawal, correction: "withdraw", sequence: 2, observedAt: clock + 2,
    evidenceRef: evidence.authorizeWithdrawal(withdrawal) });
  await store.recordObservation({ expectedRevision: 0, sequence: 3, ...night(nextDate, end + 2 * 3_600_000, 3) });
  const current = await store.projectDay(nextDate, 0);
  const report = (daily: ResolvedHealthDay[]) => buildDailyHealthReport({ asOf: Date.parse(nextDate), period: { kind: "month" },
    policy, historical, daily }).prospective?.rings.find(ring => ring.metric === "sleepHours");
  expect(report([old, current])?.measuredSubtotal).toBe(0);
  expect(report([await store.projectDay(date, 1), current])?.measuredSubtotal).toBe(7);
});

it("rejects weighted credit contradicted by both fully measured components in the same projection", async () => {
  const first = "2039-12-26"; // Monday
  const start = Date.parse(first);
  const { store, evidence } = await storeFixture(first);
  const owner = { provider: "garmin", supported: true } as const;
  await store.appendPolicy({ version: "intensity", supersedes: "review-policy", effectiveFrom: first, zone: "UTC",
    approvedAt: clock, metricOwners: { moderateMinutes: owner, vigorousMinutes: owner, weightedMinutes: owner } });
  const verified: ResolvedHealthDay[] = [];
  for (let index = 0; index < 7; index++) {
    const label = new Date(start + index * 86400000).toISOString().slice(0, 10);
    for (const metric of ["moderateMinutes", "vigorousMinutes", "weightedMinutes"] as const) {
      await store.recordObservation({ sequence: 1, expectedRevision: 0, ...evidence.wellness({ sourceDate: label,
        observedAt: clock, metric, value: 0, intensity: { moderate: 0, vigorous: 0 } }) });
    }
    verified.push(await store.projectDay(label, 0));
  }
  const forged = verified.map(day => ({ ...day, metrics: { ...day.metrics, weightedMinutes: {
    ...day.metrics.weightedMinutes!, value: 10, state: "measured" as const,
  } } }));
  const report = (daily: ResolvedHealthDay[]) => buildDailyHealthReport({ daily, asOf: Date.parse("2040-01-01T23:59:59Z"),
    period: { kind: "week" }, historical, policy: { ...policy, effectiveFrom: first,
      goals: [{ ...policy.goals[0], effectiveFrom: first }] } }).prospective?.intensity[0];
  expect(report(verified)).toMatchObject({ measuredSubtotal: 0, achieved: false });
  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  const read = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid, readDay: async () => ({
    state: "ready", day: forged[0] }), status: async () => ({ state: "fresh" }) }) });
  const payload = await read(new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } }), first, first);
  const result = report(forged);
  expect(payload.state).toBe("unavailable");
  expect(result).toMatchObject({ measuredSubtotal: 0, achieved: undefined });
});

it("checks the component evidence against the projection, visible revisions and common acquisition window", async () => {
  const { store, evidence, active } = await storeFixture();
  const garmin = { provider: "garmin", supported: true } as const;
  await store.appendPolicy({ version: "components", supersedes: "review-policy", effectiveFrom: date,
    zone: "UTC", approvedAt: clock, metricOwners: {
      activeKcal: garmin, weightedMinutes: garmin, moderateMinutes: garmin, vigorousMinutes: garmin,
    } });
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(100) });
  for (const metric of ["moderateMinutes", "vigorousMinutes", "weightedMinutes"] as const) {
    await store.recordObservation({ sequence: 1, expectedRevision: 0, ...evidence.wellness({
      sourceDate: date, observedAt: clock, value: 0, metric, intensity: { moderate: 10, vigorous: 5 },
    }) });
  }
  const snapshot = await store.projectDay(date, 0);
  const basis = snapshot.intensityBasis!;
  const report = (day: ResolvedHealthDay) => buildDailyHealthReport({ daily: [day], asOf: Date.parse(date),
    period: { kind: "day" }, historical, policy }).daily[0].metrics;
  const weightedOnly = { ...snapshot, metrics: { weightedMinutes: snapshot.metrics.weightedMinutes } };
  expect(report(snapshot).weightedMinutes.value).toBe(20);
  expect(report(weightedOnly).weightedMinutes.value).toBe(20);
  const moderate = basis.moderateMinutes;
  const wrongClocks = { ...moderate.window.clocks!, endAt: Date.parse(date) + 12 * 3_600_000 };
  const variants: ResolvedHealthDay[] = [
    { ...snapshot, intensityBasis: undefined },
    { ...snapshot, intensityBasis: { ...basis, projectionRevision: snapshot.projectionRevision + 1 } },
    { ...snapshot, intensityBasis: { ...basis, weightedRevision: basis.weightedRevision + 1 } },
    { ...snapshot, intensityBasis: { ...basis, moderateMinutes: { ...moderate, observationRevision: 2 } } },
    { ...snapshot, metrics: { ...snapshot.metrics, moderateMinutes: { ...moderate, state: "stale", value: 10, staleSince: clock } } },
    { ...snapshot, intensityBasis: { ...basis, moderateMinutes: { ...moderate, state: "missing", value: undefined } } },
    { ...snapshot, intensityBasis: { ...basis, moderateMinutes: { ...moderate, window: { kind: "civil-day", clocks: wrongClocks },
      completeness: "partial" } } },
    { ...snapshot, intensityBasis: { ...basis, moderateMinutes: { ...moderate, lastCheckedAt: clock + 1 } } },
    { ...snapshot, intensityBasis: { ...basis, moderateMinutes: { ...moderate, sourceDate: nextDate } } },
    { ...snapshot, intensityBasis: { ...basis, moderateMinutes: { ...moderate, definition: "apple.exercise-time" } } },
    { ...snapshot, metrics: { ...snapshot.metrics, weightedMinutes: { ...snapshot.metrics.weightedMinutes!,
      state: "measured", value: 21 } } },
  ];
  verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
  for (const day of variants) {
    const metrics = report(day);
    expect(metrics.weightedMinutes).toMatchObject({ state: "pending", eligible: false });
    expect(metrics.activeKcal.value).toBe(100);
    expect(projectMeaActiveCalories({ date, effectiveFrom: date, resolved: day }).move_calories).toBe(100);
    const read = createOwnerDailyHealthReader({ reader: () => ({ ownerUid: uid, readDay: async () => ({
      state: "ready", day }), status: async () => ({ state: "disabled" }) }) });
    const payload = await read(new Request("https://fixture.invalid", { headers: { Authorization: "Bearer valid" } }), date, date);
    expect(payload).toMatchObject({ state: "ready", days: [{ result: { state: "ready", day: {
      metrics: { activeKcal: { value: 100 } },
    } } }] });
    expect(JSON.stringify(payload)).not.toContain("weightedMinutes");
  }
});

it.each(childMetrics)("keeps %s timestamps and unrelated energy through a delayed parent failure, replay and recovery", async child => {
  const { store, active, evidence } = await storeFixture();
  const garmin = { provider: "garmin", supported: true } as const;
  await store.appendPolicy({ version: "sleep-child", supersedes: "review-policy", effectiveFrom: date,
    approvedAt: clock, zone: "UTC", metricOwners: { [child]: garmin, activeKcal: garmin } });
  const end = Date.parse(date) + 8 * 3_600_000;
  const sample = sleepResponse(date, end - 8 * 3_600_000, end, 0, 0);
  function receipt(metric: "sleepHours" | typeof child, offset: number, hours = 7) {
    return evidence.provide({ sourceDate: date, observedAt: clock + offset, sourceUpdatedAt: clock - 10 + offset,
      civilDay: "closed", responses: [{ ...sample, rows: [{ dailySleepDTO: { ...sample.rows[0].dailySleepDTO as object,
        sleepTimeSeconds: hours * 3600, awakeSleepSeconds: (8 - hours) * 3600, deepSleepSeconds: 3600,
        remSleepSeconds: 3600, lightSleepSeconds: (hours - 2) * 3600, sleepScores: { overall: { value: 77 } } } }] }] }, metric);
  }
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(100) });
  await store.recordObservation({ sequence: 1, expectedRevision: 0, ...receipt("sleepHours", 0) });
  const observed = { sequence: 3, expectedRevision: 0, ...receipt(child, 2) };
  await store.recordObservation(observed);
  const before = await store.projectDay(date, 0);
  expect(before.metrics[child]).toMatchObject({ state: "measured", observedAt: clock + 2, observationRevision: 1 });
  const delayed = { sequence: 2, expectedRevision: 1, measurement: { metric: "sleepHours", state: "failed",
    endpoints: ["sleepDay"], sourceDate: date, observedAt: clock + 1, civilDay: "closed" } } as const;
  expect(await store.recordObservation(delayed)).toEqual({ state: "recorded", revision: 1 });
  expect(await store.readDay(date)).toEqual({ state: "pending" });
  const pending = await store.projectDay(date, 1);
  expect(pending.sleepMembership).toMatchObject({ state: "assigned", staleSince: clock + 1, observationRevision: 1, endAt: end });
  expect(pending.metrics[child]).toMatchObject({ state: "pending", observedAt: clock + 2, lastCheckedAt: clock + 2, observationRevision: 1 });
  expect(pending.metrics[child]).not.toHaveProperty("staleSince");
  expect(pending.metrics[child]?.value).toBeUndefined();
  expect(pending.metrics.activeKcal?.value).toBe(100);
  expect(await store.recordObservation(delayed)).toEqual({ state: "replay", revision: 1 });
  expect(await store.recordObservation(observed)).toEqual({ state: "replay", revision: 1 });
  expect(await store.readDay(date)).toEqual({ state: "ready", day: pending });
  await store.recordObservation({ sequence: 4, expectedRevision: 1, ...receipt("sleepHours", 3) });
  const recovered = await store.projectDay(date, 2);
  expect(recovered.metrics[child]).toEqual(before.metrics[child]);
  expect(recovered.sleepMembership?.state === "assigned" && recovered.sleepMembership.staleSince).toBeUndefined();
  await store.recordObservation({ sequence: 5, expectedRevision: 1, correction: "correct", ...receipt("sleepHours", 4, 6) });
  expect((await store.projectDay(date, 3)).metrics[child]?.state).toBe("pending");
  await store.recordObservation({ sequence: 6, expectedRevision: 1, ...receipt(child, 5, 6) });
  const requalified = await store.projectDay(date, 4);
  expect(requalified.metrics[child]).toMatchObject({ state: "measured", observedAt: clock + 5, observationRevision: 2 });
  expect(requalified.metrics.activeKcal?.value).toBe(100);
  expect(await store.readDay(date)).toEqual({ state: "ready", day: requalified });
});
