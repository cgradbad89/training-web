"use client";

/**
 * Workout plan detail view.
 *
 * Renders a single WorkoutPlan. Each day can be either:
 *   - Exercise-based (exercises[] non-empty) — strength / HIIT / OTF
 *   - Duration-only (duration_mins set, exercises empty) — pilates, yoga,
 *     cardio, etc. This replaced the former standalone Pilates plan type.
 *
 * Plan edits are staged in a local draft and saved together when Done is used.
 *
 * Features:
 *   - Drag-to-move days within a week (HTML5 drag API)
 *   - Copy day to any week/weekday
 *   - Copy week to another week (existing)
 *   - Copy entire plan with a new name
 */

import React, {
  useState,
  useRef,
  useLayoutEffect,
} from "react";
import Link from "next/link";
import {
  Pencil,
  Trash2,
  Plus,
  X,
  Check,
  Copy,
  CalendarPlus,
  ChevronDown,
} from "lucide-react";
import { usePlanNavigation } from "@/contexts/PlanNavigationContext";
import { usePlanDraftEdit } from "@/hooks/usePlanDraftEdit";
import {
  DIRECT_WRITE_LIMIT_MS,
  SAVE_UNCONFIRMED,
  useSaveWithFeedback,
} from "@/hooks/useSaveWithFeedback";

import {
  type WorkoutPlan,
  type PlannedWorkoutEntry,
  type PlanExercise,
  type ExerciseItem,
  type WorkoutCategory,
  isDurationOnlyEntry,
  isExerciseItem,
  isSectionItem,
  normalizeExerciseItem,
  WORKOUT_CATEGORY_LABELS,
} from "@/types/plan";
import { PlanDiscardDialog } from "@/components/ui/redesign/PlanDiscardDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PlanDateEditor } from "@/components/PlanDateEditor";
import { deepCopyWorkoutEntry } from "@/utils/planCopy";
import { snapToMonday, upcomingMonday } from "@/utils/planDateEdit";
import { formatCompletedAt } from "@/utils/planFormat";
import { PlanCompletionSummary } from "@/components/PlanCompletionSummary";
import { PlanEditor, PlanWeekMetrics, type PlanEditorConfig } from "@/components/PlanEditor";
import { PlanStatusBadge, planSpanLabel, workoutDisplayStatus, type PlanDisplayStatus } from "@/components/plans/PlanEntryStatus";
import {
  makeNewWorkoutEntry,
  workoutWeekSummaryLabel,
} from "@/utils/planEditorLogic";

const CATEGORY_ORDER: WorkoutCategory[] = [
  "strength", "orangetheory", "cycling", "pilates", "yoga", "hiit",
];

// TODO: review for dark mode — category pills use per-activity brand hues
// (Strength=blue, OTF=orange, Cycling=green, etc.) as visual identifiers,
// not theme tokens. Needs a dark-mode-aware palette design pass.
const CATEGORY_COLORS: Record<WorkoutCategory, { active: string; hover: string }> = {
  strength:     { active: "bg-blue-600 text-white border-blue-600",    hover: "hover:bg-blue-50 hover:border-blue-400" },
  orangetheory: { active: "bg-orange-500 text-white border-orange-500", hover: "hover:bg-orange-50 hover:border-orange-400" },
  cycling:      { active: "bg-green-600 text-white border-green-600",   hover: "hover:bg-green-50 hover:border-green-400" },
  pilates:      { active: "bg-purple-500 text-white border-purple-500", hover: "hover:bg-purple-50 hover:border-purple-400" },
  yoga:         { active: "bg-teal-500 text-white border-teal-500",     hover: "hover:bg-teal-50 hover:border-teal-400" },
  hiit:         { active: "bg-red-500 text-white border-red-500",       hover: "hover:bg-red-50 hover:border-red-400" },
};

// ─── Auto-expanding textarea ─────────────────────────────────────────────────

interface AutoTextareaProps {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  minHeight?: string;
  maxLength?: number;
  autoFocus?: boolean;
  className?: string;
  onBlur?: () => void;
}

function AutoTextarea({
  value,
  onChange,
  placeholder,
  minHeight = "2.5rem",
  maxLength,
  autoFocus,
  className = "",
  onBlur,
}: AutoTextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(e) =>
        onChange(maxLength ? e.target.value.slice(0, maxLength) : e.target.value)
      }
      onBlur={onBlur}
      placeholder={placeholder}
      autoFocus={autoFocus}
      rows={1}
      style={{ minHeight, resize: "none" }}
      className={`w-full text-sm border border-border rounded-lg px-3 py-2 bg-card text-textPrimary placeholder:text-textSecondary focus:outline-none focus:ring-2 focus:ring-primary ${className}`}
    />
  );
}

// ─── Entry editor (unified: exercise-based OR duration-only) ─────────────────

interface EntryEditorProps {
  entry: PlannedWorkoutEntry;
  isNew: boolean;
  onSave: (entry: PlannedWorkoutEntry) => void;
  onCancel: () => void;
}

function EntryEditor({ entry, isNew, onSave, onCancel }: EntryEditorProps) {
  const [label, setLabel] = useState(entry.label ?? "");
  const [notes, setNotes] = useState(entry.notes ?? "");
  const [category, setCategory] = useState<WorkoutCategory | null>(entry.category ?? null);
  const [items, setItems] = useState<ExerciseItem[]>(() => {
    return (entry.exercises ?? []).map((raw) =>
      normalizeExerciseItem(raw as unknown as Record<string, unknown>)
    );
  });
  const [durationStr, setDurationStr] = useState(
    entry.duration_mins != null ? String(entry.duration_mins) : ""
  );
  const [mode, setMode] = useState<"exercises" | "duration">(() =>
    isDurationOnlyEntry(entry) ? "duration" : "exercises"
  );
  const [notesOpen, setNotesOpen] = useState<Set<string>>(() => {
    const ids = new Set<string>();
    for (const item of items) {
      if (isExerciseItem(item) && item.notes?.trim()) ids.add(item.id);
    }
    return ids;
  });

  function addExercise() {
    setItems((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        kind: "exercise" as const,
        name: "",
        sets: 3,
        reps: 10,
        weight_lbs: 0,
      },
    ]);
  }

  function addSection() {
    setItems((prev) => [
      ...prev,
      { id: crypto.randomUUID(), kind: "section" as const, title: "" },
    ]);
  }

  function updateItem(id: string, patch: Partial<PlanExercise> | { title: string }) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  }

  function removeItem(id: string) {
    setItems((prev) => prev.filter((item) => item.id !== id));
    setNotesOpen((prev) => { const next = new Set(prev); next.delete(id); return next; });
  }

  function toggleExNotes(id: string) {
    setNotesOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleSave() {
    const trimmedLabel = label.trim() || undefined;
    const trimmedNotes = notes.trim() || undefined;
    if (mode === "duration") {
      const dur = parseInt(durationStr, 10);
      onSave({
        ...entry,
        type: "workout",
        label: trimmedLabel,
        notes: trimmedNotes,
        exercises: [],
        duration_mins: isNaN(dur) ? undefined : dur,
        category: category ?? undefined,
      });
    } else {
      const cleaned = items.filter((item) =>
        isSectionItem(item)
          ? item.title.trim().length > 0
          : isExerciseItem(item) && item.name.trim().length > 0
      );
      onSave({
        ...entry,
        type: "workout",
        label: trimmedLabel,
        notes: trimmedNotes,
        exercises: cleaned,
        duration_mins: undefined,
        category: category ?? undefined,
      });
    }
  }

  const saveBlocked = isNew && category === null;

  return (
    <div className="bg-surface rounded-xl p-4 mx-3 mb-2 border border-border">
      {/* Mode toggle */}
      <div className="flex rounded-lg border border-border overflow-hidden mb-3">
        <button
          type="button"
          onClick={() => setMode("exercises")}
          className={`flex-1 py-1.5 text-xs font-semibold transition-colors ${
            mode === "exercises"
              ? "bg-primary text-white"
              : "bg-card text-textSecondary hover:bg-surface"
          }`}
        >
          Exercises
        </button>
        <button
          type="button"
          onClick={() => setMode("duration")}
          className={`flex-1 py-1.5 text-xs font-semibold transition-colors ${
            mode === "duration"
              ? "bg-primary text-white"
              : "bg-card text-textSecondary hover:bg-surface"
          }`}
        >
          Duration
        </button>
      </div>

      {/* Category picker */}
      <div className="mb-3">
        <div className="flex flex-wrap gap-1.5">
          {CATEGORY_ORDER.map((cat) => {
            const colors = CATEGORY_COLORS[cat];
            const selected = category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(selected ? null : cat)}
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                  selected
                    ? colors.active
                    : `bg-card text-textSecondary border-border ${colors.hover}`
                }`}
              >
                {WORKOUT_CATEGORY_LABELS[cat]}
              </button>
            );
          })}
        </div>
        {saveBlocked && (
          <p className="text-xs text-warning mt-1.5">
            Select a category to enable auto-match
          </p>
        )}
      </div>

      {/* Label */}
      <div className="mb-3">
        <AutoTextarea
          value={label}
          onChange={setLabel}
          placeholder={
            mode === "exercises" ? "Label (e.g. Upper Body)" : "Label (e.g. Reformer Pilates)"
          }
          maxLength={200}
          autoFocus
        />
      </div>

      {mode === "duration" ? (
        <div className="flex items-center gap-2 mb-3">
          <input
            type="number"
            value={durationStr}
            onChange={(e) => setDurationStr(e.target.value)}
            placeholder="Duration"
            min={0}
            className="flex-1 text-sm border border-border rounded-lg px-3 py-2 bg-card text-textPrimary"
          />
          <span className="text-sm text-textSecondary shrink-0">min</span>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2 mb-3">
            {items.length === 0 && (
              <p className="text-xs text-textSecondary italic">
                No exercises yet
              </p>
            )}
            {items.map((item) =>
              // TODO: review for dark mode — section/label/"Exercises" UI uses a
              // purple accent palette (bg-purple-50, text-purple-600/700) as an
              // intentional visual divider, and the "Apply OTF" button at L578
              // uses orange as an OTF brand accent. These are accent colors, not
              // theme tokens; need a design pass to choose dark-mode variants.
              isSectionItem(item) ? (
                <div
                  key={item.id}
                  className="flex items-center gap-1.5 bg-purple-50 rounded-lg px-2 py-1.5 -mx-0.5"
                >
                  <AutoTextarea
                    value={item.title}
                    onChange={(v) => updateItem(item.id, { title: v })}
                    placeholder="Section (e.g. Warm Up, Superset 1)"
                    maxLength={100}
                    className="!bg-transparent !border-0 !ring-0 font-bold text-purple-700 placeholder:text-purple-400 placeholder:font-normal !px-1 !py-0"
                  />
                  <button
                    onClick={() => removeItem(item.id)}
                    className="p-1 rounded hover:bg-danger/10 text-textSecondary hover:text-danger shrink-0"
                    title="Remove section"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : isExerciseItem(item) ? (
                <div key={item.id} className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={item.name}
                      onChange={(e) => updateItem(item.id, { name: e.target.value })}
                      placeholder="Exercise"
                      className="flex-1 min-w-0 text-sm border border-border rounded-lg px-2 py-1.5 bg-card text-textPrimary placeholder:text-textSecondary"
                    />
                    <input
                      type="number"
                      value={item.sets}
                      min={0}
                      onChange={(e) =>
                        updateItem(item.id, { sets: parseInt(e.target.value, 10) || 0 })
                      }
                      className="w-12 text-sm border border-border rounded-lg px-1 py-1.5 bg-card text-textPrimary text-center"
                      title="Sets"
                    />
                    <span className="text-xs text-textSecondary">×</span>
                    <input
                      type="number"
                      value={item.reps}
                      min={0}
                      onChange={(e) =>
                        updateItem(item.id, { reps: parseInt(e.target.value, 10) || 0 })
                      }
                      className="w-12 text-sm border border-border rounded-lg px-1 py-1.5 bg-card text-textPrimary text-center"
                      title="Reps"
                    />
                    <input
                      type="number"
                      value={item.weight_lbs}
                      min={0}
                      step={2.5}
                      onChange={(e) =>
                        updateItem(item.id, { weight_lbs: parseFloat(e.target.value) || 0 })
                      }
                      className="w-16 text-sm border border-border rounded-lg px-1 py-1.5 bg-card text-textPrimary text-center"
                      title="Weight (lbs)"
                    />
                    <span className="text-xs text-textSecondary">lbs</span>
                    <button
                      onClick={() => removeItem(item.id)}
                      className="p-1 rounded hover:bg-danger/10 text-textSecondary hover:text-danger"
                      title="Remove exercise"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {notesOpen.has(item.id) ? (
                    <input
                      type="text"
                      value={item.notes ?? ""}
                      onChange={(e) => updateItem(item.id, { notes: e.target.value })}
                      placeholder="Exercise notes (e.g. Pause at bottom)"
                      className="ml-0 text-xs border border-border rounded-lg px-2 py-1 bg-card text-textSecondary placeholder:text-textSecondary"
                    />
                  ) : (
                    <button
                      onClick={() => toggleExNotes(item.id)}
                      className="text-[10px] text-textSecondary hover:text-textPrimary ml-0"
                    >
                      {item.notes?.trim() ? `Note: ${item.notes}` : "＋ note"}
                    </button>
                  )}
                </div>
              ) : null
            )}
          </div>

          <div className="flex gap-3 mb-3">
            <button
              onClick={addExercise}
              className="text-xs text-primary hover:text-primary/80 flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Add exercise
            </button>
            <button
              onClick={addSection}
              className="text-xs text-chart-secondary hover:underline flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              Add section
            </button>
          </div>
        </>
      )}

      <AutoTextarea
        value={notes}
        onChange={setNotes}
        placeholder="Quick notes (optional)"
        maxLength={200}
        className="mb-3"
      />

      <div className="flex justify-end gap-2 pt-2 border-t border-border">
        <button
          onClick={onCancel}
          className="flex items-center gap-1 px-3 py-1.5 text-xs text-textSecondary border border-border rounded-lg hover:bg-card transition-colors"
        >
          <X className="w-3 h-3" /> Cancel
        </button>
        <button
          onClick={handleSave}
          disabled={saveBlocked}
          className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-primary rounded-lg hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <Check className="w-3 h-3" /> Apply Session
        </button>
      </div>
    </div>
  );
}

// ─── Day card ────────────────────────────────────────────────────────────────

function DayCard({
  entry,
  onEdit,
  onDelete,
  onUnmatch,
  onMarkComplete,
  onNotesChange,
  onCopyDay,
  detailHref,
  isEditingPlan,
  status,
}: {
  status: PlanDisplayStatus;
  entry: PlannedWorkoutEntry;
  onEdit: () => void;
  onDelete: () => void;
  onUnmatch: () => void;
  onMarkComplete: () => void;
  onNotesChange: (notes: string) => void;
  onCopyDay: () => void;
  detailHref: string | null;
  isEditingPlan: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [notesOpen, setNotesOpen] = useState(!!entry.notes?.trim());
  const [notesDraft, setNotesDraft] = useState(entry.notes ?? "");

  // Resync the local notes draft whenever the entry or its stored notes change
  // (adjust-state-during-render; same trigger as the former effect deps).
  const notesSource = `${entry.id}\u0000${entry.notes ?? ""}`;
  const [syncedNotesSource, setSyncedNotesSource] = useState(notesSource);
  if (syncedNotesSource !== notesSource) {
    setSyncedNotesSource(notesSource);
    setNotesDraft(entry.notes ?? "");
    setNotesOpen(!!entry.notes?.trim());
  }

  const isDurationOnly = isDurationOnlyEntry(entry);
  const allItems = entry.exercises ?? [];
  const exCount = allItems.filter((i) => !("kind" in i) || i.kind === "exercise").length;
  const completed = entry.completed === true;
  const completedLabel = formatCompletedAt(entry.completedAt);
  const notesHasContent = notesDraft.trim().length > 0;
  const notesFirstLine = notesDraft.split("\n")[0].trim();

  return (
    <div
      className={`flex-1 border-l-4 border-purple-400 rounded-r-lg pl-3 pr-2 py-2 ${
        completed ? "bg-surface" : ""
      }`}
    >
      <div className="flex flex-wrap items-start gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={allItems.length > 0 ? expanded : undefined}
          className="flex min-h-11 flex-1 min-w-0 text-left items-center gap-2 flex-wrap"
        >
          {allItems.length > 0 && (
            <ChevronDown aria-hidden className={`w-4 h-4 shrink-0 text-textSecondary transition-transform ${expanded ? "rotate-180" : ""}`} />
          )}
          <span className="text-xs font-bold uppercase tracking-wide text-chart-secondary">
            {isDurationOnly ? "Session" : "Workout"}
          </span>
          {entry.label && (
            <span className="text-sm font-semibold text-textPrimary">
              {entry.label}
            </span>
          )}
          {isDurationOnly && entry.duration_mins != null ? (
            <span className="text-xs text-textSecondary">
              · {entry.duration_mins} min
            </span>
          ) : (
            <span className="text-xs text-textSecondary">
              · {exCount} {exCount === 1 ? "exercise" : "exercises"}
            </span>
          )}
          {!isEditingPlan && <PlanStatusBadge status={status} />}
          {completed && completedLabel && (
            <span className="text-xs text-textSecondary">
              {status === "matched-workout" ? "Recording linked" : "Marked by you"} · {completedLabel}
            </span>
          )}
        </button>
        <div className="flex flex-wrap items-center gap-1">
          {completed && (
            <button
              type="button"
              onClick={onUnmatch}
              className="min-h-11 rounded-lg border border-border px-3 text-xs text-textSecondary hover:text-textPrimary"
              title="Unmatch this session"
            >
              Unmatch
            </button>
          )}
          {!completed && (
            <button
              type="button"
              onClick={onMarkComplete}
              className="min-h-11 rounded-lg border border-border px-3 text-xs font-semibold text-textPrimary hover:bg-surface"
              title="Mark this session complete"
            >
              ✓ Mark Complete
            </button>
          )}
          {isEditingPlan && (
            <>
              <button
                type="button"
                onClick={onCopyDay}
                className="flex min-h-11 items-center gap-1 rounded-lg border border-border px-2 text-xs text-textSecondary hover:text-primary"
                title="Copy day to another week"
              >
                <Copy className="w-3 h-3" aria-hidden />
                Copy
              </button>
              <button
                type="button"
                onClick={onEdit}
                aria-label="Edit session"
                className="grid size-11 place-items-center rounded-lg hover:bg-surface text-textSecondary hover:text-textPrimary"
                title="Edit"
              >
                <Pencil className="w-4 h-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={onDelete}
                aria-label="Remove session"
                className="grid size-11 place-items-center rounded-lg hover:bg-danger/10 text-textSecondary hover:text-danger"
                title="Remove"
              >
                <X className="w-4 h-4" aria-hidden />
              </button>
            </>
          )}
        </div>
      </div>

      {expanded && allItems.length > 0 && (
        <ul aria-label="Planned exercises" className="mt-2 flex flex-col gap-0.5 pl-1">
          {allItems.map((item) =>
            isSectionItem(item) ? (
              <li
                key={item.id}
                className="text-xs font-bold text-chart-secondary pt-1.5 pb-0.5 border-t border-border/40 mt-1 first:mt-0 first:border-0"
              >
                {item.title}
              </li>
            ) : isExerciseItem(item) ? (
              <li key={item.id} className="text-sm text-textSecondary tabular-nums">
                <span className="text-textPrimary font-medium">{item.name}</span>
                {" — "}
                {item.sets} × {item.reps}
                {item.weight_lbs > 0 && ` @ ${item.weight_lbs} lbs`}
                {item.notes?.trim() && (
                  <span className="block text-xs text-textSecondary italic pl-2">
                    {item.notes}
                  </span>
                )}
              </li>
            ) : null
          )}
        </ul>
      )}

      {/* Category display (view mode) */}
      {!isEditingPlan && entry.category && (
        <span
          className="mt-1.5 inline-flex text-xs px-2 py-0.5 rounded-full border border-border bg-card font-semibold text-textSecondary"
        >
          {WORKOUT_CATEGORY_LABELS[entry.category]}
        </span>
      )}

      <div className="mt-2">
        {!isEditingPlan ? (
          // View mode: read-only notes text
          notesHasContent && (
            <p className="text-xs text-textSecondary italic">{notesDraft}</p>
          )
        ) : (
          // Edit mode: interactive notes toggle + textarea
          <>
            <button
              onClick={() => setNotesOpen((v) => !v)}
              className="text-xs text-textSecondary hover:text-textPrimary flex items-center gap-1"
            >
              {notesHasContent ? (
                <>
                  <span>Notes {notesOpen ? "▴" : "▾"}</span>
                  {!notesOpen && notesFirstLine && (
                    <span className="italic text-textSecondary truncate max-w-[200px]">
                      — {notesFirstLine}
                    </span>
                  )}
                </>
              ) : (
                <span className="opacity-70">＋ Add notes</span>
              )}
            </button>
            {notesOpen && (
              <AutoTextarea
                value={notesDraft}
                onChange={setNotesDraft}
                placeholder="Free-form instructions (e.g. Superset sets 1-3, rest 90s)"
                minHeight="4rem"
                maxLength={1000}
                onBlur={() => {
                  if (notesDraft !== (entry.notes ?? "")) {
                    onNotesChange(notesDraft);
                  }
                }}
                className="mt-1.5"
              />
            )}
          </>
        )}
      </div>

      {detailHref && (
        <Link
          href={detailHref}
          className="mt-2 inline-flex min-h-11 items-center gap-1 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-primary hover:bg-surface"
        >
          {completed ? "View session" : "Start session"}
          <span aria-hidden>→</span>
        </Link>
      )}

      {isEditingPlan && !entry.category && (
        <p className="text-xs text-warning mt-1.5">
          ⚠ Add category to enable auto-match
        </p>
      )}
    </div>
  );
}

// ─── Plan detail component ────────────────────────────────────────────────────

interface CrossTrainingPlanDetailProps {
  matchedEntryIds?: ReadonlySet<string>;
  initialWeekIndex?: number;
  plan: WorkoutPlan;
  onUpdate: (plan: WorkoutPlan) => void | Promise<void>;
  onDelete: () => void;
  onSetActive: () => void;
  /** Complete the plan outside edit mode. Rejects when the write is not confirmed. */
  onComplete?: () => Promise<void>;
  onCopyPlan: (newName: string, startIso: string) => Promise<void>;
  saving: boolean;
  /** Linked race date (ISO) for the in-place editor's race-alignment note. */
  linkedRaceDate?: string;
  onExport: () => void;
  /** Reports page-local edit sessions so plan/tab switches can guard drafts. */
  onEditSessionChange?: (
    planId: string,
    isEditing: boolean,
    isDirty: boolean,
    discard: () => void,
    saving: boolean
  ) => void;
}

export function CrossTrainingPlanDetail({
  matchedEntryIds,
  initialWeekIndex,
  plan,
  onUpdate,
  onDelete,
  onSetActive,
  onComplete,
  onCopyPlan,
  saving,
  linkedRaceDate,
  onExport,
  onEditSessionChange,
}: CrossTrainingPlanDetailProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [entryEditorOpen, setEntryEditorOpen] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);

  // Copy-plan state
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
    isSaving: isSavingDraft,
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
    usePlanNavigation(isDirty, isSavingDraft);
  // ── Draft editing + view-mode completion writes ──────────────────────────

  function entriesForWeek(weekIndex: number): PlannedWorkoutEntry[] {
    return editablePlan.weeks[weekIndex]?.entries ?? [];
  }

  function withWeekEntries(
    source: WorkoutPlan,
    weekIndex: number,
    entries: PlannedWorkoutEntry[]
  ): WorkoutPlan {
    const weeks = source.weeks.map((w, i) =>
      i === weekIndex ? { ...w, entries } : w
    );
    return { ...source, weeks };
  }

  async function persistViewAction(updatedPlan: WorkoutPlan) {
    setActionError(null);
    try {
      await onUpdate(updatedPlan);
    } catch (error) {
      console.error("[CrossTrainingPlanDetail] action save failed", error);
      setActionError("That change couldn't be saved. Try again.");
    }
  }

  function handleUpdateWeek(weekIndex: number, entries: PlannedWorkoutEntry[]) {
    updateDraft((current) => withWeekEntries(current, weekIndex, entries));
  }

  async function handleEditButton() {
    // A completion in flight replaces the plan, which would drop a new draft.
    if (completion.saving) return;
    if (!isEditMode) {
      completion.clearError();
      setSaveNotice(null);
      setActionError(null);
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

  // ── Entry-level mutations from the row (mark complete / unmatch / notes) ──
  // These act on the entry's own week. Entries carry an accurate weekIndex (set
  // on creation and on every copy) which equals the displayed week.

  function replaceEntry(updated: PlannedWorkoutEntry) {
    const wi = updated.weekIndex;
    if (isEditMode) {
      updateDraft((current) => {
        const next = (current.weeks[wi]?.entries ?? []).map((entry) =>
          entry.id === updated.id ? updated : entry
        );
        return withWeekEntries(current, wi, next);
      });
      return;
    }

    const next = (plan.weeks[wi]?.entries ?? []).map((entry) =>
      entry.id === updated.id ? updated : entry
    );
    void persistViewAction(withWeekEntries(plan, wi, next));
  }

  function markEntryComplete(entry: PlannedWorkoutEntry) {
    replaceEntry({
      ...entry,
      completed: true,
      completedAt: new Date().toISOString(),
      matchedWorkoutId: undefined,
    });
  }

  function unmatchEntry(entry: PlannedWorkoutEntry) {
    const cleared = { ...entry, completed: false };
    delete cleared.completedAt;
    delete cleared.matchedWorkoutId;
    replaceEntry(cleared);
  }

  function updateEntryNotes(entry: PlannedWorkoutEntry, notes: string) {
    replaceEntry({ ...entry, notes: notes.trim() || undefined });
  }

  // ── Editor config (type-specific row + inline form wiring) ────────────────

  const editorConfig: PlanEditorConfig<PlannedWorkoutEntry> = {
    planType: "workout",
    renderEntryRow: ({ entry, date, isEditing, onEdit, onDelete, onCopyDay }) => {
      const daySessions = [...entriesForWeek(entry.weekIndex)]
        .sort((a, b) => a.weekday - b.weekday)
        .filter((e) => e.weekday === entry.weekday && e.type !== "rest");
      const idx = daySessions.findIndex((e) => e.id === entry.id);
      const detailHref =
        !isDurationOnlyEntry(entry) && (entry.exercises?.length ?? 0) > 0
          ? `/workout/${plan.id}/${entry.weekIndex}/${entry.weekday}/${idx}`
          : null;
      return (
        <DayCard
          status={workoutDisplayStatus(entry, matchedEntryIds ? matchedEntryIds.has(entry.id) : Boolean(entry.matchedWorkoutId), date, new Date())}
          entry={entry}
          onEdit={onEdit}
          onDelete={onDelete}
          onUnmatch={() => unmatchEntry(entry)}
          onMarkComplete={() => markEntryComplete(entry)}
          onNotesChange={(notes) => updateEntryNotes(entry, notes)}
          onCopyDay={onCopyDay}
          detailHref={isEditing ? null : detailHref}
          isEditingPlan={isEditing}
        />
      );
    },
    renderEntryEditor: ({ draft, isNew, onSave, onCancel }) => (
      <EntryEditor
        entry={draft}
        isNew={isNew}
        onSave={onSave}
        onCancel={onCancel}
      />
    ),
    makeNewEntry: makeNewWorkoutEntry,
    weekSummaryLabel: workoutWeekSummaryLabel,
    copyEntryToDay: deepCopyWorkoutEntry,
    isRest: (e) => e.type === "rest",
    renderWeekMetrics: (entries) => {
      const sessions = entries.filter(entry => entry.type !== "rest");
      return <PlanWeekMetrics scheduled={sessions.length}
        matched={!isEditMode && matchedEntryIds ? sessions.filter(entry => matchedEntryIds.has(entry.id)).length : null} />;
    },
    renderWeekAccessory: (entries) => entries.some((entry) => entry.type !== "rest") ? (
      <p className="mt-4 rounded-xl border border-border bg-surface p-3 text-xs leading-5 text-textSecondary">
        Planned exercises come from this plan. “Marked complete” is your own entry; “Matched workout” means a wearable recording was linked to the session. Sets, reps and weights are never inferred from Garmin or Apple recordings.
      </p>
    ) : null,
  };

  // ── Copy plan ───────────────────────────────────────────────────────────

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

  // ── Render ──────────────────────────────────────────────────────────────

  const isCompleted = !isEditMode && editablePlan.status === "completed";

  const planEditor = (
    <PlanEditor
      initialWeekIndex={initialWeekIndex}
      plan={editablePlan}
      entriesForWeek={entriesForWeek}
      config={editorConfig}
      isEditMode={isEditMode}
      onToggleEdit={() => void handleEditButton()}
      onUpdateWeek={handleUpdateWeek}
      onMarkDirty={() => {}}
      onClearDirty={() => {}}
      onEntryEditorChange={setEntryEditorOpen}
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
            <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-purple-100 text-purple-700">
              Workout Plan
            </span>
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
                  disabled={saving}
                  className="text-xs px-2 py-0.5 rounded-full border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50 transition-colors"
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
                  disabled={saving}
                  className="text-xs px-2 py-0.5 rounded-full border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50 transition-colors"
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
              onApply={(updated) => updateDraft(() => updated as WorkoutPlan)}
              linkedRaceDate={linkedRaceDate}
            />
          )}
          <div aria-live="polite" aria-atomic="true" className="mt-1">
            {saveError || actionError || completion.error ? (
              <p className="text-xs text-danger" role="alert">
                {saveError ?? actionError ?? completion.error}
              </p>
            ) : isEditMode ? (
              <p className="text-xs text-textSecondary">
                {isSavingDraft
                  ? "Saving plan…"
                  : awaitingPriorSave
                    ? "Waiting for the earlier save to finish."
                    : entryEditorOpen
                      ? "Apply or cancel the open session before finishing."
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
              disabled={saving || completion.saving}
              className="text-sm px-3 py-1.5 rounded-lg bg-primary text-white font-medium hover:bg-primary/90 disabled:opacity-50"
            >
              Set Active
            </button>
          )}

          {isEditMode && (
            <button
              onClick={requestDiscard}
              disabled={isSavingDraft}
              className="text-sm px-3 py-1.5 rounded-lg text-textSecondary hover:text-textPrimary disabled:opacity-50"
            >
              Cancel
            </button>
          )}
          {/* Done commits the complete draft; Edit starts a new draft session. */}
          <button
            ref={editButtonRef}
            onClick={() => void handleEditButton()}
            disabled={isSavingDraft || completion.saving || (isEditMode && awaitingPriorSave) || entryEditorOpen}
            title={
              entryEditorOpen
                ? "Apply or cancel the open session before saving the plan"
                : undefined
            }
            className="text-sm px-3 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSavingDraft ? "Saving…" : isEditMode ? "Done" : "Edit"}
          </button>
          {/* Export to modal (CSV / Calendar iOS) */}
          <button
            onClick={onExport}
            title="Export plan"
            className={`${
              isEditMode ? "hidden" : "flex"
            } items-center gap-1 text-sm px-2.5 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50`}
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            Export
          </button>
          {/* Copy plan button */}
          <button
            onClick={() => {
              setCopyPlanName(`${editablePlan.name} (copy)`);
              setCopyPlanStart(upcomingMonday(new Date()));
              setCopyPlanOpen(true);
            }}
            disabled={saving}
            title="Copy plan"
            className={`${
              isEditMode ? "hidden" : "flex"
            } items-center gap-1 text-sm px-2.5 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50`}
          >
            <Copy className="w-3.5 h-3.5" />
            Copy plan
          </button>
          {!isEditMode && onComplete && editablePlan.status !== "completed" && (
            <button
              onClick={() => setConfirmComplete(true)}
              disabled={saving || completion.saving || awaitingPriorSave}
              className="text-sm px-2.5 py-1.5 rounded-lg border border-border text-textSecondary hover:text-textPrimary hover:bg-surface disabled:opacity-50"
            >
              {completion.saving ? "Completing…" : "Complete Plan"}
            </button>
          )}
          <button
            onClick={() => setConfirmDelete(true)}
            disabled={saving || completion.saving}
            title="Delete plan"
            className={`${
              isEditMode ? "hidden" : "inline-flex"
            } p-1.5 rounded-lg hover:bg-danger/10 text-textSecondary hover:text-danger disabled:opacity-50`}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
      </div>

      {/* When completed, the summary + editor share ONE scroll region so the
          summary renders at full height and all of it is reachable (the editor's
          own internal scroll goes inert here). For active/draft plans (no
          summary) the editor keeps its own flex-1 scroll, unchanged. */}
      {isCompleted ? (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <PlanCompletionSummary plan={editablePlan} />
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
        loading={isSavingDraft}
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
        loading={isSavingDraft}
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
        message="This will permanently delete the plan and all its sessions."
        confirmLabel="Delete Plan"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          onDelete();
        }}
        onCancel={() => setConfirmDelete(false)}
        loading={saving}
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
            <h3 className="font-bold text-textPrimary text-sm mb-4">
              Copy plan
            </h3>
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
