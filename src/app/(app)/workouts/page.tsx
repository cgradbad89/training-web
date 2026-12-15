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
import { useCurrentLocalYear, useRollingSelectedYear } from "@/hooks/useCurrentLocalYear";
import { type HealthWorkout } from "@/types/healthWorkout";
import { WorkoutDetailModal } from "@/components/WorkoutDetailModal";
import { AddActivityButton } from "@/components/manualActivity/AddActivityButton";
import { MiniCalendar, toLocalIsoDateForCalendar } from "@/components/MiniCalendar";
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

function WorkoutTimeByActivity({ workouts }: { workouts: HealthWorkout[] }) {
  const totals = new Map<string, number>();
  for (const workout of workouts) {
    if (!Number.isFinite(workout.durationSeconds) || workout.durationSeconds <= 0) continue;
    const type = getTypeBadge(workout).label;
    totals.set(type, (totals.get(type) ?? 0) + workout.durationSeconds);
  }
  const ordered = [...totals].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  const max = ordered[0]?.[1] ?? 1;
  return (
    <section className="mb-5 rounded-2xl border border-border bg-card p-4">
      <h2 className="font-semibold text-textPrimary">Time by activity</h2>
      {ordered.length === 0 ? <p className="mt-2 text-sm text-textSecondary">Recorded durations unavailable.</p> : (
        <ul className="mt-2 grid gap-2">
          {ordered.map(([type, duration]) => <li key={type} className="text-sm">
            <div className="flex min-w-0 justify-between gap-2"><span>{type}</span><span>{formatDuration(duration)}</span></div>
            <div aria-hidden className="mt-1 h-1.5 rounded-full bg-surface">
              <div style={{ width: (duration / max * 100) + "%" }} className="h-full rounded-full bg-violet-600" />
            </div>
          </li>)}
        </ul>
      )}
    </section>
  );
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

function YearSummary({ workouts, summaryTitle }: { workouts: HealthWorkout[]; summaryTitle: string }) {
  const count = workouts.length;
  const totalDuration = workouts.reduce((total, workout) => total + workout.durationSeconds, 0);

  const avgDurationSec =
    count > 0
      ? totalDuration / count
      : 0;

  const calorieWorkouts = workouts.filter((w) => w.calories > 0);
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
    <div className="bg-card rounded-2xl border border-border p-4 flex flex-col gap-4">
      <p className="text-xs font-semibold uppercase tracking-widest text-textSecondary">
        {summaryTitle}
      </p>
      {workouts.length === 0 ? (
        <p className="text-xs text-textSecondary">No workouts in this view.</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2">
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

// ─── Workout Row ──────────────────────────────────────────────────────────────

function WorkoutRow({
  workout,
  onClick,
}: {
  workout: HealthWorkout;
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
        <span className="text-xs text-textSecondary">{activitySourceLabel(workout)}</span>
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

    </div>
  );
}

// ─── Week Group ───────────────────────────────────────────────────────────────

function WorkoutWeekGroup({
  wKey,
  workouts,
  onSelect,
  innerRef,
}: {
  wKey: string;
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
        <WorkoutRow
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

  const yearWorkouts = useMemo(
    () => requestedWeek
      ? selectWeekNonRuns(sourceWorkouts, requestedWeek, weekEnd(requestedWeek))
      : sourceWorkouts.filter((w) => getLocalDate(w).getFullYear() === selectedYear),
    [sourceWorkouts, selectedYear, requestedWeek]
  );

  const monthWorkouts = useMemo(() => requestedWeek || !month ? yearWorkouts :
    yearWorkouts.filter((workout) => String(getLocalDate(workout).getMonth() + 1) === month),
  [requestedWeek, month, yearWorkouts]);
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
    weekRefs.current[wk]?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }, []);

  if (loading || workoutsLoading || overridesLoading || settingsLoading) {
    return <WorkoutsSkeleton />;
  }

  const excludedPeriod = requestedWeek
    ? selectWeekNonRuns(excludedWorkouts, requestedWeek, weekEnd(requestedWeek))
    : excludedWorkouts.filter((workout) => getLocalDate(workout).getFullYear() === selectedYear &&
      (!month || getLocalDate(workout).getMonth() + 1 === Number(month)));
  const reviewExcluded = excludedPeriod.filter((workout) => !source || activitySourceLabel(workout) === source);
  const reviewPairs = suggestionPairs.filter((pair) => !requestedWeek ||
    yearWorkouts.some((activity) => activity.workoutId === pair.otfWorkoutId));
  const activeTabLabel = TABS.find((t) => t.key === activeTab)?.label ?? "All";

  return (
    <div className="flex min-h-full flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Workouts</h1>
          <p className="mt-1 text-sm text-textSecondary">Activity history</p>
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
              {getLocalDate(workout).toLocaleDateString("en-US")} · {workout.displayType} · {activitySourceLabel(workout)}
            </p>
          ))}
          {reviewPairs.length > 0 ? (
            <button type="button" className="min-h-11 text-left font-semibold text-primary" onClick={() => {
              setReviewOpen(false);
              requestAnimationFrame(() => duplicateReview.current?.focus());
            }}>
              Review possible duplicates · {reviewPairs.length} {requestedWeek ? "this week" : "across loaded history"}
            </button>
          ) : <p className="text-sm text-textSecondary">No duplicate suggestions in this view.</p>}
        </>}
      </ReportingDialog>

      <section aria-label="Workout filters" className="rounded-2xl border border-border bg-card p-4">
        {requestedWeek ? <ActivityWeekScope week={requestedWeek} list="workouts" /> : (
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Year" value={selectedYear} onChange={(event) => setSelectedYear(Number(event.target.value))}
              className="min-h-11 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-primary">
              {availableYears.map((year) => <option key={year}>{year}</option>)}
            </select>
            <select aria-label="Month" value={month} onChange={(event) => setMonth(event.target.value)}
              className="min-h-11 rounded-lg border border-border bg-card px-3 text-sm font-medium text-textPrimary">
              <option value="">All months</option>
              {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>
                {new Date(selectedYear, index, 1).toLocaleDateString("en-US", { month: "long" })}
              </option>)}
            </select>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-sm font-medium text-textPrimary">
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
                <option key={key} value={key}>{key === "all" ? "All categories" : label}</option>)}
            </select>
          )}
          <button type="button" className="min-h-11 px-2 text-textSecondary hover:text-primary"
            onClick={() => { setMonth(""); setSource(""); setActiveTab("all"); if (!requestedWeek) setSelectedYear(currentYear); }}>
            Clear filters
          </button>
        </div>
      </section>
      <div className="flex min-w-0 flex-col gap-4 lg:flex-row">
        <aside className="flex w-full shrink-0 flex-col gap-4 lg:w-72">
        <YearSummary
          workouts={filteredWorkouts}
          summaryTitle={requestedWeek ? "Weekly summary" : month ? new Date(selectedYear, Number(month) - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" }) : String(selectedYear)}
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
            lockedMonth={month ? Number(month) - 1 : null}
          />
        </div>}

      </aside>

      {/* ── Right Main Area ──────────────────────────────────── */}
      <section className="flex-1 min-w-0">
        {/* Duplicate suggestion banners — moved into the main column so
            they sit directly above the list they affect. */}
        {reviewPairs.length > 0 && (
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

        {filteredWorkouts.length > 0 && <WorkoutTimeByActivity workouts={filteredWorkouts} />}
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
                onSelect={setSelectedWorkout}
                innerRef={(el) => {
                  weekRefs.current[wk] = el;
                }}
              />
            ))}
          </div>
        )}
      </section>
      </div>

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
        data={filteredWorkouts}
        week={requestedWeek && activeTab !== "excluded" ? weekParam ?? undefined : undefined}
        uid={uid}
        maxHr={maxHr}
        restingHr={restingHr}
      />
    </div>
  );
}
