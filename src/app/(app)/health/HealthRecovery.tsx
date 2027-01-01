import { DailyContext } from "@/components/garmin/expansion/DailyContext";
import { useState, type RefObject } from "react";
import { eachDate, resolveGoalForDate, shiftDate, weekdayKey, type HealthGoalDoc } from "@/lib/ringMath";
import { garminMergeEnabled, healthSourceLabel } from "@/lib/ringSet";
import { recordedHealthValue } from "@/utils/reporting/healthEvidence";
import { attainment, previousDates, sleepDifference, change, duration, fields, meanClock, measurements, reading, series, sleepClock, stats, type Field, type Ledger, type WeightUnit } from "./analysis";
import { GarminRecoveryDayPanels, RecordedDurations, Score } from "./GarminRecoveryPanels";
import { availableDay, readGarminRecoveryValue, supportsGarmin, type GarminRecoveryDayStatus } from "./garminRecovery";
import { HealthPlot } from "./HealthPlot";
import styles from "./health.module.css";

function quantity(value: number | undefined, units: string, digits = 0) {
  return value === undefined ? "Unavailable" : value.toFixed(digits) + " " + units;
}

type Evidence = { records: Ledger; goals: HealthGoalDoc[] | null; today: string };
type Period = Evidence & { failed?: boolean; retained: boolean; start: string; end: string };

export function HealthOverviewEvidence({ children, empty, failed, records, start, end, today, goals, retained, onRecovery }: Period & {
  children?: React.ReactNode;
  empty?: React.ReactNode;
  onRecovery: (date: string) => void;
}) {
  if (empty !== undefined) return <>{empty}{children}</>;
  const dates = eachDate(start, end);
  const single = start === end;
  const sleep = series(records, dates, "sleep_total_hours", goals);
  const heart = series(records, dates, "resting_hr", null);
  const weight = stats(series(records, dates, "weight_lbs", null)).latest;
  const bmi = weight && reading(records.get(weight.date), "bmi");
  const vo2 = stats(series(records, dates, "vo2_max", null)).latest;
  const steps = series(records, dates, "steps", null);
  const nights = stats(sleep);
  const night = nights.latest;
  const resting = stats(heart).latest;
  const rate = attainment(sleep);
  const prior = series(records, previousDates(start, dates.length), "sleep_total_hours", goals);
  const priorRate = attainment(prior);
  const cards = [
    { label: single ? "Sleep" : "Average recorded sleep", points: sleep, field: "sleep_total_hours" },
    { label: single ? "Resting heart rate" : "Average resting HR", points: heart, field: "resting_hr" },
    { label: "Sleep goal met", points: sleep, field: "sleep_total_hours", goal: true },
    { label: single ? "Steps" : "Average daily steps", points: steps, field: "steps" },
  ] as const;
  return <section aria-label="Health overview" className={styles.stack}>
    <div className={styles.panel}>
      <div className={styles.row}><h2>Health summary</h2><span>{healthSourceLabel(start, end, garminMergeEnabled())} · {start}{!single && " – " + end}</span></div>
      <dl className={styles.stats} aria-label="Health measurements" data-summary="">
        {cards.map(card => {
          const {label, points, field} = card;
          if (failed) return <div key={label}><dt>{label}</dt><dd>Couldn&apos;t load</dd></div>;
          const {count, average} = stats(points);
          const goal = "goal" in card;
          const isSleep = field === "sleep_total_hours";
          const value = goal ? rate === undefined ? undefined : Math.round(100 * rate) + "%"
            : average === undefined ? undefined : isSleep ? duration(average)
            : Math.round(average).toLocaleString("en-US") + (field === "steps" ? " steps" : " bpm");
          const delta = goal && rate !== undefined && priorRate !== undefined &&
            nights.goalCount === dates.length && stats(prior).goalCount === dates.length
            ? Math.round((rate - priorRate) * 100) : undefined;
          const comparison = retained ? "Comparison paused" : !count ? "No observations"
            : field === "steps" && end === today ? "Today is partial"
            : count < dates.length ? "Gaps in this period"
            : goal ? delta === undefined ? "No paired comparison" : (delta > 0 ? "+" : "") + delta + " pp vs prior"
            : change(records, points, field, today) ?? "Prior period has gaps";
          return <div key={label}>
            <dt>{label}</dt><dd>{value ?? "Unavailable"}</dd>
            <dd>{goal && rate !== undefined && nights.met + "/" + nights.goalCount + " nights · "}
              {single && isSleep && !goal ? "Wake date · " + end : count + "/" + dates.length + (goal ? " recorded" : isSleep ? " nights" : " days")}</dd>
            {!single && <dd>{comparison}</dd>}
          </div>;
        })}
      </dl>
      {!failed && <p>Averages include measured zeros. Goal met uses each night’s target. Changes compare complete adjacent periods (pp = percentage points).</p>}
      <p>Nightly HRV, Fitness Age and activity load are unavailable in this history.</p>
    </div>
    {children}
    {!failed && !single && (night || resting) && <div className={styles.panel}>
      <h2>Health trends</h2>
      <HealthPlot {...{ records, goals, dates, today }} fields={["sleep_total_hours", "resting_hr"]} onInspect={onRecovery} />
    </div>}
    {(night || resting || weight || vo2) && <div className={styles.panel}>
      <div className={styles.row}><h2>Latest measurements</h2>
        <button type="button" onClick={() => onRecovery(night?.date ?? end)}>{single || (!night && !resting) ? "Inspect wake date" : "Open recovery →"}</button>
      </div>
      <div className={styles.row}>
        <span>Main sleep · {failed ? "Couldn't load" : night?.value !== undefined ? duration(night.value) + " · " + night.date : "Unavailable"}</span>
        <span>Resting HR · {failed ? "Couldn't load" : resting ? quantity(resting.value, "bpm") + " · " + resting.date : "Unavailable"}</span>
      </div>
      {(weight || vo2) && <div className={styles.row}>
        {weight && <span>Weight · {quantity(weight.value, "lb", 1)}{bmi !== undefined && " · BMI " + bmi.toFixed(1)} · {weight.date}</span>}
        {vo2 && <span>Apple VO₂ max · {quantity(vo2.value, "mL/kg/min", 1)} · {vo2.date} · Sport unavailable</span>}
      </div>}
    </div>}
  </section>;
}

function Consistency({ dates, records }: { dates: string[]; records: Ledger }) {
  const rows = dates.map(date => {
    const record = records.get(date);
    const clock = sleepClock(record);
    return { day: weekdayKey(date), hours: reading(record, "sleep_total_hours"),
      start: clock.start ?? (clock.bed ? new Date(record!.sleep_start!) : null),
      end: clock.wake ? new Date(record!.sleep_end!) : null, inferred: clock.inferred };
  });
  const beds = rows.flatMap(row => row.start ?? []);
  const wakes = rows.flatMap(row => row.end ?? []);
  return <div id="consistency" tabIndex={-1} className={styles.panel}>
    <h2>Sleep consistency</h2>
    <div className={styles.row}>
      <strong>Typical bedtime · {meanClock(beds)}{rows.some(row => row.inferred) && "*"} ({beds.length}/{dates.length})</strong>
      <strong>Typical wake · {meanClock(wakes)} ({wakes.length}/{dates.length})</strong>
    </div>
    <p>Wake weekdays · local clock averages{rows.some(row => row.inferred) && " · * includes inferred bedtimes"}</p>
    <div className={styles.scroll} role="region" aria-label="Weekday sleep patterns" tabIndex={0}>
      <table><thead><tr><th>Day</th><th>Nights</th><th>Sleep</th><th>Bedtime</th><th>Wake</th></tr></thead>
        <tbody>{["All", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(day => {
          const group = rows.filter(row => day === "All" || row.day === day.toLowerCase());
          const values = group.flatMap(row => row.hours ?? []);
          return <tr key={day}><th scope="row">{day}</th><td>{values.length}/{group.length}</td>
            <td>{values.length ? duration(values.reduce((a,b) => a+b) / values.length) : "—"}</td>
            <td>{meanClock(group.flatMap(row => row.start ?? []))}{group.some(row => row.inferred) && "*"}</td>
            <td>{meanClock(group.flatMap(row => row.end ?? []))}</td></tr>;
        })}</tbody></table>
    </div>
  </div>;
}

export function HealthRecovery({ dayStatus, dayFailed, analysisFailed, date, interval, controls, earliest, latest, records, readStatus, dateInputRef, goals, onDate, onTrends }: Omit<Evidence, "today"> & {
  dayStatus?: (date: string) => GarminRecoveryDayStatus;
  dayFailed?: boolean; analysisFailed?: boolean;
  interval: { start: string; end: string } | null;
  controls: React.ReactNode;
  date: string; earliest: string; latest: string;
  readStatus: "loaded" | "pending" | "error" | "unloaded";
  dateInputRef: RefObject<HTMLInputElement | null>;
  onDate: (date: string) => void; onTrends: () => void;
}) {
  const garminEnabled = garminMergeEnabled();
  const supported = supportsGarmin(date, garminEnabled);
  const day = { date, records, garminEnabled, today: latest,
    dayStatus: dayStatus ?? (() => dayFailed || readStatus === "error" ? "failed" : readStatus) };
  const status = day.dayStatus(date);
  const record = supported ? availableDay(day, date) : records.get(date);
  const value = (field: "sleep_total_hours" | "sleep_awake_mins" | "sleep_score") =>
    readGarminRecoveryValue(record, date, field, garminEnabled);
  const goal = goals ? resolveGoalForDate(goals, "sleep_total_hours", date) : undefined;
  const dates = interval ? eachDate(interval.start, interval.end) : [];
  const result = stats(series(records, dates, "sleep_total_hours", goals));
  const awake = stats(series(records, dates, "sleep_awake_mins", null));
  const hours = supported ? value("sleep_total_hours") : reading(record, "sleep_total_hours");
  const clock = sleepClock(record);
  const plot = { dates, records, goals, today: latest };
  return <section aria-label="Recovery" className={styles.stack}>
    <div className={styles.panel}>
      <div className={styles.row}>
        <h2>Sleep and recovery</h2>
        <div className={styles.controls + " " + styles.wake}>
          <button type="button" disabled={date <= earliest} onClick={() => onDate(shiftDate(date,-1))} aria-label="Previous wake date">←</button>
          <label>Wake date <input ref={dateInputRef} type="date" value={date} min={earliest} max={latest} onChange={e => onDate(e.currentTarget.value)} /></label>
          <button type="button" disabled={date >= latest} onClick={() => onDate(shiftDate(date,1))} aria-label="Next wake date">→</button>
        </div>
      </div>
      <nav aria-label="Jump to recovery section" className={styles.controls}>
        <a href="#recovery-sleep">Main sleep</a><a href="#recovery-stress">Stress</a><a href="#recovery-battery">Body Battery</a>
        <a href="#sleep-analysis">Analysis</a><a href="#consistency">Consistency</a><a href="#heart">Heart</a><a href="#nights">Wake dates</a>
      </nav>
    </div>
    <div className={styles.dayGrid}>
      <section id="recovery-sleep" aria-label="Main sleep" tabIndex={-1} className={styles.panel}>
        <h2>Main sleep</h2>
        <p>{healthSourceLabel(date, date, garminEnabled)} · {date}{date === latest && " · Partial day, sleep shown by wake date"}</p>
        {supported && status === "retained" && <p>Retained readings may be stale.</p>}
        {!supported && <p>Garmin sleep stages and Body Battery are unavailable {garminEnabled ? "before Nov 30, 2026" : "while Garmin is disabled"}.</p>}
        {dayFailed || (supported && status === "failed") ? <p>Couldn&apos;t load sleep and resting HR.</p> : <>
        {(!supported || status !== "retained") && (readStatus !== "loaded" || !record) && <p role="status">{readStatus === "pending" ? "Loading health records for this date."
          : readStatus === "error" ? "The health records for this date could not be refreshed."
          : readStatus === "unloaded" ? "This date is outside the health history currently loaded." : "No health record for this wake date."}</p>}
        <dl className={styles.row}>
          <div><dt>Sleep score</dt><dd className={styles.score}><Score value={value("sleep_score")} /></dd></div>
          <div><dt>Sleep duration</dt><dd className={styles.score}>{hours === undefined ? "Unavailable" : duration(hours)}</dd><dd>{hours !== undefined && goal !== undefined && sleepDifference(hours - goal)}</dd></div>
        </dl>
        <dl className={styles.row}>
          <div><dt>Bedtime</dt><dd>{clock.bed ?? "Unavailable"}</dd>{clock.inferred && <dd>Inferred · {clock.start?.toLocaleDateString("en-US")}</dd>}</div>
          <div><dt>Wake time</dt><dd>{clock.wake ?? "Unavailable"}</dd></div>
          <div><dt>Awake time</dt><dd>{quantity(supported ? value("sleep_awake_mins") : recordedHealthValue(record?.sleep_awake_mins), "min")}</dd></div>
        </dl>
        {supported && <RecordedDurations day={day} sleep />}
        <div className={styles.row}>
          <span>{goal === undefined ? "Sleep goal unavailable" : "Sleep goal for this wake date · " + duration(goal)}</span>
          <span>Resting HR · {quantity(reading(record, "resting_hr"), "bpm")}</span>
        </div>
        </>}
      </section>
      <GarminRecoveryDayPanels {...day} />
    </div>
    {/* Only the seven existing observations on the owner-scoped merged day.
        An ordinary readStatus alone cannot attest Garmin coverage. */}
    {supported && dayStatus && <DailyContext {...day} dayFailed={dayFailed || readStatus === "error"} />}
    <div id="sleep-analysis" tabIndex={-1} className={styles.panel}>
      <div className={styles.row}><h2>Sleep analysis</h2>
        {controls}
      </div>
      {analysisFailed ? <p>Couldn&apos;t load Garmin health for these dates.</p> : interval && <>
      <p>Analysis · {healthSourceLabel(interval.start, interval.end, garminMergeEnabled())} · {interval.start} – {interval.end} · {result.count}/{dates.length} measured nights</p>
      <dl className={styles.stats}>
        <div><dt>Average sleep</dt><dd>{result.average === undefined ? "—" : duration(result.average)}</dd></div>
        <div><dt>Goal met</dt><dd>{result.goalCount ? Math.round(100 * result.met / result.goalCount) + "%" : "—"}</dd>
          <dd>{result.goalCount ? result.met + "/" + result.goalCount + " nights" : "No paired goals"}</dd></div>
        <div><dt>Average difference</dt><dd>{sleepDifference(result.difference)}</dd><dd>Paired nights only</dd></div>
        <div><dt>Average awake</dt><dd>{quantity(awake.average, "min")}</dd><dd>{awake.count}/{dates.length} nights</dd></div>
      </dl>
      <HealthPlot {...plot} fields={["sleep_total_hours","sleep_awake_mins"]} onInspect={onDate} /></>}
    </div>
    {!analysisFailed && interval && <>
    <Consistency {...{dates,records}} />
    <div className={styles.panel} id="heart" tabIndex={-1}>
      <h2>Resting heart rate</h2>
      <HealthPlot {...plot} fields={["resting_hr"]} onInspect={onDate} />
      <p>Unavailable in this history · Nightly HRV.</p>
    </div>
    <div className={styles.panel} id="nights" tabIndex={-1}>
      <div className={styles.row}><h2>Wake dates</h2><button type="button" onClick={onTrends}>View sleep trends</button></div>
      <details><summary>Inspect individual nights</summary>
        {[...dates].reverse().map(day => {
          const row = records.get(day);
          const time = sleepClock(row);
          const sleep = reading(row,"sleep_total_hours");
          return <div key={day} className={styles.row}>
            <button type="button" aria-pressed={date === day} onClick={() => onDate(day)}>{day}</button>
            <span>{sleep === undefined ? "Unavailable" : duration(sleep)}</span>
            <span>{time.bed ?? "—"}{time.inferred && " inferred"} – {time.wake ?? "—"}</span>
          </div>;
        })}
      </details>
    </div></>}
  </section>;
}

export function Explorer({ showLegacy = true, failed, retained, field, choose, start, end, records, goals, today, onInspect }: Period & {
  showLegacy?: boolean;
  field: Field; choose: (key: Field) => void; onInspect: (date: string) => void;
}) {
  const [unit, setUnit] = useState<WeightUnit>("lb");
  const dates = eachDate(start, end);
  const garminField = ["sleep_total_hours", "sleep_awake_mins", "resting_hr", "steps", "move_calories"].includes(field);
  const vo2 = field === "vo2_max";
  return <section aria-label="Metric explorer" className={styles.panel} tabIndex={-1} id="metric-explorer">
    <div className={styles.row}>
      <h2>Metric explorer</h2>
      <div className={styles.controls}>
        <select aria-label="Health measurement" value={field} onChange={event => choose(event.target.value as Field)}>
          {Array.from(new Set(fields.map(key => measurements[key][2]))).map(group =>
            <optgroup label={group} key={group}>{fields.filter(key => measurements[key][2] === group && (showLegacy || key === field || (key !== "stand_hours" && key !== "exercise_mins"))).map(key =>
              <option key={key} value={key}>{measurements[key][0]}</option>)}</optgroup>)}
        </select>
        {field === "weight_lbs" && <select aria-label="Weight unit" value={unit} onChange={e => setUnit(e.target.value as WeightUnit)}>
          <option>lb</option><option>kg</option>
        </select>}
      </div>
    </div>
    <p>{healthSourceLabel(start, end, garminField && garminMergeEnabled())} · {start} – {end}{end === today && " · Today is partial"}</p>
    {vo2 && <p>Sport and precision method unavailable. Running VO₂ max and Fitness Age require qualified estimates.</p>}
    {(field === "weight_lbs" || field === "bmi") && <p>Recorded observations only. BMI requires a weight on the same date. No verified height for recalculation.</p>}
    {failed && garminField ? <p>Couldn&apos;t load Garmin health.</p> : <HealthPlot {...{ records, dates, goals, today, unit, retained }} fields={[field]} detailed onInspect={measurements[field][2] === "Sleep" ? onInspect : undefined} />}
  </section>;
}
