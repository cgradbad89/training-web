"use client";

import { ActionDialog } from "@/components/ui/redesign/ActionDialog";
import { useSearchParams } from "next/navigation";
import { parseActivityWeek } from "@/utils/reporting/activityWeek";
import { Suspense, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PlanDiscardDialog } from "@/components/ui/redesign/PlanDiscardDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CrossTrainingPlanDetail } from "@/components/CrossTrainingPlanDetail";
import { RunningPlanDetail } from "@/components/RunningPlanDetail";
import { PlanExportModal } from "@/components/PlanExportModal";
import { planSource, usePlanDraftMemory } from "@/contexts/PlanDraftContext";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import {
  createPlan,
  updatePlan,
  deletePlan,
  setActivePlan,
  mutatePlanInTransaction,
  planCompletionPatch,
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
import { buildCalendarEvents } from "@/utils/planCalendar";
import { selectRuns } from "@/utils/runSelection";
import {
  type Plan,
  type PlanType,
  type RunningPlan,
  type WorkoutPlan,
  isRunningPlan,
  isWorkoutPlan,
  isLegacyPilatesPlan,
  groupPlansByStatus,
} from "@/types/plan";
import {
  ChevronRight,
  ChevronLeft,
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
      aria-controls="selected-plan"
      className={`@container flex w-full items-center gap-3 rounded-xl p-3 text-left transition-colors ${isSelected
        ? "bg-primary/10 text-primary" : "text-textPrimary hover:bg-surface"}`}
    >
      {/* The type icon repeats the type label, so very narrow rows (200 % text
          on a phone) drop it rather than splitting the plan name. */}
      <span aria-hidden="true" className={`hidden size-9 shrink-0 place-items-center rounded-xl @min-[11rem]:grid ${isRunningPlan(plan)
        ? "bg-primary/10 text-primary" : "bg-violet-500/10 text-violet-700 dark:text-violet-300"}`}>
        <Icon size={18} />
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-semibold [overflow-wrap:break-word]">{plan.name}</div>
        <div className="text-xs text-textSecondary mt-0.5">
          {plan.weeks.length} {plan.weeks.length === 1 ? "week" : "weeks"} · {typeLabel}
          {Number.isFinite(start.getTime()) && (
            <span> · {start.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
          )}
          {isRunningPlan(plan) && plan.isBuiltInDefault && (
            <span className="ml-1.5 text-warning">Template</span>
          )}
        </div>
      </div>
      {plan.status === "completed" && (
        <Check className="w-3.5 h-3.5 shrink-0 text-textSecondary" aria-label="Completed" />
      )}
      <ChevronRight className="w-4 h-4 shrink-0 text-textSecondary" />
    </button>
  );
}

const planStatuses = ["active", "draft", "completed"] as const;

function PlanSelector({ plans, selectedPlanId, onSelect }: {
  plans: Plan[];
  selectedPlanId: string | null;
  onSelect: (plan: Plan) => void;
}) {
  const groups = groupPlansByStatus(plans);
  if (!plans.length) return <p className="p-4 text-sm text-textSecondary">No running plans or workout plans yet.</p>;
  return planStatuses.map((status) => (
    <section key={status} aria-labelledby={`plans-${status}`}
      className="rounded-2xl border border-border bg-card p-4">
      <h2 id={`plans-${status}`} className="mb-3 font-bold text-textPrimary">{status[0].toUpperCase() + status.slice(1)}</h2>
      <div className="grid gap-2">
        {groups[status].map((plan) => (
          <SidebarPlanItem key={plan.id} plan={plan} isSelected={plan.id === selectedPlanId}
            onSelect={() => onSelect(plan)} />
        ))}
        {!groups[status].length && <p className="text-sm text-textSecondary">No {status} plans</p>}
      </div>
    </section>
  ));
}

// ─── Modal wrapper ────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  onSave,
  saveLabel = "Save",
  busy = false,
  children,
}: {
  title: string;
  onClose: () => void;
  onSave?: () => void;
  saveLabel?: string;
  busy?: boolean;
  children: React.ReactNode;
}) {
  return (
    <ActionDialog title={title} busy={busy} onClose={onClose}>
      <div className="bg-card rounded-2xl shadow-xl w-full max-w-sm max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10">
          <button disabled={busy} onClick={onClose} className="text-sm text-textSecondary">
            Cancel
          </button>
          <h3 className="text-sm font-semibold text-textPrimary">{title}</h3>
          {onSave ? (
            <button disabled={busy} onClick={onSave} className="text-sm font-semibold text-primary">
              {saveLabel}
            </button>
          ) : (
            <div className="w-12" />
          )}
        </div>
        <div className="overflow-y-auto flex-1 p-5">{children}</div>
      </div>
    </ActionDialog>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function PlansPage() {
  return <Suspense fallback={<p role="status">Loading plans…</p>}><PlansContent /></Suspense>;
}

function PlansContent() {
  const calendarParam = useSearchParams()?.get("calendar");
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

  const { edit: unsaved, memory } = usePlanDraftMemory();
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [selectedWeekIndex, setSelectedWeekIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const selector = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const selectionOrigin = useRef<number | null>(null);
  const [calendarReturn, setCalendarReturn] = useState<CalendarReturn | undefined>(() =>
    readActivityReportReturn<CalendarReturnScope>("/plans", user?.uid ?? null));
  const [calendarAnchor] = useState(() => parseActivityWeek(calendarParam) ?? undefined);
  const [pageView, setPageView] = useState<"plans" | "calendar" | "goals">(!unsaved && (calendarReturn || calendarAnchor) ? "calendar" : "plans");
  const [fromCalendar, setFromCalendar] = useState(false);
  // Phones drill down from the plan cards into one plan (no compressed sidebar).
  const [mobileDetail, setMobileDetail] = useState(false);
  const recordings = workoutsLoading || workoutsResolution === "loading" || overridesResolution === "loading"
    ? "loading" : workoutsResolution === "error" || overridesResolution === "error" ? "error" : "ready";
  const [editSession, setEditSession] = useState({
    planId: null as string | null,
    isEditing: false,
    isDirty: false,
    saving: false,
  });
  const [confirmDiscardNavigation, setConfirmDiscardNavigation] =
    useState(false);
  const pendingPageActionRef = useRef<(() => void) | null>(null);
  const discardEditSessionRef = useRef<(() => void) | null>(null);

  // Goals data — hook called unconditionally (before any early return).
  const {
    goals,
    loading: goalsLoading,
    error: goalsError,
    refresh: refreshGoals,
  } = useGoals(user?.uid ?? null);

  const [showTypePicker, setShowTypePicker] = useState(false);
  const [pendingPlanType, setPendingPlanType] = useState<PlanType | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [renameError, setRenameError] = useState("");
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [nameInput, setNameInput] = useState("");
  const [startDateInput, setStartDateInput] = useState("");
  const [endDateInput, setEndDateInput] = useState("");

  // Copy plan modal (running plans — workout plan copy is handled inside CrossTrainingPlanDetail)
  const [showCopyRunningPlanModal, setShowCopyRunningPlanModal] = useState(false);
  const [copyRunningPlanName, setCopyRunningPlanName] = useState("");
  const [copyPlanFlash, setCopyPlanFlash] = useState<string | null>(null);
  const [deletedPlanNotice, setDeletedPlanNotice] = useState<string | null>(null);

  // Calendar (.ics) export modal — lifted here since `plans` lives on the page.
  const [showExportModal, setShowExportModal] = useState(false);

  const handleEditSessionChange = useCallback(
    (
      planId: string,
      isEditing: boolean,
      isDirty: boolean,
      discard: () => void,
      saving = false
    ) => {
      discardEditSessionRef.current = isEditing ? discard : null;
      setEditSession({ planId, isEditing, isDirty, saving });
    },
    []
  );

  function runWithEditGuard(action: () => void) {
    if (editSession.saving) return;
    if (editSession.isEditing && editSession.isDirty) {
      pendingPageActionRef.current = action;
      setConfirmDiscardNavigation(true);
      return;
    }
    discardEditSessionRef.current?.();
    discardEditSessionRef.current = null;
    setEditSession({ planId: null, isEditing: false, isDirty: false, saving: false });
    action();
  }

  function revealPlan() {
    selectionOrigin.current = window.scrollY;
    const panel = detail.current;
    panel?.focus({ preventScroll: true });
    // From md up the plan sits beside the list and the page scrolls, so move
    // only when the plan's top has been scrolled past.
    if (panel && window.matchMedia?.("(min-width: 48rem)").matches && panel.getBoundingClientRect().top >= 0) return;
    panel?.scrollIntoView?.({ block: "start" });
  }

  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!pendingFocus.current || pendingFocus.current !== selectedPlanId || !detail.current ||
      !plans.some(plan => plan.id === selectedPlanId)) return;
    pendingFocus.current = null;
    revealPlan();
  }, [plans, selectedPlanId, mobileDetail]);

  function selectPlan(plan: Plan) {
    // The initially selected plan is still a working shortcut to its editor.
    if (plan.id === selectedPlanId) {
      if (mobileDetail) revealPlan();
      else {
        pendingFocus.current = plan.id;
        setMobileDetail(true);
      }
      return;
    }
    runWithEditGuard(() => {
      pendingFocus.current = plan.id;
      setMobileDetail(true);
      setSelectedPlanId(plan.id);
      setSelectedWeekIndex(currentWeekIndex(plan));
    });
  }

  function returnToPlans() {
    if (mobileDetail) {
      setMobileDetail(false);
      const origin = selectionOrigin.current;
      selectionOrigin.current = null;
      requestAnimationFrame(() => {
        const selected = selector.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
        selected?.focus({ preventScroll: true });
        if (origin !== null) window.scrollTo(0, origin);
        selected?.scrollIntoView?.({ block: "nearest" });
      });
      if (!fromCalendar) return;
    }
    if (fromCalendar) {
      setFromCalendar(false);
      requestAnimationFrame(() => selector.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus());
      return;
    }
    const selected = selector.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!selected) return;
    selected.focus({ preventScroll: true });
    if (selectionOrigin.current !== null) window.scrollTo(0, selectionOrigin.current);
    selected.scrollIntoView?.({ block: "nearest" });
    selectionOrigin.current = null;
  }

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) ?? null;
  const matchedEntryIds = useMemo(() => {
    if (recordings !== "ready" || !selectedPlan || !isWorkoutPlan(selectedPlan) ||
        selectedPlan.status !== "active") return undefined;
    const events = buildCalendarEvents(plans.filter(isWorkoutPlan), activities, overrides,
      { includeActualOnly: true, includeWorkoutRecordings: true });
    return new Set(events.flatMap(event => event.kind === "planned-workout" && event.activity &&
      event.planId === selectedPlan.id ? [event.entryId] : []));
  }, [recordings, selectedPlan, plans, activities, overrides]);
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

  // ── Load ──────────────────────────────────────────────────────────────────
  // Plans, workouts, and races come from AppDataContext (fetched once at the
  // app layout). The plan shell can render before workout/race enrichment is
  // ready; those arrays update the selected detail progressively.

  // Select as soon as the primary plans query provides a plan. Do not wait for
  // any enrichment work, and never replace an existing selection. Empty
  // accounts stay empty until the owner explicitly creates a plan.
  useEffect(() => {
    if (!user || plansResolution !== "success" || selectedPlanId !== null) return;
    const restored = unsaved && plans.find(p => p.id === unsaved.draft.id && planSource(p) === unsaved.source);
    const active = restored ?? plans.find((p) => p.status === "active") ?? plans[0];
    if (active) {
      setSelectedPlanId(active.id);
      setSelectedWeekIndex(currentWeekIndex(active));
    }
  }, [user, plansResolution, plans, selectedPlanId, unsaved]);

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
      pendingFocus.current = plan.id;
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

  // Both editors use the same transport. A view-mode workout action also
  // has to respect an earlier Done, even if the plan was replaced meanwhile.
  async function handlePlanUpdate(updated: RunningPlan | WorkoutPlan) {
    if (!user) throw new Error("Sign in before saving a plan.");
    if (!selectedPlan || selectedPlan.id !== updated.id) throw new Error("Plan selection changed.");
    const slot = memory.claim(selectedPlan);
    if (!slot) throw new Error("An earlier plan save is still pending.");
    try {
      const saved = await updatePlan(user.uid, updated, selectedPlan);
      if (memory.pendingFor(updated.id) !== slot) return;
      const current = memory.read();
      if (slot.edit ? current !== slot.edit : current?.draft.id === updated.id) return;
      patchPlan(saved, selectedPlan);
    } finally {
      // Draft writes stay reserved until the editor settles success or error.
      if (!slot.edit) memory.releaseAction(updated.id, slot);
    }
  }

  /**
   * Complete Plan outside edit mode. Writes the latest stored copy, never the
   * one loaded with the page, under the same pending-save guard as Done.
   */
  async function handlePlanComplete(planId: string): Promise<void> {
    if (!user) throw new Error("Sign in before saving a plan.");
    const shown = plans.find((p) => p.id === planId);
    if (!shown) throw new Error("Plan selection changed.");
    const slot = saving || memory.pendingFor(planId) ? null : memory.claim(shown);
    if (!slot) throw new Error("An earlier plan save is still pending.");
    setDeletedPlanNotice(null);
    try {
      const patch = planCompletionPatch("complete");
      const result = await mutatePlanInTransaction(user.uid, planId, latest =>
        latest.planType !== shown.planType ? null :
        latest.status === "completed" ? latest : { ...latest, ...patch });
      if (result.status === "missing") {
        // Writing would recreate a plan that was deleted elsewhere.
        setDeletedPlanNotice(`"${shown.name}" no longer exists, so it was not completed.`);
        const next = plans.find((p) => p.id !== planId)?.id ?? null;
        setSelectedPlanId((current) => (current === planId ? next : current));
        await refreshPlans({ afterMutation: true });
        return;
      }
      if (result.status === "rejected") throw Error(result.reason);
      patchPlan(result.plan, shown);
      void refreshPlans({ afterMutation: true });
    } catch {
      throw Error("Plan completion was not saved. Check your connection and try again.");
    } finally {
      memory.releaseAction(planId, slot);
    }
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
      await updatePlan(user.uid, updated, selectedPlan);
      await refreshPlans({ afterMutation: true });
      setShowRenameModal(false);
      setNameInput("");
      setRenameError("");
    } catch {
      setRenameError("Name not saved. Check the latest plan and try again.");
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
    <div className={`flex flex-col gap-4 ${pageView === "plans" ? "md:min-h-[38rem]" : "h-[calc(100vh-4rem)] overflow-hidden"}`}>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Plans &amp; Goals</h1>
        {pageView === "plans" && (
          <button type="button" title="New plan" disabled={editSession.saving} onClick={() => runWithEditGuard(openTypePicker)}
            className="flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-semibold text-[color:var(--tw-card)]">
            <Plus size={16} /> New plan
          </button>
        )}
      </header>
      <div role="group" aria-label="Plan views" className="flex shrink-0 flex-wrap gap-1 rounded-xl border border-border bg-card p-1 md:self-start">
        {(["plans", "calendar", "goals"] as const).map((v) => (
          <button
            key={v}
            type="button"
            disabled={editSession.saving}
            aria-pressed={pageView === v}
            onClick={() => {
              if (pageView === v) return;
              runWithEditGuard(() => {
                if (v === "calendar" && fromCalendar) setFromCalendar(false);
                else if (!fromCalendar) setCalendarReturn(undefined);
                setPageView(v);
              });
            }}
            className={`min-h-11 flex-auto rounded-lg px-4 text-sm font-semibold transition-colors capitalize md:min-w-26 ${
              pageView === v
                ? "bg-primary/10 text-primary"
                : "text-textSecondary hover:text-textPrimary"
            }`}
          >
            {v === "plans" ? "Plans" : v === "calendar" ? "Calendar" : "Goals"}
          </button>
        ))}
        {fromCalendar && pageView === "plans" && (
          <button type="button" className="col-span-full min-h-11 text-sm font-semibold text-primary" onClick={() =>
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

      {deletedPlanNotice && (
        <div className="px-4 py-2 border-b border-danger/20 bg-danger/5 text-xs text-danger" role="alert">
          {deletedPlanNotice}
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
          initialAnchor={calendarAnchor}
          initialReturn={calendarReturn}
          onOpenPlan={(planId, weekIndex, origin) => {
            setCalendarReturn(origin);
            setFromCalendar(true);
            setSelectedPlanId(planId);
            setSelectedWeekIndex(weekIndex);
            selectionOrigin.current = null;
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
          ready={recordings === "ready"}
          loadError={goalsError}
          onChanged={refreshGoals}
        />
      ) : (
      <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
        <div ref={selector} className={`${fromCalendar || (mobileDetail && selectedPlan) ? "hidden md:flex" : "flex"} min-w-0 flex-col gap-4 md:w-[min(14rem,40%)] md:shrink-0 md:overflow-y-auto xl:w-[min(20rem,30%)]`}>
          <PlanSelector plans={plans} selectedPlanId={selectedPlanId} onSelect={selectPlan} />
        </div>
        <div ref={detail} tabIndex={-1} id="selected-plan" role="region"
          aria-label={selectedPlan?.name ?? "Plan details"}
          className={`${selectedPlan && !mobileDetail && !fromCalendar ? "max-md:hidden" : "flex"} min-w-0 scroll-mt-16 flex-col rounded-2xl border border-border bg-card max-md:min-h-44 md:flex md:flex-1 md:overflow-y-auto`}>
          {selectedPlan && (
            <button type="button" onClick={() => runWithEditGuard(returnToPlans)}
              className="m-2 mb-0 flex min-h-11 items-center gap-1 self-start rounded-lg px-2 text-sm font-semibold text-primary md:hidden">
              <ChevronLeft aria-hidden size={16} /> All plans
            </button>
          )}

        {/* Workout plan detail */}
        {selectedPlan && isWorkoutPlan(selectedPlan) && (
          <CrossTrainingPlanDetail
            matchedEntryIds={matchedEntryIds}
            initialWeekIndex={selectedWeekIndex}
            key={selectedPlan.id}
            plan={selectedPlan}
            onUpdate={handlePlanUpdate}
            onComplete={() => handlePlanComplete(selectedPlan.id)}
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
                  <h2 className="text-lg font-bold text-textPrimary truncate">
                    {selectedPlan.name}
                  </h2>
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
            recordingsReady={recordings === "ready"}
            initialWeekIndex={selectedWeekIndex}
            onUpdate={handlePlanUpdate}
            onComplete={() => handlePlanComplete(selectedRunningPlan.id)}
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

      <PlanDiscardDialog
        isOpen={confirmDiscardNavigation}
        title="Discard plan changes?"
        message="This plan has changes that haven't been saved. Continue without saving them?"
        confirmLabel="Discard & Continue"
        loading={editSession.saving}
        onConfirm={() => {
          const action = pendingPageActionRef.current;
          pendingPageActionRef.current = null;
          discardEditSessionRef.current?.();
          discardEditSessionRef.current = null;
          setConfirmDiscardNavigation(false);
          setEditSession({ planId: null, isEditing: false, isDirty: false, saving: false });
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
              <Dumbbell className="w-5 h-5 text-chart-secondary shrink-0" />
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
            busy={saving}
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
          busy={saving}
          onSave={handleRename}
        >
          {renameError && <p role="alert" className="text-danger">{renameError}</p>}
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

      {/* Calendar (.ics) export modal */}
      <PlanExportModal
        open={showExportModal}
        onClose={() => setShowExportModal(false)}
        allPlans={plans}
        initialPlanId={selectedPlanId ?? undefined}
      />

      {/* Copy plan success flash (running plans — shown in header area) */}
      {copyPlanFlash && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-[color:var(--color-success-ink-raw)] text-[color:var(--tw-card)] text-sm font-medium px-4 py-2 rounded-xl shadow-lg">
          {copyPlanFlash}
        </div>
      )}
    </div>
  );
}
