import { useRef } from "react";
import Link from "next/link";
import { formatShortDate } from "@/utils/dates";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningShoe } from "@/types/shoe";
import type { shoeRotation } from "@/utils/reporting/shoeRotation";

export function ShoeRotation({ shoes, rotation }: {
  shoes: RunningShoe[];
  rotation: ReturnType<typeof shoeRotation>;
}) {
  const names = new Map(shoes.map((shoe) => [shoe.id, shoe.name]));
  const rows = [...rotation.assigned].sort((a, b) => b[1] - a[1]);
  const assignedMiles = rows.reduce((sum, [, miles]) => sum + miles, 0);
  return (
    <section aria-label="Shoe rotation" className="mb-5 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-textPrimary">28-day shoe rotation</h2>
        <p className="text-xs text-textSecondary">{rotation.from} through {rotation.through}</p>
      </div>
      {rows.length > 0 && (
        <div className="mt-3">
          <p className="mb-2 text-xs text-textSecondary">Share of {assignedMiles.toFixed(1)} assigned mi</p>
          <ul className="grid gap-2">
            {rows.map(([id, miles]) => {
              const share = miles / assignedMiles * 100;
              return (
                <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 text-sm text-textPrimary">
                  <span>{names.get(id) ?? "Shoe record unavailable"}</span>
                  <span className="tabular-nums">{miles.toFixed(1)} mi · {share.toFixed(0)}%</span>
                  <span className="col-span-2 h-1.5 overflow-hidden rounded-full bg-surface" aria-hidden="true">
                    <span className="block h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <p className="mt-3 text-sm text-textSecondary">
        Unassigned · {rotation.unassignedMiles.toFixed(1)} mi of {rotation.totalMiles.toFixed(1)} mi
      </p>
    </section>
  );
}

export function ShoeUsage({ runs, source, assignments, onSource, onNavigate }: {
  runs: HealthWorkout[];
  source: string | null;
  assignments: Record<string, string | null>;
  onSource: (source: string | null) => void;
  onNavigate: (runId: string, panel: HTMLElement | null) => void;
}) {
  const panel = useRef<HTMLUListElement>(null);
  const sources = [...new Set(runs.map(activitySourceLabel))].sort();
  const visible = source === null ? runs : runs.filter((run) => activitySourceLabel(run) === source);
  return (
    <div className="mt-2 min-w-0 border-t border-border pt-3">
      <label className="inline-grid gap-1 text-xs text-textSecondary">
        Activity source
        <select value={source ?? ""} onChange={(event) => onSource(event.currentTarget.value || null)}
          className="rounded-lg border border-border bg-card px-3 py-2 text-sm text-textPrimary">
          <option value="">All sources</option>
          {sources.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      {visible.length > 0 && (
        <p className="mt-2 text-xs text-textSecondary">
          {visible.length} {visible.length === 1 ? "run" : "runs"} · {visible.reduce((sum, run) => sum + run.distanceMiles, 0).toFixed(1)} mi
        </p>
      )}
      {visible.length === 0 ? (
        <p className="mt-3 text-sm text-textSecondary">No runs match this usage selection.</p>
      ) : (
        <ul ref={panel} data-activity-report-scroll className="mt-2 max-h-80 overflow-y-auto divide-y divide-border">
          {visible.map((run) => (
            <li key={run.workoutId}>
              <Link href={`/runs/${encodeURIComponent(run.workoutId)}`} prefetch={false}
                data-activity-return={`shoe-usage-run:${run.workoutId}`} onNavigate={() => onNavigate(run.workoutId, panel.current)}
                className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 rounded px-2 py-2 text-sm hover:bg-surface focus-visible:outline-2">
                <span className="min-w-0 text-primary">{resolveActivityTitle({
                  customTitle: run.customTitle, activityType: run.displayType, distanceMiles: run.distanceMiles,
                })}</span>
                <span className="text-xs text-textSecondary">{formatShortDate(run.startDate)} · {run.distanceMiles.toFixed(2)} mi · {activitySourceLabel(run)}
                  {assignments[run.workoutId] === null && " · No shoe selected"}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
