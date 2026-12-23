"use client";
import { syncNow, type SyncStatus } from "@/services/routineSyncAction";
import Link from "next/link";
import type { User } from "firebase/auth";
import { useCallback, useEffect, useRef, useState } from "react";
import { incompleteRuns, invalidateRoutineRuns, routinePost } from "@/services/routineRuns";

type Status = SyncStatus & { state: keyof typeof labels };
const labels = {
  disabled: "Sync is disabled.",
  idle: "Ready to check for new outdoor runs.",
  empty: "No new eligible outdoor runs. Other workout types are skipped.",
  choose: "Choose one run to check for outdoor eligibility.",
  pending: "Sync may still be running. Check status before trying again.",
  completed: "Run synced.",
  paused: "Sync is paused.",
  rejected: "This activity was not eligible for outdoor running. Its daily import allowance was used.",
  withdrawn: "This run has been withdrawn.",
  review: "Sync needs review. No new import will start.",
  expired: "Selection expired. A new search uses another discovery allowance.",
  unavailable: "Status unavailable. Check again before starting another sync.",
};
const style =
  "rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-textPrimary disabled:opacity-50";
const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "medium",
  timeStyle: "medium",
});
export function RoutineGarminControls({
  user,
  enabled,
  refresh,
  historyUnavailable = false,
}: {
  user: User;
  enabled: boolean;
  historyUnavailable?: boolean;
  refresh: () => Promise<void>;
}) {
  const [status, setStatus] = useState<Status>({ state: enabled ? "idle" : "disabled" });
  const [busy, setBusy] = useState("");
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  // A remount reads the same server deadline. Never restart the choice window.
  useEffect(() => {
    if (status.state !== "choose") return;
    const delay = (status.choicesExpireAt ?? 0) - Date.now();
    const timer = setTimeout(() => {
      setStatus(current => current === status ? { state: "expired", fence: status.fence } : current);
    }, Math.max(0, delay));
    return () => clearTimeout(timer);
  }, [status]);
  const pausing = useRef(false);
  const active = useRef<AbortController | null>(null);
  const run = useCallback(
    async (action: "status" | "discover" | "select" | "pause", choice?: string, fence?: number) => {
      if (!enabled || pausing.current || (active.current && action !== "pause")) return;
      pausing.current = action === "pause";
      const task = new AbortController();
      // Let the server reconcile an already admitted operation even if Pause wins.
      active.current?.abort();
      active.current = task;
      setBusy(action);
      const send = (part: string, data: object) => routinePost(user, part, data, task.signal);
      try {
        let result: Status;
        if (action === "pause") {
          // A concurrent admission may have advanced the owner's fence.
          const current: Status = await send("status", { operationRef: null });
          if (current.fence === undefined || fence === undefined || current.fence < fence) throw Error();
          result = await send("pause", { fence: current.fence });
        } else if (action === "status") result = await send("status", { operationRef: null });
        else {
          // Only an explicit server-issued choice can continue without history.
          if ((action === "discover" && historyUnavailable) || (action === "select" && !choice)) return;
          result = await syncNow(send, choice) as Status;
        }
        if (task.signal.aborted) return;
        if (!historyUnavailable && (result.state === "completed" || result.state === "withdrawn")) {
          invalidateRoutineRuns();
          await refreshRef.current();
          if (incompleteRuns()) throw Error();
        }
        if (!task.signal.aborted) setStatus(result);
      } catch {
        if (!task.signal.aborted) setStatus(previous => ({ state: "unavailable", fence: previous.fence }));
      } finally {
        if (active.current === task) {
          pausing.current = false;
          active.current = null;
          setBusy("");
        }
      }
    },
    [enabled, user, historyUnavailable],
  );
  useEffect(() => {
    setStatus({ state: enabled ? "pending" : "disabled" });
    if (enabled) void run("status");
    return () => {
      pausing.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, [enabled, run]);
  function select(choiceRef: string) {
    if (status.state !== "choose" || !choiceRef) return;
    if (!status.choicesExpireAt || Date.now() >= status.choicesExpireAt) {
      setStatus({ state: "expired", fence: status.fence });
      return;
    }
    void run("select", choiceRef);
  }
  const disabled = !enabled || status.state === "disabled";
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm text-textSecondary">
      <p role="status" aria-live="polite">
        {disabled ? labels.disabled : busy ? "Checking Garmin…" : (labels[status.state] ?? labels.unavailable)}
      </p>
      {!disabled && (
        <>
          <p>Today and yesterday in Eastern time, up to 48 hours. Closing this page may leave a sync running.</p>
          <div className="flex flex-wrap gap-2">
            {!historyUnavailable && ["idle", "empty", "expired", "completed", "withdrawn", "rejected"].includes(status.state) && (
              <button className={style} disabled={!!busy} onClick={() => run("discover")}>
                Sync Now
              </button>
            )}
            {status.state === "choose" &&
              status.choices?.map((x) => (
                <button
                  className={style}
                  disabled={!!busy}
                  key={x.choiceRef}
                  onClick={() => select(x.choiceRef)}
                >
                  Garmin · {date.format(new Date(x.startUtc))} ET
                </button>
              ))}
            <button className={style} disabled={!!busy} onClick={() => run("status")}>
              Check status
            </button>
            {status.fence !== undefined && status.state !== "paused" && (
              <button
                className={style}
                disabled={busy === "pause"}
                onClick={() => run("pause", undefined, status.fence)}
              >
                Pause
              </button>
            )}
            {!historyUnavailable && !busy &&
              status.state === "completed" &&
              status.workoutId &&
              /^[a-f0-9-]{36}$/.test(status.workoutId) && (
                <Link className={style} href={"/runs/" + status.workoutId}>
                  View run
                </Link>
              )}
          </div>
        </>
      )}
    </div>
  );
}
