import { readFile } from "node:fs/promises";

import { fitDecoder, fitNonRun } from "./fitLimits.mjs";

const version = fitDecoder.profileVersion;
const sdkRoot = new URL("../../../tools/garmin-fit-local/node_modules/@garmin/fitsdk/", import.meta.url);
const rejected = code => ({ status: "rejected", code });
const heldActivity = reason => ({ status: "held", code: "activity", ...(reason && { reason }) });

/** Classify allowlisted SDK fields without loading the FIT SDK. */
export function fitActivityHold(source, { sport, subSport }, reportedSessions, hasWorkout) {
  if (reportedSessions !== 1) return heldActivity(reportedSessions > 1 ? "multisession" : undefined);
  const nonRun = fitNonRun(sport, subSport);
  if (nonRun) return heldActivity(nonRun);
  if (sport === 1 && subSport === 1) return heldActivity("treadmill");
  if (source.structured !== false || hasWorkout) return heldActivity(sport === 1 ? "structured-running" : undefined);
  if (source.environment !== "outdoor") return heldActivity();
}

const recordFields = {
  timestamp: "timestamp", positionLat: "positionLat", positionLong: "positionLong",
  distanceM: "distance", speedMps: "speed", enhancedSpeedMps: "enhancedSpeed",
  altitudeM: "altitude", enhancedAltitudeM: "enhancedAltitude", heartRate: "heartRate",
  cadenceRpm: "cadence", fractionalCadenceRpm: "fractionalCadence", powerW: "power",
  stepLengthMm: "stepLength", stanceTimeMs: "stanceTime", verticalOscillationMm: "verticalOscillation",
  verticalRatioPct: "verticalRatio",
};

const summaryFields = {
  index: "messageIndex", startTime: "startTime", timestamp: "timestamp",
  timerSeconds: "totalTimerTime", elapsedSeconds: "totalElapsedTime", distanceM: "totalDistance",
  avgHeartRate: "avgHeartRate", maxHeartRate: "maxHeartRate",
  avgCadenceRpm: "avgCadence", avgFractionalCadenceRpm: "avgFractionalCadence",
  avgSpeedMps: "avgSpeed", enhancedAvgSpeedMps: "enhancedAvgSpeed",
  totalAscentM: "totalAscent", totalDescentM: "totalDescent", avgPowerW: "avgPower", maxPowerW: "maxPower",
  avgStepLengthMm: "avgStepLength", avgStanceTimeMs: "avgStanceTime",
  avgVerticalOscillationMm: "avgVerticalOscillation", avgVerticalRatioPct: "avgVerticalRatio",
};

const sessionFields = {
  ...summaryFields, sport: "sport", subSport: "subSport", firstLapIndex: "firstLapIndex", numLaps: "numLaps",
};
const eventFields = { timestamp: "timestamp", event: "event", eventType: "eventType", group: "eventGroup" };

function numericFields(row, fields) {
  const projection = {};
  for (const [target, name] of Object.entries(fields)) {
    const value = row[name];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("non-scalar FIT value");
    projection[target] = value;
  }
  return projection;
}

// Keep wire counts intact. An unreadable optional lap field invalidates only the lap list.
export function projectDeviceLaps(messages) {
  try {
    return messages.map(row => numericFields(row, summaryFields));
  } catch {
    return [];
  }
}

async function pinnedDecoder() {
  const installed = JSON.parse(await readFile(new URL("package.json", sdkRoot), "utf8"));
  if (installed.name !== "@garmin/fitsdk" || installed.version !== version) return;
  const sdk = await import(new URL("src/index.js", sdkRoot).href);
  const { major, minor, patch, type } = sdk.Profile.version;
  if (`${major}.${minor}.${patch}` === version && type === "Release") return sdk;
}

/** Called once inside the bounded worker after independent ZIP and FIT checks. */
export async function decodeFit(fit, intake, ordinals, source) {
  if (!source.run && !source.routine && intake.counts.sessions > 1) return heldActivity("multisession");
  if ((!source.run && !source.routine && intake.counts.sessions !== 1) || source.manual !== false) return heldActivity();

  let sdk;
  try {
    sdk = await pinnedDecoder();
  } catch {
    return rejected("decoder-unavailable");
  }
  if (!sdk) return rejected("decoder-unavailable");

  const decoder = new sdk.Decoder(sdk.Stream.fromBuffer(fit));
  if (!decoder.isFIT() || !decoder.checkIntegrity()) return rejected("invalid-fit");
  const { messages, errors, profileVersion } = decoder.read({
    applyScaleAndOffset: true,
    expandComponents: false,
    expandSubFields: false,
    convertTypesToStrings: false,
    convertDateTimesToDates: false,
    includeUnknownData: false,
    mergeHeartRates: false,
    decodeMemoGlobs: false,
    skipHeader: false,
    dataOnly: false,
    legacyArrayMode: false,
  });
  if (errors.length || profileVersion?.major * 1000 + profileVersion?.minor !== intake.fitProfileVersion) {
    return rejected("invalid-fit");
  }

  const { recordMesgs = [], eventMesgs = [], sessionMesgs = [], lapMesgs = [],
    fileIdMesgs = [], activityMesgs = [], workoutMesgs = [], workoutStepMesgs = [] } = messages;
  const { counts } = intake;
  if (recordMesgs.length !== counts.records || eventMesgs.length !== counts.events ||
      sessionMesgs.length !== counts.sessions || lapMesgs.length !== counts.laps) return rejected("invalid-fit");

  if (fileIdMesgs[0]?.type !== 4 || activityMesgs.length !== 1) return heldActivity();
  const reportedSessions = activityMesgs[0].numSessions;
  const hold = !source.run && !source.routine && fitActivityHold(source, sessionMesgs[0], reportedSessions, workoutMesgs.length > 0 || workoutStepMesgs.length > 0);
  if (hold) return hold;

  const { normalizeFitProjection } = await import("./fitNormalization.ts");
  try {
    const projection = {
      manual: source.manual,
      reportedSessions,
      records: recordMesgs.map((row, i) => ({ ...numericFields(row, recordFields), ordinal: ordinals.records[i] })),
      events: eventMesgs.map((row, i) => ({ ...numericFields(row, eventFields), ordinal: ordinals.events[i] })),
      sessions: sessionMesgs.map(row => numericFields(row, sessionFields)),
      laps: projectDeviceLaps(lapMesgs),
    };
    // Keep optional energy outside normalized records, compact bytes and all v1 digests.
    function withEnergy(outcome) {
      if (reportedSessions !== 1 || sessionMesgs.length !== 1 ||
          !["verified", "eligible"].includes(outcome.state)) return outcome;
      const { totalCalories: totalKcal, metabolicCalories: restingKcal } = sessionMesgs[0];
      if (!Number.isInteger(totalKcal) || !Number.isInteger(restingKcal) ||
          totalKcal >= 65535 || restingKcal < 0 || totalKcal < restingKcal) return outcome;
      const { fitSha256, fitProfileVersion } = intake;
      return { ...outcome, energy: { totalKcal, restingKcal, fitSha256, fitProfileVersion } };
    }
    if (source.run) {
      const { assessProjection, assessRun } = await import("./outdoorPolicy.ts");
      const structured = workoutMesgs.length > 0 || workoutStepMesgs.length > 0;
      // One bounded decode, including when the old road proof fails.
      if (source.preferV1) {
        const road = assessProjection(projection, structured, source.run, intake);
        if (road.state === "eligible") return withEnergy(road);
      }
      return withEnergy(assessRun(projection, structured, source.run, intake));
    }
    if (source.routine) {
      const { assessAddedKind, assessProjection } = await import("./outdoorPolicy.ts");
      if (source.routine.kind) return withEnergy(assessAddedKind(projection, source.routine, intake));
      return withEnergy(assessProjection(projection, workoutMesgs.length > 0 || workoutStepMesgs.length > 0,
        source.routine, intake));
    }
    const result = normalizeFitProjection({ ...projection, environment: source.environment });
    if (result.status !== "normalized") return result;
    return {
      ...result,
      evidence: {
        ...result.evidence,
        ...intake,
        parserVersion: fitDecoder.parserVersion,
        decoderProfileVersion: version,
        decoderCommit: fitDecoder.commit,
      },
    };
  } catch {
    return rejected("invalid-fit");
  }
}
