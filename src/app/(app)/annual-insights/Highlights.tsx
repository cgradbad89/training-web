import Link from "next/link";
import type { MouseEvent } from "react";
import { ReportingSection } from "@/components/ui/redesign/ReportingPrimitives";
import type { HealthWorkout } from "@/types/healthWorkout";
import { type Race, RACE_DISTANCE_LABELS } from "@/types/race";
import { buildPersonalRecordsByYear } from "@/utils/personalRecords";
import { toLocalIsoDate } from "@/utils/dates";
import { friendlyWorkoutLabel } from "@/utils/resolveActivityTitle";
import { observedDuration } from "@/utils/reporting/annualActivity";
import { formatDuration, formatPaceLabel } from "@/utils/pace";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { consistency, display, efficiencyPoints, source, type Report } from "./annualAnalysis";
import type { ShowEvidence } from "./Comparisons";
import styles from "./annual.module.css";

export type Remember = (e: MouseEvent<HTMLAnchorElement>, key: string) => void;
export function RunLink({
  record,
  remember,
  prefix,
  children,
}: {
  record: HealthWorkout;
  remember: Remember;
  prefix: string;
  children: React.ReactNode;
}) {
  const key = prefix + ":" + record.workoutId;
  return (
    <Link
      className={styles.action}
      href={"/runs/" + encodeURIComponent(record.workoutId)}
      prefetch={false}
      data-activity-return={key}
      onClick={(event) => remember(event, key)}
    >
      {children}
    </Link>
  );
}

export function Highlights({
  report,
  races,
  raceState,
  remember,
  open,
  today,
}: {
  report: Report | null;
  races: Race[];
  raceState: string;
  remember: Remember;
  open: ShowEvidence;
  today: string;
}) {
  const patterns = report?.runs.length ? consistency(report) : null;
  const categories = new Map<string, HealthWorkout[]>();
  for (const w of report?.workouts ?? []) {
    const name = friendlyWorkoutLabel(w.activityType) ?? (w.displayType || "Other");
    if (!categories.has(name)) categories.set(name, []);
    categories.get(name)!.push(w);
  }
  const records = report
    ? buildPersonalRecordsByYear(report.runs, Number(report.range.start.slice(0, 4))).prs
    : [];
  const points = efficiencyPoints(report?.runs ?? []);
  const earliest = points[0],
    latest = points.at(-1);
  return (
    <>
      {patterns && report && (
        <ReportingSection title="Training Consistency">
          <dl className={styles.metrics}>
            {[
              ["Running days", patterns.days],
              ["Longest streak", patterns.best + " wk"],
              ["Most runs", patterns.busiest[0] + " · " + patterns.busiest[1].length],
              ["Highest week", patterns.peak ? display("miles", patterns.peak.miles) : "—"],
              ["Workouts per week", (report.workouts.length / report.weeks).toFixed(1)],
            ].map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <small>
            Observed Monday–Sunday weeks · Partial weeks count once.{" "}
            {patterns.peak &&
              "Highest week starts " + patterns.peak.date + (patterns.peak.partial ? " (partial)." : ".")}{" "}
            Gaps break observed streaks.
          </small>
        </ReportingSection>
      )}
      {(races.length > 0 || raceState !== "success" || records.some(Boolean)) && (
        <ReportingSection title="Races and Personal Records">
          {raceState !== "success" && (
            <p role="status">{raceState === "error" ? "Race records unavailable" : "Loading races"}</p>
          )}
          {races.map((race) => (
            <div key={race.id} className={styles.row}>
              <Link
                href={"/races#race-" + encodeURIComponent(race.id)}
                prefetch={false}
                className={styles.action}
                data-activity-return={"race:" + race.id}
                onClick={(event) => remember(event, "race:" + race.id)}
              >
                {race.name}
              </Link>
              <span>
                {race.raceDate} · {RACE_DISTANCE_LABELS[race.raceDistance]} ·{" "}
                {race.raceDate > today
                  ? "Upcoming"
                  : race.result?.trim()
                    ? "Saved result " + race.result.trim()
                    : race.raceDate === today
                      ? "Today"
                      : "Result unavailable"}
                {race.targetPaceSecondsPerMile && race.targetPaceSecondsPerMile > 0
                  ? " · Target " + formatPaceLabel(race.targetPaceSecondsPerMile) + " /mi"
                  : null}
              </span>
            </div>
          ))}
          {records.some(Boolean) && (
            <>
              <p>Fastest recorded pace by distance band</p>
              <div className={styles.bands}>
                {records.map((best, i) => {
                  if (!best) return null;
                  const matching = report?.runs.find(
                    (run) => run.startDate === best.date && run.distanceMiles === best.miles,
                  );
                  return (
                    <div key={i}>
                      <small>{["1–3 mi", "3–6 mi", "6–7 mi", "7–10 mi", "Over 10 mi"][i]}</small>
                      {matching ? (
                        <RunLink record={matching} prefix={"best" + i} remember={remember}>
                          {display("pace", best.pace)}
                        </RunLink>
                      ) : (
                        display("pace", best.pace)
                      )}
                      <small>{toLocalIsoDate(best.date)}</small>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </ReportingSection>
      )}
      {earliest && latest && report && (
        <ReportingSection title="Fitness Development">
          <p>Run efficiency · Speed per heartbeat</p>
          {[earliest, ...(earliest === latest ? [] : [latest])].map(({ run, value }, i) => (
            <div className={styles.row} key={run.workoutId}>
              <RunLink record={run} remember={remember} prefix="factor">
                {i ? "Latest" : "First"} · {toLocalIsoDate(run.startDate)}
              </RunLink>
              <span>
                {activitySourceLabel(run)} · {formatPaceLabel(run.avgPaceSecPerMile!)} /mi · {run.avgHeartRate} bpm
              </span>
              <b>{value.toFixed(4)} mph/bpm</b>
            </div>
          ))}
          <small>
            {earliest !== latest &&
            source(earliest.run) === source(latest.run) &&
            source(latest.run) !== "Unknown" &&
            !report.limited &&
            !report.conflicted
              ? "Recorded difference " +
                (latest.value > earliest.value ? "+" : "") +
                (latest.value - earliest.value).toFixed(4) +
                " mph/bpm. "
              : ""}
            {points.length} of {report.runs.length} runs have paired pace and heart rate. Different efforts and
            terrain can change this ratio.
          </small>
        </ReportingSection>
      )}
      {categories.size > 0 && report && (
        <ReportingSection title="Strength and Cross-Training">
          <div className={styles.tools}>
            <span>
              {report.workouts.length} workouts · {display("workoutTime", report.metrics.workoutTime.value)} ·{" "}
              {report.metrics.strength.value} strength
            </span>
            <button
              type="button"
              className={styles.action}
              onClick={() => open({ range: report.range, metric: "workouts" })}
            >
              View workouts
            </button>
          </div>
          {[...categories].map(([category, rows]) => {
            const duration = observedDuration(rows);
            return (
              <div key={category} className={styles.row}>
                <b>{category}</b>
                <span>
                  {rows.length} sessions ·{" "}
                  {duration.count
                    ? formatDuration(duration.seconds) + " across " + duration.count + " of " + rows.length
                    : "Duration unavailable"}
                </span>
              </div>
            );
          })}
        </ReportingSection>
      )}
      <details className={styles.data}>
        <summary>Health, recovery and goals</summary>
        <p>
          Annual health averages need dated provider coverage. Goal progress needs the targets in effect on each
          date. Strength volume needs performed sets.
        </p>
        <div className={styles.links}>
          {[
            ["/health", "Health"],
            ["/personal-insights", "Personal Insights"],
            ["/plans", "Plans and goals"],
          ].map(([href, name]) => (
            <Link href={href} key={href} prefetch={false}>
              {name}
            </Link>
          ))}
        </div>
      </details>
    </>
  );
}
