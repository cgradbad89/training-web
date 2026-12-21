"use client";

import { horizontalTicks } from "@/components/insights/horizontalTicks";
import { usePlotText } from "@/components/insights/usePlotText";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from "recharts";
import { formatPaceLabel } from "@/utils/pace";

/**
 * Pace Trends (last 8 weeks) — short/medium/long distance-bucket average pace,
 * inverted y (higher = faster). Extracted verbatim from the Personal Insights
 * page so the Recharts render tree can be lazy-loaded (next/dynamic, ssr:false).
 * Presentation-only: it receives the already-bucketed per-week series and
 * renders the exact same axes, tooltip, legend, and three lines as before.
 */
export interface PaceTrendDatum {
  label: string;
  short: number | null;
  medium: number | null;
  long: number | null;
}

export function PaceTrendChart({ data }: { data: PaceTrendDatum[] }) {
  const fontSize = usePlotText();
  return (
    <>
    <ResponsiveContainer width="100%" height={198 + (fontSize - 12) * 6}>
      <LineChart data={data} margin={{ top: fontSize, right: 12, bottom: 4, left: 4 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-border)" />
        <XAxis height={fontSize * 2.9 + 12} tickMargin={8} dataKey="label" tick={horizontalTicks(fontSize)} interval={0} axisLine={false} tickLine={false} />
        <YAxis
          domain={["dataMin - 30", "dataMax + 30"]}
          reversed
          tick={{ fontSize, fill: "var(--color-textSecondary)" }}
          axisLine={false}
          tickLine={false}
          tickFormatter={(v: number) => formatPaceLabel(v)}
          width={fontSize * 3.6 + 8}
        />
        <Tooltip
          formatter={(v) => [formatPaceLabel(Number(v)) + " /mi"]}
          labelFormatter={(l) => `Week of ${l}`}
          contentStyle={{
            fontSize,
            backgroundColor: 'var(--color-chart-tooltip-bg)',
            border: '1px solid var(--color-border)',
            borderRadius: '0.375rem',
            color: 'var(--color-textPrimary)',
          }}
          labelStyle={{ color: 'var(--color-textSecondary)' }}
          itemStyle={{ color: 'var(--color-textPrimary)' }}
        />
        <Line
          isAnimationActive={false}
          type="linear"
          dataKey="short"
          stroke="var(--color-chart-orange)"
          strokeWidth={2}
          dot={{ r: 3 }}
          connectNulls={false}
          name="short"
        />
        <Line
          isAnimationActive={false}
          type="linear"
          dataKey="medium"
          stroke="var(--color-chart-primary)"
          strokeWidth={2}
          dot={{ r: 3 }}
          connectNulls={false}
          name="medium"
        />
        <Line
          isAnimationActive={false}
          type="linear"
          dataKey="long"
          stroke="var(--color-chart-success)"
          strokeWidth={2}
          dot={{ r: 3 }}
          connectNulls={false}
          name="long"
        />
      </LineChart>
    </ResponsiveContainer>
    <div className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs">
      <span data-legend="" className="inline-flex items-center gap-1"><i className="w-3 shrink-0 border-t-2" style={{ borderColor: "var(--color-chart-orange)" }} />Short (1–3 mi)</span>
      <span data-legend="" className="inline-flex items-center gap-1"><i className="w-3 shrink-0 border-t-2" style={{ borderColor: "var(--color-chart-primary)" }} />Medium (3–6 mi)</span>
      <span data-legend="" className="inline-flex items-center gap-1"><i className="w-3 shrink-0 border-t-2" style={{ borderColor: "var(--color-chart-success)" }} />Long (6+ mi)</span>
    </div>
    </>
  );
}
