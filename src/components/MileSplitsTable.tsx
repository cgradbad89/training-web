"use client";

import React from "react";
import type { SplitHrDisplay } from "@/utils/garminSplitHr";
import styles from "./MileSplitsTable.module.css";
import { type MileSplit } from "@/utils/mileSplits";
import { formatPace } from "@/utils/pace";
import type { TargetHeartRate } from "@/types/plan";
import { isMileOverTarget } from "@/utils/hrTarget";
import s from "@/components/detail/detail.module.css";

interface MileSplitsTableProps {
  splits: MileSplit[];
  splitHr?: Pick<SplitHrDisplay, "note" | "issues">;
  routeLoading: boolean;
  hasRoute: boolean;
  /** Per-mile grade-adjusted pace, sec/mi; index = mile-1. Optional. */
  gapPerMile?: number[];
  /** Resolved HR target of the matched plan entry. When set, a mile whose
   *  average HR is over it (beyond the grace) is flagged. Omitted → unchanged. */
  hrTarget?: TargetHeartRate | null;
}

export function MileSplitsTable({
  splits,
  splitHr,
  routeLoading,
  hasRoute,
  gapPerMile,
  hrTarget,
}: MileSplitsTableProps) {
  // No GPS route at all
  if (!hasRoute) {
    return (
      <section aria-label="App mile splits" className={s.card}>
        <div className={s.cardHead}>
          <h2 className={s.cardTitle}>App mile splits</h2>
        </div>
        <div className={s.insetNotice}>
          {splitHr?.note ?? "Mile split data unavailable — no GPS data for this run"}
        </div>
      </section>
    );
  }

  // Route still loading
  if (routeLoading) {
    return (
      <section aria-label="App mile splits" className={s.card}>
        <div className={s.cardHead}>
          <h2 className={s.cardTitle}>App mile splits</h2>
        </div>
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-8 bg-surface rounded-lg animate-pulse"
            />
          ))}
        </div>
      </section>
    );
  }

  // Route loaded but no usable splits (too few points or too short)
  if (splits.length === 0) {
    return (
      <section aria-label="App mile splits" className={s.card}>
        <div className={s.cardHead}>
          <h2 className={s.cardTitle}>App mile splits</h2>
        </div>
        <div className={s.insetNotice}>
          Not enough GPS data to compute mile splits
        </div>
      </section>
    );
  }

  return (
    <section aria-label="App mile splits" className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>App mile splits</h2>
      </div>

      {splitHr && <p className={s.caption}>{splitHr.note}</p>}
      <div className={splitHr ? styles.wrap : s.tableWrap}
        {...(splitHr ? {} : { tabIndex: 0, role: "region", "aria-label": "Mile split values" })}>
        <table aria-label={splitHr ? "Pace and heart rate by app mile" : undefined} className={s.table}>
          <thead>
            <tr>
              <th>Mile</th>
              <th className={s.numCell}>Pace</th>
              <th className={s.numCell}>GAP</th>
              <th className={s.numCell} aria-label={splitHr ? "Heart rate" : undefined}>{splitHr ? "HR" : "Heart Rate"}</th>
            </tr>
          </thead>
          <tbody>
            {splits.map((split: MileSplit, index) => {
              const gap = gapPerMile?.[split.mile - 1];
              return (
                <tr key={split.mile}>
                  <td className="font-medium">
                    {split.isPartial
                      ? `Mile ${split.mile} (${split.segmentMiles.toFixed(1)} mi)`
                      : `Mile ${split.mile}`}
                  </td>
                  <td className={s.numCell} data-label="Pace">
                    {formatPace(split.paceSecPerMile)} /mi
                  </td>
                  <td className={s.numCell} data-label="GAP">
                    {gap != null && gap > 0 ? (
                      <span>{formatPace(gap)} /mi</span>
                    ) : (
                      <span className="text-textSecondary">{"—"}</span>
                    )}
                  </td>
                  <td className={s.numCell} data-label="HR">
                    {split.avgBpm ? (
                      !splitHr?.issues?.[index] && hrTarget && isMileOverTarget(hrTarget, split.avgBpm) === true ? (
                        <span className={splitHr ? styles.over : "text-warning"} title="Over target">
                          <span aria-hidden="true">{"\u25B2"} </span>
                          {Math.round(split.avgBpm)} bpm
                          <span className="sr-only"> (over target)</span>
                        </span>
                      ) : (
                        <span>{Math.round(split.avgBpm)} bpm
                          {splitHr?.issues?.[index] && <span className="block text-xs text-textSecondary">{splitHr.issues[index]}</span>}
                        </span>
                      )
                    ) : (
                      <span className="text-textSecondary">
                        {splitHr?.issues?.[index] ?? (splitHr ? "Unavailable" : "—")}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={s.caption}>
        The app can recalculate mile splits using corrected distance when GPS coverage is sufficient.
        Device laps stay as recorded.
      </p>
    </section>
  );
}
