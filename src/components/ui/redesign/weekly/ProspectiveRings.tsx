"use client";

import { useState } from "react";
import { ActivityRings, RING_COLORS } from "@/components/ActivityRings";
import { MeasurementValue } from "../ReportingPrimitives";
import { RingControls, type Display, type Period } from "./RingControls";

type Reading = { value: number | null; goal?: number; measured: number; expected: number };
type DailyMetrics = { activeKcal: Reading; steps: Reading; mainSleepHours: Reading };

// Presentation only. Eligibility, daily averages and effective goals belong to the caller.
// A split week can show observed contributions but has no approved weekly scoring basis.
export interface RingReport {
  range: string;
  day: string;
  boundary?: string;
  today: DailyMetrics;
  total: DailyMetrics;
  avg: DailyMetrics;
  weeklyIntensity: Reading;
  dayContribution: number | null;
}

function Gauge({ name, reading, unit, color }: {
  name: string; reading: Reading; unit: string; color: string;
}) {
  const { value, goal, measured, expected } = reading;
  const target = goal != null && goal > 0 ? goal : null;
  const progress = value != null && target != null ? value / target : null;
  const format = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const valueLabel = value == null ? "" : format(value) + (target == null ? "" : " / " + format(target)) + " " + unit;
  return <div role="group" aria-label={name} className="flex min-w-0 flex-col items-center gap-1 text-center text-sm">
    <div aria-hidden="true" className="relative grid w-full place-items-center [&_svg]:size-[min(5rem,30vw)]">
      <ActivityRings size={80} rings={[{ metric: name, label: name, progress: progress ?? 0, color, valueLabel }]} />
      <span className="absolute text-[min(0.75rem,5vw)] font-semibold tabular-nums">{progress == null ? "—" : Math.round(progress * 100) + "%"}</span>
    </div>
    <strong>{name}</strong>
    <div className="text-xs tabular-nums text-textSecondary">
      <MeasurementValue measurement={value == null ? { status: "missing" } : { status: "measured", value: <>
        {progress != null && <span className="sr-only">{Math.round(progress * 100)}% · </span>}{valueLabel}
        {target == null && <span className="block">Goal unavailable</span>}
      </> }} coverage={measured < expected ? { measured, expected } : undefined} />
    </div>
  </div>;
}

export function ProspectiveRings({ report }: { report: RingReport }) {
  const [period, setPeriod] = useState<Period>("week");
  const [display, setDisplay] = useState<Display>("total");
  const { range, day, boundary, weeklyIntensity, dayContribution } = report;
  const metrics = report[period === "today" ? "today" : display];
  return <section aria-label="Garmin activity rings" className="min-w-0 rounded-2xl border border-border bg-card p-4 [overflow-wrap:anywhere] sm:p-5">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="font-semibold tracking-tight">Activity Rings</h2>
        <p className="text-xs text-textSecondary">Garmin · {period === "today" ? day : range}</p>
      </div>
      <RingControls {...{ period, setPeriod, display, setDisplay }} />
    </div>
    {boundary && <p className="mb-4 text-sm">{boundary} · Separate goal periods. Weekly intensity scoring withheld.</p>}
    <div className="grid grid-cols-2 gap-x-2 gap-y-5 md:grid-cols-4 [&_svg]:max-w-full">
      <Gauge name="Active Calories" reading={metrics.activeKcal} unit="kcal" color={RING_COLORS.move_calories} />
      <Gauge name="Intensity Minutes" reading={boundary ? { ...weeklyIntensity, goal: undefined } : weeklyIntensity}
        unit="weighted min this week" color={RING_COLORS.exercise_mins} />
      <Gauge name="Steps" reading={metrics.steps} unit="steps" color={RING_COLORS.steps} />
      <Gauge name="Main Sleep" reading={metrics.mainSleepHours} unit="h" color={RING_COLORS.sleep_total_hours} />
    </div>
    <p className="mt-4 border-t border-border pt-3 text-xs text-textSecondary">
      {day} contribution · {dayContribution == null ? "No observation" : dayContribution + " weighted min"} · Weekly intensity · {range}
    </p>
  </section>;
}
