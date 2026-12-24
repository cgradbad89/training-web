"use client";

import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import type { HealthWorkout } from "@/types/healthWorkout";
import { toLocalIsoDate } from "@/utils/dates";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { formatPaceLabel } from "@/utils/pace";
import { activityPeriods, intervalLabel, recent, type ChartState } from "@/components/activities/activityPresentation";
import { InsightBars, type ReportProps } from "./InsightControls";
import { recordedMiles, reportWeeks, type Selection } from "./personalReport";
import s from "./personal.module.css";

type Chart = NonNullable<Selection["chart"]>;
type Period = ReturnType<typeof activityPeriods>[number];

function paceLabel(pace: number | null) {
  return pace === null ? "—" : formatPaceLabel(pace) + "/mi";
}

export function EnduranceTrend({ rows, range, view, change, weeks, reveal, remember }: ReportProps & {
  rows: HealthWorkout[];
  weeks: ReturnType<typeof reportWeeks>;
  reveal: (row: HealthWorkout) => void;
  remember: (key: string) => void;
}) {
  const chart: Chart = view.chart ?? recent;
  const { interval, secondary: pace, longest, full, offset } = chart;
  const compact = useMediaQuery("(max-width: 365px)");
  const weekly = interval === "weekly";
  const cumulative = interval === "cumulative";
  const metrics = ["Mileage", "Pace", "Longest run"];
  const metric = longest ? 2 : Number(pace);
  const periods = activityPeriods(rows, interval, true, range);
  const byMonday = new Map(weeks.map(w => [w.day, w]));
  function describe(p: Period) {
    const week = weekly ? byMonday.get(p.day) : undefined;
    const measured = week?.rows.filter(r => recordedRunMiles(r) !== null) ?? [];
    const maximum = Math.max(...measured.map(r => r.distanceMiles));
    const peaks = measured.filter(r => r.distanceMiles === maximum);
    const peak = peaks[0];
    const frequency = p.count + (p.count === 1 ? " run" : " runs");
    const dates = p.label + ((week?.partial ?? p.current) ? " · Partial" : "");
    const distance = recordedMiles(p.miles) + (cumulative ? " cumulative" : "");
    const coverage = week ? measured.length + "/" + p.count + " measured" : p.incomplete ? "Incomplete distance" : "";
    const speed = paceLabel(p.pace) + (p.paceCount < p.count ? " (partial)" : "");
    const longestText = peak ? "Longest " + recordedMiles(peak.distanceMiles) + " · " +
      peaks.map(r => toLocalIsoDate(r.startDate)).join(", ") : "Longest unavailable";
    const details = p.count || cumulative ? [frequency, coverage, distance, speed, weekly && longestText].filter(Boolean).join(" · ") : "No runs";
    return {
      ...p, dates, distance, coverage, speed, peaks, frequency,
      value: longest ? peak?.distanceMiles ?? null : pace ? p.pace : p.miles,
      partial: pace ? p.paceCount < p.count : p.incomplete,
      description: dates + " · " + details,
      tick: weekly ? undefined : p.month,
    };
  }
  const points = periods.map(describe);
  const limit = compact && weekly ? 8 : 12;
  const end = full ? points.length : Math.max(Math.min(limit, points.length), points.length - offset);
  const start = full ? 0 : Math.max(0, end - limit);
  const visible = points.slice(start, end);
  const ix = visible.findIndex(p => p.day === chart.selected);
  const index = ix < 0 ? (full ? 0 : visible.length - 1) : ix;
  const active = visible[index];
  if (!active) return null;
  function update(next: Partial<Chart>) {
    change({ ...view, chart: { ...chart, selected: undefined, ...next } });
  }
  function inspect(p: typeof active) {
    const target = longest ? p.peaks[0] : p.target;
    if (target) reveal(target);
  }
  return <div data-part="trend">
    <div className={s.between}>
      <div className={s.segment} role="group" aria-label="Endurance metric">
        {metrics.map((name, i) => <button key={name} aria-pressed={i === metric} onClick={() => {
          const next = i === 2 ? "weekly" : i && cumulative ? "monthly" : interval;
          update({ longest: i === 2, secondary: i === 1, interval: next,
            offset: next === interval ? offset : 0, selected: next === interval ? active.day : undefined });
        }}>{name}</button>)}
      </div>
      {longest ? <span className={s.note}>Weekly · mi</span> :
        <select aria-label={metrics[metric] + " view"} value={interval}
          onChange={e => update({ interval: e.target.value as ChartState["interval"], offset: 0 })}>
          <option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          {!pace && <option value="cumulative">Cumulative</option>}
        </select>}
    </div>
    <div className={s.between + " mt-2"}>
      <span className={s.note} data-window="">{intervalLabel(visible[0].start, visible.at(-1)!.end)} · {pace ? "min/mi · Faster ↑" : "mi"}</span>
      {points.length > limit && <div className={s.segment}>
        <button aria-label="Previous intervals" disabled={!start} onClick={() => update({ offset: Math.min(points.length - limit, offset + limit) })}><ChevronLeft size={16} /></button>
        <button aria-pressed={!full && !offset} onClick={() => update({ full: false, offset: 0 })}>Recent</button>
        <button aria-pressed={full} onClick={() => update({ full: true, offset: 0 })}>Full selection</button>
        <button aria-label="Next intervals" disabled={end === points.length} onClick={() => update({ offset: Math.max(0, offset - limit) })}><ChevronRight size={16} /></button>
      </div>}
    </div>
    <InsightBars label={metrics[metric] + " by period"} points={visible} index={index}
      pace={pace ? formatPaceLabel : undefined} select={i => update({ selected: visible[i].day })} inspect={i => inspect(visible[i])} />
    <div data-readout="" aria-live="polite" aria-atomic="true" className={s.readout}>
      {active.dates} · {active.frequency}
      <p>{active.distance} · {active.speed}{active.coverage && " · " + active.coverage}</p>
      {weekly && <p className={s.note}>Longest {active.peaks.length ? active.peaks.map(r => {
        const key = "peak-" + r.workoutId;
        return <Link key={key} className={s.link + " mr-2"} href={"/runs/" + encodeURIComponent(r.workoutId)}
          prefetch={false} data-activity-return={key} onNavigate={() => remember(key)}>
          {recordedMiles(r.distanceMiles)} · {toLocalIsoDate(r.startDate)}
        </Link>;
      }) : "unavailable"}</p>}
    </div>
    {!visible.some(p => p.value !== null) && <p className={s.note}>No measurements in these periods.</p>}
    <details data-disclosure="periods">
      <summary>Mileage, pace and longest runs by period</summary>
      <p className={s.note}>Use arrows or tap to inspect. Select again to find the {longest ? "longest" : "latest"} run.
        Stripes indicate partial coverage. Dashes mark missing measurements. Pace pairs time with distance.</p>
      <div className={s.table} data-activity-report-scroll="">
        <table><caption className="sr-only">All {weekly ? "weeks" : "months"} in the selection</caption>
          <thead><tr><th>Period</th><th>Runs</th><th>{cumulative ? "Cumulative" : "Distance"}</th><th>Pace</th>{weekly && <th>Longest</th>}</tr></thead>
          <tbody>{points.slice().reverse().map(p => <tr key={p.day}>
            <th scope="row"><button className={s.link} disabled={!p.target} onClick={() => inspect(p)}>{p.dates}</button></th>
            <td>{p.count} {p.coverage}</td><td>{p.distance}</td><td>{p.speed}</td>
            {weekly && <td>{p.peaks.length ? p.peaks.map(r => <button key={r.workoutId} className={s.link} onClick={() => reveal(r)}>
              {recordedMiles(r.distanceMiles)} · {toLocalIsoDate(r.startDate)}
            </button>) : "—"}</td>}
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </div>;
}
