"use client";
import { useAppData } from "@/contexts/AppDataContext";
import { settledGarminIdentity } from "@/utils/garminWorkout";
import { resolveDetailTrainingLoad } from "@/components/detail/detailHelpers";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { addWeeks, weekStart, toLocalIsoDate } from "@/utils/dates";
import { activityWeekHref } from "@/utils/reporting/activityWeek";
import type { HealthWorkout } from "@/types/healthWorkout";
import { workoutPublicationBasis } from "@/utils/workoutAnalysisRevision";
import { annual, intervalLabel, reviewScope, type Period, type Range } from "./activityPresentation";
import s from "./activities.module.css";

export function PeriodControls({
  kind,
  week,
  period,
  range,
  onChange,
  children,
}: {
  kind: "/runs" | "/workouts";
  week: Date | null;
  period: Period;
  range: Range;
  onChange: (p: Period) => void;
  children: ReactNode;
}) {
  const today = new Date();
  const localDay = toLocalIsoDate(today);
  const [draft, setDraft] = useState<Range | null>(null);
  const custom = draft ?? range;
  const invalid = !custom.start || !custom.end || custom.start > custom.end;
  const hasToday = range.start <= localDay && localDay <= range.end;
  // Label only: a year or month selection still runs to its calendar end.
  const labelEnd = period.mode === "year" && hasToday ? localDay : range.end;
  return (
    <div className={s.period}>
      <div className={s.line}>
        {(week || period.mode === "year") && children}
        {week ? (
          [-1, 1].map((n) => (
            <Link key={n} prefetch={false} href={activityWeekHref(kind, addWeeks(week, n))}>
              {n < 0 ? "Previous week" : "Next week"}
            </Link>
          ))
        ) : (
          <select
            aria-label="Period"
            value={period.mode}
            onChange={(e) => {
              const mode = e.target.value;
              setDraft(null);
              onChange(mode === "custom" ? { ...range, mode } : { ...annual, mode });
            }}
          >
            <option value="year">Year / month</option>
            {[30, 60, 90].map((n) => (
              <option key={n} value={n}>
                {n} days
              </option>
            ))}
            <option value="all">All history</option>
            <option value="custom">Custom</option>
          </select>
        )}
        <Link className={period.mode === "year" && !week ? s.thisWeek : undefined} prefetch={false} href={activityWeekHref(kind, weekStart(today))}>
          This week
        </Link>
        <button
          type="button"
          className={s.jump}
          onClick={() => {
            const target = document.getElementById("activity-history");
            target?.focus({ preventScroll: true });
            target?.scrollIntoView?.({ block: "start" });
          }}
        >
          History ↓
        </button>
      </div>
      {!week && period.mode === "custom" && (
        <form
          className={s.line}
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) onChange({ ...custom, mode: "custom" });
          }}
        >
          {(["start", "end"] as const).map((key) => (
            <input
              key={key}
              aria-label={"Custom " + key}
              required
              type="date"
              min="1000-01-01"
              max="9999-12-31"
              value={custom[key]}
              onChange={(e) => setDraft({ ...custom, [key]: e.target.value })}
            />
          ))}
          <button disabled={invalid}>Apply</button>
          {invalid && <span role="alert">Enter a valid start and end in order.</span>}
        </form>
      )}
      {!week && (
        <p className="mt-1 text-xs text-textSecondary">
          Selected · {intervalLabel(range.start, labelEnd)}
          {hasToday ? " · Today partial" : range.start > localDay ? " · Future" : ""}
        </p>
      )}
    </div>
  );
}
export function Filters({ active, children }: { active: string[]; children: ReactNode }) {
  const applied = active.filter(Boolean);
  return (
    <details data-save="filters" className={s.filters}>
      <summary data-active={applied.length > 0}>
        Filters · {applied.length || "All"}{" "}
        {applied.length > 0 && <span className="font-normal text-textSecondary">{applied.join(" · ")}</span>}
      </summary>
      <div className={s.line}>{children}</div>
    </details>
  );
}
export function Summary({ items, children }: { items: { label: string; value: string }[]; children?: ReactNode }) {
  return (
    <>
      <dl className={s.metrics}>
        {items.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </>
  );
}
export function ReviewSummary({
  pairs, mirrors = [], loaded, shown,
}: {
  pairs: { otfWorkoutId: string; manualWorkoutId: string }[];
  mirrors?: HealthWorkout[][];
  loaded: HealthWorkout[];
  shown: HealthWorkout[];
}) {
  const { here, split, elsewhere, uncertain } = reviewScope([
    ...pairs.map((p) => [p.otfWorkoutId, p.manualWorkoutId]),
    ...mirrors.map((set) => set.map((w) => w.workoutId)),
  ], loaded, shown);
  const count = (n: number) => `${n} possible duplicate${n === 1 ? "" : "s"}`;
  return (
    <summary>
      <span className="sr-only">Review · </span>{[
        here && count(here) + " in results · Provisional totals",
        split && count(split) + " · One recording shown per group",
        elsewhere && count(elsewhere) + " elsewhere in your history",
        uncertain && count(uncertain) + " across loaded history · Membership in these results is unclear",
      ].filter(Boolean).join(" · ")}
    </summary>
  );
}

export const runColumns = ["Duration", "Avg HR"];
export const workoutColumns = ["Calories", "Avg HR", "TW load"];

export function RowMetric({
  value, onChange, runs = false, columns, setColumns,
}: {
  value: string;
  onChange: (v: string) => void;
  runs?: boolean;
  columns: string[];
  setColumns: (columns: string[]) => void;
}) {
  const choices = runs
    ? ["Duration", "Avg HR", "Cadence", "Efficiency", "TW load"]
    : ["Calories", "Avg HR", "TW load", "Recorded type"];
  return (
    <div tabIndex={-1} id="activity-history" className={s.line}>
      <strong>Activity history</strong>
      <label className={s.display}>
        Display
        <select aria-label="Secondary measurement" value={value} onChange={(e) => onChange(e.target.value)}>
          {choices.map((v) => <option key={v}>{v}</option>)}
        </select>
      </label>
      <details className={s.chooser} data-save="columns">
        <summary>Columns · {columns.join(" · ") || "Primary only"}</summary>
        <fieldset className={s.line}>
          <legend className="sr-only">Supporting measurements</legend>
          {choices.map((v) => (
            <label key={v}>
              <input
                type="checkbox"
                value={v}
                checked={columns.includes(v)}
                onChange={() => setColumns(choices.filter((m) => m === v ? !columns.includes(m) : columns.includes(m)))}
              /> {v}
            </label>
          ))}
          <button type="button" onClick={() => setColumns(runs ? runColumns : workoutColumns)}>Reset columns</button>
        </fieldset>
      </details>
    </div>
  );
}

export function Columns({ columns, render }: { columns: string[]; render: (name: string) => ReactNode }) {
  return (
    <div className={s.columns} style={{ width: `${columns.length * 5.75}rem` }}>
      {columns.map((name) => (
        <div key={name}>
          <span className="sr-only">{name} </span>
          {render(name)}
        </div>
      ))}
    </div>
  );
}

function PublishedLoad({ row }: { row: HealthWorkout }) {
  const { maxHr, restingHr, settingsResolution } = useAppData();
  const load = settingsResolution === "success" && resolveDetailTrainingLoad(row, maxHr, restingHr);
  return load ? "TW " + load.score + " · " + load.methodLabel : "TW load —";
}

export function Measurement({ row, metric }: { row: HealthWorkout; metric: string }) {
  if (metric === "Avg HR") return row.avgHeartRate ? Math.round(row.avgHeartRate) + " bpm" : "HR —";
  if (metric === "TW load" && settledGarminIdentity(row)) return <PublishedLoad row={row} />;
  if ((metric === "TW load" || metric === "Cadence") && workoutPublicationBasis(row) !== undefined)
    return metric + " —";
  if (metric === "Cadence") return row.cadenceSPM ? Math.round(row.cadenceSPM) + " spm" : "Cadence —";
  if (metric === "Recorded type") return row.activityType || "Type —";
  if (metric === "TW load") {
    const load = row.trainingLoadV2;
    return load != null &&
      Number.isFinite(load) &&
      row.trainingLoadMethod &&
      row.trainingLoadBasisComplete !== false
      ? `TW ${Math.round(load)} · ${row.trainingLoadMethod}`
      : "TW load —";
  }
  return row.calories != null && (row.calories > 0 || (row.calories === 0 && settledGarminIdentity(row))) ? Math.round(row.calories) + " kcal" : "kcal —";
}

export function revealActivity(row: HealthWorkout, setCalendar: (open: boolean) => void) {
  setCalendar(false);
  requestAnimationFrame(() => {
    const key = (row.isRunLike ? "run:" : "workout:") + row.workoutId;
    const target = Array.from(document.querySelectorAll<HTMLElement>("[data-activity-return]")).find(
      (el) => el.dataset.activityReturn === key,
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "center" });
  });
}
