import type { HealthWorkout } from "@/types/healthWorkout";
import { activitySourceLabel } from "@/utils/reporting/activitySource";

export function ActivitySourceSelect({ activities, value, onChange }: {
  activities: readonly HealthWorkout[];
  value: string;
  onChange: (source: string) => void;
}) {
  const sources = new Set(activities.map(activitySourceLabel));
  if (value) sources.add(value);
  return <label className="grid gap-1 text-xs font-semibold text-textSecondary">
    Source
    <select value={value} onChange={(event) => onChange(event.target.value)} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-textPrimary">
      <option value="">All sources</option>
      {[...sources].sort().map((source) => <option key={source}>{source}</option>)}
    </select>
  </label>;
}
