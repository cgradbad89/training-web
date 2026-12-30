import Link from "next/link";
import { ChevronRight, Gauge, HeartPulse } from "lucide-react";
import type { ReactNode } from "react";
import type { QualityObservation } from "@/utils/trainingQualityObservations";
import { formatPaceLabel } from "@/utils/pace";
import { parseLocalDate } from "@/utils/dates";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { miles, shortDate, type Remember } from "./planPresentation";
import styles from "./plan.module.css";

type Kind = "efficiency" | "durability";
const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(1) + "%";

export function duration(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 1) return "<1s";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const s = seconds % 60;
  return [h && h + "h", m && m + "m", s && s.toLocaleString("en-US") + "s"].filter(Boolean).join(" ");
}

export function recordingDate(row: QualityObservation) {
  const date = shortDate(row.run.startDate);
  return row.sequence > 1 ? date + " · Run " + row.sequence : date;
}

// Keep the analysis reasons stable while describing the effective clock.
export function qualityReason(reason: string) {
  if (reason === "Zone time exceeds recorded time") return "Zone time exceeds run time";
  if (reason === "Recorded duration unavailable") return "Duration unavailable";
  return reason;
}

export function distance({ run }: QualityObservation) {
  const n = recordedRunMiles(run);
  return n === null ? "Distance unavailable" : miles(n);
}

export function source(row: QualityObservation) {
  const setting = row.setting === "indoor" ? " · Indoor" : row.setting === "unknown" ? " · Setting unknown" : "";
  return activitySourceLabel(row.run) + setting + (row.corrected ? " · Corrected" : "");
}

export function RecordingLink({ row, group, remember, children, className }: {
  row: QualityObservation; group: string; remember: Remember; children: ReactNode; className?: string;
}) {
  const key = group + ":" + row.key;
  return (
    <Link className={className} prefetch={false} data-activity-return={key}
      href={"/runs/" + encodeURIComponent(row.run.workoutId)} onNavigate={() => remember(key)}>
      {children}<ChevronRight size={15} aria-hidden="true" />
    </Link>
  );
}

function Context({ row, kind, remember }: { row: QualityObservation; kind: Kind; remember: Remember }) {
  const { avgHeartRate: hr, avgPaceSecPerMile: pace, durationSeconds } = row.run;
  return (
    <RecordingLink row={row} group={kind} remember={remember} className={styles.recording}>
      <span>
        <strong>{distance(row)} · {formatPaceLabel(pace ?? 0)} /mi</strong>
        <small>{duration(durationSeconds)} · {hr && hr > 0 && Number.isFinite(hr) ? Math.round(hr) + " bpm" : "HR unavailable"}</small>
      </span>
      <span>Run Detail</span>
    </RecordingLink>
  );
}

type Point = { row: QualityObservation; value: number };
function Plot({ points, selected, select, kind, weeks }: {
  points: Point[]; selected: Point; select: (key: string) => void; kind: Kind; weeks: string[];
}) {
  const bound = Math.max(2, 2 * Math.ceil((Math.max(...points.map(p => Math.abs(p.value))) + 0.4) / 2));
  const metric = kind === "efficiency" ? "vs. 60-day baseline" : "HR drift";
  return (
    <div className={styles.qualityPlot} role="group" aria-label={metric + " by run. Gaps have no qualifying observation."}>
      <div className={styles.qualityAxis} aria-hidden="true"><span>+{bound}%</span><span>0%</span><span>−{bound}%</span></div>
      <div className={styles.graph}>
        {points.map(({ row, value }) => {
          const y = 50 - value / bound * 50;
          const left = (row.day + 0.5) / 56 * 100 + "%";
          return (
            <button type="button" key={row.key} style={{ left, top: y + "%" }}
              aria-label={[recordingDate(row), distance(row), source(row), signed(value), metric].join(" · ")}
              aria-pressed={row === selected.row} onClick={() => select(row.key)}>
              <span aria-hidden="true" style={{ height: "calc(var(--height) * " + Math.abs(y - 50) / 100 + ")", transform: value < 0 ? "translateY(-100%)" : undefined }} />
            </button>
          );
        })}
      </div>
      <div className={styles.ticks} aria-hidden="true">
        {[0, 4, 7].map(i => <span key={i}>{shortDate(parseLocalDate(weeks[i]))}</span>)}
      </div>
    </div>
  );
}

function explanation(rows: QualityObservation[], candidates: QualityObservation[], easy: boolean, complete: boolean) {
  if (!rows.length) return complete ? "No runs recorded in this period." : "No runs loaded in this period.";
  if (!easy && !candidates.length) return "No completed runs of 6+ mi in the loaded history.";
  if (easy && !complete) return "Earlier runs may be missing from the 60-day baseline.";
  const row = candidates[0];
  if (!easy) return "No comparable outdoor HR drift. Review the recorded runs for details.";
  if (!row) {
    if (rows.every(r => !r.measured)) return rows.some(r => r.screen === "HR settings changed")
      ? "Saved zones no longer match current HR settings."
      : "No matching zones. Average HR alone cannot establish time in Z1–2.";
    return "No completed run meets both time thresholds. See How it’s counted for individual runs.";
  }
  const { reason, priorCount } = row.efficiency;
  if (reason === "Building baseline") return "Building baseline. The latest candidate has " + priorCount + " prior runs with pace and HR. At least five are required.";
  if (reason === "Flat baseline") return "Prior efforts are too similar for an effort adjustment. Run Detail uses a flat baseline.";
  return "Latest candidate · " + (reason && qualityReason(reason)) + ". Review the runs below for details.";
}

export function QualityObservationCard({ kind, rows, complete, range, weeks, selectedKey, select, remember, expanded }: {
  kind: Kind; rows: QualityObservation[]; complete: boolean; range: string; weeks: string[];
  selectedKey?: string; select: (key: string) => void; remember: Remember; expanded?: boolean;
}) {
  const easy = kind === "efficiency";
  const candidates = rows.filter(row => row[kind].candidate);
  const points = candidates.flatMap(row => {
    const value = row[kind].valuePct;
    return value === null ? [] : [{ row, value }];
  }).reverse();
  const selected = points.find(p => p.row.key === selectedKey) ?? points.at(-1);
  const alternative = easy ? rows.find(row => row.separateScore) : candidates[0];
  const n = candidates.length;
  const count = n + (n === 1 ? " run" : " runs");
  const compared = easy ? n + " predominantly easy " + (n === 1 ? "run" : "runs") + " compared" : count + " of 6+ mi with drift";
  const title = easy ? "Easy-run efficiency" : "Long-run durability";
  const Icon = easy ? Gauge : HeartPulse;
  return (
    <section className={styles.card + " " + styles.observations} aria-label={title} data-kind={kind}>
      <h2><Icon size={19} aria-hidden="true" />{title}</h2>
      <p>{n > 0 && <>{points.length} of {compared} · </>}{range}
        {easy && <span className="block mt-1">90%+ coverage · 90%+ of measured time in Z1–2</span>}
      </p>
      {selected ? <>
        <div className={styles.reading} aria-live="polite" aria-atomic="true">
          <div><strong>{signed(selected.value)}</strong><small>{easy ? "vs. 60-day baseline" : "HR drift"}</small></div>
          <div><b>{recordingDate(selected.row)}</b><small>{source(selected.row)}</small></div>
        </div>
        {points.length > 1
          ? <Plot points={points} selected={selected} select={select} kind={kind} weeks={weeks} />
          : <p>One observation. No trend shown.</p>}
        <Context row={selected.row} kind={kind} remember={remember} />
        <p>{easy ? "Speed per heartbeat compared with the expected value at this effort." :
          "Change in average HR from first half to second. No pace adjustment."}</p>
      </> : <>
        <div className={styles.unavailable}>
          <strong>{easy ? !complete ? "History incomplete" : "No easy-run comparison" : "HR drift unavailable"}</strong>
          {explanation(rows, candidates, easy, complete)}
        </div>
        {alternative && <>
          <p>{easy ? "Latest scored run outside comparison" : "Latest long run"} · {recordingDate(alternative)} · {source(alternative)}</p>
          <Context row={alternative} kind={kind} remember={remember} />
        </>}
      </>}
      <details open={expanded} data-quality-review={kind}>
        <summary>{n ? "Review " + count + " & method" : "How runs qualify"}</summary>
        {easy ? <>
          <p>Predominantly easy runs need 90%+ of run time measured and 90%+ of that time in Z1–2.
            Zone time cannot exceed run time. These display rules cannot confirm continuous sampling.</p>
          <p>Only confirmed outdoor runs without known corrections or structured efforts are compared. The baseline
            uses the prior 60 days at all efforts. At least five runs need pace and HR at varied efforts.
            Zero means expected speed per heartbeat, before the score’s cadence adjustment.</p>
        </> : <>
          <p>All recorded runs of 6+ mi count. Only comparable outdoor runs with stored HR drift are plotted.
            Indoor and unknown settings are listed separately.</p>
          <p>Garmin runs need an uninterrupted timer, at least 80% HR coverage in each half
            and no HR gap over 2 minutes. Only recorded readings count.</p>
          <p>Positive drift means second-half average HR rose relative to the first half. Zero means no change.
            Pace is whole-run context. Hills, pauses and changes in effort can affect drift.</p>
        </>}
        {points.length > 1 && <p>Each point is one run. Gaps have no qualifying observation. Select a dated value below to distinguish overlapping points.</p>}
        <ul>
          {candidates.map(row => {
            const { valuePct, reason } = row[kind];
            const date = recordingDate(row);
            return (
              <li className={styles.qualityEvidence} key={row.key}>
                <div>
                  <strong>{date} · {distance(row)}</strong>
                  <small>{source(row)}</small>
                  {easy && <small>{duration(row.measured)} of {duration(row.recorded)} measured · {duration(row.easy)} easy</small>}
                  {reason && <small>{qualityReason(reason)}{reason === "Building baseline" && " · " + row.efficiency.priorCount + " prior runs"}
                    {!easy && row.durability.nativeDrift !== null && " · HR drift " + signed(row.durability.nativeDrift)}</small>}
                </div>
                {valuePct !== null && <button type="button" aria-pressed={selected?.row === row} onClick={() => select(row.key)}>
                  <span className="sr-only">Select {date} · {distance(row)} · {source(row)} </span>{signed(valuePct)}
                </button>}
                <RecordingLink group={kind + "-review"} row={row} remember={remember}>
                  <span className="sr-only">{date} · {distance(row)} · </span>Run Detail
                </RecordingLink>
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
}
