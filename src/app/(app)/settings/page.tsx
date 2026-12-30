"use client";

import { buildDeployment } from "@/lib/deployment";
import { RoutineGarminControls } from "./RoutineGarminControls";
import { ScheduledGarminControls } from "./ScheduledGarminControls";
import { standingWorkoutWrites } from "@/services/workoutAuthorityMode";
import { routineEnabled } from "@/services/routineRuns";
import { GarminWorkoutControls } from "./GarminWorkoutControls";
import { Training265Controls } from "./Training265Controls";
import { isRacePerformanceDisplayEnabled } from "@/lib/racePerformanceGate";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Activity, HeartPulse, Save, ShieldCheck, Sparkles, Watch } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CoachContextNotice } from "@/components/CoachContextNotice";

import { InfoTooltip } from "@/components/ui/InfoTooltip";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { useAuth } from "@/hooks/useAuth";
import {
  gatherRecentRunHr,
  saveUserSettings,
  saveUserSettingsSuggestions,
} from "@/services/userSettings";
import { recomputeAllTrainingLoad } from "@/services/healthWorkouts";
import { type HrAnchors } from "@/utils/trainingLoad";
import { useAppData } from "@/contexts/AppDataContext";
import {
  saveSettingsWithRecompute,
  recomputeIsRequired,
  type SettingsRecomputeStatus,
} from "@/utils/settingsRecompute";
import { RACE_DISTANCE_MILES } from "@/types/race";
import { formatPace, parsePaceString } from "@/utils/pace";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { computeMaxHrSuggestion } from "@/utils/maxHrSuggestion";
import {
  buildQualifyingEfforts,
  fitRiegel,
  predictSeconds,
} from "@/utils/riegelFit";
import {
  computeThresholdPaceSuggestion,
  type ThresholdPaceSuggestion,
} from "@/utils/thresholdPaceSuggestion";

function Card({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5 ${className}`}>
      {children}
    </section>
  );
}

function SectionTitle({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  title: string;
  subtitle: string;
}) {
  return (
    // The icon is decorative; under 14 rem (320 px at 200 % text) it gives way so words stay whole (TW-03B-10).
    <div className="@container mb-4 min-w-0">
      <div className="flex min-w-0 items-start gap-3">
        <div className="hidden size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary @min-[14rem]:grid" aria-hidden="true">
          <Icon size={18} />
        </div>
        <div className="min-w-0 [overflow-wrap:break-word]">
          <h2 className="text-base font-bold text-textPrimary">{title}</h2>
          <p className="text-sm text-textSecondary mt-0.5">{subtitle}</p>
        </div>
      </div>
    </div>
  );
}

function sourceLabel(source: ThresholdPaceSuggestion["source"]): string {
  return source === "10mi"
    ? "your predicted 10-mile pace"
    : "your predicted half-marathon pace";
}

function FieldLabel({
  htmlFor,
  label,
  tooltip,
}: {
  htmlFor: string;
  label: string;
  tooltip: string;
}) {
  return (
    <div className="flex items-center text-sm font-medium text-textPrimary mb-1">
      <label htmlFor={htmlFor}>{label}</label>
      <InfoTooltip
        ariaLabel={`About ${label}`}
        content={tooltip}
        widthPx={300}
      />
    </div>
  );
}

const SETTINGS_SECTIONS = [
  { id: "integrations", label: "Integrations" },
  { id: "athlete-profile", label: "Athlete Profile" },
  { id: "preferences", label: "Preferences" },
  { id: "data-privacy", label: "Data & Privacy" },
] as const;

export default function SettingsPage() {
  const searchParams = useSearchParams();
  const section = SETTINGS_SECTIONS.find(({ id }) => id === searchParams.get("tab"))?.id ?? "integrations";
  const editing = section === "athlete-profile" || section === "preferences";
  const { user, sessionEpoch } = useAuth();
  const uid = user?.uid ?? null;
  const {
    userSettings,
    overrides,
    overridesResolution,
    workouts,
    races,
    settingsLoading,
    workoutsLoading,
    racesLoading,
    racesResolution,
    refreshSettings,
    refreshWorkouts,
    settingsResolution,
    workoutsResolution,
  } = useAppData();

  const [saving, setSaving] = useState(false);
  const operationInFlightRef = useRef(false);
  const [recomputeMessage, setRecomputeMessage] = useState<string | null>(null);
  const completedAnchorsRef = useRef<HrAnchors>({});
  const [recomputeStatus, setRecomputeStatus] =
    useState<SettingsRecomputeStatus>({ state: "idle" });
  const initializedUidRef = useRef<string | null>(null);
  const [suggestingHr, setSuggestingHr] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [defaultTargetPace, setDefaultTargetPace] = useState("");
  const [maxHeartRate, setMaxHeartRate] = useState("");
  const [restingHeartRate, setRestingHeartRate] = useState("");
  const [thresholdPace, setThresholdPace] = useState("");
  const suggestionRuns = useMemo(() => overridesResolution === "success" && workoutsResolution === "success"
    ? selectEffectiveWorkouts(workouts, overrides).filter(w => w.isRunLike)
    : null, [overrides, overridesResolution, workouts, workoutsResolution]);
  const [hrResult, setHrResult] = useState<{ runs: typeof suggestionRuns; value: number | null } | null>(null);
  const suggestedMaxHeartRate = hrResult?.runs === suggestionRuns ? hrResult.value : null;
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (
      !uid ||
      settingsLoading ||
      workoutsLoading ||
      racesLoading ||
      initializedUidRef.current === uid
    ) {
      return;
    }
    const settings = userSettings;
    initializedUidRef.current = uid;
    setDisplayName(settings?.displayName ?? user?.displayName ?? "");
    setDefaultTargetPace(
      settings?.defaultTargetPaceSecPerMile
        ? formatPace(settings.defaultTargetPaceSecPerMile)
        : "10:00"
    );
    setMaxHeartRate(
      settings?.maxHeartRate ? String(settings.maxHeartRate) : ""
    );
    setRestingHeartRate(
      settings?.restingHeartRate ? String(settings.restingHeartRate) : ""
    );
    completedAnchorsRef.current = {
      maxHeartRate: settings?.maxHeartRate,
      restingHeartRate: settings?.restingHeartRate,
    };
    setThresholdPace(
      settings?.thresholdPaceSecPerMile
        ? formatPace(settings.thresholdPaceSecPerMile)
        : ""
    );
  }, [racesLoading, settingsLoading, uid, user?.displayName, userSettings, workoutsLoading]);

  const thresholdSuggestion = useMemo(() => {
    if (!suggestionRuns || isRacePerformanceDisplayEnabled()) return null;
    const runs = suggestionRuns;
    const runInputs = runs.map((r) => ({
      workoutId: r.workoutId,
      distanceMiles: r.distanceMiles,
      durationSeconds: r.durationSeconds,
      startDate: r.startDate,
      activityType: r.activityType,
      sourceName: r.sourceName,
    }));
    const raceInputs = races
      .map((race) => {
        const distanceMiles =
          race.raceDistance === "custom"
            ? (race.customDistanceMiles ?? 0)
            : (RACE_DISTANCE_MILES[race.raceDistance] ?? 0);
        return { raceDate: race.raceDate, distanceMiles };
      })
      .filter((race) => race.distanceMiles > 0);
    const efforts = buildQualifyingEfforts(runInputs, 56, {
      races: raceInputs,
    });
    const fitTen = fitRiegel(efforts, 10.0, 3.0, {
      min: 1.04,
      max: 1.10,
    });
    const fitHalf = fitRiegel(efforts, 13.109, 3.0, {
      min: 1.04,
      max: 1.10,
    });
    return computeThresholdPaceSuggestion(
      fitTen ? predictSeconds(fitTen, 10.0) : null,
      fitHalf ? predictSeconds(fitHalf, 13.109) : null
    );
  }, [races, suggestionRuns]);

  const defaultTargetPaceSeconds = useMemo(
    () => parsePaceString(defaultTargetPace),
    [defaultTargetPace]
  );
  const thresholdPaceSeconds = useMemo(
    () => parsePaceString(thresholdPace),
    [thresholdPace]
  );

  async function handleSuggestMaxHr() {
    if (!uid || !suggestionRuns || suggestingHr) return;

    setSuggestingHr(true);
    setMessage(null);
    setError(null);
    try {
      const values = await gatherRecentRunHr(uid, undefined, suggestionRuns);
      const suggestion = computeMaxHrSuggestion(values);
      setHrResult({ runs: suggestionRuns, value: suggestion });
      if (suggestion) {
        await saveUserSettingsSuggestions(uid, {
          suggestedMaxHeartRate: suggestion,
          suggestedThresholdPaceSecPerMile:
            thresholdSuggestion?.paceSecPerMile,
        });
        setMessage(`Suggested ${suggestion} bpm from ${values.length} HR samples.`);
      } else {
        setError("Not enough valid route heart-rate samples for a suggestion.");
      }
    } catch (err) {
      console.error("[SettingsPage] max HR suggestion failed", err);
      setError("Could not compute a max HR suggestion.");
    } finally {
      setSuggestingHr(false);
    }
  }

  async function handleSave() {
    if (!uid || operationInFlightRef.current) return;

    operationInFlightRef.current = true;
    setSaving(true);
    setMessage(null);
    setError(null);
    setRecomputeMessage(null);
    try {
      const parsedMaxHr = maxHeartRate.trim()
        ? Number(maxHeartRate.trim())
        : undefined;
      if (
        parsedMaxHr !== undefined &&
        (!Number.isFinite(parsedMaxHr) || parsedMaxHr < 100 || parsedMaxHr > 230)
      ) {
        setError("Max heart rate must be between 100 and 230 bpm.");
        return;
      }
      const parsedRestingHr = restingHeartRate.trim()
        ? Number(restingHeartRate.trim())
        : undefined;
      if (
        parsedRestingHr !== undefined &&
        (!Number.isFinite(parsedRestingHr) ||
          parsedRestingHr < 30 ||
          parsedRestingHr > 120)
      ) {
        setError("Resting heart rate must be between 30 and 120 bpm.");
        return;
      }
      if (defaultTargetPace.trim() && defaultTargetPaceSeconds == null) {
        setError("Default target pace must use m:ss format.");
        return;
      }
      if (thresholdPace.trim() && thresholdPaceSeconds == null) {
        setError("Threshold pace must use m:ss format.");
        return;
      }

      const settingsToSave = {
        displayName: displayName.trim() || undefined,
        email: user?.email ?? undefined,
        defaultTargetPaceSecPerMile: defaultTargetPaceSeconds ?? 600,
        maxHeartRate: parsedMaxHr,
        restingHeartRate: parsedRestingHr,
        thresholdPaceSecPerMile: thresholdPaceSeconds ?? undefined,
        suggestedMaxHeartRate: suggestedMaxHeartRate ?? undefined,
        suggestedThresholdPaceSecPerMile:
          thresholdSuggestion?.paceSecPerMile ?? undefined,
      };

      // If either HR anchor changed, the STORED training loads were computed
      // against the old reserve and are now stale. Recompute every HR-bearing
      // workout under the new anchors (reusing computeAndStoreTrainingLoad).
      const newAnchors: HrAnchors = {
        maxHeartRate: parsedMaxHr,
        restingHeartRate: parsedRestingHr,
      };
      const requiresRecompute = recomputeIsRequired(
        completedAnchorsRef.current,
        newAnchors,
        recomputeStatus
      );
      if (requiresRecompute) {
        setRecomputeStatus({ state: "running", anchors: newAnchors });
      }
      const result = await saveSettingsWithRecompute({
        uid,
        settings: settingsToSave,
        anchors: newAnchors,
        completedAnchors: completedAnchorsRef.current,
        recomputeStatus,
        saveSettings: saveUserSettings,
        refreshSettings: () => refreshSettings({ afterMutation: true }),
        recompute: recomputeAllTrainingLoad,
        refreshWorkouts,
      });
      completedAnchorsRef.current = result.completedAnchors;
      setRecomputeStatus(result.recomputeStatus);
      setMessage("Settings saved.");
      if (result.recomputeStats) {
        setRecomputeMessage(`Updated ${result.recomputeStats.processed} workouts.`);
      }
      if (result.recomputeError) {
        console.error(
          "[SettingsPage] training-load recompute failed",
          result.recomputeError
        );
        const processed =
          result.recomputeStatus.state === "failed"
            ? result.recomputeStatus.processed
            : 0;
        setError(
          `Settings saved, but updating training loads didn't finish${
            processed > 0 ? ` after ${processed} workouts` : ""
          }. Save Settings to retry with these same heart-rate values.`
        );
      }
    } catch (err) {
      console.error("[SettingsPage] save failed", err);
      setError("Could not save settings.");
    } finally {
      operationInFlightRef.current = false;
      setSaving(false);
    }
  }

  const loading = settingsLoading || workoutsLoading || racesLoading;
  const loadError =
    settingsResolution === "error" ||
    workoutsResolution === "error" ||
    racesResolution === "error"
      ? "Could not load Settings data."
      : null;
  const recomputing = recomputeStatus.state === "running";
  const preview = buildDeployment() === "preview";
  const standing = standingWorkoutWrites() && isAuthorizedTrainingUser(user?.email,user?.emailVerified);
  const routine = routineEnabled() && isAuthorizedTrainingUser(user?.email,user?.emailVerified);
  const garminPreview = process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_GARMIN_SETTINGS_PREVIEW === "true";
  const garminOwnerPilot = process.env.NODE_ENV === "production" && isAuthorizedTrainingUser(user?.email, user?.emailVerified);
  const training265Enabled = process.env.NEXT_PUBLIC_TRAINING_265_SETTINGS === "true" ||
    (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_TRAINING_265_SYNTHETIC === "true" &&
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === "demo-training-265");
  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  return (
    <div className="@container mx-auto flex w-full min-w-0 max-w-4xl flex-col gap-4">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-textPrimary sm:text-3xl">Settings</h1>
        <p className="mt-1 text-sm text-textSecondary">Integrations, athlete profile, preferences and data.</p>
      </header>
      <nav aria-label="Settings sections" className="grid grid-cols-1 gap-1 rounded-xl border border-border bg-card p-1 @min-[13rem]:grid-cols-2 @min-[36rem]:grid-cols-4">
        {SETTINGS_SECTIONS.map(({ id, label }) => {
          const params = new URLSearchParams(searchParams.toString());
          params.set("tab", id);
          return (
            <Link key={id} href={`/settings?${params}`} scroll={false} prefetch={false}
              aria-current={section === id ? "page" : undefined}
              className={`inline-flex min-h-11 items-center justify-center rounded-lg px-2 text-center text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-primary ${section === id
                ? "bg-primary/10 text-primary"
                : "text-textSecondary hover:bg-surface hover:text-textPrimary"}`}>
              {label}
            </Link>
          );
        })}
      </nav>

      <div hidden={section !== "integrations"}>
        <div className="space-y-4">
          {!preview && user && (standing || routine || garminPreview || garminOwnerPilot) ? (
            <Card>
              <SectionTitle icon={Activity} title="Garmin" subtitle={!standing && !routine && garminOwnerPilot ? "One-time workout import" : "Workout synchronization"} />
              {standing ? <ScheduledGarminControls key={user.uid+"-"+sessionEpoch} user={user} refresh={refreshWorkouts} /> :
                routine ? <RoutineGarminControls key={user.uid+"-"+sessionEpoch} user={user} enabled refresh={refreshWorkouts} /> :
                <GarminWorkoutControls key={user.uid} user={user} oneShot={garminOwnerPilot} />}
            </Card>
          ) : null}
          {!preview && user && training265Enabled ? (
            <Card>
              <SectionTitle icon={Watch} title="Training 265" subtitle="Pair and manage Training 265 watches" />
              <Training265Controls key={user.uid} user={user} />
            </Card>
          ) : null}
          <Card>
            <SectionTitle icon={HeartPulse} title="Apple Health history"
              subtitle="View saved health measurements and source labels." />
            <Link href="/health" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">Open Health</Link>
          </Card>
        </div>
      </div>

      <div hidden={section !== "athlete-profile"}>
        <div className="space-y-4">
          <Card>
            <SectionTitle
              icon={HeartPulse}
              title="Max Heart Rate"
              subtitle="Used for heart-rate zones on run detail pages."
            />

            <FieldLabel
              htmlFor="max-heart-rate"
              label="Max heart rate"
              tooltip="Your highest sustainable heart rate, in beats per minute. Used to calculate your heart-rate training zones (Z1-Z5) shown on each run. Tap 'Suggest from my runs' to estimate it from the highest heart rates recorded in your recent runs, or enter it manually if you know it."
            />
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                readOnly={preview}
                id="max-heart-rate"
                type="number"
                inputMode="numeric"
                min={100}
                max={230}
                value={maxHeartRate}
                onChange={(e) => setMaxHeartRate(e.target.value)}
                className="input sm:max-w-40"
                placeholder="185"
              />
              <button
                type="button"
                onClick={handleSuggestMaxHr}
                disabled={preview || suggestingHr || !suggestionRuns}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary/10 px-4 text-sm font-semibold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
              >
                {suggestingHr ? <LoadingSpinner size="sm" /> : <Sparkles size={16} />}
                Suggest from my runs
              </button>
            </div>

            {suggestedMaxHeartRate ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-textSecondary">
                  Suggested:{" "}
                  <span className="font-semibold text-textPrimary">
                    {suggestedMaxHeartRate} bpm
                  </span>{" "}
                  based on your runs
                </span>
                <button
                  type="button"
                  disabled={preview}
                  onClick={() => setMaxHeartRate(String(suggestedMaxHeartRate))}
                  className="min-h-11 rounded-lg px-1 text-sm font-semibold text-primary hover:underline"
                >
                  Review in field
                </button>
              </div>
            ) : null}

            <div className="mt-6">
              <FieldLabel
                htmlFor="resting-heart-rate"
                label="Resting heart rate (bpm)"
                tooltip="Your heart rate at complete rest, in beats per minute (e.g. measured first thing in the morning). Used with your max heart rate to compute heart-rate reserve for the Training Load score. Defaults to 60 bpm if left blank."
              />
              <input
                readOnly={preview}
                id="resting-heart-rate"
                type="number"
                inputMode="numeric"
                min={30}
                max={120}
                value={restingHeartRate}
                onChange={(e) => setRestingHeartRate(e.target.value)}
                className="input sm:max-w-40"
                placeholder="60"
              />
              <p className="mt-2 text-xs text-textSecondary">
                Leave blank to use the default of 60 bpm.
              </p>
            </div>
          </Card>

          <Card>
            <SectionTitle
              icon={Activity}
              title="Threshold Pace"
              subtitle={isRacePerformanceDisplayEnabled() ? "Owner-entered threshold pace." : "Manual threshold pace, with a prediction-based suggestion."}
            />

            <FieldLabel
              htmlFor="threshold-pace"
              label="Threshold pace"
              tooltip={isRacePerformanceDisplayEnabled() ? "Your owner-entered reference pace for pace-based training zones. Race-based threshold suggestions are unavailable until the method is validated." : "Roughly the fastest pace you could hold for about an hour (near 10-mile to half-marathon race effort). Used as the reference point for pace-based training zones. The suggested value comes from your predicted 10-mile pace; override it if you have a more accurate number."}
            />
            <input
              readOnly={preview}
              id="threshold-pace"
              type="text"
              value={thresholdPace}
              onChange={(e) => setThresholdPace(e.target.value)}
              className="input sm:max-w-40"
              placeholder="7:30"
            />
            <p className="text-xs text-textSecondary mt-1">Use m:ss per mile.</p>

            {thresholdSuggestion ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-textSecondary">
                  Suggested:{" "}
                  <span className="font-semibold text-textPrimary">
                    {formatPace(thresholdSuggestion.paceSecPerMile)} /mi
                  </span>{" "}
                  from {sourceLabel(thresholdSuggestion.source)}
                </span>
                <button
                  type="button"
                  disabled={preview}
                  onClick={() =>
                    setThresholdPace(formatPace(thresholdSuggestion.paceSecPerMile))
                  }
                  className="min-h-11 rounded-lg px-1 text-sm font-semibold text-primary hover:underline"
                >
                  Review in field
                </button>
              </div>
            ) : (
              <p className="text-sm text-textSecondary mt-3">
                {isRacePerformanceDisplayEnabled() ? "A numerical threshold suggestion is withheld until the race-based method is validated. You can still enter your own threshold pace." : "No prediction-based threshold suggestion is available yet."}
              </p>
            )}
          </Card>

        </div>
      </div>

      <div hidden={section !== "preferences"}>
        <Card>
          <SectionTitle
            icon={Save}
            title="General Preferences"
            subtitle="Basic display and default training values."
          />

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <FieldLabel
                htmlFor="display-name"
                label="Display name"
                tooltip="The name shown for your profile within the app."
              />
              <input
                readOnly={preview}
                id="display-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="input"
                placeholder="Name"
              />
            </div>
            <div>
              <FieldLabel
                htmlFor="default-target-pace"
                label="Default target pace"
                tooltip="Your default goal pace, used to pre-fill pace targets when planning runs. This is a planning default, not a fitness measurement."
              />
              <input
                readOnly={preview}
                id="default-target-pace"
                type="text"
                value={defaultTargetPace}
                onChange={(e) => setDefaultTargetPace(e.target.value)}
                className="input"
                placeholder="10:00"
              />
              <p className="text-xs text-textSecondary mt-1">Use m:ss per mile.</p>
            </div>
          </div>
          <dl className="mt-4 grid gap-2 text-sm text-textSecondary sm:grid-cols-2">
            <div><dt className="font-medium">Pace unit</dt><dd>Minutes per mile</dd></div>
            <div><dt className="font-medium">Appearance</dt><dd>Follows your device appearance</dd></div>
          </dl>
        </Card>
      </div>

      <div hidden={section !== "data-privacy"}>
        <Card>
          <SectionTitle icon={ShieldCheck} title="Data & Privacy"
            subtitle="Export your saved activities or review what is sent to Coach." />
          <div className="mb-4 flex flex-wrap gap-x-4 text-sm font-semibold text-primary">
            <Link href="/runs" prefetch={false} className="inline-flex min-h-11 items-center underline">Run exports</Link>
            <Link href="/workouts" prefetch={false} className="inline-flex min-h-11 items-center underline">Workout exports</Link>
          </div>
          <h3 className="mb-3 border-t border-border pt-4 text-sm font-semibold text-textPrimary">AI Coach context</h3>
          <CoachContextNotice />
        </Card>
      </div>

      {error || loadError ? (
        <p role="alert" className="text-sm font-medium text-danger">{error ?? loadError}</p>
      ) : null}
      {message ? (
        <p role="status" className="text-sm font-medium text-success">{message}</p>
      ) : null}
      {recomputing ? (
        <p className="flex items-center gap-2 text-sm font-medium text-textSecondary">
          <LoadingSpinner size="sm" />
          Recomputing training loads…
        </p>
      ) : null}
      {!recomputing && recomputeMessage ? (
        <p className="text-sm font-medium text-success">{recomputeMessage}</p>
      ) : null}

      {editing && <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-sm text-textSecondary">
          {preview
            ? "Generated settings are read only. Changes cannot be saved."
            : "Review suggestions in the fields before saving. Saving changed heart-rate anchors updates existing workout training loads."}
        </p>
        <button
          type="button"
          onClick={handleSave}
          disabled={preview || saving || recomputing}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-[color:var(--tw-card)] transition-colors hover:bg-primary/90 disabled:opacity-50"
        >
          {saving || recomputing ? (
            <LoadingSpinner size="sm" />
          ) : (
            <Save size={16} />
          )}
          {recomputing
            ? "Recomputing…"
            : saving
              ? "Saving..."
              : "Save Settings"}
        </button>
      </div>}
    </div>
  );
}
