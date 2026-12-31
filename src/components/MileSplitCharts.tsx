"use client";

import React, { useMemo } from "react";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import { type MileSplit } from "@/utils/mileSplits";
import { formatPace } from "@/utils/pace";
import s from "@/components/detail/detail.module.css";

// ─── Pace Bar Chart ─────────────────────────────────────────────────────────

interface PaceChartDatum {
  label: string;
  pace: number;
}

function PaceTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload: PaceChartDatum }[];
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-md text-sm">
      <p className="font-medium text-textPrimary">{d.label}</p>
      <p className="text-textSecondary">{formatPace(d.pace)} /mi</p>
    </div>
  );
}

function PaceBarChart({ splits }: { splits: MileSplit[] }) {
  const data = useMemo<PaceChartDatum[]>(() => {
    return splits
      .filter((s) => s.paceSecPerMile > 0 && s.paceSecPerMile <= 1800)
      .map((s) => ({
        label: s.isPartial
          ? `Mile ${s.mile} (${s.segmentMiles.toFixed(1)})`
          : `Mile ${s.mile}`,
        pace: s.paceSecPerMile,
      }));
  }, [splits]);

  if (data.length === 0) return null;

  const paces = data.map((d) => d.pace);
  const minPace = Math.min(...paces);
  const maxPace = Math.max(...paces);
  const domainMin = Math.max(0, Math.floor((minPace - 30) / 10) * 10);
  const domainMax = Math.ceil((maxPace + 30) / 10) * 10;

  return (
    <section aria-label="Pace by mile" className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>Pace by mile</h2>
      </div>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data} margin={{ left: 8, right: 8, top: 8, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            domain={[domainMin, domainMax]}
            tickFormatter={(v: number) => formatPace(v)}
            tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
            tickLine={false}
            axisLine={false}
            width={52}
          />
          <Tooltip content={<PaceTooltip />} cursor={{ fill: "rgba(0,0,0,0.04)" }} />
          <Bar dataKey="pace" radius={[6, 6, 0, 0]} fill="var(--color-chart-pace)" isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </section>
  );
}

// ─── HR Line Chart ──────────────────────────────────────────────────────────

interface HRChartDatum {
  label: string;
  bpm: number | null;
  coverage?: string | null;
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
  if (d.bpm == null) return null;
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-md text-sm">
      <p className="font-medium text-textPrimary">{d.label}</p>
      <p className="text-textSecondary">{Math.round(d.bpm)} bpm</p>
      {d.coverage && <p className="text-textSecondary">{d.coverage}</p>}
    </div>
  );
}

function HRLineChart({ splits, measuredOnly, issues }: Omit<MileSplitChartsProps, "hasRoute">) {
  const data = useMemo<HRChartDatum[]>(() => {
    return splits.flatMap((s, index) => {
      const bpm = s.avgBpm != null && s.avgBpm >= 40 && s.avgBpm <= 220 ? s.avgBpm : null;
      if (bpm === null && !measuredOnly) return [];
      return [{
        label: s.isPartial ? `Mile ${s.mile} (${s.segmentMiles.toFixed(1)})` : `Mile ${s.mile}`,
        bpm,
        coverage: issues?.[index],
      }];
    });
  }, [splits, measuredOnly, issues]);

  const bpms = data.flatMap(d => d.bpm === null ? [] : [d.bpm]);
  if (bpms.length < 2 && !measuredOnly) {
    return (
      <section aria-label="Heart rate by mile" className={s.card}>
        <div className={s.cardHead}>
          <h2 className={s.cardTitle}>Heart rate by mile</h2>
        </div>
        <div className={s.insetNotice}>
          Heart rate data not yet available for this run
        </div>
      </section>
    );
  }

  const domainMin = Math.floor(Math.min(...bpms) - 5);
  const domainMax = Math.ceil(Math.max(...bpms) + 5);

  return (
    <section aria-label="Heart rate by mile" className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>Heart rate by mile</h2>
      </div>
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={data} margin={{ left: 8, right: 8, top: 8, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            domain={[domainMin, domainMax]}
            tickFormatter={(v: number) => `${Math.round(v)}`}
            tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
            tickLine={false}
            axisLine={false}
            width={45}
          />
          <Tooltip content={<HRTooltip />} />
          <Line
            type={measuredOnly ? "linear" : "monotone"}
            connectNulls={false}
            dataKey="bpm"
            stroke="var(--color-chart-hr)"
            strokeWidth={2}
            dot={{ r: 4, fill: "var(--color-chart-hr)" }}
            activeDot={{ r: 6 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </section>
  );
}

// ─── Combined export ────────────────────────────────────────────────────────

interface MileSplitChartsProps {
  splits: MileSplit[];
  hasRoute: boolean;
  measuredOnly?: boolean;
  issues?: (string | null)[];
}

export function MileSplitCharts({ splits, hasRoute, measuredOnly, issues }: MileSplitChartsProps) {
  if (!hasRoute || splits.length === 0) return null;

  const hasHRData = splits.some((sp) => sp.avgBpm != null && sp.avgBpm >= 40 && sp.avgBpm <= 220);

  return (
    <div className={hasHRData ? s.twoCol : undefined}>
      <PaceBarChart splits={splits} />
      {hasHRData && <HRLineChart splits={splits} measuredOnly={measuredOnly} issues={issues} />}
    </div>
  );
}
