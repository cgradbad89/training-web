"use client";

import type { User } from "firebase/auth";
import { useCallback, useEffect, useRef, useState } from "react";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { garminWorkoutStates, type GarminManualAction, type GarminWorkoutStatus } from "@/lib/garmin/manualWorkoutStatus";

const labels: Record<GarminWorkoutStatus["state"], string> = {
  disabled: "Sync is disabled.",
  disconnected: "Garmin is disconnected.",
  idle: "Ready to sync.",
  running: "Syncing workouts…",
  paused: "Sync is paused.",
  completed: "Sync completed.",
  partial: "Sync is incomplete.",
  failed: "Sync failed.",
};
const issueLabels = {
  interrupted: "Resume to continue from saved progress.",
  cooldown: "Garmin is temporarily limiting requests.",
  budget: "This sync reached its processing limit.",
  review: "Some workouts require review.",
  connection: "The Garmin connection needs attention.",
  storage: "Sync progress could not be confirmed.",
} as const;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" });
const buttonClass = "rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-textPrimary disabled:opacity-50";

export function GarminWorkoutControls({ user, oneShot = false }: { user: User; oneShot?: boolean }) {
  const [status, setStatus] = useState<GarminWorkoutStatus>();
  const [error, setError] = useState(false);
  const [action, setAction] = useState<GarminManualAction>();
  const [oneShotStarted, setOneShotStarted] = useState(false);
  const requests = useRef(new Set<AbortController>());
  const latest = useRef(0);
  const inFlight = useRef<GarminManualAction | undefined>(undefined);
  // Stop repeat attempts from this page, even if the server outcome is ambiguous.
  // The signed durable server admission is still the one-workout authority.
  const oneShotUsed = useRef(false);

  const request = useCallback(async (command?: GarminManualAction) => {
    if (command && inFlight.current && (command !== "pause" || inFlight.current === "pause")) return;
    if (oneShot && command) {
      if (command !== "sync" || oneShotUsed.current) return;
      oneShotUsed.current = true;
      setOneShotStarted(true);
    }
    const revision = ++latest.current;
    const controller = new AbortController();
    requests.current.add(controller);
    if (command) {
      inFlight.current = command;
      setAction(command);
    }
    setError(false);
    try {
      const token = await user.getIdToken();
      controller.signal.throwIfAborted();
      const response = await fetch("/api/garmin/workouts", {
        method: command ? "POST" : "GET", cache: "no-store", mode: "same-origin", credentials: "omit", signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, ...(command && { "Content-Type": "application/json" }) },
        body: command ? JSON.stringify({ action: command, requestId: crypto.randomUUID() }) : undefined,
      });
      if (!response.ok) throw new Error("Unavailable");
      const next = await response.json() as GarminWorkoutStatus;
      if (!garminWorkoutStates.includes(next.state)) throw new Error("Unavailable");
      if (!controller.signal.aborted && revision === latest.current) setStatus(next);
    } catch {
      if (!controller.signal.aborted && revision === latest.current) setError(true);
    } finally {
      requests.current.delete(controller);
      if (command && inFlight.current === command && !controller.signal.aborted) {
        inFlight.current = undefined;
        setAction(undefined);
      }
    }
  }, [user, oneShot]);

  useEffect(() => {
    const active = requests.current;
    void request();
    return () => {
      for (const controller of active) controller.abort();
      active.clear();
      inFlight.current = undefined;
    };
  }, [request]);

  const state = action === "sync" || action === "resume" ? "running" : status?.state;
  const canControl = state && state !== "disabled" && state !== "disconnected";
  const mayResume = status?.issue !== "review" && ["paused", "partial", "failed"].includes(state ?? "");
  const nextAttemptAt = status?.nextAttemptAt;
  const canRunOneShot = !!canControl && !error && state === "idle" && !action && !oneShotStarted;
  const canRefreshOneShot = !error && !action && ["idle", "running", "completed"].includes(state ?? "");

  return (
    <>
      <div aria-live="polite" className="space-y-2 text-sm text-textSecondary">
        {!state && !error ? <span className="inline-flex items-center gap-2"><LoadingSpinner size="sm" /> Loading sync status…</span> : null}
        {state ? <p>{labels[state]}</p> : null}
        {state === "running" ? <p>{oneShot ? "Closing this page may leave the import running." :
          "Use Pause and wait for confirmation before leaving. Closing this page may leave the sync running."}</p> : null}
        {status?.lastSuccessAt !== undefined ? <p>Last successful sync {dateFormat.format(status.lastSuccessAt)} ET</p> : null}
        {!action && status?.issue ? <p>{oneShot && status.issue === "interrupted" ? "The import was interrupted. Do not retry." :
          issueLabels[status.issue]}</p> : null}
        {!oneShot && !action && nextAttemptAt !== undefined ? <p>Next attempt after {dateFormat.format(nextAttemptAt)} ET</p> : null}
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-textPrimary">{oneShot ?
        "Could not confirm Garmin import status. Reload Settings to check status without starting another import." :
        "Could not confirm Garmin sync status. Try refreshing the status."}</p> : null}
      {oneShot ? (
        canRunOneShot || canRefreshOneShot ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {canRunOneShot ? <button type="button" className={buttonClass} onClick={() => void request("sync")}>Sync Now</button> : null}
            {canRefreshOneShot ? <button type="button" className={buttonClass} onClick={() => void request()}>Refresh status</button> : null}
          </div>
        ) : null
      ) : canControl || error ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {canControl && state !== "paused" && state !== "running" ? (
            <button type="button" className={buttonClass} disabled={!!action} onClick={() => void request("sync")}>Sync Now</button>
          ) : null}
          {canControl && state !== "paused" ? (
            <button type="button" className={buttonClass} disabled={action === "pause"} onClick={() => void request("pause")}>Pause</button>
          ) : null}
          {canControl && mayResume ? (
            <button type="button" className={buttonClass} disabled={!!action} onClick={() => void request("resume")}>Resume</button>
          ) : null}
          <button type="button" className={buttonClass} disabled={!!action} onClick={() => void request()}>Refresh status</button>
        </div>
      ) : null}
    </>
  );
}
