import { readFile } from "node:fs/promises";

import { fitDecoder } from "./fitLimits.mjs";

const version = fitDecoder.profileVersion;
const sdkRoot = new URL("../../../tools/garmin-fit-local/node_modules/@garmin/fitsdk/", import.meta.url);
const rejected = code => ({ status: "rejected", code });
const heldActivity = () => ({ status: "held", code: "activity" });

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

async function pinnedDecoder() {
  const installed = JSON.parse(await readFile(new URL("package.json", sdkRoot), "utf8"));
  if (installed.name !== "@garmin/fitsdk" || installed.version !== version) return;
  const sdk = await import(new URL("src/index.js", sdkRoot).href);
  const { major, minor, patch, type } = sdk.Profile.version;
  if (`${major}.${minor}.${patch}` === version && type === "Release") return sdk;
}

/** Called once inside the bounded worker after independent ZIP and FIT checks. */
export async function decodeFit(fit, intake, ordinals, source) {
  if (source.environment !== "outdoor" || source.manual !== false || source.structured !== false ||
      intake.counts.sessions !== 1) return heldActivity();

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

  if (fileIdMesgs[0]?.type !== 4 || activityMesgs.length !== 1 ||
      activityMesgs[0].numSessions !== 1 || workoutMesgs.length || workoutStepMesgs.length) return heldActivity();

  const { normalizeFitProjection } = await import("./fitNormalization.ts");
  try {
    const result = normalizeFitProjection({
      environment: source.environment,
      manual: source.manual,
      reportedSessions: activityMesgs[0].numSessions,
      records: recordMesgs.map((row, i) => ({ ...numericFields(row, recordFields), ordinal: ordinals.records[i] })),
      events: eventMesgs.map((row, i) => ({ ...numericFields(row, eventFields), ordinal: ordinals.events[i] })),
      sessions: sessionMesgs.map(row => numericFields(row, sessionFields)),
      laps: lapMesgs.map(row => numericFields(row, summaryFields)),
    });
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
