"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Native modality keeps the underlying report inert and restores its opener. */
export function ActionDialog({ title, busy, onClose, children, dismissOnBackdrop = false }: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  dismissOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal?.();
    const first = dialog.querySelector<HTMLElement>("input[autofocus], button:not(:disabled)");
    first?.focus({ preventScroll: true });
    return () => {
      dialog.close?.();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={ref} aria-label={title} aria-busy={busy}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-min(2rem,32px))] max-w-sm overflow-auto rounded-2xl bg-card p-0 text-textPrimary shadow-xl backdrop:bg-black/50"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={event => {
        if (dismissOnBackdrop && !busy && event.target === event.currentTarget) onClose();
      }}
      onKeyDown={event => {
        if (event.key !== "Tab") return;
        const nodes = [...event.currentTarget.querySelectorAll<HTMLElement>(
          "button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex='0']"
        )].filter(node => node.getClientRects().length);
        if (!nodes.length) { event.preventDefault(); return; }
        const first = nodes[0], last = nodes[nodes.length - 1];
        if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}>
      {children}
    </dialog>
  );
}
