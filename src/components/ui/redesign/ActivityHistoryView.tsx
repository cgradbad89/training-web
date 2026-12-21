"use client";

import { useState, type ReactNode } from "react";
import { MiniCalendar } from "@/components/MiniCalendar";

export function ActivityHistoryView({ calendar, setCalendar, years, year, month, values, kind, onWeek, week, children }: {
  calendar: boolean;
  setCalendar: (value: boolean) => void;
  years?: number[];
  week: boolean;
  year: number;
  month: number | null;
  values: Record<string, number | null>;
  kind: "runs" | "workouts";
  onWeek: (week: string) => void;
  children: ReactNode;
}) {
  const [pickedYear, pickYear] = useState<number>();
  const calendarYear = years?.length ? (pickedYear && years.includes(pickedYear) ? pickedYear : years[0]) : year;
  if (week) return <>{children}</>;
  // MiniCalendar accepts finite, non-negative values for selectable days.
  // Pass indexes so a day with an activity but no mileage stays selectable.
  const entries = calendar ? Object.entries(values) : [];
  const dayIndexes = Object.fromEntries(entries.map(([date], index) => [date, index]));
  function describe(index: number, tooltip: boolean) {
    const value = entries[index][1];
    if (value === null) return tooltip ? "Distance unavailable" : "—";
    if (kind === "runs") return value.toFixed(1) + (tooltip ? " mi" : "");
    return tooltip ? `${value} ${value === 1 ? "workout" : "workouts"}` : String(value);
  }
  return <>
    <div role="group" aria-label="History view" className="mb-3 grid grid-cols-2 rounded-xl border border-border bg-card p-1">
      {["List", "Calendar"].map((name, i) => (
        <button type="button" key={name} aria-pressed={calendar === (i === 1)}
          className="min-h-11 rounded-lg text-sm font-semibold text-textSecondary aria-pressed:bg-primary/10 aria-pressed:text-primary"
          onClick={() => setCalendar(i === 1)}>{name}</button>
      ))}
    </div>
    {calendar && <div className="rounded-2xl border border-border bg-card p-4">
      {years && years.length > 1 && <select aria-label="Calendar year" value={calendarYear}
        onChange={event => pickYear(Number(event.target.value))}>
        {years.map(y => <option key={y}>{y}</option>)}
      </select>}
      <MiniCalendar year={calendarYear} lockedMonth={month} valuesByDate={dayIndexes}
        formatValue={i => describe(i, false)}
        formatTooltip={i => describe(i, true)}
        onDayClick={week => {
          setCalendar(false);
          requestAnimationFrame(() => onWeek(week));
        }} />
    </div>}
    <div hidden={calendar}>{children}</div>
  </>;
}
