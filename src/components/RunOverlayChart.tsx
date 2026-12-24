"use client";

import React, { useMemo, useState } from "react";
import {
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import { type RoutePoint } from "@/services/routes";
import { type GapPoint } from "@/utils/gradeAdjustedPace";
import { type OverlayChartCache } from "@/utils/overlayChartCache";
import { formatDuration, formatPace, mpsToSecPerMile } from "@/utils/pace";
import { computePaceAxisDomain, nullifyOutliers } from "@/utils/paceAxisDomain";
import { rollingAverage, SMOOTH_WINDOW_SEC } from "@/utils/smoothSeries";
import s from "@/components/detail/detail.module.css";

const EARTH_RADIUS_MI = 3958.8;
const METERS_TO_FEET = 3.28084;

/** Downsample threshold — routes denser than this are strided down for responsiveness. */
const MAX_CHART_POINTS = 200;

/**
 * GAP shares the pace smoothing window (35s). The earlier wider 60s window was
 * a stopgap from when the pipeline decimated BEFORE smoothing, which collapsed
 * the moving average to a near-no-op on long runs; now that smoothing runs on
 * the full-resolution array first (see useMemo below), the same 35s window as
 * pace damps grade-adjustment noise without over-smoothing sustained hills.
 */
const GAP_SMOOTH_WINDOW_SEC = 35;

/**
 * Elevation gets a LIGHT centered smoothing window so the altitude trace isn't
 * the only jagged line on the chart. 20s is lighter than pace / GAP (both 35s)
 * — enough to settle GPS vertical jitter without flattening real hills.
 * Display-only: the Total Ascent KPI reads the device `elevationGainM`, not this.
 */
const ELEV_SMOOTH_WINDOW_SEC = 20;

// Anomaly filters (consistent with existing charts)
const MAX_PACE = 1800; // sec/mi
const MIN_HR = 40;
const MAX_HR = 220;

function toRad(d: number): number {
  return (d * Math.PI) / 180;
}

function haversineMi(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.sqrt(a));
}

interface OverlayDatum {
  distanceMiles: number;
  /** Seconds since the start of the run (for time-windowed smoothing) */
  timeSec: number;
  elevationFt: number;
  pace: number | null;
  gap: number | null;
  hr: number | null;
}

interface RunOverlayChartProps {
  points: RoutePoint[];
  perPointGap: GapPoint[];
  /** Persisted decimated series (workout.overlayChartCache). Used as the data
   *  source only while raw points are unavailable (e.g. the route
   *  subcollection is still loading) — raw points stay authoritative because
   *  the GAP overlay needs the per-point grade series. */
  cache?: OverlayChartCache;
}

function OverlayTooltip({
  active,
  payload,
  axisMode,
}: {
  active?: boolean;
  payload?: { payload: OverlayDatum }[];
  axisMode: "distance" | "time";
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-md text-sm tabular-nums">
      <p className="font-medium text-textPrimary">
        {axisMode === "time" && Number.isFinite(d.timeSec)
          ? `${formatDuration(Math.round(d.timeSec))} · ${d.distanceMiles.toFixed(2)} mi`
          : `${d.distanceMiles.toFixed(2)} mi`}
      </p>
      <p className="text-textSecondary">
        Elevation: {Math.round(d.elevationFt)} ft
      </p>
      {d.pace != null && (
        <p className="text-textSecondary">Pace: {formatPace(d.pace)} /mi</p>
      )}
      {d.gap != null && (
        <p className="text-textSecondary">GAP: {formatPace(d.gap)} /mi</p>
      )}
      {d.hr != null && (
        <p className="text-textSecondary">HR: {Math.round(d.hr)} bpm</p>
      )}
    </div>
  );
}

export function RunOverlayChart({
  points,
  perPointGap,
  cache,
}: RunOverlayChartProps) {
  // Series visibility toggles — both default OFF, so the chart opens showing
  // only Pace + Elevation (both always-on). In-memory ONLY: this resets to
  // both-off on every remount / page load and is never persisted (no Firestore,
  // localStorage, or settings). Declared before any early return so the hook
  // order is stable (React Rules of Hooks / error #310).
  const [showGap, setShowGap] = useState(false);
  const [showHr, setShowHr] = useState(false);
  const [axisMode, setAxisMode] = useState<"distance" | "time">("distance");

  // Build the chart series. ORDER MATTERS: the pace-axis domain, outlier-
  // nulling, and rollingAverage all run on the FULL-resolution (~1Hz) point
  // array, and ONLY THEN is the smoothed result stride-decimated for render.
  // Decimating first (the old order) spaced points ~duration/200s apart, which
  // collapsed the 35s pace / 35s GAP / 20s elevation windows to ~1 sample on
  // runs longer than ~42min — the moving average became a no-op and raw GPS
  // jitter rendered unchanged. Smoothing the dense array first, then sampling an
  // already-smooth curve, stays smooth at any run length and costs nothing extra
  // at render (still ≤ MAX_CHART_POINTS on screen). For short runs (≤ ~3min, no
  // decimation) this is identical to the old path.
  const { displayData, paceDomain, hasHR } = useMemo<{
    displayData: OverlayDatum[];
    paceDomain: [number, number];
    hasHR: boolean;
  }>(() => {
    if (points.length < 2) {
      // No raw points (yet) — render the persisted decimated series. The GAP
      // channel is served from the cache too when it carries an aligned
      // gapSecPerMile array (absent/short on caches written before GAP was
      // cached → gap stays null until raw points arrive).
      if (cache) {
        const gapAligned =
          cache.gapSecPerMile.length === cache.distancesMiles.length;
        const data: OverlayDatum[] = cache.distancesMiles.map((dist, i) => ({
          distanceMiles: dist,
          timeSec: 0,
          elevationFt: cache.elevationFt[i],
          pace: cache.paceSecPerMile[i],
          gap: gapAligned ? cache.gapSecPerMile[i] : null,
          hr: cache.heartRateBpm[i],
        }));
        const cachedPaceVals = [
          ...cache.paceSecPerMile,
          ...(gapAligned ? cache.gapSecPerMile : []),
        ].filter((v): v is number => v != null);
        return {
          displayData: data,
          paceDomain: computePaceAxisDomain(cachedPaceVals),
          hasHR: data.filter((d) => d.hr != null).length >= 2,
        };
      }
      return {
        displayData: [],
        paceDomain: computePaceAxisDomain([]),
        hasHR: false,
      };
    }

    // Cumulative distance for every point.
    const cumMiles: number[] = [0];
    for (let i = 1; i < points.length; i++) {
      const p = points[i - 1];
      const c = points[i];
      cumMiles.push(cumMiles[i - 1] + haversineMi(p.lat, p.lng, c.lat, c.lng));
    }

    const baseMs = new Date(points[0].timestamp).getTime();
    const full: OverlayDatum[] = points.map((p, i) => {
      const paceRaw = p.speed != null ? mpsToSecPerMile(p.speed) : 0;
      const pace = paceRaw > 0 && paceRaw <= MAX_PACE ? paceRaw : null;
      // perPointGap[i-1] is the segment ending at point i.
      const gapRaw = i > 0 ? perPointGap[i - 1]?.gradeAdjPaceSecPerMile : undefined;
      const gap = gapRaw != null && gapRaw > 0 && gapRaw <= MAX_PACE ? gapRaw : null;
      const hr =
        p.hr != null && p.hr >= MIN_HR && p.hr <= MAX_HR ? p.hr : null;
      const tMs = new Date(p.timestamp).getTime();
      return {
        distanceMiles: cumMiles[i],
        timeSec: Number.isFinite(tMs - baseMs) ? (tMs - baseMs) / 1000 : NaN,
        elevationFt: p.altitude * METERS_TO_FEET,
        pace,
        gap,
        hr,
      };
    });

    // Shared left-axis (reversed) domain for pace + GAP, from a robust
    // percentile range so glitch spikes don't crush the real band. Computed on
    // the FULL series so the p5–p95 band reflects the true per-point
    // distribution, not the decimated subset.
    const paceVals = full.flatMap((d) =>
      [d.pace, d.gap].filter((v): v is number => v != null)
    );
    const domain = computePaceAxisDomain(paceVals);

    // Outlier-null on the FULL series: pace/GAP values outside the domain become
    // null so Recharts draws a line BREAK (gap) instead of a clamped full-height
    // spike. Nulling BEFORE smoothing keeps glitch points out of the moving
    // average and stops smoothing from bridging the breaks (connectNulls=false).
    const paceSeries = nullifyOutliers(
      full.map((d) => d.pace),
      domain
    );
    const gapSeries = nullifyOutliers(
      full.map((d) => d.gap),
      domain
    );

    // Smooth pace, GAP, and elevation on the FULL (~1Hz) array using real
    // per-point timestamps, so each window actually spans ~35s / 35s / 20s of
    // samples. Pace and GAP now share the 35s window; elevation uses a lighter
    // one (grade-adjustment noise no longer needs a wider GAP window). HR and
    // the underlying GAP (KPI /
    // per-mile) are untouched. Elevation is always finite (altitude defaults to
    // 0), so a valid series never gains a null — the `?? d.elevationFt` below is
    // defensive only.
    const timeSec = full.map((d) => d.timeSec);
    const smoothedPace = rollingAverage(paceSeries, SMOOTH_WINDOW_SEC, timeSec);
    const smoothedGap = rollingAverage(gapSeries, GAP_SMOOTH_WINDOW_SEC, timeSec);
    const smoothedElev = rollingAverage(
      full.map((d) => d.elevationFt),
      ELEV_SMOOTH_WINDOW_SEC,
      timeSec
    );

    const smoothedFull: OverlayDatum[] = full.map((d, i) => ({
      ...d,
      elevationFt: smoothedElev[i] ?? d.elevationFt,
      pace: smoothedPace[i],
      gap: smoothedGap[i],
    }));

    // Downsample the ALREADY-SMOOTHED series for chart responsiveness. Stride
    // math is unchanged — every stride-th point plus always the last, so the
    // line still reaches the end of the run — it just operates on the smoothed
    // array now instead of the raw one.
    let sampled = smoothedFull;
    if (smoothedFull.length > MAX_CHART_POINTS) {
      const stride = Math.ceil(smoothedFull.length / MAX_CHART_POINTS);
      sampled = smoothedFull.filter(
        (_, i) => i % stride === 0 || i === smoothedFull.length - 1
      );
    }

    const hrCount = sampled.filter((d) => d.hr != null).length;
    return { displayData: sampled, paceDomain: domain, hasHR: hrCount >= 2 };
  }, [points, perPointGap, cache]);

  const hasGap = displayData.some((d) => d.gap != null);
  // Time axis is enabled only when actual measured sample timestamps are loaded
  // (never fabricated from cached distance-only arrays).
  const hasMeasuredTime =
    points.length >= 2 &&
    displayData.length >= 2 &&
    displayData.every((d) => Number.isFinite(d.timeSec)) &&
    displayData[displayData.length - 1].timeSec > 0;
  const effectiveAxis: "distance" | "time" =
    axisMode === "time" && hasMeasuredTime ? "time" : "distance";

  if (displayData.length < 2) return null;

  const [paceDomainMin, paceDomainMax] = paceDomain;
  const activeSeriesLabel = [
    "Pace",
    hasGap && showGap ? "GAP" : null,
    hasHR && showHr ? "Heart rate" : null,
    "Elevation",
  ].filter(Boolean).join(", ");

  return (
    <section aria-label="Recorded samples" className={s.card}>
      <div className={s.cardHead}>
        <div>
          <h2 className={s.cardTitle}>Recorded samples</h2>
          <p className={s.caption}>
            Elevation, Pace &amp; HR · {effectiveAxis === "time" ? "elapsed sample timestamps" : "recorded GPS distance"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasMeasuredTime && (
            <div
              role="group"
              aria-label="Chart x-axis"
              className="inline-flex items-center rounded-lg border border-border bg-surface p-0.5"
            >
              <button
                type="button"
                aria-pressed={effectiveAxis === "distance"}
                onClick={() => setAxisMode("distance")}
                className={`min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
                  effectiveAxis === "distance"
                    ? "bg-card text-primary shadow-xs"
                    : "text-textSecondary hover:text-textPrimary"
                }`}
              >
                Distance
              </button>
              <button
                type="button"
                aria-pressed={effectiveAxis === "time"}
                onClick={() => setAxisMode("time")}
                className={`min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
                  effectiveAxis === "time"
                    ? "bg-card text-primary shadow-xs"
                    : "text-textSecondary hover:text-textPrimary"
                }`}
              >
                Time
              </button>
            </div>
          )}
          {!hasHR && (
            <span className={s.caption}>
              Per-point HR unavailable
            </span>
          )}
          <SeriesToggle
            label="GAP"
            color="var(--color-chart-warning)"
            active={hasGap && showGap}
            disabled={!hasGap}
            onClick={() => setShowGap((v) => !v)}
          />
          <SeriesToggle
            label="HR"
            color="var(--color-chart-hr)"
            active={hasHR && showHr}
            disabled={!hasHR}
            onClick={() => setShowHr((v) => !v)}
          />
        </div>
      </div>
      <figure
        aria-label={`Recorded run telemetry showing ${activeSeriesLabel} by ${effectiveAxis}`}
        className="m-0"
      >
        <ResponsiveContainer width="100%" height={260}>
          <ComposedChart
            data={displayData}
            margin={{ left: 2, right: 8, top: 8, bottom: 0 }}
          >
            <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
            <XAxis
              dataKey={effectiveAxis === "time" ? "timeSec" : "distanceMiles"}
              type="number"
              domain={[0, "dataMax"]}
              tickFormatter={(v: number) =>
                effectiveAxis === "time" ? formatDuration(Math.round(v)) : `${v.toFixed(1)} mi`
              }
              tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
              tickLine={false}
              axisLine={false}
            />
            {/* Pace + GAP: left axis, reversed so faster = higher.
                Outliers are nulled (line break), so no allowDataOverflow needed. */}
            <YAxis
              yAxisId="pace"
              type="number"
              domain={[paceDomainMin, paceDomainMax]}
              reversed
              tickFormatter={(v: number) => (Number.isFinite(v) ? formatPace(v) : "")}
              tick={{ fontSize: 11, fill: "var(--color-chart-axis)" }}
              tickMargin={6}
              tickLine={false}
              axisLine={false}
              hide
              width={0}
            />
            {/* Elevation: right axis, feet */}
            <YAxis
              yAxisId="elev"
              orientation="right"
              tickFormatter={(v: number) => `${Math.round(v)}`}
              tick={{ fontSize: 11, fill: "var(--tw-muted, var(--color-textSecondary))" }}
              tickLine={false}
              axisLine={false}
              width={44}
              unit=" ft"
            />
            {/* HR: hidden secondary axis */}
            <YAxis
              yAxisId="hr"
              domain={[MIN_HR, MAX_HR]}
              hide
            />
            <Tooltip content={<OverlayTooltip axisMode={effectiveAxis} />} />
            <Area
              yAxisId="elev"
              type="monotone"
              dataKey="elevationFt"
              stroke="var(--color-chart-teal)"
              strokeWidth={1.25}
              fill="var(--color-chart-teal)"
              fillOpacity={0.12}
              isAnimationActive={false}
            />
            <Line
              yAxisId="pace"
              type="monotone"
              dataKey="pace"
              stroke="var(--color-chart-pace)"
              strokeWidth={2}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
            {hasGap && showGap && (
              <Line
                yAxisId="pace"
                type="monotone"
                dataKey="gap"
                stroke="var(--color-chart-warning)"
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            )}
            {hasHR && showHr && (
              <Line
                yAxisId="hr"
                type="monotone"
                dataKey="hr"
                stroke="var(--color-chart-hr)"
                strokeWidth={2}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
        <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-textSecondary">
          <div className="flex flex-wrap gap-4">
            <LegendDot color="var(--color-chart-pace)" label="Pace" />
            {hasGap && showGap && (
              <LegendDot color="var(--color-chart-warning)" label="GAP" dashed />
            )}
            {hasHR && showHr && (
              <LegendDot color="var(--color-chart-hr)" label="HR" />
            )}
            <LegendDot color="var(--color-chart-teal)" label="Elevation (ft)" />
          </div>
          <span>
            {displayData.length} plotted points · missing intervals stay gapped
          </span>
        </figcaption>
      </figure>
    </section>
  );
}

function LegendDot({
  color,
  label,
  dashed,
}: {
  color: string;
  label: string;
  dashed?: boolean;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        className="inline-block w-4 h-0.5 rounded"
        style={{
          backgroundColor: dashed ? "transparent" : color,
          borderTop: dashed ? `2px dashed ${color}` : undefined,
        }}
      />
      {label}
    </span>
  );
}

/**
 * Small pill toggle for an optional chart series (GAP / HR). ON reflects the
 * series' chart color token (text + border + a faint tint so it stays legible
 * in both light and dark mode); OFF is muted. `disabled` renders a muted,
 * non-interactive pill — used for HR when the run has no per-point HR data.
 */
function SeriesToggle({
  label,
  color,
  active,
  disabled,
  onClick,
}: {
  label: string;
  color: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`min-h-8 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors focus-visible:outline-2 focus-visible:outline-primary ${
        disabled
          ? "border-border text-textSecondary opacity-50 cursor-not-allowed"
          : active
            ? ""
            : "border-border text-textSecondary hover:text-textPrimary"
      }`}
      style={
        active && !disabled
          ? {
              color,
              borderColor: color,
              backgroundColor: `color-mix(in srgb, ${color} 18%, transparent)`,
            }
          : undefined
      }
    >
      {label}
    </button>
  );
}
