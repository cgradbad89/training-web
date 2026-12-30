"use client";

import { CalendarDays, Footprints } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAppData } from "@/contexts/AppDataContext";
import { useHealthReportRange } from "@/contexts/HealthDataContext";
import { fetchHealthGoals, type HealthGoalDoc } from "@/services/healthGoals";
import { fetchGoals } from "@/services/goals";
import type { RunningGoal } from "@/types/goal";
import { useAuth } from "@/hooks/useAuth";
import { useCurrentLocalYear } from "@/hooks/useCurrentLocalYear";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  ReportingDialog,
  ReportingPeriodSelector,
  ReportingSection,
  ReportingStatus,
} from "@/components/ui/redesign/ReportingPrimitives";
import type { HealthWorkout } from "@/types/healthWorkout";

import { toLocalIsoDate } from "@/utils/dates";
import { formatDuration } from "@/utils/pace";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import {
  readActivityReportReturn,
  rememberActivityReportReturn,
  restoreActivityReportPosition,
} from "@/utils/reporting/activityReportReturn";
import {
  annualCalendarRange,
  annualRaceRecords,
  annualWorkoutRecords,
  completedAnnualRange,
  observedAnnualYears,
  racesWithinAnnualRange,
} from "@/utils/reporting/annualActivity";
import { reportingDateCount } from "@/utils/reporting/presentation";
import { MileageCharts } from "./MileageCharts";
import { runMeasurementNote } from "@/components/insights/runMeasurementNote";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { selectRuns } from "@/utils/runSelection";
import { detectDuplicatePairs, detectGarminMirrorGroups } from "@/utils/duplicateDetection";
import { Comparison, Development, Trends, trendReports, type Evidence } from "./Comparisons";
import { Highlights, RunLink, type Remember } from "./Highlights";
import {
  annualHealth,
  trainingGoals,
  correspondingRange,
  display,
  historyBoundary,
  labels,
  mileageSeries,
  rangeLabel,
  summarize,
  type Metric,
  type WindowSize,
} from "./annualAnalysis";
import styles from "./annual.module.css";

const PATH = "/annual-insights";
const MONTHS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, "0"),
  label: new Date(2024, index, 1).toLocaleDateString("en-US", { month: "long" }),
}));
const MONTH_OPTIONS = [{ value: "", label: "All months" }, ...MONTHS];

function AnnualInsightsSkeleton() {
  return (
    <div className="space-y-4" aria-label="Loading Annual Insights" role="status">
      <Skeleton className="h-10 w-56" />
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export default function AnnualInsightsPage() {
  return (
    <Suspense fallback={<AnnualInsightsSkeleton />}>
      <AnnualInsights />
    </Suspense>
  );
}

function Metric({ label, children, evidence }: { label: string; children: ReactNode; evidence?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-textSecondary">{label}</dt>
      <dd className="text-xl font-semibold tracking-tight tabular-nums">{children}</dd>
      {evidence && <dd className="text-xs text-textSecondary">{evidence}</dd>}
    </div>
  );
}

function recordTitle(record: HealthWorkout) {
  return resolveActivityTitle({
    customTitle: record.customTitle,
    activityType: record.displayType,
    rawActivityType: record.activityType,
    distanceMiles: record.distanceMiles,
  });
}

type Options = {
  compare: string;
  percent: boolean;
  window: WindowSize;
  metric: Metric;
  all: boolean;
  full: boolean;
  overlay: boolean;
  extra: string;
};
const defaults: Options = {
  compare: "same",
  percent: false,
  window: "28",
  metric: "miles",
  all: false,
  full: false,
  overlay: true,
  extra: "",
};
type ReturnState = { period: string; options: Options; evidence: Evidence | null; opener?: number };

function useAnnualGoals(uid: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    uid: string; attempt: number; data: { versions: HealthGoalDoc[]; running: RunningGoal[] } | null;
  }>();
  useEffect(() => {
    if (!uid) return;
    let active = true;
    Promise.all([fetchHealthGoals(uid), fetchGoals(uid)]).then(([versions, running]) => {
      if (active) setResult({ uid, attempt, data: { versions, running } });
    }).catch(() => {
      if (active) setResult({ uid, attempt, data: null });
    });
    return () => { active = false; };
  }, [uid, attempt]);
  const current = result?.uid === uid && result?.attempt === attempt ? result.data : undefined;
  return { data: current, error: current === null, retry: () => setAttempt(n => n + 1) };
}

function AnnualInsights() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentYear = String(useCurrentLocalYear());
  const now = new Date();
  const today = toLocalIsoDate(now);
  const requestedYear = searchParams.get("year") ?? "";
  const year = /^[1-9]\d{3}$/.test(requestedYear) ? requestedYear : currentYear;
  const month = MONTHS.find((option) => option.value === searchParams.get("month"))?.value ?? "";
  const scope = `${year}:${month}`;

  const {
    workouts,
    workoutsHistoryComplete,
    maxHr, restingHr, settingsResolution,
    overrides,
    races,
    workoutsResolution,
    overridesResolution,
    racesResolution,
    sourceHasLoaded,
  } = useAppData();
  const activityFailed = workoutsResolution === "error" || overridesResolution === "error";
  const activityReady =
    sourceHasLoaded.workouts &&
    sourceHasLoaded.overrides &&
    workoutsResolution === "success" &&
    overridesResolution === "success";
  const racesReady = sourceHasLoaded.races && racesResolution === "success";
  const sourcesSettled = (activityFailed || activityReady) && (racesReady || racesResolution === "error");

  const workoutHistory = useMemo(
    () => (activityReady ? annualWorkoutRecords(workouts, overrides) : null),
    [activityReady, workouts, overrides],
  );
  const originals = useMemo(() => new Map(workouts.map(w => [w.workoutId, w])), [workouts]);
  const raceHistory = useMemo(() => (racesReady ? annualRaceRecords(races) : []), [racesReady, races]);
  const years = observedAnnualYears(now, workoutHistory?.records ?? [], raceHistory);
  if (!years.includes(year)) years.push(year);
  years.sort((a, b) => b.localeCompare(a));

  const calendar = annualCalendarRange(year, month);
  const completed = completedAnnualRange(calendar, now);
  const reportRaces = racesWithinAnnualRange(raceHistory, calendar);
  // Header text only: calculations and charts keep using `calendar` and `completed`.
  const shownCalendar =
    calendar.start <= today && today < calendar.end ? { start: calendar.start, end: today } : calendar;
  const shownDays = reportingDateCount(shownCalendar);
  const [initial] = useState(() => readActivityReportReturn<ReturnState>(PATH, uid));
  const restored = initial?.scope.period === scope ? initial.scope : undefined;
  const [settings, setSettings] = useState<Options>(restored?.options ?? defaults);
  const [evidence, setEvidence] = useState<Evidence | null>(restored?.evidence ?? null);
  function update(next: Partial<Options>) {
    setSettings((previous) => ({ ...previous, ...next }));
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const opener = useRef<number | undefined>(restored?.opener);
  const shouldRestore = useRef(!!restored);
  const history = useMemo(
    () => ({
      ...workoutHistory,
      records: workoutHistory?.records ?? [],
      duplicates: workoutHistory?.duplicates ?? [],
      boundary: historyBoundary(workouts, workoutsHistoryComplete),
    }),
    [workoutHistory, workouts, workoutsHistoryComplete],
  );
  const report = completed && activityReady ? summarize(history, completed) : null;
  const past = years.filter(
    (y) => y !== year && y < currentYear && history.records.some((r) => toLocalIsoDate(r.startDate).startsWith(y)),
  );
  const compare = past.includes(settings.compare) || settings.compare === "full" ? settings.compare : "same";
  const priorYear = past.includes(compare) ? compare : String(Number(year) - 1);
  const priorRange =
    report && priorYear.length === 4
      ? correspondingRange(report.range, priorYear, month, compare === "full")
      : null;
  const prior = priorRange ? summarize(history, priorRange) : null;
  const aligned = compare !== "full" || completed?.end === calendar.end;
  // Health includes today's main sleep and resting HR. Comparisons use precisely
  // the completed dates in the workout table, even when today is partially recorded.
  const healthRange = calendar.start <= today ? shownCalendar : null;
  const selectedHealth = useHealthReportRange(uid, healthRange);
  const priorHealth = useHealthReportRange(uid, priorRange);
  const goals = useAnnualGoals(healthRange ? uid : null);
  const health = healthRange && selectedHealth.metrics && goals.data
    ? annualHealth(selectedHealth.metrics, goals.data.versions, healthRange, today) : null;
  const goalProgress = report && goals.data ? trainingGoals(report, history, goals.data.running, today) : null;
  const healthFailed = selectedHealth.error || goals.error;
  const comparisonHealth = report && priorRange && selectedHealth.metrics && priorHealth.metrics && goals.data
    ? {
        current: annualHealth(selectedHealth.metrics, goals.data.versions, report.range, today).health,
        prior: annualHealth(priorHealth.metrics, goals.data.versions, priorRange, today).health,
      } : null;
  function retryHealth() {
    if (selectedHealth.error) selectedHealth.retry();
    if (priorHealth.error) priorHealth.retry();
    if (goals.error) goals.retry();
  }
  const trends = report
    ? trendReports(
        history,
        years.filter((y) => y === year || history.records.some((r) => toLocalIsoDate(r.startDate).startsWith(y))),
        month,
        report.range,
        now,
        settings.full,
      )
    : [];
  const overlayYears = report
    ? past.filter((y) => {
        const metric = summarize(history, correspondingRange(report.range, y, month)).metrics.miles;
        const selected = report.metrics.miles;
        return (
          !metric.limited &&
          !selected.limited &&
          !metric.conflicted &&
          !selected.conflicted &&
          metric.value !== null &&
          selected.value !== null
        );
      })
    : [];
  const choices = overlayYears.filter((y) => y !== priorYear);
  const extra = choices.includes(settings.extra) ? settings.extra : "";
  const overlay = settings.overlay && overlayYears.includes(priorYear) ? priorYear : "";
  const series = report
    ? [
        mileageSeries(history, report.range),
        ...[overlay, extra]
          .filter(Boolean)
          .map((y) => mileageSeries(history, correspondingRange(report.range, y, month))),
      ]
    : [];
  const evidenceReport = evidence && report ? summarize(history, evidence.range, evidence.normalized) : null;
  const sample = evidence?.metric && evidenceReport ? evidenceReport.metrics[evidence.metric] : null;
  const members = sample?.samples ?? evidenceReport?.records ?? [];
  const possible = useMemo(
    () =>
      workoutHistory &&
      (detectDuplicatePairs(selectRuns(workoutHistory.records)).length > 0 ||
        detectGarminMirrorGroups(workouts).length > 0),
    [workoutHistory, workouts],
  );
  function open(request: Evidence) {
    opener.current = Array.from(page.current?.querySelectorAll("button") ?? []).findIndex(
      (button) => button === document.activeElement,
    );
    setEvidence(request);
  }
  const closing = useRef(false);
  function dismiss() {
    closing.current = true;
    setEvidence(null);
  }
  useEffect(() => {
    if (evidence || !closing.current) return;
    closing.current = false;
    const trigger = page.current?.querySelectorAll("button")[opener.current ?? -1];
    (trigger ?? heading.current)?.focus({ preventScroll: true });
  }, [evidence]);
  useEffect(() => {
    if (!sourcesSettled || !shouldRestore.current || !initial) return;
    shouldRestore.current = false;
    const dialog = page.current?.querySelector("dialog");
    if (dialog) dialog.scrollTop = initial.position.panelScrollTop ?? 0;
    restoreActivityReportPosition(initial.position, heading.current);
  }, [sourcesSettled, initial]);
  function selectPeriod(nextYear: string, nextMonth: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("year", nextYear);
    if (nextMonth) params.set("month", nextMonth);
    else params.delete("month");

    // The history entry previously belonged to this filter. Retire its return
    // marker before replacing the URL, even if the user later reselects it.
    const state = window.history.state;
    if (state?.activityReportReturn?.path === PATH) {
      const historyState = { ...state };
      delete historyState.activityReportReturn;
      window.history.replaceState(historyState, "");
    }
    if (settings.compare === nextYear) update({ compare: "same" });
    setEvidence(null);
    router.replace(`${PATH}?${params}`, { scroll: false });
  }

  const rememberReturn: Remember = (event, key) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
    rememberActivityReportReturn<ReturnState>(
      uid,
      { period: scope, options: settings, evidence, opener: opener.current },
      key,
      event.currentTarget.closest("dialog"),
    );
  };
  const observed = report?.metrics;
  return (
    <div ref={page} className={`min-w-0 space-y-4 ${styles.report}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight sm:text-[1.8125rem]">
          Annual Insights
        </h1>
        <span className="text-sm text-textSecondary">Device time · Completed days</span>
      </header>
      <div className={styles.period}>
        <CalendarDays size={18} className="text-primary" aria-hidden="true" />
        <ReportingPeriodSelector
          label="Year"
          value={year}
          options={years.map((value) => ({ value, label: value }))}
          onChange={(value) => selectPeriod(value, month)}
        />
        <ReportingPeriodSelector
          label="Month"
          value={month}
          options={MONTH_OPTIONS}
          onChange={(value) => selectPeriod(year, value)}
        />
        <span className="text-xs text-textSecondary">
          Calendar · <time>{shownCalendar.start}</time> to <time>{shownCalendar.end}</time> · {shownDays}{" "}
          {shownDays === 1 ? "day" : "days"}
        </span>
      </div>

      {activityFailed ? (
        <ReportingStatus
          state="error"
          title="Workout totals unavailable"
          description="Workouts or corrections could not be loaded."
        />
      ) : !activityReady ? (
        <ReportingStatus state="loading" title="Loading workouts and corrections" />
      ) : !report || !observed ? (
        <ReportingStatus state="empty" title="No completed workout days in this selection yet." />
      ) : (
        <>
          <section className={styles.running} aria-labelledby="summary">
            <div className={styles.tools}>
              <h2 id="summary">
                <Footprints size={18} aria-hidden="true" /> Annual summary
              </h2>
              <div className={styles.links}>
                {report.runs.length > 0 && (
                  <button type="button" onClick={() => open({ range: report.range, metric: "runs" })}>
                    View runs
                  </button>
                )}
                {report.workouts.length > 0 && (
                  <button type="button" onClick={() => open({ range: report.range, metric: "workouts" })}>
                    View workouts
                  </button>
                )}
              </div>
            </div>
            <p>
              Totals include applicable corrections · {report.range.start} to {report.range.end} · {report.weeks} calendar weeks
            </p>
            {report.limited && (
              <p role="status">Historical coverage is incomplete. This range reaches the reader limit.</p>
            )}
            {report.conflicted && <p role="status">Recordings with conflicting IDs are unavailable.</p>}
            {possible && (
              <p>
                Possible duplicates remain provisional.{" "}
                <Link href="/runs" prefetch={false} className={styles.action}>
                  Review runs
                </Link>
              </p>
            )}
            {!report.records.length ? (
              <p>No recordings available for this period.</p>
            ) : (
              <>
                <dl className={styles.metrics}>
                  <Metric
                    label="Running distance"
                    evidence={observed.miles.samples.length + " of " + report.runs.length + " runs"}
                  >
                    {display("miles", observed.miles.value)}
                  </Metric>
                  <Metric
                    label="Observed runs"
                    evidence={display("frequency", observed.frequency.value) + " per week"}
                  >
                    {report.runs.length}
                  </Metric>
                  <Metric
                    label="Run time"
                    evidence={observed.time.samples.length + " of " + report.runs.length + " runs"}
                  >
                    {display("time", observed.time.value)}
                  </Metric>
                  <Metric
                    label="Weighted pace"
                    evidence={observed.pace.samples.length + " of " + report.runs.length + " runs"}
                  >
                    {display("pace", observed.pace.value)}
                  </Metric>
                  <Metric label="Longest run">
                    {report.longest ? (
                      <RunLink record={report.longest} prefix="longest" remember={rememberReturn}>
                        {display("longest", observed.longest.value)}
                      </RunLink>
                    ) : (
                      "—"
                    )}
                  </Metric>
                </dl>
                <div className={styles.strip}>
                  <span>
                    {observed.active.value} / {report.weeks} active run weeks
                  </span>
                  <span>{display("weekly", observed.weekly.value)} per week</span>
                  <span>
                    {report.workouts.length} workouts · {display("workoutTime", observed.workoutTime.value)}
                  </span>
                </div>
              </>
            )}
          </section>
          {prior && (
            <ReportingSection title="Year-over-Year Performance">
              <div className={styles.tools}>
                <ReportingPeriodSelector
                  label="Compare"
                  value={compare}
                  onChange={(value) => update({ compare: value })}
                  options={[
                    { value: "same", label: "Same period last year" },
                    { value: "full", label: month ? "Full prior month" : "Full previous year" },
                    ...past.map((value) => ({ value, label: value + " · Same period" })),
                  ]}
                />
                <ReportingPeriodSelector
                  label="Change"
                  value={settings.percent ? "percent" : "absolute"}
                  onChange={(v) => update({ percent: v === "percent" })}
                  options={[
                    { value: "absolute", label: "Absolute" },
                    { value: "percent", label: "Percentage" },
                  ]}
                />
              </div>
              <Comparison
                health={comparisonHealth}
                healthFailed={healthFailed || priorHealth.error}
                retry={retryHealth}
                selected={report}
                prior={prior}
                aligned={aligned}
                percent={settings.percent}
                open={open}
              />
            </ReportingSection>
          )}
          {report.runs.length > 0 && (
            <MileageCharts
              key={scope}
              series={series}
              open={open}
              choices={choices}
              change={(extra) => update({ extra })}
              extra={extra}
              showPrior={settings.overlay}
              toggle={() => update({ overlay: !settings.overlay })}
              prior={overlayYears.includes(priorYear) ? priorYear : null}
            />
          )}
        </>
      )}
      <Highlights
        report={report}
        races={reportRaces}
        raceState={racesReady ? "success" : racesResolution}
        remember={rememberReturn}
        open={open}
        today={today}
        anchors={settingsResolution === "success" ? { maxHr, restingHr } : null}
        health={health}
        healthFailed={healthFailed}
        showHealth={!!healthRange}
        goalProgress={goalProgress}
        retry={retryHealth}
      />
      {report && (
        <>
          {!month && report.records.length > 0 && (
            <Development
              history={history}
              report={report}
              size={settings.window}
              change={(window) => update({ window })}
              percent={settings.percent}
              open={open}
            />
          )}
          {trends.some((r) => r.records.length) && (
            <Trends
              reports={trends}
              metric={settings.metric}
              setMetric={(metric) => update({ metric })}
              allYears={settings.all}
              expand={() => update({ all: !settings.all })}
              full={settings.full}
              setFull={(full) => update({ full })}
              open={open}
              year={year}
              month={month}
              today={today}
            />
          )}
        </>
      )}
      {evidence && evidenceReport && (
        <ReportingDialog
          title={evidence.metric ? labels[evidence.metric] : "Supporting activities"}
          open
          onClose={dismiss}
        >
          <p>{rangeLabel(evidence.range)}</p>
          <p>
            {members.length} {members.length === 1 ? "record" : "records"}
            {sample && evidence.metric ? " · " + display(evidence.metric, sample.value) : ""}
          </p>
          {!members.length && <p>No measured records in this period.</p>}
          {sample && sample.eligible > members.length && (
            <p>
              {members.length} of {sample.eligible} eligible records have this measurement.
            </p>
          )}
          <ul className={styles.evidence}>
            {members.map((r) => {
              const note = r.isRunLike && runMeasurementNote(r, originals.get(r.workoutId));
              return (
                <li key={r.workoutId}>
                  {r.isRunLike ? (
                    <RunLink record={r} prefix="run" remember={rememberReturn}>
                      {recordTitle(r)}
                    </RunLink>
                  ) : (
                    <b>{recordTitle(r)}</b>
                  )}
                  <p>
                    {toLocalIsoDate(r.startDate)} · {activitySourceLabel(r)} ·{" "}
                    {r.durationSeconds > 0 && Number.isFinite(r.durationSeconds)
                      ? formatDuration(r.durationSeconds)
                      : "Duration unavailable"}
                    {r.isRunLike && " · " + display("miles", recordedRunMiles(r))}
                    {r.avgHeartRate && r.avgHeartRate > 0 ? " · " + r.avgHeartRate + " bpm" : null}
                    {note && <small className="block">{note}</small>}
                  </p>
                </li>
              );
            })}
          </ul>
          <div className={styles.links}>
            <Link
              href="/runs"
              prefetch={false}
              data-activity-return="all-runs"
              onClick={(e) => rememberReturn(e, "all-runs")}
            >
              All runs
            </Link>
            <Link
              href="/workouts"
              prefetch={false}
              data-activity-return="all-workouts"
              onClick={(e) => rememberReturn(e, "all-workouts")}
            >
              All workouts
            </Link>
          </div>
        </ReportingDialog>
      )}
    </div>
  );
}
