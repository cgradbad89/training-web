import { expect, it } from "vitest";
import { includeMileage } from "../../src/lib/garmin/routineMileage.server";
import { firestoreTraining265Reader } from "../../src/lib/training265/firestoreReader";
const workout = (workoutId: string, start: number, end: number) => ({
  workoutId,
  startDate: new Date(start),
  endDate: new Date(end),
  activityType: "running",
  isRunLike: true,
  durationSeconds: 1,
  distanceMiles: 1,
  distanceMeters: 1609.344,
  displayType: "Running",
  avgPaceSecPerMile: 1,
});
const g = workout("direct", 10000, 20000);
it("rejects a mirror despite different IDs, including during a paused section", () => {
  expect(() =>
    includeMileage([workout("apple", 15000, 21000)], [g], 5),
  ).toThrow();
});
it("retains distinct workouts touching each boundary", () => {
  expect(
    includeMileage(
      [workout("before", 1, 10000), workout("after", 20000, 22000)],
      [g],
      3,
    ).map((w) => w.workoutId),
  ).toEqual(["after", "direct", "before"]);
});
it("requires complete timing only for the direct merge", () => {
  const bad = workout("unknown", 0, 100);
  expect(() => includeMileage([bad], [g], 3)).toThrow();
  expect(includeMileage([bad], [], 3)).toEqual([bad]);
});
it("Training 265 checks actual elapsed overlap before overrides", async () => {
  let mask: string[] = [];
  const collection = {
    orderBy: () => collection,
    limit: () => collection,
    select: (...fields: string[]) => {
      mask = fields;
      return collection;
    },
  };
  const db = {
    collection: () => ({ doc: () => ({ collection: () => collection }) }),
    runTransaction: (read: (t: unknown) => unknown) =>
      read({
        get: async () => ({
          docs: [{ id: "other", data: () => workout("other", 12000, 13000) }],
        }),
      }),
  };
  const reader = firestoreTraining265Reader(db as never, async () => ({
    rows: [g],
    verify: async () => {},
  }));
  await expect(
    reader.readMatchingInputs("demo", new AbortController().signal),
  ).rejects.toThrow("Routine sync held");
  expect(mask).toContain("endDate");
});
