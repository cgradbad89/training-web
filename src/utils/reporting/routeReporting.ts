import type { HealthWorkout } from "@/types/healthWorkout";
import type { RouteCluster } from "@/utils/routeClustering";
import { runPaceSeconds } from "@/utils/routePerformance";

export interface ReportedRoute extends RouteCluster {
  totalMiles: number;
  weightedPaceSeconds: number | null;
  pacedCount: number;
  lastRun: HealthWorkout;
}

export function reportableRoutePace(run: HealthWorkout): number | null {
  const pace = runPaceSeconds(run);
  return pace !== null && Number.isFinite(pace) && Number.isFinite(run.distanceMiles) && run.distanceMiles > 0
    ? pace : null;
}

/** Keep the recorded group identity when selecting effective members for a report. */
export function reportRoutes(
  groups: RouteCluster[],
  eligibleRuns: ReadonlyMap<string, HealthWorkout>,
): ReportedRoute[] {
  const report = groups.flatMap((group): ReportedRoute[] => {
    const members = group.allRuns.flatMap((raw) => {
      const run = eligibleRuns.get(raw.workoutId);
      return run ? [run] : [];
    });
    if (!members.length) return [];

    const ranked = members.map((run) => ({ run, pace: reportableRoutePace(run) })).sort((a, b) =>
      (a.pace ?? Infinity) - (b.pace ?? Infinity) ||
      a.run.startDate.getTime() - b.run.startDate.getTime() ||
      a.run.workoutId.localeCompare(b.run.workoutId));
    const representativeRun = ranked[0].run;
    let totalMiles = 0;
    let pacedMiles = 0;
    let paceDistance = 0;
    let pacedCount = 0;
    let lastRun = representativeRun;
    for (const { run, pace } of ranked) {
      if (Number.isFinite(run.distanceMiles) && run.distanceMiles > 0) totalMiles += run.distanceMiles;
      if (pace !== null) {
        pacedMiles += run.distanceMiles;
        paceDistance += pace * run.distanceMiles;
        pacedCount++;
      }
      if (run.startDate > lastRun.startDate) lastRun = run;
    }
    return [{
      ...group,
      representativeRun,
      allRuns: ranked.map(({ run }) => run),
      distanceMiles: representativeRun.distanceMiles,
      totalMiles,
      lastRun,
      pacedCount,
      weightedPaceSeconds: pacedMiles > 0 ? paceDistance / pacedMiles : null,
    }];
  });
  return report.sort((a, b) =>
    (reportableRoutePace(a.representativeRun) ?? Infinity) -
    (reportableRoutePace(b.representativeRun) ?? Infinity) || a.id.localeCompare(b.id));
}
