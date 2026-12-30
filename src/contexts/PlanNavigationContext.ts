"use client";

import { useHistoryTraversal } from "@/hooks/useHistoryTraversal";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { createContext, useContext, useLayoutEffect, type RefObject } from "react";

/** The mounted plan editor may defer a shell link until the user discards. */
export type PlanLeaveGuard = (resume: () => void) => void;
export const PlanNavigationContext = createContext<RefObject<PlanLeaveGuard | null> | null>(null);

/** Register only the mounted editor. No history interception for plan links. */
export function usePlanNavigation(isDirty: boolean, saving: boolean) {
  const shellGuardRef = useContext(PlanNavigationContext);
  const navigation = useUnsavedChanges(isDirty || saving, { interceptHistory: false });
  const { guardNavigation } = navigation;
  const leave = useHistoryTraversal(isDirty, saving, guardNavigation);

  useLayoutEffect(() => {
    if (!shellGuardRef || (!isDirty && !saving)) return;
    const guard: PlanLeaveGuard = resume => {
      if (!saving) guardNavigation(resume);
    };
    shellGuardRef.current = guard;
    return () => {
      if (shellGuardRef.current === guard) shellGuardRef.current = null;
    };
  }, [shellGuardRef, isDirty, saving, guardNavigation]);

  return { ...navigation, confirmNav: () => leave(navigation.confirmNav) };
}
