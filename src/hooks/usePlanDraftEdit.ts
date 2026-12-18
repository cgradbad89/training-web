"use client";

import { useCallback, useLayoutEffect, useMemo, useState } from "react";

import type { Plan } from "@/types/plan";
import { planSource, usePlanDraftMemory } from "@/contexts/PlanDraftContext";

interface UsePlanDraftEditOptions<TPlan extends Plan> {
  plan: TPlan;
  onSave: (updated: TPlan) => void | Promise<void>;
  onEditSessionChange?: (
    planId: string,
    isEditing: boolean,
    isDirty: boolean,
    discard: () => void,
    saving: boolean
  ) => void;
}

function clonePlan<TPlan>(plan: TPlan): TPlan {
  return structuredClone(plan);
}

function plansEqual<TPlan>(left: TPlan, right: TPlan): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Owns a plan's explicit Edit → Done transaction.
 *
 * Mutations update a local deep-cloned draft. Done persists that complete draft
 * once and exits edit mode only after the write succeeds. A rejected write
 * intentionally keeps the draft alive so the user can retry without re-entering
 * their changes.
 */
export function usePlanDraftEdit<TPlan extends Plan>({
  plan,
  onSave,
  onEditSessionChange,
}: UsePlanDraftEditOptions<TPlan>) {
  const { memory, edit, pending } = usePlanDraftMemory(plan.id);
  const source = useMemo(() => planSource(plan), [plan]);
  const transaction = edit?.source === source ? edit : null;
  const [editingSource, setEditingSource] = useState<string | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const isEditMode = editingSource === source || !!transaction;
  const isSaving = !!transaction?.saving;
  const isDirty = !!transaction;
  // Matching the complete source also checks the discriminated plan type.
  const editablePlan = (transaction?.draft as TPlan | undefined) ?? plan;

  const beginEdit = useCallback(() => {
    setEditingSource(source);
    setShowDiscardConfirm(false);
  }, [source]);

  const updateDraft = useCallback((updater: (current: TPlan) => TPlan) => {
    if (!isEditMode) return;
    const current = memory.read();
    if (current && (current.source !== source || current.saving)) return;
    const draft = updater(current ? current.draft as TPlan : clonePlan(plan));
    setEditingSource(source);
    memory.replace(current, plansEqual(draft, plan) ? null : { source, draft, saving: false, error: null });
  }, [isEditMode, memory, plan, source]);

  const discardDraft = useCallback(() => {
    const current = memory.read();
    if (current?.source === source) {
      if (current.saving) return;
      memory.replace(current, null);
    }
    setShowDiscardConfirm(false);
    setEditingSource(null);
  }, [memory, source]);

  // Publish the guard before a keyboard action can leave the visible draft.
  useLayoutEffect(() => {
    onEditSessionChange?.(plan.id, isEditMode, isDirty, discardDraft, isSaving);
  }, [discardDraft, isDirty, isEditMode, isSaving, onEditSessionChange, plan.id]);

  const requestDiscard = useCallback(() => {
    if (isSaving) return;
    if (isDirty) {
      setShowDiscardConfirm(true);
      return;
    }
    discardDraft();
  }, [discardDraft, isDirty, isSaving]);

  const saveAndFinish = useCallback(async (): Promise<"saved" | "unchanged" | false> => {
    if (!isEditMode || transaction !== memory.read() || memory.pendingFor(plan.id)) return false;
    if (!transaction) {
      discardDraft();
      return "unchanged";
    }
    const trimmedName = editablePlan.name.trim();
    if (!trimmedName) {
      memory.replace(transaction, { ...transaction, error: "Enter a plan name before saving." });
      return false;
    }
    const planToSave = trimmedName === editablePlan.name ? editablePlan : { ...editablePlan, name: trimmedName };
    if (plansEqual(planToSave, plan)) {
      discardDraft();
      return "unchanged";
    }

    const request = memory.start(transaction);
    if (!request) return false;
    setEditingSource(null);
    try {
      await onSave(planToSave);
      return memory.settle(request, null) ? "saved" : false;
    } catch (error) {
      console.error("[PlanDraftEdit] save failed", error);
      memory.settle(request, {
        ...transaction, error: "Changes couldn't be saved. Your draft is still here — try again.",
      });
      return false;
    }
  }, [discardDraft, editablePlan, isEditMode, memory, onSave, plan, transaction]);

  return {
    editablePlan,
    isEditMode,
    isDirty,
    isSaving,
    awaitingPriorSave: !!pending && (!pending.edit || pending.edit !== transaction),
    saveError: transaction?.error ?? null,
    showDiscardConfirm,
    beginEdit,
    updateDraft,
    requestDiscard,
    discardDraft,
    cancelDiscard: () => setShowDiscardConfirm(false),
    saveAndFinish,
  };
}
