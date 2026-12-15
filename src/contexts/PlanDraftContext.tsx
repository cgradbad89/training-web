"use client";

import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Plan } from "@/types/plan";

// One unsaved transaction for this authenticated AppData generation. Only
// applied plan edits participate. No browser storage or history mutations.
interface Edit {
  source: string;
  draft: Plan;
  saving: boolean;
  error: string | null;
}

function createDraftMemory() {
  let current: Edit | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // A late save result can settle only the transaction that issued it.
    replace(expected: Edit | null, next: Edit | null) {
      if (current !== expected) return false;
      current = next;
      listeners.forEach(listener => listener());
      return true;
    },
  };
}

const PlanDraftContext = createContext<ReturnType<typeof createDraftMemory> | null>(null);

// Include the original content as well as ID, type and updatedAt. An edit
// cannot follow a replacement that happens to reuse a timestamp.
export const planSource = (plan: Plan) => JSON.stringify(plan);

export function PlanDraftProvider({ plans, resolved, children }: {
  plans: Plan[]; resolved: boolean; children: ReactNode;
}) {
  const [memory] = useState(createDraftMemory);
  useLayoutEffect(() => {
    const edit = memory.read();
    if (!resolved || !edit) return;
    const matches = plans.filter(plan => plan.id === edit.draft.id);
    if (matches.length !== 1 || planSource(matches[0]) !== edit.source) {
      memory.replace(edit, null);
    }
  }, [memory, plans, resolved]);
  return <PlanDraftContext.Provider value={memory}>{children}</PlanDraftContext.Provider>;
}

export function usePlanDraftMemory() {
  const shared = useContext(PlanDraftContext);
  const [local] = useState(createDraftMemory);
  const memory = shared ?? local;
  const edit = useSyncExternalStore(memory.subscribe, memory.read, () => null);
  return { memory, edit };
}
