import { describe, expect, it } from "vitest";
import { planShoeAssignments, ruleMatchesRun, validateShoeRule } from "@/utils/shoeAutoAssign";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningShoe, ShoeAutoAssignRule } from "@/types/shoe";

const rule: ShoeAutoAssignRule = {
  id: "rule-1", shoeId: "ghost-16", scope: "any", isEnabled: true,
  minDistance: 0, maxDistance: 9.9, startDate: "2026-03-06", endDate: "2026-11-27",
};

function runAt(instant: string, distanceMiles = 5, isRunLike = true): HealthWorkout {
  return {
    workoutId: instant, displayType: "Outdoor Run", activityType: "running", isRunLike,
    distanceMiles, startDate: new Date(instant), syncedAt: new Date("2026-11-29T12:00:00Z"),
  } as HealthWorkout;
}

describe("shoe rule occurrence dates in America/New_York", () => {
  it.each([
    ["2026-03-06T04:59:59.999Z", false], // March 5
    ["2026-03-06T05:00:00.000Z", true], // March 6
    ["2026-03-08T07:00:00.000Z", true], // DST starts
    ["2026-11-01T06:00:00.000Z", true], // DST ends
    ["2026-11-28T04:59:59.999Z", true], // November 27
    ["2026-11-28T05:00:00.000Z", false], // November 28
  ])("matches %s as %s even though it was synced after the range", (instant, matches) => {
    expect(ruleMatchesRun(rule, runAt(instant))).toBe(matches);
  });

  it.each([[0, true], [9.9, true], [9.9001, false], [10, false], [-0.1, false]])(
    "matches %s miles as %s", (miles, matches) => {
      expect(ruleMatchesRun(rule, runAt("2026-05-01T12:00:00Z", miles))).toBe(matches);
    },
  );

  it("requires a run and supports explicit time zones and open endpoints", () => {
    expect(ruleMatchesRun(rule, runAt("2026-05-01T12:00:00Z", 5, false))).toBe(false);
    const east = runAt("2026-03-06T02:00:00.000Z");
    expect(ruleMatchesRun({ ...rule, timeZone: "Europe/Berlin" }, east)).toBe(true);
    expect(ruleMatchesRun({ ...rule, startDate: undefined }, east)).toBe(true);
    expect(ruleMatchesRun({ ...rule, endDate: undefined }, runAt("2026-12-15T18:00:00Z"))).toBe(true);
  });

  it("rejects reversed and invalid dates and allows single-day ranges", () => {
    expect(() => validateShoeRule({ ...rule, endDate: "2026-03-05" })).toThrow("on or before");
    expect(() => validateShoeRule({ ...rule, startDate: "2026-02-30" })).toThrow("valid calendar");
    expect(() => validateShoeRule({ ...rule, endDate: rule.startDate })).not.toThrow();
  });

  it("reports a more specific eligible rule and preserves prior choices including explicit no shoe", () => {
    const competing = { ...rule, id: "priority", shoeId: "other", scope: "outdoor" as const };
    const shoes = [
      { id: "ghost-16", autoAssignRules: [rule] },
      { id: "other", autoAssignRules: [competing] },
    ] as RunningShoe[];
    const run = runAt("2026-05-01T12:00:00Z");
    const target = { retroactive: { shoeId: rule.shoeId, ruleId: rule.id } };
    expect(planShoeAssignments([run], shoes, {}, {}, target).conflicts[0]).toMatchObject({ source: "precedence", shoeId: "other" });
    expect(planShoeAssignments([run], shoes, { [run.workoutId]: null }, {}, target).conflicts[0]).toMatchObject({ source: "manual", shoeId: null });
    expect(planShoeAssignments([run], shoes, {}, { [run.workoutId]: { shoeId: "other", ruleId: "previous" } }, target).conflicts[0]).toMatchObject({ source: "automatic", shoeId: "other" });
  });
});
