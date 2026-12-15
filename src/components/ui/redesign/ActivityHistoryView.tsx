"use client";

import { useState, type ReactNode } from "react";
import { MiniCalendar } from "@/components/MiniCalendar";

export function ActivityHistoryView({ year, month, values, kind, onWeek, week, children }: {
  week: boolean;
  year: number;
  month: number | null;
  values: Record<string, number>;
  kind: "runs" | "workouts";
  onWeek: (week: string) => void;
  children: ReactNode;
}) {
  const [calendar, setCalendar] = useState(false);
  if (week) return <>{children}</>;
  return <>
    <div role="group" aria-label="History view" className="mb-3 grid grid-cols-2 rounded-xl border border-border bg-card p-1">
      {["List", "Calendar"].map((name, i) => (
        <button type="button" key={name} aria-pressed={calendar === (i === 1)}
          className="min-h-11 rounded-lg text-sm font-semibold text-textSecondary aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={() => setCalendar(i === 1)}>{name}</button>
      ))}
    </div>
    {calendar && <div className="rounded-2xl border border-border bg-card p-4">
      <MiniCalendar year={year} lockedMonth={month} valuesByDate={values}
        formatValue={v => kind === "runs" ? v.toFixed(1) : String(v)}
        formatTooltip={v => kind === "runs" ? `${v.toFixed(1)} mi` : `${v} ${v === 1 ? "workout" : "workouts"}`}
        onDayClick={week => {
          setCalendar(false);
          requestAnimationFrame(() => onWeek(week));
        }} />
    </div>}
    <div hidden={calendar}>{children}</div>
  </>;
}
