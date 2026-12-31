import { MANUAL_ACTIVITY_SOURCE_NAME, type HealthWorkout } from "@/types/healthWorkout";
import { garminRunKinds, isRunKind } from "@/lib/garmin/activityKinds";
import { addWeeks, toLocalIsoDate, weekStart, weeksBetweenMondays } from "./dates";
import { buildEfficiencyBaseline, computeEfficiencyScore } from "./efficiencyScore";
import { driftReasons, validGarminHrDrift } from "./garminHrDrift";
import { settledGarminIdentity } from "./garminWorkout";
import { hasValidHrAnchors } from "./hrReserve";
import { parentRouteCachesStale } from "./routeCacheFreshness";
import { selectRuns } from "./runSelection";
import { storedZones, uniquePublications } from "./storedZones";
import { publishedDetailIdentity, workoutPublicationBasis } from "./workoutAnalysisRevision";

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
  if (measured === null || easy === null) return "No matching zones";
  if (!positive(run.durationSeconds)) return "Recorded duration unavailable";
  if (!positive(measured) || measured > run.durationSeconds) return "Zone time exceeds recorded time";
  // Already validated by storedZones. Compare integer interval sums before
  // converting to seconds. For example, 540.036 / 600.04 falls just below
  // 0.9 in binary floating point, but 540036 ms meets the inclusive screen.
  const z = run.garminHrZones;
  if (run.sourceProvider === "garmin" && z && "coveredMs" in z) {
    if (z.coveredMs / (1000 * 0.9) < run.durationSeconds) return "Below 90% coverage";
    if ((z.milliseconds[0] + z.milliseconds[1]) * 10 < z.coveredMs * 9) return "Below 90% in Z1–2";
    return null;
  }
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

/** Shared by Training Quality and Run Detail. The report's date window,
 * zone screen and efficiency baseline are independent of the per-run decision. */
export function runComparisonEvidence(run: HealthWorkout, hasCorrection: boolean, now: Date) {
  const corrected = hasCorrection || run.distanceSource === "corrected";
  const setting = environment(run);
  const publication = workoutPublicationBasis(run);
  const unfinished = run.endDate > now;
  const elapsed = (run.endDate?.getTime() - run.startDate.getTime()) / 1000;
  const validClock = positive(run.durationSeconds) && positive(elapsed) && run.durationSeconds <= elapsed &&
    (run.elapsedSeconds === undefined || (positive(run.elapsedSeconds) && run.durationSeconds <= run.elapsedSeconds));
  const commonIssue = unfinished ? "Run unfinished" : corrected ? "Corrected run" :
    !validClock ? "Check recording times" : run.entrySource === "manual" ? "Manual entry" : null;
  const nativeIssue = commonIssue ?? (publication !== undefined ? "Unverified publication" :
    !nativeSource(run) ? "Source unverified" : null);
  const outdoorIssue = setting === "indoor" ? "Indoor run" : setting === "unknown" ? "Outdoor setting unknown" : null;

  // Neither drift source depends on zone settings. Never accept a native
  // scalar on a revisioned parent, even when no Garmin channel is present.
  const nativeDrift = !nativeIssue && Number.isFinite(run.hrDriftPct) ? run.hrDriftPct : null;
  const drift = run.garminHrDrift;
  const verified = drift && settledGarminIdentity(run) && validGarminHrDrift(drift, run) ? drift : null;
  const garminReason = !validClock ? "Check recording times" : outdoorIssue ??
    (!verified ? "No published drift" : "reason" in verified ? driftReasons[verified.reason] : null);
  const driftReason = unfinished ? "Run unfinished" : corrected ? "Corrected run" :
    run.sourceProvider === "garmin" ? garminReason :
    nativeIssue ?? (nativeDrift === null ? "No valid stored drift" : outdoorIssue);
  const driftPct = verified && "driftPct" in verified ? verified.driftPct : nativeDrift;

  return {
    corrected, setting, publication, unfinished, commonIssue, nativeIssue, outdoorIssue,
    durability: {
      candidate: !unfinished && Number.isFinite(run.distanceMiles) && run.distanceMiles >= 6,
      reason: driftReason, valuePct: driftReason ? null : driftPct, nativeDrift,
    },
  };
}

/** Effective parents only. Coverage retains every run counted by buildTrainingQuality.
 * The two comparisons have independent denominators and missing-value rules. */
export function buildQualityObservations({ workouts, anchors, complete, correctedIds, now }: Inputs) {
  const first = addWeeks(weekStart(now), -7);
  const history = selectRuns(uniquePublications(workouts));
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
    const { seconds: zones, measured, reason: zoneReason } = storedZones(run, anchors);
    const easy = zones ? zones[0] + zones[1] : null;
    const screen = zoneReason === "HR settings changed" || zoneReason === "Stale zone evidence"
      ? zoneReason : easyScreen(run, anchors, measured, easy);
    const { corrected, setting, publication, unfinished, commonIssue, nativeIssue, outdoorIssue, durability } =
      runComparisonEvidence(run, correctedIds.has(run.workoutId), now);
    const candidate = !unfinished && !screen;
    // A verified zone observation can establish publication for this screen
    // only. It never validates a native drift scalar, pace or a comparison.
    const verifiedZones = run.sourceProvider === "garmin" && zones !== null;
    const comparisonIssue = verifiedZones ? commonIssue : nativeIssue;
    const excluded = comparisonIssue ?? screen ?? (run.structured ? "Structured effort" :
      parentRouteCachesStale(run) ? "Stale zone evidence" : outdoorIssue);
    const score = complete && !unfinished && (!excluded || !foundSeparateScore)
      ? efficiency(run, history, anchors) : null;
    const separateScore = !!score?.scored && !!(excluded || score.reason);
    if (separateScore) foundSeparateScore = true;
    const efficiencyReason = !complete ? "History incomplete" : excluded ??
      (score ? score.reason : "Pace or heart rate unavailable");

    return {
      run, measured, easy, screen, zoneReason, setting, corrected, unfinished, separateScore,
      key: JSON.stringify([run.workoutId, run.startDate.getTime(), publication]),
      recorded: positive(run.durationSeconds) ? run.durationSeconds : null,
      sequence,
      day: 7 * weeksBetweenMondays(first, run.startDate) + (run.startDate.getDay() + 6) % 7,
      efficiency: {
        candidate, reason: efficiencyReason, priorCount: score?.priorCount,
        valuePct: efficiencyReason ? null : score?.valuePct ?? null,
      },
      durability,
    };
  });
}

export type QualityObservation = ReturnType<typeof buildQualityObservations>[number];
