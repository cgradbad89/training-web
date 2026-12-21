"use client";

import { horizontalTicks } from "@/components/insights/horizontalTicks";
import { usePlotText } from "@/components/insights/usePlotText";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
} from "recharts";

/**
 * Cardio Fitness (VO₂ max) trend line for the Personal Insights page. Extracted
 * verbatim from the page so the Recharts render tree can be lazy-loaded
 * (next/dynamic, ssr:false). Presentation-only: it receives the already
 * date-formatted, rounded series and renders the exact same axes, tooltip,
 * average reference line, and line as before.
 */
export interface Vo2TrendDatum {
  date: string;
  value: number | null;
  /** Trailing 28-day median (null where fewer than 3 readings — never interpolated). */
  trend?: number | null;
}

export function Vo2TrendChart({
  data,
  referenceLevel,
}: {
  data: Vo2TrendDatum[];
  /** Median of the readings shown. Omitted → no reference line (was a fixed 41.0). */
  referenceLevel?: number | null;
}) {
  const fontSize = usePlotText();
  return (
    <ResponsiveContainer width="100%" height={160 + (fontSize - 12) * 6}>
      <LineChart data={data} margin={{ top: fontSize, right: 12, bottom: 4, left: 4 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-border)" />
        <XAxis height={fontSize * 2.9 + 12} tickMargin={8}
          dataKey="date"
          tick={horizontalTicks(fontSize)} interval={0}
          axisLine={false}
          tickLine={false}
        />
        <YAxis
          domain={[(min: number) => Math.floor(min - 2), (max: number) => Math.ceil(max + 2)]}
          tick={{ fontSize, fill: "var(--color-textSecondary)" }}
          axisLine={false}
          tickLine={false}
          width={fontSize * 2.2 + 8}
        />
        <Tooltip
          formatter={(v, name) => [
            `${Number(v).toFixed(1)} ml/kg·min`,
            name === 'trend' ? '28-day median' : 'VO₂ max (estimate)',
          ]}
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
        {referenceLevel != null && Number.isFinite(referenceLevel) && (
          <ReferenceLine
            y={referenceLevel}
            stroke="#639922"
            strokeDasharray="4 4"
            strokeOpacity={0.5}
          />
        )}
        <Line
          isAnimationActive={false}
          type="linear"
          dataKey="value"
          stroke="var(--color-chart-primary)"
          strokeWidth={2}
          dot={{ r: 3 }}
          name="value"
        />
        <Line
          isAnimationActive={false}
          type="linear"
          dataKey="trend"
          stroke="var(--color-chart-secondary)"
          strokeWidth={2}
          strokeDasharray="5 3"
          dot={{r:2}}
          connectNulls={false}
          name="trend"
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
