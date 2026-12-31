import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, ChartNoAxesColumn, Info, Timer } from "lucide-react";
import type { HealthWorkout } from "@/types/healthWorkout";
import { buildTrainingQuality } from "@/utils/trainingQuality";
import { ReportingDialog } from "@/components/ui/redesign/ReportingPrimitives";
import { buildQualityObservations, type QualityObservation } from "@/utils/trainingQualityObservations";
import { restoreActivityReportPosition, type ActivityReportPosition } from "@/utils/reporting/activityReportReturn";
import { hasCurrentStoredLoad, resolveDisplayLoad } from "@/utils/trainingLoad";
import { HR_ZONE_MODEL_VERSION } from "@/utils/zones";
import { QualityObservationCard, RecordingLink, qualityReason, distance, duration, recordingDate, source } from "./QualityObservationCard";
import { shortDate, type Remember } from "./planPresentation";
import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";
import styles from "./plan.module.css";

function time(seconds: number) {
  if (!Number.isFinite(seconds)) return "—";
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

function loadMethod(run: HealthWorkout, maxHr: number, restingHr: number) {
  if (resolveDisplayLoad(run, maxHr, restingHr) === null) return "Load unavailable";
  if (!hasCurrentStoredLoad(run, maxHr, restingHr) || run.trainingLoadMethod === "avg-hr-fallback") return "V2 · average HR";
  return run.trainingLoadMethod === "streamed" ? "V2 · streamed HR" : "V2 · stored load";
}

type Filter = "all" | "measured" | "missing";
type Selection = { efficiency?: string; durability?: string };
export type QualityReturn = {
  scope: string;
  selection: Selection;
  reviews: string[];
  coverage: Filter | null;
};
type Props = {
  workouts: HealthWorkout[]; maxHr: number; restingHr: number; complete: boolean;
  correctedIds?: ReadonlySet<string>;
  historyVersion?: string;
  saved?: QualityReturn;
  position?: ActivityReportPosition;
  onReturnHandled?: () => void;
  remember?: (key: string, state: QualityReturn, panel?: HTMLElement | null) => void;
};
const noCorrections = new Set<string>();

export function TrainingQualityReport(props: Props) {
  const { workouts, maxHr, restingHr, complete, correctedIds = noCorrections, historyVersion } = props;
  const day = toLocalIsoDate(new Date());
  const data = useMemo(() => {
    const now = new Date();
    const anchors = { maxHr, restingHr };
    const report = buildTrainingQuality(workouts, anchors, now);
    const observations = buildQualityObservations({ workouts, anchors, complete, correctedIds, now });
    // Only navigation identity goes into history. No scores, traces or parent objects.
    const scope = JSON.stringify([day, maxHr, restingHr, complete, historyVersion, workouts.length,
      observations.map(o => [o.key, o.corrected, o.unfinished, o.run.zoneBreakdown?.computedAt])]);
    return { report, observations, now, scope };
  }, [workouts, maxHr, restingHr, complete, correctedIds, day, historyVersion]);
  return <Report key={data.scope} {...props} {...data} />;
}

function Report({ report, observations, now, scope, saved, position, onReturnHandled, remember, complete, maxHr, restingHr }: Props & {
  report: ReturnType<typeof buildTrainingQuality>; observations: QualityObservation[]; now: Date; scope: string;
}) {
  const [initial] = useState(() => saved?.scope === scope ? saved : undefined);
  const [selection, setSelection] = useState<Selection>(initial?.selection ?? {});
  const [coverage, setCoverage] = useState<Filter | null>(initial?.coverage ?? null);
  const trigger = useRef<HTMLButtonElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  useEffect(() => {
    if (!saved || restored.current) return;
    restored.current = true;
    if (initial && position) restoreActivityReportPosition(position, trigger.current);
    onReturnHandled?.();
  }, [initial, position, saved, onReturnHandled]);

  const save: Remember = key => {
    const reviews = Array.from(region.current!.querySelectorAll<HTMLDetailsElement>("details[open][data-quality-review]"),
      el => el.dataset.qualityReview!);
    const panel = region.current?.querySelector<HTMLElement>("[data-activity-report-scroll]");
    remember?.(key, { scope, selection, reviews, coverage }, panel);
  };
  const { weeks, measuredSeconds, measuredRuns, eligibleRuns, eligibleSeconds } = report;
  const start = parseLocalDate(weeks[0].weekStart);
  const range = shortDate(start) + (start.getFullYear() !== now.getFullYear() ? ", " + start.getFullYear() : "") + " – " + shortDate(now);
  const missing = eligibleRuns - measuredRuns;
  const clocksDiffer = observations.some(o => o.measured !== null && o.run.durationSeconds > 0 && o.measured > o.run.durationSeconds);
  const missingDuration = observations.some(o => o.recorded === null);
  const easy = weeks.reduce((sum, w) => sum + w.easySeconds, 0);
  const share = report.easyShare === null || !Number.isFinite(report.easyShare) ? "—" : Math.round(report.easyShare * 100) + "%";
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
    <div ref={region} className="space-y-4" aria-label="Training quality" role="region">
      {!complete && <p role="status" className={styles.unavailable}>Workout history is incomplete. Counts and durations include loaded runs only. Earlier runs may be missing.</p>}
      <section className={styles.card}>
        <div className={styles.line}>
          <h2><Activity size={19} aria-hidden="true" />Last 8 weeks</h2>
          <span>Week of {current} in progress</span>
        </div>
        <p className="font-medium">{range}, {now.getFullYear()} · Training Web V2 load</p>
        <dl className={styles.qualityFigures}>
          <div className="pr-3">
            <dt className="text-textSecondary">Running load</dt>
            <dd className="text-3xl font-semibold tracking-tight">{points(report.totalLoad)}</dd>
            <dd className="mt-1 text-xs text-textSecondary">{eligibleRuns ? withLoad + " of " + eligibleRuns + " runs" : complete ? "No eligible runs" : "No loaded runs"}</dd>
          </div>
          <div className="pl-4 sm:pl-6">
            <dt className="text-textSecondary">Easy share</dt>
            <dd className="text-3xl font-semibold tracking-tight">{share}</dd>
            <dd className="mt-1 text-xs text-textSecondary">Of measured time</dd>
          </div>
        </dl>
        <div className={styles.line + " border-t border-border pt-2"}>
          <strong>Zone coverage</strong>
          <button type="button" ref={trigger} aria-haspopup="dialog" aria-expanded={coverage !== null}
            className="inline-flex items-center gap-1.5 text-[0.8125rem] text-primary font-semibold"
            onClick={() => setCoverage("all")}>How it’s counted <Info size={15} aria-hidden="true" /></button>
        </div>
        {!eligibleRuns ? <p>{complete ? "No runs recorded in these eight weeks." : "No runs loaded for these eight weeks."}</p> : <>
          <dl className={styles.coverage}>
            <div><dt>Runs with zones</dt><dd><b>{measuredRuns}</b> of {eligibleRuns}<span className="sr-only"> runs</span></dd></div>
            <div><dt>Zone time / run time</dt><dd><b>{duration(measuredSeconds)}</b> / {duration(eligibleSeconds)}</dd></div>
          </dl>
          {!measuredRuns ? <p>No matching heart rate zones. Easy share is unavailable.</p> :
            missing > 0 && <p>{missing} of {eligibleRuns} runs {missing === 1 ? "lacks" : "lack"} matching zones. Easy share uses measured seconds only.</p>}
          {missingDuration && <p>Run time excludes runs without a usable duration.</p>}
          {clocksDiffer && <p>Zone time exceeds run time on some runs. The two clocks are shown independently.</p>}
        </>}
        {coverage && <ReportingDialog title="Zone coverage" placement="sheet" open restoreFocusTo={trigger} onClose={() => setCoverage(null)}>
          <div className={styles.methods} data-activity-report-scroll="">
            <p>Training Web · HR reserve v{HR_ZONE_MODEL_VERSION} · {restingHr}–{maxHr} bpm</p>
            <p>Each eligible run counts once, including direct Garmin imports. Run time includes positive durations after corrections.
              Measured time adds stored seconds from five zones matching current HR settings.</p>
            <dl>
              <div><dt>Easy · Z1–2</dt><dd>{measuredSeconds ? easy === 0 ? "0s" : duration(easy) : "—"}</dd></div>
              <div><dt>Total measured</dt><dd>{duration(measuredSeconds)}</dd></div>
              <div><dt>Easy share</dt><dd>{share}</dd></div>
            </dl>
            <p>Gaps, pauses and edits can make the clocks differ. Neither total is rescaled. Average HR can support V2 load
              but cannot supply zone time. New Garmin imports can include measured HR intervals. Earlier imports
              may have detail only. Apple runs need saved route zones. Easy-run efficiency has separate coverage and intensity requirements.</p>
            <label>Review eligible runs
              <select className="block w-full mt-2 rounded-lg border border-border bg-card p-2 text-textPrimary"
                value={coverage} onChange={e => setCoverage(e.target.value as Filter)}>
                <option value="all">All runs ({eligibleRuns})</option>
                <option value="measured">With zones ({measuredRuns})</option>
                <option value="missing">Without zones ({missing})</option>
              </select>
            </label>
            <p>Zone time / run time</p>
            <ul>
              {observations.filter(row => coverage === "all" || (coverage === "measured") === (row.measured !== null)).map(row => (
                <li key={row.key}>
                  <RecordingLink row={row} group="coverage" remember={save} className={styles.coverageRow}>
                    <span><strong>{recordingDate(row)} · {distance(row)}</strong>
                      <small>{source(row)} · {loadMethod(row.run, maxHr, restingHr)}</small>
                      {row.unfinished && <small>Run unfinished</small>}
                      {row.zoneReason ? <small>{row.zoneReason}</small> :
                        row.screen && <small>{row.screen.startsWith("Below") && "Easy-run screen · "}{qualityReason(row.screen)}</small>}
                      {row.recorded === null && row.screen !== "Recorded duration unavailable" && <small>Duration unavailable</small>}
                    </span>
                    <span>{duration(row.measured)} / {duration(row.run.durationSeconds)}</span>
                  </RecordingLink>
                </li>
              ))}
            </ul>
          </div>
        </ReportingDialog>}
      </section>

      <div className={styles.qualityGrid}>
        <section className={styles.card}>
          <h2><ChartNoAxesColumn size={19} aria-hidden="true" />Weekly load</h2>
          <p>Weeks start Monday. A dash means no load was available.</p>
          <ol className="mt-4 space-y-1">
            {rows.map((week,i) => (
              <li key={week.weekStart} className={styles.weekRow + " flex min-h-9 items-center gap-3"}>
                <div className="w-14 shrink-0">{weekLabel(i)}</div>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface" aria-hidden="true">
                  {week.load !== null && <div className="h-full rounded-full bg-primary" style={{width: (week.load / peak * 100) + "%"}} />}
                </div>
                <div className="min-w-9 text-right font-semibold">{points(week.load)}</div>
                <span className="sr-only">{week.runs ? week.runsWithLoad + " of " + week.runs + " runs with load" :
                  complete ? "No runs" : "No loaded runs"}</span>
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
          {!measuredSeconds ? <p>{complete ? "No measured zone time in this period." : "No measured zone time in loaded runs."}</p> : (
            <ol className="space-y-1">
              {rows.map((week,i) => {
                const total = week.easySeconds + week.moderateSeconds + week.hardSeconds;
                return <li key={week.weekStart} className={styles.weekRow + " flex min-h-7 items-center gap-3"}>
                  <div className="w-14 shrink-0">{weekLabel(i)}</div>
                  {total > 0 ? <div className="flex h-2.5 flex-1 overflow-hidden rounded-full" role="img"
                    aria-label={bands.map(b => b.name + " " + time(week[b.key])).join(", ")}>
                    {bands.map(b => <span key={b.key} className={b.color} style={{width: (week[b.key] / total * 100) + "%"}} />)}
                  </div> : <span className="flex-1 text-xs text-textSecondary">{week.runs ? "Unmeasured" : complete ? "No runs" : "No loaded runs"}</span>}
                  <span className="text-right text-xs">{total ? time(total) : "—"}</span>
                </li>;
              })}
            </ol>
          )}
        </section>
        {(["efficiency", "durability"] as const).map(kind => (
          <QualityObservationCard key={kind} kind={kind} rows={observations} range={range} complete={complete}
            weeks={weeks.map(w => w.weekStart)} selectedKey={selection[kind]} remember={save}
            expanded={initial?.reviews.includes(kind)}
            select={key => setSelection(previous => ({ ...previous, [kind]: key }))} />
        ))}
      </div>
    </div>
  );
}
