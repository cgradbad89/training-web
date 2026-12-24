"use client";

import { useEffect, useMemo, useState, useRef, useId, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatPace, formatDuration } from "@/utils/pace";
import type { HealthWorkout } from "@/types/healthWorkout";
import { activityPeriods, intervalLabel, recent, type ChartState, type Range } from "./activityPresentation";
import s from "./activities.module.css";

export type TrendOptions = {
  range?: Range;
  state?: ChartState;
  onChange?: (next: ChartState) => void;
  onReveal?: (w: HealthWorkout) => void;
};
type Point = ReturnType<typeof activityPeriods>[number];

function describe(p: Point, runs: boolean, cumulative: boolean) {
  if (!p.count && !cumulative) return "No activities";
  if (!runs)
    return `${p.count} ${p.count === 1 ? "workout" : "workouts"} · ${p.seconds === null ? "Duration unavailable" : formatDuration(p.seconds)}${p.durationCount < p.count ? " (partial)" : ""}`;
  const distance = p.miles === null ? "Distance unavailable" : p.miles.toFixed(1) + " mi";
  const coverage = p.incomplete && p.miles !== null ? " · Incomplete distance coverage" : "";
  const pace = p.pace === null ? "Pace unavailable" : formatPace(p.pace) + " /mi" + (p.paceCount < p.count ? " (partial)" : "");
  if (cumulative)
    return `Cumulative · ${distance}${coverage} · ${p.count ? "Monthly pace · " + pace : "No activities"}`;
  return `${distance}${coverage} · ${pace}`;
}

function scale(data: number[], runs: boolean, secondary: boolean) {
  const pace = runs && secondary;
  const max = data.length ? Math.max(...data) : 0;
  const min = pace && data.length ? Math.min(...data) : 0;
  if (pace) {
    const low = Math.max(1, Math.floor(min / 15) * 15 - 15);
    const high = low + 30 * Math.ceil((max + 15 - low) / 30);
    return { low, high, label: (v: number) => formatPace(v) + "/mi" };
  }
  if (runs) {
    const step = max > 100 ? 50 : max > 10 ? 5 : max > 1 ? 1 : 0.1;
    const high = Math.max(1, Math.ceil(max / (2 * step))) * 2 * step;
    return { low: 0, high, label: (v: number) => Number(v.toFixed(1)) + " mi" };
  }
  if (secondary) return { low: 0, high: 2 * Math.max(1, Math.ceil(max / 2)), label: String };
  const step = max > 7200 ? 1800 : max > 1200 ? 600 : 60;
  return { low: 0, high: 2 * step * Math.max(1, Math.ceil(max / (2 * step))), label: formatDuration };
}

function narrow() {
  return typeof window.matchMedia === "function" && window.matchMedia("(max-width: 365px)").matches;
}
function subscribe(refresh: () => void) {
  window.addEventListener("resize", refresh);
  return () => window.removeEventListener("resize", refresh);
}

export function ActivityTrends({
  rows,
  runs = false,
  range,
  state,
  onChange,
  onReveal,
}: TrendOptions & { rows: HealthWorkout[]; runs?: boolean }) {
  const [local, setLocal] = useState(recent);
  const current = state ?? local;
  const { interval, secondary, full, offset, selected } = current;
  const title = useId();
  const plot = useRef<HTMLDivElement>(null);
  const periods = useMemo(() => activityPeriods(rows, interval, runs, range), [rows, interval, runs, range]);
  const compact = useSyncExternalStore(subscribe, narrow, () => false);
  const touch = useRef<string | null>(null);
  // Keep the selected tick in view without scrolling the page on return.
  useEffect(() => {
    const node = plot.current;
    const point = node?.querySelector<HTMLElement>("[aria-current]");
    if (!node || !point) return;
    const a = node.getBoundingClientRect();
    const b = point.getBoundingClientRect();
    if (b.left < a.left) node.scrollLeft += b.left - a.left;
    if (b.right > a.right) node.scrollLeft += b.right - a.right;
  }, [selected, full, offset, interval, secondary, compact, periods]);
  if (!periods.length) return null;
  const limit = compact && interval === "weekly" ? 8 : 12;
  const end = full ? periods.length : Math.max(Math.min(limit, periods.length), periods.length - offset);
  const start = full ? 0 : Math.max(0, end - limit);
  const visible = periods.slice(start, end);
  const active = visible.find((p) => p.day === selected) ?? (full ? visible[0] : visible[visible.length - 1]);
  const pace = runs && secondary;
  const cumulative = interval === "cumulative";
  const value = (p: Point) =>
    runs ? (pace ? p.pace : p.miles) : secondary ? p.count : p.seconds;
  const data = visible.map(value).filter((x) => x !== null);
  const { low, high, label } = scale(data, runs, secondary);
  const ticks = [high, (low + high) / 2, low];
  if (pace) ticks.reverse();
  const elapsed = visible.filter((p) => !p.future);
  const last = elapsed.at(-1) ?? visible.at(-1)!;
  const dates = intervalLabel(visible[0].start, last.end);
  const extra = visible.some((p) => p.futureDays.length);
  const periodText = (p: Point) => {
    const status = p.future ? " · Future" : p.current ? " · Partial " + (interval === "weekly" ? "week" : "month") + " and day" : "";
    const future = p.futureDays.length ? " · Includes future records on " + intervalLabel(p.futureDays[0], p.futureDays.at(-1)!) : "";
    return p.label + status + future + " · " + describe(p, runs, cumulative);
  };
  const metrics = runs ? ["Mileage", "Pace"] : ["Duration", "Frequency"];
  function update(next: Partial<ChartState>) {
    (onChange ?? setLocal)({ ...current, selected: undefined, ...next });
    if (!next.selected && plot.current && (next.full !== undefined || next.offset !== undefined)) {
      plot.current.scrollLeft = 0;
    }
  }
  return (
    <section aria-labelledby={title} data-part="trend" className={s.panel}>
      <div className={s.space}>
        <h2 id={title} className="sr-only">
          {runs ? "Mileage and pace trend" : "Duration and frequency"}
        </h2>
        <div className={s.segment}>
          {metrics.map((m, i) => (
            <button
              key={m}
              type="button"
              aria-pressed={secondary === !!i}
              onClick={() =>
                update({ secondary: !!i, interval: i && interval === "cumulative" ? "monthly" : interval })
              }
            >
              {m}
            </button>
          ))}
        </div>
        <select
          aria-label={metrics[Number(secondary)] + " view"}
          value={interval}
          onChange={(e) => update({ interval: e.target.value as ChartState["interval"], offset: 0 })}
        >
          <option value="weekly">Weekly</option>
          <option value="monthly">Monthly</option>
          {runs && !pace && <option value="cumulative">Cumulative</option>}
        </select>
      </div>
      <div className={s.space}>
        <span data-window="" aria-label="Chart window">
          {elapsed.length ? dates : "Future only · " + dates}
          {extra && elapsed.length > 0 && " · Includes future records"}
        </span>
        {periods.length > limit && (
          <div className={s.segment}>
            <button
              aria-label="Previous intervals"
              disabled={!start}
              onClick={() => update({ offset: Math.min(periods.length - limit, offset + limit) })}
            >
              <ChevronLeft size={16} />
            </button>
            <button aria-pressed={!full && !offset} onClick={() => update({ full: false, offset: 0, selected: periods.at(-1)?.day })}>
              Recent
            </button>
            <button aria-pressed={full} onClick={() => update({ full: true, offset: 0 })}>
              Full selection
            </button>
            <button
              aria-label="Next intervals"
              disabled={end === periods.length}
              onClick={() => update({ offset: Math.max(0, offset - limit) })}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>
      <div className={s.space}>
        <strong data-readout="" aria-live="polite" aria-atomic="true">
          {periodText(active)}
        </strong>
        {(!data.length || pace || (!runs && secondary)) && (
          <span>{!data.length ? "No measurements" : pace ? "Faster ↑" : "Workouts"}</span>
        )}
      </div>
      <div className={s.chart}>
        {data.length > 0 && (
          <div aria-hidden="true" className={s.axis}>
            {ticks.map((n) => <span key={n}>{label(n)}</span>)}
          </div>
        )}
        <div
          className={s.plot}
          data-full={full}
          ref={plot}
          role="group"
          aria-label={`Intervals. ${dates}${last.future ? " (future only)" : ""}. Use left and right arrows, Home or End. Select to find activities.`}
        >
          {visible.map((p, i) => {
            const n = value(p);
            const height = n === null ? 0 : (100 * (pace ? high - n : n - low)) / (high - low);
            const missing = runs ? (pace ? p.paceCount < p.count : p.incomplete) : !secondary && p.durationCount < p.count;
            const choose = () => {
              if (selected !== p.day) update({ selected: p.day });
            };
            return (
              <button
                key={p.day}
                type="button"
                aria-label={periodText(p) + (interval === "weekly" ? " · Week of " + p.day : "")}
                onPointerDown={(event) => {
                  touch.current = event.pointerType === "touch" && p !== active ? p.day : null;
                  choose();
                }}
                aria-current={p === active ? "date" : undefined}
                aria-disabled={!p.target || !onReveal}
                tabIndex={active === p ? 0 : -1}
                onFocus={choose}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse" && !plot.current?.contains(document.activeElement)) choose();
                }}
                onClick={(e) => {
                  choose();
                  if (touch.current !== p.day || !e.detail) {
                    if (p.target) onReveal?.(p.target);
                  }
                  touch.current = null;
                }}
                onKeyDown={(e) => {
                  const next = (
                    { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: visible.length - 1 } as Record<
                      string,
                      number
                    >
                  )[e.key];
                  if (next === undefined) return;
                  e.preventDefault();
                  (plot.current?.children[next] as HTMLElement | undefined)?.focus();
                }}
              >
                <span className={s.track}>
                  {n === null ? (
                    p.count ? "—" : "·"
                  ) : pace ? (
                    <i className={s.dot} data-incomplete={missing} style={{ bottom: height + "%" }} />
                  ) : (
                    <i data-incomplete={missing} style={{ height: height + "%" }} />
                  )}
                </span>
                <span className={s.tick}>
                  {full || visible.length <= 5 || i === visible.length - 1 || (i % 3 === 0 && i < visible.length - 2)
                    ? <>{p.month}{interval === "weekly" && <span>{Number(p.start.slice(-2))}</span>}</>
                    : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <details data-save="periods">
        <summary>{runs ? "Mileage and pace by period" : "Duration and frequency by period"}</summary>
        <p>
          {runs ? "Pace uses runs with both time and distance. " : ""}
          A dash means unavailable, a dot means no activities. Stripes indicate partial coverage.
          Use arrow keys or tap to inspect. Select again to find the latest activity.
        </p>
        <ul className="max-h-60 overflow-auto divide-y divide-border" aria-label="Recorded periods">
          {periods.map((p) => (
            <li key={p.day}>
              <button
                type="button"
                disabled={!onReveal || !p.target}
                onClick={() => p.target && onReveal?.(p.target)}
                className="w-full py-2 text-left"
              >
                {periodText(p)}
              </button>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
