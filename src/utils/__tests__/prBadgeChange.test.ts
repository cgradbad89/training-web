import { describe, expect, it } from "vitest";
import { prBadgeChange } from "../prBadgeChange";

describe("PR badge comparison without persistence", () => {
  it("does not mutate or reorder inputs, even when the source catches up out of order", () => {
    const stored = ["mile", "5K"];
    const acknowledged = ["5K", "mile"];
    Object.freeze(stored);
    Object.freeze(acknowledged);
    expect(prBadgeChange({ prBadges: stored }, stored, acknowledged)).toEqual({ caughtUp: true, patch: null });
  });

  it("distinguishes a clear from an already confirmed clear and a delayed snapshot", () => {
    const old = { prBadges: ["5K"] };
    expect(prBadgeChange(old, undefined, undefined).patch).toEqual({ prBadges: [] });
    expect(prBadgeChange(old, undefined, [])).toEqual({ caughtUp: false, patch: null });
    expect(prBadgeChange(old, ["5K"], []).patch).toEqual({ prBadges: ["5K"] });
    expect(prBadgeChange({}, undefined, [])).toEqual({ caughtUp: true, patch: null });
  });

  it("never proposes persisting a Garmin parent, even on displacement", () => {
    expect(prBadgeChange({ sourceProvider: "garmin", prBadges: ["5K"] }, undefined, ["5K"]))
      .toEqual({ caughtUp: false, patch: null });
    expect(prBadgeChange({ sourceProvider: "garmin" }, ["5K"], undefined).patch).toBeNull();
  });
});
