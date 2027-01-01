"use client";

import { createContext, useContext } from "react";
import { selectRunningVo2, type RunningVo2Feed, type RunningVo2Reading } from "@/lib/garmin/runningVo2";

// Absent unless the separately gated, owner-scoped reader is active.
export const RunningVo2Context = createContext<RunningVo2Feed | null>(null);

const issues = {
  missing: "Garmin returned no estimate for the latest checked date.",
  unsupported: "The source did not confirm a running estimate.",
  invalid: "The latest Garmin estimate could not be validated.",
  conflict: "The latest Garmin readings disagree.",
  failed: "The latest Garmin check failed.",
  withdrawn: "The latest Garmin estimate was withdrawn.",
};

function Estimate({ point }: { point: RunningVo2Reading }) {
  return <>
    <strong className="tabular-nums text-textPrimary">{point.value} {point.unit}</strong>
    {" · "}<time dateTime={point.sourceDate}>{point.sourceDate}</time>
    {" · "}{point.precision === "precise" ? "Precise estimate" : "Rounded estimate"}
  </>;
}

type Scope = {
  uid: string | null;
  epoch: number;
  isSessionCurrent: (epoch: number) => boolean;
  end: string;
  inInsights?: boolean;
};

export function RunningVo2Evidence({ uid, epoch, isSessionCurrent, end, inInsights }: Scope) {
  const feed = useContext(RunningVo2Context);
  if (!feed && !inInsights) return null;
  const current = feed && uid && feed.uid === uid && feed.epoch === epoch && isSessionCurrent(epoch) ? feed : null;
  const selected = current?.state === "ready"
    ? selectRunningVo2(current.history, current.uid, end, new Date(), current.staleAfterDays) : null;
  const latest = selected?.readings[0];
  const loading = current?.state === "loading";
  const reason = !feed ? "Garmin running estimates aren’t connected." :
    loading ? "Loading Garmin running estimates…" :
    current?.state === "retired" ? "This view expired. Check again for the latest running estimates." :
    current?.state === "failed" ? "Garmin running history could not load." :
    current?.state === "unsupported" ? issues.unsupported :
    !selected ? "Garmin running history could not be verified." :
    selected.issue ? issues[selected.issue] :
    !latest && current?.state === "ready" && current.history.truncated ? "No estimate in the available history by " + end + "." :
    !latest ? "No qualified Garmin running estimate was available by " + end + "." : null;

  return (
    <div aria-label="Garmin running VO₂ max" role="group"
      className={"min-w-0 text-sm text-textSecondary [overflow-wrap:anywhere]" +
        (inInsights ? "" : " rounded-2xl border border-border bg-card p-4")}>
      <p className="font-semibold text-textPrimary">
        {latest ? "Garmin running VO₂ max" : loading ? "Running VO₂ max" : "Running VO₂ max unavailable"}
      </p>
      {latest && selected && <>
        <p className="mt-1"><Estimate point={latest} /></p>
        <p className="mt-1 text-xs">
          {selected.stale && <strong className="text-warning">Stale estimate · </strong>}
          {selected.ageDays === 0 ? "Recorded on " + end :
            selected.ageDays + (selected.ageDays === 1 ? " day" : " days") + " before " + end}
          {selected.stale === null && " · Freshness not assessed"}
        </p>
      </>}
      {current?.state === "ready" && current.history.truncated && (
        <p className="mt-1 text-xs">Recent Garmin history only. Earlier estimates may be outside this view.</p>
      )}
      {reason && <p role="status" className="mt-1 text-xs">{reason}</p>}
      {current?.state === "retired" && (
        <button type="button" onClick={current.refresh}
          className="min-h-11 py-2 text-left text-sm font-medium text-chart-primary underline focus-visible:outline-2 focus-visible:outline-offset-2">
          Refresh running estimates
        </button>
      )}
      {latest && selected && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer py-2 font-medium text-chart-primary [--color-primary-raw:var(--color-chart-primary-raw)] focus-visible:outline-2 focus-visible:outline-offset-2">
            Garmin running history through {end}
          </summary>
          <p>Device estimates by Garmin calendar date. Only recorded dates are shown.</p>
          <ol className="mt-2 space-y-2" aria-label="Dated Garmin running estimates">
            {selected.readings.map(point => <li key={point.sourceDate}>
              <Estimate point={point} />
              <p>Available to Training Web <time dateTime={new Date(point.availableAt).toISOString()}>
                {new Date(point.availableAt).toISOString().slice(0, 19).replace("T", " ")} UTC
              </time></p>
            </li>)}
          </ol>
        </details>
      )}
    </div>
  );
}
