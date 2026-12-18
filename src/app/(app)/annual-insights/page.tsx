"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, type MouseEvent, type ReactNode } from "react";
import { useAppData } from "@/contexts/AppDataContext";
import { useAuth } from "@/hooks/useAuth";
import { useCurrentLocalYear } from "@/hooks/useCurrentLocalYear";
import { Skeleton } from "@/components/ui/Skeleton";
import { ReportingPeriodSelector, ReportingSection, ReportingStatus } from "@/components/ui/redesign/ReportingPrimitives";
import type { HealthWorkout } from "@/types/healthWorkout";
import { RACE_DISTANCE_LABELS } from "@/types/race";
import { formatMonthYear, toLocalIsoDate } from "@/utils/dates";
import { formatDuration, formatMiles, formatPaceLabel } from "@/utils/pace";
import { friendlyWorkoutLabel, resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { readActivityReportReturn, rememberActivityReportReturn, restoreActivityReportPosition } from "@/utils/reporting/activityReportReturn";
import {
  annualCalendarRange, annualRaceRecords, annualSourceCounts, annualWorkoutRecords, completedAnnualRange,
  observedAnnualYears, observedDuration, observedRunningStats, racesWithinAnnualRange, workoutsWithinAnnualRange,
} from "@/utils/reporting/annualActivity";
import { reportingDateCount } from "@/utils/reporting/presentation";
import styles from "./annual.module.css";

const PATH = "/annual-insights";
const MONTHS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, "0"),
  label: new Date(2024, index, 1).toLocaleDateString("en-US", { month: "long" }),
}));
const MONTH_OPTIONS = [{ value: "", label: "All months" }, ...MONTHS];
const LINK_CLASS = "font-medium text-primary underline underline-offset-4";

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
  return <Suspense fallback={<AnnualInsightsSkeleton />}><AnnualInsights /></Suspense>;
}

function distance(value: number | null) {
  return value === null ? "—" : `${formatMiles(value)} mi`;
}

function Metric({ label, children, evidence }: { label: string; children: ReactNode; evidence?: string }) {
  return <div className="min-w-0 p-2">
    <dt className="text-sm text-textSecondary">{label}</dt>
    <dd className="text-lg font-semibold tabular-nums">{children}</dd>
    {evidence && <dd className="text-xs text-textSecondary">{evidence}</dd>}
  </div>;
}

function recordTitle(record: HealthWorkout) {
  return resolveActivityTitle({
    customTitle: record.customTitle,
    activityType: record.displayType,
    rawActivityType: record.activityType,
    distanceMiles: record.distanceMiles,
  });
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

  const { workouts, overrides, races, workoutsResolution, overridesResolution, racesResolution, sourceHasLoaded } = useAppData();
  const activityFailed = workoutsResolution === "error" || overridesResolution === "error";
  const activityReady = sourceHasLoaded.workouts && sourceHasLoaded.overrides &&
    workoutsResolution === "success" && overridesResolution === "success";
  const racesReady = sourceHasLoaded.races && racesResolution === "success";
  const sourcesSettled = (activityFailed || activityReady) && (racesReady || racesResolution === "error");

  const workoutHistory = useMemo(() => activityReady ? annualWorkoutRecords(workouts, overrides) : null,
    [activityReady, workouts, overrides]);
  const raceHistory = useMemo(() => racesReady ? annualRaceRecords(races) : [], [racesReady, races]);
  const years = observedAnnualYears(now, workoutHistory?.records ?? [], raceHistory);
  if (!years.includes(year)) years.push(year);
  years.sort((a, b) => b.localeCompare(a));

  const calendar = annualCalendarRange(year, month);
  const completed = completedAnnualRange(calendar, now);
  const observed = workoutsWithinAnnualRange(workoutHistory?.records ?? [], completed);
  const duplicates = workoutsWithinAnnualRange(workoutHistory?.duplicates ?? [], completed);
  const reportRaces = racesWithinAnnualRange(raceHistory, calendar);
  const runs = observed.filter((record) => record.isRunLike);
  const otherWorkouts = observed.filter((record) => !record.isRunLike);
  const running = observedRunningStats(runs);
  const workoutDuration = observedDuration(otherWorkouts);
  const sources = annualSourceCounts(observed);
  const categoryWorkouts = new Map<string, HealthWorkout[]>();
  for (const record of otherWorkouts) {
    const category = friendlyWorkoutLabel(record.activityType) ?? (record.displayType || "Other");
    const group = categoryWorkouts.get(category) ?? [];
    group.push(record);
    categoryWorkouts.set(category, group);
  }
  const monthly = !month && activityReady ? MONTHS.flatMap((option) => {
    const dates = completedAnnualRange(annualCalendarRange(year, option.value), now);
    if (!dates) return [];
    const monthRuns = workoutsWithinAnnualRange(runs, dates);
    return [{ ...option, miles: observedRunningStats(monthRuns).miles }];
  }) : [];
  const maxMiles = Math.max(1, ...monthly.map((entry) => entry.miles ?? 0));

  const heading = useRef<HTMLHeadingElement>(null);
  const memberHeading = useRef<HTMLHeadingElement>(null);
  const restoredScope = useRef<string | null>(null);
  const focusMonth = useRef<string | null>(null);

  useEffect(() => {
    if (focusMonth.current === scope && memberHeading.current) {
      focusMonth.current = null;
      memberHeading.current.focus();
    }
    if (!sourcesSettled || restoredScope.current === scope) return;
    const saved = readActivityReportReturn<string>(PATH, uid);
    restoredScope.current = scope;
    if (saved?.scope === scope) restoreActivityReportPosition(saved.position, heading.current);
  }, [scope, uid, sourcesSettled]);

  function selectPeriod(nextYear: string, nextMonth: string, showRecords = false) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("year", nextYear);
    if (nextMonth) params.set("month", nextMonth);
    else params.delete("month");
    const nextScope = `${nextYear}:${nextMonth}`;
    // The history entry previously belonged to this filter. Retire its return
    // marker before replacing the URL, even if the user later reselects it.
    const state = window.history.state;
    if (state?.activityReportReturn?.path === PATH) {
      const historyState = { ...state };
      delete historyState.activityReportReturn;
      window.history.replaceState(historyState, "");
    }
    focusMonth.current = showRecords ? nextScope : null;
    router.replace(`${PATH}?${params}`, { scroll: false });
  }

  function rememberReturn(event: MouseEvent<HTMLAnchorElement>, key: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
    rememberActivityReportReturn(uid, scope, key);
  }

  return (
    <div className={`min-w-0 space-y-4 ${styles.report}`}>
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-surface py-3">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight">Annual Insights</h1>
        <div className="flex flex-wrap gap-3">
          <ReportingPeriodSelector label="Year" value={year} options={years.map((value) => ({ value, label: value }))}
            onChange={(value) => selectPeriod(value, month)} />
          <ReportingPeriodSelector label="Month" value={month} options={MONTH_OPTIONS}
            onChange={(value) => selectPeriod(year, value)} />
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-2">
        <p className="text-xs text-textSecondary">
        Calendar selection <time>{calendar.start}</time> to <time>{calendar.end}</time> · {reportingDateCount(calendar)} days
        <br />
        {completed ? <>Workout dates <time>{completed.start}</time> to <time>{completed.end}</time> · {reportingDateCount(completed)} completed days in your device’s time zone</>
          : "No completed workout days in this selection yet."}
        </p>
        {activityReady && completed && <a href="#annual-recordings" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">View recordings · {observed.length}</a>}
      </div>

      <ReportingSection title="Running" description="Totals reflect the loaded activity records. The workout history cannot verify coverage for the selected dates.">
        {activityFailed ? <ReportingStatus state="error" title="Workout totals unavailable" description="Workouts or corrections could not be loaded." />
          : !activityReady ? <ReportingStatus state="loading" title="Loading workouts and corrections" />
          : !completed ? <p>Running totals will appear after a completed day has a loaded recording.</p>
          : <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            <Metric label="Observed runs">{running.count}</Metric>
            <Metric label="Recorded distance" evidence={`${running.distanceCount} of ${running.count} runs`}>{distance(running.miles)}</Metric>
            <Metric label="Recorded duration" evidence={`${running.duration.count} of ${running.count} runs`}>
              {running.duration.count ? formatDuration(running.duration.seconds) : "—"}
            </Metric>
            <Metric label="Weighted pace" evidence={`${running.paceCount} of ${running.count} runs`}>
              {running.pace === null ? "—" : `${formatPaceLabel(running.pace)} /mi`}
            </Metric>
            <Metric label="Longest recorded run">{distance(running.longestMiles)}</Metric>
          </dl>}
      </ReportingSection>

      {monthly.length > 0 && <ReportingSection title="Monthly mileage" description="Select a month to see the same recordings used in its totals.">
        <ul className="grid gap-1 sm:grid-cols-2 sm:gap-x-5">
          {monthly.map((entry) => <li key={entry.value}>
            <button type="button" onClick={() => selectPeriod(year, entry.value, true)}
              aria-label={`View ${entry.label} recordings`}
              className="grid min-h-11 w-full grid-cols-[6rem_1fr_auto] items-center gap-2 rounded-md border border-border px-2 text-left hover:bg-surface focus-visible:outline-2">
              <span>{entry.label}</span>
              <span aria-hidden="true" className="h-2 overflow-hidden rounded bg-surface">
                {entry.miles !== null && <span className="block h-full rounded bg-primary" style={{ width: `${entry.miles / maxMiles * 100}%` }} />}
              </span>
              <span className="text-sm tabular-nums">{distance(entry.miles)}</span>
            </button>
          </li>)}
        </ul>
      </ReportingSection>}

      {(reportRaces.length > 0 || !racesReady) && <ReportingSection title="Races" description="Races use the full calendar selection, including scheduled dates.">
        {!racesReady ? <ReportingStatus state={racesResolution === "error" ? "error" : "loading"}
          title={racesResolution === "error" ? "Race records unavailable" : "Loading races"} />
          : <ul className="divide-y divide-border">
            {reportRaces.map((race) => <li className="py-2" key={race.id}>
              <Link href={`/races#race-${encodeURIComponent(race.id)}`} prefetch={false} className={LINK_CLASS}
                data-activity-return={`race:${race.id}`} onClick={(event) => rememberReturn(event, `race:${race.id}`)}>
                {race.name}
              </Link>
              <p className="text-sm"><time>{race.raceDate}</time> · {RACE_DISTANCE_LABELS[race.raceDistance]} · {
                race.raceDate > today ? "Upcoming" : race.result?.trim() ? `Saved result ${race.result.trim()}`
                  : race.raceDate === today ? "Today" : "Result unavailable"
              }</p>
            </li>)}
          </ul>}
      </ReportingSection>}

      {activityReady && completed && <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-labelledby="annual-recordings">
        <h2 ref={memberHeading} id="annual-recordings" tabIndex={-1} className="scroll-mt-44 font-semibold">
          {month ? `${formatMonthYear(new Date(Number(year), Number(month) - 1, 1))} recordings` : "Recordings by activity"}
        </h2>
        {observed.length ? <>
          <p className="text-sm text-textSecondary">
            {sources.synced} synced · {sources.manual} manual · Observed dates <time>{toLocalIsoDate(observed[observed.length - 1].startDate)}</time>
            {" to "}<time>{toLocalIsoDate(observed[0].startDate)}</time>
          </p>
          {otherWorkouts.length > 0 && <p className="text-sm text-textSecondary">
            {otherWorkouts.length} other workouts · {workoutDuration.count ? formatDuration(workoutDuration.seconds) : "Duration unavailable"}
            {workoutDuration.count > 0 && ` recorded across ${workoutDuration.count} of ${otherWorkouts.length} workouts`}
          </p>}
          {categoryWorkouts.size > 0 && <details>
            <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium">Workout categories</summary>
            <ul className="pl-4 text-sm text-textSecondary">
              {[...categoryWorkouts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([category, records]) => {
                const duration = observedDuration(records);
                return <li key={category}>{category} · {records.length} observed · {
                  duration.count ? `${formatDuration(duration.seconds)} recorded across ${duration.count} of ${records.length}` : "Duration unavailable"
                }</li>;
              })}
            </ul>
          </details>}
        </> : <p className="text-sm text-textSecondary">No loaded recordings for these dates.</p>}
        {duplicates.length > 0 && <p className="text-sm text-textSecondary" role="status">
          Recordings with conflicting IDs are unavailable while their identity needs review.
        </p>}
        <ul className="divide-y divide-border">
          {observed.map((record) => {
            const date = toLocalIsoDate(record.startDate);
            const source = activitySourceLabel(record);
            const title = recordTitle(record);
            const key = `run:${record.workoutId}`;
            return <li className="py-2" key={record.workoutId}>
              {record.isRunLike ? <>
                <Link href={`/runs/${encodeURIComponent(record.workoutId)}`} prefetch={false} className={LINK_CLASS}
                  data-activity-return={key} onClick={(event) => rememberReturn(event, key)}>{title}</Link>
                <p className="text-sm text-textSecondary"><time>{date}</time> · {source} · {
                  Number.isFinite(record.distanceMiles) && record.distanceMiles > 0 ? distance(record.distanceMiles) : "Distance unavailable"
                }</p>
              </> : <details>
                <summary className="cursor-pointer rounded-sm py-1 text-sm font-medium">{title}</summary>
                <p className="pl-4 text-sm text-textSecondary">
                  Recorded duration {record.durationSeconds > 0 && Number.isFinite(record.durationSeconds)
                    ? formatDuration(record.durationSeconds) : "unavailable"}
                </p>
              </details>}
              {!record.isRunLike && <p className="text-sm text-textSecondary"><time>{date}</time> · {source}</p>}
            </li>;
          })}
        </ul>
      </section>}

      <ReportingSection title="Year-over-year comparison">
        <p className="mb-3 text-sm text-textSecondary">Comparison unavailable. Comparable calendar dates and workout coverage have yet to be verified.</p>
        <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Metric label="Metric">Running mileage</Metric>
          <Metric label="Selected period" evidence={completed && activityReady ? completed.start + " to " + completed.end : undefined}>
            {activityReady && completed ? distance(running.miles) : "Unavailable"}
          </Metric>
          <Metric label="Prior comparable period">Unavailable</Metric>
          <Metric label="Change">Unavailable</Metric>
        </dl>
      </ReportingSection>

      <ReportingSection title="Health, goals, strength and performance trends">
        <p>Annual trends are unavailable without verified dated coverage. Strength trends also require recorded performed sets.</p>
      </ReportingSection>
    </div>
  );
}
