import { Activity, ChartNoAxesColumn, Timer } from "lucide-react";
import type { HealthWorkout } from "@/types/healthWorkout";
import { buildTrainingQuality } from "@/utils/trainingQuality";
import { parseLocalDate } from "@/utils/dates";
import styles from "./plan.module.css";

function time(seconds: number) {
  const n = seconds >= 3600 ? Math.round(seconds / 60) * 60 : Math.round(seconds);
  if (n < 60) return n + "s";
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor(n / 60) % 60;
  const remainder = n % 60;
  return [hours && hours + "h", minutes && minutes + "m", remainder && remainder + "s"].filter(Boolean).join(" ");
}
const label = (iso: string) => parseLocalDate(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const points = (value: number | null) => value === null ? "—" : value.toLocaleString("en-US", {maximumFractionDigits:1});
const bands = [
  { name: "Easy", zones: "Z1–2", key:"easySeconds", color:"bg-success" },
  { name: "Moderate", zones: "Z3", key:"moderateSeconds", color:"bg-warning" },
  { name: "Hard", zones: "Z4–5", key:"hardSeconds", color:"bg-danger" },
] as const;

export function TrainingQualityReport({ workouts, maxHr, restingHr, complete }: {
  workouts: HealthWorkout[]; maxHr: number; restingHr: number; complete: boolean;
}) {
  const report = buildTrainingQuality(workouts, {maxHr, restingHr}, new Date());
  const { weeks, measuredSeconds, measuredRuns, eligibleRuns, eligibleSeconds } = report;
  const withLoad = weeks.reduce((n,w) => n + w.runsWithLoad, 0);
  const peak = Math.max(1, ...weeks.flatMap(w => w.load === null ? [] : [w.load]));
  const rows = [...weeks].reverse();
  const current = label(rows[0].weekStart);
  const weekLabel = (index: number) => (
    <span className="font-medium">
      {label(rows[index].weekStart)}
      {index === 0 && <span className="sr-only"> in progress</span>}
    </span>
  );
  return (
    <div className="space-y-4" aria-label="Training quality" role="region">
      {!complete && <p role="status">Workout history is incomplete. Only loaded runs are included.</p>}
      <section className={styles.card}>
        <div className={styles.line}>
          <h2><Activity size={19} aria-hidden="true" />Last 8 weeks</h2>
          <span>Week of {current} in progress</span>
        </div>
        <dl className="my-4 grid grid-cols-2 divide-x divide-border">
          <div className="pr-3">
            <dt className="text-textSecondary">Running load</dt>
            <dd className="text-3xl font-semibold tracking-tight">{points(report.totalLoad)}</dd>
            <dd className="mt-1 text-xs text-textSecondary">{withLoad} of {eligibleRuns} runs</dd>
          </div>
          <div className="pl-4 sm:pl-6">
            <dt className="text-textSecondary">Easy share</dt>
            <dd className="text-3xl font-semibold tracking-tight">{report.easyShare === null ? "—" : Math.round(report.easyShare * 100) + "%"}</dd>
            <dd className="mt-1 text-xs text-textSecondary">Of measured time</dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border pt-3">
          <strong>Zone coverage</strong>
          <span>{measuredRuns} of {eligibleRuns} runs · {time(measuredSeconds)} of {time(eligibleSeconds)}</span>
        </div>
        {!eligibleRuns ? <p>No runs recorded in these eight weeks.</p> : measuredRuns < eligibleRuns &&
          <p>{eligibleRuns - measuredRuns} {eligibleRuns - measuredRuns === 1 ? "run lacks" : "runs lack"} current heart rate zones. Easy share uses only measured time.</p>}
      </section>

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <section className={styles.card}>
          <h2><ChartNoAxesColumn size={19} aria-hidden="true" />Weekly load</h2>
          <p>Weeks start Monday. A dash means no load was available.</p>
          <ol className="mt-4 space-y-1">
            {rows.map((week,i) => (
              <li key={week.weekStart} className="flex min-h-9 items-center gap-3">
                <div className="w-14 shrink-0">{weekLabel(i)}</div>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface" aria-hidden="true">
                  {week.load !== null && <div className="h-full rounded-full bg-primary" style={{width: (week.load / peak * 100) + "%"}} />}
                </div>
                <div className="min-w-9 text-right font-semibold">{points(week.load)}</div>
                <span className="sr-only">{week.runsWithLoad} of {week.runs} runs with load</span>
              </li>
            ))}
          </ol>
        </section>
        <section className={styles.card}>
          <h2><Timer size={19} aria-hidden="true" />Intensity</h2>
          <p>Share of measured time each week</p>
          <dl className="my-4 flex flex-wrap justify-between gap-x-2 gap-y-3">
            {bands.map(band => (
              <div key={band.key}>
                <dt className="flex items-center gap-1.5 text-xs font-medium">
                  <span className={"size-2.5 rounded-sm " + band.color} aria-hidden="true" />{band.name}
                </dt>
                <dd className="text-xs text-textSecondary">{band.zones}</dd>
                <dd className="font-semibold">{measuredSeconds ? time(weeks.reduce((sum,w)=>sum+w[band.key],0)) : "—"}</dd>
              </div>
            ))}
          </dl>
          {!measuredSeconds ? <p>No measured zone time in this period.</p> : (
            <ol className="space-y-1">
              {rows.map((week,i) => {
                const total = week.easySeconds + week.moderateSeconds + week.hardSeconds;
                return <li key={week.weekStart} className="flex min-h-7 items-center gap-3">
                  <div className="w-14 shrink-0">{weekLabel(i)}</div>
                  {total > 0 ? <div className="flex h-2.5 flex-1 overflow-hidden rounded-full" role="img"
                    aria-label={bands.map(b => b.name + " " + time(week[b.key])).join(", ")}>
                    {bands.map(b => <span key={b.key} className={b.color} style={{width: (week[b.key] / total * 100) + "%"}} />)}
                  </div> : <span className="flex-1 text-xs text-textSecondary">{week.runs ? "Unmeasured" : "No runs"}</span>}
                  <span className="text-right text-xs">{total ? time(total) : "—"}</span>
                </li>;
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
