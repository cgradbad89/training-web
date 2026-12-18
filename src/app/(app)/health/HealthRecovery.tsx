import { useState, type RefObject } from "react";
import { eachDate, resolveGoalForDate, shiftDate, type HealthGoalDoc } from "@/lib/ringMath";
import type { HealthMetric } from "@/services/healthMetrics";
import { averageRecordedSleep, recordedHealthValue, recordedSleepTime } from "@/utils/reporting/healthEvidence";

function displayDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
  });
}

function quantity(value: number | undefined, units: string, digits: number) {
  const recorded = recordedHealthValue(value);
  return recorded === undefined ? "Unavailable" : `${recorded.toFixed(digits)} ${units}`;
}

const panel = "rounded-2xl border border-border bg-card p-5";

export function HealthRecovery({ date, earliest, latest, records, readStatus, dateInputRef, goals, onDate, onTrends }: {
  date: string;
  earliest: string;
  latest: string;
  records: ReadonlyMap<string, HealthMetric>;
  readStatus: "loaded" | "pending" | "error" | "unloaded";
  dateInputRef: RefObject<HTMLInputElement | null>;
  goals: HealthGoalDoc[] | null;
  onDate: (date: string) => void;
  onTrends: () => void;
}) {
  const record = records.get(date);
  const goal = goals ? resolveGoalForDate(goals, "sleep_total_hours", date) : undefined;
  const [period, setPeriod] = useState(7);
  const historyStart = [earliest, shiftDate(date, 1 - period)].sort().at(-1) ?? date;
  const history = eachDate(historyStart, date);
  const nights = history.flatMap(day => {
    const row = records.get(day);
    return row && recordedHealthValue(row.sleep_total_hours) !== undefined ? [row] : [];
  });
  const average = averageRecordedSleep(nights);
  const scale = Math.max(1, ...nights.map(row => row.sleep_total_hours ?? 0));
  const sleep = [
    ["Sleep duration", quantity(record?.sleep_total_hours, "h", 1)],
    ["Awake time", quantity(record?.sleep_awake_mins, "min", 0)],
    ["Bedtime", recordedSleepTime(record?.sleep_start) ?? "Unavailable"],
    ["Wake time", recordedSleepTime(record?.sleep_end) ?? "Unavailable"],
    ["Sleep stages", "Unavailable"],
  ];
  return (
    <section aria-label="Recovery" className="grid min-w-0 grid-cols-1 gap-3">
      <div className={panel}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-textPrimary">Sleep and recovery</h2>
            <p className="mt-1 text-sm text-textSecondary">Apple Health history · {displayDate(date)}</p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <button type="button" disabled={date <= earliest} onClick={() => onDate(shiftDate(date, -1))}
              aria-label="Previous wake date" className="rounded-lg border border-border px-3 py-2 text-textPrimary disabled:opacity-40">
              <span aria-hidden="true">←</span>
            </button>
            <label className="grid gap-1 text-sm text-textSecondary">
              Wake date
              <input
                ref={dateInputRef} type="date" value={date} min={earliest} max={latest}
                onChange={(event) => onDate(event.currentTarget.value)}
                className="rounded-lg border border-border bg-surface px-3 py-2 text-textPrimary"
              />
            </label>
            <button type="button" disabled={date >= latest} onClick={() => onDate(shiftDate(date, 1))}
              aria-label="Next wake date" className="rounded-lg border border-border px-3 py-2 text-textPrimary disabled:opacity-40">
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
        {(readStatus !== "loaded" || !record) && (
          <p role="status" className="mt-3 text-sm text-textSecondary">
            {readStatus === "pending" ? "Loading health records for this date."
              : readStatus === "error" ? "The health records for this date could not be refreshed."
                : readStatus === "unloaded" ? "This date is outside the health history currently loaded."
                  : "No health record for this wake date."}
          </p>
        )}
      </div>

      <section aria-labelledby="sleep-period" className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="sleep-period" className="font-semibold">Recorded sleep</h2>
          <div role="group" aria-label="Sleep period" className="flex gap-1 rounded-lg bg-surface p-1">
            {[7, 30].map(days => <button key={days} type="button" aria-pressed={period === days} onClick={() => setPeriod(days)}
              className="min-h-11 rounded-lg px-3 text-sm font-semibold text-textSecondary aria-pressed:bg-card aria-pressed:text-primary">{days} days</button>)}
          </div>
        </div>
        <p className="mt-2 text-sm text-textSecondary">{historyStart} – {date} · {nights.length} of {history.length} wake dates · {average === null ? "Average unavailable" : average.toFixed(1) + " h average"}</p>
        <div aria-hidden="true" className="mt-3 flex h-20 items-end gap-1">
          {history.map(day => {
            const value = recordedHealthValue(records.get(day)?.sleep_total_hours);
            return <span key={day} className="min-w-0 flex-1 rounded-t bg-primary" style={{ height: value === undefined ? 0 : Math.max(2, 100 * value / scale) + "%" }} />;
          })}
        </div>
        <p className="mt-2 text-xs text-textSecondary">Loaded records only. Gaps mean no measured duration. See wake dates below for exact values.</p>
      </section>

      <section aria-labelledby="recovery-status" className={panel}>
        <h2 id="recovery-status" className="text-base font-semibold text-textPrimary">Recovery status</h2>
        <dl className="mt-3 grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-surface p-3">
            <dt className="text-xs text-textSecondary">Resting heart rate</dt>
            <dd className="mt-1 font-semibold">{quantity(record?.resting_hr || undefined, "bpm", 0)}</dd>
          </div>
          <div className="rounded-xl bg-surface p-3">
            <dt className="text-xs text-textSecondary">Nightly HRV</dt>
            <dd className="mt-1 font-semibold">Unavailable</dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="sleep-analysis" className={panel}>
        <h2 id="sleep-analysis" className="text-base font-semibold text-textPrimary">Sleep analysis</h2>
        <dl className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          {sleep.map(([label, value]) => (
            <div key={label} className="rounded-xl bg-surface p-3">
              <dt className="text-xs text-textSecondary">{label}</dt>
              <dd className="mt-1 break-words font-semibold text-textPrimary">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-sm text-textSecondary">
          {goal === undefined ? "Sleep goal unavailable" : `Sleep goal for this wake date · ${goal} h`}
        </p>
      </section>

      <div className={panel}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-textPrimary">Recent wake dates</h2>
          <button type="button" onClick={onTrends} className="text-sm font-semibold text-primary hover:underline">
            View sleep trends
          </button>
        </div>
        <ul className="mt-2 divide-y divide-border">
          {[...history].reverse().map((day) => (
            <li key={day} className="flex items-center justify-between gap-3 py-2 text-sm">
              <button type="button" onClick={() => onDate(day)} aria-pressed={day === date}
                className="min-h-11 rounded text-left text-primary hover:underline">
                {displayDate(day)}
              </button>
              <span className="tabular-nums text-textSecondary">{quantity(records.get(day)?.sleep_total_hours, "h", 1)}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function HealthOverviewEvidence({ records, start, end, avgSleep, avgRestingHr, validWeight, onRecovery }: {
  records: HealthMetric[];
  start: string;
  end: string;
  avgSleep: number | undefined;
  avgRestingHr: number | undefined;
  validWeight: (value: number | undefined) => boolean;
  onRecovery: () => void;
}) {
  const vo2 = records.reduce<HealthMetric | undefined>((latest, record) =>
    (record.vo2_max ?? 0) > 0 && Number.isFinite(record.vo2_max) && (!latest || record.date > latest.date)
      ? record : latest, undefined);
  const latestWeight = records.reduce<HealthMetric | undefined>((latest, record) =>
    validWeight(record.weight_lbs) && Number.isFinite(record.weight_lbs) && (!latest || record.date > latest.date)
      ? record : latest, undefined);
  const sameDayBmi = latestWeight?.bmi ? recordedHealthValue(latestWeight.bmi) : undefined;
  const lastSleep = records.reduce<HealthMetric | undefined>((latest, record) =>
    recordedHealthValue(record.sleep_total_hours) !== undefined && (!latest || record.date > latest.date)
      ? record : latest, undefined);
  const lastResting = records.reduce<HealthMetric | undefined>((latest, record) =>
    (record.resting_hr ?? 0) > 0 && Number.isFinite(record.resting_hr) && (!latest || record.date > latest.date)
      ? record : latest, undefined);
  return (
    <section aria-label="Health overview" className={`${panel} mb-5`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-textPrimary">Health summary</h2>
          <p className="mt-1 text-sm text-textSecondary">{start === end ? start : `${start} through ${end}`}</p>
        </div>
        <button type="button" onClick={onRecovery} className="text-sm font-semibold text-primary hover:underline">
          Inspect wake date
        </button>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm" aria-label="Sleep and resting heart rate">
        <div className="rounded-xl bg-surface p-3">
          <dt className="text-textSecondary">{start === end ? "Sleep" : "Average recorded sleep"}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums sm:text-2xl">{quantity(avgSleep, "h", 1)}</dd>
          {start === end && lastSleep && <dd className="text-xs text-textSecondary">Wake date · {lastSleep.date}</dd>}
          {start !== end && lastSleep && <dd className="text-xs text-textSecondary">
            Latest {quantity(lastSleep.sleep_total_hours, "h", 1)} · {lastSleep.date}
          </dd>}
        </div>
        <div className="rounded-xl bg-surface p-3">
          <dt className="text-textSecondary">{start === end ? "Resting heart rate" : "Average resting heart rate"}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums sm:text-2xl">{quantity(avgRestingHr || undefined, "bpm", 0)}</dd>
          {start === end && lastResting && <dd className="text-xs text-textSecondary">Recorded · {lastResting.date}</dd>}
          {start !== end && lastResting && <dd className="text-xs text-textSecondary">
            Latest {quantity(lastResting.resting_hr, "bpm", 0)} · {lastResting.date}
          </dd>}
        </div>
      </dl>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-textSecondary">Apple Health VO₂ max</dt>
          <dd className="font-semibold">{quantity(vo2?.vo2_max, "mL/kg/min", 1)}</dd>
          {vo2 && <dd className="text-xs text-textSecondary">{vo2.date} · Sport unavailable</dd>}
        </div>
        <div>
          <dt className="text-textSecondary">Recorded weight</dt>
          <dd className="font-semibold">{quantity(latestWeight?.weight_lbs, "lb", 1)}</dd>
          {latestWeight && <dd className="text-xs text-textSecondary">{latestWeight.date}{sameDayBmi === undefined ? "" : ` · BMI ${sameDayBmi.toFixed(1)}`}</dd>}
        </div>
        <div><dt className="text-textSecondary">Fitness Age</dt><dd className="font-semibold">Unavailable</dd></div>
      </dl>
    </section>
  );
}
