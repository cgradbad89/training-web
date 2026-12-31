"use client";

import { buildDeployment } from "@/lib/deployment";
import React, {
  Suspense,
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
} from "react";
import { Columns, ReviewSummary, runColumns, Filters, Measurement, PeriodControls, RowMetric, Summary, revealActivity } from "@/components/activities/ActivityControls";
import s from "@/components/activities/activities.module.css";
import { annual, runDistances, inRange, recent, reportingRange, type Period, type ChartState } from "@/components/activities/activityPresentation";
import { recordedRunMiles } from "@/utils/reporting/recordedRunMiles";
import { observedRunningStats } from "@/utils/reporting/annualActivity";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, EyeOff, Download, RefreshCw } from "lucide-react";

import { PilotRun, usePilotRun } from "@/components/runs/PilotRun";
import { RunHistoryTrends } from "@/components/runs/RunHistoryTrends";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { ActivitySourceSelect } from "@/components/ui/redesign/ActivitySourceSelect";
import { EfficiencyScoreBadge } from "@/components/runs/EfficiencyScoreBadge";
import { EmptyState } from "@/components/ui/EmptyState";
import { AddActivityButton } from "@/components/manualActivity/AddActivityButton";
import { RunsSkeleton } from "./RunsSkeleton";
import { ActivityHistoryView } from "@/components/ui/redesign/ActivityHistoryView";
import { toLocalIsoDateForCalendar } from "@/components/MiniCalendar";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { useEnrichTrainingLoads } from "@/hooks/useEnrichTrainingLoads";
import { DIRECT_WRITE_LIMIT_MS, SAVE_UNCONFIRMED, useSaveWithFeedback } from "@/hooks/useSaveWithFeedback";
import { saveManualAssignments } from "@/services/shoes";

import {
  buildEfficiencyBaseline,
  computeEfficiencyScore,
  type EfficiencyScoreResult,
} from "@/utils/efficiencyScore";
import { formatPace, formatDuration, formatMiles } from "@/utils/pace";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import {
  buildRunTitleMap,
  findActiveRunningPlan,
  type RunTitleContext,
} from "@/utils/runPlanTitle";
import { type RunningPlan } from "@/types/plan";
import { weekStart as getWeekStart, weekEnd } from "@/utils/dates";
import { isWorkoutInWeek, selectWeekRuns } from "@/utils/weekActivitySummary";
import { activityReturnPosition, parseActivityWeek, restoreActivityPosition, type ActivityReturnPosition } from "@/utils/reporting/activityWeek";
import { ActivityWeekScope } from "@/components/ui/redesign/weekly/ActivityWeekScope";
import { useCurrentLocalYear, useRollingSelectedYear } from "@/hooks/useCurrentLocalYear";
import {
  classifyRun,
  RUN_TAG_STYLES,
  RUN_TAG_LABELS,
} from "@/utils/activityTypes";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type RunningShoe } from "@/types/shoe";
import { useShoeData } from "@/contexts/ShoeDataContext";
import { excludeWorkout } from "@/services/workoutOverrides";
import { ExcludedItemsModal } from "@/components/ExcludedItemsModal";
import { ExportModal } from "@/components/ExportModal";
import { applyOverride } from "@/types/workoutOverride";
import { withPersistedOverride } from "@/types/workoutOverride";
import { effectivePRBadges } from "@/utils/prComputation";
import {routineEnabled} from "@/services/routineRuns";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import {
  detectDuplicatePairs,
  detectGarminMirrorGroups,
  type DuplicatePair,
} from "@/utils/duplicateDetection";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Precomputed efficiency for one run — what EfficiencyScoreBadge needs. */
type RunEfficiency = { result: EfficiencyScoreResult; baselineRunCount: number };

function getLocalDate(w: HealthWorkout): Date {
  return w.startDate;
}

function weekKey(date: Date): string {
  const d = getWeekStart(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const DAY_ABBREVS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

// ─── Duplicate Suggestion Banner ──────────────────────────────────────────────

function DuplicateSuggestionBanner({
  pair,
  onExclude,
  onDismiss,
}: {
  pair: DuplicatePair;
  onExclude: () => Promise<void>;
  onDismiss: () => void;
}) {
  const exclude = useSaveWithFeedback<void>(onExclude, { message: SAVE_UNCONFIRMED, onSaved: () => {} });

  return (
    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 dark:bg-amber-950/20 dark:border-amber-800">
      <div className="w-8 h-8 rounded-full bg-amber-100 dark:bg-amber-900/40 flex items-center justify-center shrink-0 mt-0.5">
        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
          Possible duplicate on {pair.date}
        </p>
        <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">
          <span className="font-medium">{pair.otfDisplayType}</span> and{" "}
          <span className="font-medium">{pair.manualDisplayType}</span> overlap.
          Exclude the {pair.otfDisplayType}?
        </p>
        {exclude.error && <p role="alert" className="mt-2 text-sm text-danger">{exclude.error}</p>}
        <div className="flex items-center gap-2 mt-3">
          <button
            onClick={() => void exclude.run()}
            disabled={exclude.saving}
            className="px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs font-semibold hover:bg-amber-800 disabled:opacity-50 transition-colors"
          >
            {exclude.saving ? "Excluding..." : `Exclude ${pair.otfDisplayType}`}
          </button>
          <button
            onClick={onDismiss}
            className="px-3 py-1.5 rounded-lg text-amber-700 dark:text-amber-400 text-xs font-medium hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

function getPaceDisplay(w: HealthWorkout): string {
  if (w.avgPaceSecPerMile && w.avgPaceSecPerMile > 0) {
    return `${formatPace(w.avgPaceSecPerMile)} /mi`;
  }
  if (w.durationSeconds > 0 && w.distanceMiles > 0) {
    return `${formatPace(w.durationSeconds / w.distanceMiles)} /mi`;
  }
  return "—";
}

type DistanceFilter = "all" | "1-3" | "3-5" | "5-7" | "7-9" | "9+";

const DISTANCE_OPTIONS: { value: DistanceFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "1-3", label: "1–2.9 mi" },
  { value: "3-5", label: "3–4.9 mi" },
  { value: "5-7", label: "5–6.9 mi" },
  { value: "7-9", label: "7–8.9 mi" },
  { value: "9+", label: "9+ mi" },
];

function matchesDistanceFilter(miles: number, f: DistanceFilter): boolean {
  switch (f) {
    case "all": return true;
    case "1-3": return miles >= 1 && miles < 3;
    case "3-5": return miles >= 3 && miles < 5;
    case "5-7": return miles >= 5 && miles < 7;
    case "7-9": return miles >= 7 && miles < 9;
    case "9+":  return miles >= 9;
  }
}

// ─── Year Stats ───────────────────────────────────────────────────────────────

function YearStats({ runs, reveal }: { runs: HealthWorkout[]; reveal: (run: HealthWorkout) => void }) {
  const count = runs.length;
  const { totalMiles, measured, average } = runDistances(runs);
  const totalTime = runs.reduce((s, r) => s + r.durationSeconds, 0);
  const stats = observedRunningStats(runs);
  const longest = runs.find(r => recordedRunMiles(r) === stats.longestMiles && stats.longestMiles !== null);

  // Avg HR — simple mean of run-level avgHeartRate ignoring missing / zero.
  const hrVals = runs
    .map((r) => r.avgHeartRate)
    .filter((v): v is number => typeof v === "number" && v > 0 && isFinite(v));
  const avgHR =
    hrVals.length > 0
      ? hrVals.reduce((a, b) => a + b, 0) / hrVals.length
      : null;

  return (
    <Summary items={[
      { label: "Distance", value: measured ? formatMiles(totalMiles) + " mi" : "—" },
      { label: "Runs", value: String(count) },
      { label: "Avg Pace", value: stats.pace ? formatPace(stats.pace) + " /mi" : "—" },
      { label: "Total duration", value: totalTime > 0 ? formatDuration(totalTime) : "—" },
    ]}>
      <div className={s.space}>
        {longest && <button className="min-h-9 font-semibold text-primary" onClick={() => reveal(longest)}>
          Longest · {formatMiles(longest.distanceMiles)} mi ↗
        </button>}
        <span><span className="sr-only">Average distance</span><span aria-hidden="true">Avg distance</span> · {average === null ? "—" : formatMiles(average) + " mi"}</span>
        <span>Avg HR · {avgHR ? Math.round(avgHR) + " bpm" : "—"}</span>
      </div>
      <div className={s.coverage} role="group" aria-label="Measurement coverage">
        <span>Distance available for {measured} of {count} {count === 1 ? "run" : "runs"}</span>
        <span>Pace available for {stats.paceCount} of {count} {count === 1 ? "run" : "runs"}</span>
        <span>Heart rate recorded for {hrVals.length} of {count} {count === 1 ? "run" : "runs"}</span>
      </div>
    </Summary>
  );
}

type ShoeChoice = { workoutId: string; shoeId: string | null };
type FailedShoeChoice = ShoeChoice & { error: string };

interface RunRowProps {
  metric: string;
  columns: string[];
  run: HealthWorkout;
  shoes: RunningShoe[];
  assignedShoeId: string | null;
  isDropdownOpen: boolean;
  onToggleDropdown: () => void;
  onAssign: (shoeId: string | null) => void;
  assigning: boolean;
  /** The last choice for this run, while its save is unconfirmed. */
  failedChoice: FailedShoeChoice | null;
  onRowClick: () => void;
  onDetailNavigate: () => void;
  isDuplicate?: boolean;
  /** Matched active-plan entry title context, or null when the run is off-plan. */
  matchedPlanEntry?: RunTitleContext | null;
  /** Precomputed efficiency score for this run (null → not computable). */
  efficiency?: RunEfficiency | null;
}

function RunRow({
  metric, columns,
  run,
  shoes,
  assignedShoeId,
  isDropdownOpen,
  onToggleDropdown,
  onAssign,
  assigning,
  failedChoice,
  onRowClick,
  onDetailNavigate,
  isDuplicate,
  matchedPlanEntry,
  efficiency,
}: RunRowProps) {
  const localDate = getLocalDate(run);
  const dayAbbrev = DAY_ABBREVS[(localDate.getDay() + 6) % 7];
  const dayNum = localDate.getDate();

  const tag = classifyRun(run.displayType, run.distanceMiles);

  const assignedShoe = shoes.find((s) => s.id === assignedShoeId) ?? null;
  const markedShoeId = failedChoice ? failedChoice.shoeId : assignedShoeId;
  const assignableShoes = isDropdownOpen ? shoes.filter((shoe) => !shoe.isRetired) : [];
  const shoeName = assignedShoe
    ? assignedShoe.name || `${assignedShoe.brand} ${assignedShoe.model}`.trim()
    : null;

  const prBadges = run.prBadges ?? [];

  const measured = recordedRunMiles(run);
  function measurement(name: string) {
    if (name === "Duration") return run.durationSeconds > 0 ? formatDuration(run.durationSeconds) : "Time —";
    if (name === "Efficiency") return efficiency
      ? <EfficiencyScoreBadge result={efficiency.result} baselineRunCount={efficiency.baselineRunCount} />
      : "Efficiency —";
    return <Measurement row={run} metric={name} />;
  }
  return (
    <div data-row="" onClick={onRowClick} className={`${s.row} group cursor-pointer`}>
      <div className={`${s.date} select-none`}><span>{dayAbbrev}</span><span>{dayNum}</span></div>
      <div className={s.name}>
        <div>
            <Link href={`/runs/${encodeURIComponent(run.workoutId)}`} prefetch={false}
              onClick={(event) => event.stopPropagation()} onNavigate={onDetailNavigate}
              data-activity-return={`run:${run.workoutId}`}
              className="rounded text-sm font-medium text-textPrimary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
              {resolveActivityTitle({
                customTitle: run.customTitle,
                activityType: run.displayType,
                distanceMiles: run.distanceMiles,
                matchedPlanEntry: measured === null ? null : matchedPlanEntry,
              })}
            </Link>
            {isDuplicate && (
              <span className="text-warning" aria-label="Possible duplicate" title="Possible duplicate — click to view and exclude if needed">
                <AlertTriangle size={12} />
              </span>
            )}
          </div>
        <div className={s.meta}>
          {localDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · {activitySourceLabel(run)}
          <span className={`ml-1 inline-block rounded px-1 ${RUN_TAG_STYLES[tag]}`}>{RUN_TAG_LABELS[tag]}</span>
          {prBadges.map(badge => <span className="inline-block" key={badge}> 🏅 {badge}</span>)}
        </div>
      </div>
      <div className={s.primary}>
        <strong>{measured === null ? "Miles —" : formatMiles(measured) + " mi"}</strong>
        <span>{getPaceDisplay(run)}</span>
      </div>
      <div className={s.measure}>{measurement(metric)}</div>
      <Columns columns={columns} render={measurement} />
        <div className={s.shoe} onKeyDown={event => {
          if (event.key === "Escape" && isDropdownOpen) {
            onToggleDropdown();
            event.currentTarget.querySelector("button")?.focus();
          }
        }} data-shoe-dropdown="true" onClick={(e) => e.stopPropagation()}>
          {buildDeployment() === "preview" ? (
            <span className="text-xs">{shoeName || "Unassigned"}</span>
          ) : shoeName ? (
            <button
              aria-expanded={isDropdownOpen} onClick={onToggleDropdown}
              data-shoe-dropdown="true"
              className="text-xs bg-success/10 text-success px-2 py-0.5 rounded-full hover:bg-success/20 transition-colors"
            >
              {shoeName}
            </button>
          ) : (
            <button
              aria-expanded={isDropdownOpen} onClick={onToggleDropdown}
              data-shoe-dropdown="true"
              className="text-xs text-textSecondary hover:text-primary cursor-pointer transition-colors"
            >
              — assign
            </button>
          )}

          {isDropdownOpen && (
            <div
              data-shoe-dropdown="true"
              className="absolute right-0 top-full mt-1 bg-card border border-border rounded-xl shadow-lg z-50 min-w-[160px] py-1"
            >
              {failedChoice && <p role="alert" className="px-4 py-2 text-left text-sm text-danger">{failedChoice.error}</p>}
              {!assignableShoes.length && <Link className="block px-3 py-2" href="/shoes">Manage shoes</Link>}
              {assignableShoes.map((shoe) => {
                const name = shoe.name || `${shoe.brand} ${shoe.model}`.trim();
                return (
                  <button
                    key={shoe.id}
                    onClick={() => onAssign(shoe.id)}
                    disabled={assigning}
                    aria-current={markedShoeId === shoe.id || undefined}
                    data-shoe-dropdown="true"
                    className={`w-full text-left px-4 py-2 text-sm hover:bg-surface cursor-pointer transition-colors ${
                      markedShoeId === shoe.id
                        ? "font-semibold text-primary"
                        : "text-textPrimary"
                    }`}
                  >
                    {name}
                  </button>
                );
              })}
              <div className="border-t border-border my-1" />
              <button
                onClick={() => onAssign(null)}
                disabled={assigning}
                aria-current={!markedShoeId || undefined}
                data-shoe-dropdown="true"
                className={`w-full text-left px-4 py-2 text-sm hover:bg-surface cursor-pointer transition-colors ${
                  !markedShoeId
                    ? "font-semibold text-primary"
                    : "text-textSecondary"
                }`}
              >
                Unassigned
              </button>
            </div>
          )}
        </div>
    </div>
  );
}

interface WeekGroupProps {
  metric: string;
  columns: string[];
  wKey: string;
  runs: HealthWorkout[];
  manualAssignments: Record<string, string | null>;
  innerRef: (el: HTMLDivElement | null) => void;
  shoes: RunningShoe[];
  openDropdown: string | null;
  setOpenDropdown: (id: string | null) => void;
  onAssign: (workoutId: string, shoeId: string | null) => void;
  assigning: boolean;
  failedChoice: FailedShoeChoice | null;
  onRunClick: (workoutId: string) => void;
  onRunNavigate: (workoutId: string) => void;
  duplicateIds: Set<string>;
  runTitleMap: Map<string, RunTitleContext>;
  efficiencyByRun: Map<string, RunEfficiency>;
}

function WeekGroup({
  metric, columns,
  wKey,
  runs,
  manualAssignments,
  innerRef,
  shoes,
  openDropdown,
  setOpenDropdown,
  onAssign,
  assigning,
  failedChoice,
  duplicateIds,
  onRunClick,
  onRunNavigate,
  runTitleMap,
  efficiencyByRun,
}: WeekGroupProps) {
  const wStart = new Date(wKey + "T00:00:00");
  const weekLabel = wStart.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const totalMiles = runs.reduce((s, r) => s + (recordedRunMiles(r) ?? 0), 0);

  const hrVals = runs
    .map((r) => r.avgHeartRate)
    .filter((v): v is number => typeof v === "number" && v > 0 && isFinite(v));
  const avgHR =
    hrVals.length > 0 ? hrVals.reduce((a, b) => a + b, 0) / hrVals.length : null;

  const summaryParts = [
    runs.some(r => recordedRunMiles(r) !== null) ? `${totalMiles.toFixed(1)} mi` : "Miles unavailable",
    `${runs.length} ${runs.length === 1 ? "run" : "runs"}`,
  ];
  if (avgHR != null) summaryParts.push(`avg ${Math.round(avgHR)}bpm`);

  return (
    <div ref={innerRef} className="mb-6">
      <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-1 border-b border-border pb-1.5 mb-1">
        <span className="text-sm font-semibold text-textSecondary">
          Week of {weekLabel}
        </span>
        <span className="text-xs text-textSecondary tabular-nums">
          {summaryParts.join(" · ")}
        </span>
      </div>

      {runs.map((run) => {
        const assignedShoeId = manualAssignments[run.workoutId] ?? null;
        return (
          <RunRow
            columns={columns} metric={metric}
            key={run.workoutId}
            run={run}
            shoes={shoes}
            assignedShoeId={assignedShoeId}
            isDropdownOpen={openDropdown === run.workoutId}
            onToggleDropdown={() =>
              setOpenDropdown(openDropdown === run.workoutId ? null : run.workoutId)
            }
            onAssign={(shoeId) => onAssign(run.workoutId, shoeId)}
            assigning={assigning}
            failedChoice={failedChoice?.workoutId === run.workoutId ? failedChoice : null}
            onRowClick={() => onRunClick(run.workoutId)}
            onDetailNavigate={() => onRunNavigate(run.workoutId)}
            isDuplicate={duplicateIds.has(run.workoutId)}
            matchedPlanEntry={runTitleMap.get(run.workoutId) ?? null}
            efficiency={efficiencyByRun.get(run.workoutId) ?? null}
          />
        );
      })}
    </div>
  );
}

// ─── Shoes Used (sidebar section) ───────────────────────────────────────────

interface ShoesUsedProps {
  runs: HealthWorkout[];
  shoes: RunningShoe[];
  manualAssignments: Record<string, string | null>;
}

function ShoesUsed({ runs, shoes, manualAssignments }: ShoesUsedProps) {
  // Reuse the SAME per-run shoe resolution as RunRow: manualAssignments
  // map (which is set up at page level with auto-rule overlay) → shoes.find().
  // Window miles only — no startMileageOffset, no lifetime totals.
  type Row = { id: string | null; name: string; miles: number; count: number; measured: number };
  const map = new Map<string, Row>();
  for (const r of runs) {
    const shoeId = manualAssignments[r.workoutId] ?? null;
    const key = shoeId ?? "__unassigned__";
    let row = map.get(key);
    if (!row) {
      const shoe = shoeId ? shoes.find((s) => s.id === shoeId) : null;
      row = {
        id: shoeId,
        name: shoe
          ? shoe.name || `${shoe.brand} ${shoe.model}`.trim() || "Unnamed shoe"
          : "Unassigned",
        miles: 0,
        measured: 0,
        count: 0,
      };
      map.set(key, row);
    }
    const miles = recordedRunMiles(r);
    if (miles !== null) { row.miles += miles; row.measured++; }
    row.count += 1;
  }
  const rows = Array.from(map.values()).sort((a, b) => b.miles - a.miles);

  if (rows.length === 0) {
    return (
      <p className="text-xs text-textSecondary">No runs in this period.</p>
    );
  }

  return (
    <ul className="flex flex-col gap-2">
      {rows.map((row) => (
        <li
          key={row.id ?? "__unassigned__"}
          className="flex flex-wrap items-baseline justify-between gap-x-2"
        >
          {/* Names wrap at spaces instead of truncating (TW-03B-10); miles move below when the row is narrow. */}
          <div className="flex min-w-0 flex-[1_1_10rem] flex-wrap items-baseline gap-x-2">
            <span
              className={`min-w-0 text-sm [overflow-wrap:break-word] ${
                row.id ? "text-textPrimary" : "text-textSecondary italic"
              }`}
            >
              {row.name}
            </span>
            <span className="text-[10px] text-textSecondary shrink-0">
              · {row.count} {row.count === 1 ? "run" : "runs"}
            </span>
          </div>
          <span className="text-sm font-semibold text-textPrimary tabular-nums shrink-0">
            {row.measured ? row.miles.toFixed(1) + " mi" : "Miles —"}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

type RunsListReturn = {
  period?: Period;
  chart?: ChartState;
  shoe?: string;
  runType?: string;
  purpose?: string;
  metric?: string;
  columns?: string[];
  disclosures?: string[];
  calendar?: boolean;
  week: string | null;
  year?: number;
  month?: number | null;
  documentTimeOrigin: number;
  position: ActivityReturnPosition;
  distance: DistanceFilter;
  source?: string;
  prOnly: boolean;
};

function savedRunsList(week: string | null): RunsListReturn | undefined {
  if (typeof window === "undefined" || window.location.pathname !== "/runs") return;
  const state = window.history.state?.runsWeekReturn as RunsListReturn | undefined;
  if (state?.week === week && state.documentTimeOrigin === window.performance.timeOrigin) return state;
}

export default function RunsPage() {
  return <Suspense fallback={<RunsSkeleton />}><Runs /></Suspense>;
}

function Runs() {
  const weekParam = useSearchParams()?.get("week") ?? null;
  const requestedWeek = useMemo(() => parseActivityWeek(weekParam), [weekParam]);
  const requestedEnd = useMemo(() => requestedWeek && weekEnd(requestedWeek), [requestedWeek]);
  const [saved] = useState(() => savedRunsList(requestedWeek ? weekParam : null));
  const router = useRouter();
  const { user } = useAuth();
  const uid = user?.uid ?? null;


  // Shared cross-page data from AppDataContext. As of 2026-07-17, workouts
  // are fetched once on mount (not a live listener) and refreshed on tab
  // focus (30s floor) plus the manual refresh button below; overrides,
  // plans, and HR anchors are shared the same way. See AppDataContext.tsx.
  const {
    workouts,
    workoutsHistoryComplete,
    overrides,
    plans,
    userSettings,
    settingsResolution,
    overridesResolution,
    workoutsResolution,
    maxHr,
    restingHr,
    workoutsLoading,
    overridesLoading,
    sourceHasLoaded,
    patchOverrides,
    patchTrainingLoad,
    refreshWorkouts,
    refreshOverrides,
  } = useAppData();

  const rawRuns = useMemo(() => workouts.filter((w) => w.isRunLike), [workouts]);
  const allRuns = useMemo(
    () => {
      const rows = selectEffectiveWorkouts(rawRuns, overrides);
      if (!routineEnabled() && !rawRuns.some(w => w.sourceProvider === "garmin")) return rows;
      const badges = effectivePRBadges(rows, workoutsHistoryComplete &&
        workoutsResolution === "success" && overridesResolution === "success");
      return rows.map(row => ({ ...row, prBadges: badges.get(row.workoutId) ?? [] }));
    },
    [rawRuns, overrides, workoutsHistoryComplete, workoutsResolution, overridesResolution]
  );
  const activeRunningPlan = useMemo<RunningPlan | null>(
    () => findActiveRunningPlan(plans),
    [plans]
  );

  // Efficiency score per run, each against its OWN date-anchored 60-day baseline
  // (a trailing window ending strictly before that run, self-excluded) so a
  // run's score never drifts as newer runs arrive. No new Firestore reads — this
  // reuses the AppDataContext workouts array and the resolved HR anchors.
  const efficiencyByRun = useMemo(() => {
    const map = new Map<string, RunEfficiency>();
    for (const r of allRuns) {
      const others = allRuns.filter((o) => o !== r);
      const baseline = buildEfficiencyBaseline(
        others,
        getLocalDate(r),
        restingHr,
        maxHr
      );
      const result = computeEfficiencyScore({
        avgPaceSecPerMile: r.avgPaceSecPerMile ?? 0,
        avgHeartRate: r.avgHeartRate ?? 0,
        cadenceSPM: r.cadenceSPM ?? null,
        restingHr,
        maxHr,
        baseline,
      });
      map.set(r.workoutId, { result, baselineRunCount: baseline.runCount });
    }
    return map;
  }, [allRuns, maxHr, restingHr]);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const pilot = usePilotRun(!isRefreshing && !workoutsLoading && !overridesLoading &&
    workoutsResolution === "success" && overridesResolution === "success", workouts, overrides);
  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([refreshWorkouts(), refreshOverrides()]);
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshWorkouts, refreshOverrides]);

  const { shoes, assignments: manualAssignments, loading: shoesLoading } = useShoeData();
  const [showExcluded, setShowExcluded] = useState(false);
  const loading = shoesLoading || workoutsLoading || overridesLoading;
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  // Device-local year that follows the calendar: the year filter advances at
  // local midnight Jan 1 only if it was on the old current year.
  const currentYear = useCurrentLocalYear();
  const [selectedYear, setSelectedYear] = useRollingSelectedYear(currentYear, saved?.year);
  // null = "All months"; otherwise 0-indexed month within selectedYear.
  const [selectedMonth, setSelectedMonth] = useState<number | null>(saved?.month ?? null);

  // Combinable run filters — applied AFTER year/month windowing. Reset to
  // defaults when the time window changes so the user doesn't get stuck in
  // a filter that hides everything in a freshly-selected month.
  const [distanceFilter, setDistanceFilter] = useState<DistanceFilter>(() =>
    DISTANCE_OPTIONS.find((option) => option.value === saved?.distance)?.value ?? "all");
  const [sourceFilter, setSourceFilter] = useState(saved?.source ?? "");
  const [prOnly, setPrOnly] = useState(saved?.prOnly === true);
  const [period, setPeriod] = useState(saved?.period ?? annual);
  const [chart, setChart] = useState(saved?.chart ?? recent);
  const [calendar, setCalendar] = useState(saved?.calendar ?? false);
  const [shoe, setShoe] = useState(saved?.shoe ?? "");
  const [runType, setRunType] = useState(saved?.runType ?? "");
  const [purpose, setPurpose] = useState(saved?.purpose ?? "");
  const [columns, setColumns] = useState(saved?.columns ?? runColumns);
  const [metric, setMetric] = useState(saved?.metric ?? "Duration");
  const filterWindow = requestedWeek ? weekParam : `${selectedYear}:${selectedMonth}:${JSON.stringify(period)}`;
  const previousFilterWindow = useRef(filterWindow);
  useEffect(() => {
    if (previousFilterWindow.current === filterWindow) return;
    previousFilterWindow.current = filterWindow;
    setDistanceFilter("all");
    setSourceFilter("");
    setPrOnly(false);
    setShoe(""); setRunType(""); setPurpose(""); setChart(recent);
  }, [filterWindow]);

  const restoredReturn = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (loading || restoredReturn.current) return;
    restoredReturn.current = true;
    if (saved?.position) {
      document.querySelectorAll<HTMLDetailsElement>("details[data-save]").forEach(element => {
        element.open = !!saved.disclosures?.includes(element.dataset.save!);
      });
      if (!restoreActivityPosition(saved.position, { waitForFocus: true })) {
        restoreActivityPosition(saved.position, { fallback: heading.current });
        heading.current?.scrollIntoView?.({ block: "nearest" });
      }
    }
  }, [loading, saved]);

  function rememberRun(id: string) {
    const position = activityReturnPosition();
    position.focusKey = `run:${id}`;
    const runsWeekReturn: RunsListReturn = {
      week: requestedWeek ? weekParam : null, year: selectedYear, month: selectedMonth,
      documentTimeOrigin: window.performance.timeOrigin, position,
      distance: distanceFilter, source: sourceFilter, prOnly, chart, period, metric, columns, shoe, runType, purpose, calendar,
      disclosures: [...document.querySelectorAll<HTMLDetailsElement>("details[data-save][open]")].map(d => d.dataset.save!),
    };
    window.history.replaceState({ ...window.history.state, runsWeekReturn }, "");
  }

  const weekRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // workoutId → matched plan-entry title context. Inverts matchPlanToActual
  // once over the loaded run set; rows do an O(1) lookup.
  const runTitleMap = useMemo(
    () => buildRunTitleMap(activeRunningPlan, allRuns),
    [activeRunningPlan, allRuns]
  );

  // Auto-store Training Load V2 for the runs this page loads (the Workouts page
  // covers non-runs). Stores a missing load / upgrades an avg-HR value once a
  // route or stream arrives. Enrichment operates on raw source fields; each
  // successful persisted result is patched into shared AppData immediately.
  useEnrichTrainingLoads(
    uid,
    rawRuns,
    settingsResolution === "success" ? userSettings : undefined,
    patchTrainingLoad,
    "/runs"
  );

  const [shoeChoice, setShoeChoice] = useState<ShoeChoice | null>(null);
  const assign = useSaveWithFeedback<ShoeChoice & { uid: string }>(
    (choice) => saveManualAssignments(choice.uid, { [choice.workoutId]: choice.shoeId }),
    {
      message: SAVE_UNCONFIRMED,
      timeLimitMs: DIRECT_WRITE_LIMIT_MS,
      onSaved: (_, { workoutId }) => setOpenDropdown((open) => (open === workoutId ? null : open)),
    }
  );
  const { saving: assigning, clearError: clearAssignError } = assign;
  const failedChoice = assign.error && shoeChoice ? { ...shoeChoice, error: assign.error } : null;

  // The dropdown stays open during a save, so a failure has a place to show.
  const changeDropdown = useCallback((id: string | null) => {
    if (assigning) return;
    clearAssignError();
    setOpenDropdown(id);
  }, [assigning, clearAssignError]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (!(e.target as Element).closest("[data-shoe-dropdown]")) {
        changeDropdown(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [changeDropdown]);

  function handleAssign(workoutId: string, shoeId: string | null) {
    if (!uid || assigning) return;
    setShoeChoice({ workoutId, shoeId });
    void assign.run({ uid, workoutId, shoeId });
  }

  const availableYears = useMemo(() => {
    const years = Array.from(
      new Set(allRuns.map((r) => getLocalDate(r).getFullYear()))
    ).sort((a, b) => b - a);
    if (!years.includes(currentYear)) years.unshift(currentYear);
    return years;
  }, [allRuns, currentYear]);

  // Visible runs already use the canonical effective projection. Keep a
  // separately shaped list only for the explicit Excluded-items modal.
  const { visibleRuns, excludedRuns } = useMemo(() => {
    const excluded = rawRuns
      .filter((r) => overrides[r.workoutId]?.isExcluded === true)
      .map((r) => applyOverride(r, overrides[r.workoutId] ?? null));
    return { visibleRuns: allRuns, excludedRuns: excluded };
  }, [allRuns, rawRuns, overrides]);

  const filteredRuns = useMemo(
    () => visibleRuns.filter((r) => getLocalDate(r).getFullYear() === selectedYear),
    [visibleRuns, selectedYear]
  );

  // Months (0-indexed) that have at least one run in the selected year.
  // Sorted ascending so the dropdown renders Jan → Dec.
  const availableMonths = useMemo(() => {
    const months = new Set<number>();
    for (const r of filteredRuns) months.add(getLocalDate(r).getMonth());
    if (selectedMonth !== null) months.add(selectedMonth);
    return Array.from(months).sort((a, b) => a - b);
  }, [filteredRuns, selectedMonth]);

  // Active window — runs feeding the summary tile, run list, calendar,
  // and shoes-used aggregation. With selectedMonth=null this equals
  // filteredRuns (preserving today's year-level behaviour). With a month
  // selected, narrows to that month within selectedYear.
  const range = useMemo(() => reportingRange(period, selectedYear, selectedMonth, requestedWeek, visibleRuns),
    [period, selectedYear, selectedMonth, requestedWeek, visibleRuns]);
  const windowRuns = useMemo(() => {
    if (requestedWeek && requestedEnd) return selectWeekRuns(visibleRuns, requestedWeek, requestedEnd);
    if (period.mode !== "year") return visibleRuns.filter(run => inRange(run, range));
    if (selectedMonth === null) return filteredRuns;
    return filteredRuns.filter(
      (r) => getLocalDate(r).getMonth() === selectedMonth
    );
  }, [filteredRuns, selectedMonth, requestedWeek, requestedEnd, visibleRuns, period, range]);

  // Distance, source and PR filters applied on top of windowRuns. This is the
  // canonical "what the user sees" set — drives summary, week groups,
  // calendar dots, shoe usage, exports and trends.
  const displayedRuns = useMemo(() => {
    return windowRuns.filter((r) => {
      const assigned = manualAssignments[r.workoutId];
      if (shoe && (shoe === "none" ? !!assigned : shoe === "any" ? !assigned : "id:" + assigned !== shoe)) return false;
      if (runType && r.displayType !== runType) return false;
      if (purpose && runTitleMap.get(r.workoutId)?.label !== purpose) return false;
      if (!matchesDistanceFilter(r.distanceMiles, distanceFilter)) return false;
      if (sourceFilter && activitySourceLabel(r) !== sourceFilter) return false;
      if (prOnly && !(r.prBadges && r.prBadges.length > 0)) return false;
      return true;
    });
  }, [windowRuns, distanceFilter, sourceFilter, prOnly, shoe, manualAssignments, runType, purpose, runTitleMap]);

  const filtersActive =
    distanceFilter !== "all" || sourceFilter !== "" || prOnly || !!shoe || !!purpose || !!runType;

  const garminMirrorGroups = useMemo(() => {
    if (isRefreshing || workoutsResolution !== "success" || overridesResolution !== "success") return [];
    const candidates = rawRuns.filter(run =>
      !overrides[run.workoutId]?.isExcluded &&
      (requestedWeek && requestedEnd
        ? isWorkoutInWeek(run, requestedWeek, requestedEnd)
        : inRange(run, range))
    );
    return detectGarminMirrorGroups(candidates);
  }, [isRefreshing, workoutsResolution, overridesResolution, rawRuns, overrides, range, requestedWeek, requestedEnd]);

  // Detect duplicate pairs and derive badge IDs
  const duplicatePairs = useMemo(
    () => detectDuplicatePairs(visibleRuns),
    [visibleRuns]
  );
  const duplicateIds = useMemo(
    () =>
      new Set(
        [
          ...duplicatePairs.flatMap((p) => [p.otfWorkoutId, p.manualWorkoutId]),
          ...garminMirrorGroups.flatMap(group => group.map(run => run.workoutId)),
        ]
      ),
    [duplicatePairs, garminMirrorGroups]
  );

  // Suggestion banner state — persisted to localStorage
  const [dismissedPairIds, setDismissedPairIds] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const stored = localStorage.getItem("dismissedDuplicatePairs");
      return stored ? new Set(JSON.parse(stored) as string[]) : new Set();
    } catch {
      return new Set();
    }
  });
  const suggestionPairs = useMemo(
    () =>
      duplicatePairs.filter(
        (pair) =>
          !overrides[pair.otfWorkoutId]?.isExcluded &&
          !dismissedPairIds.has(pair.otfWorkoutId) &&
          (!requestedWeek || windowRuns.some((run) => run.workoutId === pair.otfWorkoutId))
      ),
    [duplicatePairs, overrides, dismissedPairIds, requestedWeek, windowRuns]
  );

  const groupedWeeks = useMemo(() => {
    const map: Record<string, HealthWorkout[]> = {};
    for (const run of displayedRuns) {
      const k = weekKey(getLocalDate(run));
      if (!map[k]) map[k] = [];
      map[k].push(run);
    }
    // Within each week, sort runs DESCENDING by date — most recent first.
    // Week-group order (most-recent-week first) is preserved by the outer
    // localeCompare swap below.
    for (const k of Object.keys(map)) {
      map[k].sort((a, b) => getLocalDate(b).getTime() - getLocalDate(a).getTime());
    }
    return Object.entries(map).sort(([a], [b]) => b.localeCompare(a));
  }, [displayedRuns]);

  const scrollToWeek = useCallback((wk: string) => {
    const target = weekRefs.current[wk];
    target?.querySelector<HTMLElement>("a[href], button[data-activity-return]")?.focus({ preventScroll: true });
    target?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
  }, []);

  // Per-day total miles for the shared MiniCalendar component. Uses the
  // calendar's local-date key helper so the calendar's cell-day lookup
  // matches what we put in here even for late-evening runs in TZs west of
  // UTC (the original inline impl used toISOString and silently shifted
  // those runs forward a day).
  const runsByDate = useMemo(() => {
    const map: Record<string, number | null> = {};
    for (const r of displayedRuns) {
      const key = toLocalIsoDateForCalendar(getLocalDate(r));
      const miles = recordedRunMiles(r);
      map[key] = miles === null ? map[key] ?? null : (map[key] ?? 0) + miles;
    }
    return map;
  }, [displayedRuns]);

  if (loading) {
    return <RunsSkeleton />;
  }

  if (workoutsResolution === "error" && !sourceHasLoaded?.workouts) {
    return (
      <div className="p-6" role="alert">
        <p>Activity history could not be loaded.</p>
        <button type="button" className="mt-2 min-h-11 underline" disabled={isRefreshing} onClick={handleManualRefresh}>
          Retry loading runs
        </button>
      </div>
    );
  }

  if (overridesResolution === "error" && !sourceHasLoaded?.overrides) {
    return (
      <div className="p-6" role="alert">
        <p>Workout exclusions could not be loaded.</p>
        <button type="button" className="mt-2 underline" onClick={() => void handleManualRefresh()}>
          Retry loading runs
        </button>
      </div>
    );
  }

  const totalWindowMiles = displayedRuns.reduce((s, r) => s + (recordedRunMiles(r) ?? 0), 0);

  // Title for the summary tile — month-aware.
  const monthName =
    selectedMonth !== null
      ? new Date(selectedYear, selectedMonth, 1).toLocaleDateString("en-US", {
          month: "long",
        })
      : null;
  const reveal = (row: HealthWorkout) => revealActivity(row, setCalendar);
  const reviews = suggestionPairs.length + garminMirrorGroups.length;
  const summaryTitle = !requestedWeek && period.mode !== "year" ? "Selected runs" : requestedWeek ? "Weekly summary"
    : monthName !== null
      ? `${monthName} ${selectedYear} Summary`
      : `${selectedYear} Summary`;

  return (
    <div data-kind="runs" className={`${s.page} flex flex-col gap-3`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Runs</h1>
          <div className="flex flex-wrap items-center gap-1 [&>button]:min-h-11 [&>button.bg-primary]:text-[color:var(--tw-card)]">
            <button type="button" title="Export Runs" aria-label="Export Runs" onClick={() => setIsExportModalOpen(true)}
              className="grid w-11 place-items-center rounded-xl text-textSecondary hover:bg-card">
              <Download size={18} />
            </button>
            <AddActivityButton label="Add run"
              defaultKind="outdoor_run"
              onCreated={(workout) => {
                // Reveal a backdated entry. A workout saved from here lives on Workouts.
                if (workout.isRunLike) {
                  setSelectedYear(getLocalDate(workout).getFullYear());
                  setPeriod(annual);
                  setSelectedMonth(null);
                }
              }}
            />
            <button
              onClick={handleManualRefresh}
              disabled={isRefreshing}
              className="p-2 rounded-xl hover:bg-surface text-textSecondary
                         transition-colors disabled:opacity-50"
              title="Refresh runs"
              aria-label="Refresh runs"
            >
              <RefreshCw
                className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
              />
            </button>
          </div>
      </header>
      <section aria-label="Run filters" data-part="filters" className={s.panel}>
        <PeriodControls kind="/runs" week={requestedWeek} period={period} range={range} onChange={setPeriod}>
          {requestedWeek ? <ActivityWeekScope week={requestedWeek} list="runs" /> : <>
          <select aria-label="Year" value={selectedYear} onChange={event => setSelectedYear(Number(event.target.value))}
            className="rounded-lg border border-border bg-card px-3 text-sm font-semibold text-primary">
            {availableYears.map(year => <option key={year}>{year}</option>)}
          </select>
          <select
            aria-label="Month"
            value={selectedMonth ?? ""}
            onChange={(e) =>
              setSelectedMonth(
                e.target.value === "" ? null : Number(e.target.value)
              )
            }
            className="bg-surface border border-border rounded-lg px-3 py-2 text-sm text-textPrimary"
          >
            <option value="">All months</option>
            {availableMonths.map((m) => (
              <option key={m} value={m}>
                {new Date(selectedYear, m, 1).toLocaleDateString("en-US", {
                  month: "long",
                })}
              </option>
            ))}
          </select>
          </>}
        </PeriodControls>
        <Filters active={[sourceFilter, distanceFilter === "all" ? "" : distanceFilter + " mi", prOnly ? "PRs only" : "",
          shoe === "none" ? "Unassigned" : shoe ? "Assigned" : "", runType, purpose]}>
          <ActivitySourceSelect compact activities={windowRuns} value={sourceFilter} onChange={setSourceFilter} />
          <select aria-label="Distance" className="min-h-11 rounded-lg border border-border bg-card px-3"
            value={distanceFilter} onChange={event => setDistanceFilter(event.target.value as DistanceFilter)}>
            {DISTANCE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{value === "all" ? "All distances" : label}</option>)}
          </select>
          <select aria-label="Shoe usage" value={shoe} onChange={event => setShoe(event.target.value)}>
            <option value="">All shoes</option><option value="none">Unassigned</option><option value="any">Assigned</option>
            {shoes.map(item => <option key={item.id} value={"id:" + item.id}>{item.name || item.brand + " " + item.model}</option>)}
          </select>
          <select aria-label="Recorded run type" value={runType} onChange={event => setRunType(event.target.value)}>
            <option value="">All run types</option>
            {[...new Set(windowRuns.map(r => r.displayType).concat(runType))].filter(Boolean).sort().map(type => <option key={type}>{type}</option>)}
          </select>
          <select aria-label="Planned purpose" value={purpose} onChange={event => setPurpose(event.target.value)}>
            <option value="">All planned purposes</option>
            {[...new Set(windowRuns.map(r => runTitleMap.get(r.workoutId)?.label ?? "").concat(purpose))].filter(Boolean).sort().map(label => <option key={label}>{label}</option>)}
          </select>
          <button type="button" aria-pressed={prOnly} onClick={() => setPrOnly(v => !v)}
            className="min-h-11 rounded-lg border border-border px-3 aria-pressed:bg-primary/10 aria-pressed:text-primary">PRs only</button>
          <button type="button" className="min-h-11 px-2 text-textSecondary hover:text-primary"
            onClick={() => {
              setDistanceFilter("all"); setSourceFilter(""); setPrOnly(false);
              setShoe(""); setRunType(""); setPurpose(""); setPeriod(annual);
              if (!requestedWeek) { setSelectedMonth(null); setSelectedYear(currentYear); }
            }}>Clear filters</button>
        </Filters>
      </section>
        <div data-part="summary" className={s.panel}>
          <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary">
            {summaryTitle}
          </p>
          {displayedRuns.length === 0 ? (
            <p className="text-xs text-textSecondary">
              {pilot ? "No other runs in totals" : filtersActive ? "No runs match filters" : "No runs yet"}
            </p>
          ) : (
            <YearStats runs={displayedRuns} reveal={reveal} />
          )}
        </div>

      {displayedRuns.length > 0 && <RunHistoryTrends runs={displayedRuns} range={range} state={chart} onChange={setChart} onReveal={reveal} />}
      <section aria-label="Recorded runs" className="flex-1 min-w-0">
        {/* Controls row */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          {excludedRuns.length > 0 && (
            <button
              onClick={() => setShowExcluded(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface border border-border text-xs font-medium text-textSecondary hover:text-textPrimary hover:border-textSecondary transition-colors"
            >
              <EyeOff className="w-3.5 h-3.5" />
              {excludedRuns.length} Excluded
            </button>
          )}
          <span className="text-sm text-textSecondary tabular-nums">
            {displayedRuns.length} {displayedRuns.length === 1 ? "run" : "runs"}{" "}
            &middot; {displayedRuns.some(r => recordedRunMiles(r) !== null) ? totalWindowMiles.toFixed(1) + " miles" : "Miles unavailable"}
          </span>
        </div>

        {reviews > 0 && <details data-part="review" data-save="review" className={s.review}>
          <ReviewSummary pairs={suggestionPairs} mirrors={garminMirrorGroups} loaded={allRuns} shown={displayedRuns} />
          <p className="mb-2">Mirror groups cover this period. Other suggestions cover {requestedWeek ? "this week" : "loaded history"}.</p>
        {garminMirrorGroups.length > 0 && (
          <div className="flex flex-col gap-3 mb-4">
            {garminMirrorGroups.map(group => (
              <section
                key={group[0].workoutId}
                className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-200"
              >
                <h2 className="text-sm font-semibold">
                  Possible Garmin duplicates on {group[0].startDate.toLocaleString("en-US", {
                    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
                  })}
                </h2>
                <p className="mt-1 text-xs">
                  {group.length} matching runs. Open each run to review its details and use Exclude on any surplus copies.
                </p>
                {group.some(run => run.avgHeartRate !== group[0].avgHeartRate) && (
                  <p className="mt-1 text-xs">Recorded average heart rate differs across these runs.</p>
                )}
                <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {group.map((run, index) => (
                    <li key={run.workoutId}>
                      <Link
                        href={`/runs/${encodeURIComponent(run.workoutId)}`}
                        onNavigate={() => rememberRun(run.workoutId)} prefetch={false}
                        className="inline-flex min-h-8 min-w-6 flex-wrap items-center gap-x-1 rounded px-1 focus-visible:outline-2 focus-visible:outline-current focus-visible:outline-offset-2"
                      >
                        <span className="font-semibold underline underline-offset-2">Review run {index + 1}</span>
                        {run.syncedAt.getTime() > 0 && (
                          <span>· Synced {run.syncedAt.toLocaleString("en-US", {
                            month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
                          })}</span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

        {/* Duplicate suggestion banners */}
        {suggestionPairs.length > 0 && (
          <div className="flex flex-col gap-3 mb-4">
            {suggestionPairs.map((pair) => (
              <DuplicateSuggestionBanner
                key={pair.otfWorkoutId}
                pair={pair}
                onExclude={async () => {
                  if (!uid) return;
                  const persisted = await excludeWorkout(uid, pair.otfWorkoutId, "auto-suggested duplicate");
                  patchOverrides((previous) => withPersistedOverride(previous, pair.otfWorkoutId, persisted));
                }}
                onDismiss={() => {
                  setDismissedPairIds((prev) => {
                    const updated = new Set([...prev, pair.otfWorkoutId]);
                    try {
                      localStorage.setItem(
                        "dismissedDuplicatePairs",
                        JSON.stringify([...updated])
                      );
                    } catch { /* ignore */ }
                    return updated;
                  });
                }}
              />
            ))}
          </div>
        )}

        </details>}
        <RowMetric runs columns={columns} setColumns={setColumns} value={metric} onChange={setMetric} />
        <ActivityHistoryView calendar={calendar} setCalendar={setCalendar} kind="runs" year={selectedYear}
          years={period.mode === "year" ? undefined : [...new Set(displayedRuns.map(r => r.startDate.getFullYear()))].sort((a,b) => b-a)}
          week={Boolean(requestedWeek)} values={runsByDate} month={period.mode === "year" ? selectedMonth : null} onWeek={scrollToWeek}>
        {/* Separate presentation only. Never add to shared rows, filters or analytics. */}
        {pilot && <PilotRun row={pilot} />}
        {/* Run list */}
        {displayedRuns.length === 0 ? pilot ? null : (
          <div className="mt-8">
            {allRuns.length === 0 ? (
              <EmptyState
                title="No runs synced"
                description="Sync workouts from the iOS app to see your runs here."
              />
            ) : filtersActive && windowRuns.length > 0 ? (
              <EmptyState
                title="No runs match your filters"
                description="Try another distance, source or period, or turn off PRs only."
              />
            ) : (
              <EmptyState
                title={
                  requestedWeek ? "No runs recorded this week"
                    : period.mode !== "year" ? "No runs recorded in this period" : monthName !== null
                    ? `No runs recorded in ${monthName} ${selectedYear}`
                    : `No runs recorded in ${selectedYear}`
                }
              />
            )}
          </div>
        ) : (
          groupedWeeks.map(([wk, runs]) => (
            <WeekGroup
              columns={columns} metric={metric}
              key={wk}
              wKey={wk}
              runs={runs}
              manualAssignments={manualAssignments}
              shoes={shoes}
              openDropdown={openDropdown}
              setOpenDropdown={changeDropdown}
              onAssign={handleAssign}
              assigning={assigning}
              failedChoice={failedChoice}
              onRunClick={(id) => {
                rememberRun(id);
                router.push(`/runs/${encodeURIComponent(id)}`);
              }}
              onRunNavigate={rememberRun}
              duplicateIds={duplicateIds}
              runTitleMap={runTitleMap}
              efficiencyByRun={efficiencyByRun}
              innerRef={(el) => {
                weekRefs.current[wk] = el;
              }}
            />
          ))
        )}

        </ActivityHistoryView>
      </section>

      {displayedRuns.length > 0 && <details data-save="shoes" className="rounded-xl border border-border bg-card px-4 py-2">
        <summary className="cursor-pointer py-2 text-sm font-semibold text-textPrimary">Shoes Used</summary>
          <Link className="text-sm text-primary" href="/shoes">Manage shoes</Link>
          <ShoesUsed
            runs={displayedRuns}
            shoes={shoes}
            manualAssignments={manualAssignments}
          />
      </details>}
      {uid && (
        <ExcludedItemsModal
          isOpen={showExcluded}
          onClose={() => setShowExcluded(false)}
          excludedItems={excludedRuns}
          userId={uid}
          onRestored={(workoutId, persisted) => {
            patchOverrides((prev) => {
              if (persisted) return { ...prev, [workoutId]: persisted };
              const updated = { ...prev };
              delete updated[workoutId];
              return updated;
            });
          }}
        />
      )}

      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        type="runs"
        data={displayedRuns}
        week={requestedWeek ? weekParam ?? undefined : undefined}
        uid={uid}
        maxHr={maxHr}
        restingHr={restingHr}
      />
    </div>
  );
}
