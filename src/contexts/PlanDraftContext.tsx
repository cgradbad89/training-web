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

interface WriteSlot {
  edit: Edit | null;
  claimed: boolean;
}

function createDraftMemory() {
  let current: Edit | null = null;
  // A refresh can invalidate the draft while its transport is still in flight.
  // Keep the request identity separately until that exact promise settles.
  const pending = new Map<string, WriteSlot>();
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    pendingFor: (id: string) => pending.get(id),
    retire() {
      current = null;
      pending.clear();
    },
    start(edit: Edit) {
      const id = edit.draft.id;
      if (current !== edit || pending.has(id)) return null;
      const request = { ...edit, saving: true, error: null };
      pending.set(id, { edit: request, claimed: false });
      current = request;
      listeners.forEach(listener => listener());
      return request;
    },
    // Done reserves the ID before calling onSave. A direct workout action
    // has no draft, but must use the same transport slot in either direction.
    claim(plan: Plan) {
      const slot = pending.get(plan.id);
      if (slot) {
        if (slot.claimed || !slot.edit || slot.edit !== current || slot.edit.source !== planSource(plan)) return null;
        slot.claimed = true;
        return slot;
      }
      if (current?.draft.id === plan.id) return null;
      const action = { edit: null, claimed: true };
      pending.set(plan.id, action);
      listeners.forEach(listener => listener());
      return action;
    },
    releaseAction(id: string, action: WriteSlot) {
      if (action.edit || pending.get(id) !== action) return;
      pending.delete(id);
      listeners.forEach(listener => listener());
    },
    settle(request: Edit, failed: Edit | null) {
      const id = request.draft.id;
      if (pending.get(id)?.edit !== request) return false;
      pending.delete(id);
      const active = current === request;
      if (active) current = failed;
      listeners.forEach(listener => listener());
      return active;
    },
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
  useLayoutEffect(() => () => memory.retire(), [memory]);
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

export function usePlanDraftMemory(planId?: string) {
  const shared = useContext(PlanDraftContext);
  const [local] = useState(createDraftMemory);
  const memory = shared ?? local;
  const edit = useSyncExternalStore(memory.subscribe, memory.read, () => null);
  const pending = useSyncExternalStore(memory.subscribe,
    () => planId === undefined ? undefined : memory.pendingFor(planId), () => undefined);
  return { memory, edit, pending };
}
