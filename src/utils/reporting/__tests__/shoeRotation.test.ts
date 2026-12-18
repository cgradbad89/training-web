import { expect, it } from "vitest";
import { shoeRotation } from "../shoeRotation";
import { activity } from "./fixtures";

it("counts the first of exactly 28 civil dates across daylight saving and keeps manual null unassigned", () => {
  const now = new Date(2026, 2, 14, 9);
  const runs = [
    activity("included", new Date(2026, 1, 15, 0), { distanceMiles: 3 }),
    activity("older", new Date(2026, 1, 14, 23, 59), { distanceMiles: 10 }),
    activity("explicit-null", new Date(2026, 2, 8, 9), { distanceMiles: 2 }),
    activity("future", new Date(2026, 2, 14, 10), { distanceMiles: 6 }),
  ];
  expect(shoeRotation(runs, { included: "shoe", older: "shoe", "explicit-null": null, future: "shoe" }, now))
    .toEqual({ from: "2026-02-15", through: "2026-03-14", assigned: new Map([["shoe", 3]]),
      unassignedMiles: 2, totalMiles: 5 });
});
