"use client";

import React, { useState } from "react";
import { Plus, Pencil, Trash2 } from "lucide-react";
import { type RunningGoal, type GoalMetric } from "@/types/goal";
import { type HealthWorkout } from "@/types/healthWorkout";
import { createGoal, updateGoal, softDeleteGoal } from "@/services/goals";
import {
  computeGoalProgress,
  type GoalProgress,
  type GoalStatus,
} from "@/utils/goalProgress";
import { formatMiles, formatDuration } from "@/utils/pace";
import { ActionDialog } from "@/components/ui/redesign/ActionDialog";

// ─── Helpers ──────────────────────────────────────────────────────────────

function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function plusDaysISO(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseLocal(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

/** "May 1 – Jun 30, 2026" */
function formatGoalRange(startStr: string, endStr: string): string {
  const start = parseLocal(startStr);
  const end = parseLocal(endStr);
  const s = start.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const e = end.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${s} – ${e}`;
}

const METRIC_LABEL: Record<GoalMetric, string> = {
  distance: "Distance",
  time: "Time",
  count: "Run count",
};

const METRIC_BADGE_CLASS: Record<GoalMetric, string> = {
  // Matches the pill shape of RunTypeBadge (plans page), token colors only.
  distance: "bg-primary/10 text-primary",
  time: "bg-warning/15 text-warning",
  count: "bg-success/10 text-success",
};

const METRIC_UNIT: Record<GoalMetric, string> = {
  distance: "miles",
  time: "hours",
  count: "runs",
};

/** Format "actual / target" using existing formatters. */
function formatActualTarget(metric: GoalMetric, p: GoalProgress): string {
  if (metric === "distance") {
    return `${formatMiles(p.actual)} / ${formatMiles(p.target)} mi`;
  }
  if (metric === "time") {
    return `${formatDuration(p.actual)} / ${formatDuration(p.target)}`;
  }
  return `${p.actual} / ${p.target} runs`;
}

function progressColor(
  metric: GoalMetric,
  status: GoalStatus,
  met: boolean
): string {
  if (status === "upcoming") return "var(--color-border)";
  if (status === "completed")
    return met ? "var(--color-chart-success)" : "var(--color-chart-hr)";
  // active
  if (metric === "distance") return "var(--color-chart-pace)";
  if (metric === "time") return "var(--color-chart-warning)";
  return "var(--color-chart-success)"; // count
}

/** One status chip per goal, derived only from computeGoalProgress output. */
function goalStatusChip(progress: GoalProgress, valid: boolean): { label: string; tone: string } | null {
  if (progress.status === "upcoming") return { label: "Upcoming", tone: "border-border bg-surface text-textSecondary" };
  if (!valid) return null;
  if (progress.status === "completed") return progress.percent >= 100
    ? { label: "Met", tone: "border-success/30 bg-success/10 text-success" }
    : { label: "Missed", tone: "border-danger/30 bg-danger/10 text-danger" };
  if (progress.paceStatus === "ahead") return { label: "Ahead", tone: "border-success/30 bg-success/10 text-success" };
  if (progress.paceStatus === "behind") return { label: "Behind", tone: "border-warning/30 bg-warning/10 text-warning" };
  return { label: "On track", tone: "border-primary/30 bg-primary/10 text-primary" };
}

// ─── Goal card ────────────────────────────────────────────────────────────

function GoalCard({
  goal,
  progress,
  ready,
  onEdit,
  onDelete,
}: {
  goal: RunningGoal;
  progress: GoalProgress;
  ready: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const valid = ready && Number.isFinite(progress.percent) && Number.isFinite(progress.actual) &&
    progress.actual >= 0 && Number.isFinite(progress.target) && progress.target > 0;
  const percent = Math.min(100, Math.max(0, progress.percent));
  const met = progress.percent >= 100;
  const greyed = progress.status === "completed";
  const color = progressColor(goal.metric, progress.status, met);
  const chip = goalStatusChip(progress, valid);

  return (
    <article
      aria-label={goal.label}
      data-goal-status={chip?.label.toLowerCase().replace(" ", "-") ?? "unavailable"}
      className={`min-w-0 bg-card rounded-2xl border p-4 ${
        progress.status === "active" ? "border-border shadow-sm" : "border-border"
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h4
                  className={`font-semibold break-words ${
                    greyed ? "text-base text-textSecondary" : "text-base text-textPrimary"
                  }`}
                >
                  {goal.label}
                </h4>
                <span
                  className={`text-xs font-medium px-2 py-0.5 rounded-full ${METRIC_BADGE_CLASS[goal.metric]}`}
                >
                  {METRIC_LABEL[goal.metric]}
                </span>
              </div>
              <p className="text-xs text-textSecondary mt-0.5">
                {formatGoalRange(goal.startDate, goal.endDate)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {chip && (
                <span className={`mr-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${chip.tone}`}>{chip.label}</span>
              )}
              <button
                type="button"
                onClick={onEdit}
                title="Edit goal" aria-label={`Edit goal ${goal.label}`}
                className="grid h-11 w-11 place-items-center rounded-lg text-textSecondary hover:text-textPrimary hover:bg-surface"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onDelete}
                title="Delete goal" aria-label={`Delete goal ${goal.label}`}
                className="grid h-11 w-11 place-items-center rounded-lg text-textSecondary hover:text-danger hover:bg-surface"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Actual / target */}
          <p
            className={`mt-3 text-lg font-semibold tabular-nums break-words ${
              greyed ? "text-textSecondary" : "text-textPrimary"
            }`}
          >
            {valid ? formatActualTarget(goal.metric, progress) : "Progress unavailable"}
          </p>
          {valid && progress.status !== "upcoming" && (
            <div className="mt-2 flex items-center gap-3">
              <div role="progressbar" aria-label={goal.label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
                aria-valuetext={formatActualTarget(goal.metric, progress)} className="h-2 flex-1 overflow-hidden rounded-full bg-border">
                <div className="h-full rounded-full" style={{ width: percent + "%", backgroundColor: color }} />
              </div>
              {/* Bar is capped at 100%; the number is the real, uncapped value. */}
              <span className="min-w-12 text-right text-sm font-semibold tabular-nums">{Math.round(progress.percent)}%</span>
            </div>
          )}

          {/* Pace (Ahead / On track / Behind) and Met / Missed are carried by the status chip. */}
          {progress.status === "upcoming" && (
            <p className="text-xs mt-1 text-textSecondary">Progress starts {parseLocal(goal.startDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}.</p>
          )}
        </div>
      </div>
    </article>
  );
}

// ─── Goal form (modal) ───────────────────────────────────────────────────────

interface FormState {
  id: string | null;
  label: string;
  metric: GoalMetric;
  target: string;
  startDate: string;
  endDate: string;
}

function emptyForm(): FormState {
  return {
    id: null,
    label: "",
    metric: "distance",
    target: "",
    startDate: todayISO(),
    endDate: plusDaysISO(30),
  };
}

function GoalFormModal({
  initial,
  saving,
  error,
  onClose,
  onSave,
}: {
  initial: FormState;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (f: FormState) => void;
}) {
  const [form, setForm] = useState<FormState>(initial);
  const ids = { label: "goal-label", target: "goal-target", start: "goal-start", end: "goal-end" };

  return (
    <ActionDialog title={form.id ? "Edit Goal" : "New Goal"} busy={saving} onClose={onClose}>
      {/* TW-03B-10: at 320 px with 200 % text the form is about 9 rem wide; the
          title takes its own row and the body padding shrinks so the date
          fields show the full year. */}
      <form className="@container flex max-h-[85dvh] flex-col" onSubmit={(event) => { event.preventDefault(); onSave(form); }}>
        <div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-border p-2 @min-[20rem]:p-3">
          <button type="button" onClick={onClose} disabled={saving} className="min-h-11 rounded-lg px-3 text-sm text-textSecondary hover:bg-surface disabled:opacity-50">
            Cancel
          </button>
          <h3 className="order-first basis-full px-1 pt-1 text-base font-semibold text-textPrimary @min-[20rem]:order-none @min-[20rem]:basis-auto @min-[20rem]:p-0">
            {form.id ? "Edit Goal" : "New Goal"}
          </h3>
          <button
            type="submit"
            disabled={saving}
            className="min-h-11 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-primary/10 disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>

        <div className="overflow-y-auto flex-1 p-3 space-y-3 @min-[20rem]:p-5">
          {/* Label */}
          <div>
            <label htmlFor={ids.label} className="text-sm font-medium text-textPrimary block mb-1">
              Label <span className="text-danger" aria-hidden>*</span>
            </label>
            <input
              id={ids.label}
              required
              type="text"
              value={form.label}
              onChange={(e) => setForm({ ...form, label: e.target.value })}
              placeholder="e.g. June base miles"
              className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              autoFocus
            />
          </div>

          {/* Metric segmented toggle */}
          <fieldset>
            <legend className="text-sm font-medium text-textPrimary block mb-1">
              Metric
            </legend>
            <div className="flex flex-wrap gap-2">
              {(["distance", "time", "count"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={form.metric === m}
                  onClick={() => setForm({ ...form, metric: m })}
                  className={`min-h-11 flex-1 px-3 rounded-lg text-sm font-semibold transition-colors ${
                    form.metric === m
                      ? "bg-primary text-white"
                      : "border border-border text-textSecondary hover:text-textPrimary"
                  }`}
                >
                  {METRIC_LABEL[m]}
                </button>
              ))}
            </div>
          </fieldset>

          {/* Target */}
          <div>
            <label htmlFor={ids.target} className="text-sm font-medium text-textPrimary block mb-1">
              Target <span className="text-danger" aria-hidden>*</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                id={ids.target}
                required
                inputMode="decimal"
                type="number"
                min="0"
                step="any"
                value={form.target}
                onChange={(e) => setForm({ ...form, target: e.target.value })}
                className="min-w-0 flex-1 border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <span className="text-sm text-textSecondary w-12">
                {METRIC_UNIT[form.metric]}
              </span>
            </div>
          </div>

          {/* Dates */}
          <div>
            <label htmlFor={ids.start} className="text-sm font-medium text-textPrimary block mb-1">
              Start Date <span className="text-danger" aria-hidden>*</span>
            </label>
            <input
              id={ids.start}
              required
              type="date"
              value={form.startDate}
              onChange={(e) => setForm({ ...form, startDate: e.target.value })}
              className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <div>
            <label htmlFor={ids.end} className="text-sm font-medium text-textPrimary block mb-1">
              End Date <span className="text-danger" aria-hidden>*</span>
            </label>
            <input
              id={ids.end}
              required
              type="date"
              value={form.endDate}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })}
              className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>

          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </div>
      </form>
    </ActionDialog>
  );
}

// ─── Section ────────────────────────────────────────────────────────────────

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-textSecondary mb-2">
        {title}
      </h3>
      <div className="grid gap-3 md:grid-cols-2">{children}</div>
    </div>
  );
}

// ─── Goals Tab ────────────────────────────────────────────────────────────

interface GoalsTabProps {
  uid: string | null;
  goals: RunningGoal[];
  loading: boolean;
  runs: HealthWorkout[];
  ready?: boolean;
  /** Load failure from useGoals; shown instead of an empty list. */
  loadError?: Error | null;
  onChanged: () => void;
}

export function GoalsTab({ uid, goals, loading, runs, ready = true, loadError = null, onChanged }: GoalsTabProps) {
  const [formInitial, setFormInitial] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<RunningGoal | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const today = new Date();

  // Live goals only (soft-deleted goals have isActive === false).
  const live = goals.filter((g) => g.isActive !== false);
  const withProgress = live.map((goal) => ({
    goal,
    progress: computeGoalProgress(goal, runs, today),
  }));

  const active = withProgress.filter((g) => g.progress.status === "active");
  const upcoming = withProgress.filter((g) => g.progress.status === "upcoming");
  const completed = withProgress.filter((g) => g.progress.status === "completed");

  function openCreate() {
    setError(null);
    setFormInitial(emptyForm());
  }

  function openEdit(goal: RunningGoal) {
    setError(null);
    setFormInitial({
      id: goal.id,
      label: goal.label,
      metric: goal.metric,
      target:
        goal.metric === "time"
          ? String(goal.target / 3600)
          : String(goal.target),
      startDate: goal.startDate,
      endDate: goal.endDate,
    });
  }

  async function handleSave(f: FormState) {
    if (!uid) return;
    const label = f.label.trim();
    const targetNum = Number(f.target);
    if (!label) {
      setError("Label is required.");
      return;
    }
    if (!Number.isFinite(targetNum) || targetNum <= 0) {
      setError("Target must be greater than 0.");
      return;
    }
    if (f.endDate < f.startDate) {
      setError("End date must be on or after the start date.");
      return;
    }
    const targetStored = f.metric === "time" ? targetNum * 3600 : targetNum;

    setSaving(true);
    setError(null);
    try {
      if (f.id) {
        await updateGoal(uid, f.id, {
          label,
          metric: f.metric,
          target: targetStored,
          startDate: f.startDate,
          endDate: f.endDate,
        });
      } else {
        await createGoal(uid, {
          label,
          metric: f.metric,
          target: targetStored,
          startDate: f.startDate,
          endDate: f.endDate,
          isActive: true,
        });
      }
      setFormInitial(null);
      onChanged();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not save goal. Please try again."
      );
    } finally {
      setSaving(false);
    }
  }

  function handleDelete(goal: RunningGoal) {
    setDeleteError(null);
    setPendingDelete(goal);
  }

  async function confirmDelete() {
    if (!uid || !pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await softDeleteGoal(uid, pendingDelete.id);
      setPendingDelete(null);
      onChanged();
    } catch (e) {
      console.error("[GoalsTab] soft delete failed", e);
      setDeleteError("Deleting this goal wasn't confirmed. Check your goals before trying again.");
    } finally {
      setDeleting(false);
    }
  }

  const isEmpty = !loading && !loadError && live.length === 0;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="py-4 space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-textPrimary">Goals</h2>
          <button
            type="button"
            onClick={openCreate}
            disabled={!uid}
            className="flex min-h-11 items-center gap-1.5 px-4 rounded-xl bg-primary text-white text-sm font-semibold hover:bg-primary/90 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            New goal
          </button>
        </div>

        {!ready && !loading && !loadError && live.length > 0 && (
          <p role="status" className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-textSecondary">
            Recordings are not available yet, so goal progress is not shown.
          </p>
        )}
        {loading ? (
          <div role="status" aria-label="Loading goals" className="flex items-center justify-center h-32">
            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : loadError ? (
          <div role="alert" className="rounded-2xl border border-danger/30 bg-danger/5 p-4 text-sm">
            <p className="font-semibold text-textPrimary">Goals could not be loaded.</p>
            <p className="mt-1 text-textSecondary">No goals were changed. Check your connection and try again.</p>
            <button type="button" onClick={onChanged}
              className="mt-3 min-h-11 rounded-xl border border-border bg-card px-4 font-semibold hover:bg-surface">Try again</button>
          </div>
        ) : isEmpty ? (
          <p className="text-sm text-textSecondary text-center py-10">
            No goals yet. Use New goal to create your first one.
          </p>
        ) : (
          <div className="space-y-6">
            {active.length > 0 && (
              <Section title="Active">
                {active.map(({ goal, progress }) => (
                  <GoalCard
                    key={goal.id}
                    goal={goal}
                    progress={progress} ready={ready}
                    onEdit={() => openEdit(goal)}
                    onDelete={() => handleDelete(goal)}
                  />
                ))}
              </Section>
            )}
            {upcoming.length > 0 && (
              <Section title="Upcoming">
                {upcoming.map(({ goal, progress }) => (
                  <GoalCard
                    key={goal.id}
                    goal={goal}
                    progress={progress} ready={ready}
                    onEdit={() => openEdit(goal)}
                    onDelete={() => handleDelete(goal)}
                  />
                ))}
              </Section>
            )}
            {completed.length > 0 && (
              <Section title="Completed">
                {completed.map(({ goal, progress }) => (
                  <GoalCard
                    key={goal.id}
                    goal={goal}
                    progress={progress} ready={ready}
                    onEdit={() => openEdit(goal)}
                    onDelete={() => handleDelete(goal)}
                  />
                ))}
              </Section>
            )}
          </div>
        )}
      </div>

      {formInitial && (
        <GoalFormModal
          key={formInitial.id ?? "new"}
          initial={formInitial}
          saving={saving}
          error={error}
          onClose={() => setFormInitial(null)}
          onSave={handleSave}
        />
      )}

      {pendingDelete && (
        <ActionDialog title="Delete goal?" busy={deleting} onClose={() => setPendingDelete(null)}>
          <div className="p-5">
            <h3 className="text-lg font-semibold">Delete “{pendingDelete.label}”?</h3>
            <p className="mt-1 text-sm text-textSecondary">The goal is removed from this list. Your runs are not affected.</p>
            {deleteError && <p role="alert" className="mt-3 text-sm text-danger">{deleteError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setPendingDelete(null)} disabled={deleting}
                className="min-h-11 rounded-xl border border-border px-4 text-sm hover:bg-surface disabled:opacity-50">Keep goal</button>
              <button type="button" onClick={confirmDelete} disabled={deleting}
                className="min-h-11 rounded-xl bg-danger px-4 text-sm font-semibold text-white hover:bg-danger/90 disabled:opacity-50">
                {deleting ? "Deleting…" : "Delete goal"}
              </button>
            </div>
          </div>
        </ActionDialog>
      )}
    </div>
  );
}
