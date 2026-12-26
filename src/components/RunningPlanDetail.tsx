"use client";

/**
 * Running plan detail view — rendered INLINE on the Plans page (no route nav).
 *
 * Mirrors CrossTrainingPlanDetail: owns the header (Set Active / Edit Plan↔Done
 * / Copy plan / rename / delete) + a draft edit session, and mounts the shared
 * PlanEditor for the single-week-paginated editing UI. The type-specific row
 * (run-type badge, distance/pace/HR/notes + planMatching status) and the inline
 * EntryForm are supplied via PlanEditorConfig. Done persists the complete draft.
 *
 * Match status (completed/missed/upcoming) is computed with the SAME
 * matchPlanToActual / statusForRunEntry the running view uses — no new logic.
 */

import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePlanNavigation } from "@/contexts/PlanNavigationContext";
import { usePlanDraftEdit } from "@/hooks/usePlanDraftEdit";
import {
  DIRECT_WRITE_LIMIT_MS,
  SAVE_UNCONFIRMED,
  useSaveWithFeedback,
} from "@/hooks/useSaveWithFeedback";
import {
  Pencil,
  Trash2,
  Copy,
  CalendarPlus,
  X,
  Check,
} from "lucide-react";

import {
  type RunningPlan,
  type PlannedRunEntry,
  type PlanRunType,
} from "@/types/plan";
import { type HealthWorkout } from "@/types/healthWorkout";
import { matchPlanToActual, planWeekIndexFor, statusForRunEntry } from "@/utils/planMatching";
import { formatPace, parsePaceString } from "@/utils/pace";
import { deepCopyRunEntry } from "@/utils/planCopy";
import { mergeEditedEntry, type PlannedRunEntryEdits } from "@/utils/planEntryEdit";
import {
  computeWeekHrCounters,
  parseHrTargetInputs,
  resolveHrTarget,
  toLegacyTargetHeartRate,
} from "@/utils/hrTarget";
import { HrTargetChips } from "@/components/plans/HrTargetChips";
import { formatCompletedAt } from "@/utils/planFormat";
import { snapToMonday, upcomingMonday } from "@/utils/planDateEdit";
import { PlanDiscardDialog } from "@/components/ui/redesign/PlanDiscardDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PlanDateEditor } from "@/components/PlanDateEditor";
import { PlanCompletionSummary } from "@/components/PlanCompletionSummary";
import { PlanEditor, PlanWeekMetrics, type PlanEditorConfig } from "@/components/PlanEditor";
import { RunStatusIcon } from "@/components/RunStatusIcon";
import { PlanStatusBadge, planSpanLabel, runDisplayStatus } from "@/components/plans/PlanEntryStatus";
import {
  makeNewRunEntry,
  runningWeekSummaryLabel,
  computeWeekCompletion,
  normalizeScheduledTime,
} from "@/utils/planEditorLogic";

// ─── Constants ────────────────────────────────────────────────────────────────

// TODO: review for dark mode — run-type pills use per-type brand hues
// (Outdoor=green, Treadmill=blue, OTF=orange, LongRun=purple, Rest=gray) as
// visual identifiers, not theme tokens. Needs a dark-mode-aware palette pass.
const RUN_TYPE_STYLES: Record<
  PlanRunType,
  { bg: string; text: string; label: string }
> = {
  outdoor:   { bg: "bg-green-100",  text: "text-green-700",  label: "Outdoor"   },
  treadmill: { bg: "bg-blue-100",   text: "text-blue-700",   label: "Treadmill" },
  otf:       { bg: "bg-orange-100", text: "text-orange-700", label: "OTF"       },
  longRun:   { bg: "bg-purple-100", text: "text-purple-700", label: "Long Run"  },
  rest:      { bg: "bg-gray-100",   text: "text-gray-400",   label: "Rest"      },
};

const RUN_TYPES_OPTIONS: { value: PlanRunType; label: string }[] = [
  { value: "outdoor",   label: "Outdoor"   },
  { value: "treadmill", label: "Treadmill" },
  { value: "otf",       label: "OTF"       },
  { value: "longRun",   label: "Long Run"  },
];

// ─── RunTypeBadge ───────────────────────────────────────────────────────────

function RunTypeBadge({ type }: { type: PlanRunType }) {
  const s = RUN_TYPE_STYLES[type];
  return (
    <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${s.bg} ${s.text}`}>
      {s.label}
    </span>
  );
}

// ─── Entry Form (reproduced from the legacy /edit route) ──────────────────────

interface EntryFormProps {
  initial: Partial<PlannedRunEntry>;
  /** True for a brand-new entry; false when editing a stored one (merge, don't replace). */
  isNew: boolean;
  weekday: number;
  weekIndex: number;
  onSave: (entry: PlannedRunEntry) => void;
  onCancel: () => void;
}

function EntryForm({ initial, isNew, weekday, weekIndex, onSave, onCancel }: EntryFormProps) {
  const initRunType =
    initial.runType && initial.runType !== "rest" ? initial.runType : "outdoor";

  const [runType, setRunType] = useState<PlanRunType>(initRunType);
  const [description, setDescription] = useState(initial.description ?? "");
  // A 0 default (new entry) renders empty so the field reads as blank, not "0".
  const [distanceMiles, setDistanceMiles] = useState(
    initial.distanceMiles ? String(initial.distanceMiles) : ""
  );
  const [paceInput, setPaceInput] = useState(initial.paceTarget ?? "");
  // HR target: two inputs. Blank min + a max = a cap; both blank = no target.
  // Prefilled from the resolved target (structured `targetHr`, else legacy cap).
  const hrFieldId = useId();
  const initialHrTarget = resolveHrTarget(initial);
  const [hrMin, setHrMin] = useState(
    initialHrTarget?.minBpm != null ? String(initialHrTarget.minBpm) : ""
  );
  const [hrMax, setHrMax] = useState(
    initialHrTarget?.maxBpm != null ? String(initialHrTarget.maxBpm) : ""
  );
  const hrParsed = parseHrTargetInputs(hrMin, hrMax);
  const [scheduledTime, setScheduledTime] = useState(initial.scheduledTime ?? "");
  const [notes, setNotes] = useState(initial.notes ?? "");

  function handleSave() {
    const dist = parseFloat(distanceMiles);
    if (isNaN(dist) || dist <= 0) return;
    if (hrParsed.error) return;
    const targetHr = hrParsed.target;

    const parsedPace = parsePaceString(paceInput.trim());
    const paceTarget = parsedPace
      ? formatPace(parsedPace)
      : paceInput.trim() || undefined;

    const edits: PlannedRunEntryEdits = {
      distanceMiles: dist,
      runType,
      paceTarget,
      description: description.trim() || undefined,
      notes: notes.trim() || undefined,
      targetHr,
      targetHeartRate: toLegacyTargetHeartRate(targetHr),
      scheduledTime: normalizeScheduledTime(scheduledTime),
    };

    // Editing a stored entry: merge ONLY the form's fields onto it so fields the
    // form doesn't expose (workoutType, targetPaceSecondsPerMile, dayOfWeek, id,
    // ...) survive the save. The previous wholesale rebuild dropped them.
    if (!isNew && initial.id) {
      onSave(mergeEditedEntry(initial as PlannedRunEntry, edits));
      return;
    }

    // Brand-new entry: unchanged behavior.
    onSave({
      id: initial.id ?? crypto.randomUUID(),
      weekIndex,
      weekday,
      dayOfWeek: weekday - 1,
      ...edits,
      distanceMiles: dist,
    });
  }

  return (
    <div className="bg-surface rounded-xl p-4 mx-4 mb-2 border border-border">
      {/* Run type segmented */}
      <div className="flex rounded-lg border border-border overflow-hidden mb-3">
        {RUN_TYPES_OPTIONS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            onClick={() => setRunType(value)}
            className={`flex-1 py-1.5 text-xs font-semibold transition-colors ${
              runType === value
                ? "bg-primary text-white"
                : "bg-card text-textSecondary hover:bg-surface"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Fields */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-3">
        <div className="md:col-span-2">
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Easy effort with strides"
            className="w-full text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
          />
        </div>
        <div className="flex items-center gap-1">
          <input
            type="number"
            value={distanceMiles}
            onChange={(e) => setDistanceMiles(e.target.value)}
            placeholder="Distance"
            step="0.1"
            min="0"
            className="flex-1 text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
          />
          <span className="text-sm text-textSecondary shrink-0">mi</span>
        </div>
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={paceInput}
            onChange={(e) => setPaceInput(e.target.value)}
            placeholder="M:SS"
            className="flex-1 text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
          />
          <span className="text-sm text-textSecondary shrink-0">/mi</span>
        </div>
        <div className="md:col-span-2">
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-0.5">
              <label htmlFor={`${hrFieldId}-min`} className="text-xs text-textSecondary">
                HR min (bpm)
              </label>
              <input
                id={`${hrFieldId}-min`}
                type="number"
                inputMode="numeric"
                value={hrMin}
                onChange={(e) => setHrMin(e.target.value)}
                placeholder="none"
                min="40"
                max="220"
                step="1"
                aria-invalid={hrParsed.error ? true : undefined}
                aria-describedby={hrParsed.error ? `${hrFieldId}-error` : undefined}
                className="w-full text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
              />
            </div>
            <div className="flex flex-col gap-0.5">
              <label htmlFor={`${hrFieldId}-max`} className="text-xs text-textSecondary">
                HR max (bpm)
              </label>
              <input
                id={`${hrFieldId}-max`}
                type="number"
                inputMode="numeric"
                value={hrMax}
                onChange={(e) => setHrMax(e.target.value)}
                placeholder="e.g. 135"
                min="40"
                max="220"
                step="1"
                aria-invalid={hrParsed.error ? true : undefined}
                aria-describedby={hrParsed.error ? `${hrFieldId}-error` : undefined}
                className="w-full text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
              />
            </div>
          </div>
          <p className="mt-1 text-xs text-textSecondary">
            Max only = a cap (e.g. ≤ 135). Min and max = a range.
          </p>
          {hrParsed.error && (
            <p id={`${hrFieldId}-error`} role="alert" className="mt-1 text-xs text-danger">
              {hrParsed.error}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          <input
            type="time"
            value={scheduledTime}
            onChange={(e) => setScheduledTime(e.target.value)}
            aria-label="Time (optional)"
            className="flex-1 text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
          />
          <span className="text-sm text-textSecondary shrink-0">Time (optional)</span>
        </div>
        <div className="md:col-span-2">
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value.slice(0, 200))}
            placeholder="Notes (optional)"
            className="w-full text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <button
          onClick={onCancel}
          className="flex items-center gap-1 px-3 py-1.5 text-xs text-textSecondary border border-border rounded-lg hover:bg-surface transition-colors"
        >
          <X className="w-3 h-3" /> Cancel
        </button>
        <button
          onClick={handleSave}
          disabled={hrParsed.error != null}
          className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-primary rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Check className="w-3 h-3" /> Apply Entry
        </button>
      </div>
    </div>
  );
}

// ─── Plan detail component ────────────────────────────────────────────────────

interface RunningPlanDetailProps {
  plan: RunningPlan;
  activities: HealthWorkout[];
  recordingsReady?: boolean;
  onUpdate: (updated: RunningPlan) => void | Promise<void>;
  onDelete: () => void;
  onSetActive: () => void;
  /** Complete the plan outside edit mode. Rejects when the write is not confirmed. */
  onComplete?: () => Promise<void>;
  onCopyPlan: (newName: string, startIso: string) => void | Promise<void>;
  /** Open the calendar (.ics) export modal — state owned by the Plans page. */
  onExport: () => void;
  /** 0-based week to land on initially (e.g. calendar deep-link). Optional. */
  initialWeekIndex?: number;
  /** Linked race date (ISO) for the in-place editor's race-alignment note. */
  linkedRaceDate?: string;
  /** Reports page-local edit sessions so plan/tab switches can guard drafts. */
  onEditSessionChange?: (
    planId: string,
    isEditing: boolean,
    isDirty: boolean,
    discard: () => void,
    saving: boolean
  ) => void;
}

export function RunningPlanDetail({
  plan,
  activities,
  recordingsReady = true,
  onUpdate,
  onDelete,
  onSetActive,
  onComplete,
  onCopyPlan,
  onExport,
  initialWeekIndex,
  linkedRaceDate,
  onEditSessionChange,
}: RunningPlanDetailProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [entryEditorOpen, setEntryEditorOpen] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);

  // Copy-plan modal
  const [copyPlanOpen, setCopyPlanOpen] = useState(false);
  const [copyPlanName, setCopyPlanName] = useState("");
  const [copyPlanStart, setCopyPlanStart] = useState(() =>
    upcomingMonday(new Date())
  );
  const [copyPlanSaving, setCopyPlanSaving] = useState(false);

  const {
    editablePlan,
    isEditMode,
    isDirty,
    isSaving,
    saveError,
    awaitingPriorSave,
    showDiscardConfirm,
    beginEdit,
    updateDraft,
    requestDiscard,
    discardDraft,
    cancelDiscard,
    saveAndFinish,
  } = usePlanDraftEdit({ plan, onSave: onUpdate, onEditSessionChange });

  const completion = useSaveWithFeedback<void>(async () => { await onComplete?.(); }, {
    onSaved: () => {},
    message: SAVE_UNCONFIRMED,
    timeLimitMs: DIRECT_WRITE_LIMIT_MS,
  });

  const { showNavWarning, confirmNav, cancelNav } =
    usePlanNavigation(isDirty, isSaving);

  const matchMap = useMemo(
    () => matchPlanToActual(editablePlan, activities),
    [editablePlan, activities]
  );
  // Runs inside a plan week that the canonical matcher did not attach to any
  // entry. Presentation only: no second matching pass, just the complement.
  const matchedRunIds = useMemo(() => new Set(
    [...matchMap.values()].flatMap((match) => (match ? [match.activity.workoutId] : []))
  ), [matchMap]);

  // ── Draft editing ─────────────────────────────────────────────────────────

  function entriesForWeek(weekIndex: number): PlannedRunEntry[] {
    return editablePlan.weeks[weekIndex]?.entries ?? [];
  }

  function handleUpdateWeek(weekIndex: number, entries: PlannedRunEntry[]) {
    updateDraft((current) => ({
      ...current,
      weeks: current.weeks.map((week, index) =>
        index === weekIndex ? { ...week, entries } : week
      ),
    }));
  }

  async function handleEditButton() {
    // A completion in flight replaces the plan, which would drop a new draft.
    if (completion.saving) return;
    if (!isEditMode) {
      completion.clearError();
      setSaveNotice(null);
      beginEdit();
      return;
    }
    if (entryEditorOpen) return;

    const outcome = await saveAndFinish();
    if (outcome === "saved") {
      setSaveNotice("Plan saved.");
      window.setTimeout(() => setSaveNotice(null), 2500);
    }
    if (outcome) {
      window.requestAnimationFrame(() => editButtonRef.current?.focus());
    }
  }

  async function handleCopyPlan() {
    const name = copyPlanName.trim();
    if (!name || copyPlanSaving) return;
    setCopyPlanSaving(true);
    try {
      await onCopyPlan(name, copyPlanStart);
      setCopyPlanOpen(false);
      setCopyPlanName("");
    } finally {
      setCopyPlanSaving(false);
    }
  }

  // ── Editor config (type-specific row + inline form wiring) ────────────────

  const editorConfig: PlanEditorConfig<PlannedRunEntry> = {
    planType: "running",
    renderEntryRow: ({ entry, date, isEditing, onEdit, onDelete: onDeleteEntry, onCopyDay }) => {
      const status = statusForRunEntry(editablePlan, entry, matchMap);
      const match = matchMap.get(entry.id);
      const displayStatus = runDisplayStatus(status, date, new Date(), recordingsReady);

      // Shared four-state icon (see RunStatusIcon) — this row used to draw its
      // own set, where "partial" rendered a bare checkmark that read as "met"
      // at this size. size={16} preserves the previous w-4/h-4 footprint.
      const statusIcon: ReactNode = <RunStatusIcon status={status} size={16} />;

      // Copy button shows on the day's first entry only (matches legacy /edit).
      const daySessions = [...entriesForWeek(entry.weekIndex)]
        .sort((a, b) => a.weekday - b.weekday)
        .filter((e) => e.weekday === entry.weekday && e.runType !== "rest");
      const idx = daySessions.findIndex((e) => e.id === entry.id);

      return (
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-4 shrink-0">{statusIcon}</div>
          <div className="flex-1 flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            {entry.runType && entry.runType !== "rest" && (
              <RunTypeBadge type={entry.runType} />
            )}
            {!isEditing && <PlanStatusBadge status={displayStatus} />}
            {entry.description && (
              <span className="text-sm text-textSecondary">{entry.description}</span>
            )}
            <span className="text-sm font-semibold text-textPrimary tabular-nums">
              {entry.distanceMiles.toFixed(1)} mi
            </span>
            {entry.paceTarget && (
              <span className="text-sm text-textSecondary">@ {entry.paceTarget}/mi</span>
            )}
            <HrTargetChips
              target={resolveHrTarget(entry)}
              avgHr={match?.activity.avgHeartRate}
              matched={match != null}
            />
            {entry.notes && (
              <span className="text-xs text-textSecondary italic">{entry.notes}</span>
            )}
            {match && (
              <span
                data-plan-actual
                className="basis-full text-sm font-medium text-primary sm:basis-auto"
              >
                <span className="sr-only">{match.quality === "full" ? "Full match. " : "Partial match. "}</span>
                Actual · {match.activity.distanceMiles.toFixed(1)} mi ·{" "}
                {match.activity.avgPaceSecPerMile
                  ? `${Math.floor(match.activity.avgPaceSecPerMile / 60)}:${String(
                      Math.round(match.activity.avgPaceSecPerMile % 60)
                    ).padStart(2, "0")}/mi`
                  : "—"}
                {match.activity.avgHeartRate != null && (
                  <span className="ml-1">
                    · {Math.round(match.activity.avgHeartRate)} bpm
                  </span>
                )}
              </span>
            )}
          </div>
          {isEditing && (
            <div className="flex flex-wrap items-center gap-1 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
              {idx === 0 && (
                <button
                  type="button"
                  onClick={onCopyDay}
                  className="flex min-h-11 items-center gap-1 rounded-lg border border-border px-2 text-xs text-textSecondary hover:text-primary"
                  title="Copy day to another week"
                >
                  <Copy className="w-3 h-3" aria-hidden />
                  Copy
                </button>
              )}
              <button
                type="button"
                onClick={onEdit}
                aria-label="Edit entry"
                className="grid size-11 place-items-center rounded-lg hover:bg-border text-textSecondary hover:text-textPrimary"
                title="Edit entry"
              >
                <Pencil className="w-4 h-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={onDeleteEntry}
                aria-label="Delete entry"
                className="grid size-11 place-items-center rounded-lg hover:bg-danger/10 text-textSecondary hover:text-danger"
                title="Delete entry"
              >
                <X className="w-4 h-4" aria-hidden />
              </button>
            </div>
          )}
        </div>
      );
    },
    renderEntryEditor: ({ draft, isNew, onSave, onCancel }) => (
      <EntryForm
        initial={draft}
        isNew={isNew}
        weekday={draft.weekday}
        weekIndex={draft.weekIndex}
        onSave={onSave}
        onCancel={onCancel}
      />
    ),
    makeNewEntry: makeNewRunEntry,
    weekSummaryLabel: runningWeekSummaryLabel,
    copyEntryToDay: deepCopyRunEntry,
    isRest: (e) => e.runType === "rest",
    renderWeekMetrics: (entries) => {
      const sessions = entries.filter(entry => entry.runType !== "rest");
      const ids = editablePlan.weeks.flatMap(week => week.entries.map(entry => entry.id));
      const canMatch = !isEditMode && recordingsReady && editablePlan.status === "active" && new Set(ids).size === ids.length;
      const { plannedMiles } = computeWeekCompletion(entries, () => null,
        entry => statusForRunEntry(editablePlan, entry, matchMap));
      return <PlanWeekMetrics scheduled={sessions.length}
        matched={canMatch ? sessions.filter(entry => matchMap.get(entry.id)?.activity).length : null}
        planned={Number.isFinite(plannedMiles) && plannedMiles >= 0 ? plannedMiles : null} />;
    },
    renderWeekAccessory: (entries, weekIndex) => {
      const additional = !isEditMode && recordingsReady && editablePlan.status !== "draft"
        ? activities.filter((run) => run.isRunLike && !matchedRunIds.has(run.workoutId)
          && planWeekIndexFor(editablePlan.startDate, run.startDate) === weekIndex)
          .sort((a, b) => a.startDate.getTime() - b.startDate.getTime())
        : [];
      const additionalList = additional.length > 0 && (
        <section aria-label="Additional activity" className="mt-4 rounded-xl border border-border bg-card p-3">
          <h3 className="text-sm font-semibold text-textPrimary">Additional activity</h3>
          <p className="text-xs text-textSecondary">Recorded runs this week that are not matched to a planned run. They count toward weekly mileage elsewhere, not toward entry completion.</p>
          <ul className="mt-2 grid gap-1">
            {additional.map((run) => (
              <li key={run.workoutId}>
                <Link href={`/runs/${encodeURIComponent(run.workoutId)}`}
                  className="flex min-h-11 flex-wrap items-center gap-x-2 rounded-lg px-2 text-sm hover:bg-surface">
                  <PlanStatusBadge status="additional" />
                  <span className="font-medium text-textPrimary">
                    {new Date(run.startDate).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                  </span>
                  <span className="text-textSecondary">{run.distanceMiles.toFixed(1)} mi{run.avgPaceSecPerMile ? ` · ${formatPace(run.avgPaceSecPerMile)}/mi` : ""}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      );
      if (!recordingsReady || entries.filter((e) => e.runType !== "rest").length === 0) return additionalList || null;
      const { completedRuns, totalRuns, plannedMiles, actualMiles, pct } =
        computeWeekCompletion(
          entries,
          (id) => {
            const m = matchMap.get(id);
            return m ? m.activity.distanceMiles : null;
          },
          (entry) => statusForRunEntry(editablePlan, entry, matchMap)
        );
      const hr = computeWeekHrCounters(entries, (id) => {
        const m = matchMap.get(id);
        return m ? { avgHeartRate: m.activity.avgHeartRate } : null;
      });
      const hrCounters = [
        { label: "Easy runs under cap", ...hr.easyUnderCap },
        { label: "Workouts in range", ...hr.workoutsInRange },
      ].filter((c) => c.total > 0);
      return (
        <>
        <div className="mt-4 p-3 rounded-xl bg-surface border border-border">
          <div className="flex items-center justify-between text-sm mb-2">
            <span className="text-textSecondary">
              {completedRuns} / {totalRuns} runs · {actualMiles.toFixed(1)} /{" "}
              {plannedMiles.toFixed(1)} mi
            </span>
            <span
              className={`font-medium ${
                pct >= 1 ? "text-success" : "text-textSecondary"
              }`}
            >
              {Math.round(pct * 100)}%
            </span>
          </div>
          <div className="h-2 rounded-full bg-border overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                pct >= 1 ? "bg-success" : "bg-primary"
              }`}
              style={{ width: `${pct * 100}%` }}
            />
          </div>
          {hrCounters.length > 0 && (
            <div
              data-testid="week-hr-counters"
              className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-textSecondary"
            >
              {hrCounters.map((c) => (
                <span key={c.label}>
                  {c.label}{" "}
                  <span
                    className={`font-medium tabular-nums ${
                      c.met === c.total ? "text-success" : "text-textPrimary"
                    }`}
                  >
                    {c.met} of {c.total}
                  </span>
                </span>
              ))}
            </div>
          )}
          <p className="mt-2 text-xs text-textSecondary">Entry status and weekly mileage are tracked separately: a partial match completes its entry, while the bar compares recorded miles with planned miles.</p>
        </div>
        {additionalList}
        </>
      );
    },
  };

  // ── Render ────────────────────────────────────────────────────────────────

  const isCompleted = !isEditMode && editablePlan.status === "completed";

  const planEditor = (
    <PlanEditor
      plan={editablePlan}
      entriesForWeek={entriesForWeek}
      config={editorConfig}
      isEditMode={isEditMode}
      onToggleEdit={() => void handleEditButton()}
      onUpdateWeek={handleUpdateWeek}
      onMarkDirty={() => {}}
      onClearDirty={() => {}}
      onEntryEditorChange={setEntryEditorOpen}
      initialWeekIndex={initialWeekIndex}
    />
  );

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Stack actions below the title until the detail panel itself is wide
          enough for both (TW-03B-10: a container query, so 200 % text and the
          narrow desktop detail column no longer squeeze the title to one word
          per line). */}
      <div className="@container border-b border-border bg-card">
      <div className="px-4 py-3 lg:px-6 lg:py-4 flex flex-col items-start gap-3 @min-[46rem]:flex-row @min-[46rem]:gap-4">
        <div className="w-full min-w-0 @min-[46rem]:flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            {isEditMode ? (
              <input
                value={editablePlan.name}
                onChange={(e) =>
                  updateDraft((current) => ({ ...current, name: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !entryEditorOpen) {
                    void handleEditButton();
                  }
                  if (e.key === "Escape") {
                    updateDraft((current) => ({ ...current, name: plan.name }));
                  }
                }}
                placeholder="Plan name"
                aria-label="Plan name"
                className="min-h-11 w-full max-w-xs min-w-0 border-b border-primary bg-transparent text-lg font-bold text-textPrimary outline-none focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                autoFocus
              />
            ) : (
              <h2 className="min-w-0 text-lg font-bold text-textPrimary [overflow-wrap:break-word]">
                {editablePlan.name}
              </h2>
            )}
            {editablePlan.status === "active" && (
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-success/10 text-success">
                Active
              </span>
            )}
            {editablePlan.status === "completed" && (
              <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-surface text-textSecondary border border-border">
                Completed
              </span>
            )}
            {isEditMode &&
              (editablePlan.status !== "completed" ? (
                <button
                  onClick={() => setConfirmComplete(true)}
                  className="text-xs px-2 py-0.5 rounded-full border border-border text-textSecondary hover:text-textPrimary hover:bg-surface transition-colors"
                >
                  Complete Plan
                </button>
              ) : (
                <button
                  onClick={() =>
                    updateDraft((current) => {
                      const reopened = {
                        ...current,
                        status: "draft" as const,
                        isActive: false,
                      };
                      delete reopened.completedAt;
                      return reopened;
                    })
                  }
                  className="text-xs px-2 py-0.5 rounded-full border border-border text-textSecondary hover:text-textPrimary hover:bg-surface transition-colors"
                >
                  Reopen Plan
                </button>
              ))}
          </div>
          <p className="text-sm text-textSecondary mt-0.5">
            {planSpanLabel(editablePlan)}
            {editablePlan.status === "completed" && formatCompletedAt(editablePlan.completedAt) && (
              <>
                {" · "}
                Completed {formatCompletedAt(editablePlan.completedAt)}
              </>
            )}
          </p>
          {isEditMode && (
            <PlanDateEditor
              plan={editablePlan}
              onApply={(updated) => updateDraft(() => updated as RunningPlan)}
              linkedRaceDate={linkedRaceDate}
            />
          )}
          <div aria-live="polite" aria-atomic="true" className="mt-1">
            {saveError || completion.error ? (
              <p className="text-xs text-danger" role="alert">
                {saveError ?? completion.error}
              </p>
            ) : isEditMode ? (
              <p className="text-xs text-textSecondary">
                {isSaving
                  ? "Saving plan…"
                  : awaitingPriorSave
                    ? "Waiting for the earlier save to finish."
                    : entryEditorOpen
                      ? "Apply or cancel the open entry before finishing."
                      : isDirty
                        ? "Unsaved changes"
                        : "No unsaved changes"}
              </p>
            ) : saveNotice ? (
              <p className="text-xs text-success">{saveNotice}</p>
            ) : null}
          </div>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2 @min-[46rem]:max-w-[55%] @min-[46rem]:justify-end max-lg:[&>button]:min-h-11">
          {/* Plan-level actions that write or navigate stay out of the way until
              the edit transaction is either saved with Done or discarded. */}
          {!isEditMode && editablePlan.status !== "active" && (
            <button
              onClick={onSetActive}
              disabled={completion.saving}
              className="text-sm px-3 py-1.5 rounded-lg bg-primary text-white font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              Set Active
            </button>
          )}

          {isEditMode && (
            <button
              onClick={requestDiscard}
              disabled={isSaving}
              className="text-sm px-3 py-1.5 rounded-lg text-textSecondary hover:text-textPrimary disabled:opacity-50"
            >
              Cancel
            </button>
          )}
          {/* Done commits the complete draft; Edit starts a new draft session. */}
          <button
            ref={editButtonRef}
            onClick={() => void handleEditButton()}
            disabled={isSaving || completion.saving || (isEditMode && awaitingPriorSave) || entryEditorOpen}
            title={
              entryEditorOpen
                ? "Apply or cancel the open entry before saving the plan"
                : undefined
            }
            className="text-sm px-3 py-1.5 rounded-lg border border-border text-textPrimary font-medium hover:bg-surface disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? "Saving…" : isEditMode ? "Done" : "Edit"}
          </button>
          {/* Copy plan */}
          <button
            onClick={() => {
              setCopyPlanName(`${editablePlan.name} (copy)`);
              setCopyPlanStart(upcomingMonday(new Date()));
              setCopyPlanOpen(true);
            }}
            title="Copy plan"
            className={`${
              isEditMode ? "hidden" : "flex"
            } items-center gap-1 text-sm px-2.5 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface`}
          >
            <Copy className="w-3.5 h-3.5" />
            Copy plan
          </button>
          {/* Export to calendar (.ics) */}
          <button
            onClick={onExport}
            title="Export to calendar (.ics)"
            className={`${
              isEditMode ? "hidden" : "flex"
            } items-center gap-1 text-sm px-2.5 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface`}
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            Export
          </button>
          {!isEditMode && onComplete && editablePlan.status !== "completed" && (
            <button
              onClick={() => setConfirmComplete(true)}
              disabled={completion.saving || awaitingPriorSave}
              className="text-sm px-2.5 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50"
            >
              {completion.saving ? "Completing…" : "Complete Plan"}
            </button>
          )}
          {/* Delete */}
          <button
            onClick={() => setConfirmDelete(true)}
            disabled={completion.saving}
            title="Delete plan"
            className={`${
              isEditMode ? "hidden" : "inline-flex"
            } p-1.5 rounded-lg hover:bg-red-50 text-textSecondary hover:text-danger disabled:opacity-50`}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
      </div>

      {/* When completed, the summary + editor share ONE scroll region so the
          summary renders at full height and all of it is reachable (the editor's
          own internal week-list scroll goes inert here). For active/draft plans
          (no summary) the editor keeps its own flex-1 scroll, unchanged. */}
      {isCompleted ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <PlanCompletionSummary plan={editablePlan} activities={activities} />
          {planEditor}
        </div>
      ) : (
        planEditor
      )}

      {/* ── Dialogs ── */}

      {/* Navigation warning */}
      <PlanDiscardDialog
        isOpen={showNavWarning}
        title="Discard unsaved changes?"
        message="This plan has changes that haven't been saved. Leave without saving them?"
        confirmLabel="Discard & Leave"
        loading={isSaving}
        onConfirm={() => {
          discardDraft();
          confirmNav();
        }}
        onCancel={cancelNav}
      />

      <PlanDiscardDialog
        isOpen={showDiscardConfirm}
        title="Discard plan changes?"
        message="This returns the plan to its last saved version."
        confirmLabel="Discard Changes"
        loading={isSaving}
        onConfirm={discardDraft}
        onCancel={cancelDiscard}
      />

      {/* Mark plan completed — clears active; reversible via Reopen */}
      <ConfirmDialog
        isOpen={confirmComplete}
        title="Mark plan as completed?"
        message="This moves the plan to Completed and clears its active status. You can Reopen it later."
        confirmLabel="Mark Completed"
        confirmVariant="primary"
        onConfirm={() => {
          setConfirmComplete(false);
          if (!isEditMode) {
            void completion.run();
            return;
          }
          updateDraft((current) => ({
            ...current,
            status: "completed",
            isActive: false,
            completedAt: new Date().toISOString(),
          }));
        }}
        onCancel={() => setConfirmComplete(false)}
      />

      {/* Delete plan */}
      <ConfirmDialog
        isOpen={confirmDelete}
        title="Delete this plan?"
        message="This will permanently delete the plan and all its workouts."
        confirmLabel="Delete Plan"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          onDelete();
        }}
        onCancel={() => setConfirmDelete(false)}
      />

      {/* Copy-plan modal */}
      {copyPlanOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !copyPlanSaving) {
              setCopyPlanOpen(false);
            }
          }}
        >
          <div className="bg-card rounded-2xl shadow-xl border border-border w-full max-w-xs p-5">
            <h3 className="font-bold text-textPrimary text-sm mb-4">Copy plan</h3>
            <label className="block text-xs font-semibold text-textSecondary mb-1.5">
              New plan name
            </label>
            <input
              type="text"
              value={copyPlanName}
              onChange={(e) => setCopyPlanName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCopyPlan();
                if (e.key === "Escape" && !copyPlanSaving) setCopyPlanOpen(false);
              }}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-card text-textPrimary mb-4"
              autoFocus
            />
            <label className="block text-xs font-semibold text-textSecondary mb-1.5">
              Start date
            </label>
            <input
              type="date"
              value={copyPlanStart}
              onChange={(e) =>
                e.target.value && setCopyPlanStart(snapToMonday(e.target.value))
              }
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-card text-textPrimary mb-1.5"
            />
            <p className="text-xs text-textSecondary mb-4">
              Weeks start Monday — the start date snaps to its Monday.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCopyPlanOpen(false)}
                disabled={copyPlanSaving}
                className="px-4 py-2 rounded-xl border border-border text-sm text-textSecondary hover:bg-surface transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void handleCopyPlan()}
                disabled={!copyPlanName.trim() || copyPlanSaving}
                className="px-4 py-2 rounded-xl bg-primary text-white text-sm font-medium hover:bg-primary/90 disabled:opacity-40 transition-colors"
              >
                {copyPlanSaving ? "Copying…" : "Copy plan"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
