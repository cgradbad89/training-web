import { expect, it } from "vitest";
import { deriveTrainingWeek, readHubWorkout } from "@/lib/hubTrainingWeek";
import { readTraining265Summary } from "@/lib/training265/summary";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { computeBestEffortRecords } from "@/utils/bestEffortRecords";
import { generateRunsCsv, generateWorkoutsCsv } from "@/utils/exportCsv";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { validEnergy } from "@/utils/garminMetrics";
import { garminAddedKinds, garminRunKinds, type GarminAddedKind, type GarminRunKind } from "../activityKinds";
import { normalizePlanDocument } from "@/utils/planDocument";
import { computeAllPRs } from "@/utils/prComputation";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import { deriveMetrics } from "../d27Metrics.server";
import { addedWires, outdoorWire, storedParent, virtualWire } from "./addedKindFixtures";
import { decoded } from "./publicationFixtures";

const energy = {
  fitProfileVersion: 21222, fitSha256: "a".repeat(64), api: "matched",
  kind: "outdoor_run", policy: "fit-original-session-kcal/v1", totalKcal: 62, restingKcal: 62,
} as const;

const kinds = Object.keys({ ...garminRunKinds, ...garminAddedKinds }) as (GarminAddedKind | GarminRunKind)[];
it.each(kinds)("checks %s energy evidence independently of the SDK and live switches", kind => {
  const matched = { ...energy, kind };
  expect(validEnergy(matched, kind)).toBe(true);
  expect(validEnergy({ ...matched, api: "absent", totalKcal: 496 }, kind)).toBe(true);
  for (const change of [{ fitProfileVersion: 21223 }, { fitSha256: "" }, { restingKcal: 63 }, { totalKcal: 62.1 },
    { totalKcal: 65535 }, { api: "conflict" }, { policy: "unknown" }, { activeKcal: 0 },
    { kind: kind === "cycling" ? "outdoor_run" : "cycling" }]) {
    expect(validEnergy({ ...matched, ...change }, kind)).toBe(false);
  }
});

it("withholds original-only energy on corrected distance at derivation and readback", () => {
  const parent = storedParent(virtualWire);
  const corrected = garminParentWorkout(virtualWire.workoutId, parent);
  const value = { ...energy, kind: virtualWire.kind };
  const { timerSeconds, elapsedSeconds, startMs } = virtualWire;
  const d27Metrics = { v: 1, publication: workoutPublicationBasis(corrected), timerSeconds, elapsedSeconds, startMs, energy: value };
  expect(garminParentWorkout(virtualWire.workoutId, { ...parent, d27Metrics }).calories).toBeNull();
  expect(deriveMetrics(virtualWire, { detail: decoded().detail, energy: value })?.energy).toBeUndefined();
});

it.each([false, true])("keeps Garmin identity, override and inclusion across Web, CSV, Hub and Training 265 (excluded %s)", async excluded => {
  const now = new Date("2027-01-04T22:00:00Z");
  const { workoutId, startMs, timerSeconds, elapsedSeconds } = outdoorWire;
  const parent = storedParent(outdoorWire);
  const d27Metrics = {
    v: 1, publication: workoutPublicationBasis(garminParentWorkout(workoutId, parent)),
    startMs, timerSeconds, elapsedSeconds, energy,
  };
  const docs = [
    { id: workoutId, data: { ...parent, d27Metrics, bestEfforts: { "1mi": 270 } } },
    { id: addedWires.cycling.workoutId, data: storedParent({ ...addedWires.cycling, startMs: startMs + 3600000,
      importedMs: startMs + 7200000, distanceMeters: 5 * 1609.344 }) },
  ];
  const overrides = { [workoutId]: { workoutId, isExcluded: excluded, distanceMilesOverride: 5 } as WorkoutOverride };
  const web = selectEffectiveWorkouts(docs.map(({ id, data }) => garminParentWorkout(id, data)), overrides);
  const runs = web.filter(w => w.isRunLike);
  expect(runs.map(w => w.workoutId)).toEqual(excluded ? [] : [workoutId]);
  expect(computeAllPRs(web).find(row => row.categoryId === "dist_5mi")?.workoutId)
    .toBe(excluded ? undefined : workoutId);
  expect(computeBestEffortRecords(runs, now)["1mi"]).toBeNull();
  const csv = generateRunsCsv(runs, {}, 185, 60, false).split("\n");
  expect(csv).toHaveLength(excluded ? 1 : 2);
  if (!excluded) expect(csv[1].split(",").slice(1, 6)).toEqual(["5.00", "6:00", "0", "141", ""]);
  expect(generateWorkoutsCsv(web.filter(w => !w.isRunLike), 185, 60, false).split("\n")[1].split(",")[4]).toBe("");

  const workouts = docs.map(({ id, data }) => readHubWorkout(id, data));
  const plan = { startDate: "2027-01-04", createdAt: "2026-12-01T00:00:00Z", isActive: true,
    weeks: [{ weekNumber: 1, entries: [{ id: "a", weekIndex: 0, weekday: 1, dayOfWeek: 0,
      distanceMiles: 5, runType: "outdoor" }] }] };
  const hub = deriveTrainingWeek({ plans: [normalizePlanDocument("plan", plan)], workouts, overrides, now,
    timeZone: "America/New_York" }).data;
  expect(hub.totals).toEqual({ runs: excluded ? 0 : 1, miles: excluded ? 0 : 5, workouts: 1 });
  expect(hub.days[0].targetMiles).toBe(5);
  const watch = await readTraining265Summary({
    readPlans: async () => [{ id: "plan", data: plan }],
    readMatchingInputs: async () => ({ workouts, overrides }), readRaces: async () => [],
  }, "demo", now, new AbortController().signal);
  expect(watch.weeklyPlannedMeters).toBe(8047);
  expect(watch.today).toEqual([{ kind: "run", type: "outdoor", distanceMeters: 8047,
    status: excluded ? "planned" : "completed" }]);
  expect(JSON.stringify([hub, watch])).not.toMatch(/d27|fitSha256|activeGeneration|workoutId/);
});
