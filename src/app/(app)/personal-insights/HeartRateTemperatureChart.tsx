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
import { type TempScatterPoint } from "./PaceTemperatureChart";
import { formatTempTick } from "./formatTempTick";

/**
 * Heart-rate-vs-temperature scatter with an overlaid least-squares trend line.
 * Its own file for the same lazy-load reason as PaceTemperatureChart. Y is a
 * normal (higher = higher HR) numeric axis in bpm.
 */
export function HeartRateTemperatureChart({
  points,
  trendLine,
}: {
  points: TempScatterPoint[]; // x: tempF, y: avg bpm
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
          name="Heart rate"
          domain={["dataMin - 5", "dataMax + 5"]}
          tick={{ fontSize, fill: "var(--color-textSecondary)" }}
          axisLine={false}
          tickLine={false}
          width={fontSize * 2.6 + 8}
          tickFormatter={(v: number) => `${Math.round(v)}`}
        />
        <ZAxis range={[45, 45]} />
        <Tooltip
          cursor={{ strokeDasharray: "3 3" }}
          formatter={(value, name) =>
            name === "Heart rate"
              ? [`${Math.round(Number(value))} bpm`, "Avg HR"]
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
          fill="var(--color-chart-hr)"
          fillOpacity={0.7}
          name="Heart rate"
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
