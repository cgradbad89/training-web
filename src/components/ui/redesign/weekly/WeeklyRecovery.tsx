"use client";

import type { HealthSourceLabel } from "@/lib/ringSet";
import { useState } from "react";
import { shiftDate, type HealthGoalDoc } from "@/lib/ringMath";
import type { HealthMetric } from "@/services/healthMetrics";
import { recordedHealthValue, sleepEvidence } from "@/utils/reporting/healthEvidence";

export interface RecoveryDay {
  date: string;
  sleep?: number;
  goal?: number;
  resting?: number;
  nightlyHrv?: number;
}

// As in Health, the daily document key is the wake date. No nap or sample fallback.
export function appleRecoveryWeek(records: HealthMetric[], monday: string, through: string, goals: HealthGoalDoc[] | null): RecoveryDay[] {
  const end = shiftDate(monday, 6);
  const observed = records.filter(row => row.date <= through);
  return sleepEvidence(observed, { start: monday, end }, goals).map(({ date, value, goal }) => {
    const hr = recordedHealthValue(observed.find(row => row.date === date)?.resting_hr);
    return { date, sleep: value, goal: date <= through ? goal : undefined, resting: hr && hr > 0 ? hr : undefined };
  });
}

const metrics = [
  { key: "sleep", label: "Main sleep", unit: "h", color: "var(--color-recovery)" },
  { key: "nightlyHrv", label: "Nightly HRV", unit: "ms", color: "var(--color-chart-teal)" },
  { key: "resting", label: "Resting HR", unit: "bpm", color: "var(--color-chart-hr)" },
] as const;
const labelDate = (date: string) => new Date(date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });

type Week = { rows: RecoveryDay[]; source: HealthSourceLabel; through: string };

function Trend({ rows, source, through, metric }: Week & { metric: typeof metrics[number] }) {
  const [selected, select] = useState<number | null>(null);
  const { key, label, unit, color } = metric;
  const values = rows.map(row => row.date <= through ? row[key] : undefined);
  const measured = values.filter((v): v is number => v != null);
  if (!measured.length) return (
    <div className="flex flex-wrap justify-between gap-1 py-2 text-sm">
      <h3 className="font-medium">{label}</h3><span className="text-textSecondary">No observations</span>
    </div>
  );
  const goals = rows.map(row => key === "sleep" && row.date <= through ? row.goal : undefined);
  const scale = measured.concat(goals.filter((v): v is number => v != null));
  const low = Math.max(0, Math.floor(Math.min(...scale)) - 1);
  const high = Math.ceil(Math.max(...scale)) + 1;
  const y = (value: number) => 100 * (high - value) / (high - low);
  const format = (value: number) => key === "sleep" ? value.toFixed(1) : String(value);
  function describe(i: number) {
    const value = values[i];
    const goal = goals[i];
    return [labelDate(rows[i].date), source, label, value == null ? "No observation" : format(value) + " " + unit,
      goal == null ? null : "Goal " + goal + " h"].filter(Boolean).join(" · ");
  }
  return (
    <div className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="text-sm font-semibold">{label} <span className="font-normal text-textSecondary">({unit})</span></h3>
        {goals.some(v => v != null) && <span className="text-xs text-textSecondary"><span className="inline-block w-5 align-middle border-t border-dashed" /> Sleep goal</span>}
      </div>
      <div className="relative mt-3 ml-9 h-20 border-y border-border">
        <span className="absolute right-full -top-2 whitespace-nowrap pr-2 text-xs text-textSecondary">{high}</span>
        <span className="absolute right-full -bottom-2 whitespace-nowrap pr-2 text-xs text-textSecondary">{low}</span>
        <svg aria-hidden="true" viewBox="0 0 700 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
          {goals.map((goal, i) => {
            if (goal == null) return null;
            const next = goals[i + 1];
            return <path key={i} d={`M${100*i} ${y(goal)}h100${next == null ? "" : "V" + y(next)}`}
              fill="none" stroke="var(--color-textSecondary)" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />;
          })}
          {values.map((value, i) => {
            const previous = values[i - 1];
            return value == null || previous == null ? null : <line key={i}
              x1={100*i - 50} x2={100*i + 50} y1={y(previous)} y2={y(value)}
              stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>
        <div className="absolute inset-0 grid grid-cols-7">
          {values.map((value, i) => value == null ? <span key={i} aria-hidden="true" className="grid place-items-center text-xs text-textSecondary">
            {rows[i].date <= through ? "–" : ""}
          </span> :
            <button key={i} type="button" aria-label={describe(i)} className="relative rounded hover:bg-surface/40 focus-visible:outline-2 focus-visible:outline-primary"
              onFocus={() => select(i)} onBlur={() => select(null)} onClick={() => select(i)}
              onMouseEnter={() => select(i)} onMouseLeave={() => select(null)}
              onKeyDown={event => { if (event.key === "Escape") select(null); }}>
              <span className="absolute left-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-card"
                style={{ backgroundColor: color, top: y(value) + "%" }} />
            </button>)}
        </div>
        {selected != null && <div role="tooltip" className="pointer-events-none absolute inset-x-0 bottom-full z-10 mb-1 mx-auto w-fit max-w-full rounded-lg border border-border bg-card px-2 py-1 text-xs shadow">
          {describe(selected)}
        </div>}
      </div>
      <div aria-hidden="true" className="ml-9 mt-2 grid grid-cols-7 text-center text-[min(0.75rem,4vw)] tabular-nums text-textSecondary">
        {rows.map(row => <span key={row.date}>{Number(row.date.slice(-2))}</span>)}
      </div>
    </div>
  );
}

export type WeeklyLoad = { running: number | null; other: number | null; measured: number; eligible: number };

export function WeeklyRecovery({ rows, source, through, load }: Week & { load?: WeeklyLoad }) {
  if (rows.length !== 7 || rows[0].date > through) return null;
  const qualified = load && load.measured > 0 && (load.running != null || load.other != null);
  const total = load && qualified ? (load.running ?? 0) + (load.other ?? 0) : 0;
  const observed = rows.some(row => row.date <= through && metrics.some(metric => row[metric.key] != null));
  return <>
    <section aria-label="Recovery" className="min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className="font-semibold tracking-tight">Recovery</h2>
        <p className="text-xs text-textSecondary">{source} · {labelDate(rows[0].date)} – {labelDate(rows[6].date)}</p>
      </div>
      <div className="mt-2 divide-y divide-border">
        {metrics.map(metric => <Trend key={metric.key} {...{ rows, source, through, metric }} />)}
      </div>
      {observed && <p className="mb-2 text-xs text-textSecondary">Each chart has its own scale. Gaps mark missing observations.</p>}
      {observed && <details data-week-comparison className="mt-1 border-t border-border pt-2">
        <summary className="cursor-pointer text-sm font-medium text-primary">Daily comparison<span className="sr-only"> · Daily recovery observations</span></summary>
        {/* Auto layout keeps header words whole (TW-03B-10); a narrow card scrolls the table instead. */}
        <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-xs tabular-nums [overflow-wrap:break-word]">
          <caption className="sr-only">{source} · Daily recovery observations</caption>
          <thead><tr><th scope="col">Date</th>{metrics.map(m => <th scope="col" key={m.key}>{m.label} ({m.unit})</th>)}</tr></thead>
          <tbody>{rows.filter(row => row.date <= through).map(row => <tr key={row.date} className="border-t border-border">
            <th scope="row" className="py-2 font-medium">{labelDate(row.date)}</th>
            <td>{row.sleep?.toFixed(1) ?? "—"}</td><td>{row.nightlyHrv ?? "—"}</td><td>{row.resting ?? "—"}</td>
          </tr>)}</tbody>
        </table>
        </div>
      </details>}
      {!qualified && <p className="mt-2 text-xs text-textSecondary">Garmin Exercise Load unavailable this week</p>}
    </section>
    {load && qualified && <section aria-label="Activity load" className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap justify-between gap-1 font-semibold"><h2>Activity load</h2><span>{total} pts</span></div>
      <p className="mt-1 text-xs text-textSecondary">Garmin Exercise Load · {load.measured < load.eligible && "Partial · "}{load.measured}/{load.eligible} activities measured</p>
      {total > 0 && <div aria-hidden="true" className="my-3 h-2 overflow-hidden rounded-full bg-chart-secondary">
        <div className="h-full bg-chart-primary" style={{ width: (load.running ?? 0) / total * 100 + "%" }} />
      </div>}
      <div className="mt-2 flex flex-wrap justify-between gap-2 text-sm">
        <span>Running · {load.running ?? "—"} pts</span><span>Non-running · {load.other ?? "—"} pts</span>
      </div>
    </section>}
  </>;
}
