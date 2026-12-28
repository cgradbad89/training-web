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
  Copy,
  Download,
  RefreshCw,
} from "lucide-react";

import { Columns, ReviewSummary, workoutColumns, Filters, Measurement, PeriodControls, RowMetric, Summary, revealActivity } from "@/components/activities/ActivityControls";
import s from "@/components/activities/activities.module.css";
import { ActivityTrends } from "@/components/activities/ActivityTrends";
import { annual, workoutTitle, category, distribution, inRange, recent, reportingRange } from "@/components/activities/activityPresentation";
import { useSearchParams } from "next/navigation";
import { EmptyState } from "@/components/ui/EmptyState";
import { WorkoutsSkeleton } from "./WorkoutsSkeleton";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { useEnrichTrainingLoads } from "@/hooks/useEnrichTrainingLoads";
import { DIRECT_WRITE_LIMIT_MS, SAVE_UNCONFIRMED, useSaveWithFeedback } from "@/hooks/useSaveWithFeedback";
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
import { weekStart, weekEnd } from "@/utils/dates";
import { selectWeekNonRuns } from "@/utils/weekActivitySummary";
import { parseActivityWeek } from "@/utils/reporting/activityWeek";
import { ActivityWeekScope } from "@/components/ui/redesign/weekly/ActivityWeekScope";
import { useCurrentLocalYear, useRollingSelectedYear } from "@/hooks/useCurrentLocalYear";
import { type HealthWorkout } from "@/types/healthWorkout";
import { WorkoutDetailModal } from "@/components/WorkoutDetailModal";
import { AddActivityButton } from "@/components/manualActivity/AddActivityButton";
import { ActivityHistoryView } from "@/components/ui/redesign/ActivityHistoryView";
import { toLocalIsoDateForCalendar } from "@/components/MiniCalendar";
import { ExportModal } from "@/components/ExportModal";
import { activitySourceLabel } from "@/utils/reporting/activitySource";
import { ReportingDialog } from "@/components/ui/redesign/ReportingPrimitives";
import { ActivitySourceSelect } from "@/components/ui/redesign/ActivitySourceSelect";
import {
  getActivityContext,
  isHiitLikeActivity,
  isMindfulActivity,
} from "@/utils/trainingLoad";

// ─── Constants ────────────────────────────────────────────────────────────────

type TabKey =
  | `type:${string}`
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
  if (tab.startsWith("type:")) return category(w) === tab.slice(5);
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
    default: return false;
  }
}

function WorkoutIcon({ row: w }: { row: HealthWorkout }) {
  const dt = w.displayType.toLowerCase();
  if (category(w) === "Strength Training") return <Dumbbell size={15} aria-hidden />;
  switch (w.activityType) {
    case "traditional_strength_training":
    case "functional_strength_training":
      return <Dumbbell size={15} aria-hidden />;
    case "high_intensity_interval_training":
    case "cross_training":
      return <Zap size={15} aria-hidden />;
    case "yoga":
      return <Wind size={15} aria-hidden />;
    case "pilates":
      return <Flower2 size={15} aria-hidden />;
    case "cycling":
      return <Bike size={15} aria-hidden />;
    default:
      if (dt.includes("yoga"))    return <Wind size={15} aria-hidden />;
      if (dt.includes("pilates")) return <Flower2 size={15} aria-hidden />;
      return <Activity size={15} aria-hidden />;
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

function WorkoutTimeByActivity({ workouts }: { workouts: HealthWorkout[] }) {
  const ordered = distribution(workouts);
  const total = ordered.reduce((sum, group) => sum + group.seconds, 0);
  return (
    <section data-part="distribution" className={s.panel}>
      <h2 className="font-semibold">Time by activity</h2>
      {ordered.slice(0, 2).map(renderGroup)}
      {ordered.length > 2 && <>
        <div className={s.wideTypes}>
          {ordered.slice(2, 7).map(renderGroup)}
          {more(7)}
        </div>
        <div className={s.compactTypes}>{more(2)}</div>
      </>}
    </section>
  );

  function more(limit: number) {
    if (ordered.length <= limit) return null;
    return (
      <details data-save={`types-${limit}`}>
        <summary>{ordered.length - limit} more activity {ordered.length - limit === 1 ? "type" : "types"}</summary>
        {ordered.slice(limit).map(renderGroup)}
      </details>
    );
  }

  function renderGroup({ label, count, seconds }: typeof ordered[number]) {
    return (
        <div key={label}>
          <div className={s.space}>
            <span>{label} · {count}</span>
            <strong>{seconds > 0 ? formatDuration(seconds) + " · " + Math.round(100 * seconds / total) + "%" : "—"}</strong>
          </div>
          <div className={s.split}><i style={{ width: (total ? 100 * seconds / total : 0) + "%" }} /></div>
        </div>
    );
  }
}

function YearSummary({ workouts, summaryTitle }: { workouts: HealthWorkout[]; summaryTitle: string }) {
  const count = workouts.length;
  const totalDuration = workouts.reduce((total, workout) => total + workout.durationSeconds, 0);

  const avgDurationSec =
    count > 0
      ? totalDuration / count
      : 0;

  const calorieWorkouts = workouts.filter((w): w is HealthWorkout & { calories: number } => w.calories != null && w.calories > 0);
  const avgCalories =
    calorieWorkouts.length > 0
      ? Math.round(
          calorieWorkouts.reduce((s, w) => s + w.calories, 0) /
            calorieWorkouts.length
        )
      : null;

  const tiles: { label: string; value: string; subtext?: string }[] = [
    { label: "Total Workouts", value: String(count) },
    { label: "Total duration", value: count > 0 ? formatDuration(totalDuration) : "—" },
    {
      label: "Avg Duration",
      value:
        avgDurationSec > 0
          ? formatDuration(Math.round(avgDurationSec))
          : "—",
    },
    {
      label: "Avg recorded calories",
      value:
        avgCalories !== null ? `${avgCalories.toLocaleString()} kcal` : "—",
    },
  ];

  return (
    <div data-part="summary" className={s.panel}>
      <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary">
        {summaryTitle}
      </p>
      {workouts.length === 0 ? (
        <p className="text-xs text-textSecondary">No workouts in this view.</p>
      ) : (
        <Summary items={tiles}>
          <p className="text-xs text-textSecondary">Calories recorded for {calorieWorkouts.length} of {count} {count === 1 ? "workout" : "workouts"} · Positive values only</p>
        </Summary>
      )}
    </div>
  );
}

// ─── Workout Row ──────────────────────────────────────────────────────────────

function WorkoutRow({
  metric, columns, duplicateIds,
  workout,
  onClick,
}: {
  workout: HealthWorkout;
  metric: string;
  columns: string[];
  duplicateIds: Set<string>;
  onClick: () => void;
}) {
  const localDate = getLocalDate(workout);
  const dayAbbrev = DAY_ABBREVS[(localDate.getDay() + 6) % 7];
  const dayNum = localDate.getDate();

  const title = workoutTitle(workout);
  const label = category(workout);
  return (
    <div data-row="" className={s.row} onClick={event => {
      event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
      onClick();
    }}>
      <div className={s.date}><span>{dayAbbrev}</span><span>{dayNum}</span></div>
      <div className={s.name}>
        <button type="button" data-activity-return={`workout:${workout.workoutId}`}
          onClick={event => {
            event.stopPropagation();
            event.currentTarget.focus({ preventScroll: true });
            onClick();
          }}>
          <WorkoutIcon row={workout} />{title}
        </button>
        <div className={s.meta}>
          {localDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · {activitySourceLabel(workout)}
          {label !== title && " · " + label}
          {duplicateIds.has(workout.workoutId) && " · Possible duplicate"}
        </div>
      </div>
      <div className={s.primary}>
        <strong>{workout.durationSeconds > 0 ? formatDuration(workout.durationSeconds) : "Time —"}</strong>
        <span className={s.support}><Measurement row={workout} metric={metric} /></span>
      </div>
      <Columns columns={columns} render={(name) => <Measurement row={workout} metric={name} />} />
    </div>
  );
}

function WorkoutWeekGroup({
  metric, columns, duplicateIds,
  wKey,
  workouts,
  onSelect,
  innerRef,
}: {
  wKey: string;
  metric: string;
  columns: string[];
  duplicateIds: Set<string>;
  workouts: HealthWorkout[];
  onSelect: (w: HealthWorkout) => void;
  /** Ref the parent uses to scrollIntoView when a calendar day is clicked. */
  innerRef?: (el: HTMLDivElement | null) => void;
}) {
  const wStart = new Date(wKey + "T00:00:00");
  const weekLabel = wStart.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const totalSecs = workouts.reduce((s, w) => s + w.durationSeconds, 0);

  const hrVals = workouts
    .map((w) => w.avgHeartRate)
    .filter((v): v is number => typeof v === "number" && v > 0 && isFinite(v));
  const avgHR =
    hrVals.length > 0 ? hrVals.reduce((a, b) => a + b, 0) / hrVals.length : null;

  const summaryParts = [
    `${workouts.length} ${workouts.length === 1 ? "workout" : "workouts"}`,
    formatDuration(totalSecs),
  ];
  if (avgHR != null) summaryParts.push(`avg ${Math.round(avgHR)}bpm`);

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
        <WorkoutRow columns={columns} metric={metric} duplicateIds={duplicateIds}
          key={w.workoutId}
          workout={w}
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
  dismissing,
  dismissError,
}: {
  pair: DuplicatePair;
  onExclude: () => Promise<void>;
  onDismiss: () => void;
  dismissing: boolean;
  dismissError: string | null;
}) {
  const exclude = useSaveWithFeedback<void>(onExclude, { message: SAVE_UNCONFIRMED, onSaved: () => {} });
  const error = exclude.error ?? dismissError;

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
        {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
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
            disabled={dismissing}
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
    plans: contextPlans = [],
    workoutsResolution,
    sourceHasLoaded,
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
  const [selection, setSelectedWorkout] = useState<HealthWorkout | null>(null);
  const [scope, setScope] = useState(annual);
  const [chart, setChart] = useState(recent);
  const [columns, setColumns] = useState(workoutColumns);
  const [metric, setMetric] = useState("Calories");
  const [calendar, setCalendar] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>("all");
  const [month, setMonth] = useState("");
  const [source, setSource] = useState("");
  const [reviewOpen, setReviewOpen] = useState(false);
  const duplicateReview = useRef<HTMLDivElement>(null);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [dismissedPairKeys, setDismissedPairKeys] = useState<Set<string>>(
    new Set()
  );
  // Ref so the dismiss handler always reads the latest dismissed set.
  const dismissedRef = useRef<Set<string>>(new Set());
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [dismissedPair, setDismissedPair] = useState<DuplicatePair | null>(null);
  const dismiss = useSaveWithFeedback<{ uid: string; pair: DuplicatePair }>(
    (value) => dismissDuplicate(value.uid, value.pair.otfWorkoutId, value.pair.manualWorkoutId),
    {
      message: SAVE_UNCONFIRMED,
      timeLimitMs: DIRECT_WRITE_LIMIT_MS,
      onSaved: (_, { pair }) => {
        const key = dismissedPairKey(pair.otfWorkoutId, pair.manualWorkoutId);
        dismissedRef.current = new Set([...dismissedRef.current, key]);
        setDismissedPairKeys((prev) => new Set([...prev, key]));
      },
    }
  );
  const dismissedKey = dismissedPair && dismissedPairKey(dismissedPair.otfWorkoutId, dismissedPair.manualWorkoutId);
  // Hidden from the click. Only a confirmed dismissal joins the set, so a failed one comes back.
  const pendingDismissKey = dismiss.saving ? dismissedKey : null;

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

  // Re-resolve even an excluded Garmin selection when history is refreshed.
  const selectedWorkout = selection?.sourceProvider === "garmin"
    ? (overrides[selection.workoutId]?.isExcluded ? excludedWorkouts : allWorkouts).find(row =>
      row.workoutId === selection.workoutId && row.sourceProvider === "garmin" && row.publicationStatus === "published")
    : selection;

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
          ) &&
          dismissedPairKey(pair.otfWorkoutId, pair.manualWorkoutId) !== pendingDismissKey
      ),
    [duplicatePairs, overrides, dismissedPairKeys, pendingDismissKey]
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
      new Set([...allWorkouts, ...excludedWorkouts].map((w) => getLocalDate(w).getFullYear()))
    ).sort((a, b) => b - a);
    if (!years.includes(currentYear)) years.unshift(currentYear);
    return years;
  }, [allWorkouts, excludedWorkouts, currentYear]);

  // When the Excluded tab is active we swap the SOURCE list from
  // allWorkouts (active only) to excludedWorkouts. The year filter and
  // category-tab filter still apply on top of whichever source is chosen.
  const sourceWorkouts =
    activeTab === "excluded" ? excludedWorkouts : allWorkouts;

  const range = useMemo(() => reportingRange(scope, selectedYear, month ? Number(month) - 1 : null, requestedWeek, nonRunWorkouts),
    [scope, selectedYear, month, requestedWeek, nonRunWorkouts]);
  const yearWorkouts = useMemo(
    () => requestedWeek
      ? selectWeekNonRuns(sourceWorkouts, requestedWeek, weekEnd(requestedWeek))
      : scope.mode !== "year" ? sourceWorkouts.filter(w => inRange(w, range)) : sourceWorkouts.filter((w) => getLocalDate(w).getFullYear() === selectedYear),
    [sourceWorkouts, selectedYear, requestedWeek, range, scope]
  );

  const monthWorkouts = useMemo(() => requestedWeek || scope.mode !== "year" || !month ? yearWorkouts :
    yearWorkouts.filter((workout) => String(getLocalDate(workout).getMonth() + 1) === month),
  [requestedWeek, month, yearWorkouts, scope]);
  const filteredWorkouts = useMemo(
    () => monthWorkouts.filter((workout) => matchesCategoryTab(activeTab, workout) &&
      (!source || activitySourceLabel(workout) === source)),
    [monthWorkouts, activeTab, source]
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
    const target = weekRefs.current[wk];
    target?.querySelector<HTMLElement>("a[href], button[data-activity-return]")?.focus({ preventScroll: true });
    target?.scrollIntoView({
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "start",
    });
  }, []);

  if (loading || workoutsLoading || overridesLoading || settingsLoading) {
    return <WorkoutsSkeleton />;
  }

  if (workoutsResolution === "error" && !sourceHasLoaded?.workouts) {
    return (
      <div className="p-6" role="alert">
        <p>Activity history could not be loaded.</p>
        <button type="button" className="mt-2 min-h-11 underline" disabled={isRefreshing} onClick={handleManualRefresh}>
          Retry loading workouts
        </button>
      </div>
    );
  }

  const excludedPeriod = requestedWeek
    ? selectWeekNonRuns(excludedWorkouts, requestedWeek, weekEnd(requestedWeek))
    : excludedWorkouts.filter(workout => inRange(workout, range));
  const duplicateIds = new Set(suggestionPairs.flatMap(pair => [pair.otfWorkoutId, pair.manualWorkoutId]));
  const reviewExcluded = excludedPeriod.filter((workout) => !source || activitySourceLabel(workout) === source);
  const reviewPairs = suggestionPairs.filter((pair) => !requestedWeek ||
    yearWorkouts.some((activity) => activity.workoutId === pair.otfWorkoutId));
  const period = requestedWeek ? "this week" : scope.mode !== "year" ? "this period" : month
    ? new Date(selectedYear, Number(month) - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" })
    : String(selectedYear);
  const emptyTitle = `No ${activeTab === "excluded" ? "excluded " : ""}workouts ${source || (activeTab !== "all" && activeTab !== "excluded") ? "match your filters " : ""}${requestedWeek ? "" : "in "}${period}`;

  return (
    <div data-kind="workouts" className={`${s.page} flex min-h-full flex-col gap-3`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Workouts</h1>
        </div>
        <div className="flex flex-wrap items-center gap-1 [&>button]:min-h-11 [&>button.bg-primary]:text-[color:var(--tw-card)]">
          <button type="button" aria-haspopup="dialog" onClick={() => setReviewOpen(true)}
            className="flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-textPrimary">
            <Copy size={16} /> Review
          </button>
          {activeTab !== "excluded" && (
            <button type="button" onClick={() => setIsExportModalOpen(true)}
              className="grid w-11 place-items-center rounded-xl text-textSecondary hover:bg-surface"
              aria-label="Export Workouts" title="Export Workouts">
              <Download size={18} />
            </button>
          )}
          <AddActivityButton
            defaultKind="other"
            label="Add workout"
            onCreated={(workout) => {
              // Reveal a backdated entry. A run saved from here lives on Runs.
              if (!workout.isRunLike) {
                setScope(annual);
                setSelectedYear(getLocalDate(workout).getFullYear());
                setActiveTab("all");
                setMonth("");
                setSource("");
              }
            }}
          />
          <button
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            aria-label="Refresh workouts"
            className="grid w-11 place-items-center rounded-xl hover:bg-surface text-textSecondary
                       transition-colors disabled:opacity-50"
            title="Refresh workouts"
          >
            <RefreshCw
              className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </header>

      <ReportingDialog title="Activity review" open={reviewOpen} onClose={() => setReviewOpen(false)}>
        {reviewOpen && <>
          <p className="text-sm text-textSecondary">Excluded in this period · {source || "All sources"}</p>
          <button type="button" className="min-h-11 text-left font-semibold text-primary"
            onClick={() => { setActiveTab("excluded"); setReviewOpen(false); }}>
            View excluded workouts · {reviewExcluded.length}
          </button>
          {reviewExcluded.map((workout) => (
            <p key={workout.workoutId} className="border-t border-border pt-2 text-sm">
              {getLocalDate(workout).toLocaleDateString("en-US")} · {workoutTitle(workout)} · {activitySourceLabel(workout)}
            </p>
          ))}
          {reviewPairs.length > 0 ? (
            <button type="button" className="min-h-11 text-left font-semibold text-primary" onClick={() => {
              setReviewOpen(false);
              const disclosure = duplicateReview.current?.closest("details");
              if (disclosure) disclosure.open = true;
              requestAnimationFrame(() => duplicateReview.current?.focus());
            }}>
              Review possible duplicates · {reviewPairs.length} {requestedWeek ? "this week" : "across loaded history"}
            </button>
          ) : <p className="text-sm text-textSecondary">No duplicate suggestions in this view.</p>}
        </>}
      </ReportingDialog>

      <section aria-label="Workout filters" data-part="filters" className={s.panel}>
        <PeriodControls kind="/workouts" week={requestedWeek} period={scope} range={range}
          onChange={next => { setScope(next); setChart(recent); }}>
        {requestedWeek ? <ActivityWeekScope week={requestedWeek} list="workouts" /> : (
          <>
            <select aria-label="Year" value={selectedYear} onChange={(event) => { setSelectedYear(Number(event.target.value)); setChart(recent); }}
              className="min-h-11 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-primary">
              {availableYears.map((year) => <option key={year}>{year}</option>)}
            </select>
            <select aria-label="Month" value={month} onChange={(event) => { setMonth(event.target.value); setChart(recent); }}
              className="min-h-11 rounded-lg border border-border bg-card px-3 text-sm font-medium text-textPrimary">
              <option value="">All months</option>
              {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>
                {new Date(selectedYear, index, 1).toLocaleDateString("en-US", { month: "long" })}
              </option>)}
            </select>
          </>
        )}
        </PeriodControls>
        <Filters active={[source, activeTab === "all" ? "" : activeTab.replace("type:", "")]}>
          <button type="button" aria-pressed={activeTab === "excluded"}
            onClick={() => setActiveTab(activeTab === "excluded" ? "all" : "excluded")}
            className="min-h-11 rounded-lg border border-border px-3 aria-pressed:bg-primary/10 aria-pressed:text-primary">
            Excluded<span> · {reviewExcluded.length}</span>
          </button>
          <ActivitySourceSelect compact activities={monthWorkouts} value={source} onChange={setSource} />
          {activeTab !== "excluded" && (
            <select aria-label="Category" value={activeTab}
              onChange={(event) => setActiveTab(event.target.value as TabKey)}
              className="min-h-11 rounded-lg border border-border bg-card px-3">
              {TABS.filter(({ key }) => key !== "excluded").map(({ key, label }) =>
                <option key={key} value={key}>{key === "all" ? "All categories" : label + " group"}</option>)}
              <optgroup label="Exact category">
                {[...new Set(allWorkouts.map(category).concat(activeTab.startsWith("type:") ? activeTab.slice(5) : []))]
                  .sort().map(type => <option key={type} value={"type:" + type}>{type}</option>)}
              </optgroup>
            </select>
          )}
          <button type="button" className="min-h-11 px-2 text-textSecondary hover:text-primary"
            onClick={() => { setScope(annual); setChart(recent); setMonth(""); setSource(""); setActiveTab("all"); if (!requestedWeek) setSelectedYear(currentYear); }}>
            Clear filters
          </button>
        </Filters>
      </section>

        <YearSummary
          workouts={filteredWorkouts}
          summaryTitle={activeTab === "excluded" ? "Excluded · " + period : requestedWeek ? "Weekly summary" : period}
        />

      {filteredWorkouts.length > 0 && <div className={s.analytics}>
        <ActivityTrends rows={filteredWorkouts} range={range} state={chart} onChange={setChart}
          onReveal={row => revealActivity(row, setCalendar)} />
        <WorkoutTimeByActivity workouts={filteredWorkouts} />
      </div>}
      <section className="flex-1 min-w-0">
        {reviewPairs.length > 0 && (
          <details data-part="review" className={s.review} open={suggestionsOpen}
            onToggle={(event) => { if (event.target === event.currentTarget) setSuggestionsOpen(event.currentTarget.open); }}>
          <ReviewSummary pairs={reviewPairs} loaded={allWorkouts} shown={filteredWorkouts} />
          <p className="pb-2">Suggestions cover {requestedWeek ? "this week" : "loaded history"}.</p>
          <div ref={duplicateReview} tabIndex={-1} role="group" aria-label="Possible duplicates" className="flex flex-col gap-3 mb-4">
            {reviewPairs.map((pair) => (
              <DuplicateSuggestionBanner
                key={pair.otfWorkoutId}
                pair={pair}
                onExclude={async () => {
                  if (!uid) return;
                  const persisted = await excludeWorkout(uid, pair.otfWorkoutId, "auto-suggested duplicate");
                  patchOverrides((previous) => withPersistedOverride(previous, pair.otfWorkoutId, persisted));
                }}
                onDismiss={() => {
                  if (!uid || dismiss.saving) return;
                  setDismissedPair(pair);
                  void dismiss.run({ uid, pair });
                }}
                dismissing={dismiss.saving}
                dismissError={dismissedKey === dismissedPairKey(pair.otfWorkoutId, pair.manualWorkoutId) ? dismiss.error : null}
              />
            ))}
          </div>
          </details>
        )}
        <RowMetric columns={columns} setColumns={setColumns} value={metric} onChange={setMetric} />
        {/* Workout list grouped by week */}
        {filteredWorkouts.length === 0 ? (
          <div className="mt-4">
            {allWorkouts.length === 0 && excludedWorkouts.length === 0 ? (
              <EmptyState title="No workouts recorded yet" />
            ) : (
              <EmptyState title={emptyTitle} />
            )}
          </div>
        ) : (
          <ActivityHistoryView calendar={calendar} setCalendar={setCalendar} kind="workouts" year={selectedYear}
            years={scope.mode === "year" ? undefined : [...new Set(filteredWorkouts.map(w => w.startDate.getFullYear()))].sort((a,b) => b-a)}
            week={Boolean(requestedWeek)} values={workoutsByDate} month={scope.mode === "year" && month ? Number(month) - 1 : null} onWeek={scrollToWeek}>
          <div className="@container">
            {groupedWeeks.map(([wk, workouts]) => (
              <WorkoutWeekGroup columns={columns} metric={metric} duplicateIds={duplicateIds}
                key={wk}
                wKey={wk}
                workouts={workouts}
                onSelect={setSelectedWorkout}
                innerRef={(el) => {
                  weekRefs.current[wk] = el;
                }}
              />
            ))}
          </div>
          </ActivityHistoryView>
        )}
      </section>

      {selectedWorkout && uid && (
        <WorkoutDetailModal
          workout={selectedWorkout}
          override={overrides[selectedWorkout.workoutId] ?? null}
          userId={uid}
          maxHr={maxHr}
          restingHr={restingHr}
          effectiveWorkouts={allWorkouts}
          plans={contextPlans}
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
        data={filteredWorkouts}
        week={requestedWeek && activeTab !== "excluded" ? weekParam ?? undefined : undefined}
        uid={uid}
        maxHr={maxHr}
        restingHr={restingHr}
      />
    </div>
  );
}
