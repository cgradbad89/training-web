"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { RaceConfirmationEditor, type RaceConfirmationEditorProps } from "@/components/races/RaceConfirmationEditor";
import { isOwnerRaceConfirmationProductionEnabled, isRaceConfirmationEnabled } from "@/lib/racePerformanceGate";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import { ownerRaceConfirmationPrefill } from "@/utils/ownerRaceConfirmationPrefill";
import { buildRaceConfirmationInput } from "@/utils/raceConfirmation";
import type { RaceConfirmationDraft } from "@/types/raceConfirmation";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useAuth } from "@/hooks/useAuth";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import {
  createRace,
  updateRace,
  deleteRace,
  setActiveRace,
  associateRunWithRace,
  disassociateRunFromRace,
} from "@/services/races";
import { type RunningPlan, isRunningPlan } from "@/types/plan";
import { useAppData } from "@/contexts/AppDataContext";
import { PageHeader } from "@/components/layout/PageHeader";
import {
  type Race,
  type RaceDistance,
  RACE_DISTANCE_MILES,
  RACE_DISTANCE_LABELS,
} from "@/types";
import { type HealthWorkout } from "@/types/healthWorkout";
import {
  formatPace,
  formatDuration,
  parsePaceString,
} from "@/utils/pace";
import {
  parseLocalDate,
  daysUntil,
  isPastLocalDate,
  toLocalIsoDate,
} from "@/utils/dates";
import {
  Calendar,
  MapPin,
  Plus,
  Pencil,
  Trash2,
  Trophy,
  Star,
} from "lucide-react";

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Days-until math is shared app-wide via daysUntil (src/utils/dates.ts) so the
// Races page and Plan Insights can never disagree on a race's countdown.
const daysFromToday = daysUntil;

function raceMiles(race: Race): number {
  if (race.raceDistance === "custom") {
    return race.customDistanceMiles ?? 0;
  }
  return RACE_DISTANCE_MILES[race.raceDistance as Exclude<RaceDistance, "custom">];
}

function goalTime(paceSecPerMile: number, distanceMiles: number): string {
  if (!paceSecPerMile || !distanceMiles) return "—";
  const totalSeconds = paceSecPerMile * distanceMiles;
  return formatDuration(totalSeconds);
}

function formatRaceDate(dateStr: string): string {
  const d = parseLocalDate(dateStr);
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatActivityOption(a: HealthWorkout): string {
  const date = a.startDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
  const pace = a.avgPaceSecPerMile
    ? `${Math.floor(a.avgPaceSecPerMile / 60)}:${String(Math.round(a.avgPaceSecPerMile % 60)).padStart(2, "0")}/mi`
    : "—";
  return `${date} · ${a.distanceMiles.toFixed(1)} mi · ${pace}`;
}

/** Workouts within ±30 days of the race date */
function nearbyRuns(
  activities: HealthWorkout[],
  raceDateStr: string
): HealthWorkout[] {
  const raceMs = parseLocalDate(raceDateStr).getTime();
  const window = 30 * 86400000;
  return activities.filter((a) => {
    if (!a.isRunLike) return false;
    const diff = Math.abs(a.startDate.getTime() - raceMs);
    return diff <= window;
  });
}

function applyRaceData(
  race: Race,
  data: Partial<Omit<Race, "id" | "createdAt">>
): Race {
  const next = { ...race } as Race & Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

function withAssociatedRun(race: Race, run: HealthWorkout): Race {
  return applyRaceData(race, {
    actualRunId: run.workoutId,
    actualRunDate: toLocalIsoDate(run.startDate),
    actualRunDistanceMiles: run.distanceMiles,
    actualRunDurationSeconds: run.durationSeconds,
    actualRunAvgPace: run.avgPaceSecPerMile ?? undefined,
  });
}

function withoutAssociatedRun(race: Race): Race {
  const next = { ...race } as Race & Record<string, unknown>;
  for (const key of [
    "actualRunId",
    "actualRunDate",
    "actualRunDistanceMiles",
    "actualRunDurationSeconds",
    "actualRunAvgPace",
  ]) {
    delete next[key];
  }
  return next;
}

// ─── StatBlock ────────────────────────────────────────────────────────────────

function StatBlock({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-textSecondary">{label}</span>
      <span className="text-sm font-semibold text-textPrimary">{value}</span>
    </div>
  );
}

// ─── Past-race result helpers ────────────────────────────────────────────────

/** Compare actual vs target for "lower is better" metrics (pace, time).
 *  Returns a semantic color token; null when either input is missing. */
type ResultColor = "success" | "warning" | "danger" | null;

function compareLowerIsBetter(
  actual: number | undefined | null,
  target: number | undefined | null
): ResultColor {
  if (!actual || !target || actual <= 0 || target <= 0) return null;
  const pctOver = ((actual - target) / target) * 100;
  if (pctOver > 10) return "danger";
  if (pctOver > 5) return "warning";
  return "success"; // within 5% over, or under target
}

function resultColorClass(c: ResultColor): string {
  switch (c) {
    case "success": return "text-success";
    case "warning": return "text-warning";
    case "danger":  return "text-danger";
    default:        return "text-textPrimary";
  }
}

/** Side-by-side Target / Actual comparison for past races. Replaces the old
 *  stats grid + "Result" line + "Actual Performance" section so the data
 *  isn't spread across three blocks that can contradict each other (the
 *  "No result recorded" bug). */
function PastRaceResults({
  race,
  miles,
  onAssociate,
  onDisassociate,
}: {
  race: Race;
  miles: number;
  onAssociate: (race: Race) => void;
  onDisassociate: (raceId: string) => void;
}) {
  const targetPaceSec = race.targetPaceSecondsPerMile ?? null;
  const targetTimeSec =
    targetPaceSec && miles ? targetPaceSec * miles : null;

  const actualPaceSec = race.actualRunAvgPace ?? null;
  const actualTimeSec = race.actualRunDurationSeconds ?? null;
  const actualMiles = race.actualRunDistanceMiles ?? null;

  const paceColor = compareLowerIsBetter(actualPaceSec, targetPaceSec);
  const timeColor = compareLowerIsBetter(actualTimeSec, targetTimeSec);

  const targetPaceStr = targetPaceSec ? `${formatPace(targetPaceSec)}/mi` : "—";
  const targetTimeStr = targetTimeSec ? formatDuration(targetTimeSec) : "—";
  const targetDistStr = miles ? `${miles.toFixed(miles < 10 ? 2 : 1)} mi` : "—";

  const actualPaceStr = actualPaceSec ? `${formatPace(actualPaceSec)}/mi` : "—";
  const actualTimeStr = actualTimeSec ? formatDuration(actualTimeSec) : "—";
  const actualDistStr =
    actualMiles != null
      ? `${actualMiles.toFixed(actualMiles < 10 ? 2 : 1)} mi`
      : "—";

  return (
    <div className="flex flex-col gap-3 pt-3 border-t border-border">
      <div className="grid grid-cols-[auto_1fr_1fr] gap-x-4 gap-y-1.5 items-baseline">
        {/* Header row */}
        <span />
        <span className="text-[10px] font-semibold uppercase tracking-wider text-textSecondary text-right">
          Target
        </span>
        <span className="text-[10px] font-semibold uppercase tracking-wider text-textSecondary text-right">
          Actual
        </span>

        {/* Pace row */}
        <span className="text-xs text-textSecondary">Pace</span>
        <span className="text-sm font-semibold text-textPrimary tabular-nums text-right">
          {targetPaceStr}
        </span>
        <span
          className={`text-sm font-semibold tabular-nums text-right ${resultColorClass(
            paceColor
          )}`}
        >
          {actualPaceStr}
        </span>

        {/* Time row */}
        <span className="text-xs text-textSecondary">Time</span>
        <span className="text-sm font-semibold text-textPrimary tabular-nums text-right">
          {targetTimeStr}
        </span>
        <span
          className={`text-sm font-semibold tabular-nums text-right ${resultColorClass(
            timeColor
          )}`}
        >
          {actualTimeStr}
        </span>

        {/* Distance row — no conditional formatting per spec */}
        <span className="text-xs text-textSecondary">Distance</span>
        <span className="text-sm font-semibold text-textPrimary tabular-nums text-right">
          {targetDistStr}
        </span>
        <span className="text-sm font-semibold text-textPrimary tabular-nums text-right">
          {actualDistStr}
        </span>
      </div>

      {/* Footer — actual-run metadata + link/remove action */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-textSecondary">
          {race.actualRunId && race.actualRunDate
            ? `Linked run: ${formatRaceDate(race.actualRunDate)}`
            : !race.actualRunId
            ? "No run linked yet"
            : ""}
        </span>
        {race.actualRunId ? (
          <button
            onClick={() => onDisassociate(race.id)}
            className="text-danger hover:text-danger/80 transition-colors shrink-0"
          >
            Remove link
          </button>
        ) : (
          <button
            onClick={() => onAssociate(race)}
            className="text-primary hover:text-primary/80 transition-colors shrink-0"
          >
            ＋ Link actual run
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Empty State ──────────────────────────────────────────────────────────────

function EmptyState({ message }: { message: string }) {
  return (
    <div className="text-center py-10 px-4">
      <Trophy className="w-8 h-8 text-border mx-auto mb-2" />
      <p className="text-sm text-textSecondary">{message}</p>
    </div>
  );
}

// ─── Race Card ────────────────────────────────────────────────────────────────

interface RaceCardProps {
  race: Race;
  isPast: boolean;
  onEdit: (race: Race) => void;
  onDelete: (race: Race) => void;
  onSetActive: (race: Race) => void;
  onAssociate: (race: Race) => void;
  onDisassociate: (raceId: string) => void;
  onConfirmResult?: (race: Race) => void;
}

function RaceCard({
  race,
  isPast,
  onEdit,
  onDelete,
  onSetActive,
  onAssociate,
  onDisassociate,
  onConfirmResult,
}: RaceCardProps) {
  const days = daysFromToday(race.raceDate);
  const miles = raceMiles(race);
  const distLabel = RACE_DISTANCE_LABELS[race.raceDistance];

  return (
    <div id={`race-${race.id}`} tabIndex={-1}
      className="scroll-mt-4 rounded-2xl border border-border bg-card p-5 shadow-[0_4px_8px_rgba(0,0,0,0.06)] flex flex-col gap-4">
      {/* Top row */}
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-lg font-semibold text-textPrimary leading-snug">
          {race.name}
        </h3>
        {race.isActive && (
          <span className="shrink-0 flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-success/10 text-success">
            <Star className="w-3 h-3" />
            Goal Race
          </span>
        )}
      </div>

      {/* Distance badge */}
      <div>
        <span className="text-xs font-medium px-2.5 py-1 rounded-full bg-primary/10 text-primary">
          {distLabel}
          {race.raceDistance === "custom" && race.customDistanceMiles
            ? ` (${race.customDistanceMiles} mi)`
            : ""}
        </span>
      </div>

      {/* Date row */}
      <div className="flex items-center gap-2 text-sm">
        <Calendar className="w-4 h-4 text-textSecondary shrink-0" />
        <span className="text-textPrimary">{formatRaceDate(race.raceDate)}</span>
        <span className="text-textSecondary">
          {isPast
            ? `(${Math.abs(days)} day${Math.abs(days) !== 1 ? "s" : ""} ago)`
            : `(${days} day${days !== 1 ? "s" : ""})`}
        </span>
      </div>

      {/* Location */}
      {race.location && (
        <div className="flex items-center gap-2 text-sm text-textSecondary">
          <MapPin className="w-4 h-4 shrink-0" />
          <span>{race.location}</span>
        </div>
      )}

      {/* Stats — different layouts for upcoming vs past. Upcoming shows
          targets only; past shows side-by-side Target/Actual with
          conditional coloring (see PastRaceResults). */}
      {isPast ? (
        <PastRaceResults
          race={race}
          miles={miles}
          onAssociate={onAssociate}
          onDisassociate={onDisassociate}
        />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-4 py-3 border-t border-border">
            <StatBlock
              label="Target Pace"
              value={
                race.targetPaceSecondsPerMile
                  ? `${formatPace(race.targetPaceSecondsPerMile)}/mi`
                  : "—"
              }
            />
            <StatBlock
              label="Goal Time"
              value={
                race.targetPaceSecondsPerMile && miles
                  ? goalTime(race.targetPaceSecondsPerMile, miles)
                  : "—"
              }
            />
            <StatBlock
              label="Distance"
              value={miles ? `${miles.toFixed(miles < 10 ? 2 : 1)} mi` : "—"}
            />
          </div>

          {race.isActive && <Link href="/plan-insights" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">View Plan Insights</Link>}

          {/* Race-day link-or-remove for upcoming races where today is the
              race date (so the runner can pick the actual run as soon as
              it's synced). Past races handle this inside PastRaceResults. */}
          {(!!race.actualRunId || days <= 0) && (
            <div className="flex flex-col gap-2 pt-1 border-t border-border">
              {race.actualRunId ? (
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs text-textSecondary">
                      Actual Performance
                    </p>
                    <p className="text-sm font-medium text-textPrimary">
                      {race.actualRunDistanceMiles?.toFixed(2)} mi
                      {race.actualRunAvgPace
                        ? ` · ${formatPace(race.actualRunAvgPace)}/mi`
                        : ""}
                    </p>
                    {race.actualRunDate && (
                      <p className="text-xs text-textSecondary">
                        {formatRaceDate(race.actualRunDate)}
                      </p>
                    )}
                  </div>
                  <button
                    onClick={() => onDisassociate(race.id)}
                    className="text-xs text-danger hover:text-danger/80 transition-colors shrink-0"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => onAssociate(race)}
                  className="text-xs text-primary hover:text-primary/80 transition-colors self-start"
                >
                  ＋ Link actual run
                </button>
              )}
            </div>
          )}
        </>
      )}

      {/* Footer actions */}
      {onConfirmResult && (isPast || days === 0) ? (
        <button onClick={() => onConfirmResult(race)} className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm font-medium text-primary">
          {race.confirmationHistory ? "Review result confirmation" : "Confirm race result"}
        </button>
      ) : null}
      <div className="flex items-center gap-2 pt-1 border-t border-border">
        {!isPast && (
          <button
            onClick={() => onSetActive(race)}
            disabled={race.isActive}
            className={`flex-1 text-sm py-1.5 rounded-lg font-medium transition-colors ${
              race.isActive
                ? "bg-success/10 text-success cursor-default"
                : "bg-surface border border-border text-textSecondary hover:bg-primary/10 hover:text-primary hover:border-primary/30"
            }`}
          >
            {race.isActive ? "Goal Race ✓" : "Set as Goal Race"}
          </button>
        )}
        <button
          onClick={() => onEdit(race)}
          className="p-2 rounded-lg hover:bg-surface text-textSecondary hover:text-textPrimary"
          title="Edit"
        >
          <Pencil className="w-4 h-4" />
        </button>
        <button
          onClick={() => onDelete(race)}
          className="p-2 rounded-lg hover:bg-danger/10 text-textSecondary hover:text-danger"
          title="Delete"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

// ─── Add/Edit Modal ───────────────────────────────────────────────────────────

const DISTANCE_OPTIONS: RaceDistance[] = [
  "5K",
  "10K",
  "halfMarathon",
  "marathon",
  "custom",
];

interface ModalFormState {
  name: string;
  raceDistance: RaceDistance;
  customDistanceMiles: string;
  raceDate: string;
  location: string;
  paceInput: string;         // "M:SS" string shown in UI
  linkedStravaActivityId: string;
  linkedPlanId: string;      // selected RunningPlan id, "" = none
  result: string;
  notes: string;
  setAsGoalRace: boolean;
}

function defaultForm(): ModalFormState {
  return {
    name: "",
    raceDistance: "halfMarathon",
    customDistanceMiles: "",
    raceDate: "",
    location: "",
    paceInput: "",
    linkedStravaActivityId: "",
    linkedPlanId: "",
    result: "",
    notes: "",
    setAsGoalRace: false,
  };
}

function raceToForm(race: Race): ModalFormState {
  return {
    name: race.name,
    raceDistance: race.raceDistance,
    customDistanceMiles: String(race.customDistanceMiles ?? ""),
    raceDate: race.raceDate,
    location: race.location ?? "",
    paceInput: race.targetPaceSecondsPerMile
      ? formatPace(race.targetPaceSecondsPerMile)
      : "",
    linkedStravaActivityId: race.linkedStravaActivityId ?? "",
    linkedPlanId: race.linkedPlanId ?? "",
    result: race.result ?? "",
    notes: race.notes ?? "",
    setAsGoalRace: race.isActive,
  };
}

interface RaceModalProps {
  editing: Race | null;
  activities: HealthWorkout[];
  runningPlans: RunningPlan[];
  onSave: (data: Omit<Race, "id" | "createdAt">, setGoal: boolean) => Promise<void>;
  onClose: () => void;
  saving: boolean;
}

function RaceModal({ editing, activities, runningPlans, onSave, onClose, saving }: RaceModalProps) {
  const [form, setForm] = useState<ModalFormState>(
    editing ? raceToForm(editing) : defaultForm()
  );
  const [initialForm] = useState<ModalFormState>(
    editing ? raceToForm(editing) : defaultForm()
  );
  const isDirty = JSON.stringify(form) !== JSON.stringify(initialForm);
  useUnsavedChanges(isDirty);

  const parsedPace = parsePaceString(form.paceInput);
  const distMiles =
    form.raceDistance === "custom"
      ? parseFloat(form.customDistanceMiles) || 0
      : RACE_DISTANCE_MILES[form.raceDistance as Exclude<RaceDistance, "custom">];
  const previewGoalTime =
    parsedPace && distMiles ? goalTime(parsedPace, distMiles) : null;

  const nearbyActivities = form.raceDate
    ? nearbyRuns(activities, form.raceDate)
    : [];

  function set<K extends keyof ModalFormState>(key: K, val: ModalFormState[K]) {
    setForm((prev) => ({ ...prev, [key]: val }));
  }

  function valid(): boolean {
    if (!form.name.trim()) return false;
    if (!form.raceDate) return false;
    if (
      form.raceDistance === "custom" &&
      (parseFloat(form.customDistanceMiles) || 0) <= 0
    )
      return false;
    return true;
  }

  async function handleSubmit() {
    if (!valid()) return;
    const data: Omit<Race, "id" | "createdAt"> = {
      name: form.name.trim(),
      raceDate: form.raceDate,
      raceDistance: form.raceDistance,
      customDistanceMiles:
        form.raceDistance === "custom"
          ? parseFloat(form.customDistanceMiles)
          : undefined,
      location: form.location.trim() || undefined,
      targetPaceSecondsPerMile: parsedPace ?? undefined,
      linkedStravaActivityId: form.linkedStravaActivityId || undefined,
      linkedPlanId: form.linkedPlanId || undefined,
      result: form.result.trim() || undefined,
      notes: form.notes.trim() || undefined,
      isActive: editing ? editing.isActive : false,
    };
    await onSave(data, form.setAsGoalRace);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 overflow-hidden"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="relative z-10 bg-card rounded-2xl shadow-xl w-full max-w-[520px] flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10 shrink-0">
          <button onClick={onClose} className="text-sm text-textSecondary">
            Cancel
          </button>
          <h2 className="text-sm font-semibold text-textPrimary">
            {editing ? "Edit Race" : "Add Race"}
          </h2>
          <button
            onClick={handleSubmit}
            disabled={!valid() || saving}
            className="text-sm font-semibold text-primary disabled:opacity-50"
          >
            Save
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-6 py-4 flex flex-col gap-4">
          {/* Race Name */}
          <Field label="Race Name" required>
            <input
              type="text"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. NYC Half Marathon"
              className="input"
              autoFocus
            />
          </Field>

          {/* Distance */}
          <Field label="Race Distance" required>
            <div className="flex gap-1.5 flex-wrap">
              {DISTANCE_OPTIONS.map((d) => (
                <button
                  key={d}
                  onClick={() => set("raceDistance", d)}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors ${
                    form.raceDistance === d
                      ? "bg-primary text-white border-primary"
                      : "bg-surface border-border text-textSecondary hover:border-primary/40 hover:text-primary"
                  }`}
                >
                  {RACE_DISTANCE_LABELS[d]}
                </button>
              ))}
            </div>
            {form.raceDistance === "custom" && (
              <input
                type="number"
                value={form.customDistanceMiles}
                onChange={(e) => set("customDistanceMiles", e.target.value)}
                placeholder="Distance in miles"
                min="0"
                step="0.1"
                className="input mt-2"
              />
            )}
          </Field>

          {/* Date */}
          <Field label="Race Date" required>
            <input
              type="date"
              value={form.raceDate}
              onChange={(e) => set("raceDate", e.target.value)}
              className="input"
            />
          </Field>

          {/* Location */}
          <Field label="Location">
            <input
              type="text"
              value={form.location}
              onChange={(e) => set("location", e.target.value)}
              placeholder="e.g. New York, NY"
              className="input"
            />
          </Field>

          {/* Target Pace */}
          <Field
            label="Target Pace"
            hint="Goal finish time will be calculated"
          >
            <input
              type="text"
              value={form.paceInput}
              onChange={(e) => set("paceInput", e.target.value)}
              placeholder="M:SS (e.g. 9:45)"
              className="input"
            />
            {previewGoalTime && (
              <p className="mt-1 text-sm text-primary font-medium">
                = {previewGoalTime} finish time
              </p>
            )}
          </Field>

          {/* Link Workout */}
          <Field label="Link Workout">
            <select
              value={form.linkedStravaActivityId}
              onChange={(e) => set("linkedStravaActivityId", e.target.value)}
              className="input"
              disabled={!form.raceDate}
            >
              <option value="">None</option>
              {nearbyActivities.map((a) => (
                <option key={a.workoutId} value={a.workoutId}>
                  {formatActivityOption(a)}
                </option>
              ))}
            </select>
            {!form.raceDate && (
              <p className="mt-1 text-xs text-textSecondary">
                Set a race date to see nearby runs
              </p>
            )}
          </Field>

          {/* Training Plan */}
          <Field
            label="Training Plan"
            hint="Plan Insights will use this plan when this race is selected"
          >
            <select
              value={form.linkedPlanId}
              onChange={(e) => set("linkedPlanId", e.target.value)}
              className="input"
            >
              <option value="">— No plan linked —</option>
              {runningPlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>

          {/* Result */}
          <Field label="Result" hint="Your official finish time">
            <input
              type="text"
              value={form.result}
              onChange={(e) => set("result", e.target.value)}
              placeholder="e.g. 2:10:45"
              className="input"
            />
          </Field>

          {/* Notes */}
          <Field label="Notes">
            <textarea
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="Any notes about this race…"
              rows={3}
              className="input resize-none"
            />
          </Field>

          {/* Set as Goal Race */}
          <div className="flex items-center justify-between py-2 px-3 rounded-xl bg-surface border border-border">
            <div>
              <p className="text-sm font-medium text-textPrimary">
                Set as Goal Race
              </p>
              <p className="text-xs text-textSecondary mt-0.5">
                This becomes your active target race
              </p>
            </div>
            <button
              onClick={() => set("setAsGoalRace", !form.setAsGoalRace)}
              className={`relative w-10 h-6 rounded-full transition-colors ${
                form.setAsGoalRace ? "bg-success" : "bg-border"
              }`}
            >
              <span
                className={`absolute top-1 w-4 h-4 rounded-full bg-card shadow transition-transform ${
                  form.setAsGoalRace ? "translate-x-5" : "translate-x-1"
                }`}
              />
            </button>
          </div>
        </div>

        {/* Footer — hidden; actions moved to sticky header */}
        <div className="hidden" />
      </div>
    </div>
  );
}

// ConfirmDelete replaced by shared ConfirmDialog

// ─── Field helper ─────────────────────────────────────────────────────────────

function Field({
  label,
  hint,
  required,
  children,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium text-textPrimary">
        {label}
        {required && <span className="text-danger ml-0.5">*</span>}
      </label>
      {children}
      {hint && <p className="text-xs text-textSecondary">{hint}</p>}
    </div>
  );
}

// ─── Run Picker Modal ─────────────────────────────────────────────────────────

interface RunPickerModalProps {
  race: Race;
  activities: HealthWorkout[];
  onSelect: (run: HealthWorkout) => void;
  onClose: () => void;
}

function RunPickerModal({
  race,
  activities,
  onSelect,
  onClose,
}: RunPickerModalProps) {
  const nearby = nearbyRuns(activities, race.raceDate).sort(
    (a, b) => b.startDate.getTime() - a.startDate.getTime()
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 overflow-hidden"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="bg-card rounded-2xl shadow-xl w-full max-w-md flex flex-col max-h-[80vh]">
        <div className="flex items-center justify-between p-4 border-b border-border sticky top-0 bg-card z-10 shrink-0">
          <button onClick={onClose} className="text-sm text-textSecondary">
            Cancel
          </button>
          <h2 className="text-sm font-semibold text-textPrimary">
            Select Race Run
          </h2>
          <div className="w-12" />
        </div>
        <p className="px-4 pt-3 pb-1 text-xs text-textSecondary truncate">
          {race.name}
        </p>
        <div className="overflow-y-auto flex-1 py-1">
          {nearby.length === 0 ? (
            <p className="text-sm text-textSecondary text-center py-10 px-4">
              No runs found within 30 days of this race
            </p>
          ) : (
            nearby.map((run) => {
              const dateStr = run.startDate.toLocaleDateString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
              });
              const pace = run.avgPaceSecPerMile
                ? `${formatPace(run.avgPaceSecPerMile)}/mi`
                : "—";
              const duration = formatDuration(run.durationSeconds);
              return (
                <button
                  key={run.workoutId}
                  onClick={() => onSelect(run)}
                  className="w-full flex items-center justify-between px-4 py-3 hover:bg-surface transition-colors text-left"
                >
                  <div>
                    <p className="text-sm font-medium text-textPrimary">
                      {run.distanceMiles.toFixed(2)} mi
                    </p>
                    <p className="text-xs text-textSecondary">{dateStr}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm text-textPrimary tabular-nums">
                      {pace}
                    </p>
                    <p className="text-xs text-textSecondary tabular-nums">
                      {duration}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

function RaceConfirmationModal(props: RaceConfirmationEditorProps) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLInputElement>("input")?.focus();
    return () => previous?.focus();
  }, []);
  return <div ref={dialog} role="dialog" aria-modal="true" aria-label="Confirm race result" className="fixed inset-0 z-40 bg-black/40 p-4 overflow-y-auto" onKeyDown={(event) => {
    if ((event.target as HTMLElement).closest('[role="dialog"]') !== event.currentTarget) return;
    if (event.key === "Escape") { event.preventDefault(); dialog.current?.querySelector<HTMLButtonElement>("[data-confirmation-cancel]")?.click(); }
    if (event.key === "Tab") {
      const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), summary") ?? []).filter((item) => !item.closest('fieldset[disabled]'));
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}><div className="mx-auto my-4 max-w-2xl rounded-2xl bg-card p-5 sm:p-7 shadow-xl"><RaceConfirmationEditor {...props} /></div></div>;
}

export default function RacesPage() {
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const {
    races,
    workouts: activities,
    plans,
    racesLoading,
    workoutsLoading,
    plansLoading,
    patchRaces,
    overrides,
    overridesLoading,
    overridesResolution,
  } = useAppData();
  // Production exposure is owner-only in the UI as well (defence in depth: the save path independently requires the verified owner session).
  const ownerProduction = isOwnerRaceConfirmationProductionEnabled();
  const confirmationEnabled = isRaceConfirmationEnabled() && (!ownerProduction || isAuthorizedTrainingUser(user?.email, user?.emailVerified));
  const mounted = useRef(true);
  const [showPast, setShowPast] = useState(false);
  // Consume a navigation, not a persistent selection. A later visit to the
  // same fragment is a new request, even when the race ID has not changed.
  const [pendingAnchor, setPendingAnchor] = useState("");
  useEffect(() => {
    const arrive = () => setPendingAnchor(window.location.hash);
    arrive();
    window.addEventListener("hashchange", arrive);
    return () => window.removeEventListener("hashchange", arrive);
  }, []);
  useEffect(() => {
    if (!pendingAnchor || racesLoading || workoutsLoading || plansLoading) return;
    const match = races.find(race => pendingAnchor === `#race-${encodeURIComponent(race.id)}`);
    if (!match) {
      setPendingAnchor("");
      return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const past = isPastLocalDate(match.raceDate, today);
    if (showPast !== past) {
      setShowPast(past);
      return;
    }
    const card = document.getElementById(`race-${match.id}`);
    setPendingAnchor("");
    card?.focus({ preventScroll: true });
    card?.scrollIntoView?.({ block: "nearest" });
  }, [pendingAnchor, plansLoading, races, racesLoading, workoutsLoading, showPast]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [confirmation, setConfirmation] = useState<{
    race: Race; workout: HealthWorkout | null; override: WorkoutOverride | null;
    requestId: string; timeZone: string;
  } | null>(null);
  const runningPlans = plans.filter(isRunningPlan) as RunningPlan[];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRace, setEditingRace] = useState<Race | null>(null);
  const [deletingRace, setDeletingRace] = useState<Race | null>(null);
  const [pickerRaceId, setPickerRaceId] = useState<string | null>(null);

  useEffect(() => {
    const isOpen = modalOpen || !!deletingRace || !!pickerRaceId || !!confirmation;
    document.body.style.overflow = isOpen ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [modalOpen, deletingRace, pickerRaceId, confirmation]);

  function openConfirmation(race: Race) {
    if (!confirmationEnabled || !user) return;
    if (overridesLoading || overridesResolution !== "success") { setError("Load workout overrides successfully before confirming a race. Reload and try again."); return; }
    setConfirmation({
      race, workout: activities.find((workout) => workout.workoutId === race.actualRunId) ?? null,
      override: race.actualRunId ? overrides?.[race.actualRunId] ?? null : null,
      requestId: crypto.randomUUID(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  }

  async function handleConfirmation(draft: RaceConfirmationDraft) {
    if (!user || !confirmation || !confirmationEnabled || !confirmation.workout) throw new Error("The owner session or linked workout is unavailable. Reopen this race.");
    const epoch = sessionEpoch;
    const input = buildRaceConfirmationInput({ ...confirmation, workout: confirmation.workout, draft });
    const { saveRaceConfirmation } = await import("@/services/raceConfirmations");
    if (!mounted.current || !isSessionCurrent(epoch)) throw new Error("The owner session changed. Reopen this race before saving.");
    const savedRace = await saveRaceConfirmation(user.uid, input);
    if (!mounted.current || !isSessionCurrent(epoch)) return;
    patchRaces((previous) => previous.map((race) => race.id === savedRace.id ? savedRace : race));
    setConfirmation(null);
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const upcomingRaces = races
    .filter((r) => !isPastLocalDate(r.raceDate, today))
    .sort(
      (a, b) =>
        parseLocalDate(a.raceDate).getTime() - parseLocalDate(b.raceDate).getTime()
    );

  const pastRaces = races
    .filter((r) => isPastLocalDate(r.raceDate, today))
    .sort(
      (a, b) =>
        parseLocalDate(b.raceDate).getTime() - parseLocalDate(a.raceDate).getTime()
    );

  // ── Actions ───────────────────────────────────────────────────────────────

  function openCreate() {
    setEditingRace(null);
    setModalOpen(true);
  }

  function openEdit(race: Race) {
    setEditingRace(race);
    setModalOpen(true);
  }

  async function handleSave(
    data: Omit<Race, "id" | "createdAt">,
    setGoal: boolean
  ) {
    if (!user) return;
    setSaving(true);
    setError(null);
    try {
      if (editingRace) {
        await updateRace(user.uid, editingRace.id, data);
        patchRaces((previous) =>
          previous.map((race) =>
            race.id === editingRace.id ? applyRaceData(race, data) : race
          )
        );
        if (setGoal && !editingRace.isActive) {
          await setActiveRace(user.uid, editingRace.id);
          patchRaces((previous) =>
            previous.map((race) => ({
              ...race,
              isActive: race.id === editingRace.id,
            }))
          );
        }
      } else {
        const createdRaceId = await createRace(user.uid, data);
        const createdRace: Race = {
          ...data,
          id: createdRaceId,
          createdAt: new Date().toISOString(),
        };
        patchRaces((previous) => [...previous, createdRace]);
        if (setGoal) {
          await setActiveRace(user.uid, createdRace.id);
          patchRaces((previous) =>
            previous.map((race) => ({
              ...race,
              isActive: race.id === createdRace.id,
            }))
          );
        }
      }
      setModalOpen(false);
    } catch (err) {
      console.error("[Races] save failed", err);
      setError("Could not save this race.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSetActive(race: Race) {
    if (!user || saving) return;
    setSaving(true);
    setError(null);
    try {
      await setActiveRace(user.uid, race.id);
      patchRaces((prev) =>
        prev.map((r) => ({ ...r, isActive: r.id === race.id }))
      );
    } catch (err) {
      console.error("[Races] set active failed", err);
      setError("Could not change the goal race.");
    } finally {
      setSaving(false);
    }
  }

  async function handleAssociate(run: HealthWorkout) {
    if (!user || !pickerRaceId) return;
    setSaving(true);
    setError(null);
    try {
      await associateRunWithRace(user.uid, pickerRaceId, run);
      patchRaces((previous) =>
        previous.map((race) =>
          race.id === pickerRaceId ? withAssociatedRun(race, run) : race
        )
      );
      setPickerRaceId(null);
    } catch (err) {
      console.error("[Races] associate run failed", err);
      setError("Could not link that run.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDisassociate(raceId: string) {
    if (!user) return;
    setSaving(true);
    setError(null);
    try {
      await disassociateRunFromRace(user.uid, raceId);
      patchRaces((previous) =>
        previous.map((race) =>
          race.id === raceId ? withoutAssociatedRun(race) : race
        )
      );
    } catch (err) {
      console.error("[Races] disassociate run failed", err);
      setError("Could not remove that run link.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!user || !deletingRace) return;
    setSaving(true);
    setError(null);
    try {
      await deleteRace(user.uid, deletingRace.id);
      patchRaces((prev) => prev.filter((r) => r.id !== deletingRace.id));
      setDeletingRace(null);
    } catch (err) {
      console.error("[Races] delete failed", err);
      setError("Could not delete this race.");
    } finally {
      setSaving(false);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (racesLoading || workoutsLoading || plansLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader
        title="Races"
        action={
          <button
            onClick={openCreate}
            className="flex items-center gap-2 px-4 py-2 bg-primary text-white text-sm font-medium rounded-xl hover:bg-primary/90"
          >
            <Plus className="w-4 h-4" />
            Add Race
          </button>
        }
      />
      {error ? <p className="mt-3 text-sm font-medium text-danger">{error}</p> : null}

      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-card p-1" role="group" aria-label="Race dates">
        {["Upcoming", "Past"].map((label, i) => (
          <button key={label} type="button" className="min-h-11 rounded-lg text-sm font-semibold text-textSecondary aria-pressed:bg-primary/10 aria-pressed:text-primary"
            aria-pressed={showPast === Boolean(i)} onClick={() => { setPendingAnchor(""); setShowPast(Boolean(i)); }}>
            {label} · {i ? pastRaces.length : upcomingRaces.length}
          </button>
        ))}
      </div>
      <div>
        {/* Upcoming */}
        <section hidden={showPast}>
          <h2 className="text-sm font-semibold uppercase tracking-widest text-textSecondary mb-4">
            Upcoming
          </h2>
          {upcomingRaces.length === 0 ? (
            <EmptyState message="No upcoming races. Add one to start tracking your goal." />
          ) : (
            <div className="flex flex-col gap-4">
              {upcomingRaces.map((race) => (
                <RaceCard
                  key={race.id}
                  race={race}
                  isPast={false}
                  onEdit={openEdit}
                  onDelete={setDeletingRace}
                  onSetActive={handleSetActive}
                  onAssociate={(r) => setPickerRaceId(r.id)}
                  onDisassociate={handleDisassociate}
                  onConfirmResult={confirmationEnabled ? openConfirmation : undefined}
                />
              ))}
            </div>
          )}
        </section>

        {/* Past */}
        <section hidden={!showPast}>
          <h2 className="text-sm font-semibold uppercase tracking-widest text-textSecondary mb-4">
            Past Races
          </h2>
          {pastRaces.length === 0 ? (
            <EmptyState message="Past races will appear here." />
          ) : (
            <div className="flex flex-col gap-4">
              {pastRaces.map((race) => (
                <RaceCard
                  key={race.id}
                  race={race}
                  isPast={true}
                  onEdit={openEdit}
                  onDelete={setDeletingRace}
                  onSetActive={handleSetActive}
                  onAssociate={(r) => setPickerRaceId(r.id)}
                  onDisassociate={handleDisassociate}
                  onConfirmResult={confirmationEnabled ? openConfirmation : undefined}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Add/Edit modal */}
      {confirmation && confirmationEnabled ? (
        <RaceConfirmationModal race={confirmation.race} workout={confirmation.workout} override={confirmation.override} timeZone={confirmation.timeZone} prefill={ownerProduction ? ownerRaceConfirmationPrefill(confirmation.race) : null} onSave={handleConfirmation} onClose={() => setConfirmation(null)} />
      ) : null}
      {modalOpen && (
        <RaceModal
          editing={editingRace}
          activities={activities}
          runningPlans={runningPlans}
          onSave={handleSave}
          onClose={() => setModalOpen(false)}
          saving={saving}
        />
      )}

      {/* Run picker */}
      {pickerRaceId && (() => {
        const pickerRace = races.find((r) => r.id === pickerRaceId);
        if (!pickerRace) return null;
        return (
          <RunPickerModal
            race={pickerRace}
            activities={activities}
            onSelect={handleAssociate}
            onClose={() => setPickerRaceId(null)}
          />
        );
      })()}

      {/* Delete confirm */}
      <ConfirmDialog
        isOpen={!!deletingRace}
        title="Delete this race?"
        message="This will permanently remove the race and its goal data."
        confirmLabel="Delete Race"
        confirmVariant="danger"
        onConfirm={handleDelete}
        onCancel={() => setDeletingRace(null)}
        loading={saving}
      />
    </div>
  );
}
