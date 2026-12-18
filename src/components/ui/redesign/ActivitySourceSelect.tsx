import type { HealthWorkout } from "@/types/healthWorkout";
import { activitySourceLabel } from "@/utils/reporting/activitySource";

export function ActivitySourceSelect({ activities, value, onChange, compact = false }: {
  compact?: boolean;
  activities: readonly HealthWorkout[];
  value: string;
  onChange: (source: string) => void;
}) {
  const sources = new Set(activities.map(activitySourceLabel));
  if (value) sources.add(value);
  return <label className={compact ? "min-w-0" : "grid gap-1 text-xs font-semibold text-textSecondary"}>
    <span className={compact ? "sr-only" : undefined}>Source</span>
    <select value={value} onChange={(event) => onChange(event.target.value)} className={compact ? "min-h-11 max-w-full rounded-lg border border-border bg-card px-3" : "rounded-lg border border-border bg-surface px-3 py-2 text-sm text-textPrimary"}>
      <option value="">All sources</option>
      {[...sources].sort().map((source) => <option key={source}>{source}</option>)}
    </select>
  </label>;
}
