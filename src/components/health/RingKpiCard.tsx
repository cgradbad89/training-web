"use client";

import { ActivityRings, type RingDatum } from "@/components/ActivityRings";
import type { DisplayRingMetric } from "@/lib/ringSet";

export interface RingKpiCardProps {
  metric: DisplayRingMetric;
  label: string;
  coverage?: string;
  measured?: boolean;
  /** Period actual (today's value, or the summed actual for 7d/30d/YTD). */
  value: number | null;
  failed?: boolean;
  /** Resolved goal for the same period (daily goal, or summed daily goals). */
  goal: number | null;
  /** Uncapped; 1.0 = 100%. Must equal the hero ring's progress. */
  progress: number;
  color: string;
  valueFormatter: (v: number) => string;
  /** Routes to the Trends tab scrolled to this metric (hero handoff). */
  onClick?: () => void;
}

/**
 * One per-ring KPI card on the Health Today tab: a mini standalone ring,
 * the period actual, "<Metric> · goal <goal>", and the percent in the
 * metric's color. Pure presentation — value/goal/progress come from the
 * same computation the hero rings use, so the two can never disagree.
 */
export function RingKpiCard({
  metric,
  label,
  coverage,
  measured,
  value,
  failed,
  goal,
  progress,
  color,
  valueFormatter,
  onClick,
}: RingKpiCardProps) {
  const actual = failed ? "Couldn't load" : value === null ? "No data" : valueFormatter(value);
  const target = goal === null ? "Goal unavailable" : (measured ? "avg goal " : "goal ") + valueFormatter(goal);
  const hidePercent = value === null || goal === null || failed;
  const ring: RingDatum<DisplayRingMetric>[] = [
    {
      metric,
      label,
      progress,
      color,
      hidePercent,
      valueLabel: actual + " · " + target,
    },
  ];
  const pct = Number.isFinite(progress) ? Math.round(progress * 100) : 0;

  const content = (
    <>
      <div className="flex flex-wrap items-center justify-between w-full">
        <ActivityRings rings={ring} size={52} />
        {/* The raw ring color is too light for small text (TW-03B-FIX-1). */}
        <span
          className="text-sm font-bold tabular-nums"
          style={{ color: `color-mix(in srgb, ${color} 65%, var(--color-textPrimary-raw))` }}
        >
          {!hidePercent && <>{measured && "Historical "}{pct}%</>}
        </span>
      </div>
      <div className="min-w-0">
        <p className="text-base font-bold text-textPrimary tabular-nums break-words">
          {actual}
        </p>
        <p className="text-xs text-textSecondary break-words">
          {label} · {target}
          {coverage && <span className="block">{coverage}</span>}
        </p>
      </div>
    </>
  );

  if (!onClick) {
    return (
      <div className="min-w-0 bg-card rounded-2xl border border-border p-3 flex flex-col gap-2 max-[641px]:p-[.6rem] max-[641px]:[&_svg]:size-8">
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} — open trends`}
      aria-describedby={"ring-info-" + metric}
      className="min-w-0 bg-card rounded-2xl border border-border p-3 flex flex-col gap-2 text-left hover:bg-surface transition-colors cursor-pointer"
    >
      <span className="sr-only" id={"ring-info-" + metric}>
        {actual}. {target}. {coverage}. {!hidePercent && "Historical progress " + pct + "%."}
      </span>
      {content}
    </button>
  );
}
