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
import { officialFinish } from "@/utils/raceConfirmation";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { annualIntensity, raceGoalSeconds, raceGoalTime, type AnnualGoals, type HealthPeriod, consistency, display, efficiencyPoints, source, type Report } from "./annualAnalysis";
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
  today, anchors, health, healthFailed, showHealth, goalProgress, retry,
}: {
  report: Report | null;
  races: Race[];
  raceState: string;
  remember: Remember;
  open: ShowEvidence;
  today: string;
  anchors: { maxHr: number; restingHr: number } | null;
  health: HealthPeriod | null;
  healthFailed: boolean;
  showHealth: boolean;
  goalProgress: Pick<AnnualGoals, "trainingGoalsAchieved" | "trainingGoalsTotal" | "trainingWeeks" | "elapsedWeeks"> | null;
  retry: () => void;
}) {
  const intensity = report && anchors ? annualIntensity(report.runs, anchors) : null;
  const h = health?.health;
  const goals = health?.goals;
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
      {(races.length > 0 || raceState !== "success") && (
        <ReportingSection title="Races">
          {raceState !== "success" && (
            <p role="status">{raceState === "error" ? "Race records unavailable" : "Loading races"}</p>
          )}
          {races.map((race) => {
            const goal = raceGoalTime(race);
            const goalSeconds = raceGoalSeconds(race);
            const official = officialFinish(race);
            const entered = race.result?.trim();
            const unavailable = entered ? "Official result unavailable" : "Result unavailable";
            const delta = official.state === "confirmed" && goalSeconds !== null ? official.seconds - goalSeconds : null;
            return (
              <div key={race.id} className={styles.row}>
                <div className={styles.race}>
                  <Link
                    href={"/races#race-" + encodeURIComponent(race.id)}
                    prefetch={false}
                    className={styles.action}
                    data-activity-return={"race:" + race.id}
                    onClick={(event) => remember(event, "race:" + race.id)}
                  >
                    {race.name}
                  </Link>
                  <small>
                    {race.raceDate} · {RACE_DISTANCE_LABELS[race.raceDistance]}
                    {race.targetPaceSecondsPerMile && Number.isFinite(race.targetPaceSecondsPerMile) && race.targetPaceSecondsPerMile > 0
                      ? " · Target " + formatPaceLabel(race.targetPaceSecondsPerMile) + " /mi" : null}
                  </small>
                  {official.state !== "confirmed" && (
                    <span>{race.raceDate > today ? "Upcoming" : race.raceDate === today ? "Today" : unavailable}</span>
                  )}
                </div>
                <div className={styles.race}>
                  {official.state === "confirmed" && (
                    <>
                      <small>Official finish</small>
                      <strong>{formatDuration(official.seconds)}</strong>
                      <small>{official.basis} · {official.status}</small>
                    </>
                  )}
                  {official.state === "invalid" && <small>Saved confirmation is invalid</small>}
                  {goal && <span>Goal {goal}</span>}
                  {delta !== null && (
                    <span className={delta < 0 ? "text-success" : delta > 0 ? "text-danger" : "text-textPrimary"}>
                      {delta === 0 ? "Met goal" : `${formatDuration(Math.abs(delta))} ${delta < 0 ? "faster" : "slower"} than goal`}
                    </span>
                  )}
                  {entered && <><span>Entered result {entered}</span><small>Owner-entered · not verified</small></>}
                </div>
              </div>
            );
          })}
        </ReportingSection>
      )}
      {(records.some(Boolean) || earliest) && (
        <ReportingSection title="Fitness and records">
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
          {earliest && latest && report && (
            <div className={styles.efficiency}>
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
            </div>
          )}
        </ReportingSection>
      )}
      {report && (
        <ReportingSection title="Intensity">
          <div className={styles.tools}>
            <b>Running · share of measured time</b>
            {intensity && <small>{intensity.measured} of {intensity.eligible} runs have zones</small>}
          </div>
          {!intensity ? <p role="status">Heart rate settings are needed to check stored zones.</p>
            : !intensity.measured ? <p>No zone data yet</p>
            : <div className={styles.zones}>
                {intensity.shares.map((share, index) => (
                  <div key={index}>
                    <b>Z{index + 1}</b>
                    <span aria-hidden="true"><i style={{ width: share * 100 + "%" }} /></span>
                    <span>{(share * 100).toFixed(1)}%</span>
                  </div>
                ))}
              </div>}
        </ReportingSection>
      )}
      {categories.size > 0 && report && (
        <ReportingSection title="Workouts and strength">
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
      {showHealth && (
        <ReportingSection title="Health and recovery">
          {healthFailed ? (
            <p role="alert">Couldn’t load health or goals. <button className={styles.action} onClick={retry}>Retry</button></p>
          ) : !h ? <p role="status">Loading health and goals…</p> : !health?.source ? (
            <p>No health data for this period.</p>
          ) : (
            <>
              <dl className={styles.readings}>
                <Reading label="Main sleep" value={h.sleepAvgHours} unit="h" count={h.sleepNights} nights />
                <Reading label="Resting HR" value={h.restingHrAvg} unit="bpm" count={h.restingHrDays} />
                <Reading label="Steps per day" value={h.stepsPerDay} count={h.stepsDays} />
                <Reading label="Active calories per day" value={h.activeKcalPerDay} unit="kcal" count={h.activeKcalDays} />
              </dl>
              <p>{health.source === "mixed" ? "Apple Health to Nov 29, Garmin from Nov 30."
                : health.source === "apple" ? "Apple Health." : "Garmin."} Steps and active calories use completed days.</p>
            </>
          )}
        </ReportingSection>
      )}
      {showHealth && (
        <ReportingSection title="Goals and consistency">
          <dl className={styles.readings}>
            {goalProgress && <>
              <div><dt>Training goals achieved</dt><dd>{goalProgress.trainingGoalsAchieved} of {goalProgress.trainingGoalsTotal}</dd></div>
              <div><dt>Training weeks</dt><dd>{goalProgress.trainingWeeks} of {goalProgress.elapsedWeeks}</dd></div>
            </>}
            {goals && h && <>
              <div><dt>Sleep goal</dt><dd>{h.sleepGoalMet === null ? "—" : h.sleepGoalMet + " of " + h.sleepGoalNights + " nights"}</dd></div>
              <div><dt>Steps goal</dt><dd>{goals.stepDays ? goals.stepGoalDays + " of " + goals.stepDays + " days" : "—"}</dd></div>
              <div><dt>Active calorie goal</dt><dd>{goals.activeKcalDays ? goals.activeKcalGoalDays + " of " + goals.activeKcalDays + " days" : "—"}</dd></div>
              <div><dt>Intensity goal</dt><dd>{goals.intensityWeeksMeasured
                ? goals.intensityWeeksMet + " / " + goals.intensityWeeksMeasured + " Garmin weeks" : "—"}</dd></div>
            </>}
          </dl>
          {healthFailed && <p>Some goals are unavailable. <button className={styles.action} onClick={retry}>Retry</button></p>}
          {patterns && report && (
            <div className={styles.consistency}>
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
            </div>
          )}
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
        </ReportingSection>
      )}
    </>
  );
}

function Reading({ label, value, unit, count, nights }: {
  label: string; value: number | null; unit?: string; count: number; nights?: boolean;
}) {
  const digits = unit === "h" || unit === "bpm" ? 1 : 0;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value === null ? "—" : value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + (unit ? " " + unit : "")}</dd>
      <dd><small>{count} {nights ? "night" : "day"}{count === 1 ? "" : "s"}</small></dd>
    </div>
  );
}
