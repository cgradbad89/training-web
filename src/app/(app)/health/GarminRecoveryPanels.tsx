import { shiftDate } from "@/lib/ringMath";
import { parseLocalDate } from "@/utils/dates";
import { duration } from "./analysis";
import {
  availableDay, compareGarminRecoverySevenDays, completeSleepStageMinutes,
  readGarminRecoveryValue, summarizeGarminRecovery, supportsGarmin,
  type GarminRecoveryDayStatus, type GarminRecoveryEvidence, type GarminRecoveryField,
  type GarminRecoveryFocus, type GarminRecoverySeries,
} from "./garminRecovery";
import styles from "./health.module.css";

type Range = GarminRecoveryEvidence & { dates: readonly string[] };
type Day = GarminRecoveryEvidence & { date: string };
type Open = (date: string, focus: GarminRecoveryFocus) => void;

const metrics = [
  { field: "sleep_score", focus: "sleep", label: "Sleep score", color: "var(--tw-violet)" },
  { field: "stress_avg", focus: "stress", label: "Daily stress", color: "var(--tw-amber)" },
  { field: "body_battery_latest", focus: "battery", label: "Body Battery", color: "var(--tw-green)" },
] as const;

const statusText = {
  loaded: "", pending: "Loading Garmin readings…", retained: "Retained readings may be stale.",
  failed: "Couldn’t load Garmin readings.", unloaded: "Some dates haven’t been loaded.",
} satisfies Record<GarminRecoveryDayStatus, string>;

function shortDate(date: string) {
  return parseLocalDate(date).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function number(value: number) {
  return +value.toFixed(1);
}

export function Score({ value }: { value?: number }) {
  return value === undefined ? <>Unavailable</> : <>{number(value)}<small> / 100</small></>;
}

function latestLabel(series: GarminRecoverySeries) {
  return "Latest recorded" + (series.latest ? " · " + shortDate(series.latest.date) : "");
}

function coverage(series: GarminRecoverySeries, sleep: boolean) {
  const unit = sleep ? "score" : "day";
  return series.recorded + " of " + series.eligibleDates + " " + unit + (series.eligibleDates === 1 ? "" : "s");
}

function RangeHeading({ title, range }: { title: string; range: Range }) {
  const { dates, today, garminEnabled, dayStatus } = range;
  const end = dates[dates.length - 1];
  const eligible = dates.filter(d => d <= today && supportsGarmin(d, garminEnabled));
  const states = new Set(eligible.map(dayStatus));
  return <>
    <div className={styles.row}><h2>{title}</h2>
      <span>{eligible.length > 0 && "Garmin · "}{dates.length > 1 && dates[0] + " – "}{end}</span>
    </div>
    {!garminEnabled ? <p>Garmin daily readings are disabled.</p>
      : !eligible.length ? <p>Unavailable before Garmin daily readings began on Nov 30, 2026.</p>
      : <>
        {eligible.length < dates.length && <p>Only supported Garmin measurements from Nov 30, 2026 count here.</p>}
        {end === today && <p>Today is partial · recorded so far.</p>}
        {[...states].map(state => state !== "loaded" && <p key={state}>{statusText[state]}</p>)}
      </>}
  </>;
}

export function GarminRecoverySnapshot(props: Range & { onOpen?: Open }) {
  const { dates, onOpen } = props;
  if (!dates.length) return null;
  const end = dates[dates.length - 1];
  const multi = dates.length > 1;
  const nights = summarizeGarminRecovery(props, dates, "sleep_total_hours");
  const rows = metrics.map(metric => ({ ...metric, series: summarizeGarminRecovery(props, dates, metric.field) }));
  const empty = nights.eligibleDates > 0 && !nights.recorded && rows.every(row => !row.series.recorded) &&
    dates.every(d => !supportsGarmin(d, props.garminEnabled) || props.dayStatus(d) === "loaded");
  return <section aria-label="Recovery snapshot" className={styles.panel + " " + styles.snapshot}>
    <RangeHeading title="Recovery snapshot" range={props} />
    {empty && <p>No Garmin readings for these measures.</p>}
    {rows.map(({ focus, label, series }) => {
      const sleep = focus === "sleep";
      const battery = focus === "battery";
      const date = series.latest?.date ?? (sleep ? nights.latest?.date : undefined) ?? end;
      return <button key={focus} type="button" className={styles.entry} disabled={!onOpen}
        data-recovery={focus} onClick={() => onOpen?.(date, focus)}>
        <span>{multi && !battery && "Avg. "}{label}
          <small>{sleep ? <>
            {multi && "Avg. "}Main sleep · {nights.mean === undefined ? "Unavailable" : duration(nights.mean)}
            {multi && nights.eligibleDates > 0 && " · " + nights.recorded + " of " + nights.eligibleDates + " nights"}
          </> : battery ? latestLabel(series) : "Daily average score"}</small>
          {multi && series.eligibleDates > 0 && <small>{coverage(series, sleep)}</small>}
        </span>
        <strong><Score value={battery ? series.latest?.value : series.mean} /><span aria-hidden="true"> ›</span></strong>
      </button>;
    })}
  </section>;
}

function minutes(value?: number) {
  if (value === undefined) return "Unavailable";
  if (value > 0 && value < 1) return "<1 min";
  return Math.round(value) >= 60 ? duration(value / 60) : Math.round(value) + " min";
}

const stages = [
  ["Deep", "sleep_deep_mins", "var(--tw-violet)"],
  ["Light", "sleep_light_mins", "var(--tw-blue)"],
  ["REM", "sleep_rem_mins", "var(--color-chart-cyan-raw)"],
] as const;
const stress = [
  ["Rest", "stress_rest_mins"], ["Low", "stress_low_mins"],
  ["Medium", "stress_medium_mins"], ["High", "stress_high_mins"],
] as const;

export function RecordedDurations({ day, sleep = false }: { day: Day; sleep?: boolean }) {
  const { date, garminEnabled } = day;
  const row = availableDay(day, date);
  const fields: readonly (readonly [string, GarminRecoveryField, string?])[] = sleep ? stages : stress;
  const values = fields.map(([label, field, color]) => ({
    label, value: readGarminRecoveryValue(row, date, field, garminEnabled), color,
  }));
  const bar = sleep && completeSleepStageMinutes(row, date, garminEnabled);
  const complete = sleep ? !!bar : values.every(item => item.value !== undefined);
  return <div className={styles.breakdown}>
    <h3>{sleep ? "Sleep stages" : "Recorded durations"}
      {!complete && (values.some(item => item.value !== undefined) ? " · Partial" : " · Unavailable")}</h3>
    {bar && <div className={styles.composition} role="img"
      aria-label={"Sleep stage totals · " + values.map(v => v.label + " " + minutes(v.value)).join(", ")}>
      {values.map(v => <span key={v.label} style={{ flex: v.value, background: v.color }} />)}
    </div>}
    <dl className={styles.row}>{values.map(({ label, value, color }) =>
      <div key={label}><dt>{color && <i aria-hidden="true" style={{ background: color }} />}{label}</dt>
        <dd>{minutes(value)}</dd></div>)}</dl>
  </div>;
}

export function GarminRecoveryDayPanels(day: Day) {
  const { date, garminEnabled, today, dayStatus } = day;
  const row = availableDay(day, date);
  const get = (field: GarminRecoveryField) => readGarminRecoveryValue(row, date, field, garminEnabled);
  const charged = get("body_battery_charged"), drained = get("body_battery_drained");
  const label = !garminEnabled ? "Garmin daily readings are disabled."
    : !supportsGarmin(date, garminEnabled) ? "Unavailable before Nov 30, 2026."
    : "Garmin · " + shortDate(date) + (date === today ? " · So far" : "");
  const status = supportsGarmin(date, garminEnabled) && statusText[dayStatus(date)];
  return <div className={styles.stack}>
    <section className={styles.panel} id="recovery-stress" tabIndex={-1} aria-label="Daily stress">
      <div className={styles.row}><h2>Daily stress</h2><span>{label}</span></div>
      {status && <p>{status}</p>}
      <dl className={styles.row}>
        <div><dt>Average score</dt><dd className={styles.score}><Score value={get("stress_avg")} /></dd></div>
        <div><dt>Maximum score</dt><dd><Score value={get("stress_max")} /></dd></div>
      </dl>
      <RecordedDurations day={day} />
    </section>
    <section className={styles.panel} id="recovery-battery" tabIndex={-1} aria-label="Body Battery">
      <div className={styles.row}><h2>Body Battery</h2><span>{label}</span></div>
      {status && <p>{status}</p>}
      <dl className={styles.row}>
        <div><dt>Latest recorded</dt><dd className={styles.score}><Score value={get("body_battery_latest")} /></dd></div>
        <div><dt>Charged</dt><dd>{charged === undefined ? "Unavailable" : number(charged) + " pts"}</dd></div>
        <div><dt>Drained</dt><dd>{drained === undefined ? "Unavailable" : number(drained) + " pts"}</dd></div>
      </dl>
      <p>Exact recording time is unavailable.</p>
    </section>
  </div>;
}


function RecoveryPlot({ series, metric, onInspect }: {
  series: GarminRecoverySeries; metric: typeof metrics[number]; onInspect: Open;
}) {
  const { points, latest } = series;
  const x = (i: number) => (i + .5) * 1000 / points.length;
  const y = (value: number) => 96 - .92 * value;
  const line = points.map(({ date, value }, i) => {
    if (value === undefined) return "";
    const prev = points[i - 1];
    const joined = prev?.value !== undefined && shiftDate(prev.date, 1) === date;
    return (joined ? "L" : "M") + x(i) + " " + y(value);
  }).join("");
  return <div className={styles.axes}>
    <div aria-hidden="true" className={styles.scale}><span>100</span><span>50</span><span>0</span></div>
    <button type="button" className={styles.canvas} disabled={!latest}
      aria-label={metric.label + (latest ? " · Inspect " + latest.date : " · Unavailable")}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const index = Math.floor((event.clientX - rect.left) / rect.width * points.length);
        const date = event.detail ? points[index]?.date : latest?.date;
        if (date) onInspect(date, metric.focus);
      }}>
      <svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">
        {[4, 50, 96].map(n => <path key={n} d={"M0 " + n + "h1000"} stroke="var(--color-border)" />)}
        <path d={line} stroke={metric.color} fill="none" strokeWidth="2" />
      </svg>
      {points.map(({ date, value }, i) => value !== undefined &&
        <i key={date} style={{ left: x(i) / 10 + "%", top: y(value) + "%", background: metric.color }} />)}
    </button>
    <div className={styles.ticks}><span>{shortDate(points[0].date)}</span>
      {points.length > 1 && <span>{shortDate(points[points.length - 1].date)}</span>}</div>
  </div>;
}

export function GarminRecoveryTrends(props: Range & { onInspect: Open }) {
  const { dates, onInspect, dayStatus, garminEnabled } = props;
  if (!dates.length) return null;
  const charts = metrics.map(metric => ({ metric, series: summarizeGarminRecovery(props, dates, metric.field) }));
  const indices = dates.map((_, i) => i).reverse();
  function daily(i: number) {
    const date = dates[i];
    const note = !supportsGarmin(date, garminEnabled) ? "Outside Garmin coverage" : statusText[dayStatus(date)];
    return <li key={date}>
      <span><time dateTime={date}>{date}</time>{note && <small>{note}</small>}</span>
      {charts.map(({ metric, series }) => {
        const value = series.points[i].value;
        return <button type="button" key={metric.field} aria-label={date + " · " + metric.label + " · " +
          (value === undefined ? "Unavailable" : number(value))} onClick={() => onInspect(date, metric.focus)}>
          <small>{metric.label}</small>{value === undefined ? "Unavailable" : number(value)}
        </button>;
      })}
    </li>;
  }
  return <section className={styles.stack + " mb-4"} aria-label="Garmin trends">
    <RangeHeading title="Garmin trends" range={props} />
    {charts[0].series.eligibleDates > 0 && <>
      <div className={styles.charts}>
        {charts.map(({ metric, series }) => {
          const { field, label } = metric;
          const battery = field === "body_battery_latest";
          const comparison = !battery && compareGarminRecoverySevenDays(props, dates, field);
          return <section className={styles.panel} key={field} aria-label={label}>
            <h2>{label}</h2>
            <p>{battery ? latestLabel(series) : field === "sleep_score" ? "Mean of recorded scores" : "Mean of daily averages"}</p>
            <div className={styles.row}>
              <strong className={styles.score}><Score value={battery ? series.latest?.value : series.mean} /></strong>
              {(dates.length > 1 || !series.recorded) && <span>{coverage(series, field === "sleep_score")}</span>}
            </div>
            <RecoveryPlot {...{ series, metric, onInspect }} />
            <p>{battery ? "One latest level per recorded day" : comparison
              ? "Prior 7 days · " + number(comparison.previousMean) + " / 100 · " +
                (number(comparison.delta) > 0 ? "+" : "") + number(comparison.delta) + " pts"
              : dates.length !== 7 ? "Select 7D for a prior-week comparison."
              : dates[6] === props.today ? "Choose an earlier day in Overview to compare closed weeks."
              : "Comparison needs 14 consecutive days of complete Garmin readings."}</p>
          </section>;
        })}
      </div>
      <div className={styles.panel}>
        <h2>Daily values</h2>
        <p>Choose a reading to inspect Recovery. Gaps indicate unavailable readings. All scales run from 0 to 100.</p>
        <ul className={styles.daily}>{indices.slice(0, 3).map(daily)}</ul>
        {dates.length > 3 && <details><summary>Show {dates.length - 3} earlier dates</summary>
          <ul className={styles.daily}>{indices.slice(3).map(daily)}</ul>
        </details>}
      </div>
    </>}
  </section>;
}
