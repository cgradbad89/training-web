import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { GuardedManualDelete } from "./GuardedManualDelete";
const h = vi.hoisted(() => ({ read: vi.fn(), dispatch: vi.fn(), refreshWorkouts: vi.fn(), refreshOther: vi.fn(),
  user: { uid: "owner", getIdToken: vi.fn() } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock("@/contexts/AppDataContext", () => ({ useAppData: () => ({
  refreshWorkouts: h.refreshWorkouts, refreshOverrides: h.refreshOther, refreshPlans: h.refreshOther,
}) }));
vi.mock("@/services/manualActivityMediationClient", () => ({ readManualActivityReview: h.read, dispatchManualActivity: h.dispatch }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: ({ message, onConfirm }: { message: string; onConfirm(): void }) =>
  <div>{message}<button onClick={onConfirm}>Delete</button></div> }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.resetAllMocks());
const workoutId = "manual_f4137838-6438-49da-84ba-90c7de96838a";
const revision = "2026-12-12T16:00:00.123456789Z";
const review = { workoutId, revision, input: { title: "Exact run", localDate: "2026-12-12", kind: "outdoor_run", distanceMiles: 3 } };
it.each([true, false])("shows the exact reviewed fields before confirm and never retries on stale (%s)", async accept => {
  h.read.mockResolvedValue(review);
  if (accept) h.dispatch.mockResolvedValue({ mode: "guarded", status: "deleted" });
  else h.dispatch.mockRejectedValue(Error("stale"));
  const host = document.createElement("div");
  const root = createRoot(host), done = vi.fn();
  await act(async () => root.render(<GuardedManualDelete workoutId={workoutId} onCancel={vi.fn()} onDeleted={done} />));
  expect(host.textContent).toContain("Exact run · 2026-12-12 · outdoor run · 3 mi");
  expect(h.dispatch).not.toHaveBeenCalled();
  const button = host.querySelector("button")!;
  await act(async () => { button.click(); button.click(); });
  expect(h.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ capability: "guarded",
    command: { action: "delete", workoutId, expectedRevision: revision },
  }));
  expect(done).toHaveBeenCalledTimes(accept ? 1 : 0);
  if (accept) expect(h.refreshWorkouts).toHaveBeenCalledExactlyOnceWith({ afterMutation: true });
  else expect(h.refreshWorkouts).not.toHaveBeenCalled();
  if (!accept) expect(host.querySelector("button")?.textContent).toBe("Cancel");
  await act(async () => root.unmount());
});
it("dismissal cancels the review and a late response never dispatches", async () => {
  let resolve!: (result: typeof review) => void;
  h.read.mockImplementation(() => new Promise<typeof review>(r => { resolve = r; }));
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<GuardedManualDelete workoutId={workoutId} onCancel={vi.fn()} onDeleted={vi.fn()} />));
  const signal = h.read.mock.calls[0][2] as AbortSignal;
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);
  resolve(review);
  await Promise.resolve();
  expect(h.dispatch).not.toHaveBeenCalled();
});

it("cancel after an uncertain delete never sends another write", async () => {
  h.read.mockResolvedValue(review);
  h.dispatch.mockRejectedValue(Error("offline"));
  const host = document.createElement("div"), root = createRoot(host), cancel = vi.fn();
  await act(async () => root.render(<GuardedManualDelete workoutId={workoutId} onCancel={cancel} onDeleted={vi.fn()} />));
  await act(async () => host.querySelector("button")!.click());
  await act(async () => host.querySelector("button")!.click());
  expect(cancel).toHaveBeenCalledOnce();
  expect(h.dispatch).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
it("requires another confirmation after refreshing a stale delete review", async () => {
  h.read.mockResolvedValueOnce(review).mockResolvedValueOnce({...review,revision:"new"});
  h.dispatch.mockRejectedValueOnce(Error("stale"));
  const host = document.createElement("div"), root = createRoot(host);
  await act(async () => root.render(<GuardedManualDelete workoutId={workoutId} onCancel={vi.fn()} onDeleted={vi.fn()} />));
  await act(async () => host.querySelector("button")!.click());
  await act(async () => host.querySelectorAll("button")[1].click());
  expect(h.read).toHaveBeenCalledTimes(2);
  expect(h.dispatch).toHaveBeenCalledOnce();
  await act(async () => host.querySelector("button")!.click());
  expect(h.dispatch.mock.lastCall?.[0].command.expectedRevision).toBe("new");
  await act(async () => root.unmount());
});
