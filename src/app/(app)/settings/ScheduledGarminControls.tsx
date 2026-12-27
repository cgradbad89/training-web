"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "firebase/auth";
import { CircleAlert, CircleCheck, CirclePause, Clock3, RefreshCw, SkipForward, TriangleAlert } from "lucide-react";
import { Chip, Tile, TileGrid, primaryButtonClass, secondaryButtonClass } from "@/components/secondary/SurfacePrimitives";
import { notifyHealthStored } from "@/utils/healthSyncEvents";
import { garminSyncStatus, type SyncAction, type SyncStatus } from "@/services/garminSyncClient";

const reasons = {
  excluded: "This activity is excluded from Garmin Sync.",
  before_cutoff: "Started before the approved cutoff.",
  before_activation: "Started before routine sync was activated.",
  other_activity_type: "This activity type is not imported.",
  manual_or_structured: "Garmin marked this as manual or linked to a structured workout.",
  outdoor_unverified: "The original FIT file did not verify an eligible outdoor run.",
  recording_unverified: "The original FIT file did not match this activity. It was not imported.",
  identity_changed: "The activity details did not match its discovery record.",
  overlaps_workout: "Overlaps a workout already in Training Web.",
  already_imported: "Already imported.",
  manual_entry: "This activity was entered manually in Garmin Connect.",
  not_original: "Garmin did not mark this as an original recording.",
  file_mismatch: "The recording file does not match this activity.",
  file_unsupported: "Training Web cannot read this recording format.",
  over_limit: "This run exceeds the 6-hour or 150 km limit.",
  attempts_exhausted: "Garmin Sync could not import this recording after three attempts.",
  already_recorded: "A workout already covers this start time.",
  decoder_unavailable: "The recording decoder is temporarily unavailable. Sync will try again.",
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
// Long labels wrap inside the shared 44 px buttons at narrow widths and 200 % text.
const wrap = "max-w-full py-2 text-center disabled:cursor-not-allowed";
const primaryButton = `${primaryButtonClass} ${wrap}`;
const button = `${secondaryButtonClass} ${wrap}`;
const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short",
});
const date = (value: number | string) => formatter.format(new Date(value));

/** Tinted message row. The icon and text carry the meaning; the tint only supports it. */
function Notice({ role, tone, children }: { role: "alert" | "status"; tone: "warning" | "danger"; children: ReactNode }) {
  const Icon = tone === "danger" ? CircleAlert : TriangleAlert;
  return (
    <div className={`flex min-w-0 items-start gap-2 rounded-xl border px-3 py-2.5 ${tone === "danger" ? "border-danger/30 bg-danger/5" : "border-warning/30 bg-warning/5"}`}>
      <Icon size={16} aria-hidden="true" className={`mt-0.5 shrink-0 ${tone === "danger" ? "text-danger" : "text-warning"}`} />
      <p role={role} className="min-w-0 text-textPrimary [overflow-wrap:break-word]">{children}</p>
    </div>
  );
}

function IssueRow({ issue }: { issue: SyncStatus["issues"][number] }) {
  const deferred = issue.state === "deferred";
  return (
    <li className="min-w-0 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 font-semibold text-textPrimary">{date(issue.startMs)}</span>
        <span className="min-w-0 text-xs tabular-nums text-textSecondary [overflow-wrap:anywhere]">{issue.id}</span>
        <Chip tone={deferred ? "warning" : "neutral"}>
          {deferred ? <Clock3 size={12} aria-hidden="true" /> : <SkipForward size={12} aria-hidden="true" />}
          {issue.state}
        </Chip>
      </div>
      <p className="mt-1 text-textSecondary [overflow-wrap:break-word]">{reasons[issue.reason]}</p>
    </li>
  );
}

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
      const health = result.health?.last;
      if (health?.status === "stored") notifyHealthStored(user.uid, health.ranAt);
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
  const health = status?.health?.last;
  const backfill = status?.backfill;
  const catchUpFrom = backfill?.catchUpFrom ?? status?.catchUpFrom;
  const imported = [status?.result, status?.last].find(check => check?.status === "imported");
  const StateIcon = status?.running ? RefreshCw : status?.paused ? CirclePause : CircleCheck;
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm text-textPrimary">
      {unavailable && <Notice role="alert" tone="danger">Garmin Sync is unavailable. Workout editing is available separately.</Notice>}
      {status && <>
        <p role="status">
          <Chip tone={status.running ? "primary" : status.paused ? "warning" : "success"}>
            <StateIcon size={14} aria-hidden="true" />
            {status.running ? "Sync in progress" : status.paused ? "Sync paused" : "Daily sync on"}
          </Chip>
        </p>
        <TileGrid columns={2}>
          {last && <Tile label="Last check" value={date(last.ranAt)} sub={last.status.replaceAll("_", " ")} />}
          {imported && <Tile label="Last successful import" value={date(imported.ranAt)} />}
          {status.health?.newestStored && <Tile label="Health coverage through" value={status.health.newestStored} />}
          {status.hourly && !status.paused && <Tile label="Next check" value="Daily at 9:07 AM Eastern" />}
          {backfill?.waiting !== undefined && <Tile label="Pending imports" value={String(backfill.waiting)} />}
          {last?.status === "failed" && <Tile label="Failed check" value={date(last.ranAt)} tone="danger" />}
          {health && <Tile label="Daily health check" value={date(health.ranAt)}
            sub={health.status === "stored" ? `${health.days} ${health.days === 1 ? "day" : "days"} updated` : health.status.replaceAll("_", " ")} />}
          <Tile label={`Estimated cost for ${status.budgetMonth}`} value={`$${status.estimatedCost.toFixed(2)} of $10`}
            tone={status.budgetStopped ? "danger" : status.budgetWarning ? "warning" : "default"} />
        </TileGrid>
        {backfill && <p className="text-textSecondary">{backfill.nextDate !== null
          ? "Searching older activities through " + backfill.throughDate + "."
          : backfill.waiting === undefined ? "Search complete."
          : backfill.waiting === 0 ? "Search complete. Nothing waiting."
          : backfill.waiting === 1 ? "Search complete. 1 activity still waiting to import."
          : "Search complete. " + backfill.waiting + " activities still waiting to import."}</p>}
        {catchUpFrom && <p className="text-textSecondary">Still checking older dates from {catchUpFrom}.</p>}
        {status.budgetStopped ? <Notice role="alert" tone="danger">{reasons.budget_limit}</Notice> :
          status.budgetWarning ? <Notice role="alert" tone="warning">Estimated Garmin Sync cost has passed $5 this month.</Notice> : null}
        {error && <Notice role="status" tone="warning">{reasons[error]}</Notice>}
        {health?.errorCode && <Notice role="status" tone="warning">Daily health was not updated. {reasons[health.errorCode]}</Notice>}
        {status.issues.length > 0 && (
          <ul className="divide-y divide-border border-y border-border" aria-label="Skipped and deferred Garmin activities">
            {status.issues.map(issue => <IssueRow key={issue.id} issue={issue} />)}
          </ul>
        )}
      </>}
      <div className="flex flex-wrap gap-2">
        <button className={primaryButton} disabled={busy || unavailable || status?.paused !== false || status.budgetStopped || status.running}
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
