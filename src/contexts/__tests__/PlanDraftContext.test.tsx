import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunningPlan } from "@/types/plan";
import { PlanDraftProvider } from "../PlanDraftContext";
import { usePlanDraftEdit } from "@/hooks/usePlanDraftEdit";

const original: RunningPlan = {
  id: "generated", name: "Original", planType: "running", status: "active", isActive: true,
  startDate: "2026-12-07", weeks: [], createdAt: "2026-12-01T12:00:00Z", updatedAt: "2026-12-04T12:00:00Z",
};
const save = vi.fn<(plan: RunningPlan) => Promise<void>>();
let root: Root;
let state: ReturnType<typeof usePlanDraftEdit<RunningPlan>>;

function Editor({ plan }: { plan: RunningPlan }) {
  const value = usePlanDraftEdit({ plan, onSave: save });
  React.useLayoutEffect(() => { state = value; });
  return <div>{value.editablePlan.name}</div>;
}

function render(plan: RunningPlan | null = original, session = "one:1", mounted = true, resolved = true) {
  act(() => root.render(
    <PlanDraftProvider key={session} plans={plan ? [plan] : []} resolved={resolved}>
      {mounted && plan && <Editor key={plan.id} plan={plan} />}
    </PlanDraftProvider>
  ));
}
function change() {
  act(() => state.beginEdit());
  act(() => state.updateDraft(plan => ({ ...plan, name: "  Edited  ", startDate: "2026-12-14" })));
}
function restored() {
  expect(state.editablePlan).toEqual({ ...original, name: "  Edited  ", startDate: "2026-12-14" });
  expect(state.isDirty).toBe(true);
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  save.mockReset();
  render();
  change();
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("same-document plan draft memory", () => {
  it("retains only the matching source through route unmount and unresolved data, then forgets discard", () => {
    render(null, "one:1", false, false);
    render(structuredClone(original));
    restored();
    act(() => state.discardDraft());
    render(original, "one:1", false);
    render();
    expect(state.isEditMode).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
  it.each(["two:1", "one:2"])("forgets drafts across a different user or session %s", session => {
    render(original, session);
    expect(state.isEditMode).toBe(false);
    render();
    expect(state.editablePlan).toEqual(original);
    expect(save).not.toHaveBeenCalled();
  });
  it.each([
    { ...original, id: "different" },
    { ...original, updatedAt: "2026-12-05T00:00:00Z" },
    { ...original, name: "Replaced at same timestamp" },
    null,
  ])("clears a removed or replaced source even while away (%o)", plan => {
    render(plan, "one:1", false);
    render();
    expect(state.isEditMode).toBe(false);
    expect(state.editablePlan).toEqual(original);
    expect(save).not.toHaveBeenCalled();
  });
  it.each([true, false])("does not duplicate a pending save across remount (success %s)", async success => {
    let finish!: () => void;
    save.mockImplementation(() => new Promise<void>((resolve, reject) => {
      finish = () => success ? resolve() : reject(new Error("Synthetic rejection"));
    }));
    let pending!: Promise<unknown>;
    act(() => { pending = state.saveAndFinish(); });
    render(original, "one:1", false);
    render();
    expect(state.isSaving).toBe(true);
    expect(await state.saveAndFinish()).toBe(false);
    act(() => state.discardDraft());
    restored();
    expect(save).toHaveBeenCalledExactlyOnceWith({ ...original, name: "Edited", startDate: "2026-12-14" });
    await act(async () => { finish(); await pending; });
    render(original, "one:1", false);
    render();
    expect(state.isSaving).toBe(false);
    if (success) {
      expect(state.isEditMode).toBe(false);
      expect(state.editablePlan).toEqual(original);
    } else {
      restored();
      expect(state.saveError).toContain("still here");
    }
  });
  it("ignores an old failed save after replacement", async () => {
    let reject!: (reason: Error) => void;
    save.mockImplementation(() => new Promise<void>((_, fail) => { reject = fail; }));
    let pending!: Promise<unknown>;
    act(() => { pending = state.saveAndFinish(); });
    const replacement = { ...original, name: "New source" };
    render(replacement);
    change();
    await act(async () => { reject(new Error("Late failure")); await pending; });
    expect(state.saveError).toBeNull();
    restored();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("keeps same-ID writes serialized across replacement (old success %s)", async success => {
    let settle!: () => void;
    save.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      settle = () => success ? resolve() : reject(new Error("Superseded save"));
    }));
    let first!: Promise<unknown>;
    act(() => { first = state.saveAndFinish(); });
    const next = { ...original, updatedAt: "2026-12-06T01:02:03Z", name: "Fresh revision" };
    render(next);
    change();
    render(next, "one:1", false);
    render(next);
    expect(state.editablePlan.updatedAt).toBe(next.updatedAt);
    const replacement = state.editablePlan;
    expect(await state.saveAndFinish()).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(state.awaitingPriorSave).toBe(true);
    await act(async () => { settle(); expect(await first).toBe(false); });
    expect(state.awaitingPriorSave).toBe(false);
    expect(state.editablePlan).toEqual(replacement);
    expect(state.isDirty).toBe(true);
    expect(state.saveError).toBeNull();
    await act(async () => { expect(await state.saveAndFinish()).toBe("saved"); });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ ...replacement, name: "Edited" });
    expect(state.isDirty).toBe(false);
  });

  it("leaves an intentionally discarded replacement alone after a late receipt", async () => {
    let settle!: () => void;
    save.mockImplementationOnce(() => new Promise<void>(resolve => { settle = resolve; }));
    let first!: Promise<unknown>;
    act(() => { first = state.saveAndFinish(); });
    const next = { ...original, name: "Current version" };
    render(next);
    change();
    act(() => state.discardDraft());
    await act(async () => { settle(); expect(await first).toBe(false); });
    expect(state.editablePlan).toEqual(next);
    expect(state.isEditMode).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.each(["other plan", "new session"])("does not block or prematurely unlock a separate write for %s", async mode => {
    const finish: Array<() => void> = [];
    save.mockImplementation(() => new Promise<void>(resolve => finish.push(resolve)));
    let old!: Promise<unknown>;
    let current!: Promise<unknown>;
    act(() => { old = state.saveAndFinish(); });
    if (mode === "other plan") render({ ...original, id: "other" });
    else render(original, "one:2");
    change();
    act(() => { current = state.saveAndFinish(); });
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => { finish[0](); expect(await old).toBe(false); });
    expect(state.isSaving).toBe(true);
    expect(await state.saveAndFinish()).toBe(false);
    await act(async () => { finish[1](); expect(await current).toBe("saved"); });
    expect(state.isDirty).toBe(false);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
