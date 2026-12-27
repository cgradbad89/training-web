"use client";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { dispatchManualActivity, readManualActivityReview } from "@/services/manualActivityMediationClient";
import type { ManualReview } from "@/services/manualActivityReview.server";

export function GuardedManualDelete({ workoutId, onCancel, onDeleted }: {
  workoutId: string; onCancel(): void; onDeleted(): void;
}) {
  const { user } = useAuth();
  const { refreshWorkouts, refreshOverrides, refreshPlans } = useAppData();
  const [review, setReview] = useState<{ uid: string; review: ManualReview; signal: AbortSignal }>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const used = useRef<AbortSignal | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    if (user) void readManualActivityReview(workoutId, () => user.getIdToken(), controller.signal)
      .then(review => { if (!controller.signal.aborted) setReview({ uid: user.uid, review, signal: controller.signal }); })
      .catch(() => { if (!controller.signal.aborted) setError("Could not review this activity. Close and reopen before deleting."); });
    return () => controller.abort();
  }, [user, workoutId, attempt]);
  const active = review && !review.signal.aborted && review.uid === user?.uid && review.review.workoutId === workoutId ? review : undefined;
  async function confirm() {
    if (!active || !user || active.signal.aborted || used.current === active.signal) return;
    used.current = active.signal;
    setBusy(true);
    try {
      await dispatchManualActivity({ capability: "guarded", signal: active.signal, token: () => user.getIdToken(),
        legacy: async () => { throw Error("Guarded delete cannot use legacy writes"); },
        command: { action: "delete", workoutId: active.review.workoutId, expectedRevision: active.review.revision },
      });
      if (active.signal.aborted) return;
      void Promise.allSettled([
        () => refreshWorkouts({ afterMutation: true }),
        () => refreshOverrides({ afterMutation: true }), () => refreshPlans({ afterMutation: true }),
      ].map(refresh => Promise.resolve().then(refresh)));
      if (!active.signal.aborted) onDeleted();
    } catch {
      if (!active.signal.aborted) setError("Not confirmed. Review the latest activity before trying again.");
    } finally { if (!active.signal.aborted) setBusy(false); }
  }
  if (error || !active) return <div role="status">
    <p>{error || (user ? "Loading current activity for review…" : "Sign in to review this activity.")}</p>
    <button type="button" onClick={onCancel}>Cancel</button>
    {error && user && <button type="button" onClick={() => {
      setReview(undefined);
      setError("");
      setAttempt(value => value + 1);
    }}>Review again</button>}
  </div>;
  const input = active.review.input;
  const message = [input.title || "Untitled activity", input.localDate, input.kind.replaceAll("_", " "),
    input.distanceMiles === null ? "No recorded distance" : `${input.distanceMiles} mi`].join(" · ");
  return <ConfirmDialog isOpen title="Permanently delete this reviewed activity?"
    message={message + ". This can’t be undone."} confirmLabel="Delete" confirmVariant="danger"
    onConfirm={confirm} onCancel={onCancel} loading={busy} />;
}
