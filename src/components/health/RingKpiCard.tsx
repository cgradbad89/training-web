"use client";

import { ActivityRings, type RingDatum } from "@/components/ActivityRings";
import type { RingMetric } from "@/types/healthGoal";

export interface RingKpiCardProps {
  metric: RingMetric;
  label: string;
  coverage?: string;
  measured?: boolean;
  /** Period actual (today's value, or the summed actual for 7d/30d/YTD). */
  value: number;
  /** Resolved goal for the same period (daily goal, or summed daily goals). */
  goal: number;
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
  goal,
  progress,
  color,
  valueFormatter,
  onClick,
}: RingKpiCardProps) {
  const ring: RingDatum[] = [
    {
      metric,
      label,
      progress,
      color,
      valueLabel: `${valueFormatter(value)} / ${valueFormatter(goal)}`,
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
          {measured && "Historical "}{pct}%
        </span>
      </div>
      <div className="min-w-0">
        <p className="text-base font-bold text-textPrimary tabular-nums break-words">
          {valueFormatter(value)}
        </p>
        <p className="text-xs text-textSecondary break-words">
          {label} · {measured && "avg "}goal {valueFormatter(goal)}
          {coverage && <span className="block">{coverage}</span>}
        </p>
      </div>
    </>
  );

  if (!onClick) {
    return (
      <div className="bg-card rounded-2xl border border-border p-3 flex flex-col gap-2">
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
      className="bg-card rounded-2xl border border-border p-3 flex flex-col gap-2 text-left hover:bg-surface transition-colors cursor-pointer"
    >
      <span className="sr-only" id={"ring-info-" + metric}>
        {valueFormatter(value)} of {valueFormatter(goal)}. {coverage}. Historical progress {pct}%.
      </span>
      {content}
    </button>
  );
}
