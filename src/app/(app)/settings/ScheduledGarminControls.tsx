"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { garminSyncStatus, type SyncAction, type SyncStatus } from "@/services/garminSyncClient";

const reasons = {
  excluded: "This activity is excluded from Garmin Sync.",
  before_cutoff: "Started before the approved cutoff.",
  before_activation: "Started before routine sync was activated.",
  other_activity_type: "This activity is outside outdoor running.",
  manual_or_structured: "Garmin marked this as manual or linked to a structured workout.",
  outdoor_unverified: "The original FIT file did not verify an eligible outdoor run.",
  identity_changed: "The activity details did not match its discovery record.",
  overlaps_workout: "Overlaps a workout already in Training Web.",
  already_imported: "Already imported.",
  credential_expired: "Garmin rejected the API key. Replace the expired or revoked key to resume sync.",
  access_token_expired: "The Garmin access token expired. The next eligible check will request a new token.",
  provider_unavailable: "Garmin could not complete the request.",
  provider_rate_limited: "Garmin asked Training Web to wait.",
  pending_settlement: "The last import still needs verification.",
  acquisition_limit: "The import limit for this check, day or month was reached.",
  budget_limit: "New sync work has stopped at the $8 monthly threshold.",
  storage_limit: "The storage limit was reached.",
  incomplete_discovery: "Garmin did not return a complete activity list. The checkpoint was preserved.",
  already_running: "A sync is already running.",
  manual_limit: "Manual checks are limited to two per day with ten minutes between checks.",
  first_import_required: "The first import must reconcile before routine checks begin.",
};
const button = "rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm font-semibold text-[var(--foreground)] disabled:opacity-50";
const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short",
});
const date = (value: number | string) => formatter.format(new Date(value));

export function ScheduledGarminControls({ user, refresh }: { user: User; refresh: () => Promise<void> }) {
  const [status, setStatus] = useState<SyncStatus>();
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const current = useRef<AbortController | null>(null);
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  const act = useCallback(async (action: SyncAction) => {
    if (current.current) return;
    const request = new AbortController();
    current.current = request;
    setBusy(true);
    try {
      const result = await garminSyncStatus(user, action, request.signal);
      if (request.signal.aborted) return;
      setUnavailable(false);
      setStatus(result);
      if (result.result?.status === "imported") await refreshRef.current();
    } catch {
      if (!request.signal.aborted) setUnavailable(true);
    } finally {
      if (current.current === request) {
        current.current = null;
        setBusy(false);
      }
    }
  }, [user]);

  useEffect(() => {
    void act("status");
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [act]);

  const last = status?.result ?? status?.last;
  const error = last?.errorCode;
  return (
    <div className="space-y-3 text-sm text-[var(--foreground)]">
      {unavailable && <p role="alert" className="text-danger">Garmin Sync is unavailable. Workout editing is available separately.</p>}
      {status && <>
        <p role="status">{status.running ? "Sync in progress" : status.paused ? "Sync paused" : "Hourly sync on"}</p>
        {last && <p>Last check {date(last.ranAt)} · {last.status.replaceAll("_", " ")}</p>}
        {status.budgetStopped ? <p role="alert" className="text-danger">{reasons.budget_limit}</p> :
          status.budgetWarning ? <p role="alert" className="text-warning">Estimated Garmin Sync cost has passed $5 this month.</p> : null}
        <p>Estimated cost for {status.budgetMonth} · ${status.estimatedCost.toFixed(2)} of $10</p>
        {error && <p role="status" className="text-warning">{reasons[error]}</p>}
        {status.issues.length > 0 && (
          <ul className="space-y-1" aria-label="Skipped and deferred Garmin activities">
            {status.issues.map(issue => (
              <li key={issue.id}>{date(issue.startMs)} · {issue.id} · {issue.state}. {reasons[issue.reason]}</li>
            ))}
          </ul>
        )}
      </>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || unavailable || status?.paused !== false || status.budgetStopped || status.running}
          onClick={() => void act("manual")}>Sync Now</button>
        <button className={button} disabled={busy} onClick={() => void act("status")}>Check status</button>
        {status?.hourly && <button className={button} disabled={busy || unavailable}
          onClick={() => void act(status.paused ? "resume" : "pause")}>{status.paused ? "Resume sync" : "Pause sync"}</button>}
        {status?.firstArmed && !status.firstStarted && <button className={button} disabled={busy || unavailable || status.budgetStopped}
          onClick={() => void act("one_time")}>Import December 22 run</button>}
        {status?.firstStarted && !status.firstSettled && <button className={button} disabled={busy || unavailable || status.running}
          onClick={() => void act("reconcile_first")}>Verify first import</button>}
      </div>
    </div>
  );
}
