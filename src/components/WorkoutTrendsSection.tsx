"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { HealthWorkout } from "@/types/healthWorkout";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import { activityWeekHref } from "@/utils/reporting/activityWeek";
import { inRange, recent } from "./activities/activityPresentation";
import { InsightBars, type ReportProps } from "./insights/InsightControls";
import { Recordings } from "./insights/InsightEvidence";
import { workoutCategory as category, workoutGroups as distribution, loadObservation, reportDates, reportWeeks, timer, type Selection } from "./insights/personalReport";
import s from "./insights/personal.module.css";

function durationLabel(seconds: number | null) {
  if (seconds === null) return "Unavailable";
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export interface WorkoutTrendsSectionProps {
  workouts: HealthWorkout[];
  completeHistory?: boolean;
  activityReady?: boolean;
  onWeekNavigate?: (key: string) => void;
  onWeekListReady?: () => void;
  report?: ReportProps;
  max?: number;
  rest?: number;
}

export function WorkoutTrendsSection({
  workouts, completeHistory = false, activityReady = true, onWeekNavigate, onWeekListReady, report, max, rest,
}: WorkoutTrendsSectionProps) {
  const [local, setLocal] = useState<Selection>({ mode: "weeks" });
  const now = new Date(), today = toLocalIsoDate(now);
  const { view, range, change } = report ?? { view: local, range: reportDates(local, today, today), change: setLocal };
  const population = workouts.filter(w => !w.isRunLike && w.startDate <= now && inRange(w, range));
  const groups = distribution(population);
  const rows = population.filter(w => !view.category || category(w) === view.category);
  const weeks = reportWeeks(range, rows);
  const active = weeks.filter(w => w.rows.length).length;
  const totals = timer(rows);
  const chart = view.chart ?? recent;
  const count = chart.secondary;
  const points = weeks.map(w => {
    const { seconds, count: measured } = timer(w.rows);
    const description = w.rows.length ? w.rows.length + " workout" + (w.rows.length === 1 ? "" : "s") + " · " +
      durationLabel(seconds) + " recorded (" + measured + "/" + w.rows.length + ")" : "No recordings";
    return { day: w.day, value: count ? w.rows.length : seconds === null ? null : seconds / 60, description: w.start + " – " + w.end + (w.partial ? " · Partial" : "") + " · " + description };
  });
  const ix = weeks.findIndex(w => w.day === view.week);
  const index = ix < 0 ? weeks.length - 1 : ix;
  const selected = weeks[index];
  const strength = rows.filter(w => category(w) === "Strength Training");
  const hr = rows.filter(w => w.avgHeartRate && w.avgHeartRate > 0);
  const loads = new Map<string, number[]>();
  if (max && rest) for (const row of rows) {
    const o = loadObservation(row, max, rest);
    if (!o?.method) continue;
    const values = loads.get(o.method) ?? [];
    values.push(o.value);
    loads.set(o.method, values);
  }
  const select = (n: number) => change({ ...view, week: weeks[n].day });
  useEffect(() => { onWeekListReady?.(); }, [onWeekListReady, activityReady]);
  if (!activityReady) return <p role="status">Workout recordings or corrections are unavailable.</p>;
  return <>
    <section className={s.panel}>
      <div className={s.between}>
        <h2 className={s.title}>Workout Trends</h2>
        <select aria-label="Workout category" value={view.category ?? ""} onChange={e => change({ ...view, category: e.target.value, week: undefined })}>
          <option value="">All categories</option>
          {groups.map(g => <option key={g.label}>{g.label}</option>)}
        </select>
      </div>
      {view.category && <p className={s.note}>{view.category}</p>}
      <dl className={s.metrics} aria-label="Workout totals">
        <div><dt>Duration</dt><dd>{durationLabel(totals.seconds)}</dd></div>
        <div><dt>Sessions</dt><dd>{rows.length}</dd></div>
        <div><dt>Average duration</dt><dd>{durationLabel(totals.seconds === null ? null : totals.seconds / totals.count)}</dd></div>
        <div><dt>Active weeks</dt><dd>{active} / {weeks.length}</dd></div>
      </dl>
      <p className={s.note}>{totals.count} of {rows.length} with recorded duration. {(rows.length / weeks.length).toFixed(1)} sessions / week including partial weeks. {!completeHistory && "Based on loaded workout history."}</p>
      {!rows.length ? <p className="py-3">{view.mode !== "weeks" ? "No recordings in this selection." : completeHistory ? "No non-running workouts logged in the last 8 weeks." : "No workouts in the loaded history for these weeks."}</p> :
        <>
          <div className={s.between + " mt-4"}>
            <h3 className="text-sm font-semibold">Weekly {count ? "sessions" : "duration · min"}</h3>
            <div className={s.line}>{["Duration", "Frequency"].map((m, i) => <button key={m} className={s.control} aria-pressed={count === !!i}
              onClick={() => change({ ...view, chart: { ...chart, secondary: !!i } })}>{m}</button>)}</div>
          </div>
          <InsightBars label="Workout weeks" points={points} index={index} select={select} color="var(--color-chart-secondary)" />
          <p aria-live="polite" className="text-sm font-semibold">{points[index].description}</p>
          <p className={s.note}>{count ? "Zero means no recorded sessions." : "A dash means no recorded time."}</p>
          <details data-disclosure="workout-table">
            <summary>Weekly table and workout history</summary>
            <div className={s.table} data-activity-report-scroll=""><table>
              <thead><tr><th>Week of</th><th>Sessions</th><th>Duration</th><th>Strength</th><th>Pilates</th></tr></thead>
              <tbody>{weeks.slice().reverse().map(w => {
                const key = "workout-week-" + w.day;
                return <tr key={w.day}><td><Link href={activityWeekHref("/workouts", parseLocalDate(w.day))} prefetch={false}
                  data-activity-return={key} onNavigate={() => onWeekNavigate?.(key)}>{w.day}</Link>{w.partial ? " · Partial" : ""}</td>
                  <td>{w.rows.length}</td><td>{durationLabel(timer(w.rows).seconds)}</td>
                  {["Strength Training", "Pilates"].map(k => <td key={k}>{w.rows.filter(r => category(r) === k).length}</td>)}</tr>;
              })}</tbody>
            </table></div>
          </details>
        </>}
    </section>
    <div className={s.split}>
      <section className={s.panel}>
        <h2 className={s.title}>Time by activity</h2>
        {distribution(rows).map(g => <div key={g.label} className="mt-3 text-sm">
          <div className={s.between}><strong>{g.label} · {g.count}</strong><span>{durationLabel(g.seconds)}</span></div>
          <div className={s.track}><span style={{ width: (totals.seconds ? 100 * (g.seconds ?? 0) / totals.seconds : 0) + "%" }} /></div>
        </div>)}
        {!rows.length && <p className={s.note}>No activity breakdown available.</p>}
      </section>
      <section className={s.panel}>
        <h2 className={s.title}>Strength training</h2>
        <dl className={s.metrics}>
          <div><dt>Sessions</dt><dd>{strength.length}</dd></div>
          <div><dt>Recorded time</dt><dd>{durationLabel(timer(strength).seconds)}</dd></div>
        </dl>
        <p className={s.note}>Repetitions, weight progression and external volume are unavailable without verified performed sets.</p>
      </section>
    </div>
    {rows.length > 0 && <>
      <section className={s.panel}>
        <h2 className={s.title}>Cardiovascular evidence</h2>
        <p className={s.note}>Session average HR recorded for {hr.length} of {rows.length}. Training Web load uses separate methods.</p>
        {[...loads].map(([name, values]) => <p key={name} className={s.row}>{name} · {values.length}/{rows.length}<strong>{Math.round(values.reduce((a, b) => a + b, 0))} pts</strong></p>)}
        {!loads.size && <p className={s.note}>No comparable load measurements.</p>}
      </section>
      <section className={s.panel}>
        <div className={s.between}><h2 className={s.title}>Week of {selected.day}</h2>
          <Link className={s.link + " text-sm"} prefetch={false} data-activity-return="workout-open"
            onNavigate={() => onWeekNavigate?.("workout-open")} href={activityWeekHref("/workouts", parseLocalDate(selected.day))}>Open full week in Workouts</Link>
        </div>
        {max && rest && !!selected.rows.length && <details data-disclosure="workout-sessions">
          <summary>Session details ({selected.rows.length})</summary>
          <Recordings rows={selected.rows} remember={key => onWeekNavigate?.(key)} max={max} rest={rest} prefix="workouts" />
        </details>}
        {!selected.rows.length && <p className={s.note}>Select a recorded week in the chart to inspect individual sessions.</p>}
      </section>
    </>}
  </>;
}
