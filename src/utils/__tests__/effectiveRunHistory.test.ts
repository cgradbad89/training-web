import { expect, it } from "vitest";
import { qualifyRun, effectiveRunHistory, joinRuns } from "../effectiveRunHistory";
import { matchPlanToActual } from "../planMatching";
import { totalShoeMileage } from "../shoeMileage";

const workoutId = "230b44e4-1fbc-4785-9603-85ae0df3b500";
const wire = {
  workoutId,
  activeGeneration: "a".repeat(64),
  publicationRevision: 1,
  startMs: +new Date(2026, 0, 19, 12),
  importedMs: +new Date(2026, 0, 19, 14),
  timerSeconds: 510,
  elapsedSeconds: 560,
  distanceMeters: 1609.344,
};

it("preserves timer, elapsed and unavailable metrics through one effective contribution", () => {
  const run = qualifyRun(wire);
  expect(run).toMatchObject({
    distanceMiles: 1,
    calories: null,
    durationSeconds: 510,
    sourceProvider: "garmin",
    hasRoute: false,
  });
  expect(+run.endDate - +run.startDate).toBe(560000);
  const override = {
    workoutId,
    userId: "fixture",
    isExcluded: false,
    excludedAt: null,
    excludedReason: null,
    distanceMilesOverride: 2,
    durationSecondsOverride: null,
    runTypeOverride: null,
    updatedAt: "",
  };
  const rows = effectiveRunHistory([], [run], { [workoutId]: override });
  expect(
    totalShoeMileage(
      { id: "shoe", name: "", brand: "", model: "", startMileageOffset: 3, isRetired: false, addedAt: "" },
      rows,
      { [workoutId]: "shoe" },
    ),
  ).toBe(5);
  const matches = matchPlanToActual(
    {
      id: "p",
      name: "",
      planType: "running",
      startDate: "2026-01-19",
      status: "active",
      isActive: true,
      createdAt: "",
      updatedAt: "",
      weeks: [
        {
          weekNumber: 1,
          entries: [{ id: "one", weekIndex: 0, weekday: 1, dayOfWeek: 0, distanceMiles: 2, runType: "outdoor" }],
        },
      ],
    },
    rows,
  );
  expect(matches.get("one")).toMatchObject({ quality: "full", activity: { workoutId } });
  expect(effectiveRunHistory([], [run], { [workoutId]: { ...override, isExcluded: true } })).toEqual([]);
  expect(run.distanceMiles).toBe(1);
});
it("rejects collisions, invalid units and overlapping history, permits adjacent intervals", () => {
  const r = qualifyRun(wire);
  expect(() => joinRuns([r], [r])).toThrow();
  expect(() => joinRuns([{ ...r, workoutId: "native" }], [r])).toThrow();
  expect(
    joinRuns([{ ...r, workoutId: "native", startDate: r.endDate, endDate: new Date(+r.endDate + 1000) }], [r]),
  ).toHaveLength(2);
  expect(() => qualifyRun({ ...wire, timerSeconds: 900 })).toThrow();
  expect(() => qualifyRun({ ...wire, distanceMeters: NaN })).toThrow();
});
