"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense } from "react";
import {
  Dumbbell,
  Wind,
  Flower2,
  Bike,
  Zap,
  Activity,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  type LucideProps,
} from "lucide-react";

import { useSearchParams } from "next/navigation";
import { EmptyState } from "@/components/ui/EmptyState";
import { WorkoutsSkeleton } from "./WorkoutsSkeleton";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { useEnrichTrainingLoads } from "@/hooks/useEnrichTrainingLoads";
import { withPersistedOverride } from "@/types/workoutOverride";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { applyOverride } from "@/types/workoutOverride";
import { excludeWorkout } from "@/services/workoutOverrides";
import { detectDuplicatePairs, type DuplicatePair } from "@/utils/duplicateDetection";
import {
  fetchDismissedDuplicates,
  dismissDuplicate,
  dismissedPairKey,
} from "@/services/dismissedDuplicates";
import { formatDuration } from "@/utils/pace";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { weekStart, weekEnd } from "@/utils/dates";
import { selectWeekNonRuns } from "@/utils/weekActivitySummary";
import { parseActivityWeek } from "@/utils/reporting/activityWeek";
import { ActivityWeekScope } from "@/components/ui/redesign/weekly/ActivityWeekScope";
import { weeklyAvgDenominator } from "@/utils/weeklyAvgDenominator";
import { useCurrentLocalYear, useRollingSelectedYear } from "@/hooks/useCurrentLocalYear";
import { type HealthWorkout } from "@/types/healthWorkout";
import { WorkoutDetailModal } from "@/components/WorkoutDetailModal";
import { AddActivityButton } from "@/components/manualActivity/AddActivityButton";
import { ManualSourceBadge } from "@/components/manualActivity/ManualSourceBadge";
import { MiniCalendar, toLocalIsoDateForCalendar } from "@/components/MiniCalendar";
import { ExportModal } from "@/components/ExportModal";
import { TrainingLoadBadge } from "@/components/ui/TrainingLoadBadge";
import {
  resolveDisplayLoad,
  MIN_RUN_MILES_FOR_AVG,
  MIN_WORKOUT_SECONDS_FOR_AVG,
  getActivityContext,
  isHiitLikeActivity,
  isMindfulActivity,
} from "@/utils/trainingLoad";

// ─── Constants ────────────────────────────────────────────────────────────────

type TabKey =
  | "all"
  | "workout"
  | "strength"
  | "pilates"
  | "yoga"
  | "excluded";

const TABS: { key: TabKey; label: string }[] = [
  { key: "all",      label: "All"      },
  { key: "workout",  label: "Workout"  },
  { key: "strength", label: "Strength" },
  { key: "pilates",  label: "Pilates"  },
  { key: "yoga",     label: "Yoga"     },
  { key: "excluded", label: "Excluded" },
];

// ─── Classifiers ──────────────────────────────────────────────────────────────

/** Whether `w` belongs in the given category tab. The "all" and "excluded"
 *  tabs short-circuit at the page level — they pick a different SOURCE list
 *  (active vs. excluded workouts) and don't filter by category here. */
function matchesCategoryTab(tab: TabKey, w: HealthWorkout): boolean {
  const at = w.activityType ?? "";
  const atLower = at.toLowerCase();
  switch (tab) {
    case "all":
      return true;
    case "workout":
      return isHiitLikeActivity(at);
    case "strength":
      // Genuine strength/lifting — uses the same low-intensity context as
      // mindful work, but isn't classified as mindful. Yoga/pilates/barre
      // are excluded here and live in their own tabs.
      return (
        getActivityContext(at) === "strength" && !isMindfulActivity(at)
      );
    case "pilates":
      return atLower.includes("pilates");
    case "yoga":
      return atLower.includes("yoga");
    case "excluded":
      // Source list swap happens at the page level; once we're here every
      // excluded workout is in scope.
      return true;
  }
}

type IconComponent = React.ComponentType<LucideProps>;

function getIcon(w: HealthWorkout): IconComponent {
  const dt = w.displayType.toLowerCase();
  switch (w.activityType) {
    case "traditional_strength_training":
    case "functional_strength_training":
      return Dumbbell;
    case "high_intensity_interval_training":
    case "cross_training":
      return Zap;
    case "yoga":
      return Wind;
    case "pilates":
      return Flower2;
    case "cycling":
      return Bike;
    default:
      if (dt.includes("yoga"))    return Wind;
      if (dt.includes("pilates")) return Flower2;
      return Activity;
  }
}

// TODO: review for dark mode — category pills use per-activity brand hues
// (Strength=blue, HIIT=orange, Yoga=purple, etc.) rather than theme tokens,
// so they stay identifiable but lack proper dark-mode contrast.
function getTypeBadge(w: HealthWorkout): { label: string; cls: string } {
  const dt = w.displayType.toLowerCase();
  switch (w.activityType) {
    case "traditional_strength_training":
    case "functional_strength_training":
      return { label: "Strength",    cls: "bg-blue-100 text-blue-700" };
    case "high_intensity_interval_training":
      return { label: "HIIT",        cls: "bg-orange-100 text-orange-700" };
    case "cross_training":
      return { label: "Cross Train", cls: "bg-indigo-100 text-indigo-700" };
    case "yoga":
      return { label: "Yoga",        cls: "bg-purple-100 text-purple-700" };
    case "pilates":
      return { label: "Pilates",     cls: "bg-pink-100 text-pink-700" };
    case "cycling":
      return { label: "Ride",        cls: "bg-green-100 text-green-700" };
    case "mixed_cardio":
      return { label: "Cardio",      cls: "bg-teal-100 text-teal-700" };
    default:
      if (dt.includes("yoga"))    return { label: "Yoga",    cls: "bg-purple-100 text-purple-700" };
      if (dt.includes("pilates")) return { label: "Pilates", cls: "bg-pink-100 text-pink-700" };
      return { label: w.displayType || "Workout", cls: "bg-gray-100 text-gray-700" };
  }
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

const DAY_ABBREVS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

function getLocalDate(w: HealthWorkout): Date {
  return w.startDate;
}

function weekKey(date: Date): string {
  const d = weekStart(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// ─── Year Summary Stats ───────────────────────────────────────────────────────

/** Tile shape matches the runs page summary tile exactly — label / value /
 *  optional subtext, same fonts and spacing. */
function SummaryTile({
  label,
  value,
  subtext,
}: {
  label: string;
  value: string;
  subtext?: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-textSecondary">{label}</span>
      <span className="text-base font-bold text-textPrimary tabular-nums leading-tight">
        {value}
      </span>
      {subtext && (
        <span className="text-[10px] text-textSecondary leading-tight">
          {subtext}
        </span>
      )}
    </div>
  );
}

function YearSummary({
  workouts,
  year,
  summaryTitle,
  singleWeek,
  maxHr,
  restingHr,
}: {
  workouts: HealthWorkout[];
  year: number;
  /** Title rendered at the top of the card — matches the runs page's
   *  "<Year> Summary" label so the sidebar cards read consistently. */
  summaryTitle: string;
  singleWeek: boolean;
  maxHr: number;
  restingHr: number;
}) {
  // Monday-anchored weeks touched (shared with the Runs page).
  const elapsed = singleWeek ? 1 : weeklyAvgDenominator(year, null, new Date());
  const count = workouts.length;

  const avgDurationSec =
    count > 0
      ? workouts.reduce((s, w) => s + w.durationSeconds, 0) / count
      : 0;

  const calorieWorkouts = workouts.filter((w) => w.calories > 0);
  const avgCalories =
    calorieWorkouts.length > 0
      ? Math.round(
          calorieWorkouts.reduce((s, w) => s + w.calories, 0) /
            calorieWorkouts.length
        )
      : null;

  // Exclude short/aborted activities from the per-session avg so warmups
  // and restarts don't drag the mean down. Per-workout badges still render
  // for these in the list.
  const loadScores = workouts
    .filter((w) =>
      w.isRunLike
        ? w.distanceMiles >= MIN_RUN_MILES_FOR_AVG
        : w.durationSeconds >= MIN_WORKOUT_SECONDS_FOR_AVG
    )
    .map((w) => resolveDisplayLoad(w, maxHr, restingHr))
    .filter((s): s is number => s !== null);
  const avgLoadPerSession =
    loadScores.length > 0
      ? Math.round(loadScores.reduce((s, v) => s + v, 0) / loadScores.length)
      : null;

  // Weekly avg total load — sum of ALL non-null per-session loads across the
  // displayed workouts, divided by elapsed weeks in the selected year. We
  // include shorter sessions in the SUM because they're part of the week's
  // total training stress even if they're excluded from the per-session
  // mean above. Denominator is calendar-weeks-elapsed (year-only — this
  // page has no month filter), matching the runs-page convention.
  const totalLoad = workouts
    .map((w) => resolveDisplayLoad(w, maxHr, restingHr))
    .filter((s): s is number => s !== null)
    .reduce((a, b) => a + b, 0);
  const avgWeeklyLoad =
    totalLoad > 0 && elapsed > 0 ? Math.round(totalLoad / elapsed) : null;

  const avgLoadPerSessionStr =
    avgLoadPerSession != null ? String(avgLoadPerSession) : "—";
  const avgWeeklyLoadStr =
    avgWeeklyLoad != null ? String(avgWeeklyLoad) : "—";
  const avgLoadValue = `${avgLoadPerSessionStr} / ${avgWeeklyLoadStr}`;

  const tiles: { label: string; value: string; subtext?: string }[] = [
    { label: "Total Workouts", value: String(count) },
    {
      label: "Avg Duration",
      value:
        avgDurationSec > 0
          ? formatDuration(Math.round(avgDurationSec))
          : "—",
    },
    {
      label: "Avg Calories",
      value:
        avgCalories !== null ? `${avgCalories.toLocaleString()} kcal` : "—",
    },
    {
      label: "Avg Training Load",
      value: avgLoadValue,
      subtext: "per session / weekly avg",
    },
  ];

  return (
    <div className="bg-card rounded-2xl border border-border p-4 flex flex-col gap-4">
      <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary">
        {summaryTitle}
      </p>
      {workouts.length === 0 ? (
        <p className="text-xs text-textSecondary">No workouts in this view.</p>
      ) : (
        // Sidebar is 256px wide on lg, so the four tiles stay in a 2×2
        // grid — lg:grid-cols-4 was a holdover from the old full-width
        // layout and would overflow the new sidebar slot.
        <div className="grid grid-cols-2 gap-3">
          {tiles.map(({ label, value, subtext }) => (
            <SummaryTile
              key={label}
              label={label}
              value={value}
              subtext={subtext}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Tab Strip ────────────────────────────────────────────────────────────────

function TabStrip({
  active,
  onChange,
}: {
  active: TabKey;
  onChange: (t: TabKey) => void;
}) {
  // Pill styling matches the runs page FilterPills so the sidebar filter
  // controls read consistently across the two pages.
  return (
    <div className="flex gap-1.5 flex-wrap">
      {TABS.map(({ key, label }) => {
        const isActive = key === active;
        return (
          <button
            key={key}
            onClick={() => onChange(key)}
            className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
              isActive
                ? "bg-primary text-white border-primary"
                : "bg-surface text-textSecondary border-border hover:text-textPrimary"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

// ─── Year Navigator ───────────────────────────────────────────────────────────

function YearNavigator({
  years,
  selected,
  onChange,
}: {
  years: number[];
  selected: number;
  onChange: (y: number) => void;
}) {
  const idx = years.indexOf(selected);
  // `years` is sorted DESC (newest at index 0), so older = higher index.
  // ← goes older (idx + 1), → goes newer (idx - 1) — matches the standard
  // timeline convention where left is earlier in time.
  return (
    <div className="flex items-center gap-1">
      <button
        onClick={() => { if (idx < years.length - 1) onChange(years[idx + 1]); }}
        disabled={idx >= years.length - 1}
        className="p-1.5 rounded-lg hover:bg-surface text-textSecondary disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        aria-label="Previous year"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      <span className="text-sm font-bold text-textPrimary w-12 text-center">
        {selected}
      </span>
      <button
        onClick={() => { if (idx > 0) onChange(years[idx - 1]); }}
        disabled={idx <= 0}
        className="p-1.5 rounded-lg hover:bg-surface text-textSecondary disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        aria-label="Next year"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
}

// ─── Workout Row ──────────────────────────────────────────────────────────────

function WorkoutRow({
  workout,
  maxHr,
  restingHr,
  onClick,
}: {
  workout: HealthWorkout;
  maxHr: number;
  restingHr: number;
  onClick: () => void;
}) {
  const localDate = getLocalDate(workout);
  const dayAbbrev = DAY_ABBREVS[(localDate.getDay() + 6) % 7];
  const dayNum = localDate.getDate();

  const Icon = getIcon(workout);
  const badge = getTypeBadge(workout);

  return (
    <div onClick={(event) => {
      event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
      onClick();
    }} className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-3 py-3 text-left transition-colors hover:bg-surface @min-[38rem]:flex @min-[38rem]:gap-3 @min-[38rem]:px-4">
      {/* Col 1: Date */}
      <div className="col-start-1 row-start-1 row-span-2 flex w-8 shrink-0 select-none flex-col items-center @min-[38rem]:w-11">
        <span className="text-xs text-textSecondary leading-none">{dayAbbrev}</span>
        <span className="text-sm font-semibold leading-tight">{dayNum}</span>
      </div>

      {/* Col 2: Icon + Name */}
      <div className="col-start-2 row-start-1 flex min-w-0 flex-1 items-center gap-2">
        <Icon size={16} className="text-textSecondary shrink-0" />
        <button type="button" data-activity-return={`workout:${workout.workoutId}`}
          onClick={(event) => {
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            onClick();
          }}
          className="min-w-0 truncate rounded text-left text-sm font-medium hover:underline focus-visible:outline-2">
          {resolveActivityTitle({
            customTitle: workout.customTitle,
            activityType: workout.displayType,
            rawActivityType: workout.activityType,
            distanceMiles: workout.distanceMiles,
          })}
        </button>
      </div>

      {/* Col 3: Type Badge */}
      <div className="col-start-2 row-start-2 flex min-w-0 shrink-0 flex-wrap items-center gap-1 @min-[38rem]:flex-col @min-[38rem]:items-end @min-[38rem]:gap-0.5">
        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${badge.cls}`}>
          {badge.label}
        </span>
        <ManualSourceBadge workout={workout} />
      </div>

      {/* Col 4: Duration */}
      <div className="col-start-3 row-start-1 shrink-0 text-right text-sm font-semibold tabular-nums @min-[38rem]:w-16">
        {formatDuration(workout.durationSeconds)}
      </div>

      {/* Col 5: Calories — hidden on mobile */}
      <div className="hidden @min-[38rem]:block w-20 shrink-0 text-sm text-textSecondary tabular-nums text-right">
        {workout.calories > 0
          ? `${Math.round(workout.calories).toLocaleString()} kcal`
          : "—"}
      </div>

      {/* Col 6: Heart Rate — hidden on mobile */}
      <div className="hidden @min-[38rem]:block w-20 shrink-0 text-sm text-textSecondary tabular-nums text-right">
        {workout.avgHeartRate ? `${Math.round(workout.avgHeartRate)} bpm` : "—"}
      </div>

      {/* Col 7: Training Load — only when both inputs are present */}
      <div className="col-start-3 row-start-2 shrink-0 justify-self-end" onClick={(e) => e.stopPropagation()}>
        {workout.avgHeartRate && workout.durationSeconds > 0 ? (
          <TrainingLoadBadge
            score={resolveDisplayLoad(workout, maxHr, restingHr)}
            avgHeartRate={workout.avgHeartRate}
            activityType={workout.activityType}
            maxHr={maxHr}
            restingHr={restingHr}
            durationSeconds={workout.durationSeconds}
            trainingLoadMethod={workout.trainingLoadMethod}
          />
        ) : (
          <span className="text-xs text-textSecondary w-12 inline-block text-right">—</span>
        )}
      </div>
    </div>
  );
}

// ─── Week Group ───────────────────────────────────────────────────────────────

function WorkoutWeekGroup({
  wKey,
  workouts,
  maxHr,
  restingHr,
  onSelect,
  innerRef,
}: {
  wKey: string;
  workouts: HealthWorkout[];
  maxHr: number;
  restingHr: number;
  onSelect: (w: HealthWorkout) => void;
  /** Ref the parent uses to scrollIntoView when a calendar day is clicked. */
  innerRef?: (el: HTMLDivElement | null) => void;
}) {
  const wStart = new Date(wKey + "T00:00:00");
  const weekLabel = wStart.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const totalSecs = workouts.reduce((s, w) => s + w.durationSeconds, 0);

  // Per-week summary additions — match the runs page header pattern: avg HR
  // across sessions with a valid HR, total load (sum of computeTrainingLoad
  // scores, nulls dropped). Each segment is skipped if no qualifying
  // sessions contributed to it.
  const hrVals = workouts
    .map((w) => w.avgHeartRate)
    .filter((v): v is number => typeof v === "number" && v > 0 && isFinite(v));
  const avgHR =
    hrVals.length > 0 ? hrVals.reduce((a, b) => a + b, 0) / hrVals.length : null;

  const loadScores = workouts
    .map((w) => resolveDisplayLoad(w, maxHr, restingHr))
    .filter((s): s is number => s != null);
  const totalLoad =
    loadScores.length > 0 ? loadScores.reduce((a, b) => a + b, 0) : null;

  const summaryParts = [
    `${workouts.length} ${workouts.length === 1 ? "workout" : "workouts"}`,
    formatDuration(totalSecs),
  ];
  if (avgHR != null) summaryParts.push(`avg ${Math.round(avgHR)}bpm`);
  if (totalLoad != null) summaryParts.push(`load ${Math.round(totalLoad)}`);

  return (
    <div ref={innerRef} className="mb-6">
      <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-1 border-b border-border pb-1.5 mb-2">
        <span className="text-sm font-semibold text-textSecondary">
          Week of {weekLabel}
        </span>
        <span className="text-xs text-textSecondary tabular-nums">
          {summaryParts.join(" · ")}
        </span>
      </div>
      {workouts.map((w) => (
        <WorkoutRow
          key={w.workoutId}
          workout={w}
          maxHr={maxHr}
          restingHr={restingHr}
          onClick={() => onSelect(w)}
        />
      ))}
    </div>
  );
}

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
  const [excluding, setExcluding] = useState(false);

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
        <div className="flex items-center gap-2 mt-3">
          <button
            onClick={async () => {
              setExcluding(true);
              await onExclude();
              setExcluding(false);
            }}
            disabled={excluding}
            className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 transition-colors"
          >
            {excluding ? "Excluding..." : `Exclude ${pair.otfDisplayType}`}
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

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function WorkoutsPage() {
  return <Suspense fallback={<WorkoutsSkeleton />}><Workouts /></Suspense>;
}

function Workouts() {
  const weekParam = useSearchParams()?.get("week") ?? null;
  const requestedWeek = useMemo(() => parseActivityWeek(weekParam), [weekParam]);
  const { user } = useAuth();
  const uid = user?.uid ?? null;

  // Shared workouts array from AppDataContext (one-time fetch + focus
  // refresh). isRunLike===false filtering used to happen server-side (a
  // dedicated onSnapshot query); it's now a client-side derivation.
  const {
    workouts: contextWorkouts,
    workoutsLoading,
    overrides,
    overridesLoading,
    patchOverrides,
    patchTrainingLoad,
    refreshWorkouts,
    userSettings,
    maxHr,
    restingHr,
    settingsLoading,
    settingsResolution,
  } = useAppData();
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedWorkout, setSelectedWorkout] = useState<HealthWorkout | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("all");
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [dismissedPairKeys, setDismissedPairKeys] = useState<Set<string>>(
    new Set()
  );
  // Ref so the dismiss handler always reads the latest dismissed set.
  const dismissedRef = useRef<Set<string>>(new Set());

  const nonRunWorkouts = useMemo(
    () => contextWorkouts.filter((w) => !w.isRunLike),
    [contextWorkouts]
  );
  const allWorkouts = useMemo(
    () => selectEffectiveWorkouts(nonRunWorkouts, overrides),
    [nonRunWorkouts, overrides]
  );
  const excludedWorkouts = useMemo(
    () =>
      nonRunWorkouts
        .filter((w) => overrides[w.workoutId]?.isExcluded === true)
        .map((w) => applyOverride(w, overrides[w.workoutId] ?? null)),
    [nonRunWorkouts, overrides]
  );

  const duplicatePairs = useMemo(
    () => detectDuplicatePairs(allWorkouts),
    [allWorkouts]
  );
  const suggestionPairs = useMemo(
    () =>
      duplicatePairs.filter(
        (pair) =>
          !overrides[pair.otfWorkoutId]?.isExcluded &&
          !dismissedPairKeys.has(
            dismissedPairKey(pair.otfWorkoutId, pair.manualWorkoutId)
          )
      ),
    [duplicatePairs, overrides, dismissedPairKeys]
  );

  useEffect(() => {
    document.body.style.overflow = selectedWorkout ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [selectedWorkout]);

  // Device-local year that follows the calendar (see useRollingSelectedYear).
  const currentYear = useCurrentLocalYear();
  const [selectedYear, setSelectedYear] = useRollingSelectedYear(currentYear);

  // Fetch dismissed pairs. Overrides now come from the shared AppDataContext
  // (see useAppData() above) instead of a page-local fetch, so excluding a
  // workout here is visible to every other consumer (Dashboard, Runs) via
  // patchOverrides — no separate override state to keep in sync. allWorkouts/
  // excludedWorkouts derive from the shared contextWorkouts array above, so no
  // listener is needed here — once dismissed pairs resolve, the useMemo split
  // above picks them up.
  useEffect(() => {
    if (!uid) return;
    setLoading(true);
    let cancelled = false;

    fetchDismissedDuplicates(uid)
      .then((fetchedDismissed) => {
        if (cancelled) return;
        dismissedRef.current = fetchedDismissed;
        setDismissedPairKeys(fetchedDismissed);
        setLoading(false);
      })
      .catch((err) => {
        console.error("[Workouts] init fetch failed:", err);
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [uid]);

  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshWorkouts();
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshWorkouts]);

  // Auto-store Training Load V2 for the non-run workouts this page loads (the
  // Runs page covers runs). Stores a missing load / upgrades an avg-HR value once
  // a stream arrives. Runs after paint; successful writes patch shared AppData.
  // Persistence uses source fields, even when overrides change the display.
  // Successful absence intentionally selects defaults; loading/error cannot.
  useEnrichTrainingLoads(
    uid,
    nonRunWorkouts,
    settingsResolution === "success" ? userSettings : undefined,
    patchTrainingLoad,
    "/workouts"
  );

  const availableYears = useMemo(() => {
    const years = Array.from(
      new Set(allWorkouts.map((w) => getLocalDate(w).getFullYear()))
    ).sort((a, b) => b - a);
    if (!years.includes(currentYear)) years.unshift(currentYear);
    return years;
  }, [allWorkouts, currentYear]);

  // When the Excluded tab is active we swap the SOURCE list from
  // allWorkouts (active only) to excludedWorkouts. The year filter and
  // category-tab filter still apply on top of whichever source is chosen.
  const sourceWorkouts =
    activeTab === "excluded" ? excludedWorkouts : allWorkouts;

  const yearWorkouts = useMemo(
    () => requestedWeek
      ? selectWeekNonRuns(sourceWorkouts, requestedWeek, weekEnd(requestedWeek))
      : sourceWorkouts.filter((w) => getLocalDate(w).getFullYear() === selectedYear),
    [sourceWorkouts, selectedYear, requestedWeek]
  );

  const filteredWorkouts = useMemo(
    () => yearWorkouts.filter((w) => matchesCategoryTab(activeTab, w)),
    [yearWorkouts, activeTab]
  );

  const groupedWeeks = useMemo(() => {
    const map: Record<string, HealthWorkout[]> = {};
    for (const w of filteredWorkouts) {
      const k = weekKey(getLocalDate(w));
      if (!map[k]) map[k] = [];
      map[k].push(w);
    }
    for (const k of Object.keys(map)) {
      map[k].sort(
        (a, b) => getLocalDate(b).getTime() - getLocalDate(a).getTime()
      );
    }
    return Object.entries(map).sort(([a], [b]) => b.localeCompare(a));
  }, [filteredWorkouts]);

  // Per-day session count for the shared MiniCalendar. Reflects the active
  // filter (year + category tab) so the calendar tracks the list below.
  // Count-per-day is the cleanest visual parallel to the runs page's
  // "miles-per-day" — see Step 0 notes.
  const workoutsByDate = useMemo(() => {
    const map: Record<string, number> = {};
    for (const w of filteredWorkouts) {
      const key = toLocalIsoDateForCalendar(getLocalDate(w));
      map[key] = (map[key] ?? 0) + 1;
    }
    return map;
  }, [filteredWorkouts]);

  // Refs the calendar uses to scroll the matching WorkoutWeekGroup into
  // view when a day pill is clicked — same UX as the runs page.
  const weekRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollToWeek = useCallback((wk: string) => {
    weekRefs.current[wk]?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, []);

  if (loading || workoutsLoading || overridesLoading || settingsLoading) {
    return <WorkoutsSkeleton />;
  }

  const activeTabLabel = TABS.find((t) => t.key === activeTab)?.label ?? "All";

  return (
    <div className="flex flex-col lg:flex-row gap-6 p-4 lg:p-6 min-h-full">
      {/* ── Left Sidebar ────────────────────────────────────── */}
      <aside className="w-full lg:w-64 shrink-0 flex flex-col gap-5">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold text-textPrimary">Workouts</h1>
          <div className="flex items-center gap-1">
            <AddActivityButton
              defaultKind="other"
              onCreated={(workout) => {
                // Reveal a backdated entry. A run saved from here lives on Runs.
                if (!workout.isRunLike) {
                  setSelectedYear(getLocalDate(workout).getFullYear());
                  setActiveTab("all");
                }
              }}
            />
            <button
              onClick={handleManualRefresh}
              disabled={isRefreshing}
              className="p-2 rounded-xl hover:bg-surface text-textSecondary
                         transition-colors disabled:opacity-50"
              title="Refresh workouts"
            >
              <RefreshCw
                className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </div>

        {/* Filters card — Year navigator + category tabs. Same shell as
            the runs-page filters card so the two pages read consistently. */}
        <div className="bg-card rounded-2xl border border-border p-4 flex flex-col gap-4">
          {requestedWeek ? <ActivityWeekScope week={requestedWeek} list="workouts" /> : <>
          <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary">
            Year
          </p>
          <YearNavigator
            years={availableYears}
            selected={selectedYear}
            onChange={setSelectedYear}
          />
          </>}
          <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary">
            Type
          </p>
          <TabStrip active={activeTab} onChange={setActiveTab} />
        </div>

        {/* Summary tile — already filter-aware (Prompt 5 + Prompt C). */}
        <YearSummary
          workouts={filteredWorkouts}
          year={selectedYear}
          summaryTitle={requestedWeek ? "Weekly summary" : `${selectedYear} Summary`}
          singleWeek={requestedWeek !== null}
          maxHr={maxHr}
          restingHr={restingHr}
        />

        {/* Calendar — hidden on mobile, matches the runs page placement.
            valuesByDate already comes from filteredWorkouts so the heat
            map tracks whichever tab is active. */}
        {!requestedWeek && <div className="hidden lg:block bg-card rounded-2xl border border-border p-4">
          <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary mb-3">
            Calendar
          </p>
          <MiniCalendar
            year={selectedYear}
            valuesByDate={workoutsByDate}
            formatValue={(v) => String(v)}
            formatTooltip={(v) => `${v} ${v === 1 ? "workout" : "workouts"}`}
            onDayClick={scrollToWeek}
            lockedMonth={null}
          />
        </div>}

        {/* Excluded recordings stay outside the effective weekly export. */}
        {!(requestedWeek && activeTab === "excluded") && <button
          onClick={() => setIsExportModalOpen(true)}
          className="w-full flex items-center justify-center gap-2 py-2.5 bg-surface border border-border text-textPrimary text-sm font-semibold rounded-xl hover:bg-surface/80 transition-colors"
        >
          <Download className="w-4 h-4 text-textSecondary" />
          Export Workouts
        </button>}
      </aside>

      {/* ── Right Main Area ──────────────────────────────────── */}
      <main className="flex-1 min-w-0">
        {/* Duplicate suggestion banners — moved into the main column so
            they sit directly above the list they affect. */}
        {suggestionPairs.length > 0 && (
          <div className="flex flex-col gap-3 mb-4">
            {suggestionPairs.filter((pair) => !requestedWeek ||
              yearWorkouts.some((activity) => activity.workoutId === pair.otfWorkoutId)).map((pair) => (
              <DuplicateSuggestionBanner
                key={pair.otfWorkoutId}
                pair={pair}
                onExclude={async () => {
                  if (!uid) return;
                  const persisted = await excludeWorkout(uid, pair.otfWorkoutId, "auto-suggested duplicate");
                  patchOverrides((previous) => withPersistedOverride(previous, pair.otfWorkoutId, persisted));
                }}
                onDismiss={() => {
                  const key = dismissedPairKey(
                    pair.otfWorkoutId,
                    pair.manualWorkoutId
                  );
                  // Optimistic UI — remove immediately, update both state and ref
                  dismissedRef.current = new Set([...dismissedRef.current, key]);
                  setDismissedPairKeys((prev) => new Set([...prev, key]));
                  // Persist to Firestore (fire-and-forget)
                  if (uid) {
                    dismissDuplicate(
                      uid,
                      pair.otfWorkoutId,
                      pair.manualWorkoutId
                    ).catch((err) =>
                      console.error("[Workouts] dismiss write failed:", err)
                    );
                  }
                }}
              />
            ))}
          </div>
        )}

        {/* Workout list grouped by week */}
        {filteredWorkouts.length === 0 ? (
          <div className="mt-4">
            {allWorkouts.length === 0 && excludedWorkouts.length === 0 ? (
              <EmptyState title="No workouts recorded yet" />
            ) : activeTab === "excluded" ? (
              <EmptyState title={requestedWeek ? "No excluded workouts this week" : `No excluded workouts in ${selectedYear}`} />
            ) : (
              <EmptyState
                title={requestedWeek ? "No workouts match this week’s filters" : `No ${activeTabLabel} workouts in ${selectedYear}`}
              />
            )}
          </div>
        ) : (
          <div className="@container">
            {groupedWeeks.map(([wk, workouts]) => (
              <WorkoutWeekGroup
                key={wk}
                wKey={wk}
                workouts={workouts}
                maxHr={maxHr}
                restingHr={restingHr}
                onSelect={setSelectedWorkout}
                innerRef={(el) => {
                  weekRefs.current[wk] = el;
                }}
              />
            ))}
          </div>
        )}
      </main>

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

      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        type="workouts"
        data={requestedWeek && activeTab !== "excluded" ? filteredWorkouts : allWorkouts}
        week={requestedWeek && activeTab !== "excluded" ? weekParam ?? undefined : undefined}
        uid={uid}
        maxHr={maxHr}
        restingHr={restingHr}
      />
    </div>
  );
}
