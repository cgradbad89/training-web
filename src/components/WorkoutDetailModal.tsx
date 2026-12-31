"use client";

import { buildDeployment } from "@/lib/deployment";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { useAuth, type AuthState } from "@/hooks/useAuth";
import type { DetailIdentity } from "@/types/workoutDetail";
import { garminSettledProjection } from "@/services/garminSyncClient";
import { settledGarminIdentity } from "@/utils/garminWorkout";
import { requiresPublishedDetail } from "@/utils/workoutAnalysisRevision";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Flame,
  AlertTriangle,
  Pencil,
  Trash2,
} from "lucide-react";
import { isManualActivity, type HealthWorkout } from "@/types/healthWorkout";
import { ManualActivityModal } from "@/components/manualActivity/ManualActivityModal";
import { ManualSourceBadge } from "@/components/manualActivity/ManualSourceBadge";
import { GuardedManualDelete } from "@/components/manualActivity/GuardedManualDelete";
import { guardedManualActivity, useManualActivityActions } from "@/hooks/useManualActivityActions";
import { SAVE_UNCONFIRMED, useSaveWithFeedback } from "@/hooks/useSaveWithFeedback";
import { workoutTitle } from "@/components/activities/activityPresentation";
import { type WorkoutOverride } from "@/types/workoutOverride";
import { formatDuration, formatMiles, formatPace } from "@/utils/pace";
import {
  excludeWorkout,
  restoreWorkout,
} from "@/services/workoutOverrides";
import { fetchHRStream, type HRStreamSample } from "@/services/hrStream";
import dynamic from "next/dynamic";
import { type Plan } from "@/types/plan";
import { keepActivityDialogFocus, useActivityDialogFocus } from "@/components/ui/redesign/weekly/useActivityDialogFocus";
import { buildHRChartData, HR_CHART_MAX_HR, HR_CHART_MIN_HR } from "@/utils/workoutHRChart";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";
import {
  DetailBadge,
  DetailCard,
  DetailLine,
  DetailMetric,
  DetailZoneBars,
} from "@/components/detail/DetailPrimitives";
import {
  classifyWorkoutDetailCategory,
  computeHrZonesFromStream,
  computeWorkoutWeeklyContribution,
  resolveDetailTrainingLoad,
  resolveWorkoutPlanAssociation,
} from "@/components/detail/detailHelpers";
import s from "@/components/detail/detail.module.css";

// Lazy-load the Recharts HR chart (client-only) so opening the workout modal
// doesn't pull Recharts into the initial bundle of routes that render it.
const WorkoutHRChart = dynamic(() => import("@/components/WorkoutHRChart"), {
  ssr: false,
  loading: () => <ChartSkeleton height={220} />,
});

type SamplesProps = { maxHr: number; restingHr: number };

function SampleDisplay({ samples, loading, retry, startMs, maxHr, restingHr }: SamplesProps & {
  samples?: HRStreamSample[] | null;
  loading?: boolean;
  retry?: () => void;
  startMs?: number;
}) {
  const data = useMemo(() => {
    if (!samples) return [];
    if (startMs === undefined) return buildHRChartData(samples);
    // Already qualified, in source order. Stride decimation can drop a one-second peak.
    return samples.map(({ timestamp, hr }) => ({ timeSec: (Date.parse(timestamp) - startMs) / 1000, hr }));
  }, [samples, startMs]);
  const streamZones = useMemo(
    () => computeHrZonesFromStream(samples, maxHr, restingHr),
    [samples, maxHr, restingHr]
  );
  if (data.length < 2) return (
    <div className={s.insetNotice} role={samples === null ? "alert" : "status"}>
      {loading ? "Loading recorded heart-rate samples…"
        : samples === null ? "Recorded heart-rate samples could not be loaded."
        : "Heart-rate trace unavailable for this recording."}
      {samples === null && retry && (
        <button type="button" className={s.btn} onClick={retry}>Retry heart-rate samples</button>
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-4">
      <WorkoutHRChart data={data} recorded={startMs !== undefined} />
      {streamZones ? (
        <div className={s.divider}>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="m-0 text-sm font-semibold text-textPrimary">HR reserve zones</h4>
            <span className={s.caption}>
              {formatDuration(Math.round(streamZones.observedSeconds))} covered · max HR {Math.round(maxHr)} bpm, resting {Math.round(restingHr)} bpm
            </span>
          </div>
          <DetailZoneBars zones={streamZones.zones} formatTime={formatDuration} />
        </div>
      ) : startMs !== undefined && <p className={s.caption}>HR reserve zone time unavailable.</p>}
    </div>
  );
}

function GarminSamples({ workout, userId, ...anchors }: SamplesProps & {
  workout: HealthWorkout;
  userId: string;
}) {
  const { user, authorizationStatus, sessionEpoch, isSessionCurrent } = useAuth();
  const identity = settledGarminIdentity(workout);
  const [attempt, setAttempt] = useState(0);
  if (!identity || authorizationStatus !== "authorized" || user?.uid !== userId || !isSessionCurrent(sessionEpoch)) {
    return <SampleDisplay {...anchors} />;
  }
  // A new key discards even an already resolved trace before the next paint.
  return <SettledSamples {...anchors} user={user} identity={identity}
    key={JSON.stringify([userId, sessionEpoch, identity, +workout.startDate, +workout.endDate, attempt])}
    sessionEpoch={sessionEpoch} isSessionCurrent={isSessionCurrent}
    startMs={+workout.startDate} endMs={+workout.endDate} retry={() => setAttempt(n => n + 1)} />;
}

function SettledSamples({ user, identity, sessionEpoch, isSessionCurrent, startMs, endMs, ...display }:
  SamplesProps & Pick<AuthState, "sessionEpoch" | "isSessionCurrent"> & {
    user: NonNullable<AuthState["user"]>;
    identity: DetailIdentity;
    startMs: number;
    endMs: number;
    retry: () => void;
  }) {
  const [samples, setSamples] = useState<HRStreamSample[] | null>();
  const { workoutId, activeGeneration, publicationRevision } = identity;
  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && isSessionCurrent(sessionEpoch);
    const request = { workoutId, activeGeneration, publicationRevision };
    garminSettledProjection(user, request, controller.signal).then(({ projection }) => {
      if (!current()) return;
      const stream = projection.hrStream;
      if (stream.status === "unavailable") return setSamples([]);
      if (stream.status !== "available" || !Array.isArray(stream.values)) throw Error();
      let previous = -Infinity;
      const valid = stream.values.filter(({ timestamp, hr }) => {
        const ms = Date.parse(timestamp);
        if (!Number.isFinite(ms) || new Date(ms).toISOString() !== timestamp || ms < previous ||
            !Number.isFinite(hr) || hr <= 0) throw Error();
        previous = ms;
        return ms >= startMs && ms <= endMs && hr >= HR_CHART_MIN_HR && hr <= HR_CHART_MAX_HR;
      });
      setSamples(valid.length > 1 && valid[0].timestamp !== valid.at(-1)?.timestamp ? valid : []);
    }).catch(() => { if (current()) setSamples(null); });
    return () => controller.abort();
  }, [user, sessionEpoch, isSessionCurrent, workoutId, activeGeneration, publicationRevision, startMs, endMs]);
  return <SampleDisplay {...display} startMs={startMs} samples={samples} loading={samples === undefined} />;
}

interface WorkoutDetailModalProps {
  workout: HealthWorkout;
  override: WorkoutOverride | null;
  userId: string;
  maxHr: number;
  restingHr: number;
  onClose: () => void;
  onExcludeChange: (workoutId: string, persisted: WorkoutOverride | null) => void;
  /** Optional already-loaded effective workouts from the calling view (no extra reads). */
  effectiveWorkouts?: HealthWorkout[];
  /** Optional already-loaded plans from the calling view (no extra reads). */
  plans?: Plan[];
}

export function WorkoutDetailModal({
  workout: workoutProp,
  override,
  userId,
  maxHr,
  restingHr,
  onClose,
  onExcludeChange,
  effectiveWorkouts,
  plans,
}: WorkoutDetailModalProps) {
  const dialog = useRef<HTMLDivElement>(null);
  useActivityDialogFocus(true, dialog);
  const [showConfirm, setShowConfirm] = useState(false);
  const saved = {
    message: SAVE_UNCONFIRMED,
    onSaved: (persisted: WorkoutOverride | null, workoutId: string) => {
      onExcludeChange(workoutId, persisted);
      setShowConfirm(false);
      onClose();
    },
  };
  const exclude = useSaveWithFeedback<string, WorkoutOverride | null>((id) => excludeWorkout(userId, id), saved);
  const restore = useSaveWithFeedback<string, WorkoutOverride | null>((id) => restoreWorkout(userId, id), saved);
  const saving = exclude.saving || restore.saving;
  // Closing during a save would hide its failure.
  function close() {
    if (!saving) onClose();
  }
  // The caller may still hold the selected row and its previous override.
  // Bridge until a new prop arrives; never pin this readback over later
  // authoritative override changes or carry it between owner/workout scopes.
  const [edited, setEdited] = useState<{
    owner: string;
    workout: HealthWorkout;
    readback?: { replaced: WorkoutOverride | null; value: WorkoutOverride | null };
  } | null>(null);
  const sameSelection = edited?.owner === userId && edited.workout.workoutId === workoutProp.workoutId;
  // Calendar and dashboard can retain a selected object across history refreshes.
  const currentSelection = workoutProp.sourceProvider === "garmin" && workoutProp.publicationStatus === "published"
    && effectiveWorkouts && !override?.isExcluded
    ? effectiveWorkouts.find(row => row.workoutId === workoutProp.workoutId && row.sourceProvider === "garmin")
    : workoutProp;
  const workout = sameSelection ? edited.workout : currentSelection ?? workoutProp;
  const readback = sameSelection ? edited.readback : undefined;
  if (edited && !sameSelection) setEdited(null);
  else if (edited && readback && override !== readback.replaced) {
    setEdited({ ...edited, readback: undefined });
  }
  const effectiveOverride = readback && override === readback.replaced ? readback.value : override;
  const isExcluded = effectiveOverride?.isExcluded === true;
  const isManual = isManualActivity(workout);
  const title = workout.isRunLike && !isManual ? workout.displayType : workoutTitle(workout);
  const { remove: removeManualActivity } = useManualActivityActions();
  const [isEditingManual, setIsEditingManual] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Prevent background body scrolling while the modal is open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // Use only the existing per-workout stream, with its published-detail guard.
  const [hrStream, setHrStream] = useState<{
    userId: string;
    workoutId: string;
    samples: HRStreamSample[] | null;
  } | null>(null);
  const canReadHrStream = workout.hasHRStream === true && !requiresPublishedDetail(workout);
  useEffect(() => {
    if (!canReadHrStream) return;
    let alive = true;
    fetchHRStream(userId, workout.workoutId)
      .then((samples) => {
        if (alive) setHrStream({ userId, workoutId: workout.workoutId, samples });
      })
      .catch((error) => {
        if (!alive) return;
        console.error("Failed to load HR stream", error);
        setHrStream({ userId, workoutId: workout.workoutId, samples: null });
      });
    return () => {
      alive = false;
    };
  }, [userId, workout.workoutId, canReadHrStream]);

  const samples = canReadHrStream && hrStream?.userId === userId && hrStream.workoutId === workout.workoutId
    ? hrStream.samples
    : undefined;
  const detailCategory = classifyWorkoutDetailCategory(workout);
  const isMindfulSimple = detailCategory === "pilates" || detailCategory === "yoga";
  const detailLoad = useMemo(
    () => resolveDetailTrainingLoad(workout, maxHr, restingHr),
    [workout, maxHr, restingHr]
  );
  const planAssociation = useMemo(
    () => resolveWorkoutPlanAssociation(workout, plans, effectiveWorkouts),
    [workout, plans, effectiveWorkouts]
  );
  const weeklyContribution = useMemo(
    () => computeWorkoutWeeklyContribution(workout, effectiveWorkouts, maxHr, restingHr),
    [workout, effectiveWorkouts, maxHr, restingHr]
  );

  async function handleDeleteManual() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await removeManualActivity(workout.workoutId);
      onClose();
    } catch (e) {
      setDeleteError(
        e instanceof Error ? e.message : "This activity couldn't be deleted."
      );
      setShowDeleteConfirm(false);
    } finally {
      setDeleting(false);
    }
  }

  const startDate = new Date(workout.startDate);
  const endDate = new Date(workout.endDate);

  const shortDateLabel = startDate.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const timeLabel =
    startDate.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    }) +
    " \u2013 " +
    endDate.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
    });

  const hasValidDuration = Number.isFinite(workout.durationSeconds) && workout.durationSeconds > 0;
  const hasValidAvgHr =
    workout.avgHeartRate != null &&
    Number.isFinite(workout.avgHeartRate) &&
    workout.avgHeartRate > 0;
  const hasActivityCalories =
    workout.calories != null &&
    Number.isFinite(workout.calories) &&
    (workout.calories > 0 || (workout.calories === 0 && !!settledGarminIdentity(workout)));
  const showDistanceMetric =
    workout.distanceMiles > 0 &&
    (isManual ||
      detailCategory === "walking" ||
      detailCategory === "cycling" ||
      detailCategory === "hiking");

  const planBadge =
    planAssociation.status === "matched"
      ? { tone: "success" as const, label: "Matched" }
      : planAssociation.status === "ambiguous"
        ? { tone: "warning" as const, label: "Ambiguous" }
        : { tone: "neutral" as const, label: "Additional" };

  const categoryContextNote =
    detailCategory === "strength"
      ? "Cardio load does not measure muscular effort. Sets and reps stay separate from cardiovascular load."
      : detailCategory === "hiit"
        ? "Intensity reflects recorded heart rate. Interval boundaries are unavailable unless explicitly recorded."
        : isMindfulSimple && weeklyContribution
          ? `${weeklyContribution.categorySessionCount} ${title} ${weeklyContribution.categorySessionCount === 1 ? "session" : "sessions"} in this week.`
          : null;

  const planSection = (
    <DetailCard
      title="Plan & Actual"
      headingLevel={3}
      ariaLabel="Plan & Actual"
      action={<DetailBadge tone={planBadge.tone}>{planBadge.label}</DetailBadge>}
    >
      <div className={s.lineList}>
        <p className="m-0 text-sm font-medium text-textPrimary">
          Recorded activity: {title}
        </p>
        {planAssociation.status === "matched" ? (
          <>
            <div className={s.lineStacked}>
              <span className={s.lineLabel}>Plan session</span>
              <span className={s.lineStackedValue}>
                {planAssociation.match.planName} · {planAssociation.match.entry.label}
              </span>
            </div>
            {planAssociation.match.entry.duration_mins != null &&
              planAssociation.match.entry.duration_mins > 0 && (
                <DetailLine
                  label="Planned duration"
                  value={`${planAssociation.match.entry.duration_mins} min`}
                />
              )}
            <p className={s.caption}>
              Verified plan completion counts once. Planned prescriptions remain separate from performed exercise logs.
            </p>
          </>
        ) : planAssociation.status === "ambiguous" ? (
          <p className={s.bodyText}>
            Multiple plan sessions claim this recording; plan association is withheld until resolved.
          </p>
        ) : (
          <p className={s.bodyText}>
            No verified plan association for this recording.
          </p>
        )}
        {categoryContextNote && (
          <p className={s.caption}>{categoryContextNote}</p>
        )}
      </div>
    </DetailCard>
  );

  const trainingEffectSection = !isMindfulSimple ? (
    <DetailCard title="Training Effect" headingLevel={3} ariaLabel="Training Effect">
      {/* One column when 200 % text leaves no room for two (TW-03B-10). */}
      <div className="@container">
      <dl className="m-0 grid grid-cols-1 gap-3 text-sm @min-[16rem]:grid-cols-2">
        <div>
          <dt className="text-xs text-textSecondary">Aerobic</dt>
          <dd className="mt-0.5 font-semibold text-textSecondary">Unavailable</dd>
        </div>
        <div>
          <dt className="text-xs text-textSecondary">Anaerobic</dt>
          <dd className="mt-0.5 font-semibold text-textSecondary">Unavailable</dd>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 @min-[16rem]:col-span-2">
          <dt className="flex items-center gap-2 text-textSecondary">
            <Flame size={14} aria-hidden="true" />
            Activity calories
          </dt>
          <dd className="font-semibold text-textPrimary tabular-nums">
            {hasActivityCalories ? `${Math.round(workout.calories!)} kcal` : "Unavailable"}
          </dd>
        </div>
      </dl>
      </div>
    </DetailCard>
  ) : null;

  return (
    <div className={s.modalBackdrop} onClick={close}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="workout-detail-title"
        className={s.modalPanel}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
          else keepActivityDialogFocus(event);
        }}
        onClick={(event) => event.stopPropagation()}
      >
        {/* Top bar */}
        <div className={s.modalTopBar}>
          <p className={s.modalTopLabel}>Workout detail</p>
          <button
            type="button"
            onClick={close}
            disabled={saving}
            aria-label="Close workout details"
            className={s.modalCloseBtn}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Single scrollable body with safe-area bottom clearance */}
        <div className={s.modalBody}>
          {/* Activity heading + management actions */}
          <div className={s.pageHeader}>
            <div className={s.titleBlock}>
              <div className={s.titleRow}>
                <h2 id="workout-detail-title" className={s.modalActivityTitle}>
                  {title}
                </h2>
                <ManualSourceBadge workout={workout} />
                {isExcluded && <DetailBadge tone="danger">Excluded</DetailBadge>}
              </div>
              <p className={s.subtitle}>
                {activitySourceLabel(workout)} · {shortDateLabel} · {timeLabel}
              </p>
            </div>

            {buildDeployment() !== "preview" && <div className={s.actionBar}>
              {isManual && !showDeleteConfirm && (
                <>
                  <button
                    type="button"
                    onClick={() => setIsEditingManual(true)}
                    className={s.btn}
                  >
                    <Pencil size={14} aria-hidden="true" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteError(null);
                      setShowDeleteConfirm(true);
                    }}
                    className={`${s.btn} ${s.btnDanger}`}
                  >
                    <Trash2 size={14} aria-hidden="true" /> Delete
                  </button>
                </>
              )}
              {!isExcluded ? (
                !showConfirm && (
                  <button
                    type="button"
                    onClick={() => { exclude.clearError(); setShowConfirm(true); }}
                    className={`${s.btn} ${s.btnDanger}`}
                  >
                    Exclude Workout
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => void restore.run(workout.workoutId)}
                  disabled={saving}
                  className={`${s.btn} ${s.btnPrimary}`}
                >
                  {saving ? "Restoring\u2026" : "Restore Workout"}
                </button>
              )}
            </div>}
          </div>

          {deleteError && (
            <p role="alert" className={s.alertBanner}>
              {deleteError}
            </p>
          )}
          {restore.error && <p role="alert" className={s.alertBanner}>{restore.error}</p>}

          {/* Inline guarded/legacy delete confirmation */}
          {isManual && showDeleteConfirm && (
            guardedManualActivity() ? (
              <GuardedManualDelete
                key={workout.workoutId}
                workoutId={workout.workoutId}
                onCancel={() => setShowDeleteConfirm(false)}
                onDeleted={onClose}
              />
            ) : (
              <div className={s.confirmBox}>
                <div className="flex items-start gap-2">
                  <AlertTriangle size={16} className="text-danger mt-0.5 shrink-0" aria-hidden="true" />
                  <p className="m-0 text-sm text-textPrimary">
                    Permanently delete this activity? This can&apos;t be undone.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDeleteConfirm(false)}
                    disabled={deleting}
                    className={s.btn}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteManual}
                    disabled={deleting}
                    className={`${s.btn} ${s.btnDangerSolid}`}
                  >
                    {deleting ? "Deleting\u2026" : "Delete"}
                  </button>
                </div>
              </div>
            )
          )}

          {/* Inline exclude confirmation */}
          {!isExcluded && showConfirm && (
            <div className={s.confirmBox}>
              <div className="flex items-start gap-2">
                <AlertTriangle size={16} className="text-danger mt-0.5 shrink-0" aria-hidden="true" />
                <p className="m-0 text-sm text-textPrimary">
                  Exclude this workout? It will be hidden from your history and totals. You can restore it anytime.
                </p>
              </div>
              {exclude.error && <p role="alert" className={s.alertBanner}>{exclude.error}</p>}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowConfirm(false)}
                  disabled={saving}
                  className={s.btn}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void exclude.run(workout.workoutId)}
                  disabled={saving}
                  className={`${s.btn} ${s.btnDangerSolid}`}
                >
                  {saving ? "Excluding\u2026" : "Exclude"}
                </button>
              </div>
            </div>
          )}

          {/* Primary summary strip */}
          <section aria-label="Workout summary" className={s.card}>
            <div className={s.metrics}>
              <DetailMetric
                label="Duration"
                value={hasValidDuration ? formatDuration(workout.durationSeconds) : "Unavailable"}
                unavailable={!hasValidDuration}
              />
              <DetailMetric
                label="Avg HR"
                value={hasValidAvgHr ? `${Math.round(workout.avgHeartRate!)} bpm` : "Unavailable"}
                unavailable={!hasValidAvgHr}
              />
              {isMindfulSimple && (
                <DetailMetric
                  label={settledGarminIdentity(workout) ? "Active calories" : "Calories"}
                  value={hasActivityCalories ? `${Math.round(workout.calories!)} kcal` : "Unavailable"}
                  unavailable={!hasActivityCalories}
                />
              )}
              <DetailMetric
                label="Training Web Load"
                value={detailLoad ? detailLoad.score : "Unavailable"}
                unit={detailLoad ? "pts" : undefined}
                sublabel={detailLoad ? detailLoad.methodLabel : undefined}
                unavailable={!detailLoad}
              />
              {showDistanceMetric && (
                <DetailMetric
                  label="Distance"
                  value={formatMiles(workout.distanceMiles)}
                  unit="mi"
                  sublabel={
                    workout.avgPaceSecPerMile
                      ? `${formatPace(workout.avgPaceSecPerMile)} /mi`
                      : undefined
                  }
                />
              )}
            </div>
          </section>

          {/* Plan & Actual (+ Training Effect for non-mindful workouts) */}
          {trainingEffectSection ? (
            <div className={s.twoCol}>
              {planSection}
              {trainingEffectSection}
            </div>
          ) : (
            planSection
          )}

          {/* Recorded HR samples + HR reserve zones when available */}
          <DetailCard title="Recorded samples" headingLevel={3} ariaLabel="Recorded samples">
            {workout.sourceProvider === "garmin" && !workout.isRunLike && !isManual && currentSelection ? (
              <GarminSamples workout={workout} userId={userId} maxHr={maxHr} restingHr={restingHr} />
            ) : (
              <SampleDisplay samples={samples} loading={canReadHrStream && samples === undefined}
                maxHr={maxHr} restingHr={restingHr} />
            )}
          </DetailCard>

          {/* Strength-specific FA05 honest disclosure */}
          {!workout.isRunLike && detailCategory === "strength" && (
            <DetailCard title="Performed sets" headingLevel={3} ariaLabel="Performed sets">
              <div className={s.insetNotice}>
                A verified exercise log is unavailable for this recording. Planned prescriptions are not counted as performed sets.
              </div>
            </DetailCard>
          )}

          {/* Weekly contribution (from caller-supplied effective non-run set) */}
          {(weeklyContribution || isExcluded) && (
            <DetailCard title="Weekly contribution" headingLevel={3} ariaLabel="Weekly contribution">
              {isExcluded ? (
                <div className={s.insetNotice}>
                  Excluded from weekly totals. Restore this workout to include it in activity summaries.
                </div>
              ) : weeklyContribution ? (
                <>
                  <div className={s.metrics}>
                    <DetailMetric
                      label="Session duration"
                      value={hasValidDuration ? formatDuration(workout.durationSeconds) : "Unavailable"}
                      sublabel={
                        weeklyContribution.weekDurationSeconds > 0
                          ? `Of ${formatDuration(weeklyContribution.weekDurationSeconds)} weekly workouts`
                          : undefined
                      }
                      unavailable={!hasValidDuration}
                    />
                    <DetailMetric
                      label={`${title} this week`}
                      value={`${weeklyContribution.categorySessionCount} ${weeklyContribution.categorySessionCount === 1 ? "session" : "sessions"}`}
                      sublabel={
                        weeklyContribution.categoryDurationSeconds > 0
                          ? `${formatDuration(weeklyContribution.categoryDurationSeconds)} total`
                          : undefined
                      }
                    />
                    {!isMindfulSimple && (
                      <DetailMetric
                        label="Weekly TW Load"
                        value={weeklyContribution.weekQualifiedLoad != null ? weeklyContribution.weekQualifiedLoad : "Unavailable"}
                        unit={weeklyContribution.weekQualifiedLoad != null ? "pts" : undefined}
                        sublabel={
                          weeklyContribution.weekQualifiedLoad != null
                            ? `${weeklyContribution.measuredLoadCount} of ${weeklyContribution.weekSessionCount} measured`
                            : undefined
                        }
                        unavailable={weeklyContribution.weekQualifiedLoad == null}
                      />
                    )}
                  </div>
                  <p className={s.caption}>
                    Observed from effective non-run workouts in this Monday–Sunday week. Excluded records are omitted.
                  </p>
                </>
              ) : null}
            </DetailCard>
          )}

          {/* Notes */}
          {workout.notes && (
            <DetailCard title="Notes" headingLevel={3} ariaLabel="Notes">
              <p className="m-0 whitespace-pre-wrap text-sm text-textPrimary leading-relaxed">
                {workout.notes}
              </p>
            </DetailCard>
          )}
        </div>
      </div>

      {isEditingManual && (
        // Stops the backdrop click-to-close above from also closing this modal.
        <div onClick={(event) => event.stopPropagation()}>
          <ManualActivityModal
            key={JSON.stringify([userId, workout.workoutId])}
            mode={{ type: "edit", workout }}
            onClose={() => setIsEditingManual(false)}
            onSaved={(saved, confirmedOverride) => {
              if (saved.workoutId !== workout.workoutId) return;
              setEdited({
                owner: userId,
                workout: saved,
                ...(confirmedOverride !== undefined
                  ? { readback: { replaced: override, value: confirmedOverride } }
                  : {}),
              });
              setIsEditingManual(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
