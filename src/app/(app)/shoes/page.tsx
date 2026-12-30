"use client";

import React, { useState, useEffect, useMemo, useId, useRef } from "react";
import { Pencil, Trash2, Plus, X, Footprints, History } from "lucide-react";

import { EmptyState } from "@/components/ui/EmptyState";
import { CardHeading, Chip, SurfaceHeader, Tile, TileGrid, cardClass, selectClass, iconButtonClass, primaryButtonClass, secondaryButtonClass, segmentButtonClass, segmentGroupClass } from "@/components/secondary/SurfacePrimitives";
import { ShoesSkeleton } from "./ShoesSkeleton";
import { ShoeRotation, ShoeUsage } from "./ShoeUsage";
import { shoeRotation } from "@/utils/reporting/shoeRotation";
import {
  readActivityReportReturn,
  rememberActivityReportReturn,
  restoreActivityReportPosition,
} from "@/utils/reporting/activityReportReturn";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {routineEnabled} from "@/services/routineRuns";
import { useAuth } from "@/hooks/useAuth";
import { useAppData } from "@/contexts/AppDataContext";
import { useShoeData } from "@/contexts/ShoeDataContext";
import { LoadErrorNotice } from "@/components/ui/LoadErrorNotice";
import { fetchHealthWorkouts } from "@/services/healthWorkouts";
import { DIRECT_WRITE_LIMIT_MS, SAVE_UNCONFIRMED, useSaveWithFeedback } from "@/hooks/useSaveWithFeedback";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import {
  changeShoeRule,
  createShoe,
  updateShoe,
  deleteShoe,
  saveShoeRule,
  type ShoeRuleAction,
  saveManualAssignments,
} from "@/services/shoes";
import { formatPace } from "@/utils/pace";
import { resolveActivityTitle } from "@/utils/resolveActivityTitle";
import { buildRunTitleMap, findActiveRunningPlan } from "@/utils/runPlanTitle";
import { type RunningPlan } from "@/types/plan";
import { formatShortDate, formatMonthYear, parseLocalDate } from "@/utils/dates";
import { projectShoeReplacement } from "@/utils/shoeProjection";
import { type HealthWorkout } from "@/types/healthWorkout";
import {
  type RunningShoe,
  type ShoeAutoAssignRule,
} from "@/types/shoe";
import { belongsToShoeRule, LEGACY_SHOE_RULE_TIME_ZONE, type ShoeAssignmentConflict } from "@/utils/shoeAutoAssign";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import {
  shoeAssignedRuns,
  totalShoeMileage,
} from "@/utils/shoeMileage";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function mileageBarColor(pct: number): string {
  if (pct > 0.9) return "bg-danger";
  if (pct > 0.7) return "bg-warning";
  return "bg-success";
}

function buildRuleDescription(rule: ShoeAutoAssignRule, shoeName: string): string {
  const scopeText =
    rule.scope === "outdoor"
      ? "outdoor runs"
      : rule.scope === "treadmill"
      ? "treadmill runs"
      : "all runs";

  let distText = "";
  if (rule.minDistance != null && rule.maxDistance != null) {
    distText = ` between ${rule.minDistance}–${rule.maxDistance} miles`;
  } else if (rule.minDistance != null) {
    distText = ` at least ${rule.minDistance} miles`;
  } else if (rule.maxDistance != null) {
    distText = ` up to ${rule.maxDistance} miles`;
  }

  let dateText = "";
  const fmt = (d: string) =>
    parseLocalDate(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  if (rule.startDate && rule.endDate) {
    dateText = ` from ${fmt(rule.startDate)} – ${fmt(rule.endDate)}`;
  } else if (rule.startDate) {
    dateText = ` from ${fmt(rule.startDate)}`;
  } else if (rule.endDate) {
    dateText = ` until ${fmt(rule.endDate)}`;
  }

  return `Assign ${shoeName} to ${scopeText}${distText}${dateText}`;
}

// ─── Mileage Bar ─────────────────────────────────────────────────────────────

function displayMileage(shoe: RunningShoe, activities: HealthWorkout[], assignments: Record<string, string | null>) {
  if (!Number.isFinite(shoe.startMileageOffset) || shoe.startMileageOffset < 0 ||
    shoeAssignedRuns(shoe, activities, assignments).some(run => !Number.isFinite(run.distanceMiles) || run.distanceMiles < 0)) return null;
  const total = totalShoeMileage(shoe, activities, assignments);
  return Number.isFinite(total) ? total : null;
}

interface MileageBarProps {
  miles: number | null;
  target: number | undefined;
}

function MileageBar({ miles, target }: MileageBarProps) {
  if (miles === null) return <p className="text-sm text-textSecondary">Mileage unavailable</p>;
  if (target === undefined || !Number.isFinite(target) || target <= 0) {
    return <p className="flex flex-wrap justify-between gap-2 text-sm">
      <strong>{miles.toFixed(1)} mi</strong>
      <span className="text-textSecondary">{target === undefined ? "No limit" : "Limit unavailable"}</span>
    </p>;
  }

  const pct = Math.min(1, miles / target);
  const color = mileageBarColor(pct);

  return (
    <div>
      <div className="flex justify-between mb-1">
        <span className="text-sm font-semibold text-textPrimary tabular-nums">
          {miles.toFixed(1)} mi
        </span>
        <span className="text-xs text-textSecondary">{target} mi limit</span>
      </div>
      <div className="h-2 bg-surface rounded-full overflow-hidden border border-border">
        <div
          className={`h-full rounded-full transition-all duration-500 ${color}`}
          style={{ width: `${pct * 100}%` }}
        />
      </div>
    </div>
  );
}

// ─── Shoe Card ────────────────────────────────────────────────────────────────

type ShoeInventory = "all" | "active" | "retired";
type UsageSelection = { shoeId: string | null };
type ShoeReportScope = { year: string; inventory: ShoeInventory; usage: UsageSelection | null; source: string | null };

interface ShoeCardProps {
  shoe: RunningShoe;
  activities: HealthWorkout[];
  assignments: Record<string, string | null>;
  onEdit: (shoe: RunningShoe) => void;
  onManageRuns: (shoe: RunningShoe) => void;
  year: string;
  usageRuns: HealthWorkout[];
  usageReady: boolean;
  showUsage: boolean;
  toggleUsage: () => void;
  /** Assignments or runs did not load: mileage and run count are unknown. */
  unavailable: boolean;
  children?: React.ReactNode;
}

function ShoeCard({ shoe, activities, assignments, onEdit, onManageRuns, year, usageRuns, usageReady, showUsage, toggleUsage, unavailable, children }: ShoeCardProps) {
  const assigned = shoeAssignedRuns(shoe, activities, assignments);
  const miles = unavailable ? null : displayMileage(shoe, activities, assignments);

  const totalTime = assigned.reduce((s, r) => s + r.durationSeconds, 0);
  const totalDist = assigned.reduce((s, r) => s + r.distanceMiles, 0);
  const avgPaceSec = totalDist > 0 ? totalTime / totalDist : 0;

  // Replacement projection from the recent (4-week) rate on THIS shoe.
  // null when no limit is set → the line is simply omitted.
  const projection = miles === null || !Number.isFinite(shoe.retirementMileageTarget) ||
    !shoe.retirementMileageTarget || shoe.retirementMileageTarget <= 0 ? null : projectShoeReplacement(
    { currentMiles: miles, limit: shoe.retirementMileageTarget },
    assigned.map((r) => ({
      dateISO: r.startDate.toISOString(),
      miles: r.distanceMiles,
    })),
  );

  const purchaseDateDisplay = shoe.purchaseDate
    ? parseLocalDate(shoe.purchaseDate).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "—";

  return (
    <div data-shoe-id={shoe.id} className={`${cardClass} flex flex-col gap-3`}>
      <CardHeading
        icon={
          <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${shoe.isRetired ? "bg-surface text-textSecondary" : "bg-primary/10 text-primary"}`} aria-hidden="true">
            <Footprints size={18} />
          </span>
        }
        actions={
          <button
            type="button"
            onClick={() => onEdit(shoe)}
            aria-label="Edit shoe"
            title={`Edit ${shoe.name}`}
            className={iconButtonClass}
          >
            <Pencil size={16} aria-hidden="true" />
          </button>
        }
      >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-lg font-semibold leading-tight text-textPrimary [overflow-wrap:break-word]">{shoe.name}</h3>
            <Chip tone={shoe.isRetired ? "neutral" : "success"}>{shoe.isRetired ? "Retired" : "Active"}</Chip>
          </div>
          {(shoe.brand || shoe.model) && (
            <p className="mt-0.5 text-sm text-textSecondary [overflow-wrap:break-word]">
              {[shoe.brand, shoe.model].filter(Boolean).join(" ")}
            </p>
          )}
      </CardHeading>

      {/* Mileage bar + replacement projection */}
      <div className="rounded-xl bg-surface px-3 py-2.5">
        <p className="mb-1 text-xs text-textSecondary">Lifetime mileage</p>
        <MileageBar miles={miles} target={shoe.retirementMileageTarget} />
        {projection && (
          <p
            className={`text-xs mt-1.5 ${
              projection.state === "over"
                ? "text-danger"
                : projection.state === "approaching"
                  ? "text-warning"
                  : "text-textSecondary"
            }`}
          >
            {projection.state === "over"
              ? `Past ${shoe.retirementMileageTarget} mi limit · replace`
              : projection.state === "inactive"
                ? `~${Math.round(projection.milesRemaining)} mi left · no recent miles`
                : `~${Math.round(projection.milesRemaining)} mi left · ~${formatMonthYear(
                    projection.projectedDate!,
                  )} at current pace`}
          </p>
        )}
        {projection && (
          <p className="mt-0.5 text-xs tabular-nums text-textSecondary">
            Last 28 days · {projection.recentMilesPerWeek.toFixed(1)} mi/week
          </p>
        )}
      </div>

      <TileGrid columns={3}>
        <Tile label="Runs" value={unavailable ? "—" : assigned.length} />
        <Tile label="Avg Pace" value={avgPaceSec > 0 ? `${formatPace(avgPaceSec)} /mi` : "—"} />
        <Tile label="Purchased" value={purchaseDateDisplay} />
      </TileGrid>
      {shoe.startMileageOffset > 0 && Number.isFinite(shoe.startMileageOffset) && (
        <p className="-mt-1 text-xs text-textSecondary">Includes {shoe.startMileageOffset.toFixed(1)} mi starting offset.</p>
      )}

      {(usageReady || !unavailable) && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        {usageReady && (
          <button type="button" aria-expanded={showUsage} aria-label={`Usage history for ${shoe.name}`}
            onClick={toggleUsage} className="min-h-11 rounded-lg px-1 text-left text-sm font-semibold text-primary hover:underline">
            {year} usage · {usageRuns.reduce((sum, run) => sum + run.distanceMiles, 0).toFixed(1)} mi · {usageRuns.length} {usageRuns.length === 1 ? "run" : "runs"}
          </button>
        )}
        {!unavailable && <button type="button" onClick={() => onManageRuns(shoe)}
          className="ml-auto min-h-11 rounded-lg px-1 text-left text-sm font-semibold text-primary hover:underline">
          Manage Runs →
        </button>}
      </div>}
      {showUsage && children}
    </div>
  );
}

// ─── Modal shell ──────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  onSave,
  children,
}: {
  title: string;
  onClose: () => void;
  onSave?: () => void;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    cancel.current?.focus();
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);

  function handleKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
    if (event.key !== "Tab") return;
    const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], select:not(:disabled), input:not(:disabled):not([type="radio"]), input[type="radio"]:checked:not(:disabled), textarea:not(:disabled)',
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 overflow-hidden"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={handleKeys} className="relative z-10 bg-card rounded-2xl shadow-xl border border-border w-full max-w-[480px] flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10">
          <button ref={cancel} type="button" onClick={onClose} className="min-h-11 rounded-lg px-2 text-sm font-medium text-textSecondary hover:bg-surface">
            Cancel
          </button>
          <h2 id={titleId} className="text-sm font-semibold text-textPrimary">{title}</h2>
          {onSave ? (
            <button type="button" onClick={onSave} className="min-h-11 rounded-lg px-2 text-sm font-semibold text-primary hover:bg-primary/10">
              Save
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

// ─── Add/Edit Shoe Modal ──────────────────────────────────────────────────────

interface ShoeFormState {
  name: string;
  brand: string;
  model: string;
  purchaseDate: string;
  startMileageOffset: string;
  retirementMileageTarget: string;
  notes: string;
  isRetired: boolean;
}

interface AddEditShoeModalProps {
  shoe: RunningShoe | null;
  onSave: (shoe: RunningShoe, isNew: boolean) => Promise<void>;
  onDelete: (shoe: RunningShoe) => void;
  onClose: () => void;
}

function AddEditShoeModal({
  shoe,
  onSave,
  onDelete,
  onClose,
}: AddEditShoeModalProps) {
  const isNew = !shoe;

  const [form, setForm] = useState<ShoeFormState>(() => ({
    name: shoe?.name ?? "",
    brand: shoe?.brand ?? "",
    model: shoe?.model ?? "",
    purchaseDate: shoe?.purchaseDate ?? "",
    startMileageOffset: String(shoe?.startMileageOffset ?? 0),
    retirementMileageTarget: shoe?.retirementMileageTarget != null
      ? String(shoe.retirementMileageTarget)
      : "",
    notes: shoe?.notes ?? "",
    isRetired: shoe?.isRetired ?? false,
  }));
  const [initialForm] = useState<ShoeFormState>(() => ({ ...form }));
  const isDirty = JSON.stringify(form) !== JSON.stringify(initialForm);
  useUnsavedChanges(isDirty);

  const [, setSaving] = useState(false);
  const [error, setError] = useState("");

  function set(field: keyof ShoeFormState, value: string | boolean) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function doSave() {
    setError("");
    if (!form.name.trim()) {
      setError("Shoe name is required.");
      return;
    }

    setSaving(true);
    try {
      const data: Omit<RunningShoe, "id" | "addedAt"> = {
        name: form.name.trim(),
        brand: form.brand.trim() || '',
        model: form.model.trim() || '',
        purchaseDate: form.purchaseDate || undefined,
        startMileageOffset: parseFloat(form.startMileageOffset) || 0,
        retirementMileageTarget: form.retirementMileageTarget
          ? Number(form.retirementMileageTarget)
          : undefined,
        notes: form.notes.trim() || '',
        isRetired: form.isRetired,
        autoAssignRules: shoe?.autoAssignRules ?? [],
      };

      const full: RunningShoe = shoe
        ? { ...shoe, ...data }
        : { ...data, id: "", addedAt: "" };

      await onSave(full, isNew);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await doSave();
  }

  const notesLen = form.notes.length;

  return (
    <Modal title={isNew ? "Add Shoe" : "Edit Shoe"} onClose={onClose} onSave={doSave}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {/* Name */}
        <div>
          <label className="block text-xs font-semibold text-textSecondary mb-1">
            Shoe Name <span className="text-danger">*</span>
          </label>
          <input
            type="text"
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
            placeholder="e.g. Brooks Ghost 16"
            className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        {/* Brand / Model */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">Brand</label>
            <input
              type="text"
              value={form.brand}
              onChange={(e) => set("brand", e.target.value)}
              placeholder="Brooks"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">Model</label>
            <input
              type="text"
              value={form.model}
              onChange={(e) => set("model", e.target.value)}
              placeholder="Ghost 16"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        {/* Purchase Date */}
        <div>
          <label className="block text-xs font-semibold text-textSecondary mb-1">
            Purchase Date
          </label>
          <input
            type="date"
            value={form.purchaseDate}
            onChange={(e) => set("purchaseDate", e.target.value)}
            className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        {/* Start mileage / Retirement limit */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">
              Miles at Import
            </label>
            <input
              type="number"
              min="0"
              step="0.1"
              value={form.startMileageOffset}
              onChange={(e) => set("startMileageOffset", e.target.value)}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <p className="text-xs text-textSecondary mt-1">
              Existing mileage before tracking
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">
              Retire At (miles)
            </label>
            <input
              type="number"
              min="0"
              step="1"
              value={form.retirementMileageTarget}
              onChange={(e) => set("retirementMileageTarget", e.target.value)}
              placeholder="e.g. 400"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        {/* Notes */}
        <div>
          <label className="block text-xs font-semibold text-textSecondary mb-1">Notes</label>
          <textarea
            value={form.notes}
            onChange={(e) => set("notes", e.target.value.slice(0, 200))}
            rows={3}
            className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary resize-none"
          />
          <p className="text-xs text-textSecondary mt-1 text-right">{notesLen}/200</p>
        </div>

        {/* Retired toggle */}
        <div className="flex items-center justify-between py-1">
          <span className="text-sm text-textPrimary">Mark as Retired</span>
          <button
            type="button"
            onClick={() => set("isRetired", !form.isRetired)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors
              ${form.isRetired ? "bg-border" : "bg-primary"}`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-card shadow transition-transform
                ${form.isRetired ? "translate-x-6" : "translate-x-1"}`}
            />
          </button>
        </div>

        {error && (
          <p className="text-sm text-danger">{error}</p>
        )}

        {/* Actions */}
        <div className="flex items-center justify-between pt-2 border-t border-border">
          {!isNew ? (
            <button
              type="button"
              onClick={() => onDelete(shoe!)}
              className="flex items-center gap-1.5 text-sm text-danger hover:text-danger/80 transition-colors"
            >
              <Trash2 size={14} />
              Delete
            </button>
          ) : (
            <div />
          )}
          <div className="hidden" />
        </div>
      </form>
    </Modal>
  );
}

// ─── Add/Edit Rule Modal ──────────────────────────────────────────────────────

interface RuleFormState {
  shoeId: string;
  scope: "any" | "outdoor" | "treadmill";
  minDistance: string;
  maxDistance: string;
  startDate: string;
  endDate: string;
  isEnabled: boolean;
}

interface AddEditRuleModalProps {
  rule: ShoeAutoAssignRule | null;
  targetShoe: RunningShoe | null;
  activeShoes: RunningShoe[];
  onSave: (rule: ShoeAutoAssignRule) => Promise<void>;
  onClose: () => void;
}

function AddEditRuleModal({
  rule,
  targetShoe,
  activeShoes,
  onSave,
  onClose,
}: AddEditRuleModalProps) {
  const isNew = !rule;
  const [ruleId] = useState(() => rule?.id ?? crypto.randomUUID());
  const [timeZone] = useState(() => rule
    ? rule.timeZone ?? LEGACY_SHOE_RULE_TIME_ZONE
    : Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [form, setForm] = useState<RuleFormState>(() => ({
    shoeId: rule?.shoeId ?? targetShoe?.id ?? activeShoes[0]?.id ?? "",
    scope: rule?.scope ?? "any",
    minDistance: rule?.minDistance != null ? String(rule.minDistance) : "",
    maxDistance: rule?.maxDistance != null ? String(rule.maxDistance) : "",
    startDate: rule?.startDate ?? "",
    endDate: rule?.endDate ?? "",
    isEnabled: rule?.isEnabled ?? true,
  }));
  const [initialForm] = useState<RuleFormState>(() => ({ ...form }));
  const isDirty = JSON.stringify(form) !== JSON.stringify(initialForm);
  useUnsavedChanges(isDirty);

  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function set<K extends keyof RuleFormState>(field: K, value: RuleFormState[K]) {
    setForm((f) => ({ ...f, [field]: value }));
  }

  async function doSave() {
    if (saving) return;
    setError("");
    if (!form.shoeId) { setError("Shoe is required."); return; }

    setSaving(true);
    try {
      await onSave({
        id: ruleId,
        shoeId: form.shoeId,
        isEnabled: form.isEnabled,
        scope: form.scope,
        minDistance: form.minDistance ? Number(form.minDistance) : undefined,
        maxDistance: form.maxDistance ? Number(form.maxDistance) : undefined,
        startDate: form.startDate || undefined,
        endDate: form.endDate || undefined,
        timeZone,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await doSave();
  }

  const SCOPES: { value: RuleFormState["scope"]; label: string }[] = [
    { value: "any", label: "All Runs" },
    { value: "outdoor", label: "Outdoor Only" },
    { value: "treadmill", label: "Treadmill Only" },
  ];

  return (
    <Modal title={isNew ? "Add Rule" : "Edit Rule"} onClose={onClose} onSave={doSave}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {/* Shoe */}
        <div>
          <label className="block text-xs font-semibold text-textSecondary mb-1">
            Shoe <span className="text-danger">*</span>
          </label>
          <select
            aria-label="Shoe"
            disabled={!isNew}
            value={form.shoeId}
            onChange={(e) => set("shoeId", e.target.value)}
            className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="">Select shoe…</option>
            {(targetShoe && !isNew ? [targetShoe] : activeShoes).map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>

        {/* Scope */}
        <div>
          <label className="block text-xs font-semibold text-textSecondary mb-1">
            Workout Scope
          </label>
          <div className="flex rounded-lg border border-border overflow-hidden">
            {SCOPES.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                onClick={() => set("scope", value)}
                className={`flex-1 py-2 text-xs font-semibold transition-colors
                  ${form.scope === value
                    ? "bg-primary text-white"
                    : "text-textSecondary hover:bg-surface"
                  }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Distance range */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">
              Min Distance (mi)
            </label>
            <input
              type="number"
              min="0"
              step="0.1"
              value={form.minDistance}
              onChange={(e) => set("minDistance", e.target.value)}
              placeholder="Optional"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">
              Max Distance (mi)
            </label>
            <input
              type="number"
              min="0"
              step="0.1"
              value={form.maxDistance}
              onChange={(e) => set("maxDistance", e.target.value)}
              placeholder="Optional"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        {/* Date range */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">
              Start Date
            </label>
            <input
              type="date"
              aria-label="Start Date"
              value={form.startDate}
              onChange={(e) => set("startDate", e.target.value)}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-textSecondary mb-1">
              End Date
            </label>
            <input
              type="date"
              aria-label="End Date"
              value={form.endDate}
              onChange={(e) => set("endDate", e.target.value)}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm text-textPrimary bg-card focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        <p className="text-xs text-textSecondary">Dates are inclusive and use {timeZone}.</p>

        {isNew && <div className="flex items-center justify-between py-1">
          <span className="text-sm text-textPrimary">Enabled</span>
          <button
            type="button"
            role="switch"
            aria-label="Enabled"
            aria-checked={form.isEnabled}
            onClick={() => set("isEnabled", !form.isEnabled)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors
              ${form.isEnabled ? "bg-primary" : "bg-border"}`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-card shadow transition-transform
                ${form.isEnabled ? "translate-x-6" : "translate-x-1"}`}
            />
          </button>
        </div>}

        {error && <p className="text-sm text-danger">{error}</p>}

      </form>
    </Modal>
  );
}

// ─── Auto-Assignment Rules Section ────────────────────────────────────────────

interface AggregatedRule {
  rule: ShoeAutoAssignRule;
  shoe: RunningShoe;
}

interface AutoAssignRulesSectionProps {
  shoes: RunningShoe[];
  onAddRule: () => void;
  onEditRule: (r: AggregatedRule) => void;
  onDeleteRule: (r: AggregatedRule) => void;
  onToggleRule: (r: AggregatedRule) => void;
  onApplyRule: (r: AggregatedRule) => void;
  failed: boolean;
}

function AutoAssignRulesSection({
  shoes,
  onAddRule,
  onEditRule,
  onDeleteRule,
  onToggleRule,
  onApplyRule,
  failed,
}: AutoAssignRulesSectionProps) {
  const allRules: AggregatedRule[] = shoes.flatMap((shoe) =>
    (shoe.autoAssignRules ?? []).map((rule) => ({ rule, shoe }))
  );

  const shoeMap = Object.fromEntries(shoes.map((s) => [s.id, s]));

  return (
    <section aria-label="Auto-assignment rules" className={cardClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-textPrimary">
          Auto-Assignment Rules
        </h2>
        {!failed && <button
          type="button"
          onClick={onAddRule}
          className={secondaryButtonClass}
        >
          <Plus size={16} aria-hidden="true" />
          Add Rule
        </button>}
      </div>

      <p className="mt-1 mb-3 text-sm text-textSecondary">
        Rules assign shoes to runs automatically. Manual assignments always override rules.
        More specific rules take priority. The first match wins among equally specific rules.
      </p>

      {failed ? (
        <p className="py-3 text-sm text-textSecondary">Rules could not be loaded.</p>
      ) : allRules.length === 0 ? (
        <EmptyState
          title="No rules yet"
          description="Add a rule to automatically assign shoes to runs."
          action={
            <button
              onClick={onAddRule}
              className="text-sm text-primary hover:underline"
            >
              Add your first rule →
            </button>
          }
        />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {allRules.map(({ rule, shoe }) => (
            <li
              key={`${shoe.id}:${rule.id}`}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2"
            >
              {/* Enabled toggle */}
              <button
                type="button"
                onClick={() => onToggleRule({ rule, shoe })}
                className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-1"
                aria-label={rule.isEnabled ? "Disable rule" : "Enable rule"}
              >
                <span aria-hidden="true" className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors
                  ${rule.isEnabled ? "bg-primary" : "bg-border"}`}>
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-card shadow transition-transform
                      ${rule.isEnabled ? "translate-x-[18px]" : "translate-x-0.5"}`}
                  />
                </span>
              </button>

              {/* Description */}
              <p className={`min-w-0 flex-1 basis-56 text-sm ${rule.isEnabled ? "text-textPrimary" : "text-textSecondary"}`}>
                {buildRuleDescription(rule, shoeMap[rule.shoeId]?.name ?? "Unknown Shoe")}
                {!rule.isEnabled && <span className="ml-2"><Chip tone="neutral">Disabled</Chip></span>}
              </p>

              {/* Actions */}
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                {rule.isEnabled && <button
                  type="button"
                  onClick={() => onApplyRule({ rule, shoe })}
                  aria-label="Apply rule to past runs"
                  title="Apply rule to past runs"
                  className={iconButtonClass}
                >
                  <History size={16} aria-hidden="true" />
                </button>}
                <button
                  type="button"
                  onClick={() => onEditRule({ rule, shoe })}
                  aria-label="Edit rule"
                  title="Edit rule"
                  className={iconButtonClass}
                >
                  <Pencil size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteRule({ rule, shoe })}
                  aria-label="Delete rule"
                  title="Delete rule"
                  className={`${iconButtonClass} text-danger hover:bg-danger/10 hover:text-danger`}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type PendingRuleAction = AggregatedRule & { mode: "disable" | "enable" | "apply" };

function RuleActionModal({ pending, count, miles, onConfirm, onClose }: {
  pending: PendingRuleAction;
  count: number | null;
  miles: number | null;
  onConfirm: (action: ShoeRuleAction) => Promise<void>;
  onClose: () => void;
}) {
  const { rule, shoe, mode } = pending;
  const disabling = mode === "disable";
  const [action, setAction] = useState<ShoeRuleAction>(disabling ? "keep" : mode === "enable" ? "future" : "apply");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const title = disabling ? "Disable Shoe Assignment Rule?" :
    mode === "enable" ? "Enable Shoe Assignment Rule?" : "Apply Rule to Past Runs?";
  const button = disabling ? "Disable Rule" : mode === "enable" ? "Enable Rule" : "Apply Rule";
  const choices = disabling
    ? [{ value: "keep" as const, label: "Keep existing assignments" },
       { value: "remove" as const, label: "Remove existing rule-based assignments" }]
    : [{ value: "future" as const, label: "Apply to newly processed activities only" },
       { value: "retroactive" as const, label: "Also apply retroactively to qualifying activities" }];

  async function confirm(event: React.FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      await onConfirm(action);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The rule could not be updated.");
      lock.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal title={title} onClose={() => { if (!lock.current) onClose(); }}>
      <form onSubmit={confirm} className="flex flex-col gap-4">
        <p className="text-sm font-semibold text-textPrimary">{buildRuleDescription(rule, shoe.name)}</p>
        {disabling ? <>
          <p className="text-sm text-textSecondary">
            Disabling this rule stops automatic assignments from this rule. Choose what to do with the assignments it already made.
          </p>
          <p className="text-sm text-textSecondary">
            {count === null ? "Assigned activities could not be loaded."
              : <>{count} {count === 1 ? "activity" : "activities"} assigned by this rule{miles != null ? ` · ${miles.toFixed(1)} mi` : ""}</>}
          </p>
        </> : <p className="text-sm text-textSecondary">
          Applying the rule to past runs preserves existing assignments and reports conflicts for review.
        </p>}
        {mode !== "apply" && <fieldset disabled={saving} className="flex flex-col gap-3">
          <legend className="sr-only">Assignment options</legend>
          {choices.map((choice) => (
            <label key={choice.value} className="flex items-center gap-2 text-sm text-textPrimary">
              <input type="radio" name="rule-action" checked={action === choice.value} onChange={() => setAction(choice.value)} />
              {choice.label}
            </label>
          ))}
        </fieldset>}
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button type="submit" disabled={saving} className={`self-end px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50 ${disabling ? "bg-danger" : "bg-primary"}`}>
          {saving ? "Saving…" : button}
        </button>
      </form>
    </Modal>
  );
}

// ─── Runs Slide-Over Panel ────────────────────────────────────────────────────

type AssignmentChange = { activityId: string; shoeId: string | null };

interface RunsPanelProps {
  shoe: RunningShoe;
  activities: HealthWorkout[];
  assignments: Record<string, string | null>;
  activeRunningPlan: RunningPlan | null;
  onClose: () => void;
  onAssignmentChange: (activityId: string, shoeId: string | null) => void;
  saving: boolean;
  /** The last change, while its save is unconfirmed. */
  failedChange: (AssignmentChange & { error: string }) | null;
}

function RunsPanel({
  shoe,
  activities,
  assignments,
  activeRunningPlan,
  onClose,
  onAssignmentChange,
  saving,
  failedChange,
}: RunsPanelProps) {
  const [isVisible, setIsVisible] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [search, setSearch] = useState("");

  // Animate in on mount
  useEffect(() => {
    const t = setTimeout(() => setIsVisible(true), 10);
    return () => clearTimeout(t);
  }, []);

  const runs = useMemo(
    () => activities.filter((a) => a.isRunLike),
    [activities]
  );

  // workoutId → matched plan-entry title context (priority-1 run label).
  const runTitleMap = useMemo(
    () => buildRunTitleMap(activeRunningPlan, activities),
    [activeRunningPlan, activities]
  );

  const assignedRuns = useMemo(
    () =>
      runs
        .filter((r) => assignments[r.workoutId] === shoe.id)
        .sort((a, b) => b.startDate.getTime() - a.startDate.getTime()),
    [runs, assignments, shoe.id]
  );

  const miles = displayMileage(shoe, activities, assignments);
  const failedRun = failedChange && runs.find((run) => run.workoutId === failedChange.activityId);

  // Picker: show runs not assigned to any other shoe + runs assigned to this shoe
  const pickerRuns = useMemo(() => {
    const base = runs.filter((r) => {
      const a = assignments[r.workoutId];
      return a == null || a === shoe.id;
    });
    const q = search.trim().toLowerCase();
    const filtered = q
      ? base.filter((r) => r.displayType.toLowerCase().includes(q))
      : base;
    return [...filtered].sort(
      (a, b) => b.startDate.getTime() - a.startDate.getTime()
    );
  }, [runs, assignments, shoe.id, search]);

  return (
    <>
      {/* Overlay */}
      <div
        className="fixed inset-0 bg-black/40 z-40"
        onClick={onClose}
      />

      {/* Slide-over panel */}
      <div
        className={`fixed right-0 top-0 h-full w-full max-w-md bg-card shadow-xl z-50 flex flex-col transition-transform duration-300 ${
          isVisible ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {/* Sticky header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card sticky top-0 z-10">
          <button
            onClick={onClose}
            className="text-sm text-textSecondary hover:text-textPrimary flex items-center gap-1 transition-colors"
          >
            ← Close
          </button>
          <h2 className="text-sm font-semibold text-textPrimary truncate mx-2 flex-1 text-center">
            {shoe.name}
          </h2>
          <span className="text-sm font-semibold text-textPrimary tabular-nums shrink-0">
            {miles === null ? "Mileage unavailable" : `${miles.toFixed(1)} mi`}
          </span>
        </div>

        {failedChange && (
          <div className="flex flex-col items-start gap-2 border-b border-border p-4">
            <p role="alert" className="text-sm text-danger [overflow-wrap:break-word]">
              {failedRun && <strong className="block">
                {formatShortDate(failedRun.startDate)} · {resolveActivityTitle({
                  customTitle: failedRun.customTitle,
                  activityType: failedRun.displayType,
                  distanceMiles: failedRun.distanceMiles,
                  matchedPlanEntry: runTitleMap.get(failedRun.workoutId) ?? null,
                })}
              </strong>}
              {failedChange.error}
            </p>
            <button type="button" className={secondaryButtonClass}
              onClick={() => onAssignmentChange(failedChange.activityId, failedChange.shoeId)}>
              Try again
            </button>
          </div>
        )}

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-4">
          {showPicker ? (
            <>
              {/* Picker header */}
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-textPrimary">Add Runs</h3>
                <button
                  onClick={() => {
                    setShowPicker(false);
                    setSearch("");
                  }}
                  className="text-sm font-semibold text-primary"
                >
                  Done
                </button>
              </div>

              {/* Search bar */}
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or date…"
                className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-card text-textPrimary mb-3 focus:outline-none focus:ring-2 focus:ring-primary"
              />

              {/* Picker run list */}
              {pickerRuns.length === 0 ? (
                <p className="text-sm text-textSecondary text-center py-8">No runs found.</p>
              ) : (
                <div className="flex flex-col">
                  {pickerRuns.map((run) => {
                    const isChecked = assignments[run.workoutId] === shoe.id;
                    return (
                      <label
                        key={run.workoutId}
                        className="flex items-center gap-3 py-2.5 px-3 rounded-xl hover:bg-surface cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={saving}
                          onChange={(e) => onAssignmentChange(run.workoutId, e.target.checked ? shoe.id : null)}
                          className="w-4 h-4 accent-primary shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs text-textSecondary shrink-0">
                              {formatShortDate(run.startDate)}
                            </span>
                            <span className="text-sm font-medium text-textPrimary truncate">
                              {resolveActivityTitle({
                                customTitle: run.customTitle,
                                activityType: run.displayType,
                                distanceMiles: run.distanceMiles,
                                matchedPlanEntry: runTitleMap.get(run.workoutId) ?? null,
                              })}
                            </span>
                          </div>
                          <div className="text-xs text-textSecondary mt-0.5">
                            {run.distanceMiles.toFixed(1)} mi
                            {run.avgPaceSecPerMile
                              ? ` · ${Math.floor(run.avgPaceSecPerMile / 60)}:${String(Math.round(run.avgPaceSecPerMile % 60)).padStart(2, "0")}/mi`
                              : ""}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              {/* Section 1: Mileage bar */}
              <div className="mb-4">
                <MileageBar miles={miles} target={shoe.retirementMileageTarget} />
              </div>

              {/* Section 2: Add Runs button */}
              <button
                onClick={() => setShowPicker(true)}
                className="w-full flex items-center justify-center gap-2 py-2.5 border-2 border-dashed border-border rounded-xl text-sm font-medium text-textSecondary hover:border-primary hover:text-primary transition-colors mb-5"
              >
                <Plus size={14} />
                Add Runs
              </button>

              {/* Section 3: Assigned runs list */}
              <h3 className="text-xs font-semibold uppercase tracking-widest text-textSecondary mb-2">
                Assigned Runs
              </h3>

              {assignedRuns.length === 0 ? (
                <p className="text-sm text-textSecondary italic text-center py-6">
                  No runs assigned yet. Use &apos;Add Runs&apos; to assign.
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {assignedRuns.map((run) => (
                    <div
                      key={run.workoutId}
                      className="flex items-center gap-3 py-2.5 px-3 rounded-xl hover:bg-surface group"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs text-textSecondary shrink-0">
                            {formatShortDate(run.startDate)}
                          </span>
                          <span className="text-sm font-medium text-textPrimary truncate">
                            {resolveActivityTitle({
                              customTitle: run.customTitle,
                              activityType: run.displayType,
                              distanceMiles: run.distanceMiles,
                              matchedPlanEntry: runTitleMap.get(run.workoutId) ?? null,
                            })}
                          </span>
                        </div>
                        <div className="text-xs text-textSecondary mt-0.5">
                          {run.distanceMiles.toFixed(1)} mi
                          {run.avgPaceSecPerMile
                            ? ` · ${Math.floor(run.avgPaceSecPerMile / 60)}:${String(Math.round(run.avgPaceSecPerMile % 60)).padStart(2, "0")}/mi`
                            : ""}
                          {run.avgHeartRate != null ? ` · ${Math.round(run.avgHeartRate)} bpm` : ""}
                        </div>
                      </div>
                      <button
                        onClick={() => onAssignmentChange(run.workoutId, null)}
                        disabled={saving}
                        type="button"
                        className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-textSecondary transition-opacity hover:bg-surface hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                        aria-label="Remove assignment"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ShoesPage() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const [saved] = useState(() => readActivityReportReturn<ShoeReportScope>("/shoes", uid));
  const now = new Date();
  const [year, setYear] = useState(saved?.scope.year ?? String(now.getFullYear()));
  const [inventory, setInventory] = useState<ShoeInventory>(saved?.scope.inventory ?? "all");
  const [usage, setUsage] = useState<UsageSelection | null>(saved?.scope.usage ?? null);
  const [usageSource, setUsageSource] = useState<string | null>(saved?.scope.source ?? null);
  const returnFallback = useRef<HTMLSelectElement>(null);
  const restored = useRef(false);
  const { workouts, overrides, plans, workoutsLoading, workoutsHistoryComplete, withdrawnWorkoutIds, workoutsResolution, overridesResolution, refreshWorkouts, refreshOverrides } = useAppData();
  const { shoes, assignments, manual, automatic, loading: shoesLoading, retry, error, shoesFailed, assignmentsFailed } = useShoeData();
  const [older, setOlder] = useState<{ uid: string; workouts: HealthWorkout[] } | null>(null);
  const [historyError, setHistoryError] = useState(false);

  // A complete reconciliation supersedes this fallback, including rows
  // absent from the latest snapshot. Never reuse it on a later truncation.
  if (workoutsHistoryComplete && (older || historyError)) {
    setOlder(null);
    setHistoryError(false);
  }
  const needsArchive = !routineEnabled() && workoutsHistoryComplete === false &&
    workoutsResolution !== "error" && !workoutsLoading;

  // The shared list has a cap. Include older saved assignments in lifetime mileage.
  useEffect(() => {
    if (!needsArchive || !uid || older?.uid === uid || historyError) return;
    let current = true;
    fetchHealthWorkouts(uid, { serverOnly: true }).then((all) => {
      if (current) setOlder({ uid, workouts: all });
    }).catch((cause) => {
      if (!current) return;
      console.error("[Shoes] Unable to load full history", cause);
      setHistoryError(true);
    });
    return () => { current = false; };
  }, [uid, older, needsArchive, historyError]);

  const activities = useMemo(() => {
    const complete = new Map(
      (!routineEnabled() && !workoutsHistoryComplete && older?.uid === uid ? older.workouts : [])
        .filter(run => !withdrawnWorkoutIds?.has(run.workoutId))
        .map(run => [run.workoutId, run]),
    );
    for (const run of workouts) complete.set(run.workoutId, run);
    return selectEffectiveWorkouts([...complete.values()].sort((a, b) => b.startDate.getTime() - a.startDate.getTime()), overrides);
  }, [workouts, older, uid, overrides, workoutsHistoryComplete, withdrawnWorkoutIds]);
  const activeRunningPlan = useMemo(() => findActiveRunningPlan(plans), [plans]);
  // Without assignments or runs, a shoe's mileage and run count are unknown, not zero.
  const activityUnavailable = assignmentsFailed || (workoutsResolution === "error" && activities.length === 0);
  const loading = shoesLoading || workoutsLoading ||
    (needsArchive && older?.uid !== uid && !historyError);
  const [editingShoe, setEditingShoe] = useState<RunningShoe | null | "new">(null);
  const [editingRule, setEditingRule] = useState<{ rule: ShoeAutoAssignRule | null; shoe: RunningShoe | null } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<RunningShoe | null>(null);
  const [deleteRuleConfirm, setDeleteRuleConfirm] = useState<AggregatedRule | null>(null);
  const [pending, setPending] = useState<PendingRuleAction | null>(null);
  const [result, setResult] = useState<{ count: number; conflicts: ShoeAssignmentConflict[] } | null>(null);
  const [runsPanel, setRunsPanel] = useState<RunningShoe | null>(null);
  const [assignmentChange, setAssignmentChange] = useState<AssignmentChange | null>(null);
  const assignment = useSaveWithFeedback<AssignmentChange & { uid: string }>(
    (change) => saveManualAssignments(change.uid, { [change.activityId]: change.shoeId }),
    { message: SAVE_UNCONFIRMED, timeLimitMs: DIRECT_WRITE_LIMIT_MS, onSaved: () => {} },
  );

  useEffect(() => {
    const isOpen = editingShoe !== null || editingRule !== null || !!deleteConfirm || !!deleteRuleConfirm || !!runsPanel || !!pending;
    document.body.style.overflow = isOpen ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [editingShoe, editingRule, deleteConfirm, deleteRuleConfirm, runsPanel, pending]);

  const activeShoes = inventory === "retired" ? [] : shoes.filter((s) => !s.isRetired);
  const retiredShoes = inventory === "active" ? [] : shoes.filter((s) => s.isRetired);
  const years = [...new Set([now.getFullYear(), Number(year), ...activities.filter((run) => run.isRunLike)
    .map((run) => run.startDate.getFullYear())])].filter((value) => Number.isInteger(value) && value > 0)
    .sort((a, b) => b - a);
  const usageReady = workoutsResolution === "success" && overridesResolution === "success" && !error && !(needsArchive && historyError);
  const yearRuns = activities.filter((run) => run.isRunLike && run.startDate <= now &&
    String(run.startDate.getFullYear()) === year);
  const rotation = shoeRotation(activities, assignments, now);

  const usagePending = workoutsResolution === "loading" || overridesResolution === "loading";
  useEffect(() => {
    if (loading || usagePending || !saved || restored.current) return;
    restored.current = true;
    restoreActivityReportPosition(saved.position, returnFallback.current);
  }, [loading, saved, usagePending]);

  function toggleUsage(shoeId: string | null) {
    setUsage(usage?.shoeId === shoeId ? null : { shoeId });
    setUsageSource(null);
  }

  function openUsageRun(runId: string, panel: HTMLElement | null) {
    rememberActivityReportReturn(uid, { year, inventory, usage, source: usageSource },
      `shoe-usage-run:${runId}`, panel);
  }

  function shoeCard(shoe: RunningShoe) {
    const usageRuns = shoeAssignedRuns(shoe, yearRuns, assignments);
    const showUsage = usageReady && usage?.shoeId === shoe.id;
    return (
      <ShoeCard key={shoe.id} shoe={shoe} activities={activities} assignments={assignments}
        onEdit={setEditingShoe} onManageRuns={setRunsPanel} year={year} usageRuns={usageRuns} usageReady={usageReady}
        showUsage={showUsage} toggleUsage={() => toggleUsage(shoe.id)} unavailable={activityUnavailable}>
        {showUsage && <ShoeUsage runs={usageRuns} assignments={assignments} source={usageSource} onSource={setUsageSource} onNavigate={openUsageRun} />}
      </ShoeCard>
    );
  }
  const ruleRuns = new Set(pending ? Object.keys(automatic).filter((id) =>
    !Object.hasOwn(manual, id) && belongsToShoeRule(automatic[id], { shoeId: pending.shoe.id, ruleId: pending.rule.id }),
  ) : []);
  const ruleMiles = ruleRuns.size ? activities.reduce((sum, run) =>
    sum + (ruleRuns.has(run.workoutId) ? run.distanceMiles : 0), 0) : 0;

  function handlePanelAssignmentChange(activityId: string, shoeId: string | null) {
    if (!uid || assignment.saving) return;
    setAssignmentChange({ activityId, shoeId });
    void assignment.run({ uid, activityId, shoeId });
  }

  // Closing during a save would hide its failure.
  function closeRunsPanel() {
    if (assignment.saving) return;
    assignment.clearError();
    setRunsPanel(null);
  }

  async function handleSaveShoe(shoe: RunningShoe, isNew: boolean) {
    if (!uid) return;
    if (isNew) {
      await createShoe(uid, shoe);
    } else {
      await updateShoe(uid, shoe.id, {
        name: shoe.name, brand: shoe.brand, model: shoe.model, purchaseDate: shoe.purchaseDate,
        startMileageOffset: shoe.startMileageOffset, retirementMileageTarget: shoe.retirementMileageTarget,
        notes: shoe.notes, isRetired: shoe.isRetired,
      });
    }
    setEditingShoe(null);
  }

  async function handleDeleteShoe(shoe: RunningShoe) {
    if (!uid) return;
    await deleteShoe(uid, shoe.id);
    setDeleteConfirm(null);
    setEditingShoe(null);
    setRunsPanel(null);
  }

  async function handleSaveRule(rule: ShoeAutoAssignRule) {
    if (!uid) return;
    await saveShoeRule(uid, rule, !!editingRule?.rule);
    setEditingRule(null);
  }

  async function handleRuleAction(item: AggregatedRule, action: ShoeRuleAction) {
    if (!uid) return;
    const outcome = await changeShoeRule(uid, { shoeId: item.shoe.id, ruleId: item.rule.id }, action);
    setResult(action === "retroactive" || action === "apply" ? outcome : null);
    setPending(null);
    setDeleteRuleConfirm(null);
  }

  if (loading) {
    return <ShoesSkeleton />;
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-6xl flex-col gap-4">
      <SurfaceHeader
        title="Shoes"
        subtitle="Lifetime mileage, 28-day rotation and automatic assignment."
        action={
          <button type="button" onClick={() => setEditingShoe("new")} className={primaryButtonClass}>
            <Plus size={16} aria-hidden="true" />
            Add Shoe
          </button>
        }
      />

      {error && <LoadErrorNotice onRetry={retry}
        message={shoesFailed ? "Shoes and rules could not be loaded." : error} />}
      {(workoutsResolution === "error" || overridesResolution === "error") && <LoadErrorNotice
        message="Activities could not be loaded. Shoe mileage and run counts may be incomplete."
        onRetry={() => {
          if (workoutsResolution === "error") void refreshWorkouts();
          if (overridesResolution === "error") void refreshOverrides();
        }} />}
      {needsArchive && historyError && <LoadErrorNotice message="Older activities could not be loaded. Displayed mileage may be incomplete."
        onRetry={() => setHistoryError(false)} />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div role="group" className={segmentGroupClass} aria-label="Shoe inventory">
          {(["active", "retired", "all"] as const).map((value) => (
            <button key={value} type="button" aria-pressed={inventory === value}
              onClick={() => { setInventory(value); setUsage(null); setUsageSource(null); }}
              className={`${segmentButtonClass} sm:min-w-24`}>
              {value === "all" ? "All shoes" : value === "active" ? "Active" : "Retired"}
            </button>
          ))}
        </div>
        <label className="grid gap-1 text-sm text-textSecondary">
          Usage year
          <select ref={returnFallback} value={year} onChange={(event) => { setYear(event.currentTarget.value); setUsageSource(null); }}
            className={selectClass}>
            {years.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
      </div>
      {usageReady ? <ShoeRotation shoes={shoes} rotation={rotation} /> : (
        <p role="status" className="text-sm text-textSecondary">
          {workoutsResolution === "loading" || overridesResolution === "loading"
            ? "Loading shoe usage…" : "Shoe usage unavailable. Activity or assignment data could not be loaded."}
        </p>
      )}

      {usageReady && <section aria-label="Unassigned shoe history" className="min-w-0 rounded-2xl border border-border bg-card px-4 py-1">
        <button type="button" aria-expanded={usage?.shoeId === null} onClick={() => toggleUsage(null)}
          className="min-h-11 rounded-lg text-sm font-semibold text-primary hover:underline">
          Unassigned runs in {year} · {yearRuns.filter((run) => assignments[run.workoutId] == null).length}
        </button>
        {usage?.shoeId === null && <div className="pb-3"><ShoeUsage runs={yearRuns.filter((run) => assignments[run.workoutId] == null)} assignments={assignments}
          source={usageSource} onSource={setUsageSource} onNavigate={openUsageRun} /></div>}
      </section>}

      {/* Shoe inventory */}
      {shoesFailed ? null : shoes.length === 0 ? (
        <EmptyState
          title="No shoes yet"
          description="Add your running shoes to start tracking mileage."
          icon={<Footprints />}
          action={
            <button
              type="button"
              onClick={() => setEditingShoe("new")}
              className="min-h-11 text-sm font-semibold text-primary hover:underline"
            >
              Add your first shoe →
            </button>
          }
        />
      ) : (
        <>
          {activeShoes.length > 0 && (
            <section aria-label="Active shoes" className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {activeShoes.map(shoeCard)}
            </section>
          )}

          {retiredShoes.length > 0 && (
            <section aria-label="Retired shoes" className="grid gap-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-textSecondary">Retired Shoes</h2>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {retiredShoes.map(shoeCard)}
              </div>
            </section>
          )}
        </>
      )}

      {shoes.length > 0 && activeShoes.length + retiredShoes.length === 0 && (
        <EmptyState title={inventory === "active" ? "No active shoes" : "No retired shoes"} />
      )}

      {/* Auto-assignment rules */}
      <AutoAssignRulesSection
        failed={shoesFailed}
        shoes={shoes}
        onAddRule={() => setEditingRule({ rule: null, shoe: null })}
        onEditRule={({ rule, shoe }) => setEditingRule({ rule, shoe })}
        onDeleteRule={({ rule, shoe }) => setDeleteRuleConfirm({ rule, shoe })}
        onToggleRule={(item) => setPending({ ...item, mode: item.rule.isEnabled ? "disable" : "enable" })}
        onApplyRule={(item) => setPending({ ...item, mode: "apply" })}
      />

      {result && <div className={cardClass}>
        <p role="status" className="text-sm text-textPrimary">{result.count} {result.count === 1 ? "assignment" : "assignments"} saved.</p>
        {result.conflicts.length > 0 && <details className="mt-2 text-sm text-textSecondary">
          <summary className="cursor-pointer">{result.conflicts.length} {result.conflicts.length === 1 ? "conflict" : "conflicts"} to review</summary>
          <ul className="mt-2 space-y-1">
            {result.conflicts.map((conflict) => (
              <li key={conflict.workoutId}>
                <a href={`/runs/${encodeURIComponent(conflict.workoutId)}`} className="text-primary hover:underline">
                  {formatShortDate(conflict.date)} · {conflict.distanceMiles.toFixed(1)} mi
                </a>
                {" · "}{conflict.source === "precedence" ? "Higher-priority rule" : conflict.source === "manual" ? "Manual choice" : "Existing rule assignment"}
                {" · "}{conflict.shoeId == null ? "No shoe" : shoes.find((shoe) => shoe.id === conflict.shoeId)?.name ?? "Unknown shoe"}
              </li>
            ))}
          </ul>
        </details>}
      </div>}

      {pending && <RuleActionModal
        pending={pending}
        count={activityUnavailable ? null : ruleRuns.size}
        miles={needsArchive && historyError ? null : ruleMiles}
        onConfirm={(action) => handleRuleAction(pending, action)}
        onClose={() => setPending(null)}
      />}

      {/* Modals */}
      {editingShoe !== null && (
        <AddEditShoeModal
          shoe={editingShoe === "new" ? null : editingShoe}
          onSave={handleSaveShoe}
          onDelete={(s) => { setEditingShoe(null); setDeleteConfirm(s); }}
          onClose={() => setEditingShoe(null)}
        />
      )}

      <ConfirmDialog
        isOpen={!!deleteConfirm}
        title="Delete this shoe?"
        message="This will remove the shoe and all its mileage history. This cannot be undone."
        confirmLabel="Delete Shoe"
        confirmVariant="danger"
        onConfirm={() => deleteConfirm && handleDeleteShoe(deleteConfirm)}
        onCancel={() => setDeleteConfirm(null)}
      />

      <ConfirmDialog
        isOpen={!!deleteRuleConfirm}
        title="Delete this rule?"
        message="This stops future automatic assignments. Existing shoe assignments are kept."
        confirmLabel="Delete Rule"
        confirmVariant="danger"
        onConfirm={() => deleteRuleConfirm && handleRuleAction(deleteRuleConfirm, "delete")}
        onCancel={() => setDeleteRuleConfirm(null)}
      />

      {editingRule !== null && (
        <AddEditRuleModal
          rule={editingRule.rule}
          targetShoe={editingRule.shoe}
          activeShoes={activeShoes}
          onSave={handleSaveRule}
          onClose={() => setEditingRule(null)}
        />
      )}

      {/* Runs slide-over panel */}
      {runsPanel && (
        <RunsPanel
          shoe={runsPanel}
          activities={activities}
          assignments={assignments}
          activeRunningPlan={activeRunningPlan}
          onClose={closeRunsPanel}
          onAssignmentChange={handlePanelAssignmentChange}
          saving={assignment.saving}
          failedChange={assignment.error && assignmentChange ? { ...assignmentChange, error: assignment.error } : null}
        />
      )}
    </div>
  );
}
