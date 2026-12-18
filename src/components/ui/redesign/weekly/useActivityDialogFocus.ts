"use client";

import { useEffect, type KeyboardEvent, type RefObject } from "react";

const focusable = "button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex='0']";

export function useActivityDialogFocus(open: boolean, dialog: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (!open || !dialog.current) return;
    const origin = document.activeElement;
    dialog.current.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return () => {
      if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true });
    };
  }, [dialog, open]);
}

export function keepActivityDialogFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  const elements = [...event.currentTarget.querySelectorAll<HTMLElement>(focusable)];
  const first = elements[0];
  const last = elements.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
