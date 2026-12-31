"use client";

import { useMemo, type ComponentType } from "react";
import { useAppData } from "@/contexts/AppDataContext";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { TargetHeartRate } from "@/types/plan";
import type { DetailProjection } from "@/types/workoutDetail";
import { activeMileMinimum } from "@/utils/garminActiveMile";
import { displaySplitHr } from "@/utils/garminSplitHr";
import { computeMileSplitWindows, type MileSplit } from "@/utils/mileSplits";
import { MileSplitsTable } from "./MileSplitsTable";

/** Shared by Run Detail and the matched run dialog. No acquisition, enrichment or cache writes. */
export function GarminSplitView({ run, projection, loading, gapPerMile, hrTarget, Charts }: {
  run: HealthWorkout;
  projection?: DetailProjection;
  loading: boolean;
  gapPerMile?: number[];
  hrTarget?: TargetHeartRate | null;
  Charts?: ComponentType<{ splits: MileSplit[]; hasRoute: boolean; measuredOnly?: boolean; issues?: (string | null)[] }>;
}) {
  const { workouts, overrides, withdrawnWorkoutIds, workoutsHistoryComplete,
    workoutsResolution, overridesResolution } = useAppData();
  const { workoutId, distanceMiles } = run;
  const matches = workouts.filter(w => w.workoutId === workoutId);
  const parent = matches.length === 1 ? matches[0] : undefined;
  const edit = overrides[workoutId];
  const edited = edit?.durationSecondsOverride != null || edit?.distanceMilesOverride != null ||
    edit?.runTypeOverride != null;
  const verified = workoutsHistoryComplete && workoutsResolution === "success" && overridesResolution === "success";
  const windows = useMemo(() => projection?.geometry?.status === "available" &&
    Array.isArray(projection.geometry.values) && projection.geometry.values.every(p => p && typeof p.timestamp === "string") &&
    Array.isArray(projection.distanceBreaks) && !projection.distanceBreaks.length
    ? computeMileSplitWindows(projection.geometry.values, distanceMiles) : [], [projection, distanceMiles]);
  const display = useMemo(
    () => displaySplitHr(run, parent, projection, windows, { verified, edited, excluded: !!edit?.isExcluded, activeMinimum: activeMileMinimum }),
    [run, parent, projection, windows, verified, edited, edit?.isExcluded],
  );

  if (withdrawnWorkoutIds?.has(workoutId) || parent?.publicationStatus === "withdrawn" ||
      run.publicationStatus !== "published" || (parent && (parent.activeGeneration !== run.activeGeneration ||
        parent.publicationRevision !== run.publicationRevision))) return null;
  // Indoor recordings have no GPS splits. Keep the existing no-route message.
  const indoorWithoutSplits = run.activityType === "treadmill_running" && !windows.length;
  return (
    <>
      <MileSplitsTable splits={display.splits} splitHr={indoorWithoutSplits ? undefined : display} gapPerMile={gapPerMile}
        hrTarget={hrTarget} hasRoute={!!windows.length || loading} routeLoading={loading} />
      {Charts && !loading && <Charts splits={display.splits} hasRoute={!!windows.length} measuredOnly issues={display.issues} />}
    </>
  );
}
