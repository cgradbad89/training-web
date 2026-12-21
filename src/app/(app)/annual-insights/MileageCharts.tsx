import { useId, useState, type KeyboardEvent } from "react";
import { ReportingSection } from "@/components/ui/redesign/ReportingPrimitives";
import { changeLabel, comparison, display, type Series } from "./annualAnalysis";
import type { ShowEvidence } from "./Comparisons";
import styles from "./annual.module.css";

function Chart({ series, kind, open }: { series: Series[]; kind: "monthly" | "cumulative"; open: ShowEvidence }) {
  const cumulative = kind === "cumulative",
    title = cumulative ? "Cumulative mileage" : "Monthly mileage";
  const [cursor, setCursor] = useState(0),
    [index, setIndex] = useState<number | null>(null);
  const [line, setLine] = useState(0);
  const hint = useId(),
    months = series[0].points;
  const point = index ?? months.length - 1;
  const step = Math.ceil(Math.max(1, ...series.flatMap((s) => s.points.map((p) => p[kind].value ?? 0))) / 4);
  const max = step * 4;
  function navigate(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.key === "Escape") {
      setIndex(null);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setIndex(i);
      setLine((line + series.length + (e.key === "ArrowUp" ? -1 : 1)) % series.length);
      return;
    }
    const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: months.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    e.currentTarget.parentElement
      ?.querySelectorAll("button")
      [Math.max(0, Math.min(next, months.length - 1))]?.focus();
  }
  function activate(i: number, which: number) {
    open({ range: series[which].points[i][kind].range, metric: "miles" });
  }
  return (
    <ReportingSection title={title}>
      <div className={styles.legend}>
        {series.map((s, j) => (
          <span key={s.year} data-series={j}>
            {s.year} · mi
          </span>
        ))}
      </div>
      <div
        className={styles.plot}
        role="group"
        aria-label={title + ". Left and right for months, up and down for years. Enter opens supporting runs."}
      >
        {[0, 1, 2, 3, 4].map((tick) => (
          <div key={tick} className={styles.tick} aria-hidden="true" style={{ bottom: tick * 25 + "%" }}>
            <span>{tick * step}</span>
          </div>
        ))}
        {cumulative && (
          <svg aria-hidden="true" viewBox={"0 0 " + months.length + " " + max} preserveAspectRatio="none">
            {series.map((s, j) => (
              <g key={s.year} data-series={j}>
                {s.points.map((p, i) => {
                  const previous = s.points[i - 1];
                  if (
                    !previous ||
                    previous.monthly.value === null ||
                    p.monthly.value === null ||
                    previous.cumulative.value === null ||
                    p.cumulative.value === null
                  )
                    return null;
                  return (
                    <line
                      key={i}
                      x1={i - 0.5}
                      x2={i + 0.5}
                      y1={max - previous.cumulative.value}
                      y2={max - p.cumulative.value}
                      vectorEffect="non-scaling-stroke"
                      stroke="currentColor"
                      strokeWidth={2.5}
                      strokeDasharray={[undefined, "6 3", "2 3"][j]}
                    />
                  );
                })}
              </g>
            ))}
          </svg>
        )}
        <div className={styles.axis} aria-hidden="true">
          {months.map((p) => (
            <span key={p.label}>{p.label.slice(0, 3)}</span>
          ))}
        </div>
        {months.map((p, i) => (
          <button
            key={p.label}
            type="button"
            tabIndex={i === cursor ? 0 : -1}
            aria-label={
              title +
              " · " +
              p.label +
              " · " +
              series[line].year +
              " · " +
              display("miles", series[line].points[i][kind].value)
            }
            aria-describedby={index === i ? hint : undefined}
            onKeyDown={(e) => navigate(e, i)}
            onFocus={() => {
              setCursor(i);
              setIndex(i);
            }}
            onBlur={(event) => {
              setIndex(null);
              if (!event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) setLine(0);
            }}
            onMouseEnter={() => {
              setIndex(i);
              setLine(0);
            }}
            onMouseLeave={() => setIndex(null)}
            onClick={(e) => activate(i, e.detail ? Number((e.target as HTMLElement).dataset.series ?? 0) : line)}
          >
            {series.map((s, j) => {
              const pt = s.points[i],
                v = pt[kind].value;
              const pos = 50 + (j - (series.length - 1) / 2) * (76 / series.length) + "%";
              if (v === null || pt.monthly.value === null)
                return j === 0 ? (
                  <span className={styles.missing} key={s.year} aria-hidden="true">
                    —
                  </span>
                ) : null;
              return (
                <span
                  key={s.year}
                  data-series={j}
                  className={cumulative ? styles.dot : styles.bar}
                  style={
                    cumulative
                      ? { bottom: (v / max) * 100 + "%" }
                      : {
                          height: (v / max) * 100 + "%",
                          left: pos,
                          width: "min(" + 66 / series.length + "%, 3rem)",
                        }
                  }
                />
              );
            })}
          </button>
        ))}
      </div>
      <div id={hint} className={styles.chartInfo} aria-live="polite">
        <div role={index === null ? undefined : "tooltip"}>
          {series.map((s, j) => {
            const p = s.points[point],
              o = p[kind];
            const delta = j ? changeLabel("miles", comparison(months[point][kind], o)) : null;
            return (
              <div key={s.year} data-series={j}>
                {index !== null && line === j ? "› " : ""}
                {o.range.end} · {o.value === null ? "No distance" : display("miles", o.value)}
                {o.limited ? " · limited" : ""}
                {o.status === "partial" ? "*" : ""}
                {p.partial ? " · partial month" : ""}
                {p.monthly.value === null && o.value !== null ? " · gap" : ""}
                {j && delta !== "—" ? " · selected " + delta : null}
              </div>
            );
          })}
        </div>
      </div>
    </ReportingSection>
  );
}

export function MileageCharts({
  series,
  open,
  choices,
  change,
  extra,
  showPrior,
  toggle,
  prior,
}: {
  prior: string | null;
  series: Series[];
  open: ShowEvidence;
  choices: string[];
  change: (s: string) => void;
  extra: string;
  showPrior: boolean;
  toggle: () => void;
}) {
  return (
    <div className={styles.chartGroup}>
      <div className={styles.tools}>
        {prior && (
          <label>
            <input type="checkbox" checked={showPrior} onChange={toggle} /> Compare {prior} · equivalent dates
          </label>
        )}
        {choices.length > 0 && (
          <label>
            Overlay{" "}
            <select value={extra} onChange={(e) => change(e.target.value)}>
              <option value="">No extra year</option>
              {choices.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div key={series.map((s) => s.year).join("-")} className={styles.charts}>
        <Chart series={series} kind="cumulative" open={open} />
        <Chart series={series} kind="monthly" open={open} />
      </div>
      <details className={styles.data}>
        <summary>Mileage by month</summary>
        <p>
          Use ← → for months and ↑ ↓ for years. Enter opens runs. Gaps mark missing distance. Cumulative totals
          include only measured miles. * Partial samples.
        </p>
        {series.map((s) => (
          <table key={s.year} className={styles.comparison}>
            <caption>{s.year} · recorded miles</caption>
            <thead>
              <tr>
                <th scope="col">Through</th>
                <th scope="col">Cumulative</th>
                <th scope="col">Monthly</th>
              </tr>
            </thead>
            <tbody>
              {s.points.map((p) => (
                <tr key={p.label}>
                  <th scope="row">
                    {p.monthly.range.end}
                    {p.partial ? " · partial" : ""}
                  </th>
                  {(["cumulative", "monthly"] as const).map((k) => (
                    <td key={k} data-label={k}>
                      {p[k].value === null ? (
                        "No distance"
                      ) : (
                        <button
                          className={styles.value}
                          type="button"
                          onClick={() => open({ range: p[k].range, metric: "miles" })}
                        >
                          {display("miles", p[k].value)}
                          {p[k].status === "partial" ? "*" : ""}
                        </button>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </details>
    </div>
  );
}
