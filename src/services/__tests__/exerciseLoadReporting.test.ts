import { describe, expect, it, vi } from "vitest";
import {
  createExerciseLoadIntegration, type ExerciseLoadEvidence, type ExerciseLoadFixture, type ExerciseLoadKey, type ExerciseLoadStore, type SyntheticExerciseLoadIntegration,
} from "@/lib/garmin/exerciseLoadEvidence";
import type { HealthWorkout } from "@/types/healthWorkout";
import { makeRun } from "@/utils/__tests__/fixtures/hybridFixture";
import { resolveDisplayLoad } from "@/utils/trainingLoad";
import { createExerciseLoadReport } from "../exerciseLoadReporting";

const key = (workoutId = "zero", ownerUid = "fixture-owner", definition = "invented-basis-a"): ExerciseLoadKey =>
  ({ ownerUid, workoutId, definition });
const link = (workoutId = "zero", publicationRevision = 1) => ({ workoutId, publicationRevision, activeGeneration: "fixture-generation" });
const fixture = (overrides: Partial<ExerciseLoadFixture> = {}): ExerciseLoadFixture => ({
  key: key(), workout: link(), revision: 1, evidenceRef: "fixture-receipt",
  observedAt: "2030-11-03T15:00:00Z", recordedAt: "2030-11-03T15:01:00Z",
  measurement: { state: "measured", value: 0 }, ...overrides,
});
const asOf = "2030-11-05T23:00:00Z";

function fixtureStore() {
  const history = new Map<string, ExerciseLoadEvidence[]>();
  const store: ExerciseLoadStore = {
    async transact(scope, decide) {
      const id = JSON.stringify(scope);
      const rows = history.get(id) ?? [];
      const outcome = decide(rows.at(-1) ?? null);
      if (outcome.append) history.set(id, [...rows, outcome.append]);
      return outcome.state;
    },
    async readAt(scope, cutoff) {
      return (history.get(JSON.stringify(scope)) ?? []).findLast(row => Date.parse(row.recordedAt) <= Date.parse(cutoff)) ?? null;
    },
  };
  return store;
}

function fixtureIntegration(store: ExerciseLoadStore = fixtureStore()) {
  const acquire = vi.fn<SyntheticExerciseLoadIntegration["acquire"]>();
  const config = { mode: "synthetic" as const, store, acquire };
  return { acquire, config, integration: createExerciseLoadIntegration(config) };
}

function workout(workoutId: string, date: string, overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return { ...makeRun({ id: workoutId, date, pace: 600, hr: 150 }), ...overrides };
}

function published(workoutId: string, date: string, overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return workout(workoutId, date, { ...link(workoutId), sourceProvider: "garmin", publicationStatus: "published", ...overrides });
}

const request = {
  ownerUid: key().ownerUid, timeZone: "America/New_York", asOf, scope: "all-activities" as const,
  startDate: "2030-11-02", endDate: "2030-11-05",
  completeRosterDates: new Set(["2030-11-02", "2030-11-03", "2030-11-05"]),
  maxHr: 190, restingHr: 55,
};

const fakeCutover = { version: "fixture-policy", effectiveFrom: "2030-11-03",
  basis: { source: "garmin" as const, definition: key().definition } };

describe("disabled Exercise Load evidence and source-qualified revisions", () => {
  it("defaults to disabled for acquisition and reads", async () => {
    const integration = createExerciseLoadIntegration();
    await expect(integration.acquire(key())).resolves.toBe("disabled");
    await expect(integration.read(key(), link(), asOf)).resolves.toEqual({ state: "disabled" });
  });

  it("retains unqualified provenance and measured zero, isolates keys, and makes concurrent retries idempotent", async () => {
    const { integration, acquire } = fixtureIntegration();
    acquire.mockResolvedValue({ state: "received", fixture: fixture() });
    expect(await Promise.all([integration.acquire(key()), integration.acquire(key())])).toEqual(["inserted", "replayed"]);
    expect(await integration.read(key(), link(), asOf)).toMatchObject({ state: "measured", evidence: {
      key: key(), workout: link(), revision: 1, source: "garmin", metric: "exercise-load", qualification: "unqualified",
      observedAt: "2030-11-03T15:00:00.000Z", recordedAt: "2030-11-03T15:01:00.000Z",
      evidenceRef: "fixture-receipt", measurement: { state: "measured", value: 0 },
    } });
    for (const other of [key("other"), key("zero", "other-owner"), key("zero", key().ownerUid, "different-definition")]) {
      expect(await integration.read(other, link(other.workoutId), asOf)).toEqual({ state: "missing", evidence: null });
    }
  });

  it("rejects invalid observations and prevents missing or failed attempts from erasing a measurement", async () => {
    const { integration, acquire } = fixtureIntegration();
    const invalid = [fixture({ measurement: { state: "measured", value: NaN } }),
      fixture({ measurement: { state: "measured", value: -1 } }), fixture({ workout: link("other") }),
      fixture({ key: key("other") }), fixture({ observedAt: "2030-11-03T15:02:00Z" }), fixture({ revision: 0 })];
    for (const row of invalid) {
      acquire.mockResolvedValueOnce({ state: "received", fixture: row });
      expect(await integration.acquire(key())).toBe("invalid");
    }
    acquire.mockResolvedValueOnce({ state: "received", fixture: fixture() });
    expect(await integration.acquire(key())).toBe("inserted");
    for (const state of ["missing", "unsupported", "failed"] as const) {
      acquire.mockResolvedValueOnce({ state });
      expect(await integration.acquire(key())).toBe(state);
    }
    acquire.mockRejectedValueOnce(new Error("simulated transport error"));
    expect(await integration.acquire(key())).toBe("failed");
    expect(await integration.read(key(), link(), asOf)).toMatchObject({ state: "measured", evidence: { revision: 1 } });
  });

  it("applies ordered corrections, keeps historical cutoffs and prevents carry-forward across a workout revision or withdrawal", async () => {
    const { integration, acquire } = fixtureIntegration();
    const updated = fixture({ revision: 2, workout: link("zero", 2), recordedAt: "2030-11-04T15:00:00Z",
      measurement: { state: "measured", value: 42 } });
    for (const [row, outcome] of [
      [fixture(), "inserted"], [updated, "inserted"], [fixture(), "superseded"],
      [{ ...updated, recordedAt: asOf }, "replayed"], [{ ...updated, evidenceRef: "different" }, "conflict"],
      [{ ...updated, revision: 3, workout: link() }, "conflict"],
      [{ ...updated, revision: 3, recordedAt: "2030-11-04T14:00:00Z" }, "conflict"],
      [{ ...updated, revision: 3, recordedAt: asOf, measurement: { state: "withdrawn" } }, "inserted"],
    ] as const) {
      acquire.mockResolvedValueOnce({ state: "received", fixture: row });
      expect(await integration.acquire(key())).toBe(outcome);
    }
    expect(await integration.read(key(), link(), "2030-11-04T14:59:59Z")).toMatchObject({ state: "measured", evidence: { revision: 1 } });
    expect(await integration.read(key(), link(), "2030-11-04T15:00:00Z")).toMatchObject({ state: "workout-revision-mismatch" });
    expect(await integration.read(key(), link("zero", 2), "2030-11-04T15:00:00Z")).toMatchObject({ state: "measured", evidence: { revision: 2 } });
    expect(await integration.read(key(), link("zero", 2), asOf)).toMatchObject({ state: "withdrawn", evidence: { revision: 3 } });
  });

  it("fails closed when the read adapter returns a different owner, definition, or future revision", async () => {
    const store = fixtureStore();
    const { integration, acquire } = fixtureIntegration(store);
    acquire.mockResolvedValue({ state: "received", fixture: fixture() });
    await integration.acquire(key());
    const row = await store.readAt(key(), asOf);
    const readAt = vi.spyOn(store, "readAt");
    for (const invalid of [{ key: key("zero", "other-owner") }, { key: key("zero", key().ownerUid, "wrong") },
      { recordedAt: "2030-11-06T00:00:00Z" }, { source: "other" as "garmin" }]) {
      readAt.mockResolvedValueOnce({ ...row!, ...invalid });
      expect(await integration.read(key(), link(), asOf)).toEqual({ state: "failed", evidence: null });
    }
  });
});

describe("effective-dated Exercise Load reports", () => {
  it("segments sources on the local DST cutover, includes all activity kinds, and keeps manual legacy load separate", async () => {
    const { integration, config, acquire } = fixtureIntegration();
    const cycling = "cycling";
    acquire.mockResolvedValueOnce({ state: "received", fixture: fixture() })
      .mockResolvedValueOnce({ state: "received", fixture: fixture({ key: key(cycling), workout: link(cycling),
        measurement: { state: "measured", value: 17 } }) });
    await integration.acquire(key());
    await integration.acquire(key(cycling));
    const readAt = vi.spyOn(config.store, "readAt");
    const legacy = workout("legacy-start", "2030-11-02", { startDate: new Date("2030-11-03T03:59:00Z"),
      endDate: new Date("2030-11-03T04:29:00Z"), trainingLoadV2: 51 });
    const manual = workout("manual", "2030-11-03", { entrySource: "manual", trainingLoadV2: 25 });
    const workouts = [legacy, published("zero", "2030-11-03", { sourceProvider: "apple-health" }),
      published(cycling, "2030-11-03", { isRunLike: false, activityType: "cycling" }), manual];
    const report = createExerciseLoadReport({ integration: config, policies: [fakeCutover], timeZone: request.timeZone, maxAgeMs: 3 * 86_400_000 });
    const all = await report({ ...request, workouts });
    const runs = await report({ ...request, workouts, scope: "runs" });

    expect(all).toMatchObject({ mode: "synthetic", scope: "all-activities", comparableTotal: null });
    expect(all.days.map(day => [day.date, day.policyVersion, day.eligibleCount, day.measuredCount, day.total])).toEqual([
      ["2030-11-02", null, 1, 1, 51], ["2030-11-03", fakeCutover.version, 2, 2, 17],
      ["2030-11-04", fakeCutover.version, 0, 0, null], ["2030-11-05", fakeCutover.version, 0, 0, 0],
    ]);
    expect(all.days[1].activities).toMatchObject([
      { workoutId: "zero", primary: { state: "measured", value: 0 } },
      { workoutId: cycling, kind: "other", primary: { state: "measured", value: 17 } },
      { workoutId: "manual", entry: "manual", legacyLoad: 25, primary: { state: "manual", value: null } },
    ]);
    expect(all.segments).toMatchObject([
      { basis: { source: "training-web", definition: "banister-v2" }, total: 51 },
      { basis: fakeCutover.basis, observedSubtotal: 17, total: null, completeDays: 2, days: 3 },
    ]);
    expect(runs.days[1]).toMatchObject({ eligibleCount: 1, measuredCount: 1, total: 0 });
    expect(readAt.mock.calls.map(([scope]) => scope.workoutId)).toEqual(["zero", cycling, "zero"]);
    await expect(report({ ...request, workouts, timeZone: "America/Chicago" })).rejects.toThrow("fixed reporting time zone");
  });

  it("keeps a partial subtotal when coverage is incomplete, and reports stale, unsupported, unlinked and missing workouts", async () => {
    const { integration, config, acquire } = fixtureIntegration();
    for (const [id, measurement] of [
      ["stale", { state: "measured", value: 101 }], ["unsupported", { state: "unsupported" }],
      ["fresh", { state: "measured", value: 4 }], ["too-early", { state: "measured", value: 11 }],
    ] as const) {
      const freshTimes = id === "fresh" ? { observedAt: "2030-11-05T22:58:00Z", recordedAt: asOf } : {};
      acquire.mockResolvedValueOnce({ state: "received", fixture: fixture({ key: key(id), workout: link(id), measurement, ...freshTimes }) });
      await integration.acquire(key(id));
    }
    const workouts = ["stale", "unsupported", "fresh", "missing"].map(id => published(id, "2030-11-05"));
    workouts.push(published("too-early", "2030-11-03", { endDate: new Date("2030-11-03T16:00:00Z") }));
    workouts.push(workout("unlinked", "2030-11-05", { trainingLoadV2: 71 }));
    const read = createExerciseLoadReport({ integration: config, policies: [fakeCutover], timeZone: request.timeZone, maxAgeMs: 15 * 60_000 });
    const result = await read({ ...request, startDate: request.endDate, workouts });
    expect(result.comparableTotal).toBeNull();
    expect(result.days[0]).toMatchObject({ roster: "complete", measuredCount: 1, eligibleCount: 5,
      observedSubtotal: 4, total: null });
    expect(result.days[0].activities.map(row => [row.primary.state, row.primary.value])).toEqual([
      ["stale", null], ["unsupported", null], ["measured", 4], ["missing", null], ["no-garmin-basis", null],
    ]);
    const historical = await createExerciseLoadReport({ integration: config, policies: [fakeCutover], timeZone: request.timeZone,
      maxAgeMs: 3 * 86_400_000 })({ ...request, startDate: "2030-11-03", endDate: "2030-11-03", workouts });
    expect(historical.days[0].activities[0].primary).toMatchObject({ state: "before-workout-end", value: null });
    const nextDay = await read({ ...request, startDate: request.endDate, asOf: "2030-11-06T07:00:00Z", workouts });
    expect(nextDay.days[0].activities[0].primary.state).toBe("stale");
  });

  it("keeps legacy-only arithmetic for measured historical rows and rejects duplicate effective workout IDs", async () => {
    const old = workout("old", "2030-11-02");
    const report = createExerciseLoadReport();
    const past = { ...request, endDate: request.startDate, workouts: [old] };
    const result = await report(past);
    expect(result.mode).toBe("legacy-only");
    expect(result.comparableTotal).toBe(resolveDisplayLoad(old, past.maxHr, past.restingHr));
    await expect(report({ ...past, workouts: [old, { ...old, isRunLike: false }], scope: "runs" })).rejects.toThrow("one effective row");
  });

  it("keeps incomparable Garmin definitions and a legacy rollback in separate spans", async () => {
    const { config } = fixtureIntegration();
    const read = createExerciseLoadReport({ integration: config, timeZone: request.timeZone, maxAgeMs: 1, policies: [
      { version: "rollback", effectiveFrom: "2030-11-05", basis: { source: "training-web", definition: "banister-v2" } },
      { version: "changed-definition", effectiveFrom: "2030-11-04", basis: { source: "garmin", definition: "invented-basis-b" } },
      fakeCutover,
    ] });
    const result = await read({ ...request, completeRosterDates: new Set([...request.completeRosterDates, "2030-11-04"]), workouts: [] });
    expect(result.comparableTotal).toBeNull();
    expect(result.segments.map(s => [s.basis.definition, s.total])).toEqual([
      ["banister-v2", 0], [key().definition, 0], ["invented-basis-b", 0], ["banister-v2", 0],
    ]);
    expect(() => createExerciseLoadReport({ integration: config, timeZone: request.timeZone, maxAgeMs: 1,
      policies: [fakeCutover, { ...fakeCutover, version: "ambiguous" }] })).toThrow("Invalid synthetic Exercise Load policy");
  });
});
