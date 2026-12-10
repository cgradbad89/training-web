import { currentWorkoutCalculation, type RevisionedCalculation, type WorkoutCalculationInputs } from "./workoutCalculationCache";
/**
 * Mile-split cache codec — converts between the `mileSplits` subcollection
 * docs and the in-memory MileSplit shape.
 *
 * The subcollection is iOS-written with per-mile HR only ({mile, avgBpm,
 * sampleCount}). The web app EXTENDS those docs (merge write, never replacing
 * iOS fields) with the route-derived values it previously recomputed from the
 * full GPS route on every view: distanceMiles, paceSecPerMile, isPartial, and
 * basisTotalMiles (the authoritative run distance the split was computed
 * against — a distance override invalidates the cache so splits are
 * recomputed under the new total).
 *
 * Docs are merged BY THE `mile` FIELD, not by doc ID: iOS doc IDs are opaque,
 * and web-created docs (for runs iOS wrote no HR splits for) use `mile_<n>`.
 * Merging by mile keeps the reader correct even if both writers ever produce
 * a doc for the same mile.
 */

import { type MileSplitDoc } from "@/utils/mileSplitsCache";
import { type MileSplit } from "@/utils/mileSplits";
import {
  basisBelowExpected,
  expectedRoutePointCount,
  legacySplitsPlausible,
} from "@/utils/routeCacheFreshness";

/** Same reliability gate the run-detail page applies to iOS per-mile HR. */
const MIN_HR_SAMPLE_COUNT = 2;

/** Tolerance when comparing the cached basis total to the current distance. */
const TOTAL_MILES_EPSILON = 0.005;

interface MergedMileRow {
  mile: number;
  distanceMiles?: number;
  paceSecPerMile?: number;
  gapSecPerMile?: number;
  isPartial?: boolean;
  basisTotalMiles?: number;
  /** Route points the cached values were computed from (absent = legacy). */
  basisRoutePointCount?: number;
  avgBpm?: number;
}

/** What the caller knows about the parent workout, for the point-count
 *  freshness contract (see routeCacheFreshness.ts). Omitted/unknown ⇒ the
 *  cache is judged by the distance basis alone, exactly as before. */
export interface SplitCacheFreshnessOptions {
  /** The parent's iOS-written route document count. */
  routePointCount?: number | null;
  /** The workout's duration, for the legacy-cache plausibility check. */
  durationSeconds?: number;
}

/**
 * True when the cached rows were computed from fewer route points than the
 * parent now reports. Stamped rows compare their recorded basis; unstamped
 * (legacy) rows are checked for plausibility, because their route extent was
 * never recorded.
 */
function rowsStaleForRoute(
  rows: MergedMileRow[],
  opts: SplitCacheFreshnessOptions | undefined
): boolean {
  const expected = expectedRoutePointCount(opts);
  if (expected == null) return false;
  let anyUnstamped = false;
  for (const r of rows) {
    if (r.basisRoutePointCount === undefined) {
      anyUnstamped = true;
    } else if (basisBelowExpected(r.basisRoutePointCount, expected)) {
      return true;
    }
  }
  if (!anyUnstamped) return false;
  const splits = rows
    .filter((r) => r.paceSecPerMile != null && r.distanceMiles != null)
    .map((r) => ({
      paceSecPerMile: r.paceSecPerMile as number,
      segmentMiles: r.distanceMiles as number,
    }));
  return !legacySplitsPlausible(splits, opts?.durationSeconds);
}

function asFiniteNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** Collapse subcollection docs into one row per mile (fields merged). */
function mergeByMile(docs: MileSplitDoc[]): Map<number, MergedMileRow> {
  const byMile = new Map<number, MergedMileRow>();
  for (const d of docs) {
    const mile = asFiniteNumber(d.mile);
    if (mile == null || mile < 1 || !Number.isInteger(mile)) continue;
    const row = byMile.get(mile) ?? { mile };

    const dist = asFiniteNumber(d.distanceMiles);
    const pace = asFiniteNumber(d.paceSecPerMile);
    const gap = asFiniteNumber(d.gapSecPerMile);
    const basis = asFiniteNumber(d.basisTotalMiles);
    const pointBasis = asFiniteNumber(d.basisRoutePointCount);
    if (pointBasis != null) row.basisRoutePointCount = pointBasis;
    if (dist != null) row.distanceMiles = dist;
    if (pace != null) row.paceSecPerMile = pace;
    if (gap != null) row.gapSecPerMile = gap;
    if (basis != null) row.basisTotalMiles = basis;
    if (typeof d.isPartial === "boolean") row.isPartial = d.isPartial;

    const avgBpm = asFiniteNumber(d.avgBpm);
    const sampleCount = asFiniteNumber(d.sampleCount);
    if (
      avgBpm != null &&
      sampleCount != null &&
      sampleCount >= MIN_HR_SAMPLE_COUNT
    ) {
      row.avgBpm = avgBpm;
    }
    byMile.set(mile, row);
  }
  return byMile;
}

/**
 * Rebuild MileSplit[] from cached subcollection docs.
 *
 * Returns null (cache miss → caller computes from raw route points and writes
 * back) unless EVERY mile 1..N is present with finite distance + pace AND the
 * cached basis total matches `currentTotalMiles` (so an edited distance
 * override forces a recompute). avgBpm is merged in from the same docs.
 */
export function splitsFromCachedDocs(
  docs: MileSplitDoc[],
  currentTotalMiles: number,
  freshness?: SplitCacheFreshnessOptions
): MileSplit[] | null {
  const byMile = mergeByMile(docs);
  if (byMile.size === 0) return null;

  const maxMile = Math.max(...byMile.keys());
  const splits: MileSplit[] = [];

  for (let mile = 1; mile <= maxMile; mile++) {
    const row = byMile.get(mile);
    if (
      !row ||
      row.distanceMiles == null ||
      row.distanceMiles <= 0 ||
      row.paceSecPerMile == null ||
      row.paceSecPerMile < 0 ||
      row.basisTotalMiles == null
    ) {
      return null; // not (fully) cached — fall back to raw computation
    }
    if (Math.abs(row.basisTotalMiles - currentTotalMiles) > TOTAL_MILES_EPSILON) {
      return null; // stale basis (e.g. distance override changed)
    }
    splits.push({
      mile,
      segmentMiles: row.distanceMiles,
      paceSecPerMile: row.paceSecPerMile,
      isPartial: row.isPartial ?? (mile === maxMile && row.distanceMiles < 0.995),
      avgBpm: row.avgBpm,
    });
  }

  // Computed from fewer route points than the parent now has (or an
  // implausible legacy cache): a cache miss, so the caller recomputes.
  if (rowsStaleForRoute([...byMile.values()], freshness)) return null;

  return splits;
}

/**
 * Per-mile grade-adjusted pace (sec/mi), index = mile-1, from the cached
 * subcollection docs — the companion to {@link splitsFromCachedDocs} for the
 * Mile Splits table's GAP column and the run-detail route-fetch gate.
 *
 * Returns null (cache miss → caller computes from raw route points and writes
 * back) unless EVERY mile 1..N present in the docs carries a finite
 * gapSecPerMile AND the cached basis total matches `currentTotalMiles` (so an
 * edited distance override forces a recompute). A gap of exactly 0 (an all-
 * stopped mile) counts as cached and renders "—" downstream.
 */
export function cachedGapPerMile(
  docs: MileSplitDoc[],
  currentTotalMiles: number,
  freshness?: SplitCacheFreshnessOptions
): number[] | null {
  const byMile = mergeByMile(docs);
  if (byMile.size === 0) return null;

  const maxMile = Math.max(...byMile.keys());
  const gaps: number[] = [];
  for (let mile = 1; mile <= maxMile; mile++) {
    const row = byMile.get(mile);
    if (
      !row ||
      row.gapSecPerMile == null ||
      row.gapSecPerMile < 0 ||
      row.basisTotalMiles == null
    ) {
      return null; // not (fully) cached — fall back to raw computation
    }
    if (
      Math.abs(row.basisTotalMiles - currentTotalMiles) > TOTAL_MILES_EPSILON
    ) {
      return null; // stale basis (e.g. distance override changed)
    }
    gaps.push(row.gapSecPerMile);
  }
  if (rowsStaleForRoute([...byMile.values()], freshness)) return null;
  return gaps;
}

/** A whole revisioned split set replaces its predecessor. A shorter stream
 * can never leave older rows behind under the current generation. */
export function currentRevisionedMileSplits(
  cache: RevisionedCalculation<MileSplit[]> | undefined, inputs: WorkoutCalculationInputs,
) {
  return currentWorkoutCalculation(cache, inputs)?.value ?? null;
}

export interface MileSplitCacheWrite {
  docId: string;
  data: {
    mile: number;
    distanceMiles: number;
    paceSecPerMile: number;
    gapSecPerMile: number;
    isPartial: boolean;
    basisTotalMiles: number;
    /** Route points the values were computed from (stamped only when known). */
    basisRoutePointCount?: number;
  };
}

/**
 * The merge writes that persist freshly computed splits back onto the
 * subcollection. A mile that already has an iOS doc reuses that doc's ID
 * (merge write preserves avgBpm/sampleCount); a mile with no doc gets a
 * deterministic `mile_<n>` ID. Returns [] when there is nothing valid to
 * write (empty splits — never persists an empty marker).
 *
 * `gapPerMile` (index = mile-1, from computeRunGap.perMileGapSecPerMile) is
 * persisted alongside distance/pace under the SAME basisTotalMiles, so a
 * distance override invalidates the cached GAP in lockstep with pace. A mile
 * with no gap entry (or a non-finite one) is written as 0 → renders "—".
 */
export function mileSplitCacheWrites(
  splits: MileSplit[],
  gapPerMile: number[],
  existingDocs: MileSplitDoc[],
  authoritativeTotalMiles: number,
  basisRoutePointCount?: number
): MileSplitCacheWrite[] {
  if (splits.length === 0) return [];

  // First existing doc per mile wins as the merge target.
  const docIdByMile = new Map<number, string>();
  for (const d of existingDocs) {
    const mile = asFiniteNumber(d.mile);
    if (mile != null && !docIdByMile.has(mile)) docIdByMile.set(mile, d.id);
  }

  return splits
    .filter(
      (s) =>
        Number.isFinite(s.paceSecPerMile) &&
        s.paceSecPerMile >= 0 &&
        Number.isFinite(s.segmentMiles) &&
        s.segmentMiles > 0
    )
    .map((s) => {
      const g = gapPerMile[s.mile - 1];
      return {
        docId: docIdByMile.get(s.mile) ?? `mile_${s.mile}`,
        data: {
          mile: s.mile,
          distanceMiles: s.segmentMiles,
          paceSecPerMile: s.paceSecPerMile,
          gapSecPerMile: Number.isFinite(g) && g >= 0 ? g : 0,
          isPartial: s.isPartial,
          basisTotalMiles: authoritativeTotalMiles,
          ...(basisRoutePointCount != null &&
          Number.isSafeInteger(basisRoutePointCount) &&
          basisRoutePointCount > 0
            ? { basisRoutePointCount }
            : {}),
        },
      };
    });
}
