"use client";

import React, { useMemo } from "react";
import { useRouter } from "next/navigation";

import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { recordedMiles } from "./personalReport";
import s from "./personal.module.css";
import { formatPaceLabel } from "@/utils/pace";
import {
  toEfficiencyWorkout,
  type RunAnalysisWorkout,
} from "@/lib/runAnalysisTrend";
import { scoreWorkoutsEfficiency } from "@/utils/efficiencyScore";
import { resolveDisplayLoad } from "@/utils/trainingLoad";

/** Every cell falls back to this — never "NaN", "null", or a bare 0. */
const EMPTY = "—";

/** "Jul 13" — matches paceRangeTrend's weekly labelFor format. */
function formatRunDate(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return EMPTY;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

interface RunBucketTableProps {
  /** The clicked bucket's runs — the rows actually rendered. */
  runs: (RunAnalysisWorkout & { distanceMeters?: number | null; distanceMilesRecorded?: boolean })[];
  /**
   * The FULL workout population the chart was built from. Required (not merely
   * preferable) for efficiency scoring: scoreWorkoutsEfficiency builds each run's
   * baseline from its neighbours over a trailing 60-day window and needs
   * MIN_BASELINE_RUNS (5) of them. A weekly bucket holds ~1–4 runs, so scoring
   * `runs` alone would leave every row 'building_baseline' and render the whole
   * Efficiency column as EMPTY. Passing the full set also makes these scores
   * identical to the chart's efficiencyScore metric.
   */
  allWorkouts: RunAnalysisWorkout[];
  bucketLabel: string;
  runCount: number;
  restingHr: number;
  maxHr: number;
  showLegacyLoad?: boolean;
  onRunNavigate?: (focusKey: string) => void;
}

export function RunBucketTable({
  runs,
  allWorkouts,
  bucketLabel,
  runCount,
  restingHr,
  maxHr,
  showLegacyLoad = true,
  onRunNavigate,
}: RunBucketTableProps): React.JSX.Element {
  const router = useRouter();
  const labels = ["Date", "Distance", "Pace", "HR", "Cadence", "Efficiency"];
  if (showLegacyLoad) labels.push("Load");

  // Efficiency is baseline-relative: score the FULL population ONCE (the
  // self-excluding, date-anchored contract in scoreWorkoutsEfficiency), then look
  // up each row by workoutId — the same one-pass-over-everything approach
  // buildRunAnalysisTrend uses for its efficiencyScore metric.
  const effScores = useMemo(
    () =>
      scoreWorkoutsEfficiency(
        allWorkouts.map(toEfficiencyWorkout),
        restingHr,
        maxHr
      ),
    [allWorkouts, restingHr, maxHr]
  );

  return (
    <div className="mt-4">
      <p className="text-xs font-semibold text-textSecondary mb-2">
        {bucketLabel} · {runCount} {runCount === 1 ? "run" : "runs"}
      </p>

      <div className={s.runRows}>
        <div className={s.runHead} aria-hidden="true">
          {labels.map((label) => <span key={label}>{label}</span>)}
        </div>

        {runs.map((run) => {
          // Raw per-run pace — the chart's [MIN_VALID_PACE, MAX_VALID_PACE]
          // outlier guard bounds the bucket AVERAGE only. A GPS-glitch pace
          // still shows its real value here; only a null renders EMPTY.
          const pace =
            run.avgPaceSecPerMile != null &&
            Number.isFinite(run.avgPaceSecPerMile) &&
            run.avgPaceSecPerMile > 0
              ? `${formatPaceLabel(run.avgPaceSecPerMile)}/mi`
              : EMPTY;

          const hr =
            run.avgHeartRate != null && Number.isFinite(run.avgHeartRate)
              ? `${Math.round(run.avgHeartRate)} bpm`
              : EMPTY;

          const cadence =
            run.cadenceSPM != null && Number.isFinite(run.cadenceSPM)
              ? `${Math.round(run.cadenceSPM)} spm`
              : EMPTY;

          // 'building_baseline' (or a run missing from the map) has no score —
          // shown as EMPTY, never as 0.
          const effResult = effScores.get(run.workoutId);
          const efficiency =
            effResult && effResult.status === "scored" && effResult.score != null
              ? `${Math.round(effResult.score)}`
              : EMPTY;

          const loadValue = showLegacyLoad ? resolveDisplayLoad(run, maxHr, restingHr) : null;
          const load =
            loadValue != null && Number.isFinite(loadValue)
              ? `${Math.round(loadValue)}`
              : EMPTY;

          const distance = recordedMiles(recordedRunMiles({
            distanceMiles: run.distanceMiles,
            distanceMeters: run.distanceMeters ?? null,
            distanceMilesRecorded: run.distanceMilesRecorded,
          }));
          const cells = [formatRunDate(run.date), distance, pace, hr, cadence, efficiency];
          if (showLegacyLoad) cells.push(load);

          return (
            <button
              key={run.workoutId} type="button"
              data-activity-return={`insight-analysis-run:${run.workoutId}`}
              onClick={() => {
                onRunNavigate?.(`insight-analysis-run:${run.workoutId}`);
                router.push(`/runs/${encodeURIComponent(run.workoutId)}`);
              }}
              className={s.runRow}
              aria-label={cells.map((value, index) =>
                labels[index] + " " + (value === EMPTY ? "unavailable" : value)
              ).join(", ")}
            >
              {cells.map((value, index) => (
                <span key={labels[index]} data-label={labels[index]}>{value}</span>
              ))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
