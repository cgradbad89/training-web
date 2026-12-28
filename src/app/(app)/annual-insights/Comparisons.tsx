import { annualSourceCounts, annualCalendarRange, completedAnnualRange } from "@/utils/reporting/annualActivity";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { ReportingPeriodSelector, ReportingSection } from "@/components/ui/redesign/ReportingPrimitives";
import {
  healthComparison,
  type AnnualHealth,
  changeLabel,
  comparison,
  days,
  display,
  labels,
  rangeLabel,
  windows,
  type History,
  type Metric,
  type Report,
  type WindowSize,
  summarize,
  correspondingRange,
} from "./annualAnalysis";
import type { DateRange } from "@/utils/reporting/contracts";
import styles from "./annual.module.css";

export type Evidence = { range: DateRange; metric?: Metric; normalized?: boolean };
export type ShowEvidence = (request: Evidence) => void;

const primary: Metric[] = [
  "miles",
  "runs",
  "time",
  "pace",
  "longest",
  "active",
  "weekly",
  "frequency",
  "workouts",
  "workoutTime",
  "strength",
];
const development: Metric[] = ["weekly", "frequency", "pace", "longest", "time", "hr", "strengthRate", "cross"];
const allMetrics = Object.keys(labels) as Metric[];

export function Comparison({
  selected,
  prior,
  aligned,
  percent,
  open,
  health, healthFailed, retry,
  developmentMode = false,
}: {
  selected: Report;
  prior: Report;
  aligned: boolean;
  percent: boolean;
  open: ShowEvidence;
  health?: { current: AnnualHealth; prior: AnnualHealth } | null;
  healthFailed?: boolean;
  retry?: () => void;
  developmentMode?: boolean;
}) {
  const [a, b] = developmentMode ? [prior, selected] : [selected, prior];
  const healthRows = (["sleep", "hr"] as const).map(field => {
    const result = health && healthComparison(health.current, health.prior, field,
      [selected.range.start.slice(0, 4), prior.range.start.slice(0, 4)], aligned, percent);
    return { field, ...result };
  });
  const headers = developmentMode ? ["First", "Latest"] : ["Selected", "Prior"];
  const [first, second] = headers;
  const keys = (
    !a.records.length && !b.records.length
      ? (["miles", "runs", "workouts"] as Metric[])
      : developmentMode
        ? development
        : primary
  ).filter(
    (key) =>
      !["hr", "strength", "strengthRate", "cross", "workoutTime"].includes(key) ||
      a.metrics[key].samples.length ||
      b.metrics[key].samples.length,
  );
  const results = keys.map((key) => ({
    key,
    result: comparison(selected.metrics[key], prior.metrics[key], aligned),
  }));
  // These cases already have a sentence above the table covering every row.
  const explained = !aligned || a.limited || b.limited || !prior.records.length;
  const withheld = new Map<string, string[]>();
  for (const { key, result } of explained ? [] : results) {
    const reason =
      typeof result === "string" ? result : percent && result.percent === null ? "Zero baseline" : null;
    if (reason) withheld.set(reason, [...(withheld.get(reason) ?? []), labels[key]]);
  }
  function cell(report: Report, key: Metric, heading: string) {
    const metric = report.metrics[key];
    const value = display(key, metric.value);
    return (
      <td data-label={heading}>
        {metric.samples.length ? (
          <button
            type="button"
            className={styles.value}
            onClick={() => open({ range: report.range, metric: key, normalized: developmentMode })}
            aria-label={heading + " " + labels[key] + ", " + value + ". View evidence"}
          >
            {value}
            {metric.status === "partial" && <sup>*</sup>}
          </button>
        ) : (
          value
        )}
      </td>
    );
  }
  return (
    <>
      <div className={styles.ranges}>
        {[a, b].map((report, i) => (
          <span key={headers[i]}>
            <b>{headers[i]}</b> · {rangeLabel(report.range)}
          </span>
        ))}
      </div>
      {aligned && prior.records.length > 0 && selected.records.length > 0 && !a.limited && !b.limited && (
        <small>
          Changes reflect available recordings.
          {results.some(({ key }) => [a, b].some((r) => r.metrics[key].status === "partial"))
            ? " * Partial samples."
            : ""}
        </small>
      )}
      {!aligned ? (
        <p>Full period shown for reference. No changes for unequal scopes.</p>
      ) : a.limited || b.limited ? (
        <p>History limit reached. Changes withheld.</p>
      ) : !prior.records.length ? (
        <p>No baseline recordings available.</p>
      ) : days(a.range) !== days(b.range) ? (
        <p>Different calendar lengths. Totals are unadjusted.</p>
      ) : null}
      <table className={styles.comparison}>
        <caption className="sr-only">
          {developmentMode ? "Development windows" : "Year-over-year recorded observations"}
        </caption>
        <thead>
          <tr>
            {["Measurement", ...headers, "Change"].map((x) => (
              <th key={x} scope="col">
                {x}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {results.map(({ key, result }) => (
            <tr key={key}>
              <th scope="row">{labels[key]}</th>
              {cell(a, key, first)}
              {cell(b, key, second)}
              <td data-label="Change" title={typeof result === "string" ? result : undefined}>
                {changeLabel(key, result, percent)}
              </td>
            </tr>
          ))}
          {!developmentMode && healthRows.map(({ field, change }) => (
            <tr key={field}>
              <th scope="row">{field === "sleep" ? "Main sleep" : "Resting HR"}</th>
              {[health?.current, health?.prior].map((row, i) => {
                const sleep = field === "sleep";
                const value = sleep ? row?.sleepAvgHours : row?.restingHrAvg;
                const count = sleep ? row?.sleepNights : row?.restingHrDays;
                return (
                  <td key={headers[i]} data-label={headers[i]}>
                    {value == null ? "—" : <>
                      {value.toFixed(1)} {sleep ? "h" : "bpm"}{" "}
                      <small>· {count} {sleep ? "night" : "day"}{count === 1 ? "" : "s"}</small>
                    </>}
                  </td>
                );
              })}
              <td data-label="Change">{change ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!developmentMode && !health && (
        <p role="status">{healthFailed ? <>Couldn’t load health comparison.{" "}
          <button className={styles.action} onClick={retry}>Retry</button></> : "Loading health comparison…"}</p>
      )}
      {!developmentMode && [...new Set(healthRows.map(row => row.note))].map(note =>
        note && <p key={note}>{note}</p>)}

      {[...withheld].map(([reason, names]) => (
        <p key={reason}>
          Change withheld · {reason}: {names.join(", ")}
        </p>
      ))}
      <div className={styles.links}>
        {[a, b].map(
          (r, i) =>
            r.records.length > 0 && (
              <button type="button" key={headers[i]} onClick={() => open({ range: r.range })}>
                {headers[i]} activities
              </button>
            ),
        )}
        <details>
          <summary>Sources and methods</summary>
          {[a, b].map((r, i) => (
            <p key={headers[i]}>
              {headers[i]} · {annualSourceCounts(r.records).synced} synced · {annualSourceCounts(r.records).manual}{" "}
              manual · {[...new Set(r.records.map(activitySourceLabel))].join(", ") || "No records"}.{" "}
              {r.metrics.pace.samples.length} of {r.runs.length} runs have time and distance.{" "}
              {r.metrics.hr.samples.length} have heart rate. {r.metrics.workoutTime.samples.length} of{" "}
              {r.workouts.length} workouts have duration.
            </p>
          ))}
          <p>
            Recorded differences only. * Partial samples. Pace uses total time over distance on paired runs. Times
            use h:mm:ss or m:ss. Workouts exclude runs. Strength counts tagged sessions. Comparisons combine
            Apple, Garmin and manual recordings. Heart rate comparisons need one matching source.
          </p>
          <p>
            {developmentMode
              ? "Weekly rates use seven days divided by elapsed days."
              : "Active weeks include partial Monday–Sunday weeks."}{" "}
            A dash means missing evidence or a withheld change. Percentages require a nonzero baseline.
          </p>
        </details>
      </div>
    </>
  );
}

export function Development({
  history,
  report,
  size,
  change,
  percent,
  open,
}: {
  history: History;
  report: Report;
  size: WindowSize;
  change: (n: WindowSize) => void;
  percent: boolean;
  open: ShowEvidence;
}) {
  const pair = windows(report.range, size);
  return (
    <ReportingSection title="How your year changed">
      <div className={styles.tools}>
        <p>First vs. latest completed window · {report.range.start.slice(0, 4)}</p>
        <ReportingPeriodSelector
          label="Window"
          value={size}
          onChange={change}
          options={[
            { value: "28", label: "28 days" },
            { value: "90", label: "90 days" },
            { value: "quarters", label: "Calendar quarters" },
          ]}
        />
      </div>
      {pair ? (
        <Comparison
          developmentMode
          selected={summarize(history, pair[1], true)}
          prior={summarize(history, pair[0], true)}
          percent={percent}
          aligned
          open={open}
        />
      ) : (
        <p>Two complete, non-overlapping windows are needed.</p>
      )}
      <small>
        Rates use seven-day equivalents. Pace and heart rate also reflect effort, terrain and session mix.
      </small>
    </ReportingSection>
  );
}

export function Trends({
  reports,
  metric,
  setMetric,
  allYears,
  expand,
  full,
  setFull,
  open,
  month,
  year,
  today,
}: {
  reports: Report[];
  metric: Metric;
  setMetric: (value: Metric) => void;
  allYears: boolean;
  expand: () => void;
  full: boolean;
  setFull: (v: boolean) => void;
  open: ShowEvidence;
  month: string;
  year: string;
  today: string;
}) {
  const choices = allMetrics.filter((k) => reports.some((r) => r.metrics[k].samples.length));
  const chosen = choices.includes(metric) ? metric : (choices[0] ?? "miles");
  const max = Math.max(0, ...reports.map((r) => r.metrics[chosen].value ?? 0));
  return (
    <ReportingSection title="Multi-Year Trends">
      <div className={styles.tools}>
        <ReportingPeriodSelector
          label="Metric"
          value={chosen}
          options={choices.map((value) => ({ value, label: labels[value] }))}
          onChange={setMetric}
        />
        <ReportingPeriodSelector
          label="Scope"
          value={full ? "full" : "elapsed"}
          options={[
            { value: "elapsed", label: "Equivalent dates" },
            { value: "full", label: month ? "Full months" : "Calendar years" },
          ]}
          onChange={(v) => setFull(v === "full")}
        />
      </div>
      <table className={styles.trends}>
        <caption className="sr-only">Recorded {labels[chosen]} by year</caption>
        <thead>
          <tr>
            <th scope="col">Year</th>
            <th scope="col">{labels[chosen]}</th>
            <th scope="col">Recorded</th>
          </tr>
        </thead>
        <tbody>
          {(allYears ? reports : reports.filter((r, i) => i < 4 || r.range.start.startsWith(year))).map((r) => {
            const y = r.range.start.slice(0, 4);
            const observation = r.metrics[chosen],
              value = observation.value;
            const partial = r.range.end < annualCalendarRange(y, month).end;
            return (
              <tr key={y}>
                <th scope="row">
                  {y}
                  {partial && y === today.slice(0, 4) && !month ? " YTD" : ""}
                </th>
                <td>
                  <span className={styles.track} aria-hidden="true">
                    {value !== null && (
                      <span
                        style={{ width: (max ? (value / max) * 100 : 0) + "%", opacity: y === year ? 1 : 0.65 }}
                      />
                    )}
                  </span>
                  <small>
                    {r.range.start.slice(5)} – {r.range.end.slice(5)}
                    {partial ? " · partial" : ""}
                    {r.limited ? " · limited" : ""}
                  </small>
                </td>
                <td>
                  {observation.samples.length ? (
                    <button
                      type="button"
                      className={styles.value}
                      onClick={() => open({ range: r.range, metric: chosen })}
                      aria-label={"View " + y + " " + labels[chosen]}
                    >
                      {display(chosen, value)}
                      {observation.status === "partial" ? "*" : ""}
                    </button>
                  ) : (
                    display(chosen, value)
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className={styles.tools}>
        <small>
          {chosen === "pace" ? "Shorter times mean faster pace. " : null}Select a value for evidence. * Partial
          samples.
        </small>
        {reports.length > 4 && (
          <button className={styles.action} type="button" onClick={expand}>
            {allYears ? "Recent years" : "Show all years"}
          </button>
        )}
      </div>
    </ReportingSection>
  );
}

export function trendReports(
  history: History,
  years: string[],
  month: string,
  period: DateRange,
  now: Date,
  full: boolean,
) {
  return years.flatMap((y) => {
    const calendar = annualCalendarRange(y, month);
    const completed = completedAnnualRange(calendar, now);
    if (!completed) return [];
    const equivalent = correspondingRange(period, y, month);
    return [summarize(history, full || completed.end < equivalent.end ? completed : equivalent)];
  });
}
