"use client";

import { useState } from "react";

import { MatchedRunsList } from "@/components/MatchedRunsList";
import {
  type MatchedRunSummary,
  type RoutePerformance,
} from "@/utils/routePerformance";
import { formatPace } from "@/utils/pace";
import { parseLocalDate } from "@/utils/dates";
import { DetailBadge, DetailMetric } from "@/components/detail/DetailPrimitives";
import s from "@/components/detail/detail.module.css";

interface RoutePerformanceSectionProps {
  performance: RoutePerformance;
  /** All matched runs in the group (feeds the flyout, newest first there). */
  matchedRuns: MatchedRunSummary[];
  currentRunId: string;
  /** The route's nominal distance (cluster representative). */
  routeDistanceMiles: number;
  /** Passed to the matched-runs flyout; see MatchedRunsList. */
  beforeNavigate?: (go: () => void) => void;
}

function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function formatShortDate(iso: string): string {
  return parseLocalDate(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function RankBadge({ rank, total }: { rank: number; total: number }) {
  if (rank === 1) {
    return <DetailBadge tone="success">Fastest in this group</DetailBadge>;
  }
  if (rank === 2 || rank === 3) {
    return <DetailBadge tone="primary">{ordinal(rank)} fastest</DetailBadge>;
  }
  return <DetailBadge tone="neutral">{ordinal(rank)} fastest of {total}</DetailBadge>;
}

/**
 * Run Detail "Route Performance" card — rank on the matched route, pace vs the
 * route average, top-3 best efforts, and the "view all matched runs" flyout.
 * The caller renders this only when the run belongs to a group of ≥ 2 runs.
 */
export function RoutePerformanceSection({
  performance,
  matchedRuns,
  currentRunId,
  routeDistanceMiles,
  beforeNavigate,
}: RoutePerformanceSectionProps) {
  const [showAllRuns, setShowAllRuns] = useState(false);

  const current = matchedRuns.find((r) => r.runId === currentRunId);
  if (!current) return null;

  const delta = performance.deltaVsAvgSeconds;
  const deltaAbs = Math.round(Math.abs(delta));
  // < 0.5 s/mi rounds to "0s" — call it even rather than faking a direction.
  const deltaMode: "faster" | "slower" | "even" =
    delta <= -0.5 ? "faster" : delta >= 0.5 ? "slower" : "even";

  const flyoutRuns = [...matchedRuns].sort((a, b) =>
    b.date.localeCompare(a.date)
  );

  return (
    <section aria-label="Route rankings" className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>Route rankings</h2>
        <div className="flex flex-wrap items-center gap-2">
          <DetailBadge tone="primary">
            Approx. {routeDistanceMiles.toFixed(1)} mi group · {performance.matchedCount} matched runs
          </DetailBadge>
          <RankBadge rank={performance.rank} total={performance.matchedCount} />
        </div>
      </div>

      <p className={s.caption}>
        Runs are grouped by approximate route similarity. Individual recorded distances can differ.
      </p>

      <div className={s.metrics}>
        <DetailMetric
          label="This run"
          value={formatPace(current.paceSeconds)}
          unit="/mi"
          sublabel={
            deltaMode === "faster" ? (
              <span className="font-medium text-success">
                ▲ {deltaAbs}s/mi faster than group average
              </span>
            ) : deltaMode === "slower" ? (
              <span className="font-medium text-danger">
                ▼ {deltaAbs}s/mi slower than group average
              </span>
            ) : (
              "Right at the group average"
            )
          }
        />
        <DetailMetric
          label="Group average"
          value={formatPace(performance.routeAvgPaceSeconds)}
          unit="/mi"
          sublabel={`Across ${performance.matchedCount} matched runs`}
        />
      </div>

      <div className={s.divider}>
        <h3 className="text-xs font-semibold text-textSecondary uppercase tracking-wider mb-2">
          Best efforts in this group
        </h3>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th>#</th>
                <th>Date</th>
                <th className={s.numCell}>Pace</th>
              </tr>
            </thead>
            <tbody>
              {performance.bestEfforts.map((effort, i) => {
                const isCurrent = effort.runId === currentRunId;
                return (
                  <tr
                    key={effort.runId}
                    className={isCurrent ? "bg-primary/5" : undefined}
                  >
                    <td className="text-textSecondary font-medium">{i + 1}</td>
                    <td>
                      <span className="font-medium">{formatShortDate(effort.date)}</span>
                      {isCurrent && (
                        <span className="ml-2">
                          <DetailBadge tone="primary">This run</DetailBadge>
                        </span>
                      )}
                    </td>
                    <td className={`${s.numCell} font-semibold ${isCurrent ? "text-primary" : ""}`}>
                      {formatPace(effort.paceSeconds)} /mi
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <button
          type="button"
          onClick={() => setShowAllRuns(true)}
          className={s.linkBtn}
        >
          View all {performance.matchedCount} matched runs &rarr;
        </button>
      </div>

      {showAllRuns && (
        <MatchedRunsList
          runs={flyoutRuns}
          currentRunId={currentRunId}
          onClose={() => setShowAllRuns(false)}
          beforeNavigate={beforeNavigate}
          title={"Matched runs · approx. " + routeDistanceMiles.toFixed(1) + " mi group"}
        />
      )}
    </section>
  );
}
