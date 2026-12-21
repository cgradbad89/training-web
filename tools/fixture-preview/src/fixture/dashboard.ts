import type { RingReport } from "@/components/ui/redesign/weekly/ProspectiveRings";
import type { RecoveryDay, WeeklyLoad } from "@/components/ui/redesign/weekly/WeeklyRecovery";

// UI review inputs only. No provider, runtime flag or production route consumes these records.
export const recoveryFixture: RecoveryDay[] = [
  { date: "2026-12-14", sleep: 7.1, goal: 8, nightlyHrv: 54, resting: 56 },
  { date: "2026-12-15", sleep: 8.2, goal: 8, nightlyHrv: 61, resting: 52 },
  { date: "2026-12-16", sleep: 7.8, goal: 7.5, nightlyHrv: 57, resting: 55 },
  { date: "2026-12-17", sleep: 7.3, goal: 7.5, nightlyHrv: 52, resting: 57 },
  { date: "2026-12-18" }, { date: "2026-12-19" }, { date: "2026-12-20" },
];

export const loadFixture: WeeklyLoad = { running: 82, other: 28, measured: 2, eligible: 2 };

const reading = (value: number | null, goal: number | undefined, measured: number, expected: number) =>
  ({ value, goal, measured, expected });

export function ringFixture(scenario: "complete" | "partial" | "no-goal" | "transition" | "zero" = "complete"): RingReport {
  const partial = scenario === "partial";
  const split = scenario === "transition";
  const zero = scenario === "zero";
  // Mon 30 + 2 × 40, Tue 0, Wed 10, Thu 5 + 2 × 5. Already weighted.
  const days = split ? 2 : 4;
  const observed = partial ? 3 : days;
  const calories = split ? 1030 : partial ? 1540 : 2150;
  const steps = split ? 19200 : 40200;
  const sleep = split ? 15.1 : 30.4;
  const metrics = (divisor: number, calorieDivisor = divisor) => ({
    activeKcal: reading(calories / calorieDivisor, 550 * observed / calorieDivisor, observed, days),
    steps: reading(steps / divisor, 10000 * days / divisor, days, days),
    mainSleepHours: reading(sleep / divisor, (split ? 15 : 31) / divisor, days, days),
  });
  return {
    day: "Dec 17", range: split ? "Dec 16–17" : "Dec 14–17",
    boundary: split ? "Apple Health through Dec 15 · Garmin from Dec 16" : undefined,
    today: {
      activeKcal: reading(partial ? null : 610, 550, partial ? 0 : 1, 1),
      steps: reading(9700, 10000, 1, 1),
      mainSleepHours: reading(7.3, 7.5, 1, 1),
    },
    total: metrics(1), avg: metrics(days, observed),
    weeklyIntensity: reading(zero ? 0 : split ? 25 : partial ? 120 : 135,
      scenario === "no-goal" || split ? undefined : 150, observed, 4),
    dayContribution: partial ? null : zero ? 0 : 15,
  };
}
