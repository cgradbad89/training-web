"use client";

import { useId, useMemo, useState } from "react";
import type { HealthWorkout } from "@/types/healthWorkout";
import { formatPace, weekStart, toLocalIsoDate } from "@/utils";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { observedRunningStats } from "@/utils/reporting/annualActivity";

type Interval = "weekly" | "monthly" | "cumulative";
type RecordedPeriod = { day: string; label: string; miles: number | null; pace: number | null; incomplete: boolean };

export function RunHistoryTrends({ runs }: { runs: HealthWorkout[] }) {
  const labelId = useId();
  const [interval, setInterval] = useState<Interval>("weekly");
  const periods = useMemo(() => {
    const groups = new Map<string, HealthWorkout[]>();
    for (const run of runs) {
      const day = interval === "weekly" ? toLocalIsoDate(weekStart(run.startDate))
        : toLocalIsoDate(run.startDate).slice(0, 7) + "-01";
      const group = groups.get(day);
      if (group) group.push(run);
      else groups.set(day, [run]);
    }
    const ordered = [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
    const recorded: RecordedPeriod[] = [];
    let cumulative: number | null = null;
    let incomplete = false;
    for (const [day, workouts] of ordered) {
      let miles: number | null = null;
      let periodIncomplete = false;
      for (const workout of workouts) {
        const distance = recordedRunMiles(workout);
        if (distance === null) periodIncomplete = true;
        else miles = (miles ?? 0) + distance;
      }
      if (miles !== null) cumulative = (cumulative ?? 0) + miles;
      incomplete = incomplete || periodIncomplete;
      recorded.push({
        day, pace: observedRunningStats(workouts).pace,
        miles: interval === "cumulative" ? cumulative : miles,
        incomplete: interval === "cumulative" ? incomplete : periodIncomplete,
        label: new Date(day + "T12:00:00").toLocaleDateString("en-US", {
          month: "short", ...(interval === "weekly" ? { day: "numeric" } : { year: "numeric" }),
        }),
      });
    }
    return recorded;
  }, [interval, runs]);
  const maxMiles = Math.max(1, ...periods.map(({ miles }) => miles ?? 0));
  return (
    <section aria-labelledby={labelId} className="mb-5 rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={labelId} className="font-semibold text-textPrimary">Mileage and pace trend</h2>
        <label className="flex items-center gap-2 text-xs text-textSecondary">
          Mileage view
          <select value={interval} onChange={(event) => setInterval(event.currentTarget.value as Interval)}
            className="min-h-9 rounded-lg border border-border bg-surface px-2 text-textPrimary">
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="cumulative">Cumulative</option>
          </select>
        </label>
      </div>
      <p className="mt-1 text-xs text-textSecondary">Recorded runs in the current selection. Pace is weighted within each period.</p>
      <div tabIndex={0} aria-label="Recorded mileage and pace by period" role="region" className="mt-3 max-h-60 overflow-auto">
        <ul className="divide-y divide-border" aria-label="Recorded periods">
          {periods.map(({ day, label, miles, pace, incomplete }) => (
            <li key={day} className="grid grid-cols-[minmax(3.5rem,auto)_1fr_auto] items-center gap-2 py-2 text-xs sm:text-sm">
              <time dateTime={day} className="text-textSecondary">{label}</time>
              <span className="grid gap-1">
                <span>{miles === null ? "Distance unavailable" : miles.toFixed(1) + " mi"}</span>
                {miles !== null && incomplete && <span className="text-xs text-textSecondary">Incomplete distance coverage</span>}
                <span aria-hidden className="h-1.5 rounded-full bg-surface">
                  {miles !== null && <span className="block h-full rounded-full bg-primary" style={{ width: (miles / maxMiles * 100) + "%" }} />}
                </span>
              </span>
              <span className="tabular-nums text-textSecondary">{pace === null ? "Pace unavailable" : formatPace(pace) + " /mi"}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
