"use client";

import { dispatchManualActivity } from "@/services/manualActivityMediationClient";
import type { ManualReview } from "@/services/manualActivityReview.server";
import { useCallback } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import {
  createManualActivity,
  deleteManualActivity,
  ManualActivityError,
  updateManualActivity,
  type ManualActivityUpdateResult,
} from "@/services/manualActivities";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type ManualActivityInput } from "@/utils/manualActivity";

import { guardedWrites } from "@/services/workoutDerivedClient";
export const guardedManualActivity = guardedWrites;

/**
 * Manual activity writes plus their shared-state publication. Publishing happens
 * only after a write succeeds, so every AppData consumer (Dashboard, Runs,
 * Workouts, calendar, Insights, Coach) updates at once with no extra reads.
 */
export function useManualActivityActions() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const { publishWorkout, removeWorkout, patchOverrides, patchPlan, refreshWorkouts, refreshOverrides, refreshPlans } = useAppData();

  const requireUid = useCallback((): string => {
    if (!uid) throw new ManualActivityError("unauthorized", "Please sign in again to change activities.");
    return uid;
  }, [uid]);

  const create = useCallback(
    async (input: ManualActivityInput, idempotencyId: string): Promise<HealthWorkout> => {
      if (guardedManualActivity()) throw new ManualActivityError("write_failed", "Use guarded create.");
      const workout = await createManualActivity(requireUid(), input, idempotencyId);
      publishWorkout(workout);
      return workout;
    },
    [publishWorkout, requireUid]
  );

  const createGuarded = useCallback(async (input: ManualActivityInput, workoutId: string, signal: AbortSignal) => {
    if (!guardedManualActivity() || !user?.uid) throw new ManualActivityError("unauthorized", "Manual create unavailable.");
    await dispatchManualActivity({ capability: "guarded", token: () => user.getIdToken(), signal,
      legacy: async () => { throw Error("Guarded create cannot write directly"); },
      command: { action: "create", workoutId, input } });
    if (!signal.aborted) void Promise.resolve().then(() => refreshWorkouts({ afterMutation: true })).catch(() => undefined);
  }, [user, refreshWorkouts]);

  const update = useCallback(
    async (workoutId: string, input: ManualActivityInput): Promise<ManualActivityUpdateResult> => {
      if (guardedManualActivity()) throw new ManualActivityError("write_failed", "Open a fresh guarded review before editing.");
      const result = await updateManualActivity(requireUid(), workoutId, input);
      publishWorkout(result.workout);
      const nextOverride = result.override;
      if (nextOverride === null) {
        patchOverrides((prev) => {
          const next = { ...prev };
          delete next[workoutId];
          return next;
        });
      } else if (nextOverride !== undefined) {
        patchOverrides((prev) => ({ ...prev, [workoutId]: nextOverride }));
      }
      result.plans.forEach((plan) => patchPlan(plan));
      return result;
    },
    [patchOverrides, patchPlan, publishWorkout, requireUid]
  );

  const updateReviewed = useCallback(async (review: ManualReview, input: ManualActivityInput, signal: AbortSignal) => {
    if (!guardedManualActivity() || !user?.uid) throw new ManualActivityError("unauthorized", "Manual review unavailable.");
    await dispatchManualActivity({ capability: "guarded", token: () => user.getIdToken(), signal,
      legacy: async () => { throw Error("Manual review unavailable"); },
      command: { action: "edit", workoutId: review.workoutId, expectedRevision: review.revision, input },
    });
    if (!signal.aborted) void Promise.allSettled([
        () => refreshWorkouts({ afterMutation: true }),
        () => refreshOverrides({ afterMutation: true }), () => refreshPlans({ afterMutation: true }),
      ].map(refresh => Promise.resolve().then(refresh)));
  }, [user, refreshWorkouts, refreshOverrides, refreshPlans]);

  const remove = useCallback(
    async (workoutId: string): Promise<void> => {
      if (guardedManualActivity()) throw new ManualActivityError("write_failed", "This delete requires a fresh guarded review.");
      const result = await deleteManualActivity(requireUid(), workoutId);
      removeWorkout(workoutId);
      if (result.overrideRemoved) {
        patchOverrides((prev) => {
          const next = { ...prev };
          delete next[workoutId];
          return next;
        });
      }
      result.plans.forEach((plan) => patchPlan(plan));
    },
    [patchOverrides, patchPlan, removeWorkout, requireUid]
  );

  return { create, createGuarded, update, updateReviewed, remove };
}
