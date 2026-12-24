import type { InsightSession } from "@/utils/reporting/planInsightSessions";
import { insightSessionKey, reviewPlanSessions } from "@/utils/reporting/planInsightSessions";
import { ChevronRight } from "lucide-react";
import type { RunningPlan, PlannedRunEntry } from "@/types/plan";
import type { ActualVsPlannedWeek, ActualVsPlannedRow } from "@/utils/planActualTable";
import { ExpandablePrescription } from "@/components/ui/redesign/ExpandablePrescription";
import { formatPace } from "@/utils/pace";
import { miles, prescription } from "./planPresentation";
import styles from "./plan.module.css";

export function Notes({ entry, row }: { entry?: PlannedRunEntry; row: ActualVsPlannedRow }) {
  return entry?.notes ? (
    <ExpandablePrescription text={entry.notes} label={row.dateLabel + " " + row.label} />
  ) : null;
}

export function SessionsToReview({
  review,
  completeHistory,
  activityReady,
  earlierOpen,
  onToggleEarlier,
  onSelect,
  plan,
  current,
  today,
  cutoff,
}: {
  review: ReturnType<typeof reviewPlanSessions>;
  completeHistory: boolean;
  activityReady: boolean;
  earlierOpen: boolean;
  onToggleEarlier: (open: boolean) => void;
  onSelect: (session: InsightSession) => void;
  plan: RunningPlan;
  current?: ActualVsPlannedWeek;
  today: Date;
  cutoff: Date | null;
}) {
  const pending = [
    ...review.pending,
    ...(current?.rows ?? [])
      .filter(
        (r) => r.date > today && (!cutoff || r.date <= cutoff) && r.status === "upcoming" && !r.conflictingEntryId,
      )
      .map((row) => ({ row, weekIndex: current!.weekIndex, reasons: [] })),
  ].sort((a, b) => +a.row.date - +b.row.date);
  const long = review.upcomingLongRuns.filter((s) => !pending.some((p) => p.row === s.row));
  const count = review.current.length + review.earlier.length;
  const ended = (!!cutoff && cutoff < today) || plan.status === "completed";
  function rows(sessions: InsightSession[]) {
    return (
      <ul>
        {sessions.map((s) => {
          const { row, weekIndex, reasons } = s;
          const entry = plan.weeks[weekIndex]?.entries.find((e) => e.id === row.key);
          const result = [
            row.actualDistanceMiles != null && miles(row.actualDistanceMiles),
            row.actualPaceSecPerMile != null && formatPace(row.actualPaceSecPerMile) + " /mi",
            row.actualAvgHr != null && Math.round(row.actualAvgHr) + " bpm",
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={insightSessionKey(weekIndex, row)} className={styles.session}>
              <button type="button" onClick={() => onSelect(s)}>
                <strong>
                  {row.dateLabel} · {row.label}
                </strong>
                <span>
                  <b className={reasons.length ? "text-warning" : "text-textPrimary"}>
                    {reasons.join(" · ") ||
                      (row.date.getTime() === today.getTime()
                        ? activityReady
                          ? "Pending today"
                          : "Scheduled today"
                        : "Upcoming")}
                  </b>
                  <small>{prescription(row, entry)}</small>
                </span>
                <span>
                  {result || "View session"} <ChevronRight aria-hidden size={15} className="inline" />
                </span>
              </button>
              <Notes row={row} entry={entry} />
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section aria-labelledby="sessions-to-review" className={styles.card}>
      <div className={styles.line}>
        <h2 id="sessions-to-review">Sessions to Review</h2>
        {activityReady && (
          <span className={styles.tag}>
            {count} {count === 1 ? "exception" : "exceptions"}
          </span>
        )}
      </div>
      {!activityReady ? (
        <p>Run evidence is unavailable while activity records or corrections are unresolved.</p>
      ) : !completeHistory ? (
        <p>Loaded history only. Unmatched sessions are unconfirmed.</p>
      ) : (
        <p>Full match at 85% of distance. Pace uses the single target. Average HR allows 2 bpm grace.</p>
      )}
      {review.current.length > 0
        ? rows(review.current)
        : activityReady && (
            <p>
              {completeHistory
                ? "No current exceptions."
                : "No current exceptions identified in available records."}
            </p>
          )}
      {review.earlier.length > 0 && (
        <details open={earlierOpen} onToggle={(e) => onToggleEarlier(e.currentTarget.open)}>
          <summary>Earlier exceptions ({review.earlier.length})</summary>
          {rows(review.earlier)}
        </details>
      )}
      <div className={styles.upcoming}>
        <h3>Pending this week</h3>
        {pending.length ? (
          rows(pending)
        ) : (
          <p>
            {ended
              ? "Schedule ended."
              : !current
                ? "Outside the plan dates."
                : "No more scheduled sessions this week."}
          </p>
        )}
      </div>
      {long.length ? (
        <details data-disclosure="long">
          <summary>Upcoming long runs ({long.length})</summary>
          {rows(long)}
        </details>
      ) : (
        <p>No later long runs scheduled.</p>
      )}
    </section>
  );
}
