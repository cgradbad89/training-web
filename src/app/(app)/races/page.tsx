"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { RaceConfirmationEditor, type RaceConfirmationEditorProps } from "@/components/races/RaceConfirmationEditor";
import { isOwnerRaceConfirmationProductionEnabled, isRaceConfirmationEnabled } from "@/lib/racePerformanceGate";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import { ownerRaceConfirmationPrefill } from "@/utils/ownerRaceConfirmationPrefill";
import { buildRaceConfirmationInput, normalizeRaceConfirmationHistory } from "@/utils/raceConfirmation";
import type { RaceConfirmationDraft } from "@/types/raceConfirmation";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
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
import { LoadErrorNotice } from "@/components/ui/LoadErrorNotice";
import { CardHeading, Chip, SurfaceHeader, Tile, TileGrid, cardClass, iconButtonClass, primaryButtonClass, secondaryButtonClass, segmentButtonClass, segmentGroupClass } from "@/components/secondary/SurfacePrimitives";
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

const PACE_TONE = { success: "text-success", warning: "text-warning", danger: "text-danger" } as const;

function milesLabel(miles: number | null | undefined): string {
  return miles ? `${miles.toFixed(miles < 10 ? 2 : 1)} mi` : "—";
}

type OfficialFinish =
  | { state: "confirmed"; seconds: number; basis: string; status: string }
  | { state: "invalid" }
  | { state: "none" };

/** The current confirmed official finish, read from the saved append-only
 *  history. Invalid history is reported, never repaired or guessed. */
function officialFinish(race: Race): OfficialFinish {
  if (race.confirmationHistory === undefined) return { state: "none" };
  const history = normalizeRaceConfirmationHistory(race.confirmationHistory);
  const current = history?.revisions[history.currentRevisionId];
  if (!current) return { state: "invalid" };
  const { finishSeconds, timeBasis, status } = current.details;
  return {
    state: "confirmed", seconds: finishSeconds,
    basis: timeBasis === "chip" ? "Chip time" : timeBasis === "gun" ? "Gun time" : "Other timing",
    status: status === "verified" ? "Verified result" : "Owner confirmed",
  };
}

/** Official finish, recorded run, owner-entered result and target stay
 *  separate: none of them is substituted for another. */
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
  const targetTimeSec = targetPaceSec && miles ? targetPaceSec * miles : null;
  const actualPaceSec = race.actualRunAvgPace ?? null;
  const actualTimeSec = race.actualRunDurationSeconds ?? null;
  const actualMiles = race.actualRunDistanceMiles ?? null;
  const timeColor = compareLowerIsBetter(actualTimeSec, targetTimeSec);
  const paceColor = compareLowerIsBetter(actualPaceSec, targetPaceSec);
  const official = officialFinish(race);
  const linked = !!race.actualRunId;

  return (
    <div className="flex flex-col gap-3">
      <TileGrid columns={4}>
        <Tile
          label="Official finish"
          value={official.state === "confirmed" ? formatDuration(official.seconds) : "—"}
          sub={official.state === "confirmed" ? `${official.basis} · ${official.status}`
            : official.state === "invalid" ? "Saved confirmation is invalid" : "Not confirmed"}
          tone={official.state === "confirmed" ? "default" : "muted"}
        />
        <Tile
          label="Recorded run"
          value={actualTimeSec ? formatDuration(actualTimeSec) : "—"}
          tone={actualTimeSec ? (timeColor ?? "default") : "muted"}
          sub={linked ? <>
            {milesLabel(actualMiles)}
            {actualPaceSec ? <> · <span className={paceColor ? PACE_TONE[paceColor] : undefined}>{formatPace(actualPaceSec)}/mi</span></> : null}
          </> : "No run linked yet"}
        />
        <Tile
          label="Entered result"
          value={race.result?.trim() || "—"}
          sub={race.result?.trim() ? "Owner-entered · not verified" : "None entered"}
          tone={race.result?.trim() ? "default" : "muted"}
        />
        <Tile
          label="Target"
          value={targetTimeSec ? formatDuration(targetTimeSec) : "—"}
          sub={`${targetPaceSec ? `${formatPace(targetPaceSec)}/mi · ` : ""}${milesLabel(miles)}`}
          tone={targetTimeSec ? "default" : "muted"}
        />
      </TileGrid>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <span className="text-textSecondary">
          {linked && race.actualRunDate
            ? <>Linked run: {formatRaceDate(race.actualRunDate)} · <Link href={`/runs/${encodeURIComponent(race.actualRunId!)}`} prefetch={false} className="font-semibold text-primary hover:underline">Open recorded run</Link></>
            : !linked ? "No run linked yet" : ""}
        </span>
        {linked ? (
          <button
            type="button"
            onClick={() => onDisassociate(race.id)}
            className="min-h-11 shrink-0 rounded-lg px-2 font-semibold text-danger hover:bg-danger/10"
          >
            Remove link
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onAssociate(race)}
            className="min-h-11 shrink-0 rounded-lg px-2 font-semibold text-primary hover:bg-primary/10"
          >
            ＋ Link actual run
          </button>
        )}
      </div>
    </div>
  );
}

type ResultSource = "official" | "recorded" | "entered";
type DistanceResult = { race: Race; seconds: number; source: ResultSource };

/** Verification order. Lower ranks are never compared with higher ones. */
const SOURCE_ORDER: ResultSource[] = ["official", "recorded", "entered"];
const SOURCE_LABEL: Record<ResultSource, string> = {
  official: "Official finish",
  recorded: "Recorded run",
  entered: "Entered · not verified",
};
const SOURCE_COUNT_LABEL: Record<ResultSource, string> = {
  official: "official",
  recorded: "recorded",
  entered: "entered",
};

/** Summaries that never rank one evidence source against another (TW-03B-10):
 *  the best time comes only from the most-verified source present, and the
 *  count is broken down by source. */
function summarizeDistanceResults(results: DistanceResult[]) {
  const latest = results[0];
  const tier = SOURCE_ORDER.find((source) => results.some((result) => result.source === source))!;
  const ranked = results.filter((result) => result.source === tier);
  const best = ranked.reduce((a, b) => (b.seconds < a.seconds ? b : a));
  const counts = SOURCE_ORDER.map((source) => ({ source, count: results.filter((result) => result.source === source).length }))
    .filter(({ count }) => count > 0);
  return { latest, best, tier, rankedCount: ranked.length, counts, mixed: counts.length > 1 };
}

/** Comparable completed results per standard distance. Only explicit official
 *  finishes, linked recorded runs or owner-entered results are used, each
 *  labelled with its source; prediction accuracy is not tracked anywhere. */
function resultsByDistance(races: Race[]) {
  const rows: { distance: Exclude<RaceDistance, "custom">; results: DistanceResult[] }[] = [];
  for (const distance of ["5K", "10K", "halfMarathon", "marathon"] as const) {
    const results: DistanceResult[] = [];
    for (const race of races) {
      if (race.raceDistance !== distance) continue;
      const official = officialFinish(race);
      const entered = race.result?.trim() ? parseResultSeconds(race.result) : null;
      if (official.state === "confirmed") results.push({ race, seconds: official.seconds, source: "official" });
      else if (race.actualRunDurationSeconds && race.actualRunDurationSeconds > 0) results.push({ race, seconds: race.actualRunDurationSeconds, source: "recorded" });
      else if (entered) results.push({ race, seconds: entered, source: "entered" });
    }
    if (results.length) rows.push({ distance, results: results.sort((a, b) => b.race.raceDate.localeCompare(a.race.raceDate)) });
  }
  return rows;
}

function parseResultSeconds(result: string): number | null {
  if (!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(result.trim())) return null;
  const parts = result.trim().split(":").map(Number);
  if (parts.at(-1)! >= 60 || (parts.length === 3 && parts[1] >= 60)) return null;
  const seconds = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  return seconds > 0 ? seconds : null;
}

function ResultsByDistance({ races }: { races: Race[] }) {
  const rows = resultsByDistance(races);
  if (!rows.length) return null;
  // One set of cell contents, shared by the phone blocks and the table.
  const summaries = rows.map(({ distance, results }) => {
    const { latest, best, tier, rankedCount, counts, mixed } = summarizeDistanceResults(results);
    return {
      distance,
      latest: <>
        {formatDuration(latest.seconds)}
        <span className="block text-xs text-textSecondary">{SOURCE_LABEL[latest.source]} · {latest.race.name}</span>
      </>,
      best: <>
        {formatDuration(best.seconds)}
        <span className="block text-xs text-textSecondary">
          {SOURCE_LABEL[tier]}{rankedCount > 1 ? ` · best of ${rankedCount}` : ""}{mixed ? " · other sources not compared" : ""}
        </span>
      </>,
      count: counts.map(({ source, count }) => `${count} ${SOURCE_COUNT_LABEL[source]}`).join(" · "),
    };
  });
  return (
    <section aria-label="Results by distance" className={cardClass}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-textPrimary">Results by distance</h2>
        <p className="text-xs text-textSecondary">One result per race: official finish, else recorded run, else entered result. Best compares only the most-verified source.</p>
      </div>
      <ul className="mt-3 text-sm sm:hidden">
        {summaries.map(({ distance, latest, best, count }) => (
          <li key={distance} className="border-t border-border py-2">
            <h3 className="font-semibold text-textPrimary">{RACE_DISTANCE_LABELS[distance]}</h3>
            <dl className="mt-1 grid grid-cols-[4rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5">
              <dt className="text-xs font-medium text-textSecondary">Latest</dt>
              <dd className="break-words tabular-nums text-textPrimary">{latest}</dd>
              <dt className="text-xs font-medium text-textSecondary">Best</dt>
              <dd className="break-words tabular-nums text-textPrimary">{best}</dd>
              <dt className="text-xs font-medium text-textSecondary">Results</dt>
              <dd className="tabular-nums text-textSecondary">{count}</dd>
            </dl>
          </li>
        ))}
      </ul>
      <div className="mt-3 hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[30rem] text-sm">
          <thead>
            <tr className="text-left text-xs text-textSecondary">
              <th scope="col" className="py-1.5 pr-3 font-medium">Distance</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Latest</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Best</th>
              <th scope="col" className="py-1.5 font-medium">Results</th>
            </tr>
          </thead>
          <tbody>
            {summaries.map(({ distance, latest, best, count }) => (
              <tr key={distance} className="border-t border-border align-top">
                <th scope="row" className="py-2 pr-3 text-left font-semibold text-textPrimary">{RACE_DISTANCE_LABELS[distance]}</th>
                <td className="py-2 pr-3 tabular-nums text-textPrimary">{latest}</td>
                <td className="py-2 pr-3 tabular-nums text-textPrimary">{best}</td>
                <td className="py-2 tabular-nums text-textSecondary">{count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── Empty State ──────────────────────────────────────────────────────────────

function EmptyState({ message }: { message: string }) {
  return (
    <div className={`${cardClass} py-10 text-center`}>
      <Trophy className="mx-auto mb-2 h-8 w-8 text-textSecondary/50" aria-hidden="true" />
      <p className="text-sm text-textSecondary">{message}</p>
    </div>
  );
}

// ─── Race Card ────────────────────────────────────────────────────────────────

interface RaceCardProps {
  excludedLink: boolean;
  race: Race;
  isPast: boolean;
  planName?: string;
  onEdit: (race: Race) => void;
  onDelete: (race: Race) => void;
  onSetActive: (race: Race) => void;
  onAssociate: (race: Race) => void;
  onDisassociate: (raceId: string) => void;
  onConfirmResult?: (race: Race) => void;
}

function RaceCard({
  excludedLink,
  race,
  isPast,
  planName,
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
  const countdown = isPast
    ? `${Math.abs(days)} day${Math.abs(days) !== 1 ? "s" : ""} ago`
    : days === 0 ? "Race day" : `in ${days} day${days !== 1 ? "s" : ""}`;

  return (
    <article id={`race-${race.id}`} tabIndex={-1} aria-label={race.name}
      className={`${cardClass} flex scroll-mt-4 flex-col gap-4 focus-visible:outline-2 focus-visible:outline-primary`}>
      {excludedLink && <p className="text-sm text-warning">Linked run excluded from training.</p>}
      <CardHeading
        icon={
          <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${race.isActive ? "bg-success/10 text-success" : "bg-primary/10 text-primary"}`} aria-hidden="true">
            <Trophy className="h-5 w-5" />
          </span>
        }
        actions={<>
          <button type="button" onClick={() => onEdit(race)} className={iconButtonClass} title="Edit" aria-label={`Edit ${race.name}`}>
            <Pencil className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => onDelete(race)} className={`${iconButtonClass} hover:bg-danger/10 hover:text-danger`} title="Delete" aria-label={`Delete ${race.name}`}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </>}
      >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-lg font-semibold leading-snug text-textPrimary [overflow-wrap:break-word]">{race.name}</h3>
            {race.isActive && <Chip tone="success"><Star className="h-3 w-3" aria-hidden="true" />Goal Race</Chip>}
            <Chip>
              {distLabel}
              {race.raceDistance === "custom" && race.customDistanceMiles ? ` (${race.customDistanceMiles} mi)` : ""}
            </Chip>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-textSecondary">
            <span className="inline-flex min-w-0 items-start gap-1.5">
              <Calendar className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span><span className="text-textPrimary">{formatRaceDate(race.raceDate)}</span> ({countdown})</span>
            </span>
            {race.location && (
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 [overflow-wrap:break-word]">{race.location}</span>
              </span>
            )}
            {planName && <span className="min-w-0 [overflow-wrap:break-word]">Plan: {planName}</span>}
          </p>
      </CardHeading>

      {isPast ? (
        <PastRaceResults
          race={race}
          miles={miles}
          onAssociate={onAssociate}
          onDisassociate={onDisassociate}
        />
      ) : (
        <>
          <TileGrid columns={3}>
            <Tile
              label="Target Pace"
              value={race.targetPaceSecondsPerMile ? `${formatPace(race.targetPaceSecondsPerMile)}/mi` : "—"}
              tone={race.targetPaceSecondsPerMile ? "default" : "muted"}
            />
            <Tile
              label="Goal Time"
              value={race.targetPaceSecondsPerMile && miles ? goalTime(race.targetPaceSecondsPerMile, miles) : "—"}
              tone={race.targetPaceSecondsPerMile && miles ? "default" : "muted"}
            />
            <Tile label="Distance" value={milesLabel(miles)} />
          </TileGrid>

          {race.isActive && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border px-3 py-2 text-sm text-textSecondary">
              <span className="min-w-0 flex-1 basis-60">Race predictions are shown in Plan Insights only when the evidence qualifies. None is shown here.</span>
              <Link href="/plan-insights" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">View Plan Insights</Link>
            </p>
          )}

          {/* Race-day link-or-remove for upcoming races where today is the
              race date (so the runner can pick the actual run as soon as
              it's synced). Past races handle this inside PastRaceResults. */}
          {(!!race.actualRunId || days <= 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface px-3 py-2">
              {race.actualRunId ? (
                <>
                  <div className="min-w-0">
                    <p className="text-xs text-textSecondary">Actual Performance</p>
                    <p className="text-sm font-semibold text-textPrimary">
                      {race.actualRunDistanceMiles?.toFixed(2)} mi
                      {race.actualRunAvgPace ? ` · ${formatPace(race.actualRunAvgPace)}/mi` : ""}
                    </p>
                    {race.actualRunDate && <p className="text-xs text-textSecondary">{formatRaceDate(race.actualRunDate)}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => onDisassociate(race.id)}
                    className="min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-danger hover:bg-danger/10"
                  >
                    Remove
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => onAssociate(race)}
                  className="min-h-11 rounded-lg px-2 text-sm font-semibold text-primary hover:bg-primary/10"
                >
                  ＋ Link actual run
                </button>
              )}
            </div>
          )}
        </>
      )}

      {(!isPast || (onConfirmResult && (isPast || days === 0))) && <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {onConfirmResult && (isPast || days === 0) ? (
          <button type="button" onClick={() => onConfirmResult(race)} className={secondaryButtonClass}>
            {race.confirmationHistory ? "Review result confirmation" : "Confirm race result"}
          </button>
        ) : null}
        {!isPast && (
          <button
            type="button"
            onClick={() => onSetActive(race)}
            disabled={race.isActive}
            className={race.isActive
              ? "inline-flex min-h-11 items-center rounded-xl bg-success/10 px-3 text-sm font-semibold text-textPrimary"
              : secondaryButtonClass}
          >
            {race.isActive ? "Goal Race ✓" : "Set as Goal Race"}
          </button>
        )}
      </div>}
    </article>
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
  excludedLink: boolean;
  editing: Race | null;
  activities: HealthWorkout[];
  runningPlans: RunningPlan[];
  onSave: (data: Omit<Race, "id" | "createdAt">, setGoal: boolean) => Promise<void>;
  onClose: () => void;
  saving: boolean;
}

function RaceModal({ excludedLink, editing, activities, runningPlans, onSave, onClose, saving }: RaceModalProps) {
  const [form, setForm] = useState<ModalFormState>(
    editing ? raceToForm(editing) : defaultForm()
  );
  const [initialForm] = useState<ModalFormState>(
    editing ? raceToForm(editing) : defaultForm()
  );
  const isDirty = JSON.stringify(form) !== JSON.stringify(initialForm);
  useUnsavedChanges(isDirty);
  const { ref: dialogRef, onKeyDown: onDialogKeyDown } = useRaceDialog(onClose);
  const ids = useId();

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
      <div ref={dialogRef} onKeyDown={onDialogKeyDown} role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`}
        className="relative z-10 bg-card rounded-2xl shadow-xl w-full max-w-[520px] flex flex-col max-h-[90dvh]">
        {/* Header: Cancel, title and Save keep their existing order and behaviour. */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border sticky top-0 bg-card z-10 shrink-0">
          <button type="button" onClick={onClose} className={dialogTextButtonClass}>
            Cancel
          </button>
          <h2 id={`${ids}-title`} className="text-base font-semibold text-textPrimary">
            {editing ? "Edit Race" : "Add Race"}
          </h2>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!valid() || saving}
            className={`${dialogTextButtonClass} font-semibold text-primary disabled:opacity-50`}
          >
            Save
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-4 py-4 sm:px-6 flex flex-col gap-4">
          {/* Race Name */}
          <Field id={`${ids}-name`} label="Race Name" required>
            <input
              id={`${ids}-name`}
              type="text"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. NYC Half Marathon"
              className="input min-h-11"
              aria-required="true"
              autoFocus
            />
          </Field>

          {/* Distance */}
          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend className="mb-1 text-sm font-medium text-textPrimary">
              Race Distance<span className="text-danger ml-0.5" aria-hidden="true">*</span>
            </legend>
            <div className="flex gap-1.5 flex-wrap">
              {DISTANCE_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={form.raceDistance === d}
                  onClick={() => set("raceDistance", d)}
                  className={`min-h-11 px-3 rounded-lg text-sm font-medium border transition-colors ${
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
                aria-label="Custom distance in miles"
                value={form.customDistanceMiles}
                onChange={(e) => set("customDistanceMiles", e.target.value)}
                placeholder="Distance in miles"
                min="0"
                step="0.1"
                className="input mt-2 min-h-11"
              />
            )}
          </fieldset>

          {/* Date */}
          <Field id={`${ids}-date`} label="Race Date" required>
            <input
              id={`${ids}-date`}
              type="date"
              value={form.raceDate}
              onChange={(e) => set("raceDate", e.target.value)}
              className="input min-h-11"
              aria-required="true"
            />
          </Field>

          {/* Location */}
          <Field id={`${ids}-location`} label="Location">
            <input
              id={`${ids}-location`}
              type="text"
              value={form.location}
              onChange={(e) => set("location", e.target.value)}
              placeholder="e.g. New York, NY"
              className="input min-h-11"
            />
          </Field>

          {/* Target Pace */}
          <Field
            id={`${ids}-pace`}
            label="Target Pace"
            hint="Goal finish time will be calculated"
          >
            <input
              id={`${ids}-pace`}
              type="text"
              value={form.paceInput}
              onChange={(e) => set("paceInput", e.target.value)}
              placeholder="M:SS (e.g. 9:45)"
              className="input min-h-11"
            />
            {previewGoalTime && (
              <p className="mt-1 text-sm text-primary font-medium">
                = {previewGoalTime} finish time
              </p>
            )}
          </Field>

          {/* Link Workout */}
          <Field id={`${ids}-workout`} label="Link Workout">
            <select
              id={`${ids}-workout`}
              value={form.linkedStravaActivityId}
              onChange={(e) => set("linkedStravaActivityId", e.target.value)}
              className="input"
              disabled={!form.raceDate}
            >
              <option value="">None</option>
              {editing?.linkedStravaActivityId && !nearbyActivities.some(a => a.workoutId === editing.linkedStravaActivityId) && (
                <option value={editing.linkedStravaActivityId} disabled>
                  {excludedLink ? "Existing run (excluded)" : "Existing run (outside available list)"}
                </option>
              )}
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
            id={`${ids}-plan`}
            label="Training Plan"
            hint="Plan Insights will use this plan when this race is selected"
          >
            <select
              id={`${ids}-plan`}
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

          {/* Result: shown on the card as an owner-entered, unverified result. */}
          <Field id={`${ids}-result`} label="Result" hint="Your finish time. Shown as owner-entered and not verified.">
            <input
              id={`${ids}-result`}
              type="text"
              value={form.result}
              onChange={(e) => set("result", e.target.value)}
              placeholder="e.g. 2:10:45"
              className="input min-h-11"
            />
          </Field>

          {/* Notes */}
          <Field id={`${ids}-notes`} label="Notes">
            <textarea
              id={`${ids}-notes`}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="Any notes about this race…"
              rows={3}
              className="input resize-none"
            />
          </Field>

          {/* Set as Goal Race */}
          <div className="flex items-center justify-between gap-3 py-2 px-3 rounded-xl bg-surface border border-border">
            <div className="min-w-0">
              <p id={`${ids}-goal`} className="text-sm font-medium text-textPrimary">
                Set as Goal Race
              </p>
              <p id={`${ids}-goal-hint`} className="text-xs text-textSecondary mt-0.5">
                This becomes your active target race
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.setAsGoalRace}
              aria-labelledby={`${ids}-goal`}
              aria-describedby={`${ids}-goal-hint`}
              onClick={() => set("setAsGoalRace", !form.setAsGoalRace)}
              className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-primary"
            >
              <span className={`relative block w-10 h-6 rounded-full transition-colors ${form.setAsGoalRace ? "bg-success" : "bg-border"}`}>
                <span
                  className={`absolute top-1 w-4 h-4 rounded-full bg-card shadow transition-transform ${
                    form.setAsGoalRace ? "translate-x-5" : "translate-x-1"
                  }`}
                />
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ConfirmDelete replaced by shared ConfirmDialog

// ─── Dialog helpers ───────────────────────────────────────────────────────────

const dialogTextButtonClass = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-3 text-sm text-textSecondary hover:bg-surface focus-visible:outline-2 focus-visible:outline-primary";
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/** Modal keyboard contract for the race and run-picker dialogs (TW-03B-10):
 *  initial focus inside, Tab contained, Escape behaves as Cancel, and focus
 *  returns to the opening control. */
function useRaceDialog(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  // Read during the first render: `autoFocus` moves focus into the dialog
  // before effects run, so an effect would record the dialog's own field.
  const [opener] = useState(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => {
    const node = ref.current;
    if (node && !node.contains(document.activeElement)) node.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, [opener]);
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.getClientRects().length > 0);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  return { ref, onKeyDown };
}

// ─── Field helper ─────────────────────────────────────────────────────────────

function Field({
  id,
  label,
  hint,
  required,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-textPrimary">
        {label}
        {required && <span className="text-danger ml-0.5" aria-hidden="true">*</span>}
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
  /** Recorded runs did not load, so an empty list means nothing. */
  activitiesFailed: boolean;
  onSelect: (run: HealthWorkout) => void;
  onClose: () => void;
}

function RunPickerModal({
  race,
  activities,
  activitiesFailed,
  onSelect,
  onClose,
}: RunPickerModalProps) {
  const nearby = nearbyRuns(activities, race.raceDate).sort(
    (a, b) => b.startDate.getTime() - a.startDate.getTime()
  );
  const { ref: dialogRef, onKeyDown: onDialogKeyDown } = useRaceDialog(onClose);
  const ids = useId();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 overflow-hidden"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div ref={dialogRef} onKeyDown={onDialogKeyDown} role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-race`}
        className="bg-card rounded-2xl shadow-xl w-full max-w-md flex flex-col max-h-[85dvh]">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border sticky top-0 bg-card z-10 shrink-0">
          <button type="button" onClick={onClose} className={dialogTextButtonClass}>
            Cancel
          </button>
          <h2 id={`${ids}-title`} className="min-w-0 flex-1 text-base font-semibold text-textPrimary">
            Select Race Run
          </h2>
        </div>
        <p id={`${ids}-race`} className="px-4 pt-3 pb-1 text-sm text-textSecondary [overflow-wrap:break-word]">
          {race.name} · {formatRaceDate(race.raceDate)} · runs within 30 days
        </p>
        <div className="overflow-y-auto flex-1 px-2 py-1">
          {nearby.length === 0 ? (
            <p className="text-sm text-textSecondary text-center py-10 px-4">
              {activitiesFailed ? "Recorded runs could not be loaded." : "No runs found within 30 days of this race"}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
            {nearby.map((run) => {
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
                <li key={run.workoutId}>
                <button
                  type="button"
                  onClick={() => onSelect(run)}
                  className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-textPrimary">
                      {run.distanceMiles.toFixed(2)} mi
                    </span>
                    <span className="block text-xs text-textSecondary">{dateStr}</span>
                  </span>
                  <span className="text-right">
                    <span className="block text-sm text-textPrimary tabular-nums">
                      {pace}
                    </span>
                    <span className="block text-xs text-textSecondary tabular-nums">
                      {duration}
                    </span>
                  </span>
                </button>
                </li>
              );
            })}
            </ul>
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
    racesResolution,
    workoutsResolution,
    plansResolution,
    refreshRaces,
    refreshWorkouts,
    refreshPlans,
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

  const racesFailed = racesResolution === "error";
  const activitiesFailed = workoutsResolution === "error" && activities.length === 0;
  const failedSources = [
    { failed: racesFailed, name: "races", reload: refreshRaces },
    { failed: workoutsResolution === "error", name: "recorded runs", reload: refreshWorkouts },
    { failed: plansResolution === "error", name: "training plans", reload: refreshPlans },
  ].filter((source) => source.failed);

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

  const planNames = new Map(runningPlans.map((plan) => [plan.id, plan.name]));
  const choices = overridesResolution === "success" ? selectEffectiveWorkouts(activities, overrides) : [];
  const excluded = (id?: string | null) => !!id && (!!overrides?.[id]?.isExcluded ||
    activities.some(w => w.workoutId === id && w.publicationStatus === "withdrawn"));
  const card = (race: Race, isPast: boolean) => (
    <RaceCard
      key={race.id}
      race={race}
      excludedLink={excluded(race.actualRunId) || excluded(race.linkedStravaActivityId)}
      isPast={isPast}
      planName={race.linkedPlanId ? planNames.get(race.linkedPlanId) : undefined}
      onEdit={openEdit}
      onDelete={setDeletingRace}
      onSetActive={handleSetActive}
      onAssociate={(r) => setPickerRaceId(r.id)}
      onDisassociate={handleDisassociate}
      onConfirmResult={confirmationEnabled ? openConfirmation : undefined}
    />
  );

  return (
    <div className="mx-auto flex min-w-0 max-w-5xl flex-col gap-4">
      <SurfaceHeader
        title="Races"
        subtitle="Goal races, results and recorded race-day runs."
        action={
          <button type="button" onClick={openCreate} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Race
          </button>
        }
      />
      {error ? <p role="alert" className="text-sm font-medium text-danger">{error}</p> : null}
      {failedSources.length > 0 && <LoadErrorNotice
        message={`Could not load: ${failedSources.map((source) => source.name).join(", ")}. ${racesFailed && races.length === 0 ? "Your races are not shown." : "Some information may be missing or out of date."}`}
        onRetry={() => failedSources.forEach((source) => void source.reload())} />}

      <div className={`${segmentGroupClass} sm:self-start`} role="group" aria-label="Race dates">
        {["Upcoming", "Past"].map((label, i) => (
          <button key={label} type="button" className={`${segmentButtonClass} sm:min-w-36`}
            aria-pressed={showPast === Boolean(i)} onClick={() => { setPendingAnchor(""); setShowPast(Boolean(i)); }}>
            {label}{racesFailed && !(i ? pastRaces : upcomingRaces).length ? "" : ` · ${(i ? pastRaces : upcomingRaces).length}`}
          </button>
        ))}
      </div>
      <div>
        {/* Upcoming */}
        <section hidden={showPast} aria-label="Upcoming races">
          {upcomingRaces.length === 0 ? (
            !racesFailed && <EmptyState message="No upcoming races. Add one to start tracking your goal." />
          ) : (
            <div className="flex flex-col gap-3">
              {upcomingRaces.map((race) => card(race, false))}
            </div>
          )}
        </section>

        {/* Past */}
        <section hidden={!showPast} aria-label="Past races" className="flex flex-col gap-3">
          {pastRaces.length === 0 ? (
            !racesFailed && <EmptyState message="Past races will appear here." />
          ) : (
            <>
              <ResultsByDistance races={pastRaces} />
              {pastRaces.map((race) => card(race, true))}
            </>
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
          excludedLink={excluded(editingRace?.linkedStravaActivityId)}
          activities={choices}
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
            activities={choices}
            activitiesFailed={activitiesFailed}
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
