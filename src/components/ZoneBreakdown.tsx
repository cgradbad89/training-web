"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { DetailZoneBars } from "@/components/detail/DetailPrimitives";
import s from "@/components/detail/detail.module.css";
import type { GeometryPoint } from "@/types/workoutDetail";
import type { HRStreamSample } from "@/services/hrStream";
import { computeHrZonesFromStream } from "@/components/detail/detailHelpers";
import {
  paceZoneRanges,
  type PaceZoneRange,
} from "@/utils/zones";
import {
  computeHrZonesFromPoints,
  computePaceZonesFromPoints,
  zoneBreakdownMatchesHrModel,
  type ZoneBreakdownCache,
} from "@/utils/zoneBreakdown";
import { formatDuration, formatPace } from "@/utils/pace";

interface ZoneBreakdownProps {
  points: GeometryPoint[];
  /** Undefined selects native route HR. Null means no settled HR evidence. */
  recordedHr?: HRStreamSample[] | null;
  hasRoute: boolean;
  maxHR: number;
  /** Resting HR; with maxHR it defines the HR-reserve zone cuts. */
  restingHR: number;
  thresholdPaceSecPerMile?: number | null;
  /** Cached zone breakdown. When present and its basis (HR-zone model, maxHR,
   *  restingHR / threshold pace) still matches, its buckets are used verbatim so the component renders
   *  without route points; otherwise the zones are computed from `points`. */
  cache?: ZoneBreakdownCache;
  samplesLoading?: boolean;
}

function formatPaceRange(range: PaceZoneRange): string {
  if (range.minPaceSecPerMile == null && range.maxPaceSecPerMile != null) {
    return `faster than ${formatPace(range.maxPaceSecPerMile)} /mi`;
  }
  if (range.maxPaceSecPerMile == null && range.minPaceSecPerMile != null) {
    return `slower than ${formatPace(range.minPaceSecPerMile)} /mi`;
  }
  if (range.minPaceSecPerMile != null && range.maxPaceSecPerMile != null) {
    return `${formatPace(range.minPaceSecPerMile)}–${formatPace(
      range.maxPaceSecPerMile
    )} /mi`;
  }
  return "—";
}

export function ZoneBreakdown({
  points,
  recordedHr,
  hasRoute,
  maxHR,
  restingHR,
  thresholdPaceSecPerMile,
  cache,
  samplesLoading = false,
}: ZoneBreakdownProps) {
  // Prefer the cached buckets when their basis still matches the current
  // settings (so the component needs no route points); otherwise compute from
  // `points` via the SAME pure functions the cache was built with.
  const stream = useMemo(() => computeHrZonesFromStream(recordedHr, maxHR, restingHR),
    [recordedHr, maxHR, restingHR]);
  const hrZones = useMemo(() => {
    if (recordedHr !== undefined) return stream?.zones ?? [];
    const anchors = { maxHr: maxHR, restingHr: restingHR };
    if (cache && zoneBreakdownMatchesHrModel(cache, anchors)) {
      return cache.hrZones;
    }
    return computeHrZonesFromPoints(points, anchors);
  }, [cache, points, maxHR, restingHR, recordedHr, stream]);

  const showPaceZones = hasRoute && (points.length > 1 || Boolean(cache));

  const hrCard = (
    <section aria-label="Heart Rate Zones" className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>HR reserve zones</h2>
      </div>
      {hrZones.length > 0 ? (
        <>
          <DetailZoneBars zones={hrZones} formatTime={formatDuration} />
          <p className={s.caption}>
            {stream && (formatDuration(stream.observedSeconds) + " covered · ")}
            max HR {Math.round(maxHR)} bpm, resting {Math.round(restingHR)} bpm, % of HR reserve
          </p>
        </>
      ) : (
        <div className={s.insetNotice}>
          {samplesLoading
            ? "Loading recorded heart-rate samples…"
            : "Time in heart-rate zones is unavailable for this run."}
        </div>
      )}
    </section>
  );

  if (!showPaceZones) return hrCard;

  return (
    <div className={s.twoCol}>
      {hrCard}
      <PaceZones
        points={points}
        thresholdPaceSecPerMile={thresholdPaceSecPerMile}
        cache={cache}
      />
    </div>
  );
}

function PaceZones({ points, thresholdPaceSecPerMile, cache }: Pick<
  ZoneBreakdownProps, "points" | "thresholdPaceSecPerMile" | "cache"
>) {
  const paceZones = useMemo(() => {
    const threshold = thresholdPaceSecPerMile ?? null;
    if (cache && cache.thresholdPaceSecPerMile === threshold) {
      return cache.paceZones;
    }
    return computePaceZonesFromPoints(points, threshold);
  }, [cache, points, thresholdPaceSecPerMile]);

  const hasThresholdPace =
    thresholdPaceSecPerMile != null &&
    isFinite(thresholdPaceSecPerMile) &&
    thresholdPaceSecPerMile > 0;

  const paceRanges = useMemo(
    () => hasThresholdPace ? paceZoneRanges(thresholdPaceSecPerMile) : [],
    [hasThresholdPace, thresholdPaceSecPerMile]
  );

  const paceZoneBuckets = paceZones.map((zone) => ({
    zone: zone.zone,
    label: `Z${zone.zone} ${zone.label}`,
    seconds: zone.secondsInZone,
    pct: zone.percent,
  }));

  return (
    <section aria-label="Pace Zones" className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>
          <span>Pace zones</span>
          {hasThresholdPace && (
            <InfoTooltip
              ariaLabel="About Pace Zones"
              widthPx={320}
              content={
                <div>
                  <p className="mb-2">
                    Based on your threshold pace of{" "}
                    {formatPace(thresholdPaceSecPerMile)} /mi:
                  </p>
                  <ul className="space-y-1">
                    {paceRanges.map((range) => (
                      <li key={range.zone} className="flex gap-1">
                        <span className="font-medium text-textPrimary">
                          {range.label}:
                        </span>
                        <span>{formatPaceRange(range)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              }
            />
          )}
        </h2>
      </div>

      {hasThresholdPace && paceZoneBuckets.length > 0 ? (
        <>
          <DetailZoneBars zones={paceZoneBuckets} formatTime={formatDuration} />
          <p className={s.caption}>
            Threshold pace {formatPace(thresholdPaceSecPerMile)} /mi
          </p>
        </>
      ) : hasThresholdPace ? (
        <div className={s.insetNotice}>
          Pace zone data is unavailable for this run.
        </div>
      ) : (
        <div className={s.insetNotice}>
          Set your threshold pace to see pace zones.{" "}
          <Link href="/settings" className={s.linkBtn}>
            Open settings
          </Link>
        </div>
      )}
    </section>
  );
}
