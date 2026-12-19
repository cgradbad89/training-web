"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Dumbbell,
  Zap,
  Wind,
  Flower2,
  Bike,
  Activity,
  CheckCircle2,
  Circle,
  ChevronDown,
  RefreshCw,
  ArrowUpRight,
  Flag,
  Footprints,
} from "lucide-react";

import type { Race } from "@/types/race";
import { reportingDateCount } from "@/utils/reporting/presentation";
import { WeekNavigator } from "@/components/layout/WeekNavigator";
import { DashboardSkeleton } from "./DashboardSkeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { WeekCalendar } from "@/components/WeekCalendar";
import { WeekPlanActions } from "@/components/ui/redesign/weekly/WeekPlanActions";
import { activityReturnPosition, activityWeekHref, parseActivityWeek, restoreActivityPosition, type ActivityReturnPosition } from "@/utils/reporting/activityWeek";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";

import {
  fetchHealthMetricsRange,
  type HealthMetric,
} from "@/services/healthMetrics";
import { fetchHealthGoals as fetchRingGoalVersions } from "@/services/healthGoals";
import {
  ActivityRings,
  RING_COLORS,
  RING_LABELS,
  RING_UNITS,
  fmtRingNumber,
  type RingDatum,
} from "@/components/ActivityRings";
import {
  RING_METRICS,
  dailyRingProgress,
  eachDate,
  onPaceFraction,
  periodRingProgress,
  resolveGoalForDate,
  ringDailyAverage,
} from "@/lib/ringMath";
import type { HealthGoalDoc, RingMetric } from "@/types/healthGoal";

import {
  resolveDisplayLoad,
  MIN_RUN_MILES_FOR_AVG,
  MIN_WORKOUT_SECONDS_FOR_AVG,
} from "@/utils/trainingLoad";
import { buildDailyLoadMap, rollingLoad } from "@/utils/trainingLoadSeries";
import {
  formatPace,
  formatDuration,
  formatMiles,
} from "@/utils/pace";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import {
  selectWeekRuns,
  selectWeekNonRuns,
  sumRunMiles,
} from "@/utils/weekActivitySummary";
import { plannedRunningWeek, workoutPlanSessions } from "@/utils/plannedWeekTotals";
import { selectActiveRunningPlan, selectActiveWorkoutPlan } from "@/utils/activePlans";
import {
  weekStart as getWeekStart,
  weekEnd as getWeekEnd,
} from "@/utils/dates";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type WorkoutOverride, withPersistedOverride } from "@/types/workoutOverride";
import { RunStatusIcon } from "@/components/RunStatusIcon";
import { WorkoutDetailModal } from "@/components/WorkoutDetailModal";
import { AddActivityButton } from "@/components/manualActivity/AddActivityButton";
import { ManualSourceBadge } from "@/components/manualActivity/ManualSourceBadge";
import { RunActivityModal } from "@/components/runs/RunActivityModal";
import {
  computeWeekScore,
  buildWeekScoreBreakdown,
  isWeekEmpty,
  daysElapsedInWeek,
  isScheduledThroughToday,
  type WeekScoreInput,
  type WeekScoreResult,
  type WeekScoreComponent,
} from "@/utils/weekScore";
import {
  type RunningPlan,
  type WorkoutPlan,
  type PlannedRunEntry,
  type PlannedWorkoutEntry,
  isDurationOnlyEntry,
} from "@/types/plan";
import {
  matchPlanToActual,
  planWeekIndexFor,
  statusForRunEntry,
  type PlanMatch,
} from "@/utils/planMatching";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Local-date "YYYY-MM-DD" string (matches the healthMetrics doc `date` field). */
function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Parse a local "YYYY-MM-DD" string to a local-midnight Date. */
function parseIsoDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function getWorkoutLocalDate(w: HealthWorkout): Date {
  return w.startDate;
}

function isInWeek(w: HealthWorkout, wStart: Date, wEnd: Date): boolean {
  const d = getWorkoutLocalDate(w);
  return d >= wStart && d <= wEnd;
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-card rounded-2xl shadow-sm border border-border p-5 ${className}`}>
      {children}
    </div>
  );
}

function CardTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-sm font-semibold uppercase tracking-widest text-textSecondary mb-4">
      {children}
    </h2>
  );
}

interface StatItemProps {
  label: string;
  value: React.ReactNode;
}

function StatItem({ label, value }: StatItemProps) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-textSecondary">{label}</span>
      <div className="text-2xl font-bold text-textPrimary tabular-nums leading-tight">
        {value}
      </div>
    </div>
  );
}

// ─── Weekly Stats Sections ────────────────────────────────────────────────────

interface SectionStatsProps {
  workouts: HealthWorkout[];
  weekStart: Date;
  weekEnd: Date;
}

function averageSessionHr(workouts: HealthWorkout[]): number | null {
  const values = workouts.map((workout) => workout.avgHeartRate)
    .filter((value): value is number => typeof value === "number" && value > 0);
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

function RunningStatsCard({ workouts, weekStart, weekEnd }: SectionStatsProps) {
  const runs = selectWeekRuns(workouts, weekStart, weekEnd);
  const miles = sumRunMiles(runs);
  const pace = miles > 0 ? runs.reduce((sum, run) => sum + run.durationSeconds, 0) / miles : 0;
  const avgHr = averageSessionHr(runs);
  return (
    <Card>
      <CardTitle>Running trends</CardTitle>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <StatItem label="Runs" value={runs.length} />
        <StatItem label="Average pace" value={pace > 0 ? `${formatPace(pace)} /mi` : "—"} />
        <StatItem label="Average HR" value={avgHr == null ? "—" : `${avgHr} bpm`} />
      </div>
    </Card>
  );
}

function WorkoutsStatsCard({ workouts, weekStart, weekEnd }: SectionStatsProps) {
  const weekWorkouts = selectWeekNonRuns(workouts, weekStart, weekEnd);
  const qualifying = weekWorkouts.filter((workout) => workout.durationSeconds >= MIN_WORKOUT_SECONDS_FOR_AVG);
  const avgSeconds = qualifying.length
    ? qualifying.reduce((sum, workout) => sum + workout.durationSeconds, 0) / qualifying.length : null;
  const avgHr = averageSessionHr(weekWorkouts);
  return (
    <Card>
      <CardTitle>Workout trends</CardTitle>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <StatItem label="Workouts" value={weekWorkouts.length} />
        <StatItem label="Average duration" value={avgSeconds == null ? "—" : formatDuration(avgSeconds)} />
        <StatItem label="Average HR" value={avgHr == null ? "—" : `${avgHr} bpm`} />
      </div>
    </Card>
  );
}

function WeeklyTarget({ title, value, target, unit, footnote, purple = false }: {
  title: string;
  value: number | null;
  target: number;
  unit: string;
  footnote?: string;
  purple?: boolean;
}) {
  const progress = value === null || target <= 0 ? null : Math.min(value / target * 100, 100);
  const Icon = purple ? Dumbbell : Footprints;
  return (
    <Card className="min-w-0 !p-3 sm:!p-4">
      <div className="flex items-start justify-between gap-1">
        <h2 className="font-semibold text-textPrimary">{title}</h2>
        <Icon className={purple ? "h-5 w-5 shrink-0 text-violet-600 dark:text-violet-400" : "h-5 w-5 shrink-0 text-primary"} aria-hidden />
      </div>
      <p className="mt-3 text-xl font-bold tabular-nums sm:text-3xl">
        {value === null ? "—" : purple ? value : formatMiles(value)}
      </p>
      <p className="text-xs text-textSecondary">
        {value === null ? "Unavailable" : target > 0 ? "/ " + (purple ? target : formatMiles(target)) + " " + unit : "No target scheduled"}
      </p>
      {progress !== null && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface" aria-hidden>
        <div style={{ width: progress + "%" }} className={purple ? "h-full rounded-full bg-violet-600" : "h-full rounded-full bg-primary"} />
      </div>}
      {footnote && <p className="mt-2 text-xs text-textSecondary">{footnote}</p>}
    </Card>
  );
}

function GoalRace({ race, today, pending }: { race?: Race; today: string; pending: boolean }) {
  const days = race ? reportingDateCount({ start: today, end: race.raceDate }) : null;
  return (
    <Link href={race ? "/races#race-" + encodeURIComponent(race.id) : "/races"}
      className="flex min-w-0 flex-col gap-2 rounded-2xl bg-linear-to-br from-[#1c51c6] to-[#2867e6] p-3 text-white shadow-sm hover:brightness-105 sm:p-4">
      <span className="flex items-center gap-1.5 text-sm font-semibold">
        <Flag className="h-4 w-4 shrink-0" aria-hidden /> Goal race <ArrowUpRight className="ml-auto h-4 w-4 shrink-0" aria-hidden />
      </span>
      <strong className="mt-1 wrap-break-word text-base leading-tight sm:text-xl">
        {race?.name ?? (pending ? "Loading race goals" : "View race goals")}
      </strong>
      {race && days !== null && <>
        <span className="text-sm"><strong className="tabular-nums sm:text-xl">{days - 1}</strong> days to go</span>
        <time dateTime={race.raceDate} className="text-xs text-white/90">
          {new Date(race.raceDate + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
        </time>
      </>}
    </Link>
  );
}

function WeekRecovery({ records, from, through, future, status }: {
  records: HealthMetric[];
  from: string;
  through: string;
  future: boolean;
  status: "loading" | "ready" | "error";
}) {
  const dates = eachDate(from, through);
  const rows = dates.map((date) => {
    const record = records.find((entry) => entry.date === date);
    const sleep = record?.sleep_total_hours;
    const resting = record?.resting_hr;
    return { date,
      sleep: typeof sleep === "number" && Number.isFinite(sleep) && sleep >= 0 ? sleep : null,
      resting: typeof resting === "number" && Number.isFinite(resting) && resting > 0 ? resting : null,
    };
  });
  const sleep = rows.flatMap((row) => row.sleep == null ? [] : [row.sleep]);
  const resting = rows.flatMap((row) => row.resting == null ? [] : [row.resting]);
  return (
    <Card className="h-full">
      <CardTitle>Training &amp; Recovery</CardTitle>
      {future ? <p className="text-sm text-textSecondary">Recovery is unavailable for a future week.</p>
        : status !== "ready" ? <p className="text-sm text-textSecondary" role="status">
            {status === "loading" ? "Loading recovery observations…" : "Recovery observations are unavailable."}
          </p>
        : <>
          <div className="grid grid-cols-2 gap-3">
            <StatItem label="Average sleep" value={sleep.length ? `${(sleep.reduce((sum, value) => sum + value, 0) / sleep.length).toFixed(1)} h` : "Unavailable"} />
            <StatItem label="Average resting HR" value={resting.length ? `${Math.round(resting.reduce((sum, value) => sum + value, 0) / resting.length)} bpm` : "Unavailable"} />
          </div>
          <p className="mt-2 text-xs text-textSecondary">{sleep.length}/{dates.length} measured nights · {resting.length}/{dates.length} measured resting HR days</p>
          {(sleep.length > 0 || resting.length > 0) && (
            <details className="mt-3 border-t border-border pt-2">
              <summary className="cursor-pointer text-sm font-medium text-primary">Daily recovery observations</summary>
              <table className="mt-2 w-full text-left text-xs">
                <caption className="sr-only">Recorded sleep and resting heart rate by date</caption>
                <thead><tr><th scope="col">Date</th><th scope="col">Sleep (h)</th><th scope="col">Resting HR (bpm)</th></tr></thead>
                <tbody>{rows.map((row) => <tr key={row.date}>
                  <th scope="row" className="py-1 font-normal">{parseIsoDate(row.date).toLocaleDateString("en-US", { weekday: "short", day: "numeric" })}</th>
                  <td>{row.sleep?.toFixed(1) ?? "—"}</td><td>{row.resting ?? "—"}</td>
                </tr>)}</tbody>
              </table>
            </details>
          )}
        </>}
      {!future && <Link href={`/health?tab=recovery&date=${through}`} className="mt-3 inline-block text-sm font-semibold text-primary hover:underline">Health Recovery</Link>}
    </Card>
  );
}

// ─── This Week's Runs ─────────────────────────────────────────────────────────

interface ThisWeekRunsCardProps {
  workouts: HealthWorkout[];
  weekStart: Date;
  onRunDetailNavigate: (focusKey?: string) => void;
}

function ThisWeekRunsCard({
  workouts,
  weekStart,
  onRunDetailNavigate,
}: ThisWeekRunsCardProps) {
  const runs = selectWeekRuns(workouts, weekStart, getWeekEnd(weekStart));

  return (
    <Card className="overflow-hidden h-full">
      <CardTitle>This Week&apos;s Runs</CardTitle>

      {runs.length === 0 ? (
        <EmptyState title="No runs this week yet" />
      ) : (
        <>
          <div className="flex flex-col gap-0.5">
            {runs.map((run) => {
              const localDate = getWorkoutLocalDate(run);
              const dayAbbrev = localDate
                .toLocaleDateString("en-US", { weekday: "short" })
                .toUpperCase();
              const dateStr = localDate.toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
              });

              return (
                <Link
                  key={run.workoutId}
                  href={`/runs/${encodeURIComponent(run.workoutId)}`}
                  data-activity-return={`run:${run.workoutId}`}
                  onNavigate={() => onRunDetailNavigate(`run:${run.workoutId}`)}
                  className="flex items-center justify-between py-2 px-1 hover:bg-surface rounded-lg transition-colors cursor-pointer"
                >
                  <span className="text-xs text-textSecondary w-20 shrink-0">
                    {dayAbbrev} {dateStr}
                  </span>
                  <span className="text-sm font-semibold text-textPrimary tabular-nums">
                    {formatMiles(run.distanceMiles)} mi
                  </span>
                  <span className="text-sm text-textPrimary tabular-nums">
                    {run.avgPaceSecPerMile ? `${formatPace(run.avgPaceSecPerMile)} /mi` : "—"}
                  </span>
                  <span className="text-sm text-textSecondary tabular-nums">
                    {run.avgHeartRate ? `${Math.round(run.avgHeartRate)} bpm` : "—"}
                  </span>
                </Link>
              );
            })}
          </div>

        </>
      )}
      <div className="mt-4 border-t border-border pt-3">
        <Link href={activityWeekHref("/runs", weekStart)} data-activity-return="week-runs"
          onNavigate={() => onRunDetailNavigate("week-runs")} className="text-sm text-primary hover:underline">
          View this week’s runs →
        </Link>
      </div>
    </Card>
  );
}

// ─── Workout Summary ──────────────────────────────────────────────────────────

const WORKOUT_ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = {
  WeightTraining: Dumbbell,
  Strength: Dumbbell,
  Workout: Zap,
  Yoga: Wind,
  Pilates: Flower2,
  Ride: Bike,
  Cycling: Bike,
};

interface WorkoutSummaryCardProps {
  workouts: HealthWorkout[];
  weekStart: Date;
  weekEnd: Date;
  onSelect: (w: HealthWorkout) => void;
  onListNavigate: () => void;
}

function WorkoutSummaryCard({
  workouts,
  weekStart,
  weekEnd,
  onSelect,
  onListNavigate,
}: WorkoutSummaryCardProps) {
  const weekWorkouts = selectWeekNonRuns(workouts, weekStart, weekEnd);

  return (
    <Card className="overflow-hidden h-full">
      <CardTitle>This Week&apos;s Workouts</CardTitle>

      {weekWorkouts.length === 0 ? (
        <EmptyState title="No workouts this week" />
      ) : (
        <>
          <div className="flex flex-col gap-1">
            {weekWorkouts.map((w) => {
              const Icon = WORKOUT_ICONS[w.displayType] ?? Activity;
              const localDate = getWorkoutLocalDate(w);
              const dayLabel = localDate.toLocaleDateString("en-US", { weekday: "short" });

              return (
                <button
                  key={w.workoutId}
                  data-activity-return={`workout:${w.workoutId}`}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    onSelect(w);
                  }}
                  className="w-full flex flex-wrap items-center justify-between py-2.5 px-1 hover:bg-surface rounded-lg transition-colors gap-2 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon size={15} className="text-textSecondary shrink-0" />
                    <span className="text-xs text-textSecondary w-7 shrink-0">{dayLabel}</span>
                    <span className="text-sm text-textPrimary truncate">
                      {resolveActivityTitle({
                        customTitle: w.customTitle,
                        activityType: w.displayType,
                        rawActivityType: w.activityType,
                        distanceMiles: w.distanceMiles,
                      })}
                    </span>
                    <ManualSourceBadge workout={w} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-textSecondary">
                    <span>{formatDuration(w.durationSeconds)}</span>
                    {w.calories != null && w.calories > 0 && (
                      <>
                        <span className="text-border">·</span>
                        <span>{Math.round(w.calories).toLocaleString()} kcal</span>
                      </>
                    )}
                    {w.avgHeartRate && w.durationSeconds > 0 && (
                      <span>{Math.round(w.avgHeartRate)} bpm</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

        </>
      )}
      <div className="mt-4 border-t border-border pt-3">
        <Link href={activityWeekHref("/workouts", weekStart)} data-activity-return="week-workouts"
          onNavigate={onListNavigate} className="text-sm text-primary hover:underline">
          View this week’s workouts →
        </Link>
      </div>
    </Card>
  );
}

// ─── Plan Progress ────────────────────────────────────────────────────────────

interface PlanProgressCardProps {
  activePlan: RunningPlan | null;
  workouts: HealthWorkout[];
  /**
   * Raw workoutOverrides map keyed by workoutId. Handed to matchPlanToActual
   * so a user-corrected distanceMilesOverride grades the entry here exactly as
   * it does on /plans, /plan-insights, and /runs.
   */
  overrides?: Record<string, WorkoutOverride>;
  weekStart: Date;
  weekEnd: Date;
  onRunDetailNavigate: (focusKey: string) => void;
}

type RunStatus = "met" | "partial" | "missed" | "upcoming";

function PlanProgressCard({ activePlan, workouts, overrides, weekStart, weekEnd, onRunDetailNavigate }: PlanProgressCardProps) {
  // matchPlanToActual filters isRunLike internally and locks each run to at
  // most one planned entry via its usedGlobal Set. The Plans page and the
  // dashboard's WeekCalendar tile already call it with the same {plan,
  // workouts} pair, so routing this card through it too keeps all three
  // surfaces in sync. Hook MUST come before any early return.
  const matchMap = useMemo<Map<string, PlanMatch | null>>(
    () =>
      activePlan
        ? matchPlanToActual(activePlan, workouts, overrides)
        : new Map<string, PlanMatch | null>(),
    [activePlan, workouts, overrides]
  );

  // Selected planned run → opens the RunActivityModal (planned vs actual).
  // Hook MUST come before the early return below (Rules of Hooks).
  const [selectedSession, setSelectedSession] = useState<{
    entry: PlannedRunEntry;
    matchedRun: HealthWorkout | null;
    status: RunStatus;
    date: Date;
  } | null>(null);

  if (!activePlan) {
    return (
      <Card className="h-full">
        <CardTitle>Running Plan</CardTitle>
        <EmptyState
          title="No active running plan"
          description="Create a training plan to track your weekly targets."
          action={
            <Link href="/plans" className="text-sm text-primary hover:underline">
              Go to Plans →
            </Link>
          }
        />
      </Card>
    );
  }

  const weekIndex = planWeekIndexFor(activePlan.startDate, weekStart);
  const planWeek =
    weekIndex >= 0 && weekIndex < activePlan.weeks.length
      ? activePlan.weeks[weekIndex]
      : null;

  // Weekly mileage display — sum of ALL actual runs this week (unchanged
  // metric, independent of plan matching).
  const weekRuns = workouts.filter((w) => w.isRunLike && isInWeek(w, weekStart, weekEnd));
  const actualMiles = weekRuns.reduce((s, w) => s + w.distanceMiles, 0);
  const plannedMiles = planWeek
    ? planWeek.entries.reduce((s, e) => s + e.distanceMiles, 0)
    : 0;
  const progressPct = plannedMiles > 0 ? Math.min(1, actualMiles / plannedMiles) : 0;

  return (
    <>
    <Card className="h-full">
      <CardTitle>Running Plan</CardTitle>
      <p className="text-sm font-semibold text-textPrimary mb-0.5">{activePlan.name}</p>
      <p className="text-xs text-textSecondary mb-4">
        Week {planWeek ? planWeek.weekNumber : "—"} of {activePlan.weeks.length}
      </p>

      {!planWeek ? (
        <p className="text-sm text-textSecondary">This week is outside the plan range.</p>
      ) : planWeek.entries.length === 0 ? (
        <p className="text-sm text-textSecondary">Rest week — no runs planned.</p>
      ) : (
        <div className="flex flex-col gap-1 mb-4">
          {planWeek.entries.map((entry) => {
            const status = statusForRunEntry(activePlan, entry, matchMap);
            const dayLabel = DAY_LABELS[entry.dayOfWeek];
            const isRest = entry.runType === "rest";

            const rowContent = (
              <>
                <RunStatusIcon status={status} />
                <span className="text-xs text-textSecondary w-7 shrink-0">{dayLabel}</span>
                <span className="text-sm text-textPrimary flex-1">
                  {entry.notes ?? (entry.workoutType
                    ? entry.workoutType.charAt(0).toUpperCase() + entry.workoutType.slice(1) + " Run"
                    : "Run")}
                </span>
                <span className="text-sm text-textPrimary tabular-nums">
                  {entry.distanceMiles.toFixed(1)} mi
                </span>
                {entry.paceTarget && (
                  <span className="text-xs text-textSecondary">{entry.paceTarget}</span>
                )}
              </>
            );

            // Rest days are not clickable — only running sessions open the modal.
            if (isRest) {
              return (
                <div key={entry.id} className="flex flex-wrap items-center gap-2.5 py-1.5">
                  {rowContent}
                </div>
              );
            }

            const openSession = () => {
              const date = new Date(weekStart);
              date.setDate(weekStart.getDate() + entry.dayOfWeek);
              setSelectedSession({
                entry,
                matchedRun: matchMap.get(entry.id)?.activity ?? null,
                status,
                date,
              });
            };

            return (
              <div
                key={entry.id}
                role="button"
                tabIndex={0}
                data-activity-return={`plan-run:${entry.id}`}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  openSession();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openSession();
                  }
                }}
                className="flex flex-wrap items-center gap-2.5 py-1.5 rounded-lg -mx-1 px-1 cursor-pointer hover:bg-surface transition-colors"
              >
                {rowContent}
              </div>
            );
          })}
        </div>
      )}

      {/* Progress bar */}
      <div className="mt-2">
        <div className="flex justify-between mb-1">
          <span className="text-xs text-textSecondary">Weekly mileage</span>
          <span className="text-xs text-textSecondary tabular-nums">
            {actualMiles.toFixed(1)} of {plannedMiles.toFixed(1)} mi
          </span>
        </div>
        <div className="h-2 bg-surface rounded-full overflow-hidden border border-border">
          <div
            className="h-full bg-primary rounded-full transition-all duration-500"
            style={{ width: `${progressPct * 100}%` }}
          />
        </div>
      </div>
    </Card>

    {selectedSession && (
      <RunActivityModal
        isOpen
        onClose={() => setSelectedSession(null)}
        plannedEntry={selectedSession.entry}
        matchedRun={selectedSession.matchedRun}
        status={selectedSession.status}
        sessionDate={selectedSession.date}
        onRunDetailNavigate={() => onRunDetailNavigate(`plan-run:${selectedSession.entry.id}`)}
      />
    )}
    </>
  );
}

// ─── Workout Plan Progress ────────────────────────────────────────────────────

interface WorkoutPlanProgressCardProps {
  activeWorkoutPlan: WorkoutPlan | null;
  weekStart: Date;
  onSessionNavigate: (focusKey: string) => void;
}

function WorkoutPlanProgressCard({
  activeWorkoutPlan,
  weekStart,
  onSessionNavigate,
}: WorkoutPlanProgressCardProps) {
  if (!activeWorkoutPlan) {
    return (
      <Card className="h-full">
        <CardTitle>Workout Plan</CardTitle>
        <EmptyState
          title="No active workout plan"
          description="Create a workout plan to track your weekly sessions."
          action={
            <Link href="/plans" className="text-sm text-primary hover:underline">
              Go to Plans →
            </Link>
          }
        />
      </Card>
    );
  }

  const weekIndex = planWeekIndexFor(activeWorkoutPlan.startDate, weekStart);
  const planWeek =
    weekIndex >= 0 && weekIndex < activeWorkoutPlan.weeks.length
      ? activeWorkoutPlan.weeks[weekIndex]
      : null;

  const sessionEntries = (planWeek?.entries ?? [])
    .filter((e): e is PlannedWorkoutEntry => e.type === "workout")
    .sort((a, b) => a.weekday - b.weekday);

  // Track the within-weekday index for each session so the workout follow-along
  // route can pick the right entry on multi-session days.
  const sessionIndexByEntryId = new Map<string, number>();
  const totalOnDayByEntryId = new Map<string, number>();
  {
    const counters = new Map<number, number>();
    const totals = new Map<number, number>();
    for (const e of sessionEntries) {
      totals.set(e.weekday, (totals.get(e.weekday) ?? 0) + 1);
    }
    for (const e of sessionEntries) {
      const next = counters.get(e.weekday) ?? 0;
      sessionIndexByEntryId.set(e.id, next);
      totalOnDayByEntryId.set(e.id, totals.get(e.weekday) ?? 1);
      counters.set(e.weekday, next + 1);
    }
  }

  const completedCount = sessionEntries.filter(
    (e) => e.completed === true
  ).length;
  const totalCount = sessionEntries.length;
  const progressPct =
    totalCount > 0 ? Math.min(1, completedCount / totalCount) : 0;

  return (
    <Card className="h-full">
      <CardTitle>Workout Plan</CardTitle>
      <p className="text-sm font-semibold text-textPrimary mb-0.5">
        {activeWorkoutPlan.name}
      </p>
      <p className="text-xs text-textSecondary mb-4">
        Week {planWeek ? planWeek.weekNumber : "—"} of{" "}
        {activeWorkoutPlan.weeks.length}
      </p>

      {!planWeek ? (
        <p className="text-sm text-textSecondary">
          This week is outside the plan range.
        </p>
      ) : sessionEntries.length === 0 ? (
        <p className="text-sm text-textSecondary">
          Rest week — no sessions planned.
        </p>
      ) : (
        <div className="flex flex-col gap-1 mb-4">
          {sessionEntries.map((entry) => {
            const dayLabel = DAY_LABELS[entry.dayOfWeek];
            const isComplete = entry.completed === true;
            const subtitle = isDurationOnlyEntry(entry)
              ? entry.duration_mins != null
                ? `${entry.duration_mins} min`
                : "Session"
              : (() => {
                  const n = (entry.exercises ?? []).filter(
                    (e) => !("kind" in e) || e.kind === "exercise"
                  ).length;
                  return `${n} exercise${n === 1 ? "" : "s"}`;
                })();
            const sIdx = sessionIndexByEntryId.get(entry.id) ?? 0;
            const href = `/workout/${activeWorkoutPlan.id}/${weekIndex}/${entry.weekday}/${sIdx}`;
            const focusKey = `workout-plan:${encodeURIComponent(activeWorkoutPlan.id)}:${weekIndex}:${encodeURIComponent(entry.id)}`;
            return (
              <Link
                key={entry.id}
                href={href}
                data-activity-return={focusKey}
                onNavigate={() => onSessionNavigate(focusKey)}
                className={`flex flex-wrap items-center gap-2.5 py-1.5 rounded-lg -mx-1 px-1 hover:bg-surface transition-colors ${
                  isComplete ? "opacity-60" : ""
                }`}
              >
                {isComplete ? (
                  <CheckCircle2
                    size={15}
                    className="text-success shrink-0"
                  />
                ) : (
                  <Circle
                    size={15}
                    className="text-textSecondary shrink-0"
                  />
                )}
                <span className="text-xs text-textSecondary w-7 shrink-0">
                  {dayLabel}
                </span>
                <span className="text-sm text-textPrimary flex-1 truncate">
                  {(totalOnDayByEntryId.get(entry.id) ?? 1) > 1 && (
                    <span className="text-textSecondary">
                      Session {sIdx + 1}
                      {" · "}
                    </span>
                  )}
                  {entry.label ?? "Workout"}
                </span>
                <span className="text-xs text-textSecondary shrink-0">
                  {subtitle}
                </span>
              </Link>
            );
          })}
        </div>
      )}

      {/* Progress bar */}
      <div className="mt-2">
        <div className="flex justify-between mb-1">
          <span className="text-xs text-textSecondary">Weekly sessions</span>
          <span className="text-xs text-textSecondary tabular-nums">
            {completedCount} / {totalCount} sessions
          </span>
        </div>
        <div className="h-2 bg-surface rounded-full overflow-hidden border border-border">
          <div
            className="h-full bg-purple-500 rounded-full transition-all duration-500"
            style={{ width: `${progressPct * 100}%` }}
          />
        </div>
      </div>
    </Card>
  );
}

// ─── Health Hero Tile ─────────────────────────────────────────────────────────

type HeroMode = "today" | "week";
/** Week-ring number display: period total vs. daily average. */
type RingValueMode = "total" | "avg";

interface HealthHeroTileProps {
  /** Today's healthMetrics doc — fetched independently of the selected week so
   *  "Today" is always the live day, regardless of week navigation. */
  todayMetric: HealthMetric | null;
  /** healthMetrics docs for the selected week's date range. */
  weekMetrics: HealthMetric[];
  ringGoals: HealthGoalDoc[];
  weekStart: Date;
  weekEnd: Date;
  /** Ring / legend-row tap → /health Trends tab scrolled to the metric. */
  onMetricClick: (metric: RingMetric) => void;
}

/** Small segmented Today / Week control for the hero tile. */
function TodayWeekToggle({
  mode,
  onChange,
}: {
  mode: HeroMode;
  onChange: (m: HeroMode) => void;
}) {
  const options: { value: HeroMode; label: string }[] = [
    { value: "today", label: "Today" },
    { value: "week", label: "This Week" },
  ];
  return (
    <div className="inline-flex items-center gap-1 bg-surface rounded-lg p-0.5">
      {options.map((o) => {
        const active = o.value === mode;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className={`text-xs px-3 h-7 rounded-lg font-semibold transition-colors ${
              active
                ? "bg-primary text-white"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Small segmented Total / Daily Avg control for the week ring. */
function TotalAvgToggle({
  mode,
  onChange,
}: {
  mode: RingValueMode;
  onChange: (m: RingValueMode) => void;
}) {
  const options: { value: RingValueMode; label: string }[] = [
    { value: "total", label: "Total" },
    { value: "avg", label: "Daily Avg" },
  ];
  return (
    <div className="inline-flex items-center gap-1 bg-surface rounded-lg p-0.5">
      {options.map((o) => {
        const active = o.value === mode;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className={`text-xs px-3 h-7 rounded-lg font-semibold transition-colors ${
              active
                ? "bg-primary text-white"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Hero activity-rings tile — mirrors the Health page Today hero (full-size
 * ActivityRings + the 5-metric value/goal/% legend) with a Today/Week toggle
 * (default Week).
 *
 * - Today → dailyRingProgress against the live day's value + resolved goal;
 *           no on-pace tick.
 * - Week  → periodRingProgress over the SELECTED week (current week =
 *           week-start→today; past weeks = full week; future weeks = empty);
 *           value = summed actual, goal = summed resolved daily goals, with an
 *           on-pace tick for the CURRENT week only.
 *
 * All value/goal/%/color math comes from the shared ringMath helpers, and the
 * rings + legend render through the shared ActivityRings (showLegend) — the
 * same path the Health page hero uses, so the two surfaces can't diverge.
 */
function HealthHeroTile({
  todayMetric,
  weekMetrics,
  ringGoals,
  weekStart,
  weekEnd,
  onMetricClick,
}: HealthHeroTileProps) {
  const [mode, setMode] = useState<HeroMode>("week");
  // Total ↔ Daily Avg for the WEEK ring only (today is single-day, unaffected).
  const [valueMode, setValueMode] = useState<RingValueMode>("total");

  const todayIso = toIsoDate(new Date());
  const weekStartIso = toIsoDate(weekStart);
  const weekEndIso = toIsoDate(weekEnd);
  const isCurrentWeek = todayIso >= weekStartIso && todayIso <= weekEndIso;
  const isFutureWeek = weekStartIso > todayIso;

  const todayRings: RingDatum[] = useMemo(
    () =>
      RING_METRICS.map((metric) => {
        const goal = resolveGoalForDate(ringGoals, metric, todayIso);
        const value = todayMetric?.[metric] as number | undefined;
        const actual = value != null && value > 0 ? value : 0;
        return {
          metric,
          label: RING_LABELS[metric],
          progress: dailyRingProgress(value, goal),
          color: RING_COLORS[metric],
          valueLabel: `${fmtRingNumber(metric, actual)} / ${fmtRingNumber(metric, goal)}${RING_UNITS[metric]}`,
        };
      }),
    [ringGoals, todayMetric, todayIso]
  );

  const weekRings: RingDatum[] = useMemo(() => {
    const periodEnd = isCurrentWeek ? todayIso : weekEndIso;
    // On-pace tick over the FULL Mon–Sun week — current week only (past weeks
    // are complete and future weeks are empty; both hide the tick anyway).
    const weekOnPace = isCurrentWeek
      ? onPaceFraction(weekStartIso, weekEndIso, todayIso)
      : undefined;
    return RING_METRICS.map((metric) => {
      if (isFutureWeek) {
        return {
          metric,
          label: RING_LABELS[metric],
          progress: 0,
          color: RING_COLORS[metric],
          valueLabel: "—",
        };
      }
      const days = weekMetrics.map((m) => ({
        date: m.date,
        value: (m[metric] as number | undefined) ?? null,
      }));
      const progress = periodRingProgress(
        days,
        ringGoals,
        metric,
        weekStartIso,
        periodEnd
      );
      const actual = days.reduce(
        (s, d) =>
          s +
          (d.value != null && d.value > 0 && d.date <= periodEnd ? d.value : 0),
        0
      );
      const dailyGoals = eachDate(weekStartIso, periodEnd).map((date) =>
        resolveGoalForDate(ringGoals, metric, date)
      );
      const goalTotal = dailyGoals.reduce((s, g) => s + g, 0);
      const valueLabel =
        valueMode === "avg"
          ? (() => {
              const avg = ringDailyAverage({
                periodTotal: actual,
                periodStart: weekStart,
                periodEnd: parseIsoDate(periodEnd),
                dailyGoals,
                today: new Date(),
              });
              return `avg ${fmtRingNumber(metric, avg.avgValue)} / ${fmtRingNumber(metric, avg.avgGoal)}${RING_UNITS[metric]} per day`;
            })()
          : `${fmtRingNumber(metric, actual)} / ${fmtRingNumber(metric, goalTotal)}${RING_UNITS[metric]}`;
      return {
        metric,
        label: RING_LABELS[metric],
        progress,
        color: RING_COLORS[metric],
        valueLabel,
        onPaceFraction: weekOnPace,
      };
    });
  }, [
    weekMetrics,
    ringGoals,
    weekStart,
    weekStartIso,
    weekEndIso,
    todayIso,
    isCurrentWeek,
    isFutureWeek,
    valueMode,
  ]);

  const rings = mode === "today" ? todayRings : weekRings;

  return (
    <Card className="h-full">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-4">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-widest text-textSecondary">Activity Rings</h2>
          <p className="mt-0.5 text-xs text-textSecondary">Apple Health · five rings</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Total ↔ Daily Avg applies to the multi-day week ring only. */}
          {mode === "week" && !isFutureWeek && (
            <TotalAvgToggle mode={valueMode} onChange={setValueMode} />
          )}
          <TodayWeekToggle mode={mode} onChange={setMode} />
        </div>
      </div>
      <div className="flex justify-center">
        <ActivityRings
          rings={rings}
          size={156}
          showLegend
          onRingClick={onMetricClick}
        />
      </div>
    </Card>
  );
}

/** Format a breakdown component's actual/target pair for the explainer. */
function fmtWeekScoreValue(c: WeekScoreComponent): string {
  if (c.target <= 0) {
    if (c.unit === "mi") return `${c.actual.toFixed(1)} mi · no plan`;
    if (c.unit === "sessions") return "no plan";
    return "no baseline";
  }
  if (c.unit === "mi") return `${c.actual.toFixed(1)} / ${c.target.toFixed(1)} mi`;
  if (c.unit === "sessions") return `${c.actual} / ${c.target} sessions`;
  return "Compared with the existing 28-day baseline";
}

/** Loading placeholder for the Week Score card — mirrors the loaded layout
 *  (ring gauge + label + three sub-score bars) so there's no layout shift when
 *  the score resolves. Reuses the page's `bg-surface … animate-pulse` skeleton
 *  pattern. */
function WeekScoreSkeleton() {
  return (
    <Card>
      <div className="flex items-center gap-6" aria-hidden="true">
        {/* Ring gauge placeholder — matches WeekScoreRing's 110px footprint. */}
        <div className="shrink-0 w-[110px] h-[110px] rounded-full bg-surface animate-pulse" />

        {/* Label + bars placeholder. */}
        <div className="flex-1 min-w-0 flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <div className="h-3 w-20 rounded bg-surface animate-pulse" />
            <div className="h-5 w-32 rounded bg-surface animate-pulse" />
            <div className="h-3 w-40 rounded bg-surface animate-pulse" />
          </div>
          <div className="h-px bg-border" />
          <div className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-2.5 rounded-full bg-surface animate-pulse" />
            ))}
          </div>
        </div>
      </div>
      <span className="sr-only">Loading week score…</span>
    </Card>
  );
}

type WeekScoreDisplay =
  | { status: "loading" | "unavailable" | "future" }
  | { status: "ready"; input: WeekScoreInput };

function WeekScoreCard({ score }: { score: WeekScoreDisplay }) {
  const [showBreakdown, setShowBreakdown] = useState(false);

  if (score.status === "loading") return <WeekScoreSkeleton />;

  if (score.status !== "ready" || isWeekEmpty(score.input)) {
    const message = score.status === "future"
      ? "Week Score will be available when this week starts."
      : score.status === "unavailable"
        ? "Week Score is unavailable because some training data could not be loaded."
        : "Check back as your week builds.";
    return (
      <Card>
        <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-textSecondary">Week Score</p>
        <p className="text-sm text-textSecondary">{message}</p>
      </Card>
    );
  }

  const result = computeWeekScore(score.input);
  const breakdown = buildWeekScoreBreakdown(score.input);

  return (
    <Card className="h-full !p-3 sm:!p-4">
      <div className="flex items-center justify-between gap-1">
        <h2 className="font-semibold text-textPrimary">Week Score</h2>
        <button type="button" onClick={() => setShowBreakdown((value) => !value)} aria-expanded={showBreakdown}
          aria-label="How is this calculated?" className="grid size-9 shrink-0 place-items-center rounded-lg text-textSecondary hover:bg-surface">
          <ChevronDown className={showBreakdown ? "size-4 rotate-180" : "size-4"} aria-hidden />
          <span className="sr-only">How is this calculated?</span>
        </button>
      </div>
      <WeekScoreRing result={result} />
      <p className="font-semibold leading-tight text-textPrimary">{result.label}</p>
      <p className="mt-1 text-xs text-textSecondary">{result.basisLine}</p>

      {showBreakdown && (
        <div className="mt-2 flex flex-col gap-2 border-t border-border pt-3">
          <p className="text-xs text-textSecondary">{result.descriptionLine}</p>
          <WeekScoreBar label="Run miles" points={result.runScore} max={40} />
          <WeekScoreBar label="HR effort" points={result.loadScore} max={35} />
          <WeekScoreBar label="Workouts" points={result.workoutScore} max={25} />
          {breakdown.components.map((c) => (
            <div key={c.key} className="flex flex-col gap-0.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-textPrimary font-medium">{c.key === "load" ? "HR effort" : c.label}</span>
                <span className="tabular-nums text-textSecondary">
                  {fmtWeekScoreValue(c)} ·{" "}
                  <span className="text-textPrimary font-semibold">
                    {c.earnedPoints}/{c.maxPoints} pts
                  </span>
                </span>
              </div>
              <span className="text-[11px] text-textSecondary">{c.note}</span>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-2 text-xs border-t border-border pt-2">
            <span className="text-textPrimary font-semibold">Total</span>
            <span className="tabular-nums text-textPrimary font-semibold">
              {breakdown.total}/100 pts
            </span>
          </div>
        </div>
      )}
    </Card>
  );
}

function WeekScoreRing({ result }: { result: WeekScoreResult }) {
  const RADIUS = 52;
  const CIRC = 2 * Math.PI * RADIUS;
  const filled = (result.total / 100) * CIRC;
  return (
    <svg viewBox="0 0 130 130" width="74" height="74" className="my-1 shrink-0 text-primary sm:size-20" aria-label={result.total + " out of 100"}>
      <circle
        cx={65}
        cy={65}
        r={RADIUS}
        fill="none"
        stroke="var(--color-background-secondary)"
        strokeWidth={11}
      />
      <circle
        cx={65}
        cy={65}
        r={RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth={11}
        strokeLinecap="round"
        strokeDasharray={`${filled} ${CIRC}`}
        transform="rotate(-90 65 65)"
      />
      <text
        x={65}
        y={60}
        textAnchor="middle"
        fontSize={26}
        fontWeight={500}
        className="fill-textPrimary"
      >
        {result.total}
      </text>
      <text
        x={65}
        y={76}
        textAnchor="middle"
        fontSize={11}
        className="fill-textSecondary"
      >
        /100
      </text>
    </svg>
  );
}

const WEEK_SCORE_BAR_FILL = "#7F77DD";

function WeekScoreBar({
  label,
  points,
  max,
}: {
  label: string;
  points: number;
  max: number;
}) {
  const pct = max > 0 ? Math.min(100, (points / max) * 100) : 0;
  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-textSecondary shrink-0" style={{ width: 62 }}>
        {label}
      </span>
      <div
        className="flex-1 rounded-full overflow-hidden"
        style={{
          height: 6,
          background: "var(--color-background-secondary)",
        }}
      >
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${pct}%`, background: WEEK_SCORE_BAR_FILL }}
        />
      </div>
      <span
        className="text-right tabular-nums shrink-0"
        style={{ width: 36, fontSize: 11, color: WEEK_SCORE_BAR_FILL }}
      >
        {points}/{max}
      </span>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

type DashboardRunReturn = {
  weekStart: string;
  documentTimeOrigin: number;
  position?: ActivityReturnPosition;
  documentScrollTop?: number;
};

function isPlannedWorkoutReturn(focusKey: string | null) {
  return focusKey?.startsWith("workout-plan:") || focusKey?.startsWith("planned-workout-");
}

function dashboardReturn(): DashboardRunReturn | undefined {
  if (typeof window === "undefined" || window.location.pathname !== "/dashboard") return;
  const saved = window.history.state?.dashboardRunReturn as DashboardRunReturn | undefined;
  if (saved?.documentTimeOrigin === window.performance.timeOrigin) return saved;
}

function initialWeekStart() {
  const explicit = typeof window === "undefined" ? null :
    parseActivityWeek(new URLSearchParams(window.location.search).get("week"));
  return explicit ?? parseActivityWeek(dashboardReturn()?.weekStart) ?? getWeekStart(new Date());
}

export default function DashboardPage() {
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const uid = user?.uid ?? null;

  const [selectedWeekStart, setSelectedWeekStart] = useState(initialWeekStart);
  const selectedWeekEnd = useMemo(() => getWeekEnd(selectedWeekStart), [selectedWeekStart]);
  // Date identities must not make a successful response trigger the same query.
  const weekFromIso = toIsoDate(selectedWeekStart);
  const weekToIso = toIsoDate(selectedWeekEnd);

  function rememberWeekReturn(focusKey?: string) {
    if (window.location.pathname !== "/dashboard") return;
    const position = activityReturnPosition();
    if (typeof focusKey === "string") position.focusKey = focusKey;
    // The workout origin can be in the calendar or the plan card. Either can need the document offset.
    const documentScrollTop = isPlannedWorkoutReturn(position.focusKey)
      ? document.scrollingElement?.scrollTop
      : undefined;
    // The entry belongs to the Dashboard we leave. A reload starts a new document.
    const dashboardRunReturn: DashboardRunReturn = {
      weekStart: weekFromIso,
      documentTimeOrigin: window.performance.timeOrigin,
      position,
      ...(documentScrollTop !== undefined ? { documentScrollTop } : {}),
    };
    window.history.replaceState({ ...window.history.state, dashboardRunReturn }, "");
  }

  function changeSelectedWeek(weekStart: Date) {
    if (weekStart.getTime() !== selectedWeekStart.getTime() && window.history.state?.dashboardRunReturn) {
      const state = { ...window.history.state };
      delete state.dashboardRunReturn;
      window.history.replaceState(state, "");
    }
    if (new URLSearchParams(window.location.search).has("week")) {
      // Keep an explicit week link reproducible when the user steps to another week.
      window.history.replaceState(window.history.state, "", activityWeekHref("/dashboard", weekStart));
    }
    setSelectedWeekStart(weekStart);
  }

  // Shared cross-page data (workouts / plans / overrides / HR anchors) comes
  // from AppDataContext. As of 2026-07-17, workouts are fetched once on mount
  // (not a live listener) and refreshed on tab focus (30s floor) plus the
  // manual refresh button below — a deliberate trade-off since this is
  // historical data, not an in-progress live activity. See AppDataContext.tsx.
  const {
    workouts,
    overrides,
    plans,
    races,
    racesResolution,
    maxHr,
    restingHr,
    workoutsLoading,
    workoutsResolution,
    plansLoading,
    plansResolution,
    overridesLoading,
    overridesResolution,
    settingsLoading,
    settingsResolution,
    patchOverrides,
    refreshWorkouts,
  } = useAppData();

  // AppData stays raw; every Dashboard card + Week Score consumes the canonical
  // override-applied, exclusion-filtered projection. Memoized + placed before
  // any early return (React #310 guard).
  const activeWorkouts = useMemo(
    () => selectEffectiveWorkouts(workouts, overrides),
    [workouts, overrides]
  );

  const [weekMetrics, setWeekMetrics] = useState<HealthMetric[]>([]);
  const [weekHealthResult, setWeekHealthResult] = useState<{ scope: string; status: "ready" | "error" } | null>(null);
  const [todayMetric, setTodayMetric] = useState<HealthMetric | null>(null);
  const [ringGoals, setRingGoals] = useState<HealthGoalDoc[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const router = useRouter();

  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshWorkouts();
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshWorkouts]);

  const loading = workoutsLoading;
  const plansLoaded = !plansLoading && plansResolution === "success";
  const returnTargetsPending = workoutsResolution === "loading" ||
    plansLoading || plansResolution === "loading" ||
    overridesLoading || overridesResolution === "loading";
  const weekHeading = useRef<HTMLHeadingElement>(null);
  const restoredPosition = useRef(false);
  useEffect(() => {
    if (loading || restoredPosition.current) return;
    const saved = dashboardReturn();
    if (saved?.weekStart !== weekFromIso || !saved.position) return;
    const fromPlannedWorkout = isPlannedWorkoutReturn(saved.position.focusKey);
    // Earlier content can still change the document height after workout controls mount.
    if (fromPlannedWorkout && (returnTargetsPending || settingsResolution === "loading" ||
      racesResolution === "loading" || (uid && weekHealthResult?.scope !== weekFromIso))) return;
    const fallback = weekHeading.current;
    restoredPosition.current = restoreActivityPosition(saved.position, {
      waitForFocus: returnTargetsPending,
      fallback,
    });
    if (restoredPosition.current && fromPlannedWorkout) {
      if (fallback && document.activeElement === fallback) {
        // Browser history can reapply its saved document offset after focus restoration.
        window.requestAnimationFrame(() => {
          if (document.activeElement === fallback) fallback.scrollIntoView({ block: "nearest" });
        });
      } else if (document.scrollingElement && typeof saved.documentScrollTop === "number"
        && Number.isFinite(saved.documentScrollTop) && saved.documentScrollTop >= 0) {
        document.scrollingElement.scrollTop = saved.documentScrollTop;
      }
    }
  }, [loading, weekFromIso, returnTargetsPending, plansLoaded, uid, settingsResolution, racesResolution, weekHealthResult]);

  // Active running / workout plan for the selected week's cards — derived from
  // the shared plans list (previously set inside a local fetchPlans effect).
  const activePlan = useMemo<RunningPlan | null>(
    () => selectActiveRunningPlan(plans),
    [plans]
  );
  const activeWorkoutPlan = useMemo<WorkoutPlan | null>(
    () => selectActiveWorkoutPlan(plans),
    [plans]
  );

  const calendarPlans = useMemo(
    () => [...(activePlan ? [activePlan] : []), ...(activeWorkoutPlan ? [activeWorkoutPlan] : [])],
    [activePlan, activeWorkoutPlan],
  );

  // Workout detail modal state — matches the workouts-page pattern so the
  // "This Week's Workouts" tile can pop the same modal on row click.
  const [selectedWorkout, setSelectedWorkout] = useState<HealthWorkout | null>(
    null
  );

  useEffect(() => {
    document.body.style.overflow = selectedWorkout ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [selectedWorkout]);



  // One-time fetch for today's healthMetrics doc — powers the hero tile's
  // "Today" mode independently of week navigation, so toggling to Today always
  // shows the live day even when a past/future week is selected.
  useEffect(() => {
    if (!uid) return;
    const iso = toIsoDate(new Date());
    let cancelled = false;
    fetchHealthMetricsRange(uid, iso, iso)
      .then((m) => {
        if (!cancelled && isSessionCurrent(sessionEpoch)) setTodayMetric(m.find((d) => d.date === iso) ?? null);
      })
      .catch((err) => console.error("[fetchTodayMetric]", err));
    return () => {
      cancelled = true;
    };
  }, [uid, sessionEpoch, isSessionCurrent]);

  // One-time fetch for the effective-dated ring goal versions
  // (users/{uid}/healthGoals) powering the activity rings.
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    fetchRingGoalVersions(uid)
      .then((goals) => {
        if (!cancelled && isSessionCurrent(sessionEpoch)) setRingGoals(goals);
      })
      .catch((err) => console.error("[fetchRingGoalVersions]", err));
    return () => { cancelled = true; };
  }, [uid, sessionEpoch, isSessionCurrent]);

  // Ring tap → Health page Trends tab, scrolled to that metric's section
  // (same ?tab=trends&metric= deep link the Health page rings use).
  const goToHealthTrend = useCallback(
    (metric: RingMetric) => {
      router.push(`/health?tab=trends&metric=${metric}`);
    },
    [router]
  );

  // Fetch healthMetrics for the selected week's date range. Re-runs whenever
  // the user navigates to a different week. One-time getDocs per range —
  // no live snapshot, since this row is summary data.
  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    fetchHealthMetricsRange(uid, weekFromIso, weekToIso)
      .then((m) => {
        if (!cancelled && isSessionCurrent(sessionEpoch)) {
          setWeekMetrics(m);
          setWeekHealthResult({ scope: weekFromIso, status: "ready" });
        }
      })
      .catch((err) => {
        console.error("[fetchHealthMetricsRange]", err);
        if (!cancelled && isSessionCurrent(sessionEpoch)) {
          setWeekMetrics([]);
          setWeekHealthResult({ scope: weekFromIso, status: "error" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [uid, sessionEpoch, isSessionCurrent, weekFromIso, weekToIso]);

  const plannedMiles = useMemo(
    () => plannedRunningWeek(activePlan, selectedWeekStart).miles,
    [activePlan, selectedWeekStart]
  );

  // ── Week Score inputs ────────────────────────────────────────────────────
  // The Week Score is PRO-RATED against the plan scheduled THROUGH TODAY (not
  // the full week), so an on-track mid-week reads as on-track. daysElapsed =
  // Monday→today inclusive (0 future / 7 past), and the run/workout
  // denominators only count entries with weekday <= daysElapsed. The KPI cards
  // above keep showing full-week planned values (plannedMiles / sessions*).

  // daysElapsed for the SELECTED week: anchored on the live "today", so it is
  // 7 for any fully-elapsed past week and 0 for a future week.
  const daysElapsed = useMemo(
    () => daysElapsedInWeek(selectedWeekStart, new Date()),
    [selectedWeekStart]
  );

  // Planned miles SCHEDULED THROUGH TODAY (pro-rated run denominator). Mirrors
  // the full-week `plannedMiles` memo but filters entries to weekday <=
  // daysElapsed (weekday 1=Mon..7=Sun; legacy dayOfWeek = weekday-1).
  const plannedMilesThroughToday = useMemo(() => {
    if (!activePlan) return 0;
    const weekIndex = planWeekIndexFor(activePlan.startDate, selectedWeekStart);
    if (weekIndex < 0 || weekIndex >= activePlan.weeks.length) return 0;
    return activePlan.weeks[weekIndex].entries.reduce((s, e) => {
      const weekday = e.weekday ?? e.dayOfWeek + 1;
      return isScheduledThroughToday(weekday, daysElapsed)
        ? s + e.distanceMiles
        : s;
    }, 0);
  }, [activePlan, selectedWeekStart, daysElapsed]);
  // All six numbers fed into computeWeekScore() live here so the score
  // updates in lockstep with the week-navigator selection. Each value
  // mirrors the formula the corresponding tile below uses, so the score
  // never contradicts the numbers the user sees in the stats cards.

  const actualMiles = useMemo(
    () =>
      sumRunMiles(
        selectWeekRuns(activeWorkouts, selectedWeekStart, selectedWeekEnd)
      ),
    [activeWorkouts, selectedWeekStart, selectedWeekEnd]
  );

  // Sum of in-week per-session loads, matching the filters the Running
  // and Workouts stats cards apply for their "load XXX" totals. Sessions
  // below the min thresholds are excluded so the score doesn't reward
  // warmup/aborted activity.
  const thisWeekTotalLoad = useMemo(() => {
    let total = 0;
    for (const w of activeWorkouts) {
      if (!isInWeek(w, selectedWeekStart, selectedWeekEnd)) continue;
      if (w.isRunLike) {
        if (w.distanceMiles < MIN_RUN_MILES_FOR_AVG) continue;
      } else {
        if (w.durationSeconds < MIN_WORKOUT_SECONDS_FOR_AVG) continue;
      }
      const load = resolveDisplayLoad(w, maxHr, restingHr);
      if (load == null) continue;
      total += load;
    }
    return total;
  }, [activeWorkouts, selectedWeekStart, selectedWeekEnd, maxHr, restingHr]);

  // 28-day rolling baseline ending TODAY — same value the Load Score
  // Training Load card surfaces as "28-Day Avg/Wk". Anchored on today
  // (not selectedWeekStart) by design: this represents the user's typical
  // weekly capacity, which doesn't shift when they navigate to a past
  // week.
  const avgWeeklyLoad = useMemo(() => {
    const dailyMap = buildDailyLoadMap(activeWorkouts, maxHr, restingHr);
    const total28 = rollingLoad(dailyMap, new Date(), 28);
    return total28 / 4;
  }, [activeWorkouts, maxHr, restingHr]);

  // Workout-plan session counts for the selected week — mirrors the
  // derivation inside WorkoutPlanProgressCard.
  const { sessionsCompleted, sessionsPlanned } = useMemo(
    () => workoutPlanSessions(activeWorkoutPlan, selectedWeekStart),
    [activeWorkoutPlan, selectedWeekStart]
  );

  // Workout sessions SCHEDULED THROUGH TODAY (pro-rated workout denominator),
  // plus the completed count among them. Same week-index derivation as the
  // full-week memo above, filtered to weekday <= daysElapsed.
  const {
    sessionsCompletedThroughToday,
    sessionsPlannedThroughToday,
  } = useMemo(() => {
    if (!activeWorkoutPlan) {
      return {
        sessionsCompletedThroughToday: 0,
        sessionsPlannedThroughToday: 0,
      };
    }
    const weekIndex = planWeekIndexFor(
      activeWorkoutPlan.startDate,
      selectedWeekStart
    );
    if (weekIndex < 0 || weekIndex >= activeWorkoutPlan.weeks.length) {
      return {
        sessionsCompletedThroughToday: 0,
        sessionsPlannedThroughToday: 0,
      };
    }
    const scheduled = activeWorkoutPlan.weeks[weekIndex].entries
      .filter((e): e is PlannedWorkoutEntry => e.type === "workout")
      .filter((e) =>
        isScheduledThroughToday(e.weekday ?? e.dayOfWeek + 1, daysElapsed)
      );
    return {
      sessionsCompletedThroughToday: scheduled.filter(
        (e) => e.completed === true
      ).length,
      sessionsPlannedThroughToday: scheduled.length,
    };
  }, [activeWorkoutPlan, selectedWeekStart, daysElapsed]);

  const weekScoreInput: WeekScoreInput = {
    actualMiles,
    plannedMiles: plannedMilesThroughToday,
    thisWeekTotalLoad,
    avgWeeklyLoad,
    sessionsCompleted: sessionsCompletedThroughToday,
    sessionsPlanned: sessionsPlannedThroughToday,
    daysElapsed,
  };

  const scoreSources = [workoutsResolution, plansResolution, overridesResolution, settingsResolution];
  let weekScore: WeekScoreDisplay = { status: "loading" };
  if (daysElapsed === 0) {
    weekScore = { status: "future" };
  } else if (scoreSources.includes("error")) {
    weekScore = { status: "unavailable" };
  } else if (!workoutsLoading && !plansLoading && !overridesLoading && !settingsLoading &&
    scoreSources.every((source) => source === "success")) {
    weekScore = { status: "ready", input: weekScoreInput };
  }

  // ─── KPI data ────────────────────────────────────────────────────────────────

  if (loading) {
    return <DashboardSkeleton />;
  }

  // Calculate dynamic page title based on selected week
  let pageTitle = "This Week";
  const msPerWeek = 7 * 24 * 60 * 60 * 1000;
  const currentWeekStart = getWeekStart(new Date());
  // Use Math.round to safely calculate week difference despite DST shifts
  const weekDiff = Math.round((selectedWeekStart.getTime() - currentWeekStart.getTime()) / msPerWeek);
  
  if (weekDiff === 0) {
    pageTitle = "This Week";
  } else if (weekDiff === -1) {
    pageTitle = "Last Week";
  } else if (weekDiff === 1) {
    pageTitle = "Next Week";
  } else {
    const endOfWeek = getWeekEnd(selectedWeekStart);
    const formatStr = (d: Date) => `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
    pageTitle = `${formatStr(selectedWeekStart)} - ${formatStr(endOfWeek)}`;
  }

  const today = toIsoDate(new Date());
  const goalRace = racesResolution === "success" ? races?.filter((race) => race.isActive &&
    reportingDateCount({ start: today, end: race.raceDate }) !== null)
    .sort((left, right) => left.raceDate.localeCompare(right.raceDate))[0] : undefined;
  const planWeek = activePlan?.weeks[planWeekIndexFor(activePlan.startDate, selectedWeekStart)];
  const activityReady = weekFromIso <= today && workoutsResolution !== "error"
    && !returnTargetsPending && overridesResolution !== "error";
  const recovery = (
    <WeekRecovery records={weekMetrics} from={weekFromIso} through={today < weekToIso ? today : weekToIso}
      future={weekFromIso > today} status={weekHealthResult?.scope === weekFromIso ? weekHealthResult.status : "loading"} />
  );

  return (
    <div className="flex min-w-0 flex-col gap-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 ref={weekHeading} tabIndex={-1} aria-describedby="dashboard-week" className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Weekly Dashboard</h1>
      <div className="max-w-full rounded-xl border border-border bg-card px-2">
        <span id="dashboard-week" className="sr-only">{pageTitle}</span>
        <WeekNavigator weekStart={selectedWeekStart} onChange={changeSelectedWeek} disableFuture={false} showTodayReset />
      </div>
        <div className="flex flex-wrap items-center gap-1">
          <AddActivityButton defaultKind="outdoor_run" />
          <button onClick={handleManualRefresh} disabled={isRefreshing} aria-label="Refresh workouts" title="Refresh workouts"
            className="min-h-11 min-w-11 rounded-xl p-2 text-textSecondary hover:bg-card disabled:opacity-50">
            <RefreshCw className={isRefreshing ? "mx-auto h-4 w-4 animate-spin" : "mx-auto h-4 w-4"} />
          </button>
        </div>
      </div>


      <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-stretch gap-2.5 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
        <section aria-label="Week Score" aria-live="polite">
          <WeekScoreCard score={weekScore} />
        </section>
        <GoalRace race={goalRace} today={today} pending={racesResolution === "loading"} />
        <WeeklyTarget title="Run distance" value={activityReady ? actualMiles : null} target={plannedMiles} unit="mi"
          footnote={activePlan ? activePlan.name + (planWeek ? " · Week " + planWeek.weekNumber : "") : undefined} />
        <WeeklyTarget title="Workouts" value={activityReady && plansLoaded ? sessionsCompleted : null} target={sessionsPlanned} unit="planned" purple />
      </div>

      <WeekCalendar
        plans={calendarPlans}
        actualRuns={activeWorkouts}
        overrides={overrides}
        includeActualOnly
        onActualWorkoutClick={setSelectedWorkout}
        onRunDetailNavigate={rememberWeekReturn}
        onSessionNavigate={rememberWeekReturn}
        weekStart={selectedWeekStart}
        renderWeekActions={(events, onOpen) => plansLoaded ? (
          <WeekPlanActions events={events} plans={calendarPlans} week={selectedWeekStart}
            today={today} onOpen={onOpen} recovery={recovery} />
        ) : recovery}
      />

      <Card>
        <CardTitle>Activity load</CardTitle>
        <p className="text-sm text-textSecondary">Garmin Exercise Load is unavailable in this view.</p>
      </Card>
      {activityReady && (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <RunningStatsCard workouts={activeWorkouts} weekStart={selectedWeekStart} weekEnd={selectedWeekEnd} />
          <WorkoutsStatsCard workouts={activeWorkouts} weekStart={selectedWeekStart} weekEnd={selectedWeekEnd} />
        </div>
      )}

      <div className="grid min-w-0 grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
        <PlanProgressCard activePlan={activePlan} workouts={activeWorkouts} overrides={overrides}
          weekStart={selectedWeekStart} weekEnd={selectedWeekEnd} onRunDetailNavigate={rememberWeekReturn} />
        <ThisWeekRunsCard workouts={activeWorkouts} weekStart={selectedWeekStart}
          onRunDetailNavigate={rememberWeekReturn} />
        <WorkoutPlanProgressCard activeWorkoutPlan={activeWorkoutPlan} weekStart={selectedWeekStart}
          onSessionNavigate={rememberWeekReturn} />
        <WorkoutSummaryCard workouts={activeWorkouts} weekStart={selectedWeekStart} weekEnd={selectedWeekEnd}
          onSelect={setSelectedWorkout} onListNavigate={() => rememberWeekReturn("week-workouts")} />
      </div>

      <HealthHeroTile todayMetric={todayMetric} weekMetrics={weekMetrics} ringGoals={ringGoals}
        weekStart={selectedWeekStart} weekEnd={selectedWeekEnd} onMetricClick={goToHealthTrend} />

      {selectedWorkout && uid && (
        <WorkoutDetailModal
          workout={selectedWorkout}
          override={overrides[selectedWorkout.workoutId] ?? null}
          userId={uid}
          maxHr={maxHr}
          restingHr={restingHr}
          onClose={() => setSelectedWorkout(null)}
          onExcludeChange={(workoutId, persisted) => {
            patchOverrides((previous) => withPersistedOverride(previous, workoutId, persisted));
          }}
        />
      )}
    </div>
  );
}
