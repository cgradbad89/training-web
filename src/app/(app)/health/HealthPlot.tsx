import { useState } from "react";
import type { HealthGoalDoc } from "@/lib/ringMath";
import { change, duration, measurements, series, stats, type Field, type Ledger, type Series, type WeightUnit } from "./analysis";
import styles from "./health.module.css";

function number(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function format(field: Field, value?: number, weightUnit: WeightUnit = "lb") {
  if (value === undefined) return "—";
  if (field === "sleep_total_hours") return duration(value);
  return number(value) + " " + (field === "weight_lbs" ? weightUnit : measurements[field][1]);
}

function Plot({ points, selected, select, field, unit }: {
  points: Series; selected: number; select: (i: number) => void; field: Field; unit: WeightUnit;
}) {
  const [label, units, , tone] = measurements[field];
  const values = points.flatMap(p => [p.value, p.goal].filter((v): v is number => v !== undefined));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max(0.1, (max - min) * 0.12);
  const low = Math.max(0, Math.floor(min - pad));
  const high = Math.ceil(max + pad);
  const x = (i: number) => (i + 0.5) * 1000 / points.length;
  const y = (value: number) => 96 - 92 * (value - low) / (high - low);
  const color = "var(--color-chart-" + tone + ")";
  const current = points[selected];
  const value = format(field, current.value, unit);
  const goal = current.goal;
  const inspect = (element: HTMLElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    select(Math.floor((clientX - rect.left) / rect.width * points.length));
  };
  const path = points.map(({ value }, i) => value === undefined ? "" :
    (points[i - 1]?.value === undefined ? "M" : "L") + x(i) + " " + y(value)).join("");
  const target = points.map(({ goal }, i) => goal === undefined ? "" :
    (i ? "V" : "M0 ") + y(goal) + "H" + (i + 1) * 1000 / points.length).join("");
  return <div className={styles.plot}>
    <div className={styles.row}>
      <strong>{label} · {field === "weight_lbs" ? unit : units}</strong>
      <span>{value}{goal !== undefined && " · Goal " + duration(goal)}</span>
    </div>
    <div className={styles.axes}>
      <div className={styles.scale}>{[high, (high + low) / 2, low].map(n => <span key={n}>{number(n)}</span>)}</div>
      <div className={styles.canvas} role="slider" tabIndex={0} aria-label={label + " by date"}
        aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={selected + 1}
        aria-valuetext={current.date + " · " + (current.value === undefined ? "Unavailable" : value)}
        onKeyDown={event => {
          const next: Record<string, number> = { ArrowLeft: selected - 1, ArrowDown: selected - 1,
            ArrowRight: selected + 1, ArrowUp: selected + 1, Home: 0, End: points.length - 1 };
          if (Object.hasOwn(next, event.key)) { event.preventDefault(); select(next[event.key]); }
        }}
        onPointerMove={e => { if (e.pointerType === "mouse") inspect(e.currentTarget, e.clientX); }}
        onClick={e => inspect(e.currentTarget, e.clientX)}>
        <svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">
          {[4, 50, 96].map(n => <path key={n} d={"M0 " + n + "h1000"} stroke="var(--color-border)" />)}
          {target && <path d={target} fill="none" stroke="currentColor" opacity=".65" strokeDasharray="4 4" />}
          <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
          <path d={"M" + x(selected) + " 0v100"} stroke="currentColor" opacity=".5" />
        </svg>
        {points.map(({ value }, i) => value !== undefined && (points.length <= 90 || i === selected ||
          (points[i-1]?.value === undefined && points[i+1]?.value === undefined)) &&
          <i key={i} style={{ left: x(i) / 10 + "%", top: y(value) + "%", background: color }} data-selected={i === selected} />)}
      </div>
      <div className={styles.ticks}>{[0, ...(points.length > 2 ? [Math.floor(points.length / 2)] : []), points.length - 1]
        .map(i => <span key={i}>{points[i].date.slice(5).replace("-", "/")}</span>)}</div>
    </div>
  </div>;
}

export function HealthPlot({ dates, fields, records, goals, today, onInspect, unit = "lb", detailed = false, retained = false }: {
  dates: string[]; fields: Field[]; records: Ledger; goals: HealthGoalDoc[] | null;
  today: string; onInspect?: (date: string) => void; unit?: WeightUnit; detailed?: boolean; retained?: boolean;
}) {
  const [date, setDate] = useState("");
  const [expanded, setExpanded] = useState(false);
  const selected = dates.includes(date) ? dates.indexOf(date) : dates.length - 1;
  const select = (i: number) => setDate(dates[Math.max(0, Math.min(dates.length - 1, i))]);
  const rows = fields.map(field => {
    const points = series(records, dates, field, goals, unit);
    return { field, points, ...stats(points) };
  });
  const visible = rows.filter(row => row.count);
  if (!visible.length) return <p>No recorded measurements in this selection.</p>;
  const hasGoals = visible.some(row => row.points[0].goal !== undefined);
  return <>
    {detailed && visible.map(({ field, points, latest, low, high, count, average }) =>
      <div key={field}>
        <dl className={styles.stats}>
          <div><dt>Latest · {latest?.date}</dt><dd>{format(field, latest?.value, unit)}</dd></div>
          <div><dt>Average · {count}/{dates.length}</dt><dd>{format(field, average, unit)}</dd></div>
          <div><dt>Low</dt><dd>{format(field, low, unit)}</dd></div>
          <div><dt>High</dt><dd>{format(field, high, unit)}</dd></div>
        </dl>
        <p>{retained ? "Comparison paused until refresh succeeds." : change(records, points, field, today) ?? "No comparable complete daily periods."}</p>
      </div>)}
    <div className={styles.row}>
      <div className={styles.controls}>
        <button type="button" aria-label="Previous observation date" disabled={!selected} onClick={() => select(selected-1)}>←</button>
        <strong aria-live="polite">{dates[selected]}</strong>
        <button type="button" aria-label="Next observation date" disabled={selected === dates.length-1} onClick={() => select(selected+1)}>→</button>
      </div>
      {onInspect && <button type="button" onClick={() => onInspect(dates[selected])}>Inspect wake date</button>}
    </div>
    {dates.length > 1 && visible.map(row => <Plot key={row.field} {...row} selected={selected} select={select} unit={unit} />)}
    {dates.length > 1 && <p>Gaps indicate missing observations.{hasGoals && " Dashed line marks the sleep goal by wake date."}</p>}
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Measurement table · {dates.length} {dates.length === 1 ? "date" : "dates"}</summary>
      {expanded && <div className={styles.scroll} tabIndex={0} role="region" aria-label="Dated measurements">
        <table><thead><tr><th>Date</th>{rows.map(row => <th key={row.field}>{measurements[row.field][0]}</th>)}{hasGoals && <th>Sleep goal</th>}</tr></thead>
          <tbody>{dates.map((d, i) => <tr key={d}><th scope="row">{d}</th>
            {rows.map(row => <td key={row.field}>{format(row.field, row.points[i].value, unit)}</td>)}
            {hasGoals && <td>{format("sleep_total_hours", rows.find(row => row.field === "sleep_total_hours")?.points[i].goal)}</td>}
          </tr>)}</tbody></table>
      </div>}
    </details>
  </>;
}
