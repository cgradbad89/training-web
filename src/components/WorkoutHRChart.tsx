"use client";

import React from "react";
import {
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import {
  formatElapsedMMSS,
  HR_CHART_MIN_HR,
  HR_CHART_MAX_HR,
  type HRChartDatum,
} from "@/utils/workoutHRChart";

interface WorkoutHRChartProps {
  data: HRChartDatum[];
}

function HRTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload: HRChartDatum }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-md text-sm">
      <p className="font-medium text-textPrimary">{formatElapsedMMSS(d.timeSec)}</p>
      <p className="text-textSecondary">HR: {Math.round(d.hr)} bpm</p>
    </div>
  );
}

/**
 * Full-workout heart-rate line for NON-ROUTE workouts (HIIT/OTF/strength),
 * sourced from the hrStream subcollection. RAW HR (no smoothing — interval
 * spikes are the point). Y-axis uses the fixed [40, 220] domain to match
 * RunOverlayChart's HR domain. Receives the same qualified samples used by
 * the caller to decide whether the trace is available.
 */
export default function WorkoutHRChart({ data }: WorkoutHRChartProps) {
  if (data.length < 2) return null;

  return (
    <figure aria-label="Heart rate trace" className="m-0">
      <div className="mb-2 flex items-center justify-between gap-2 text-xs text-textSecondary">
        <span className="inline-flex items-center gap-1.5 font-medium text-textPrimary">
          <span
            className="inline-block h-2.5 w-2.5 rounded-xs"
            style={{ backgroundColor: "var(--color-chart-hr)" }}
            aria-hidden="true"
          />
          Heart rate
        </span>
        <span>bpm · elapsed time</span>
      </div>
      <ResponsiveContainer width="100%" height={220}>
        <ComposedChart
          data={data}
          margin={{ left: 4, right: 8, top: 8, bottom: 0 }}
        >
          <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
          <XAxis
            dataKey="timeSec"
            type="number"
            domain={[0, "dataMax"]}
            tickFormatter={(v: number) => formatElapsedMMSS(v)}
            tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            domain={[HR_CHART_MIN_HR, HR_CHART_MAX_HR]}
            tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
            tickLine={false}
            axisLine={false}
            width={34}
            unit=""
          />
          <Tooltip content={<HRTooltip />} />
          <Line
            type="monotone"
            dataKey="hr"
            stroke="var(--color-chart-hr)"
            strokeWidth={2}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
      <figcaption className="mt-2 text-xs text-textSecondary">
        {data.length} measured HR samples · recording gaps stay unbridged
      </figcaption>
    </figure>
  );
}
