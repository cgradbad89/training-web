"use client";

import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { requiresPublishedDetail } from "@/utils/workoutAnalysisRevision";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  Clock,
  Flame,
  Heart,
  Watch,
  Calendar,
  AlertTriangle,
  Pencil,
  Trash2,
} from "lucide-react";
import { isManualActivity, type HealthWorkout } from "@/types/healthWorkout";
import { ManualActivityModal } from "@/components/manualActivity/ManualActivityModal";
import { ManualSourceBadge } from "@/components/manualActivity/ManualSourceBadge";
import { GuardedManualDelete } from "@/components/manualActivity/GuardedManualDelete";
import { guardedManualActivity, useManualActivityActions } from "@/hooks/useManualActivityActions";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { type WorkoutOverride } from "@/types/workoutOverride";
import { formatDuration, formatMiles, formatPace } from "@/utils/pace";
import {
  excludeWorkout,
  restoreWorkout,
} from "@/services/workoutOverrides";
import { fetchHRStream, type HRStreamSample } from "@/services/hrStream";
import dynamic from "next/dynamic";
import { WORKOUT_CATEGORY_HK_TYPES } from "@/types/plan";
import { keepActivityDialogFocus, useActivityDialogFocus } from "@/components/ui/redesign/weekly/useActivityDialogFocus";
import { buildHRChartData } from "@/utils/workoutHRChart";
import { ChartSkeleton } from "@/components/ui/ChartSkeleton";

// Lazy-load the Recharts HR chart (client-only) so opening the workout modal
// doesn't pull Recharts into the initial bundle of routes that render it.
const WorkoutHRChart = dynamic(() => import("@/components/WorkoutHRChart"), {
  ssr: false,
  loading: () => <ChartSkeleton height={300} />,
});

interface WorkoutDetailModalProps {
  workout: HealthWorkout;
  override: WorkoutOverride | null;
  userId: string;
  maxHr: number;
  restingHr: number;
  onClose: () => void;
  onExcludeChange: (workoutId: string, persisted: WorkoutOverride | null) => void;
}

export function WorkoutDetailModal({
  workout: workoutProp,
  override,
  userId,
  onClose,
  onExcludeChange,
}: WorkoutDetailModalProps) {
  const dialog = useRef<HTMLDivElement>(null);
  useActivityDialogFocus(true, dialog);
  const [saving, setSaving] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  // The caller may still hold the selected row and its previous override.
  // Bridge until a new prop arrives; never pin this readback over later
  // authoritative override changes or carry it between owner/workout scopes.
  const [edited, setEdited] = useState<{
    owner: string;
    workout: HealthWorkout;
    readback?: { replaced: WorkoutOverride | null; value: WorkoutOverride | null };
  } | null>(null);
  const sameSelection = edited?.owner === userId && edited.workout.workoutId === workoutProp.workoutId;
  const workout = sameSelection ? edited.workout : workoutProp;
  const readback = sameSelection ? edited.readback : undefined;
  if (edited && !sameSelection) setEdited(null);
  else if (edited && readback && override !== readback.replaced) {
    setEdited({ ...edited, readback: undefined });
  }
  const effectiveOverride = readback && override === readback.replaced ? readback.value : override;
  const isExcluded = effectiveOverride?.isExcluded === true;
  const isManual = isManualActivity(workout);
  const { remove: removeManualActivity } = useManualActivityActions();
  const [isEditingManual, setIsEditingManual] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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
  const hrChartData = useMemo(() => samples ? buildHRChartData(samples) : [], [samples]);

  async function handleExclude() {
    setSaving(true);
    try {
      const persisted = await excludeWorkout(userId, workout.workoutId);
      onExcludeChange(workout.workoutId, persisted);
      onClose();
    } catch (e) {
      console.error("Failed to exclude workout", e);
    } finally {
      setSaving(false);
      setShowConfirm(false);
    }
  }

  async function handleRestore() {
    setSaving(true);
    try {
      const persisted = await restoreWorkout(userId, workout.workoutId);
      onExcludeChange(workout.workoutId, persisted);
      onClose();
    } catch (e) {
      console.error("Failed to restore workout", e);
    } finally {
      setSaving(false);
    }
  }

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

  const dateLabel = startDate.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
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

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 lg:items-center lg:p-4"
      onClick={onClose}
    >
      {/* Slide-up drawer on mobile, centered modal on desktop. */}
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="workout-detail-title"
        className="flex h-[100dvh] w-full flex-col overflow-hidden bg-card shadow-xl lg:h-auto lg:max-h-[90vh] lg:max-w-5xl lg:rounded-2xl"
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          else keepActivityDialogFocus(event);
        }}
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between p-5 border-b border-border bg-card z-10">
          <div>
            <h2
              id="workout-detail-title"
              className="text-base font-semibold text-textPrimary"
            >
              {isManual
                ? resolveActivityTitle({
                    customTitle: workout.customTitle,
                    activityType: workout.displayType,
                    rawActivityType: workout.isRunLike ? undefined : workout.activityType,
                    distanceMiles: workout.distanceMiles,
                  })
                : workout.displayType}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <ManualSourceBadge workout={workout} />
              {isExcluded && (
                <span className="text-xs bg-danger/10 text-danger px-2 py-0.5 rounded-full">
                  Excluded
                </span>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close workout details"
            className="p-1.5 rounded-lg hover:bg-surface text-textSecondary transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {/* Stats grid */}
          <div className="p-5 grid grid-cols-2 gap-4">
            {/* Date & Time */}
            <div className="col-span-2 bg-surface rounded-xl p-4">
              <div className="flex items-center gap-2 mb-1">
                <Calendar size={14} className="text-textSecondary" />
                <span className="text-xs text-textSecondary uppercase tracking-widest font-semibold">
                  Date
                </span>
              </div>
              <p className="text-sm font-medium text-textPrimary">
                {dateLabel}
              </p>
              <p className="text-xs text-textSecondary mt-0.5">{timeLabel}</p>
            </div>

            {/* Duration */}
            <div className="bg-surface rounded-xl p-4">
              <div className="flex items-center gap-2 mb-1">
                <Clock size={14} className="text-textSecondary" />
                <span className="text-xs text-textSecondary uppercase tracking-widest font-semibold">
                  Duration
                </span>
              </div>
              <p className="text-xl font-bold text-textPrimary">
                {Number.isFinite(workout.durationSeconds) && workout.durationSeconds > 0
                  ? formatDuration(workout.durationSeconds)
                  : "Unavailable"}
              </p>
            </div>

            {/* Avg HR */}
            <div className="bg-surface rounded-xl p-4">
              <div className="flex items-center gap-2 mb-1">
                <Heart size={14} className="text-textSecondary" />
                <span className="text-xs text-textSecondary uppercase tracking-widest font-semibold">
                  Avg HR
                </span>
              </div>
              <p className="text-xl font-bold text-textPrimary">
                {workout.avgHeartRate != null && Number.isFinite(workout.avgHeartRate) && workout.avgHeartRate > 0
                  ? Math.round(workout.avgHeartRate) + " bpm"
                  : "Unavailable"}
              </p>
            </div>

            <div className="bg-surface rounded-xl p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-textSecondary">Exercise Load</p>
              <p className="text-sm font-medium text-textPrimary">Unavailable for this recording</p>
            </div>

            {/* Source */}
            <div className="bg-surface rounded-xl p-4">
              <div className="flex items-center gap-2 mb-1">
                <Watch size={14} className="text-textSecondary" />
                <span className="text-xs text-textSecondary uppercase tracking-widest font-semibold">
                  Source
                </span>
              </div>
              <p className="text-sm font-medium text-textPrimary">
                {activitySourceLabel(workout)}
              </p>
            </div>
          </div>

          <div className="mx-5 mb-4 grid gap-4 md:grid-cols-2">
            <section aria-label="Plan & Actual" className="rounded-xl border border-border p-4">
              <h3 className="font-semibold text-textPrimary">Plan &amp; Actual</h3>
              <p className="mt-2 text-sm text-textPrimary">Recorded activity: {workout.displayType}</p>
              <p className="mt-1 text-sm text-textSecondary">No verified plan association for this recording.</p>
            </section>

            <section aria-label="Training Effect" className="rounded-xl border border-border p-4">
              <h3 className="font-semibold text-textPrimary">Training Effect</h3>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-textSecondary">Aerobic</dt>
                  <dd className="font-medium text-textPrimary">Unavailable</dd>
                </div>
                <div>
                  <dt className="text-textSecondary">Anaerobic</dt>
                  <dd className="font-medium text-textPrimary">Unavailable</dd>
                </div>
                <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <dt className="flex items-center gap-2 text-textSecondary"><Flame size={14} aria-hidden="true" /> Activity calories</dt>
                  <dd className="font-medium text-textPrimary">
                    {Number.isFinite(workout.calories) && workout.calories != null && workout.calories > 0
                      ? Math.round(workout.calories) + " kcal"
                      : "Unavailable"}
                  </dd>
                </div>
              </dl>
            </section>

            <section aria-label="Recorded samples" className="md:col-span-2 rounded-xl border border-border p-4">
              <h3 className="font-semibold text-textPrimary">Recorded samples</h3>
              {hrChartData.length >= 2 ? (
                <div className="mt-3">
                  <WorkoutHRChart data={hrChartData} />
                </div>
              ) : (
                <p className="mt-2 text-sm text-textSecondary">
                  {canReadHrStream && samples === undefined ? "Loading recorded heart-rate samples…"
                    : samples === null ? "Recorded heart-rate samples could not be loaded."
                    : "Heart-rate trace unavailable for this recording."}
                </p>
              )}
            </section>
          </div>

          {isManual && workout.distanceMiles > 0 && (
            <div className="px-5 pb-4">
              <p className="text-sm text-textSecondary">
                {formatMiles(workout.distanceMiles)} mi
                {workout.avgPaceSecPerMile
                  ? ` · ${formatPace(workout.avgPaceSecPerMile)} /mi`
                  : ""}
              </p>
            </div>
          )}

          {workout.notes && (
            <div className="px-5 pb-4">
              <p className="mb-1 text-xs text-textSecondary uppercase tracking-widest font-semibold">
                Notes
              </p>
              <p className="whitespace-pre-wrap text-sm text-textPrimary">
                {workout.notes}
              </p>
            </div>
          )}

          {/* Edit / Delete — manually entered activities only */}
          {isManual && (
            <div className="px-5 pb-3">
              {deleteError && (
                <p role="alert" className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
                  {deleteError}
                </p>
              )}
              {showDeleteConfirm && guardedManualActivity() ? (
                <GuardedManualDelete key={workout.workoutId} workoutId={workout.workoutId}
                  onCancel={() => setShowDeleteConfirm(false)} onDeleted={onClose} />
              ) : showDeleteConfirm ? (
                <div className="bg-danger/5 border border-danger/20 rounded-xl p-4">
                  <div className="flex items-start gap-2 mb-3">
                    <AlertTriangle size={16} className="text-danger mt-0.5 shrink-0" />
                    <p className="text-sm text-textPrimary">
                      Permanently delete this activity? This can&apos;t be undone.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setShowDeleteConfirm(false)}
                      disabled={deleting}
                      className="flex-1 py-2 rounded-lg border border-border text-sm text-textSecondary hover:bg-surface transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleDeleteManual}
                      disabled={deleting}
                      className="flex-1 py-2 rounded-lg bg-danger text-white text-sm font-medium hover:bg-danger/90 disabled:opacity-50 transition-colors"
                    >
                      {deleting ? "Deleting\u2026" : "Delete"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button
                    onClick={() => setIsEditingManual(true)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-border text-sm font-medium text-textPrimary hover:bg-surface transition-colors"
                  >
                    <Pencil size={14} /> Edit
                  </button>
                  <button
                    onClick={() => { setDeleteError(null); setShowDeleteConfirm(true); }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-danger text-danger text-sm font-medium hover:bg-danger/5 transition-colors"
                  >
                    <Trash2 size={14} /> Delete
                  </button>
                </div>
              )}
            </div>
          )}

          {!workout.isRunLike && WORKOUT_CATEGORY_HK_TYPES.strength.includes(workout.activityType) && (
            <div className="mx-5 mb-4 rounded-xl border border-border p-4">
              <h3 className="text-sm font-semibold text-textPrimary">Performed sets</h3>
              <p className="mt-1 text-sm text-textSecondary">A verified exercise log is unavailable for this recording.</p>
            </div>
          )}

          {/* Exclude / Restore section */}
          <div className="px-5">
            {!isExcluded ? (
              <>
                {!showConfirm ? (
                  <button
                    onClick={() => setShowConfirm(true)}
                    className="w-full py-2.5 rounded-xl border border-danger text-danger text-sm font-medium hover:bg-danger/5 transition-colors"
                  >
                    Exclude Workout
                  </button>
                ) : (
                  <div className="bg-danger/5 border border-danger/20 rounded-xl p-4">
                    <div className="flex items-start gap-2 mb-3">
                      <AlertTriangle
                        size={16}
                        className="text-danger mt-0.5 shrink-0"
                      />
                      <p className="text-sm text-textPrimary">
                        Exclude this workout? It will be hidden from your
                        history. You can restore it anytime.
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => setShowConfirm(false)}
                        className="flex-1 py-2 rounded-lg border border-border text-sm text-textSecondary hover:bg-surface transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleExclude}
                        disabled={saving}
                        className="flex-1 py-2 rounded-lg bg-danger text-white text-sm font-medium hover:bg-danger/90 disabled:opacity-50 transition-colors"
                      >
                        {saving ? "Excluding\u2026" : "Exclude"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <button
                onClick={handleRestore}
                disabled={saving}
                className="w-full py-2.5 rounded-xl border border-primary text-primary text-sm font-medium hover:bg-primary/5 disabled:opacity-50 transition-colors"
              >
                {saving ? "Restoring\u2026" : "Restore Workout"}
              </button>
            )}
          </div>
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
              setEdited({ owner: userId, workout: saved,
                ...(confirmedOverride !== undefined
                  ? { readback: { replaced: override, value: confirmedOverride } } : {}) });
              setIsEditingManual(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
