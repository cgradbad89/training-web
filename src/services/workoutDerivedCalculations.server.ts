import { requireR1 } from "@/lib/garmin/routineContracts.server";
import { resolveMaxHr, resolveRestingHr } from "@/utils/trainingLoad";
import { deriveRouteClusterId } from "@/utils/routeClusterId";
import { computeZoneBreakdown } from "@/utils/zoneBreakdown";
import { computeRunGap } from "@/utils/gradeAdjustedPace";
import { computeMileSplits, routeDistanceCoverage, MIN_ROUTE_COVERAGE } from "@/utils/mileSplits";
import { mileSplitCacheWrites } from "@/utils/mileSplitDocs";
import { computeOverlayChartCache, gapByPointFromPerPoint } from "@/utils/overlayChartCache";
import { simplifyPolyline } from "@/utils/simplifyPolyline";
import { buildPRBadgeMap, computeAllPRs } from "@/utils/prComputation";
import { selectRuns } from "@/utils/runSelection";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import type { Basis, DerivedIntent } from "./workoutDerived.server";

export function calculateCache(b: Basis, id: string, action: DerivedIntent): Record<string, unknown> {
  const { row, points, settings, history } = b;
  if (action === "badges") {
    requireR1(history);
    const eligible = selectRuns(selectEffectiveWorkouts(history.rows, history.overrides));
    return { prBadges: buildPRBadgeMap(computeAllPRs(eligible)).get(id) ?? [] };
  }
  const miles = row.distanceMiles,
    duration = row.durationSeconds;
  requireR1(
    typeof miles === "number" &&
      Number.isFinite(miles) &&
      miles >= 0 &&
      typeof duration === "number" &&
      duration > 0,
  );
  if (action === "cluster") {
    requireR1(row.isRunLike === true && (!row.hasRoute || points.length > 0));
    return { routeClusterId: deriveRouteClusterId(miles, points[0] ?? null) };
  }
  const coverage = routeDistanceCoverage(points, miles);
  requireR1(
    row.hasRoute &&
      row.routeComplete !== false &&
      points.length >= 2 &&
      miles > 0 &&
      (coverage == null || coverage >= MIN_ROUTE_COVERAGE),
  );
  const pace = typeof row.avgPaceSecPerMile === "number" ? row.avgPaceSecPerMile : null;
  const gap = computeRunGap(points, miles, duration, pace);
  if (action === "splits") {
    requireR1(!b.basisOverride);
    const splits = computeMileSplits(
      points,
      typeof row.avgHeartRate === "number" ? row.avgHeartRate : null,
      miles,
    );
    return {
      splits: mileSplitCacheWrites(splits, gap.perMileGapSecPerMile, b.splitDocs ?? [], miles, points.length),
    };
  }
  const overlay = computeOverlayChartCache(points, gapByPointFromPerPoint(gap.perPointGap, points.length));
  return {
    ...(overlay ? { overlayChartCache: overlay } : {}),
    ...(!b.basisOverride && gap.runGapSecPerMile > 0
      ? {
          gapSecPerMile: gap.runGapSecPerMile,
          gapNetRiseM: gap.netRiseM,
          gapAggregateGradeFlat: gap.aggregateGradeFlat,
          routeCacheBasisPointCount: points.length,
        }
      : {}),
    zoneBreakdown: computeZoneBreakdown(
      points,
      { maxHr: resolveMaxHr(settings), restingHr: resolveRestingHr(settings) },
      settings?.thresholdPaceSecPerMile ?? null,
    ),
    simplifiedPath: simplifyPolyline(points, 3),
  };
}
