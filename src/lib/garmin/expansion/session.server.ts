import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { DetailIdentity } from "@/types/workoutDetail";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { validEnergy, validMetrics, type ActivityEnergy } from "@/utils/garminMetrics";
import { qualifyGarminWorkout, settledGarminIdentity, type GarminWire } from "@/utils/garminWorkout";
import { sameWorkoutDetail } from "@/utils/workoutAnalysisRevision";
import { coverageIssue } from "@/utils/normalizedWorkoutDetail";
import { consistentZone } from "../activityIdentity";
import { parseStoredDetail, workoutSummary } from "../d27Detail.server";
import { fitDecoder, fitLimits, fitNonRun, supportsFitProfile } from "../fitLimits.mjs";
import { reviewPerformance, reviewWattsPerKg, type MeasuredMass } from "./performance";
import { fitTime, message, milliseconds, readDeviceSets, type Message } from "./sets";

/** In-memory review only. No source adapter, request handler or write port.
 * Production would need the selected reader's authenticated, rechecked snapshot. */
export type SessionSelection = {
  mode: "synthetic";
  owner: string;
  selected: DetailIdentity;
  current: HealthWorkout;
  override: WorkoutOverride | null;
  snapshot: {
    owner: string;
    fresh: boolean;
    parent: GarminWire;
    published: boolean;
    receipt: GarminWire;
    objectText: string;
    providerId: string;
    metrics?: unknown;
    /** Synthetic intake attestation only. Historical v2 does not carry this hash. */
    originalSha256?: string;
  };
};

export type OriginalFixture = {
  owner: string;
  identity: DetailIdentity;
  providerId: string;
  original: boolean;
  manual: boolean;
  parserVersion: string;
  fitSha256: string;
  fitProfileVersion: number;
  messages: Message;
  // A future source adapter must prove these fields came from the same detail.
  energyVerified?: boolean;
  apiTotal?: number;
  apiResting?: number;
};

function originalSession(frame: OriginalFixture, selected: SessionSelection,
  stored: ReturnType<typeof parseStoredDetail>) {
  const { messages } = frame;
  if (frame.owner !== selected.owner || selected.snapshot.originalSha256 !== frame.fitSha256 ||
      frame.providerId !== selected.snapshot.providerId ||
      !sameWorkoutDetail(frame.identity, selected.selected) || frame.original !== true || frame.manual !== false ||
      frame.parserVersion !== fitDecoder.parserVersion || !supportsFitProfile(frame.fitProfileVersion) ||
      typeof frame.fitSha256 !== "string" || !/^[a-f0-9]{64}$/.test(frame.fitSha256) || (stored.energy && (stored.energy.fitSha256 !== frame.fitSha256 ||
        stored.energy.fitProfileVersion !== frame.fitProfileVersion))) return;
  const { activityMesgs, sessionMesgs, fileIdMesgs } = messages;
  if (!Array.isArray(fileIdMesgs) || fileIdMesgs.length !== 1 || fileIdMesgs[0]?.type !== 4 ||
      !Array.isArray(activityMesgs) || activityMesgs.length !== 1 || activityMesgs[0]?.numSessions !== 1 ||
      !Array.isArray(sessionMesgs) || sessionMesgs.length !== 1 || !message(sessionMesgs[0])) return;
  const row = sessionMesgs[0], session = stored.detail.sessions[0];
  if (fitTime(row.startTime) !== session.startMs ||
      milliseconds(row.totalElapsedTime) !== milliseconds(session.elapsedSeconds) ||
      milliseconds(row.totalTimerTime) !== milliseconds(session.timerSeconds) ||
      (row.messageIndex !== undefined && row.messageIndex !== session.sessionIndex)) return;
  if (stored.kind === "strength" || stored.kind === "pilates") {
    if (typeof row.sport !== "number" || typeof row.subSport !== "number" ||
        fitNonRun(row.sport, row.subSport) !== stored.kind) return;
  } else if (session.sport !== "running" || row.sport !== 1 ||
      (row.subSport === 1) !== (stored.kind === "treadmill_run") ||
      row.totalDistance !== session.recordedDistanceM || row.avgPower !== session.avgPowerW) return;
  return row;
}

function energyView(e: ActivityEnergy, basis: "published" | "fixture") {
  return { basis, active: e.totalKcal - e.restingKcal, resting: e.restingKcal, total: e.totalKcal };
}

/** Same component checks as D27, separate from the operational allowlist.
 * No activity class is added by this fixture. Do not use partial API evidence. */
function candidateEnergy(frame: OriginalFixture, row: Message, kind: "strength" | "pilates") {
  const { fitSha256, fitProfileVersion, apiTotal, apiResting } = frame;
  const { totalCalories: totalKcal, metabolicCalories: restingKcal } = row;
  const absent = apiTotal === undefined && apiResting === undefined;
  if (frame.energyVerified !== true || (!absent && (apiTotal !== totalKcal || apiResting !== restingKcal))) return;
  const e = { fitSha256, fitProfileVersion, totalKcal, restingKcal, kind,
    policy: "fit-original-session-kcal/v1", api: absent ? "absent" : "matched" };
  if (validEnergy(e, kind)) return energyView(e, "fixture");
}

function sourceExtension(frame: OriginalFixture | undefined, selected: SessionSelection,
  stored: ReturnType<typeof parseStoredDetail>) {
  try {
    if (!frame) return;
    const row = originalSession(frame, selected, stored);
    if (!row) return;
    const { kind, detail } = stored;
    const { startMs, elapsedSeconds, timerSeconds, cadenceSPM } = detail.sessions[0];
    if (kind === "strength" || kind === "pilates") {
      return {
        sets: readDeviceSets(frame.messages.setMesgs, frame.messages.exerciseTitleMesgs, startMs, Math.round(elapsedSeconds * 1000)),
        energy: candidateEnergy(frame, row, kind),
      };
    }
    const performance = reviewPerformance(row, frame.messages.timeInZoneMesgs, Math.round(timerSeconds * 1000));
    if (performance.maxSpm !== undefined && performance.maxSpm < (cadenceSPM ?? 0)) performance.maxSpm = undefined;
    return { performance };
  } catch {
    return;
  }
}

export function readSession(selection: SessionSelection, original?: OriginalFixture, mass?: MeasuredMass) {
  try {
    const { current, owner, selected, snapshot, override } = selection;
    const { objectText, providerId, parent, receipt, metrics } = snapshot;
    const identity = settledGarminIdentity(current);
    if (selection.mode !== "synthetic" || typeof owner !== "string" || !owner || owner !== snapshot.owner || !identity ||
        !sameWorkoutDetail(selected, identity) || snapshot.fresh !== true || snapshot.published !== true ||
        typeof providerId !== "string" || !/^[1-9]\d{0,19}$/.test(providerId) || current.entrySource || current.sourceBundle ||
        current.sourceName !== "Garmin" || current.distanceSource === "corrected" ||
        (override !== null && (override.workoutId !== identity.workoutId || override.userId !== owner ||
          override.isExcluded !== false || override.distanceMilesOverride !== null ||
          override.durationSecondsOverride !== null || override.runTypeOverride !== null)) ||
        typeof objectText !== "string" || Buffer.byteLength(objectText) > fitLimits.archiveBytes ||
        createHash("sha256").update(objectText).digest("hex") !== identity.activeGeneration) return;
    const stored = parseStoredDetail(objectText, { id: providerId, startMs: +current.startDate });
    const { kind, detail, energy } = stored;
    const expected = workoutSummary(stored, identity.workoutId, identity.activeGeneration,
      identity.publicationRevision, parent.importedMs, true);
    if (!isDeepStrictEqual(parent, expected) || !isDeepStrictEqual(receipt, expected) ||
        coverageIssue(detail.records, detail.coverage, detail.records.length, true)) return;
    const canonical: HealthWorkout = qualifyGarminWorkout(expected);
    if (canonical.displayType !== current.displayType || canonical.activityType !== current.activityType || canonical.isRunLike !== current.isRunLike ||
        canonical.durationSeconds !== current.durationSeconds || canonical.elapsedSeconds !== current.elapsedSeconds ||
        canonical.distanceMeters !== current.distanceMeters || canonical.distanceMiles !== current.distanceMiles ||
        +canonical.endDate !== +current.endDate || +canonical.startDate !== +current.startDate ||
        canonical.distanceSource === "corrected" || (kind !== "strength" && kind !== "pilates" && !canonical.isRunLike)) return;

    const session = detail.sessions[0];
    const extra = sourceExtension(original, selection, stored);
    const published = validMetrics(metrics, canonical, kind) ? metrics.energy : undefined;
    // Never repair a rejected parent by silently falling back to a different original.
    const calories = published && (!energy || isDeepStrictEqual(energy, published)) &&
        (current.calories == null || current.calories === published.totalKcal - published.restingKcal)
      ? energyView(published, "published")
      : metrics === undefined && !energy && current.calories == null ? extra?.energy : undefined;
    const run = canonical.isRunLike ? {
      cadenceSpm: session.cadenceSPM, meanWatts: session.avgPowerW, peakWatts: session.maxPowerW,
      records: detail.records.length, cadenceObservations: detail.coverage.cadence?.validCount,
      powerObservations: detail.coverage.power?.validCount,
      perKg: reviewWattsPerKg(session.avgPowerW, session.startMs,
        "v" in stored ? consistentZone(stored, session.startMs) : undefined, owner, mass),
      performance: extra?.performance,
    } : undefined;
    return { identity, kind, startUtc: new Date(session.startMs).toISOString(), timerSeconds: session.timerSeconds, elapsedSeconds: session.elapsedSeconds,
      calories, run, sets: extra?.sets };
  } catch {
    return;
  }
}
export type SessionReview = NonNullable<ReturnType<typeof readSession>>;
