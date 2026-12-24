import { useState } from "react";
import { type MileagePoint, miles } from "./planPresentation";
import styles from "./plan.module.css";

// Native buttons keep the pointer, touch, keyboard and screen reader paths identical.
export function WeeklyPlanAdherenceChart({
  data,
  onWeek,
}: {
  data: MileagePoint[];
  onWeek: (index: number) => void;
}) {
  const [index, setIndex] = useState<number | null>(null);
  if (!data.length) return null;
  const ceiling = Math.max(5, Math.ceil(Math.max(...data.flatMap((d) => [d.planned, d.actual ?? 0])) / 5) * 5);
  const initial = Math.max(
    0,
    data.findLastIndex((d) => d.actual != null),
  );
  const active = data[index ?? initial] ?? data[0];
  const describe = (d: MileagePoint) =>
    "Week " +
    d.weekNumber +
    " · " +
    d.range +
    " · " +
    (d.actual == null ? "Actual unavailable" : miles(d.actual) + " actual") +
    " · " +
    miles(d.planned) +
    " planned · " +
    d.state;
  return (
    <div className={styles.chart}>
      <div className={styles.line}>
        <h3>Weekly mileage</h3>
        <span className={styles.legend}>
          <i />
          Actual
          <i />
          Scheduled · mi
        </span>
      </div>
      <div className={styles.plot}>
        <div aria-hidden className={styles.axis}>
          <span>{ceiling}</span>
          <span>{ceiling / 2}</span>
          <span>0</span>
        </div>
        <div
          role="group"
          aria-label="Weekly mileage. Use arrow keys to move. Select a week for session evidence."
          className={styles.bars}
        >
          {data.map((d, i) => (
            <button
              type="button"
              key={i}
              aria-label={describe(d)}
              tabIndex={active === d ? 0 : -1}
              data-active={active === d}
              data-partial={d.state === "Partial"}
              onFocus={() => setIndex(i)}
              onMouseEnter={() => setIndex(i)}
              onClick={() => onWeek(d.weekIndex)}
              onKeyDown={(e) => {
                const move = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: data.length - 1 }[e.key];
                if (move == null) return;
                e.preventDefault();
                const target = e.currentTarget.parentElement?.children[
                  Math.max(0, Math.min(move, data.length - 1))
                ] as HTMLElement;
                target?.focus();
              }}
            >
              <span aria-hidden>
                {d.actual != null && <i style={{ height: (d.actual / ceiling) * 100 + "%" }} />}
                <i style={{ height: (d.planned / ceiling) * 100 + "%" }} />
              </span>
              <small aria-hidden>{d.weekNumber}</small>
            </button>
          ))}
        </div>
      </div>
      <p className={styles.readout} aria-live="polite">
        {describe(active)}
      </p>
    </div>
  );
}
