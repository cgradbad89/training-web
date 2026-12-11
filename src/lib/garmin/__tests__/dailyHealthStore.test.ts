import { describe, expect, it, vi } from "vitest";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createOwnerDailyHealthReader, projectMeaActiveCalories } from "@/services/dailyHealth";
import { appleDailyDefinitions } from "@/types/dailyHealth";
import { createDailyHealthStore } from "../dailyHealthStore";
import { dailyHealthEvidence } from "./dailyHealthFixtures";
import { mockFirestore } from "./mockFirestore";

const sourceDate = "2040-01-04";
const before = "2040-01-03";
const observedAt = Date.parse("2040-01-05T12:00:00Z");
const uid = "fixture-owner";
const owner = { uid, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true };
const garmin = { provider: "garmin", supported: true } as const;
const policy = { version: "garmin-1", effectiveFrom: sourceDate, zone: "America/New_York", approvedAt: observedAt,
  metricOwners: { activeKcal: garmin, steps: garmin, overnightHrv: { ...garmin, supported: false } } } as const;
const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
vi.mock("@/lib/firebaseAdmin", () => ({ getAuth: () => ({ verifyIdToken }) }));

const scope = { accountKey: "private-fixture-account", namespace: "private-fixture-namespace" };

function fixture(readAppleSnapshot?: Parameters<typeof createDailyHealthStore>[0]["readAppleSnapshot"]) {
  const db = mockFirestore();
  const { wellness, readEvidence, authorizeWithdrawal, readWithdrawal } = dailyHealthEvidence({ uid, ...scope });
  const active = (value: number, when = observedAt, sourceUpdatedAt?: number, endpoint?: "wellnessV1" | "wellnessV2") =>
    wellness({ sourceDate, observedAt: when, value, sourceUpdatedAt, endpoint });
  const config = { fixture: true, firestore: db.firestore, owner, scope, readEvidence, readWithdrawal, now: () => observedAt + 10_000, readAppleSnapshot } as const;
  return { ...db, config, active, wellness, authorizeWithdrawal, store: createDailyHealthStore(config) };
}

describe("daily health observation and projection transactions", () => {
  it("writes one observation revision for an idempotent replay and equivalent provider responses", async () => {
    const { rows, store, active } = fixture();
    await store.appendPolicy(policy);
    const write = { sequence: 1, expectedRevision: 0, ...active(0) };
    await expect(store.recordObservation(write)).resolves.toEqual({ state: "recorded", revision: 1 });
    await expect(store.recordObservation(write)).resolves.toEqual({ state: "replay", revision: 1 });
    await expect(store.recordObservation({ sequence: 2, expectedRevision: 1,
      ...active(0, observedAt + 1, undefined, "wellnessV2") })).resolves.toEqual({ state: "recorded", revision: 1 });
    expect([...rows.keys()].filter(key => key.includes("/versions/"))).toHaveLength(1);
    expect(await store.readDay(sourceDate)).toEqual({ state: "pending" });
    const projection = await store.projectDay(sourceDate, 0);
    expect(projection.metrics.activeKcal).toMatchObject({ state: "measuredZero", value: 0, observedAt,
      lastCheckedAt: observedAt + 1, observationRevision: 1, definition: "garmin.daily-active-energy", unit: "kcal" });
    expect(projection.metrics.steps).toMatchObject({ state: "pending" });
    expect(projection.metrics.overnightHrv).toMatchObject({ state: "unsupported" });
    expect(JSON.stringify(projection)).not.toContain(scope.accountKey);
    expect(JSON.stringify(projection)).not.toContain("wellnessV1");
  });

  it("keeps last verified evidence after failed, null and older responses", async () => {
    const { store, active } = fixture();
    await store.appendPolicy(policy);
    const base = { metric: "activeKcal", sourceDate, civilDay: "closed", endpoints: ["wellnessV2"] } as const;
    await store.recordObservation({ sequence: 1, expectedRevision: 0,
      measurement: { ...base, state: "failed", observedAt: observedAt - 1 } });
    expect((await store.projectDay(sourceDate, 0)).metrics.activeKcal?.state).toBe("failed");
    await store.recordObservation({ sequence: 2, expectedRevision: 0, ...active(110) });
    await store.recordObservation({ sequence: 4, expectedRevision: 1,
      measurement: { ...base, state: "missing", observedAt: observedAt + 2 } });
    await expect(store.recordObservation({ sequence: 3, expectedRevision: 1, ...active(4, observedAt + 3) }))
      .resolves.toEqual({ state: "stale", revision: 1 });
    await expect(store.readDay(sourceDate)).resolves.toEqual({ state: "pending" });
    expect((await store.projectDay(sourceDate, 1)).metrics.activeKcal).toMatchObject({
      state: "stale", value: 110, staleSince: observedAt + 2, observedAt, observationRevision: 1,
    });
  });

  it("records explicit correction, verified withdrawal and restoration as increasing immutable revisions", async () => {
    const { rows, store, active, authorizeWithdrawal } = fixture();
    await store.appendPolicy(policy);
    await store.recordObservation({ sequence: 1, expectedRevision: 0,
      ...active(100, observedAt, observedAt - 50) });
    const correction = { sequence: 2, expectedRevision: 1, correction: "correct",
      ...active(0, observedAt + 100, observedAt) } as const;
    await expect(store.recordObservation(correction)).resolves.toEqual({ state: "recorded", revision: 2 });
    await expect(store.recordObservation({ sequence: 3, expectedRevision: 2, ...active(90, observedAt + 101, observedAt - 1) })).resolves.toEqual({ state: "stale", revision: 2 });
    const withdrawal = { sequence: 3, expectedRevision: 2, correction: "withdraw", metric: "activeKcal", date: sourceDate,
      evidenceRef: authorizeWithdrawal({ metric: "activeKcal", date: sourceDate, expectedRevision: 2, sourceUpdatedAt: observedAt + 150 }),
      observedAt: observedAt + 200, sourceUpdatedAt: observedAt + 150 } as const;
    await expect(store.recordObservation(withdrawal)).resolves.toEqual({ state: "recorded", revision: 3 });
    const withdrawn = (await store.projectDay(sourceDate, 0)).metrics.activeKcal;
    expect(withdrawn).toMatchObject({ state: "missing", observationRevision: 3 });
    expect(withdrawn).not.toHaveProperty("value");
    await expect(store.recordObservation({ sequence: 4, expectedRevision: 3, ...active(10, observedAt + 300) }))
      .resolves.toEqual({ state: "stale", revision: 3 });
    await store.recordObservation({ correction: "restore", metric: "activeKcal", date: sourceDate,
      sequence: 5, expectedRevision: 3, observedAt: observedAt + 400, restoresRevision: 1 });
    expect((await store.projectDay(sourceDate, 1)).metrics.activeKcal).toMatchObject({ value: 100, observationRevision: 4, observedAt });
    expect([...rows].filter(([key]) => key.includes("/versions/")).map(([, value]) => value)).toMatchObject([
      { revision: 1, action: "measure" }, { revision: 2, priorRevision: 1, action: "correct" },
      { revision: 3, priorRevision: 2, action: "withdraw", measurement: null },
      { revision: 4, priorRevision: 3, restoresRevision: 1, action: "restore" },
    ]);
  });

  it("rejects observation and projection races and replays an ambiguous commit", async () => {
    const { store, loseAck, active } = fixture();
    await store.appendPolicy(policy);
    const write = { sequence: 1, expectedRevision: 0, ...active(100) };
    loseAck("garminPrivate/");
    await expect(store.recordObservation(write)).rejects.toThrow("Lost acknowledgement");
    await expect(store.recordObservation(write)).resolves.toEqual({ state: "replay", revision: 1 });
    const writes = await Promise.all([
      store.recordObservation({ sequence: 2, expectedRevision: 1, ...active(110, observedAt + 1, observedAt) }),
      store.recordObservation({ sequence: 3, expectedRevision: 1, ...active(120, observedAt + 2, observedAt + 1) }),
    ]);
    expect(writes.map(result => result.state)).toEqual(["recorded", "conflict"]);
    const projects = await Promise.allSettled([store.projectDay(sourceDate, 0), store.projectDay(sourceDate, 0)]);
    expect(projects.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((await store.projectDay(sourceDate, 1)).metrics.activeKcal).toMatchObject({ value: 110, observationRevision: 2 });
  });

  it("selects the effective source and restores policies by replacing the whole day", async () => {
    const readAppleSnapshot = vi.fn(async (_transaction, date: string) => ({
      date, revision: 1, metrics: { activeKcal: { state: "measured", value: 90, sourceDate: date, sourceProvider: "apple",
        unit: "kcal", definition: appleDailyDefinitions.activeKcal, civilDay: "closed", completeness: "complete",
        window: { kind: "civil-day" } } },
    } as const));
    const { store, rows } = fixture(readAppleSnapshot);
    const applePolicy = { ...policy, version: "apple-1", effectiveFrom: before,
      metricOwners: { activeKcal: { provider: "apple", supported: true } } } as const;
    await expect(store.readDay(before)).resolves.toEqual({ state: "legacy" });
    await store.appendPolicy(applePolicy);
    await store.appendPolicy({ ...policy, supersedes: applePolicy.version });
    const historical = await store.projectDay(before, 0);
    expect(historical.metrics.activeKcal).toMatchObject({ sourceProvider: "apple", value: 90, sourceDate: before });
    const cutoff = await store.projectDay(sourceDate, 0);
    expect(cutoff.metrics.activeKcal).toMatchObject({ state: "pending", sourceProvider: "garmin" });
    expect(readAppleSnapshot).toHaveBeenCalledOnce();

    await store.appendPolicy({ ...applePolicy, effectiveFrom: sourceDate, version: "rollback-1", supersedes: policy.version });
    await expect(store.readDay(sourceDate)).resolves.toEqual({ state: "pending" });
    const rollback = await store.projectDay(sourceDate, 1);
    expect(rollback).toMatchObject({ projectionRevision: 2, policyVersion: "rollback-1" });
    expect(Object.keys(rollback.metrics)).toEqual(["activeKcal"]);
    expect(rows.get("users/" + uid + "/resolvedHealthDays/" + sourceDate)).not.toHaveProperty("metrics.steps");
    expect(await store.readDay(before)).toMatchObject({ day: { projectionRevision: 1, policyVersion: applePolicy.version } });
  });

  it("withholds fresh weighted minutes after a partially committed component update", async () => {
    const { store, wellness } = fixture();
    await store.appendPolicy({ ...policy, metricOwners: { weightedMinutes: garmin } });
    const intensity = (metric: "moderateMinutes" | "vigorousMinutes" | "weightedMinutes",
      sequence: number, expectedRevision: number) => store.recordObservation({
      sequence, expectedRevision,
      ...wellness({ metric, value: 0, sourceDate, observedAt: observedAt + sequence,
        sourceUpdatedAt: observedAt + sequence, intensity: { moderate: sequence === 1 ? 20 : 10, vigorous: 5 } }),
    });
    await intensity("moderateMinutes", 1, 0);
    await intensity("vigorousMinutes", 1, 0);
    await intensity("weightedMinutes", 1, 0);
    expect((await store.projectDay(sourceDate, 0)).metrics.weightedMinutes).toMatchObject({ state: "measured", value: 30 });
    await intensity("moderateMinutes", 2, 1);
    expect(await store.readDay(sourceDate)).toEqual({ state: "pending" });
    expect((await store.projectDay(sourceDate, 1)).metrics.weightedMinutes).toMatchObject({ state: "stale", value: 30 });
    await intensity("vigorousMinutes", 2, 1);
    await intensity("weightedMinutes", 2, 1);
    expect((await store.projectDay(sourceDate, 2)).metrics.weightedMinutes).toMatchObject({ state: "measured", value: 20 });
  });

  it("rejects a disabled or unverified persistence configuration before any read", () => {
    const { config } = fixture();
    expect(() => createDailyHealthStore({ ...config, owner: { ...owner, emailVerified: false } })).toThrow("owner");
  });
});

describe("owner-only daily health and MEA compatibility", () => {
  const request = new Request("https://fixture.invalid/", { headers: { Authorization: "Bearer fixture-owner-token" } });
  it("short-circuits missing or cross-owner sessions and leaves an unwired reader disabled", async () => {
    const adapter = vi.fn(() => ({ ownerUid: "different-uid", readDay: vi.fn(), status: vi.fn() }));
    const scoped = createOwnerDailyHealthReader({ reader: adapter });
    expect(await scoped(new Request("https://fixture.invalid/"), sourceDate, sourceDate)).toEqual({ state: "unauthorized" });
    expect(adapter).not.toHaveBeenCalled();
    verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
    const disabled = createOwnerDailyHealthReader({});
    expect(await scoped(request, sourceDate, sourceDate)).toEqual({ state: "unauthorized" });
    expect(adapter.mock.results[0].value.readDay).not.toHaveBeenCalled();
    expect(await disabled(request, sourceDate, sourceDate)).toEqual({ state: "disabled" });
  });

  it("returns bounded owner data and preserves opt-in date-aware MEA calorie continuity", async () => {
    const { store, active } = fixture();
    await store.appendPolicy(policy);
    await store.recordObservation({ sequence: 1, expectedRevision: 0, ...active(0) });
    const resolved = await store.projectDay(sourceDate, 0);
    verifyIdToken.mockResolvedValue({ uid, email: TRAINING_WEB_OWNER_EMAIL, email_verified: true });
    const reader = createOwnerDailyHealthReader({
      reader: () => ({ ...store, status: async () => ({ state: "fresh", lastSuccessAt: observedAt }) }) });
    await expect(reader(request, before, sourceDate)).resolves.toMatchObject({ state: "ready", days: [
      { date: before, result: { state: "legacy" } }, { date: sourceDate, result: { state: "ready", day: { projectionRevision: 1 } } },
    ], sync: { state: "fresh" } });
    await expect(reader(request, "2040-01-01", "2040-02-01")).resolves.toEqual({ state: "unavailable" });
    expect(projectMeaActiveCalories({ effectiveFrom: sourceDate, date: before, historical: { date: before, move_calories: 45 } }))
      .toMatchObject({ move_calories: 45, sourceProvider: "apple" });
    expect(projectMeaActiveCalories({ effectiveFrom: sourceDate, date: sourceDate, resolved }))
      .toMatchObject({ move_calories: 0, sourceProvider: "garmin", state: "measuredZero" });
    expect(projectMeaActiveCalories({ effectiveFrom: sourceDate, date: sourceDate, historical: { date: sourceDate, move_calories: 45 } }))
      .toMatchObject({ move_calories: undefined, state: "pending" });
  });
});
