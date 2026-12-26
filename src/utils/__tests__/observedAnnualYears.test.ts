import { describe, expect, it } from "vitest";
import type { Race } from "@/types/race";
import { observedAnnualYears } from "@/utils/reporting/annualActivity";

const race = (raceDate: string) => ({ id: raceDate, raceDate }) as Race;

describe("Annual Insights year list", () => {
  it.each([
    ["December 31, just before midnight", new Date(2026, 11, 31, 23, 30), ["2026", "2025"]],
    ["January 1, just after midnight", new Date(2027, 0, 1, 0, 30), ["2027", "2025"]],
  ])("offers past race years but not next year's on %s", (_, now, years) => {
    const nextYear = now.getFullYear() + 1;
    expect(observedAnnualYears(now, [], [race("2025-05-02"), race(`${nextYear}-03-20`)])).toEqual(years);
  });
});
