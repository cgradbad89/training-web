"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CrossTrainingPlanDetail } from "@/components/CrossTrainingPlanDetail";
import { RunningPlanDetail } from "@/components/RunningPlanDetail";
import { PlanExportModal } from "@/components/PlanExportModal";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import {
  createPlan,
  updatePlan,
  deletePlan,
  setActivePlan,
} from "@/services/plans";
import { deepCopyRunningPlan } from "@/utils/planCopy";
import { planWeekIndexFor } from "@/utils/planMatching";
import {
  endDateForWeeks,
  weeksForSpan,
  copyPlanWithNewStart,
  snapToMonday,
} from "@/utils/planDateEdit";
import { withPersistedOverride } from "@/types/workoutOverride";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { parseLocalDate } from "@/utils/dates";
import { readActivityReportReturn } from "@/utils/reporting/activityReportReturn";
import type { CalendarReturn, CalendarReturnScope } from "@/utils/reporting/trainingCalendar";
import { selectRuns } from "@/utils/runSelection";
import {
  type Plan,
  type PlanType,
  type RunningPlan,
  type WorkoutPlan,
  type LegacyPilatesPlan,
  isRunningPlan,
  isWorkoutPlan,
  isLegacyPilatesPlan,
  groupPlansByStatus,
} from "@/types/plan";
import {
  ChevronRight,
  Plus,
  Trash2,
  Check,
  AlertCircle,
  Dumbbell,
  Footprints,
} from "lucide-react";
import { CalendarView } from "@/components/CalendarView";
import { GoalsTab } from "@/components/GoalsTab";
import { useGoals } from "@/hooks/useGoals";
import {
  useClientPagePerformance,
  useClientPerformanceMark,
} from "@/hooks/useClientPerformanceMark";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Return ISO date string for next Monday from today */
function nextMonday(): string {
  const today = new Date();
  const day = today.getDay(); // 0=Sun, 1=Mon, ...
  const daysUntilMonday = day === 0 ? 1 : day === 1 ? 7 : 8 - day;
  const next = new Date(today);
  next.setDate(today.getDate() + daysUntilMonday);
  const y = next.getFullYear();
  const m = String(next.getMonth() + 1).padStart(2, "0");
  const d = String(next.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// endDateForWeeks + weeksForSpan are now sourced from src/utils/planDateEdit so
// the span math has a single tested source (see PRD §5 item 22).

// ─── Constants ────────────────────────────────────────────────────────────────

// ─── Sidebar plan item ───────────────────────────────────────────────────────

function SidebarPlanItem({
  plan,
  isSelected,
  onSelect,
}: {
  plan: Plan;
  isSelected: boolean;
  onSelect: () => void;
}) {
  const isLegacy = isLegacyPilatesPlan(plan);
  const start = parseLocalDate(plan.startDate);
  const hasDate = Number.isFinite(start.getTime());
  const Icon = isWorkoutPlan(plan) || isLegacy ? Dumbbell : Footprints;
  const typeLabel = isWorkoutPlan(plan)
    ? "Workout"
    : isLegacy
      ? "Unsupported"
      : "Running";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={isSelected}
      className={`w-full rounded-xl border text-left px-3 py-3 flex items-center gap-3 transition-colors ${
        isSelected
          ? "border-primary/50 bg-primary/10 text-primary"
          : plan.status === "active" ? "border-success/30 bg-success/5 text-textPrimary hover:bg-surface"
            : "border-border bg-card text-textPrimary hover:bg-surface"
      }`}
    >
      <Icon className="w-4 h-4 shrink-0 text-textSecondary" />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium truncate">{plan.name}</div>
        <div className="text-xs text-textSecondary mt-0.5">
          {plan.weeks.length} weeks · {typeLabel}
          {isRunningPlan(plan) && plan.isBuiltInDefault && (
            <span className="ml-1.5 text-warning">Template</span>
          )}
        </div>
        {hasDate && <div className="mt-1 text-xs text-textSecondary">
          Starts {start.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
        </div>}
      </div>
      {plan.status === "active" && (
        <span className="shrink-0 text-[10px] font-semibold text-success">Active</span>
      )}
      {plan.status === "completed" && (
        <Check className="w-3.5 h-3.5 shrink-0 text-textSecondary" aria-label="Completed" />
      )}
      <ChevronRight className="w-4 h-4 shrink-0 text-textSecondary" />
    </button>
  );
}

// ─── Sidebar plan-type group (with status sub-grouping) ──────────────────────

const STATUS_SUBGROUPS: { key: "active" | "draft" | "completed"; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "draft", label: "Draft" },
  { key: "completed", label: "Completed" },
];

/**
 * One plan-type section (Running / Workout) in the left bar. Within the section
 * plans are sub-grouped by status in fixed order (Active → Draft → Completed);
 * empty status buckets render no sub-header. Order within a bucket is the input
 * order (groupPlansByStatus preserves it).
 */
function PlanGroup({
  title,
  plans,
  emptyLabel,
  topBorder,
  selectedPlanId,
  onSelect,
}: {
  title: string;
  plans: Plan[];
  emptyLabel: string;
  topBorder?: boolean;
  selectedPlanId: string | null;
  onSelect: (plan: Plan) => void;
}) {
  const groups = groupPlansByStatus(plans);
  return (
    <>
      <div
        className={`px-4 pt-4 pb-2 ${topBorder ? "border-t border-border mt-2" : "pt-1"}`}
      >
        <h3 className="text-[10px] font-bold uppercase tracking-widest text-textSecondary">
          {title}
        </h3>
      </div>
      {plans.length === 0 ? (
        <p className="px-4 pb-2 text-xs text-textSecondary italic">{emptyLabel}</p>
      ) : (
        STATUS_SUBGROUPS.map(({ key, label }) => {
          const bucket = groups[key];
          if (bucket.length === 0) return null;
          return (
            <div key={key} className="grid gap-1.5 px-3 pb-2">
              <p className="px-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-textSecondary">
                {label}
              </p>
              {bucket.map((plan) => (
                <SidebarPlanItem
                  key={plan.id}
                  plan={plan}
                  isSelected={selectedPlanId === plan.id}
                  onSelect={() => onSelect(plan)}
                />
              ))}
            </div>
          );
        })
      )}
    </>
  );
}

// ─── Modal wrapper ────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  onSave,
  saveLabel = "Save",
  children,
}: {
  title: string;
  onClose: () => void;
  onSave?: () => void;
  saveLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-card rounded-2xl shadow-xl w-full max-w-sm max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10">
          <button onClick={onClose} className="text-sm text-textSecondary">
            Cancel
          </button>
          <h3 className="text-sm font-semibold text-textPrimary">{title}</h3>
          {onSave ? (
            <button onClick={onSave} className="text-sm font-semibold text-primary">
              {saveLabel}
            </button>
          ) : (
            <div className="w-12" />
          )}
        </div>
        <div className="overflow-y-auto flex-1 p-5">{children}</div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function PlansPage() {
  const { user } = useAuth();
  useClientPagePerformance("/plans");
  useClientPerformanceMark("training:plans:shell-visible", true);

  // Shared cross-page data now comes from AppDataContext
  // instead of this page's own fetchPlans/fetchHealthWorkouts calls, so
  // exclusions, field overrides, and post-edit freshness match /dashboard.
  const {
    plans,
    plansLoading,
    plansResolution,
    workouts: rawWorkouts,
    workoutsResolution,
    workoutsLoading,
    overrides,
    overridesResolution,
    maxHr,
    restingHr,
    races,
    racesResolution,
    refreshPlans,
    patchPlan,
    patchOverrides,
  } = useAppData();

  // Apply overrides and drop excluded workouts — same processing /dashboard
  // and /plan-insights do, so a workout excluded elsewhere never counts as a
  // completed plan entry here either.
  const activities = useMemo(
    () => selectEffectiveWorkouts(rawWorkouts, overrides),
    [rawWorkouts, overrides]
  );
  // Running goals (distance / time / run count) are run-only: HIIT/OTF/cycling
  // distance must never count toward them. Narrow at the call site.
  const goalRuns = useMemo(() => selectRuns(activities), [activities]);

  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [selectedWeekIndex, setSelectedWeekIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [mobileView, setMobileView] = useState<"list" | "detail">("list");
  const [calendarReturn, setCalendarReturn] = useState<CalendarReturn | undefined>(() =>
    readActivityReportReturn<CalendarReturnScope>("/plans", user?.uid ?? null));
  const [pageView, setPageView] = useState<"plans" | "calendar" | "goals">(calendarReturn ? "calendar" : "plans");
  const [fromCalendar, setFromCalendar] = useState(false);
  const recordings = workoutsLoading || workoutsResolution === "loading" || overridesResolution === "loading"
    ? "loading" : workoutsResolution === "error" || overridesResolution === "error" ? "error" : "ready";
  const [editSession, setEditSession] = useState({
    planId: null as string | null,
    isEditing: false,
    isDirty: false,
  });
  const [confirmDiscardNavigation, setConfirmDiscardNavigation] =
    useState(false);
  const pendingPageActionRef = useRef<(() => void) | null>(null);
  const discardEditSessionRef = useRef<(() => void) | null>(null);

  // Goals data — hook called unconditionally (before any early return).
  const {
    goals,
    loading: goalsLoading,
    refresh: refreshGoals,
  } = useGoals(user?.uid ?? null);

  const [showTypePicker, setShowTypePicker] = useState(false);
  const [pendingPlanType, setPendingPlanType] = useState<PlanType | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [nameInput, setNameInput] = useState("");
  const [startDateInput, setStartDateInput] = useState("");
  const [endDateInput, setEndDateInput] = useState("");

  // Copy plan modal (running plans — workout plan copy is handled inside CrossTrainingPlanDetail)
  const [showCopyRunningPlanModal, setShowCopyRunningPlanModal] = useState(false);
  const [copyRunningPlanName, setCopyRunningPlanName] = useState("");
  const [copyPlanFlash, setCopyPlanFlash] = useState<string | null>(null);

  // Calendar (.ics) export modal — lifted here since `plans` lives on the page.
  const [showExportModal, setShowExportModal] = useState(false);

  const handleEditSessionChange = useCallback(
    (
      planId: string,
      isEditing: boolean,
      isDirty: boolean,
      discard: () => void
    ) => {
      discardEditSessionRef.current = isEditing ? discard : null;
      setEditSession({ planId, isEditing, isDirty });
    },
    []
  );

  function runWithEditGuard(action: () => void) {
    if (editSession.isEditing && editSession.isDirty) {
      pendingPageActionRef.current = action;
      setConfirmDiscardNavigation(true);
      return;
    }
    discardEditSessionRef.current?.();
    discardEditSessionRef.current = null;
    setEditSession({ planId: null, isEditing: false, isDirty: false });
    action();
  }

  function selectPlan(plan: Plan) {
    if (plan.id === selectedPlanId) return;
    runWithEditGuard(() => {
      setSelectedPlanId(plan.id);
      setSelectedWeekIndex(currentWeekIndex(plan));
      setMobileView("detail");
    });
  }

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) ?? null;
  const selectedRunningPlan =
    selectedPlan && isRunningPlan(selectedPlan) ? selectedPlan : null;

  // Resolve the selected plan's linked race date (ISO) for the in-place date
  // editor's race-alignment note. Running links via linkedRaceId, workout via
  // raceId; both reference the single halfMarathonRaces collection. undefined
  // when there's no link or the race lacks a date → the note simply won't show.
  const selectedRaceId =
    selectedPlan && isRunningPlan(selectedPlan)
      ? selectedPlan.linkedRaceId
      : selectedPlan && isWorkoutPlan(selectedPlan)
        ? selectedPlan.raceId
        : undefined;
  const selectedRaceDate = selectedRaceId
    ? races.find((r) => r.id === selectedRaceId)?.raceDate
    : undefined;

  // Sidebar grouping — "Workout Plans" includes legacy pilates docs
  // so the user can see them and delete manually.
  const runningPlans = plans.filter(isRunningPlan);
  const workoutPlans = plans.filter(
    (p): p is WorkoutPlan | LegacyPilatesPlan =>
      isWorkoutPlan(p) || isLegacyPilatesPlan(p)
  );

  // ── Load ──────────────────────────────────────────────────────────────────
  // Plans, workouts, and races come from AppDataContext (fetched once at the
  // app layout). The plan shell can render before workout/race enrichment is
  // ready; those arrays update the selected detail progressively.

  // Select as soon as the primary plans query provides a plan. Do not wait for
  // any enrichment work, and never replace an existing selection. Empty
  // accounts stay empty until the owner explicitly creates a plan.
  useEffect(() => {
    if (!user || plansResolution !== "success" || selectedPlanId !== null) return;
    const active = plans.find((p) => p.status === "active") ?? plans[0];
    if (active) {
      setSelectedPlanId(active.id);
      setSelectedWeekIndex(currentWeekIndex(active));
    }
  }, [user, plansResolution, plans, selectedPlanId]);

  const loading = plansLoading || plansResolution === "loading";
  const plansReady = plansResolution === "success";
  useClientPerformanceMark("training:plans:usable", plansReady, {
    measureFrom: "training:auth-ready",
    measureName: "training:plans:usable-duration",
  });
  useClientPerformanceMark("training:plans:data-ready", plansReady, {
    detail: { cacheSource: "app-data" },
  });

  function currentWeekIndex(plan: Plan): number {
    // Inactive / template plans always open at Week 1 — users editing a
    // template or browsing an archived plan want to see the start, not a
    // computed "current week" that's meaningless for an unstarted plan.
    // Only active plans auto-jump to the week containing today's date.
    if (plan.status !== "active") return 0;
    const diff = planWeekIndexFor(plan.startDate, new Date());
    // Clamp: today before startDate → 0; today after last week → last week.
    return Math.max(0, Math.min(diff, plan.weeks.length - 1));
  }

  // ── Plan-level actions ────────────────────────────────────────────────────

  async function handleSetActive(planId: string) {
    if (!user || saving) return;
    setSaving(true);
    try {
      await setActivePlan(user.uid, planId, plans);
      await refreshPlans({ afterMutation: true });
    } finally {
      setSaving(false);
    }
  }

  async function handleCreate() {
    if (!user || !nameInput.trim() || !startDateInput || !endDateInput) return;
    if (!pendingPlanType) return;
    setSaving(true);
    try {
      let plan: Plan;
      if (pendingPlanType === "running") {
        // RunningPlan.startDate is Monday-normalized by long-standing
        // contract (see WorkoutPlan below, made consistent as of this
        // session). The date input is free-form, so a non-Monday pick snaps
        // back to that week's Monday. Existing plan documents are untouched.
        const runningStartDate = snapToMonday(startDateInput);
        // Week count is re-derived from the SNAPPED start, not the raw
        // input, for the same reason the workout-plan path below does it:
        // snapping can move the start up to 6 days earlier, and deriving the
        // week count from the raw input could end the plan before the
        // chosen end date.
        const runningWeeks = weeksForSpan(runningStartDate, endDateInput);
        plan = await createPlan<RunningPlan>(user.uid, {
          name: nameInput.trim(),
          planType: "running",
          startDate: runningStartDate,
          status: "draft",
          isActive: false,
          weeks: Array.from({ length: runningWeeks }, (_, i) => ({
            weekNumber: i + 1,
            entries: [],
          })),
        });
      } else {
        // Workout plans are Monday-normalized on creation (same contract
        // RunningPlan.startDate carries), so week N of the plan always lines up
        // with a Mon–Sun calendar week and the /dashboard week tiles agree with
        // the calendar. The date input is free-form, so a Wednesday pick snaps
        // back to that week's Monday. Existing plan documents are untouched.
        const workoutStartDate = snapToMonday(startDateInput);
        // Week count is re-derived from the SNAPPED start, not the raw input:
        // snapping moves the start up to 6 days earlier, and deriving the
        // week count from the raw input could end the plan before the end
        // date the user picked.
        const workoutWeeks = weeksForSpan(workoutStartDate, endDateInput);
        plan = await createPlan<WorkoutPlan>(user.uid, {
          name: nameInput.trim(),
          planType: "workout",
          startDate: workoutStartDate,
          status: "draft",
          isActive: false,
          weeks: Array.from({ length: workoutWeeks }, (_, i) => ({
            weekNumber: i + 1,
            entries: [],
          })),
        });
      }
      await refreshPlans({ afterMutation: true });
      setSelectedPlanId(plan.id);
      setSelectedWeekIndex(0);
      setMobileView("detail");
      setShowCreateModal(false);
      setPendingPlanType(null);
      setNameInput("");
      setStartDateInput("");
      setEndDateInput("");
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyRunningPlan() {
    if (!user || !selectedPlan || !isRunningPlan(selectedPlan)) return;
    const name = copyRunningPlanName.trim();
    if (!name) return;
    setSaving(true);
    try {
      const plan = await createPlan<RunningPlan>(
        user.uid,
        deepCopyRunningPlan(selectedPlan, name)
      );
      await refreshPlans({ afterMutation: true });
      setSelectedPlanId(plan.id);
      setShowCopyRunningPlanModal(false);
      setCopyRunningPlanName("");
      setCopyPlanFlash(`✓ Copied as "${plan.name}"`);
      setTimeout(() => setCopyPlanFlash(null), 3000);
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyWorkoutPlan(newName: string, startIso: string) {
    if (!user || !selectedPlan || !isWorkoutPlan(selectedPlan)) return;
    const plan = await createPlan<WorkoutPlan>(
      user.uid,
      copyPlanWithNewStart(selectedPlan, newName, startIso) as Omit<
        WorkoutPlan,
        "id" | "createdAt" | "updatedAt"
      >
    );
    await refreshPlans({ afterMutation: true });
    setSelectedPlanId(plan.id);
    setCopyPlanFlash(`✓ Copied as "${plan.name}"`);
    setTimeout(() => setCopyPlanFlash(null), 3000);
  }

  /** Persist updates to a Workout plan from CrossTrainingPlanDetail. */
  async function handleCrossTrainingUpdate(updated: WorkoutPlan) {
    if (!user) throw new Error("Sign in before saving a plan.");
    const saved = await updatePlan(user.uid, updated);
    patchPlan(saved);
  }

  /**
   * Persist updates to a Running plan from the in-place RunningPlanDetail.
   * Done writes the complete local draft once, then publishes that saved plan
   * directly into shared state without a collection-wide loading transition.
   */
  async function handleRunningPlanUpdate(updated: RunningPlan) {
    if (!user) throw new Error("Sign in before saving a plan.");
    const saved = await updatePlan(user.uid, updated);
    patchPlan(saved);
  }

  /** Copy the selected running plan under a given name (RunningPlanDetail modal). */
  async function handleCopyRunningPlanNamed(newName: string, startIso: string) {
    if (!user || !selectedPlan || !isRunningPlan(selectedPlan)) return;
    const plan = await createPlan<RunningPlan>(
      user.uid,
      copyPlanWithNewStart(selectedPlan, newName, startIso) as Omit<
        RunningPlan,
        "id" | "createdAt" | "updatedAt"
      >
    );
    await refreshPlans({ afterMutation: true });
    setSelectedPlanId(plan.id);
    setCopyPlanFlash(`✓ Copied as "${plan.name}"`);
    setTimeout(() => setCopyPlanFlash(null), 3000);
  }

  async function handleRename() {
    if (!user || !selectedPlan || !nameInput.trim()) return;
    setSaving(true);
    try {
      const updated = { ...selectedPlan, name: nameInput.trim() };
      await updatePlan(user.uid, updated);
      await refreshPlans({ afterMutation: true });
      setShowRenameModal(false);
      setNameInput("");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!user || !selectedPlan) return;
    setSaving(true);
    try {
      await deletePlan(user.uid, selectedPlan.id);
      const remaining = plans.filter((p) => p.id !== selectedPlan.id);
      setSelectedPlanId(remaining[0]?.id ?? null);
      await refreshPlans({ afterMutation: true });
      setConfirmDelete(false);
    } finally {
      setSaving(false);
    }
  }


  function openTypePicker() {
    setShowTypePicker(true);
  }

  function openCreateModalForType(type: PlanType) {
    const nm = nextMonday();
    const defaultWeeks = type === "running" ? 13 : 8;
    setPendingPlanType(type);
    setNameInput("");
    setStartDateInput(nm);
    setEndDateInput(endDateForWeeks(nm, defaultWeeks));
    setShowTypePicker(false);
    setShowCreateModal(true);
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (loading && plans.length === 0 && pageView !== "calendar") {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (plansResolution === "error" && plans.length === 0 && pageView !== "calendar") {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <p className="text-sm text-danger" role="alert">
          Plans could not be loaded.
        </p>
        <button
          type="button"
          onClick={() => void refreshPlans()}
          className="text-sm font-medium text-primary"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-[calc(100vh-4rem)] overflow-hidden">
      {/* ── Tab toggle ──────────────────────────────────────────────────── */}
      <div className="px-4 py-2 border-b border-border bg-card shrink-0 flex items-center gap-2">
        {(["plans", "calendar", "goals"] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={pageView === v}
            onClick={() => {
              if (pageView === v) return;
              runWithEditGuard(() => {
                if (v === "calendar" && fromCalendar) setFromCalendar(false);
                else if (!fromCalendar) setCalendarReturn(undefined);
                setPageView(v);
              });
            }}
            className={`px-4 py-1.5 rounded-full text-sm font-medium transition-colors capitalize ${
              pageView === v
                ? "bg-primary text-white"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {v === "plans" ? "Plans" : v === "calendar" ? "Calendar" : "Goals"}
          </button>
        ))}
        {fromCalendar && pageView === "plans" && (
          <button type="button" className="ml-auto text-xs font-medium text-primary" onClick={() =>
            runWithEditGuard(() => {
              setFromCalendar(false);
              setPageView("calendar");
            })}>Back to Calendar</button>
        )}
      </div>

      {plansResolution === "error" && (plans.length > 0 || pageView === "calendar") && (
        <div
          className="px-4 py-2 border-b border-danger/20 bg-danger/5 text-xs text-danger"
          role="alert"
        >
          {plans.length > 0
            ? "Plans could not be refreshed. Your last loaded plans are still shown."
            : "Planned sessions could not be loaded."}
        </div>
      )}

      {pageView === "calendar" ? (
        <CalendarView
          plans={plans.filter(
            (p): p is RunningPlan | WorkoutPlan =>
              isRunningPlan(p) || isWorkoutPlan(p)
          )}
          actualWorkouts={activities}
          races={races}
          recordings={recordings}
          pending={loading || racesResolution === "loading"}
          racesUnavailable={racesResolution === "error"}
          initialReturn={calendarReturn}
          onOpenPlan={(planId, weekIndex, origin) => {
            setCalendarReturn(origin);
            setFromCalendar(true);
            setSelectedPlanId(planId);
            setSelectedWeekIndex(weekIndex);
            setMobileView("detail");
            setPageView("plans");
          }}
          userId={user?.uid ?? null}
          overrides={overrides}
          maxHr={maxHr}
          restingHr={restingHr}
          onWorkoutExcludeChange={(workoutId, persisted) => {
            patchOverrides((previous) => withPersistedOverride(previous, workoutId, persisted));
          }}
        />
      ) : pageView === "goals" ? (
        <GoalsTab
          uid={user?.uid ?? null}
          goals={goals}
          loading={goalsLoading}
          runs={goalRuns}
          onChanged={refreshGoals}
        />
      ) : (
      <div className="flex flex-1 overflow-hidden">
      {/* ── Left Panel: Plan List ────────────────────────────────────────── */}
      <div className={`${mobileView === "detail" ? "hidden lg:flex" : "flex"} w-full lg:w-64 shrink-0 border-r border-border bg-card flex-col`}>
        <div className="p-4 border-b border-border flex items-center justify-between">
          <h2 className="font-semibold text-textPrimary">Plans &amp; Goals</h2>
          <button
            onClick={() => runWithEditGuard(openTypePicker)}
            className="p-1.5 rounded-lg hover:bg-surface text-textSecondary hover:text-primary"
            title="New plan"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-2">
          <PlanGroup
            title="Running Plans"
            plans={runningPlans}
            emptyLabel="No running plans"
            selectedPlanId={selectedPlanId}
            onSelect={selectPlan}
          />
          <PlanGroup
            title="Workout Plans"
            plans={workoutPlans}
            emptyLabel="No workout plans"
            topBorder
            selectedPlanId={selectedPlanId}
            onSelect={selectPlan}
          />
        </div>
      </div>

      {/* ── Right Panel ─────────────────────────────────────────────────── */}
      <div className={`${mobileView === "list" ? "hidden lg:flex" : "flex"} flex-1 flex-col overflow-hidden`}>
        {/* Mobile back button (always available when a plan is selected) */}
        {selectedPlan && (
          <div className="lg:hidden px-6 pt-4 pb-0 bg-card border-b border-transparent">
            <button
              onClick={() =>
                runWithEditGuard(() => setMobileView("list"))
              }
              className="text-sm text-primary mb-4 flex items-center gap-1"
            >
              ← Back to Plans
            </button>
          </div>
        )}

        {/* Workout plan detail */}
        {selectedPlan && isWorkoutPlan(selectedPlan) && (
          <CrossTrainingPlanDetail
            key={selectedPlan.id}
            plan={selectedPlan}
            onUpdate={handleCrossTrainingUpdate}
            onDelete={async () => {
              if (!user) return;
              setSaving(true);
              try {
                await deletePlan(user.uid, selectedPlan.id);
                const remaining = plans.filter((p) => p.id !== selectedPlan.id);
                setSelectedPlanId(remaining[0]?.id ?? null);
                await refreshPlans({ afterMutation: true });
              } finally {
                setSaving(false);
              }
            }}
            onSetActive={() => handleSetActive(selectedPlan.id)}
            onCopyPlan={handleCopyWorkoutPlan}
            saving={saving}
            linkedRaceDate={selectedRaceDate}
            onExport={() => setShowExportModal(true)}
            onEditSessionChange={handleEditSessionChange}
          />
        )}

        {/* Orphaned legacy Pilates plan — unsupported message */}
        {selectedPlan && isLegacyPilatesPlan(selectedPlan) && (
          <div className="flex-1 flex flex-col">
            <div className="px-6 py-4 border-b border-border bg-card flex items-start gap-4">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-3 flex-wrap">
                  <h1 className="text-lg font-bold text-textPrimary truncate">
                    {selectedPlan.name}
                  </h1>
                  <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-warning/15 text-warning">
                    Unsupported
                  </span>
                </div>
              </div>
              <button
                onClick={async () => {
                  if (!user) return;
                  setSaving(true);
                  try {
                    await deletePlan(user.uid, selectedPlan.id);
                    const remaining = plans.filter((p) => p.id !== selectedPlan.id);
                    setSelectedPlanId(remaining[0]?.id ?? null);
                    await refreshPlans({ afterMutation: true });
                  } finally {
                    setSaving(false);
                  }
                }}
                disabled={saving}
                className="p-1.5 rounded-lg hover:bg-red-50 text-textSecondary hover:text-danger disabled:opacity-50 shrink-0"
                title="Delete plan"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 flex items-center justify-center p-6">
              <div className="max-w-md text-center">
                <AlertCircle className="w-10 h-10 text-warning mx-auto mb-3" />
                <p className="text-sm text-textPrimary font-medium mb-2">
                  This plan type is no longer supported
                </p>
                <p className="text-sm text-textSecondary">
                  Pilates plans have been merged into Workout plans. Please delete
                  this plan and recreate it as a Workout plan with duration-only
                  sessions.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Running plan detail — in-place editor. Keyed by plan id + the
            page-level selected week so a calendar deep-link (which sets
            selectedWeekIndex) remounts onto its target week; normal in-editor
            pagination doesn't touch selectedWeekIndex, so it never remounts. */}
        {selectedRunningPlan ? (
          <RunningPlanDetail
            key={`${selectedRunningPlan.id}-${selectedWeekIndex}`}
            plan={selectedRunningPlan}
            activities={activities}
            initialWeekIndex={selectedWeekIndex}
            onUpdate={handleRunningPlanUpdate}
            onDelete={async () => {
              if (!user) return;
              setSaving(true);
              try {
                await deletePlan(user.uid, selectedRunningPlan.id);
                const remaining = plans.filter(
                  (p) => p.id !== selectedRunningPlan.id
                );
                setSelectedPlanId(remaining[0]?.id ?? null);
                await refreshPlans({ afterMutation: true });
              } finally {
                setSaving(false);
              }
            }}
            onSetActive={() => handleSetActive(selectedRunningPlan.id)}
            onCopyPlan={handleCopyRunningPlanNamed}
            onExport={() => setShowExportModal(true)}
            linkedRaceDate={selectedRaceDate}
            onEditSessionChange={handleEditSessionChange}
          />
        ) : !selectedPlan ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <p className="text-textSecondary mb-4">
                No training plan selected.
              </p>
              <button
                onClick={() => runWithEditGuard(openTypePicker)}
                className="px-4 py-2 bg-primary text-white text-sm font-medium rounded-xl hover:bg-primary/90"
              >
                Create a plan
              </button>
            </div>
          </div>
        ) : null}
      </div>
      </div>
      )}

      {/* ── Modals ─────────────────────────────────────────────────────── */}

      <ConfirmDialog
        isOpen={confirmDiscardNavigation}
        title="Discard plan changes?"
        message="This plan has changes that haven't been saved. Continue without saving them?"
        confirmLabel="Discard & Continue"
        confirmVariant="danger"
        onConfirm={() => {
          const action = pendingPageActionRef.current;
          pendingPageActionRef.current = null;
          discardEditSessionRef.current?.();
          discardEditSessionRef.current = null;
          setConfirmDiscardNavigation(false);
          setEditSession({ planId: null, isEditing: false, isDirty: false });
          action?.();
        }}
        onCancel={() => {
          pendingPageActionRef.current = null;
          setConfirmDiscardNavigation(false);
        }}
      />

      {/* Type picker — opened first when user clicks + */}
      {showTypePicker && (
        <Modal
          title="New Plan"
          onClose={() => setShowTypePicker(false)}
        >
          <p className="text-sm text-textSecondary mb-4">
            What kind of plan would you like to create?
          </p>
          <div className="flex flex-col gap-2">
            <button
              onClick={() => openCreateModalForType("running")}
              className="flex items-center gap-3 p-3 rounded-xl border border-border hover:border-primary hover:bg-primary/5 transition-colors text-left"
            >
              <Footprints className="w-5 h-5 text-primary shrink-0" />
              <div>
                <div className="text-sm font-semibold text-textPrimary">
                  Running Plan
                </div>
                <div className="text-xs text-textSecondary">
                  Track planned runs with distance and pace
                </div>
              </div>
            </button>
            <button
              onClick={() => openCreateModalForType("workout")}
              className="flex items-center gap-3 p-3 rounded-xl border border-border hover:border-purple-400 hover:bg-purple-50 transition-colors text-left"
            >
              <Dumbbell className="w-5 h-5 text-purple-600 shrink-0" />
              <div>
                <div className="text-sm font-semibold text-textPrimary">
                  Workout Plan
                </div>
                <div className="text-xs text-textSecondary">
                  Strength, HIIT, OTF, pilates, yoga — exercises or duration
                </div>
              </div>
            </button>
          </div>
        </Modal>
      )}

      {showCreateModal && (() => {
        const startD = startDateInput
          ? new Date(startDateInput + "T00:00:00")
          : null;
        const endD = endDateInput
          ? new Date(endDateInput + "T00:00:00")
          : null;
        // Preserve the original display behavior: only show a count when the
        // end is strictly after the start (else null → hidden). The positive
        // branch matches weeksForSpan exactly for any end > start span.
        const numWeeks =
          startD && endD && endD > startD
            ? weeksForSpan(startDateInput, endDateInput)
            : null;
        const fmtDate = (d: Date) =>
          d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

        return (
          <Modal
            title={
              pendingPlanType === "workout"
                ? "New Workout Plan"
                : "New Running Plan"
            }
            onClose={() => {
              setShowCreateModal(false);
              setPendingPlanType(null);
            }}
            onSave={handleCreate}
            saveLabel="Create"
          >
            <div className="space-y-3">
              <div>
                <label className="text-sm font-medium text-textPrimary block mb-1">
                  Plan Name <span className="text-danger">*</span>
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder={
                    pendingPlanType === "workout"
                      ? "e.g. Off-season Strength"
                      : "e.g. Fall Marathon 2026"
                  }
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
                  autoFocus
                />
              </div>
              <div>
                <label className="text-sm font-medium text-textPrimary block mb-1">
                  Start Date <span className="text-danger">*</span>
                </label>
                <input
                  type="date"
                  value={startDateInput}
                  onChange={(e) => setStartDateInput(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-textPrimary block mb-1">
                  End Date <span className="text-danger">*</span>
                </label>
                <input
                  type="date"
                  value={endDateInput}
                  onChange={(e) => setEndDateInput(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
                />
                {numWeeks !== null && startD && endD && (
                  <p className="text-xs text-textSecondary mt-1">
                    {numWeeks} week{numWeeks !== 1 ? "s" : ""} (
                    {fmtDate(startD)} – {fmtDate(endD)})
                  </p>
                )}
              </div>
            </div>
          </Modal>
        );
      })()}

      {showRenameModal && (
        <Modal
          title="Rename Plan"
          onClose={() => setShowRenameModal(false)}
          onSave={handleRename}
        >
          <input
            type="text"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary"
            autoFocus
          />
        </Modal>
      )}

      <ConfirmDialog
        isOpen={confirmDelete}
        title="Delete this plan?"
        message="This will permanently delete the plan and all its workouts."
        confirmLabel="Delete Plan"
        confirmVariant="danger"
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
        loading={saving}
      />

      {/* Copy running plan modal */}
      {showCopyRunningPlanModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setShowCopyRunningPlanModal(false);
          }}
        >
          <div className="bg-card rounded-2xl shadow-xl border border-border w-full max-w-xs p-5">
            <h3 className="font-bold text-textPrimary text-sm mb-4">Copy plan</h3>
            <label className="block text-xs font-semibold text-textSecondary mb-1.5">
              New plan name
            </label>
            <input
              type="text"
              value={copyRunningPlanName}
              onChange={(e) => setCopyRunningPlanName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCopyRunningPlan();
                if (e.key === "Escape" && !saving) setShowCopyRunningPlanModal(false);
              }}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-card text-textPrimary mb-4"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowCopyRunningPlanModal(false)}
                disabled={saving}
                className="px-4 py-2 rounded-xl border border-border text-sm text-textSecondary hover:bg-surface transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleCopyRunningPlan()}
                disabled={!copyRunningPlanName.trim() || saving}
                className="px-4 py-2 rounded-xl bg-primary text-white text-sm font-medium hover:bg-primary/90 disabled:opacity-40 transition-colors"
              >
                {saving ? "Copying…" : "Copy plan"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Calendar (.ics) export modal — runningPlans already filtered above */}
      <PlanExportModal
        open={showExportModal}
        onClose={() => setShowExportModal(false)}
        allPlans={plans}
        initialPlanId={selectedPlanId ?? undefined}
      />

      {/* Copy plan success flash (running plans — shown in header area) */}
      {copyPlanFlash && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-success text-white text-sm font-medium px-4 py-2 rounded-xl shadow-lg">
          {copyPlanFlash}
        </div>
      )}
    </div>
  );
}
