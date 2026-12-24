import type { TargetHeartRate } from "@/types/plan";
import {
  evaluateHrTarget,
  formatHrActualLabel,
  formatHrTarget,
} from "@/utils/hrTarget";
import s from "@/components/detail/detail.module.css";

interface HrTargetCardProps {
  target: TargetHeartRate;
  /** The run's whole-run average HR. */
  avgHr: number | null | undefined;
  /** Workout (tempo): label the figure as the whole-run average. */
  isWholeRunWorkout: boolean;
  /** Share of valid time above the literal cap; null hides the row. */
  timeAbove: { pct: number; capBpm: number } | null;
  /** Show a small skeleton while the hrStream read is in flight. */
  timeAboveLoading: boolean;
}

/**
 * "Heart rate vs target" card for Run detail. Status wording is the same as the
 * Plans chip (`formatHrActualLabel`) and is judged only by `evaluateHrTarget`
 * (2 bpm grace on the rounded whole-run average). The words — not the color —
 * carry the meaning. Time above the cap is the LITERAL cap, no grace.
 */
export function HrTargetCard({
  target,
  avgHr,
  isWholeRunWorkout,
  timeAbove,
  timeAboveLoading,
}: HrTargetCardProps) {
  const result = evaluateHrTarget(target, avgHr);
  const label = formatHrActualLabel(result);
  const abovePct = timeAbove ? Math.min(100, Math.max(0, Math.round(timeAbove.pct))) : 0;
  const underPct = 100 - abovePct;

  return (
    <section
      data-testid="hr-target-card"
      aria-label="Heart rate vs target"
      className={s.card}
    >
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>Heart rate vs target</h2>
        {label ? (
          <span
            data-testid="hr-target-status"
            data-hr-status={result.status}
            className={`${s.badge} ${
              result.status === "on-target"
                ? `${s.badgeSuccess} text-success`
                : `${s.badgeWarning} text-warning`
            }`}
          >
            {label}
          </span>
        ) : (
          <span data-testid="hr-target-status" className={s.caption}>
            No average heart rate recorded
          </span>
        )}
      </div>

      <div className={s.metrics}>
        <div className={s.metric}>
          <span className={s.metricLabel}>Target</span>
          <span className={s.metricValue}>
            {formatHrTarget(target)}
            <span className={s.metricUnit}>bpm</span>
          </span>
        </div>
        <div className={s.metric}>
          <span className={s.metricLabel}>Your average</span>
          <span className={s.metricValue}>
            {result.avgBpm != null ? result.avgBpm : "—"}
            {result.avgBpm != null && <span className={s.metricUnit}>bpm</span>}
          </span>
        </div>
      </div>

      {isWholeRunWorkout && (
        <p className={s.caption}>
          Whole-run average (incl. warm-up/cool-down)
        </p>
      )}

      {timeAboveLoading && !timeAbove && (
        <div
          data-testid="hr-time-above-skeleton"
          className="h-5 rounded-lg bg-surface animate-pulse"
        />
      )}

      {timeAbove && (
        <div data-testid="hr-time-above" className={s.divider}>
          <div
            role="img"
            aria-label={`${underPct}% of time under ${timeAbove.capBpm}, ${abovePct}% above`}
            className="flex h-2 rounded-full overflow-hidden bg-border"
          >
            <div data-testid="hr-time-under-bar" className="h-full bg-success" style={{ width: `${underPct}%` }} />
            <div data-testid="hr-time-above-bar" className="h-full bg-warning" style={{ width: `${abovePct}%` }} />
          </div>
          <p className="mt-2 text-xs text-textSecondary tabular-nums">
            {underPct}% of time under {timeAbove.capBpm} · {abovePct}% above
          </p>
        </div>
      )}
    </section>
  );
}
