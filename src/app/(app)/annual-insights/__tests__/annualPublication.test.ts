import { computeBestEfforts } from "@/utils/bestEfforts";
import { computeZoneBreakdown } from "@/utils/zoneBreakdown";
import { buildQualityObservations } from "@/utils/trainingQualityObservations";
import { expect, it } from "vitest";
import { addedWires, outdoorWire, storedParent, virtualWire } from "@/lib/garmin/__tests__/addedKindFixtures";
import type { RunningGoal } from "@/types/goal";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { annualCalendarRange, annualWorkoutRecords, completedAnnualRange, observedRunningStats } from "@/utils/reporting/annualActivity";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { selectRuns } from "@/utils/runSelection";
import { comparison, mileageSeries, summarize, trainingGoals } from "../annualAnalysis";

function published(publicationRevision: number, patch: Partial<typeof outdoorWire> = {}) {
  const wire = { ...outdoorWire, publicationRevision, ...patch };
  return garminParentWorkout(wire.workoutId, { ...storedParent(wire), publicationRevision });
}

const original = published(1);
const corrected = published(2, { activeGeneration: "f".repeat(64), timerSeconds: 1600, distanceMeters: 4 * 1609.344 });
const id = corrected.workoutId;
const history = (...rows: HealthWorkout[]) => annualWorkoutRecords(rows, {});

it.each([1, 2, 7, Number.MAX_SAFE_INTEGER])("counts a qualified parent at revision %s", revision => {
  expect(history(published(revision)).records.map(r => r.publicationRevision)).toEqual([revision]);
});

it("requires the parent and embedded summary to agree", () => {
  const parent = storedParent(outdoorWire);
  for (const change of [{ publicationRevision: 2 }, { activeGeneration: "f".repeat(64) },
    { sourceProvider: "apple" }, { publicationStatus: "withdrawn" }]) {
    expect(() => garminParentWorkout(id, { ...parent, ...change })).toThrow();
  }
  expect(() => garminParentWorkout(virtualWire.workoutId, parent)).toThrow();
});

it.each([undefined, null, 0, -1, 1.5, NaN, Infinity, "2", Number.MAX_SAFE_INTEGER + 1])(
  "rejects revision %s", publicationRevision => {
    expect(history({ ...corrected, publicationRevision } as HealthWorkout).records).toEqual([]);
  });

it("withholds invalid identities, provenance, states and measurements", () => {
  for (const change of [
    { workoutId: "bad" }, { activeGeneration: "x".repeat(64) }, { activeGeneration: undefined },
    { sourceProvider: undefined }, { sourceProvider: "apple" }, { sourceName: "Apple Watch" },
    { entrySource: "manual" }, { sourceBundle: "com.apple.health" },
    { publicationStatus: undefined }, { publicationStatus: "pending" }, { publicationStatus: "withdrawn" },
    { availability: undefined }, { availability: {} },
    { availability: { ...corrected.availability, distanceMeters: "unavailable" } },
    { durationSeconds: Infinity }, { durationSeconds: 0 }, { distanceMiles: Infinity }, { distanceMiles: 0 },
    { distanceMeters: null }, { startDate: new Date(NaN) },
  ]) expect(history({ ...corrected, ...change } as HealthWorkout).records, JSON.stringify(change)).toEqual([]);
});

it("never elects a winner from conflicting snapshots, even across periods", () => {
  for (const other of [original, { ...corrected, durationSeconds: 1200 },
    { ...corrected, activeGeneration: "e".repeat(64) }, { ...corrected, publicationRevision: -1 },
    { ...corrected, publicationStatus: "withdrawn" as const },
    { ...original, startDate: new Date(2025, 0, 1) }]) {
    for (const rows of [[other, corrected], [corrected, other]]) {
      const result = history(...rows);
      expect(result.records).toEqual([]);
      expect(result.duplicates).toContainEqual(corrected);
    }
  }
});

it("uses timer seconds, effective corrections and Runs source membership for nearby recordings", () => {
  const second = published(3, { workoutId: virtualWire.workoutId, startMs: outdoorWire.startMs + 1900000,
    importedMs: outdoorWire.importedMs + 1900000 });
  const rows = [corrected, second];
  const stats = observedRunningStats(history(...rows).records);
  expect(stats).toMatchObject({ count: 2, miles: 7, duration: { seconds: 3400 }, pace: 3400 / 7 });
  const edit = { workoutId: id, distanceMilesOverride: 5, durationSecondsOverride: 2000 } as WorkoutOverride;
  const overrides = { [id]: edit };
  const annual = annualWorkoutRecords(rows, overrides);
  const runs = selectRuns(selectEffectiveWorkouts(rows, overrides));
  const garmin = (run: HealthWorkout) => activitySourceLabel(run) === "Garmin";
  expect(observedRunningStats(annual.records.filter(garmin))).toEqual(observedRunningStats(runs.filter(garmin)));
  expect(observedRunningStats(annual.records)).toMatchObject({ miles: 8, duration: { seconds: 3800 }, pace: 475 });
  expect(annualWorkoutRecords(rows, { [id]: { ...edit, isExcluded: true } }).records).toEqual([second]);
});

it("keeps corrected runs in completed local months, chart samples, year comparisons and goals", () => {
  const dated = (date: string, workoutId: string) => {
    const startMs = +new Date(date + "T23:50:00");
    return published(3, { workoutId, startMs, importedMs: startMs + 3600000 });
  };
  const prior = dated("2026-12-31", virtualWire.workoutId);
  const january = dated("2027-01-31", addedWires.strength.workoutId);
  const today = dated("2027-02-02", addedWires.hiit.workoutId);
  const all = history(prior, corrected, january, today);
  const range = completedAnnualRange(annualCalendarRange("2027", ""), new Date(2027, 1, 2))!;
  const current = summarize(all, range);
  const base = summarize(all, annualCalendarRange("2026", ""));
  expect(current.metrics.miles.samples).toEqual([january, corrected]);
  expect(comparison(current.metrics.miles, base.metrics.miles)).toMatchObject({ delta: 4 });
  const points = mileageSeries(all, range).points;
  expect(points[0].monthly.value).toBe(7);
  expect(points[1]).toMatchObject({ partial: true, cumulative: { value: 7 }, monthly: { value: null } });
  const goal = { metric: "distance", target: 7, startDate: range.start, endDate: range.end, isActive: true } as RunningGoal;
  expect(trainingGoals(current, all, [goal], "2027-02-02").trainingGoalsAchieved).toBe(1);
});

it("does not carry unverified analytical caches into the corrected report", () => {
  const stale = {
    ...corrected, hrDriftPct: 5, bestEfforts: computeBestEfforts([]),
    zoneBreakdown: computeZoneBreakdown([], { maxHr: 185, restingHr: 60 }, null, 1),
  };
  const [row] = history(stale).records;
  expect(row.zoneBreakdown).toBeUndefined();
  expect(row.bestEfforts).toBeUndefined();
  expect(row.hrDriftPct).toBeNull();
  expect(stale.hrDriftPct).toBe(5);
});

it("retains revisioned strength sessions without requiring run distance", () => {
  const wire = { ...addedWires.strength, publicationRevision: 3 };
  const strength = garminParentWorkout(wire.workoutId, { ...storedParent(wire), publicationRevision: 3 });
  const report = summarize(history(corrected, strength), annualCalendarRange("2027", ""));
  expect(report.metrics.strength.value).toBe(1);
  expect(report.metrics.runs.value).toBe(1);
  expect(report.metrics.miles.value).toBe(4);
});

it("keeps TW-QUALITY-03 recorded time separate from unsupported Garmin drift and efficiency", () => {
  const run = published(2, { distanceMeters: 7 * 1609.344 });
  const [row] = buildQualityObservations({
    workouts: [run], complete: true, now: run.syncedAt, correctedIds: new Set(),
    anchors: { maxHr: 185, restingHr: 60 },
  });
  expect(row).toMatchObject({
    recorded: 1800, measured: null,
    efficiency: { reason: "Unverified publication", valuePct: null },
    durability: { candidate: true, reason: "No published drift", valuePct: null },
  });
});
