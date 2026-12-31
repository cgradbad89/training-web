import { Fragment } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { CalendarDays, ChevronDown, ChevronRight, Table2 } from "lucide-react";
import type { RunningPlan, PlanRunType } from "@/types/plan";
import type { HealthWorkout } from "@/types/healthWorkout";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import { type ActualVsPlannedWeek, RUN_TYPE_LABELS } from "@/utils/planActualTable";
import { formatHrActualLabel } from "@/utils/hrTarget";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { insightSessionKey, isPlanWeekWithinReport } from "@/utils/reporting/planInsightSessions";
import { weekStart, toLocalIsoDate } from "@/utils/dates";
import { Notes } from "./SessionsToReview";
import {
  type Remember,
  type MileagePoint,
  extraRuns,
  shortDate,
  miles,
  reportSchedule,
  pairValues,
  prescription,
} from "./planPresentation";
import styles from "./plan.module.css";

const WeeklyChart = dynamic(() => import("./WeeklyPlanAdherenceChart").then((m) => m.WeeklyPlanAdherenceChart), {
  ssr: false,
  loading: () => <ChartSkeleton height={240} />,
});
interface Scope {
  plan: RunningPlan;
  weeks: ActualVsPlannedWeek[];
  today: Date;
  cutoff: Date | null;
  canReportMileage: boolean;
  completeHistory: boolean;
  activityReady: boolean;
  remember: Remember;
}

export function PlanProgress({
  plan,
  weeks,
  today,
  cutoff,
  canReportMileage,
  completeHistory,
  activityReady,
  remember,
  week,
  series,
  runs,
  onWeek,
  children,
}: Scope & {
  week?: ActualVsPlannedWeek;
  series: MileagePoint[];
  runs: HealthWorkout[];
  onWeek: (index: number) => void;
  children: React.ReactNode;
}) {
  const { scheduled, elapsed, matched, remaining, missed, distance } = reportSchedule(weeks, today, cutoff);
  const eligible = series.filter((d) => d.end < today && (!cutoff || d.end <= cutoff) && d.planned > 0);
  const current = week && (!cutoff || cutoff >= today) ? week : undefined;
  const last = weeks.at(-1);
  const active = current && series[current.weekIndex];
  const full = canReportMileage && completeHistory;
  const known = completeHistory && !scheduled.some((r) => r.conflictingEntryId);
  const observed = series.filter((d) => d.actual != null);
  const recorded = observed.reduce((sum, d) => sum + (d.actual ?? 0), 0);
  const assigned = new Set(matched.flatMap((r) => (r.workoutId ? [r.workoutId] : [])));
  const upcoming = last && today < weeks[0].start;
  const period = upcoming
    ? "Upcoming plan"
    : current
      ? "Week " + (current.weekIndex + 1) + " of " + weeks.length
      : last
        ? "Plan ended"
        : "No weeks scheduled";
  const extras = series.map((d) => (d.actual != null ? extraRuns(d, runs, assigned) : []));
  const future = remaining.filter((r) => !current || r.date > current.end);
  const thisWeek = current ? remaining.length - future.length : 0;
  const scheduledMiles = weeks.reduce((sum, w) => sum + w.plannedDistanceTotal, 0);
  const closed = series.filter((d) => d.end < today && (!cutoff || d.end <= cutoff));
  return (
    <section className={styles.card} id="plan-progress">
      <div className={styles.line}>
        <h2>
          <CalendarDays aria-hidden size={18} />
          Plan progress
        </h2>
        <Link
          prefetch={false}
          href={
            "/plans?calendar=" +
            toLocalIsoDate(current?.start ?? (upcoming ? weeks[0].start : last?.start) ?? weekStart(today))
          }
          data-activity-return="calendar"
          onNavigate={() => remember("calendar")}
        >
          Open plan calendar
        </Link>
      </div>
      <div className={styles.line}>
        <strong>
          {plan.name} · {period}
        </strong>
        <span>
          {plan.startDate} – {last ? toLocalIsoDate(last.end) : "—"} · {plan.status}
        </span>
      </div>
      {children}
      <dl className={styles.stats}>
        <div>
          <dt>Volume target</dt>
          <dd>
            {full && eligible.length
              ? eligible.filter((d) => d.state === "Target met").length + " / " + eligible.length
              : "—"}
          </dd>
          <dd><small>Closed weeks ≥85%</small></dd>
        </div>
        <div>
          <dt>{known ? "Matched sessions" : "Observed matches"}</dt>
          <dd>
            {known && !elapsed.length
              ? "None due"
              : known
                ? matched.length + " / " + elapsed.length
                : activityReady && matched.length
                  ? matched.length
                  : "—"}
          </dd>
          <dd><small>Elapsed · full + partial</small></dd>
        </div>
        <div>
          <dt>Actual / scheduled</dt>
          <dd>
            {upcoming ? (
              "Not started"
            ) : (
              <>
                {observed.length ? recorded.toFixed(1) : "—"} /{" "}
                {series
                  .filter((d) => d.start <= today && (!cutoff || d.end <= cutoff))
                  .reduce((s, d) => s + d.planned, 0)
                  .toFixed(1)}{" "}
                mi
              </>
            )}
          </dd>
          <dd><small>{upcoming ? "Awaiting first week" : "Through report week · incl. extras"}</small></dd>
        </div>
        <div>
          <dt>Remaining schedule</dt>
          <dd>{known ? miles(distance(remaining)) : "—"}</dd>
          <dd><small>{known ? remaining.length + " sessions · pending + future" : "Unconfirmed matches"}</small></dd>
        </div>
      </dl>
      <div className={styles.chips}>
        {known && (
          <>
            <span className="bg-danger/10 text-danger">{missed.length} missed</span>
            <span className="bg-warning/10 text-warning">{thisWeek} pending this week</span>
            <span className="bg-primary/10 text-primary">{future.length} future sessions</span>
          </>
        )}
        <small>
          {closed.length} weeks closed · {weeks.flatMap((w) => w.rows).filter((r) => r.status !== "rest").length}{" "}
          planned sessions · {miles(scheduledMiles)}
        </small>
      </div>
      {active && current && (
        <>
          <div className={styles.line}>
            <p>This Week to Date · partial</p>
            <b>
              {known &&
                current.rows.filter((r) => r.workoutId).length +
                  " / " +
                  current.rows.filter((r) => r.status !== "rest").length +
                  " sessions · "}
              {active.actual == null
                ? active.planned.toFixed(1) + " mi scheduled · actual unavailable"
                : active.actual.toFixed(1) + " / " + active.planned.toFixed(1) + " mi"}
            </b>
          </div>
          {active.actual != null && active.planned > 0 && (
            <progress aria-label="Current week mileage" max={active.planned} value={active.actual} />
          )}
        </>
      )}
      <div id="weekly-mileage">
        <WeeklyChart data={series} onWeek={onWeek} />
      </div>
      <p>
        Choose a week for session evidence. Bonus runs count toward mileage on the day recorded. Only matched runs
        complete sessions.
      </p>
      <details data-disclosure="bonus">
        <summary>Weekly totals &amp; bonus runs</summary>
        {series.map((d, i) => (
          <div className={styles.total} key={i}>
            <button onClick={() => onWeek(i)}>
              Week {d.weekNumber} · {d.range}
            </button>
            <span>
              {d.actual == null ? "—" : miles(d.actual)} / {miles(d.planned)} planned · {d.state}
            </span>
            {extras[i].map((r) => {
              const key = "bonus-" + r.workoutId;
              return (
                <Link
                  key={key}
                  prefetch={false}
                  href={"/runs/" + encodeURIComponent(r.workoutId)}
                  data-activity-return={key}
                  onNavigate={() => remember(key)}
                >
                  Bonus · {shortDate(r.startDate)} · {miles(r.distanceMiles)}
                </Link>
              );
            })}
          </div>
        ))}
      </details>
    </section>
  );
}

function Pair({
  planned,
  actual,
  pace = false,
  delta = true,
}: {
  planned: number | null;
  actual: number | null;
  pace?: boolean;
  delta?: boolean;
}) {
  const values = pairValues(planned, actual, pace, delta);
  return (
    <td data-label={pace ? "Pace /mi" : "Distance · mi"}>
      {values.pair}
      {values.label && (
        <span data-tone={values.tone}>
          {" "}
          {values.label}
          {values.direction && " " + values.direction}
        </span>
      )}
    </td>
  );
}

export function ActualTable({
  retry,
  notice,
  plan,
  weeks,
  today,
  cutoff,
  canReportMileage,
  completeHistory,
  activityReady,
  remember,
  expanded,
  toggle,
  byId,
}: Scope & {
  retry?: React.ReactNode;
  notice?: string | null;
  expanded: Set<number>;
  toggle: (i: number) => void;
  byId: Map<string, HealthWorkout>;
}) {
  return (
    <section id="actual-planned" className={styles.card}>
      <h2 id="actuals-heading" tabIndex={-1}>
        <Table2 aria-hidden size={18} />
        Actual vs Planned
      </h2>
      <p>
        Planned / actual · Matched runs only, by scheduled week. Distance-weighted pace. Weekly differences for
        closed weeks only.
      </p>
      <div role="status" aria-live="polite" aria-atomic="true">
        {notice && <p id="weekly-actuals-notice">{notice}</p>}
      </div>
      {retry}
      {!weeks.length ? (
        <p>No planned runs to compare yet.</p>
      ) : (
        <>
          <div className={styles.mobileHeader} aria-hidden="true">
            <span>Week</span>
            <span>Distance · mi</span>
            <span>Pace /mi</span>
            <span>Matched</span>
          </div>
          <table
            className={styles.table}
            aria-label="Planned / actual by week and session"
            aria-describedby={notice ? "weekly-actuals-notice" : undefined}
          >
            <thead>
              <tr>
                <th>Session</th>
                <th>Type</th>
                <th>Distance · mi</th>
                <th>Pace /mi</th>
                <th>Avg HR</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((w) => {
                const i = w.weekIndex;
                const show = canReportMileage && isPlanWeekWithinReport(w, today, cutoff);
                const delta = show && w.end < today;
                const count = w.rows.filter((r) => r.status !== "rest").length;
                const open = expanded.has(i);
                const current = w.start <= today && today <= w.end && (!cutoff || today <= cutoff);
                const outside = cutoff && w.start > cutoff;
                const matches = w.rows.filter((r) => r.workoutId).length;
                const countLabel = show ? matches + "/" + count + " matched" : count + " scheduled";
                return (
                  <Fragment key={i}>
                    <tr className={styles.subtotal} data-week={i} aria-current={current ? "date" : undefined}>
                      <td colSpan={2}>
                        <button
                          type="button"
                          data-activity-return={"week-" + i}
                          aria-expanded={open}
                          onClick={() => toggle(i)}
                        >
                          {open ? <ChevronDown aria-hidden size={16} /> : <ChevronRight aria-hidden size={16} />}
                          {w.weekLabel} <span>{w.dateRangeLabel}</span>
                          {current && <strong>Current</strong>}
                          {outside && <strong>Outside race report</strong>}
                          <small>{countLabel}</small>
                        </button>
                      </td>
                      <Pair
                        planned={w.plannedDistanceTotal}
                        actual={show ? w.actualDistanceTotal : null}
                        delta={delta}
                      />
                      <Pair
                        pace
                        planned={w.plannedPaceAvgSecPerMile}
                        actual={show ? w.actualPaceAvgSecPerMile : null}
                        delta={delta}
                      />
                      <td aria-label="No weekly HR">
                        <span className={styles.desktop}>—</span>
                        <span className={styles.mobile} aria-hidden="true">
                          {show ? matches + "/" + count : "—/" + count}
                          {!outside && w.start > today && <small>Future</small>}
                        </span>
                      </td>
                    </tr>
                    {open &&
                      w.rows.map((row, index) => {
                        const entry = plan.weeks[i].entries[index];
                        const key = insightSessionKey(i, row);
                        const recording = row.workoutId ? byId.get(row.workoutId) : null;
                        const status =
                          row.status === "rest"
                            ? "Rest"
                            : cutoff && row.date > cutoff
                              ? "Outside race report"
                              : row.conflictingEntryId
                                ? "Session identity needs review"
                                : row.status === "met"
                                  ? completeHistory
                                    ? "Matched"
                                    : "Observed match"
                                  : row.status === "partial"
                                    ? completeHistory
                                      ? "Partial match"
                                      : "Observed partial match"
                                    : row.date > today
                                      ? "Upcoming"
                                      : !activityReady
                                        ? "Recording evidence unavailable"
                                        : row.status === "missed"
                                          ? completeHistory
                                            ? "Missed"
                                            : "No match in available history"
                                          : "Pending";
                        return (
                          <tr key={key} data-activity-return={key} tabIndex={-1}>
                            <td>
                              <div className={styles.sessionHead}>
                                <span>
                                  <b>
                                    {row.weekday} {row.dateLabel}
                                  </b>{" "}
                                  · {status}
                                </span>
                                {recording && (
                                  <Link
                                    className="block"
                                    aria-label={
                                      "View recorded run · " +
                                      row.label +
                                      " · " +
                                      shortDate(recording.startDate) +
                                      " · " +
                                      activitySourceLabel(recording)
                                    }
                                    href={"/runs/" + encodeURIComponent(recording.workoutId)}
                                    prefetch={false}
                                    data-activity-return={key + ":recording"}
                                    onNavigate={() => remember(key + ":recording")}
                                  >
                                    <span className={styles.desktop}>
                                      View recorded run · {activitySourceLabel(recording)} ·{" "}
                                      {shortDate(recording.startDate)}
                                    </span>
                                    <span className={styles.mobile}>View recorded run ↗</span>
                                  </Link>
                                )}
                              </div>
                              <details data-disclosure={key}>
                                <summary>
                                  {row.label}
                                  <span className={styles.mobile}>
                                    {row.label.toLowerCase() !==
                                      RUN_TYPE_LABELS[row.runType as PlanRunType]?.toLowerCase() && row.runType
                                      ? " · " + (RUN_TYPE_LABELS[row.runType as PlanRunType] ?? row.runType)
                                      : ""}
                                  </span>{" "}
                                  · Details
                                </summary>
                                <p>{prescription(row, entry)}</p>
                                {recording && (
                                  <p className={styles.mobile}>
                                    {activitySourceLabel(recording)} · {shortDate(recording.startDate)}
                                  </p>
                                )}
                                {status === "Missed" && <p>No recorded run matched this prescription.</p>}
                                <Notes entry={entry} row={row} />
                                <Link
                                  prefetch={false}
                                  href={"/plans?calendar=" + toLocalIsoDate(w.start)}
                                  data-activity-return={key + ":calendar"}
                                  onNavigate={() => remember(key + ":calendar")}
                                >
                                  Plan calendar · {w.weekLabel}
                                </Link>
                              </details>
                            </td>
                            <td className={styles.desktop}>
                              {RUN_TYPE_LABELS[row.runType as PlanRunType] ?? (row.runType || "—")}
                            </td>
                            <Pair planned={row.plannedDistanceMiles} actual={row.actualDistanceMiles} />
                            <Pair pace planned={row.plannedPaceSecPerMile} actual={row.actualPaceSecPerMile} />
                            <td data-label="Avg HR">
                              {(row.hrResult && formatHrActualLabel(row.hrResult)?.replace(/^Avg /, "")) ||
                                (row.actualAvgHr != null ? Math.round(row.actualAvgHr) + " bpm" : "—")}
                            </td>
                          </tr>
                        );
                      })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
