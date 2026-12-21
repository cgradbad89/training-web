import Link from "next/link";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan } from "@/types/plan";
import type { ActualVsPlannedWeek } from "@/utils/planActualTable";
import { insightSessionKey, type InsightSession } from "@/utils/reporting/planInsightSessions";
import { miles, prescription, shortDate, type Remember } from "./planPresentation";
import styles from "./plan.module.css";

export interface EndurancePlan {
  plan: RunningPlan;
  weeks: ActualVsPlannedWeek[];
  today: Date;
  cutoff: Date | null;
  canReportMileage: boolean;
  onSelect: (session: InsightSession) => void;
}

export function Endurance({
  schedule,
  recorded,
  remember,
}: {
  schedule?: EndurancePlan;
  recorded: HealthWorkout[];
  remember: Remember;
}) {
  // Only sort presentation rows. The canonical match and the prescription retain their original identities.
  const sessions =
    schedule?.weeks
      .flatMap(({ rows, weekIndex }) =>
        rows.flatMap((row, index) => {
          if (
            !row.longRun ||
            row.status === "rest" ||
            row.conflictingEntryId ||
            (schedule.cutoff && row.date > schedule.cutoff) ||
            (schedule.plan.status === "completed" && row.status === "upcoming")
          )
            return [];
          return [{ row, weekIndex, reasons: [], entry: schedule.plan.weeks[weekIndex].entries[index] }];
        }),
      )
      .sort((a, b) => +a.row.date - +b.row.date) ?? [];
  const remaining = sessions.filter(({ row }) => row.status === "upcoming" && !row.workoutId);
  const next = remaining[0];
  const peak = remaining
    .filter(({ row }) => row.plannedDistanceMiles != null)
    .sort((a, b) => b.row.plannedDistanceMiles! - a.row.plannedDistanceMiles!)[0];
  const list = recorded.slice().sort((a, b) => +a.startDate - +b.startDate);
  const recent = list.at(-1);
  const paired = schedule?.canReportMileage;
  const matched = new Set(sessions.map(({ row }) => row.workoutId));
  const assigned = new Set(schedule?.weeks.flatMap((w) => w.rows.map((row) => row.workoutId)));
  const others = list.filter((run) => !paired || !matched.has(run.workoutId));
  const max = Math.max(
    1,
    ...list.map((r) => r.distanceMiles),
    ...sessions.flatMap(({ row }) =>
      [row.plannedDistanceMiles ?? 0, paired ? (row.actualDistanceMiles ?? 0) : 0].filter(Number.isFinite),
    ),
  );
  const bar = (value: number | null, planned = false) =>
    value != null &&
    Number.isFinite(value) && (
      <i aria-hidden="true" data-planned={planned} style={{ width: (value / max) * 100 + "%" }} />
    );
  function recording(id: string, label: string, prefix: string) {
    const key = prefix + "-" + id;
    return (
      <Link
        href={"/runs/" + encodeURIComponent(id)}
        prefetch={false}
        data-activity-return={key}
        onNavigate={() => remember(key)}
      >
        {label}
      </Link>
    );
  }
  if (!sessions.length && !recent) {
    return (
      <>
        <h3>Endurance</h3>
        <p>No recorded runs of 6+ miles to show in this window.</p>
      </>
    );
  }
  return (
    <>
      <h3>Endurance</h3>
      <div className={styles.enduranceSummary}>
        {recent && (
          <div>
            Latest run of 6+ mi
            {recording(
              recent.workoutId,
              shortDate(recent.startDate) + " · " + miles(recent.distanceMiles),
              "latest",
            )}
          </div>
        )}
        {[next, peak].map(
          (session, i) =>
            session && (
              <div key={i}>
                {i ? "Longest remaining" : "Next long run"}
                <button type="button" onClick={() => schedule?.onSelect(session)}>
                  {shortDate(session.row.date)} · {prescription(session.row, session.entry) || session.row.label}
                </button>
              </div>
            ),
        )}
      </div>
      {!!sessions.length && (
        <>
          <h3>Long-run progression</h3>
          <p>
            {paired
              ? "Planned / recorded · Select a date for the prescription or a recorded distance for the run."
              : "Scheduled only. Assignments need review. Recordings are listed separately."}
          </p>
          <ul className={styles.progression}>
            {sessions.map((session) => {
              const { row, weekIndex } = session;
              const status =
                row.status === "upcoming"
                  ? row.date.getTime() === schedule?.today.getTime()
                    ? "Pending"
                    : "Upcoming"
                  : row.status === "met"
                    ? "Matched"
                    : row.status === "partial"
                      ? "Partial"
                      : "Missed";
              return (
                <li key={insightSessionKey(weekIndex, row)}>
                  <button
                    type="button"
                    aria-label={shortDate(row.date) + " · " + row.label + " · View prescription"}
                    onClick={() => schedule?.onSelect(session)}
                  >
                    {shortDate(row.date)}
                  </button>
                  <span>
                    {bar(row.plannedDistanceMiles, true)}
                    {paired && bar(row.actualDistanceMiles)}
                  </span>
                  <span>
                    {row.plannedDistanceMiles == null ? "Unspecified" : miles(row.plannedDistanceMiles)}
                    {paired && row.workoutId && (
                      <>
                        {" "}
                        /{" "}
                        {recording(
                          row.workoutId,
                          row.actualDistanceMiles == null || !Number.isFinite(row.actualDistanceMiles)
                            ? "View run"
                            : miles(row.actualDistanceMiles),
                          "paired",
                        )}
                      </>
                    )}
                  </span>
                  <small>{paired || row.status === "upcoming" ? status : "Scheduled"}</small>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {!!others.length && (
        <>
          <h3>{paired && sessions.length ? "Other recorded runs" : "Recorded runs"} · 6+ miles</h3>
          <ul className={styles.progression}>
            {others.map((r) => (
              <li key={r.workoutId}>
                <span>{shortDate(r.startDate)}</span>
                <span>{bar(r.distanceMiles)}</span>
                {recording(r.workoutId, miles(r.distanceMiles), "long")}
                <small>{paired ? (assigned.has(r.workoutId) ? "Other session" : "Additional") : "Recorded"}</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
