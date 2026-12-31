import type { reviewBreathing, reviewOvernightHrv } from "@/lib/garmin/expansion/overnight.server";
import { quantity } from "./DailyContext";
import styles from "./Evidence.module.css";

/** Disconnected synthetic comparison. No observations join the ordinary daily document. */
export function ProviderContext({ date, asOf, hrv, respiration }: {
  date: string;
  asOf: number;
  hrv?: ReturnType<typeof reviewOvernightHrv>;
  respiration?: ReturnType<typeof reviewBreathing>;
}) {
  const average = hrv?.source === "garmin" && hrv.sourceDate === date && hrv.observedAt <= asOf
    ? hrv.averageMs : undefined;
  const rate = respiration?.source === "garmin" && respiration.sourceDate === date && respiration.observedAt <= asOf
    ? respiration.averageRate : undefined;
  if (average === undefined && rate === undefined) return null;
  return <section aria-label="Additional Garmin sources" className={styles.group}>
    <div className={styles.card}>
      <h2>Additional Garmin sources</h2>
      <p>Synthetic comparison · <time dateTime={date}>{date}</time></p>
      <dl className={styles.grid}>
        <div><dt>Nightly HRV average</dt><dd>{quantity(average, "ms")}</dd></div>
        <div><dt>Daily respiration</dt><dd>{quantity(rate, "breaths/min")}</dd></div>
      </dl>
      <p>These provider averages have separate recording windows. Exact coverage is unknown.</p>
    </div>
  </section>;
}
