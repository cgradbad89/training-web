"use client";

import React, { type ReactNode } from "react";
import s from "./detail.module.css";

export type DetailBadgeTone = "neutral" | "primary" | "success" | "warning" | "danger";

const BADGE_CLASS: Record<DetailBadgeTone, string> = {
  neutral: s.badgeNeutral,
  primary: s.badgePrimary,
  success: s.badgeSuccess,
  warning: s.badgeWarning,
  danger: s.badgeDanger,
};

export function DetailBadge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: DetailBadgeTone;
}) {
  return <span className={`${s.badge} ${BADGE_CLASS[tone]}`}>{children}</span>;
}

export function DetailCard({
  title,
  headingLevel = 2,
  action,
  ariaLabel,
  children,
  className,
}: {
  title?: ReactNode;
  headingLevel?: 2 | 3;
  action?: ReactNode;
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <section
      aria-label={ariaLabel}
      className={className ? `${s.card} ${className}` : s.card}
    >
      {(title != null || action != null) && (
        <div className={s.cardHead}>
          {title != null && <Heading className={s.cardTitle}>{title}</Heading>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function DetailMetric({
  label,
  value,
  unit,
  sublabel,
  unavailable,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  sublabel?: ReactNode;
  unavailable?: boolean;
}) {
  return (
    <div className={s.metric}>
      <span className={s.metricLabel}>{label}</span>
      <div className={unavailable ? `${s.metricValue} ${s.metricValueMuted}` : s.metricValue}>
        <span>{value}</span>
        {unit && <span className={s.metricUnit}>{unit}</span>}
      </div>
      {sublabel && <span className={s.metricSub}>{sublabel}</span>}
    </div>
  );
}

export function DetailLine({
  label,
  value,
}: {
  label: ReactNode;
  value: ReactNode;
}) {
  return (
    <div className={s.line}>
      <span className={s.lineLabel}>{label}</span>
      <span className={s.lineValue}>{value}</span>
    </div>
  );
}

export interface DetailZoneRow {
  zone: number;
  label: string;
  seconds: number;
  pct: number;
}

const DETAIL_ZONE_COLORS = [
  "var(--color-chart-success)",
  "var(--color-chart-cyan)",
  "var(--color-chart-warning)",
  "var(--color-chart-orange)",
  "var(--color-chart-hr)",
];

export function DetailZoneBars({
  zones,
  formatTime,
}: {
  zones: DetailZoneRow[];
  formatTime: (seconds: number) => string;
}) {
  return (
    <div className={s.zoneList}>
      {zones.map((z, i) => {
        const pctWidth = Math.max(0, Math.min(100, z.pct));
        const color = DETAIL_ZONE_COLORS[i % DETAIL_ZONE_COLORS.length];
        const summary = `${z.label}: ${formatTime(z.seconds)} (${z.pct.toFixed(0)}%)`;
        return (
          <div key={z.zone} className={s.zoneRow} title={summary}>
            <div className={s.zoneRowHead}>
              <span className={s.zoneRowLabel}>{z.label}</span>
              <span className={s.zoneRowValue}>
                {formatTime(z.seconds)} · {z.pct.toFixed(0)}%
              </span>
            </div>
            <div className={s.zoneTrack} aria-hidden="true">
              <div
                className={s.zoneFill}
                style={{ width: `${pctWidth}%`, backgroundColor: color }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
