"use client";

import { horizontalTicks, temperatureTicks } from "@/components/insights/horizontalTicks";
import { usePlotText } from "@/components/insights/usePlotText";

import {
  ComposedChart,
  Scatter,
  Line,
  XAxis,
  YAxis,
  ZAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from "recharts";
import { formatPaceLabel } from "@/utils/pace";
import { formatTempTick } from "./formatTempTick";

/**
 * Pace-vs-temperature scatter with an overlaid least-squares trend line.
 * Extracted into its own file so the Recharts render tree can be lazy-loaded
 * (next/dynamic, ssr:false) exactly like the page's other charts.
 *
 * Presentation-only: it receives the already-built {x: tempF, y: paceSecPerMile}
 * points and the two trend-line endpoints (or null to skip the line). Y is
 * inverted (reversed) so faster paces sit higher — matching PaceTrendChart.
 */
export interface TempScatterPoint {
  x: number; // temperature °F
  y: number; // seconds per mile
}

export function PaceTemperatureChart({
  points,
  trendLine,
}: {
  points: TempScatterPoint[];
  trendLine: TempScatterPoint[] | null;
}) {
  const fontSize = usePlotText();
  return (
    <ResponsiveContainer width="100%" height={235 + (fontSize - 12) * 5}>
      <ComposedChart margin={{ top: fontSize, right: 12, bottom: 4, left: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-chart-grid)" />
        <XAxis height={fontSize * 2.9 + 12} tickMargin={8}
          type="number"
          dataKey="x"
          name="Temperature"
          ticks={temperatureTicks(points)}
          domain={["dataMin - 3", "dataMax + 3"]}
          tick={horizontalTicks(fontSize)} interval={0}
          axisLine={false}
          tickLine={false}
          tickFormatter={formatTempTick}
        />
        <YAxis
          type="number"
          dataKey="y"
          name="Pace"
          reversed
          domain={["dataMin - 20", "dataMax + 20"]}
          tick={{ fontSize, fill: "var(--color-textSecondary)" }}
          axisLine={false}
          tickLine={false}
          width={fontSize * 3.6 + 8}
          tickFormatter={(v: number) => formatPaceLabel(v)}
        />
        <ZAxis range={[45, 45]} />
        <Tooltip
          cursor={{ strokeDasharray: "3 3" }}
          formatter={(value, name) =>
            name === "Pace"
              ? [formatPaceLabel(Number(value)) + " /mi", "Pace"]
              : [`${Math.round(Number(value))}°F`, "Temp"]
          }
          contentStyle={{
            fontSize,
            backgroundColor: "var(--color-chart-tooltip-bg)",
            border: "1px solid var(--color-border)",
            borderRadius: "0.375rem",
            color: "var(--color-textPrimary)",
          }}
          labelStyle={{ color: "var(--color-textSecondary)" }}
          itemStyle={{ color: "var(--color-textPrimary)" }}
        />
        <Scatter
          data={points}
          fill="var(--color-chart-pace)"
          fillOpacity={0.7}
          name="Pace"
          isAnimationActive={false}
        />
        {trendLine && (
          <Line
            data={trendLine}
            dataKey="y"
            stroke="var(--color-chart-primary)"
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            activeDot={false}
            legendType="none"
            isAnimationActive={false}
          />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );
}
