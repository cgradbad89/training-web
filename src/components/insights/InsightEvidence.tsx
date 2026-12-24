"use client";

import Link from "next/link";

import type { HealthWorkout } from "@/types/healthWorkout";
import { localDateCutoff, parseLocalDate, toLocalIsoDate, weekStart } from "@/utils/dates";
import { formatDuration, formatPaceLabel } from "@/utils/pace";
import { observedRunningStats } from "@/utils/reporting/annualActivity";
import { activityWeekHref } from "@/utils/reporting/activityWeek";
import { inRange, intervalLabel, workoutTitle } from "@/components/activities/activityPresentation";
import { EnduranceTrend } from "./EnduranceTrend";
import { buildWeeklyLoadModel, classifyWeekLoad, filterWorkoutsByLoadFilter, LOAD_BAND_BELOW_MAX, LOAD_BAND_TYPICAL_MAX, WEEKLY_LOAD_MEDIAN_MONTHS } from "@/utils/weeklyLoad";
import { InsightBars, type ReportProps } from "./InsightControls";
import { loadObservation, recordedMiles, reportWeeks, weekIsPartial, zoneTime } from "./personalReport";
import s from "./personal.module.css";

type Evidence = ReportProps & {
  rows: HealthWorkout[]; remember: (key: string) => void; max: number; rest: number;
};

/** `nested` lists sit inside another scrolling list (TW-03B-10). They do not
 *  scroll themselves, so the outer list is the one panel whose position is
 *  remembered and restored around detail navigation. */
export function Recordings({ rows, remember, max, rest, prefix, nested = false }: Pick<Evidence, "rows" | "remember" | "max" | "rest"> & { prefix: string; nested?: boolean }) {
  return <div className={nested ? undefined : s.list} data-activity-report-scroll={nested ? undefined : ""}>
    {rows.map((w, i) => {
      const key = prefix + "-" + w.workoutId;
      const day = toLocalIsoDate(w.startDate);
      const load = loadObservation(w, max, rest);
      const pace = observedRunningStats(w.isRunLike ? [w] : []).pace;
      return <div key={w.workoutId ?? i} className={s.row} data-row="">
        <div>
          {w.isRunLike ? <Link className={s.link} href={"/runs/" + encodeURIComponent(w.workoutId)} prefetch={false}
            data-activity-return={key} onNavigate={() => remember(key)}>{day} · {w.distanceMiles > 0 ? recordedMiles(w.distanceMiles) : "Run"}</Link> :
            <strong>{day} · {workoutTitle(w)}</strong>}
          <p className={s.note}>{w.startDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
            {" · "}{Number.isFinite(w.durationSeconds) && w.durationSeconds >= 0 ? formatDuration(w.durationSeconds) : "Timer unavailable"}
            {pace ? " · " + formatPaceLabel(pace) + "/mi" : ""}{w.avgHeartRate && w.avgHeartRate > 0 ? " · " + w.avgHeartRate + " bpm" : ""}</p>
        </div>
        <span className={s.note}>{load ? (load.method ?? "Unknown method") + " · " + Math.round(load.value) + " pts" : "Load unavailable"}</span>
      </div>;
    })}
  </div>;
}

export function Endurance({ rows, range, view, change, remember, max, rest }: Evidence) {
  const runs = rows.filter(r => inRange(r, range));
  const stats = observedRunningStats(runs);
  const weeks = reportWeeks(range, runs);
  const start = localDateCutoff(27, parseLocalDate(range.end));
  const trailing = rows.filter(r => inRange(r, { start, end: range.end }));
  const recentStats = observedRunningStats(trailing);
  const hr = runs.filter(r => r.avgHeartRate && r.avgHeartRate > 0);
  const paired = runs.filter(r => r.distanceMiles > 0 && r.durationSeconds > 0);
  const best = Math.min(...paired.map(r => r.durationSeconds / r.distanceMiles));
  const latest = paired[0];
  return <section aria-labelledby="endurance" className={s.panel}>
    <h2 id="endurance" className={s.title}>Endurance preparation</h2>
    <div className={s.period}>
      <h3 className={s.note}>Trailing 28 days · {intervalLabel(start, range.end)}</h3>
      <strong>{recordedMiles(recentStats.miles)} · {recentStats.count} runs · {recentStats.distanceCount} measured</strong>
    </div>
    <h3 className="text-sm font-semibold">Selected {view.month === undefined ? "year" : "month"} · {intervalLabel(range.start, range.end)}</h3>
    <dl className={s.metrics}>
      <div><dt>Volume</dt><dd>{recordedMiles(stats.miles)}</dd></div>
      <div><dt>Runs · {stats.distanceCount} measured</dt><dd>{stats.count}</dd></div>
      <div><dt>Longest run</dt><dd>{recordedMiles(stats.longestMiles)}</dd></div>
      <div><dt>Active weeks</dt><dd>{weeks.filter(w => w.rows.length).length} / {weeks.length}</dd></div>
      <div><dt>Weighted pace</dt><dd>{stats.pace ? formatPaceLabel(stats.pace) + "/mi" : "—"}</dd></div>
      <div><dt>Timer time</dt><dd>{stats.duration.count ? formatDuration(stats.duration.seconds) : "—"}</dd></div>
    </dl>
    {!runs.length ? <p>No runs recorded in this interval.</p> : <>
      <p className={s.note + " mb-3"}>Pace {stats.paceCount}/{stats.count} · HR {hr.length}/{stats.count} · Monday weeks include partial edges.</p>
      <EnduranceTrend {...{ view, range, change, weeks, remember }} rows={runs} reveal={row => {
        const target = Array.from(document.querySelectorAll<HTMLElement>("[data-activity-return]")).find(n => n.dataset.activityReturn === "endurance-" + row.workoutId);
        const week = target?.closest("details");
        const list = week?.parentElement?.closest("details");
        if (week && list && target) {
          list.open = true;
          week.open = true;
          target.focus();
          target.scrollIntoView({ block: "nearest" });
        }
      }} />
      <details data-disclosure="weekly-runs">
        <summary>Weekly frequency, longest runs and recordings</summary>
        {latest && <p className={s.note}>Fastest {formatPaceLabel(best)}/mi · Latest {formatPaceLabel(latest.durationSeconds / latest.distanceMiles)}/mi on {toLocalIsoDate(latest.startDate)}. Distances and conditions vary.</p>}
        <div className={s.list} data-activity-report-scroll="">
          {weeks.slice().reverse().map(w => {
            const peak = observedRunningStats(w.rows).longestMiles;
            return <details key={w.day} data-disclosure={"run-" + w.day}>
              <summary>{w.start} – {w.end}{w.partial ? " · Partial" : ""} · {w.rows.length} runs · Longest {recordedMiles(peak)}</summary>
              <Recordings rows={w.rows} remember={remember} max={max} rest={rest} prefix="endurance" nested />
            </details>;
          })}
        </div>
      </details></>}
  </section>;
}

const bands = { below: "Below typical", typical: "Typical", above: "Above typical", wellAbove: "Well above typical" };

export function WeeklyEvidence({ rows, range, view, change, remember, max, rest }: Evidence) {
  const scope = view.scope ?? "all";
  const scoped = filterWorkoutsByLoadFilter(rows.filter(w => toLocalIsoDate(w.startDate) <= range.end), scope);
  const intervals = scoped.filter(r => inRange(r, range));
  const time = zoneTime(intervals, max, rest);
  const observations = scoped.map(w => ({ w, load: loadObservation(w, max, rest) }));
  const methods = Array.from(new Set(observations.map(o => o.load?.method).filter((m): m is string => !!m)));
  const method = methods.find(m => m === view.method) ?? methods.find(m => m === "Average HR · stored") ?? methods[0];
  const records = observations.filter(o => method && o.load?.method === method).map(o => o.w);
  const { weeks, medianWeekly } = buildWeeklyLoadModel(records, max, rest, parseLocalDate(range.end));
  // The model returns zero both for an empty reference and a zero median.
  // Describe its population without changing its totals or thresholds.
  const floor = parseLocalDate(range.end);
  floor.setMonth(floor.getMonth() - WEEKLY_LOAD_MEDIAN_MONTHS);
  const firstMonday = toLocalIsoDate(weekStart(floor));
  const referenceWeeks = new Set(records.map(w => toLocalIsoDate(weekStart(w.startDate)))
    .filter(day => day >= firstMonday && day < weeks[weeks.length - 1].weekStart)).size;
  const points = weeks.map(w => {
    const value = w.activities.length ? w.total : null;
    return { day: w.weekStart, value, description: w.weekStart + " · " + (value === null ? "No measurement" : Math.round(value) + " points") };
  });
  const ix = points.findIndex(p => p.day === view.week);
  const i = ix < 0 ? points.length - 1 : ix;
  const selected = points[i];
  const end = localDateCutoff(-6, parseLocalDate(selected.day));
  const weekRows = scoped.filter(w => inRange(w, { start: selected.day, end }));
  const measured = weeks[i].activities.length;
  const missing = observations.filter(o => !o.load && inRange(o.w, { start: selected.day, end })).length;
  const other = weekRows.length - measured - missing;
  const partial = weekIsPartial(end, range.end);
  const band: [number, number] | undefined = medianWeekly > 0 ? [medianWeekly * LOAD_BAND_BELOW_MAX, medianWeekly * LOAD_BAND_TYPICAL_MAX] : undefined;
  const select = (n: number) => change({ ...view, week: points[n].day });

  const classification = band && selected.value !== null ? bands[classifyWeekLoad(selected.value, medianWeekly)] : null;
  return <><section aria-labelledby="weekly-load" className={s.panel}>
    <div className={s.between}>
      <h2 className={s.title} id="weekly-load">Weekly training load</h2>
      <div className={s.line}>
        <select aria-label="Load activities" value={scope} onChange={e => change({ ...view, scope: e.target.value as typeof scope })}>
          <option value="all">All activities</option><option value="runs">Runs</option><option value="workouts">Workouts</option>
        </select>
        {methods.length > 0 && <select aria-label="Training Web method" value={method} onChange={e => change({ ...view, method: e.target.value })}>
          {methods.map(m => <option key={m}>{m}</option>)}</select>}
      </div>
    </div>
    <p className={s.note}>Training Web · 16 weeks through {range.end} · Points</p>
    {!method && <p>No supported load method available.</p>}
    <InsightBars points={points} index={i} select={select} label="Weekly Training Web points" band={band} />
    <div className={s.weekNav}>
      <button className={s.control} disabled={!i} onClick={() => select(i - 1)} aria-label="Previous load week">←</button>
      <strong aria-live="polite">{intervalLabel(selected.day, end > range.end ? range.end : end)}{partial ? " · Partial week" : ""}</strong>
      <button className={s.control} disabled={i === points.length - 1} onClick={() => select(i + 1)} aria-label="Next load week">→</button>
    </div>
    <div className={s.period} aria-live="polite">
      <strong>{selected.value === null ? "No observed points" : Math.round(selected.value) + " pts"}
        {classification && " · " + classification + (measured < weekRows.length || partial ? " for recorded contributions" : "")}</strong>
      <p className={s.note}>{method ?? "Unsupported method"} · {measured} of {weekRows.length} recordings contributed.</p>
      {measured < weekRows.length && <p className="text-sm font-medium">Limited coverage · {missing} missing load · {other} other or unknown method</p>}
      <p className={s.note}>{band ? "Typical " + band.map(Math.round).join("–") + " pts" : "Typical range unavailable"} · Prior six months with this method</p>
    </div>
    <details data-disclosure="loads"><summary>Weekly values and baseline</summary>
      <p className={s.note}>Shading marks 75–115% of the median ({referenceWeeks ? medianWeekly.toFixed(1) + " pts across " + referenceWeeks + (referenceWeeks === 1 ? " week" : " weeks") : "no reference weeks"}).
        Only completed weeks with observations for this method and scope count, excluding the last plotted week. Dashes mean missing measurements.</p>
      {points.map((p, n) => <button key={p.day} className={s.control} aria-pressed={i === n} onClick={() => select(n)}>{p.description}</button>)}
    </details>
    <details data-disclosure="load-sessions">
      <summary>All recordings in the selected week ({weekRows.length})</summary>
      {weekRows.length ? <Recordings rows={weekRows} max={max} rest={rest} remember={remember} prefix="load" /> : <p className={s.note}>No recordings available.</p>}
      {weekRows.some(w => !w.isRunLike) && <Link className={s.link + " text-sm"} prefetch={false} data-activity-return="load-workouts"
        onNavigate={() => remember("load-workouts")} href={activityWeekHref("/workouts", parseLocalDate(selected.day))}>Open week in Workouts</Link>}
    </details>
  </section>
    <section className={s.panel}>
      <h2 className={s.title}>Time in HR zones</h2>
      <p className={s.note}>Training Web · {scope === "all" ? "All activities" : scope} · {range.start} – {range.end} · {time.covered} of {intervals.length} recordings match current HR reserve settings.</p>
      {time.covered > 0 ? <>
        <p className="mt-1 text-sm">{formatDuration(time.total)} measured · {max} max / {rest} resting bpm</p>
        <dl className={s.metrics}>{time.seconds.map((v, i) => <div key={i}><dt>Zone {i + 1}</dt><dd>{formatDuration(v)}</dd></div>)}</dl>
      </> : <p className={s.note}>No matching saved zone times. Average HR cannot supply duration.</p>}
    </section></>;
}
