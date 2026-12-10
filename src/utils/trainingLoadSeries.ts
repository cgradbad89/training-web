/**
 * Training Load — daily time series + rolling aggregates.
 *
 * Pure helpers (no React, no Firestore). Built so the dashboard's new
 * "Load Score Training Load" card and Personal Insights can share one
 * source of truth for daily / rolling TRIMP-style load.
 *
 * Status thresholds and labels mirror the existing mileage-based load card
 * (see src/utils/metrics.ts → trainingLoadLevel), so both cards on the
 * dashboard speak the same language.
 */

import { type HealthWorkout } from "@/types/healthWorkout";
import {
  resolveDisplayLoad,
  DEFAULT_MAX_HR,
  DEFAULT_RESTING_HR,
} from "@/utils/trainingLoad";
import { trainingLoadLevel, type TrainingLoadLevel } from "@/utils/metrics";

export interface DailyLoad {
  runLoad: number;
  workoutLoad: number;
  totalLoad: number;
}

/** YYYY-MM-DD from a Date using its local components. */
function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Parse "YYYY-MM-DD" → local Date at 00:00. */
function parseLocalIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map((p) => parseInt(p, 10));
  return new Date(y, m - 1, d);
}

/**
 * Bucket a list of workouts into a daily-load map keyed by local YYYY-MM-DD.
 * Per workout, the load is resolved via resolveDisplayLoad() (stored V2 → live
 * avg-HR V2); null results (missing HR / duration) are skipped — NOT counted as 0.
 *
 * Runs (isRunLike) accumulate into runLoad; everything else into workoutLoad.
 * totalLoad is the sum of both.
 */
export function buildDailyLoadMap(
  workouts: HealthWorkout[],
  maxHr: number = DEFAULT_MAX_HR,
  restingHr: number = DEFAULT_RESTING_HR
): Map<string, DailyLoad> {
  const map = new Map<string, DailyLoad>();

  for (const w of workouts) {
    const score = resolveDisplayLoad(w, maxHr, restingHr);
    if (score == null) continue;

    const key = toLocalIsoDate(w.startDate);
    const entry =
      map.get(key) ?? { runLoad: 0, workoutLoad: 0, totalLoad: 0 };

    if (w.isRunLike) {
      entry.runLoad += score;
    } else {
      entry.workoutLoad += score;
    }
    entry.totalLoad += score;

    map.set(key, entry);
  }

  return map;
}

/**
 * Sum totalLoad over the trailing `windowDays` ending on `endDate` (inclusive).
 *
 * Window semantics mirror the existing mileage card: `cutoff = endDate −
 * windowDays`, then any daily entry with date ≥ cutoff and ≤ endDate counts.
 */
export function rollingLoad(
  dailyMap: Map<string, DailyLoad>,
  endDate: Date,
  windowDays: number
): number {
  const cutoff = new Date(endDate);
  cutoff.setDate(endDate.getDate() - windowDays);

  let total = 0;
  for (const [iso, entry] of dailyMap) {
    const d = parseLocalIsoDate(iso);
    if (d >= cutoff && d <= endDate) {
      total += entry.totalLoad;
    }
  }
  return total;
}

export type LoadStatusLevel = "low" | "neutral" | "high";

export interface LoadStatus {
  label: string;
  level: LoadStatusLevel;
}

/**
 * Map the 4 existing mileage-card load tiers (recovery/stable/building/high)
 * onto the 3-tier badge palette this card uses.
 *
 * Labels are preserved verbatim from the mileage card so both cards on the
 * dashboard read identically.
 */
const STATUS_FOR_LEVEL: Record<TrainingLoadLevel, LoadStatus> = {
  deload:     { label: "Recovery",  level: "low"     },
  stable:     { label: "Stable",    level: "neutral" },
  building:   { label: "Building",  level: "neutral" },
  aggressive: { label: "High Load", level: "high"    },
};

/**
 * Map an acute/chronic weekly load pair to the same status taxonomy the
 * mileage-based card uses. Returns null when chronicWeekly ≤ 0 — the caller
 * should render "—" in that case (no baseline to compare against yet).
 */
export function loadStatus(
  acute: number,
  chronicWeekly: number
): LoadStatus | null {
  if (chronicWeekly <= 0) return null;
  const ratio = acute / chronicWeekly;
  return STATUS_FOR_LEVEL[trainingLoadLevel(ratio)];
}

// ─── EWMA fitness/fatigue series (PMC-style CTL / ATL / TSB) ────────────────
//
// Time constants follow the standard sports-science formulation:
//   CTL (Chronic Training Load) ≈ 42-day exponentially weighted mean → fitness
//   ATL (Acute Training Load)   ≈  7-day exponentially weighted mean → fatigue
//   TSB (Training Stress Balance) = CTL − ATL                       → form
//
// The recursive form:
//   ema_today = ema_yesterday + (load_today − ema_yesterday) × α
//   α = 1 − exp(−1 / τ)         τ = time constant in days
// is equivalent to the canonical PMC formulas and lets us walk one day at a
// time, including rest days at load=0 so fatigue decays naturally.

export const CTL_DAYS = 42;
export const ATL_DAYS = 7;

export interface LoadEwmaPoint {
  /** Local YYYY-MM-DD. */
  date: string;
  /** Raw daily total training load for this date (0 on rest days). */
  load: number;
  /** Chronic / fitness EWMA, raw float — caller rounds for display. */
  ctl: number;
  /** Acute / fatigue EWMA, raw float. */
  atl: number;
  /** Same-day Form: ctl − atl. (Some implementations use yesterday's CTL/ATL;
   *  we use same-day for simplicity and immediacy.) */
  tsb: number;
}

/**
 * Walk every calendar day from startDate → endDate (inclusive, local-date
 * semantics) and produce an EWMA fitness/fatigue series. Missing days are
 * filled with load=0 so rest decays the EWMA the same way training builds it.
 *
 * Seed: ctl and atl start at 0 on day one. Callers needing a converged
 * baseline should pass an earlier startDate (≥ 3× CTL_DAYS before the window
 * of interest) and then slice the tail for display.
 */
export function buildLoadEwmaSeries(
  dailyMap: Map<string, DailyLoad>,
  startDate: Date,
  endDate: Date,
  seed?: Pick<LoadEwmaPoint, "ctl" | "atl">,
): LoadEwmaPoint[] {
  const start = startOfLocalDay(startDate);
  const end = startOfLocalDay(endDate);
  if (end < start) return [];

  const alphaCtl = 1 - Math.exp(-1 / CTL_DAYS);
  const alphaAtl = 1 - Math.exp(-1 / ATL_DAYS);

  const series: LoadEwmaPoint[] = [];
  let ctl = seed?.ctl ?? 0;
  let atl = seed?.atl ?? 0;

  const cursor = new Date(start);
  while (cursor <= end) {
    const iso = toLocalIsoDate(cursor);
    const load = dailyMap.get(iso)?.totalLoad ?? 0;

    ctl = ctl + (load - ctl) * alphaCtl;
    atl = atl + (load - atl) * alphaAtl;
    const tsb = ctl - atl;

    series.push({ date: iso, load, ctl, atl, tsb });

    cursor.setDate(cursor.getDate() + 1);
  }

  return series;
}

/** Rebuild the dependent CTL/ATL/TSB tail after a revisioned workout
 * changes membership or date. Reuse only a contiguous, unchanged prefix from
 * the same seed day. A caller supplies the earliest affected local day. */
export function recomputeLoadEwmaWindow(
  dailyMap: Map<string, DailyLoad>,
  previous: LoadEwmaPoint[],
  seedStart: Date,
  endDate: Date,
  affectedFrom: string,
): LoadEwmaPoint[] {
  const prefix: LoadEwmaPoint[] = [];
  const cursor = startOfLocalDay(seedStart);
  const end = startOfLocalDay(endDate);
  for (const point of previous) {
    if (cursor > end) break;
    const day = toLocalIsoDate(cursor);
    if (day >= affectedFrom || point.date !== day || point.load !== (dailyMap.get(day)?.totalLoad ?? 0)) break;
    prefix.push(point);
    cursor.setDate(cursor.getDate() + 1);
  }
  return [...prefix, ...buildLoadEwmaSeries(dailyMap, cursor, end, prefix.at(-1))];
}

function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// ─── Self-relative context helpers ──────────────────────────────────────────
//
// These power the "vs your own history" framing on Personal Insights. Every
// helper here is intentionally pure and percentile/range-based — none of it
// references population norms or peer comparisons.

/**
 * Value of a CTL/ATL/TSB field N weeks before the latest series point.
 * Returns null when the series is shorter than the requested lookback.
 */
export function valueNWeeksAgo(
  series: LoadEwmaPoint[],
  weeksAgo: number,
  field: "ctl" | "atl" | "tsb" = "ctl"
): number | null {
  if (series.length === 0 || weeksAgo < 0) return null;
  const idx = series.length - 1 - weeksAgo * 7;
  if (idx < 0) return null;
  const point = series[idx];
  return point[field];
}

export type TrendDirection = "up" | "down" | "flat";

export interface Trend {
  /** Signed percentage change (current − past) / past × 100. */
  pct: number;
  direction: TrendDirection;
}

/**
 * Trend from `past` to `current`. Flat band ±3% to avoid noisy ▲/▼ flicker.
 * Returns null when either value is non-finite or `past` is ≤ 0
 * (no baseline to compare against).
 */
export function trendVsPast(current: number, past: number): Trend | null {
  if (!isFinite(current) || !isFinite(past) || past <= 0) return null;
  const pct = ((current - past) / past) * 100;
  let direction: TrendDirection;
  if (pct > 3) direction = "up";
  else if (pct < -3) direction = "down";
  else direction = "flat";
  return { pct, direction };
}

export interface RangePosition {
  min: number;
  max: number;
  /** Where `current` sits in [min, max] as a 0..1 fraction. */
  pct: number;
  /** Plain-language band derived from `current`'s percentile in `values`. */
  label: string;
}

/**
 * Where `current` sits inside the historical `values` distribution. Labels by
 * percentile rank, using thresholds the spec calls out:
 *   ≥85 → "near your high"
 *   ≤15 → "near your low"
 *   40–60 → "mid-range for you"
 *   otherwise → "above/below your typical"
 *
 * Returns null when `values` is empty (no baseline).
 */
export function rangePosition(
  current: number,
  values: number[]
): RangePosition | null {
  if (values.length === 0 || !isFinite(current)) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const pct = span > 0 ? (current - min) / span : 0.5;

  const sorted = [...values].sort((a, b) => a - b);
  const below = sorted.filter((v) => v < current).length;
  const percentile = (below / sorted.length) * 100;

  let label: string;
  if (percentile >= 85) label = "near your high";
  else if (percentile <= 15) label = "near your low";
  else if (percentile >= 40 && percentile <= 60) label = "mid-range for you";
  else if (percentile > 60) label = "above your typical";
  else label = "below your typical";

  return { min, max, pct: Math.max(0, Math.min(1, pct)), label };
}

export interface TypicalLoad {
  median: number;
  p25: number;
  p75: number;
  min: number;
  max: number;
}

/**
 * Quartile summary of a per-session load distribution. Used to anchor the
 * "Your Typical Load" card on Personal Insights.
 *
 * Linear interpolation between order statistics (same convention as numpy's
 * default "linear" method). Returns null when the input is empty.
 */
export function typicalLoad(sessionLoads: number[]): TypicalLoad | null {
  if (sessionLoads.length === 0) return null;
  const sorted = [...sessionLoads].sort((a, b) => a - b);
  function quantile(p: number): number {
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }
  return {
    median: quantile(0.5),
    p25: quantile(0.25),
    p75: quantile(0.75),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}
