"use client";

import { useEffect, useRef, useState } from "react";
import { parseLocalDate } from "@/utils/dates";
import type { Range } from "@/components/activities/activityPresentation";
import type { Selection } from "./personalReport";
import s from "./personal.module.css";

export type ReportProps = { view: Selection; range: Range; change: (next: Selection) => void; };

export function InsightControls({ view, range, change, today, years, race }: ReportProps & {
  today: string; years: number[]; race: boolean;
}) {
  const [draft, setDraft] = useState<Range>();
  const dates = draft ?? range;
  const invalid = !dates.start || !dates.end || dates.start < "1000-01-01" || dates.start > dates.end || dates.end > today;
  const current = Number(today.slice(0, 4));
  const year = view.year ?? current;
  function update(next: Selection) {
    setDraft(undefined);
    change({ ...next, chart: undefined, week: undefined, category: undefined });
  }
  return <div className={s.between} aria-label="Reporting dates" role="group">
    <div className={s.line}>
      {!race && <select aria-label="Reporting period" value={view.mode} onChange={e => update({ mode: e.target.value, dates: range })}>
        <option value="weeks">8 weeks</option>
        {[30, 60, 90, 180].map(n => <option key={n} value={n}>{n} days</option>)}
        <option value="ytd">Year to date</option><option value="year">Year / month</option>
        <option value="all">Available history</option><option value="custom">Custom dates</option>
      </select>}
      {view.mode === "year" && <>
        <select aria-label="Reporting year" value={year} onChange={e => {
          const y = Number(e.target.value);
          update({ ...view, year: y, month: y === current && (view.month ?? 0) > parseLocalDate(today).getMonth() ? undefined : view.month });
        }}>{years.map(y => <option key={y}>{y}</option>)}</select>
        <select aria-label="Reporting month" value={view.month ?? ""} onChange={e => update({ ...view, month: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">All months</option>
          {Array.from({ length: 12 }, (_, i) => <option key={i} value={i} disabled={year === current && i > parseLocalDate(today).getMonth()}>
            {new Date(year, i, 1).toLocaleDateString("en-US", { month: "long" })}
          </option>)}
        </select>
      </>}
      {view.mode === "custom" && <>
        {(["start", "end"] as const).map(key => <input type="date" key={key} aria-label={"Report " + key} min="1000-01-01" max={today}
          value={dates[key]} onChange={e => setDraft({ ...dates, [key]: e.target.value })} />)}
        <button className={s.control} disabled={invalid} onClick={() => update({ ...view, dates })}>Apply</button>
        {invalid && <span role="alert">Choose ordered dates through today.</span>}
      </>}
    </div>
    <p className={s.note}>{range.start} – {range.end} · {range.end === today ? "In progress" : "Historical"}</p>
  </div>;
}

type Observation = {
  day: string;
  value: number | null;
  description: string;
  partial?: boolean;
  tick?: string;
};

// A scrolling plot can stop partway through a date. Lay out whole labels
// only, reserving space for the selected date before the other ticks.
function fitTicks(plot: HTMLElement) {
  const frame = plot.getBoundingClientRect();
  const labels = Array.from(plot.querySelectorAll<HTMLElement>("[data-tick]"));
  const boxes = labels.map(label => label.getBoundingClientRect());
  const selected = labels.findIndex(label => label.parentElement?.getAttribute("aria-pressed") === "true");
  const inside = (b: DOMRect) => b.left >= frame.left - 0.5 && b.right <= frame.right + 0.5;
  const active = boxes[selected];
  let right = -Infinity;
  labels.forEach((label, i) => {
    const b = boxes[i];
    const clear = !active || !inside(active) || b.right + 8 <= active.left || b.left >= active.right + 8;
    const show = inside(b) && (i === selected || (clear && b.left >= right + 8));
    label.style.visibility = show ? "visible" : "hidden";
    if (show) right = b.right;
  });
}

export function InsightBars({ points, index, select, label, band, color, pace, inspect }: {
  points: Observation[];
  index: number;
  select: (i: number) => void;
  label: string;
  band?: [number, number];
  color?: string;
  pace?: (seconds: number) => string;
  inspect?: (i: number) => void;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);
  const data = points.flatMap(p => p.value === null ? [] : [p.value]);
  const low = pace && data.length ? Math.max(0, Math.floor(Math.min(...data) / 15) * 15 - 15) : 0;
  const step = pace ? 30 : 2;
  const top = Math.max(band?.[1] ?? 0, ...data, low) + (pace ? 15 : 0);
  const high = low + step * Math.max(1, Math.ceil((top - low) / step));
  const y = (v: number) => 100 * (pace ? v - low : high - v) / (high - low);
  const ticks = [high, (low + high) / 2, low];
  if (pace) ticks.reverse();

  useEffect(() => {
    const el = plot.current;
    const button = el?.children[index] as HTMLElement | undefined;
    if (!el || !button) return;
    function reveal() {
      if (!el || !button) return;
      const a = el.getBoundingClientRect();
      const b = button.getBoundingClientRect();
      const pad = Math.max(0, ((button.querySelector("[data-tick]")?.clientWidth ?? 0) - b.width) / 2);
      if (b.left - pad < a.left) el.scrollLeft += b.left - pad - a.left;
      else if (b.right + pad > a.right) el.scrollLeft += b.right + pad - a.right;
      fitTicks(el);
    }
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    observer.observe(button);
    return () => observer.disconnect();
  }, [index, points.length, label]);

  return <div data-plot="" className={s.plot} role="group" aria-label={label}>
    {!!data.length && <div className={s.axis}>{ticks.map(v => <span key={v}>{pace ? pace(v) : v}</span>)}</div>}
    <div ref={plot} className={s.bars} onScroll={e => fitTicks(e.currentTarget)}>
      {points.map(({ day, tick, value, description, partial }, i) => {
        const nextValue = points[i + 1]?.value;
        return <button type="button" key={day} aria-label={description} title={description}
          aria-pressed={i === index} tabIndex={i === index ? 0 : -1}
          onPointerEnter={e => {
            if (inspect && e.pointerType === "mouse" && !plot.current?.contains(document.activeElement)) select(i);
          }}
          onPointerDown={e => {
            touch.current = e.pointerType === "touch" && i !== index ? i : null;
            if (inspect) select(i);
          }}
          onFocus={() => { if (inspect && i !== index) select(i); }}
          onClick={e => {
            select(i);
            if (touch.current !== i || !e.detail) inspect?.(i);
            touch.current = null;
          }}
          onKeyDown={e => {
            const next = ({ ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: points.length - 1 } as Record<string, number>)[e.key];
            if (next === undefined) return;
            e.preventDefault();
            if (points[next]) {
              select(next);
              (plot.current?.children[next] as HTMLElement)?.focus();
            }
          }}>
          {band && <b aria-hidden className={s.band} style={{ bottom: (2 + 8 * band[0] / high) + "rem", height: 8 * (band[1] - band[0]) / high + "rem" }} />}
          {value === null ? <em>—</em> : pace ? <>
            {nextValue != null && <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none">
              <line x1="0" x2="100" y1={y(value)} y2={y(nextValue)} stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            </svg>}
            <i className={s.dot} data-partial={partial} style={{ top: (8 * y(value) / 100) + "rem" }} />
          </> : <i data-partial={partial} style={{ height: Math.max(1, 100 - y(value)) + "%", backgroundColor: color }} />}
          <span data-tick="" aria-hidden>{tick ?? parseLocalDate(day).toLocaleDateString("en-US", { month: "numeric", day: "numeric" })}</span>
        </button>;
      })}
    </div>
  </div>;
}
