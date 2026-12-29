import { MANUAL_ACTIVITY_SOURCE_NAME, type HealthWorkout } from "@/types/healthWorkout";
import { garminRunKinds, isRunKind } from "@/lib/garmin/activityKinds";
import { addWeeks, toLocalIsoDate, weekStart, weeksBetweenMondays } from "./dates";
import { buildEfficiencyBaseline, computeEfficiencyScore } from "./efficiencyScore";
import { driftReasons, validGarminHrDrift } from "./garminHrDrift";
import { settledGarminIdentity } from "./garminWorkout";
import { hasValidHrAnchors } from "./hrReserve";
import { parentRouteCachesStale } from "./routeCacheFreshness";
import { selectRuns } from "./runSelection";
import { storedZoneSeconds } from "./trainingQuality";
import { publishedDetailIdentity, workoutPublicationBasis } from "./workoutAnalysisRevision";
import { zoneBreakdownMatchesHrModel } from "./zoneBreakdown";

type Anchors = { maxHr: number; restingHr: number };
type Inputs = {
  workouts: HealthWorkout[];
  anchors: Anchors;
  complete: boolean;
  correctedIds: ReadonlySet<string>;
  now: Date;
};

// Generic native “Run” is ambiguous. Only use the explicit recorded type,
// never a plan, workout title, source label, GPS or stream presence.
function environment(run: HealthWorkout) {
  const { activityType, displayType, garminRunKind: kind } = run;
  if (run.sourceProvider === "garmin") {
    if (!publishedDetailIdentity(run) || run.entrySource) return "unknown";
    if (kind !== undefined) {
      if (!isRunKind(kind) || kind === "other_run") return "unknown";
      const label = garminRunKinds[kind];
      if (activityType !== label.activityType || displayType !== label.displayType) return "unknown";
      return label.route === "never" ? "indoor" : "outdoor";
    }
    // Legacy D27 has only outdoor running and the added treadmill kind.
    if (activityType === "running" && displayType === "Run") return "outdoor";
  } else if (!nativeSource(run)) {
    return "unknown";
  }
  if (activityType === "treadmill_running" && displayType === "Treadmill Run") return "indoor";
  if (activityType === "running" && displayType === "Outdoor Run") return "outdoor";
  return "unknown";
}

// Labels cannot qualify a source, but conflicting provider labels rule it out.
function nativeSource(run: HealthWorkout) {
  return !run.garminRunKind && !run.entrySource &&
    (run.sourceProvider === undefined || run.sourceProvider === "apple" || run.sourceProvider === "apple-health") &&
    run.sourceName !== "Garmin" && run.sourceName !== MANUAL_ACTIVITY_SOURCE_NAME;
}

function positive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

// Display thresholds only. Leave both aggregate clocks and the model alone.
function easyScreen(run: HealthWorkout, anchors: Anchors, measured: number | null, easy: number | null) {
  if (!hasValidHrAnchors(anchors.restingHr, anchors.maxHr)) return "Invalid HR settings";
  if (run.zoneBreakdown && !zoneBreakdownMatchesHrModel(run.zoneBreakdown, anchors)) return "HR settings changed";
  if (measured === null || easy === null) return "No matching zones";
  if (!positive(run.durationSeconds)) return "Recorded duration unavailable";
  if (!positive(measured) || measured > run.durationSeconds) return "Zone time exceeds recorded time";
  if (measured / run.durationSeconds < 0.9) return "Below 90% coverage";
  if (easy / measured < 0.9) return "Below 90% in Z1–2";
  return null;
}

function efficiency(run: HealthWorkout, history: HealthWorkout[], anchors: Anchors) {
  const { avgPaceSecPerMile, avgHeartRate, cadenceSPM } = run;
  if (!positive(avgPaceSecPerMile) || !positive(avgHeartRate) ||
      !hasValidHrAnchors(anchors.restingHr, anchors.maxHr)) return null;
  const baseline = buildEfficiencyBaseline(
    history.filter(other => other.workoutId !== run.workoutId), run.startDate, anchors.restingHr, anchors.maxHr,
  );
  const result = computeEfficiencyScore({ avgPaceSecPerMile, avgHeartRate, cadenceSPM, baseline, ...anchors });
  const percent = result.percentDeltaVsBaseline === null ? null : result.percentDeltaVsBaseline * 100;
  const scored = result.status === "scored" && percent !== null && Number.isFinite(percent);
  const reason = !scored ? "Building baseline" : !result.usedRegression ? "Flat baseline" : null;
  return { scored, reason, priorCount: baseline.runCount, valuePct: reason ? null : percent };
}

/** Effective parents only. Coverage retains every run counted by buildTrainingQuality.
 * The two comparisons have independent denominators and missing-value rules. */
export function buildQualityObservations({ workouts, anchors, complete, correctedIds, now }: Inputs) {
  const first = addWeeks(weekStart(now), -7);
  const history = selectRuns(workouts).filter(run => run.publicationStatus !== "withdrawn");
  const period = history.filter(run => run.startDate >= first && run.startDate <= now)
    .sort((a, b) => b.startDate.getTime() - a.startDate.getTime() || a.workoutId.localeCompare(b.workoutId));

  // Score the candidates plus at most the search for one separate scored
  // example. Never bulk-score prior history or recalculate on point selection.
  let foundSeparateScore = false;
  const perDay = new Map<string, number>();
  for (const run of period) {
    const date = toLocalIsoDate(run.startDate);
    perDay.set(date, (perDay.get(date) ?? 0) + 1);
  }
  return period.map(run => {
    const date = toLocalIsoDate(run.startDate);
    const sequence = perDay.get(date)!;
    perDay.set(date, sequence - 1);
    const zones = storedZoneSeconds(run, anchors);
    const measured = zones?.reduce((a, b) => a + b, 0) ?? null;
    const easy = zones ? zones[0] + zones[1] : null;
    const screen = easyScreen(run, anchors, measured, easy);
    const corrected = correctedIds.has(run.workoutId) || run.distanceSource === "corrected";
    const setting = environment(run);
    const publication = workoutPublicationBasis(run);
    const unfinished = run.endDate > now;
    const elapsed = (run.endDate?.getTime() - run.startDate.getTime()) / 1000;
    const validClock = positive(run.durationSeconds) && positive(elapsed) && run.durationSeconds <= elapsed &&
      (run.elapsedSeconds === undefined || (positive(run.elapsedSeconds) && run.durationSeconds <= run.elapsedSeconds));
    const issue = unfinished ? "Run unfinished" : corrected ? "Corrected run" :
      !validClock ? "Check recording times" : run.entrySource === "manual" ? "Manual entry" :
      publication !== undefined ? "Unverified publication" : !nativeSource(run) ? "Source unverified" : null;
    const outdoorIssue = setting === "indoor" ? "Indoor run" : setting === "unknown" ? "Outdoor setting unknown" : null;
    const candidate = !unfinished && !screen;
    const excluded = issue ?? screen ?? (run.structured ? "Structured effort" :
      parentRouteCachesStale(run) ? "Stale zone evidence" : outdoorIssue);
    const score = complete && !unfinished && (!excluded || !foundSeparateScore)
      ? efficiency(run, history, anchors) : null;
    const separateScore = !!score?.scored && !!(excluded || score.reason);
    if (separateScore) foundSeparateScore = true;
    const efficiencyReason = !complete ? "History incomplete" : excluded ??
      (score ? score.reason : "Pace or heart rate unavailable");

    // Neither drift source depends on zone settings. Never accept a native
    // scalar on a revisioned parent, even when no Garmin channel is present.
    const nativeDrift = !issue && Number.isFinite(run.hrDriftPct) ? run.hrDriftPct : null;
    const drift = run.garminHrDrift;
    const verified = drift && settledGarminIdentity(run) && validGarminHrDrift(drift, run) ? drift : null;
    const garminReason = !validClock ? "Check recording times" : outdoorIssue ??
      (!verified ? "No published drift" : "reason" in verified ? driftReasons[verified.reason] : null);
    const driftReason = unfinished ? "Run unfinished" : corrected ? "Corrected run" :
      run.sourceProvider === "garmin" ? garminReason :
      issue ?? (nativeDrift === null ? "No valid stored drift" : outdoorIssue);
    const driftPct = verified && "driftPct" in verified ? verified.driftPct : nativeDrift;

    return {
      run, measured, easy, screen, setting, corrected, unfinished, separateScore,
      key: JSON.stringify([run.workoutId, run.startDate.getTime(), publication]),
      recorded: positive(run.durationSeconds) ? run.durationSeconds : null,
      sequence,
      day: 7 * weeksBetweenMondays(first, run.startDate) + (run.startDate.getDay() + 6) % 7,
      efficiency: {
        candidate, reason: efficiencyReason, priorCount: score?.priorCount,
        valuePct: efficiencyReason ? null : score?.valuePct ?? null,
      },
      durability: {
        candidate: !unfinished && Number.isFinite(run.distanceMiles) && run.distanceMiles >= 6,
        reason: driftReason, valuePct: driftReason ? null : driftPct, nativeDrift,
      },
    };
  });
}

export type QualityObservation = ReturnType<typeof buildQualityObservations>[number];
