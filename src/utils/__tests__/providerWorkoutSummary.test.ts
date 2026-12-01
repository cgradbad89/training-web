import { describe, expect, it, vi } from "vitest";
import { docToHealthWorkout } from "@/services/healthWorkouts";
import { toHubWorkout } from "@/lib/hubTrainingWeek";
import { workoutModelSummary } from "../workoutModelSummary";
import { isManualActivity, type WorkoutSummaryEvidence } from "@/types/healthWorkout";
import { selectEffectiveWorkouts } from "../selectActiveWorkouts";
import { resolvePersistedShoeAssignments } from "../shoeAutoAssign";

vi.mock("@/lib/firebase", () => ({ db: {} }));

const id = "synthetic-workout";
const startDate = "2041-05-06T13:10:00Z";
const parent = {
  workoutId: id, sourceProvider: "garmin", startDate, activityType: "running", displayType: "Run",
  isRunLike: true, distanceMeters: 2414.016, publicationRevision: 2, activeGeneration: "fixture-b",
  publicationStatus: "published",
};
const evidence: WorkoutSummaryEvidence = {
  workoutId: id, publicationRevision: 2, activeGeneration: "fixture-b", environment: "outdoor",
  sessionCount: 1, timerSeconds: 600.75, elapsedSeconds: 700.25,
};

describe.each([
  ["model", workoutModelSummary], ["browser", docToHealthWorkout], ["Hub", toHubWorkout],
] as const)("%s workout summary", (_name, read) => {
  it("projects only timer, elapsed and recorded device measurements from matching inputs", () => {
    const record = Object.freeze({
      ...parent, durationSeconds: 12, endDate: startDate, distanceMiles: 19, gpsDistanceM: 20,
      avgPaceSecPerMile: 2, avgSpeedMPS: 30, avgHeartRate: 137, elevationGainM: 0, cadenceSPM: 0,
      calories: 123, sourceName: "Apple Watch", sourceBundle: "fixture.native", entrySource: "manual",
      syncedAt: startDate, importedAt: startDate, updatedAt: startDate,
    });
    const projection = read(id, record, evidence);
    expect(projection).toMatchObject({
      workoutId: id, sourceProvider: "garmin", sourceName: "Garmin", activeGeneration: "fixture-b",
      publicationStatus: "published", publicationRevision: 2, startDate: new Date(startDate),
      endDate: new Date("2041-05-06T13:21:40.250Z"), durationSeconds: 600.75, elapsedSeconds: 700.25,
      distanceMiles: 1.5, distanceMeters: 2414.016, avgPaceSecPerMile: 400.5,
      avgSpeedMPS: 2414.016 / 600.75, avgHeartRate: 137, calories: null,
      cadenceSPM: 0, elevationGainM: 0, importedAt: new Date(startDate), sourceUpdatedAt: null,
      availability: { elevationGainM: "measured", cadenceSPM: "measured", calories: "unsupported" },
    });
    for (const key of ["syncedAt", "entrySource", "sourceBundle", "updatedAt"]) {
      expect(projection).not.toHaveProperty(key);
    }
    expect(() => read(id, record)).toThrow("provider-aware");
  });

  it("distinguishes measured zero from unavailable, including independent rate denominators", () => {
    const project = (distanceMeters: unknown, timerSeconds = 60) =>
      read(id, { ...parent, distanceMeters, avgHeartRate: 0 }, { ...evidence, timerSeconds });
    expect(project(0)).toMatchObject({ distanceMiles: 0, avgPaceSecPerMile: null, avgSpeedMPS: 0,
      availability: { distanceMeters: "measured", avgHeartRate: "unavailable", cadenceSPM: "unavailable" } });
    expect(read(id, { ...parent, cadenceSPM: 0 }, { ...evidence, unsupportedChannels: ["distanceMeters", "cadenceSPM"] }))
      .toMatchObject({ distanceMeters: null, avgPaceSecPerMile: null, cadenceSPM: null,
        availability: { distanceMeters: "unsupported", cadenceSPM: "unsupported" } });
    expect(project(1609.344, 0)).toMatchObject({ durationSeconds: 0, avgSpeedMPS: null });
    for (const value of [undefined, null, -1, NaN, Infinity, "0"]) {
      expect(project(value)).toMatchObject({ distanceMeters: null, distanceMiles: null, avgPaceSecPerMile: null,
        avgSpeedMPS: null, availability: { distanceMeters: "unavailable" } });
    }
  });

  it("suppresses only the outputs dependent on invalid or missing clock inputs", () => {
    for (const timerSeconds of [undefined, -1, Infinity, 701]) {
      expect(read(id, parent, { ...evidence, timerSeconds })).toMatchObject({
        durationSeconds: null, endDate: new Date("2041-05-06T13:21:40.250Z"),
        avgPaceSecPerMile: null, avgSpeedMPS: null,
      });
    }
    for (const elapsedSeconds of [undefined, NaN, -1, Number.MAX_VALUE]) {
      expect(read(id, parent, { ...evidence, elapsedSeconds })).toMatchObject({ endDate: null, durationSeconds: 600.75 });
    }
    for (const startDate of [null, "2041-05-06T13:10:00", "2041-02-30T00:00:00Z", new Date(NaN)]) {
      expect(read(id, { ...parent, startDate }, evidence)).toMatchObject({ startDate: null, endDate: null });
    }
  });

  it("holds mismatched identities, revisions, unsupported classes and withdrawn records", () => {
    for (const change of [{ workoutId: "elsewhere" }, { sourceProvider: "apple" }, { activityType: "other" },
      { isRunLike: false }, { publicationStatus: "withdrawn" }, { publicationStatus: "staging" },
      { publicationRevision: 1 }, { activeGeneration: "fixture-a" }]) {
      expect(read(id, { ...parent, ...change }, evidence)).toBeNull();
    }
    for (const change of [{ workoutId: "different" }, { sessionCount: 2 }, { providerManual: true },
      { environment: "indoor" as const }, { environment: "unknown" as const }]) {
      expect(read(id, parent, { ...evidence, ...change })).toBeNull();
    }
  });

  it("keeps revision metadata optional for unpublished fixtures and requires a matching published pair", () => {
    const unpublished = { ...parent, activeGeneration: undefined, publicationRevision: undefined,
      publicationStatus: undefined, startDate: { toDate: () => new Date(startDate) } };
    const unversioned = { ...evidence, activeGeneration: undefined, publicationRevision: undefined };
    const summary = read(id, unpublished, unversioned);
    expect(summary).toMatchObject({ workoutId: id, startDate: new Date(startDate) });
    expect(summary).not.toHaveProperty("publicationRevision");
    expect(read(id, { ...unpublished, publicationStatus: "published" }, unversioned)).toBeNull();
    for (const revision of [0, -1, 1.5, Infinity]) {
      expect(read(id, { ...parent, publicationRevision: revision },
        { ...evidence, publicationRevision: revision })).toBeNull();
    }
  });

  it("preserves untagged identity, explicit Apple provenance and legacy defaults", () => {
    const native = { workoutId: "original-id", syncedAt: startDate, activityType: "cycling" };
    const legacy = read(id, native);
    expect(legacy).toMatchObject({ workoutId: "original-id", syncedAt: new Date(startDate),
      sourceName: "Apple Watch", distanceMiles: 0, durationSeconds: 0, isRunLike: false });
    expect(legacy).not.toHaveProperty("sourceProvider");
    expect(read(id, { ...native, sourceProvider: "apple", activeGeneration: "linked", publicationRevision: 1 }))
      .toMatchObject({ sourceProvider: "apple", sourceName: "Apple Watch", workoutId: "original-id",
        syncedAt: new Date(startDate), activeGeneration: "linked", publicationRevision: 1 });
  });
});

it("keeps manual edit authority, owner notes, exclusions, overrides and explicit null shoe assignments", () => {
  const manualId = "manual_fixture";
  const data = Object.freeze({ entrySource: "manual", customTitle: "Fixture ride", notes: "Owner note",
    sourceName: "Manual Entry", updatedAt: startDate, durationSeconds: 300, distanceMiles: 2 });
  const workout = docToHealthWorkout(manualId, data);
  expect(isManualActivity(workout)).toBe(true);
  expect(workout).toMatchObject({ workoutId: manualId, notes: "Owner note", customTitle: "Fixture ride",
    syncedAt: new Date(startDate), routeComplete: undefined, calories: 0 });
  expect(toHubWorkout(manualId, data)).toMatchObject({ workoutId: manualId, customTitle: "Fixture ride" });
  expect(isManualActivity(docToHealthWorkout(id, { sourceName: "Manual Entry", sourceProvider: "manual" }))).toBe(false);
  const override = Object.freeze({ workoutId: manualId, userId: "fixture-owner", isExcluded: false,
    excludedAt: null, excludedReason: null, distanceMilesOverride: null, durationSecondsOverride: 360,
    runTypeOverride: null, updatedAt: startDate });
  expect(selectEffectiveWorkouts([workout], { [manualId]: override })[0]).toMatchObject({
    workoutId: manualId, durationSeconds: 360, distanceMiles: 2, avgPaceSecPerMile: 180, notes: "Owner note" });
  expect(selectEffectiveWorkouts([workout], { [manualId]: { ...override, isExcluded: true } })).toEqual([]);
  expect(workout.durationSeconds).toBe(300);
  expect(resolvePersistedShoeAssignments({}, { [manualId]: null })[workout.workoutId]).toBeNull();
});
