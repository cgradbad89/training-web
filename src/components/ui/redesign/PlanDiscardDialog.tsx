"use client";

import type { ConfirmDialogProps } from "@/components/ConfirmDialog";
import { ActionDialog } from "./ActionDialog";

/** Draft dismissal must keep both the editor and the destination inert. */
export function PlanDiscardDialog({
  isOpen, title, message, confirmLabel, onConfirm, onCancel, loading = false,
}: Omit<ConfirmDialogProps, "confirmVariant">) {
  if (!isOpen) return null;
  return (
    <ActionDialog title={title} onClose={onCancel} dismissOnBackdrop>
      <div className="p-5">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-2 text-sm text-textSecondary">{message}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel}
            className="min-h-11 rounded-xl border border-border px-4 text-sm hover:bg-surface">
            Cancel
          </button>
          <button type="button" onClick={onConfirm} disabled={loading}
            className="min-h-11 rounded-xl border border-danger px-4 text-sm font-semibold text-danger disabled:opacity-50">
            {loading ? "Saving…" : confirmLabel}
          </button>
        </div>
      </div>
    </ActionDialog>
  );
}
