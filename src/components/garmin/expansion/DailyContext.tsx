import { readDailySelection, type DailySelection } from "@/lib/garmin/expansion/daily";
import styles from "./Evidence.module.css";

export function quantity(n: number | undefined, unit: string) {
  if (n === undefined) return "Unavailable";
  const value = n > 0 && n < 0.001 ? "<0.001" : n.toLocaleString("en-US", { maximumFractionDigits: 3 });
  return unit ? value + " " + unit : value;
}

function duration(seconds?: number) {
  if (seconds === undefined) return "Unavailable";
  if (!seconds) return "0 min";
  return [seconds >= 60 && Math.floor(seconds / 60) + " min", seconds % 60 && seconds % 60 + " sec"]
    .filter(Boolean).join(" ");
}

const messages = {
  pending: "Loading Garmin readings…",
  unloaded: "This day has not been loaded.",
  failed: "Garmin readings could not be refreshed.",
  retained: "Saved readings may be stale.",
  loaded: "",
};

/** Health Recovery details. Reuses the exact selected day, with no reader or side effects. */
export function DailyContext(props: DailySelection) {
  const day = readDailySelection(props);
  if (!day) return null;
  const values = day.readings;
  const night = values?.night;
  return <section aria-label="Garmin daily details" className={styles.group}>
    <div className={styles.card}>
      <h2>Energy and sleep details</h2>
      <p>Garmin · <time dateTime={day.date}>{day.date}</time>{day.partial && " · Partial day"}</p>
      {messages[day.status] && <p role="status">{messages[day.status]}</p>}
      {"empty" in day && <p role="status">No Garmin readings for these details on this date.</p>}
      {values && <>
        <h3>Daily energy</h3>
        <dl className={styles.grid}>
          <div><dt>Active</dt><dd>{quantity(values.active, "kcal")}</dd></div>
          <div><dt>Resting</dt><dd>{quantity(values.resting, "kcal")}</dd></div>
          <div><dt>Total reported</dt><dd>{quantity(values.total, "kcal")}</dd></div>
        </dl>
        <p>{values.conflict ? "The reported total conflicts with its components. " : ""}
          Daily totals include activity. Workout calories are never added here.</p>
        <h3>Sleep by wake date</h3>
        {night ? <dl className={styles.grid}>
          <div><dt>Awakenings</dt><dd>{quantity(night.awakenings, "")}</dd></div>
          <div><dt>Average sleeping HR</dt><dd>{quantity(night.sleepingBpm, "bpm")}</dd></div>
          <div><dt>Average sleep stress</dt><dd>{quantity(night.sleepStress, "/ 100")}</dd></div>
          <div><dt>Sleeping respiration</dt><dd>{quantity(night.breathsPerMinute, "breaths/min")}</dd></div>
          <div><dt>Naps</dt><dd>{duration(night.napSeconds)}</dd></div>
        </dl> : <p>A confirmed main night with start and end times is required.</p>}
        <p>Naps stay separate from main sleep. Exact refresh time and full-day coverage are unknown.</p>
      </>}
    </div>
  </section>;
}
