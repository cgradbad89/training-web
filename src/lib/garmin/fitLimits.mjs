// Candidate local ceilings. Hosted limits require G11/G12 acceptance.
export const fitLimits = Object.freeze({
  archiveBytes: 8 * 1024 * 1024,
  expandedBytes: 16 * 1024 * 1024,
  expansionRatio: 100,
  definitions: 512,
  messages: 64_000,
  fieldValues: 500_000,
  records: 25_000,
  events: 2_048,
  sessions: 8,
  laps: 1_024,
  elapsedSeconds: 6 * 60 * 60,
  normalizedBytes: 10 * 1024 * 1024,
  timeoutMs: 5_000,
  oldGenerationMb: 64,
  youngGenerationMb: 16,
  stackMb: 4,
});

// P08b decoder identity shared with private staging admission.
export const fitDecoder = Object.freeze({
  parserVersion: "@garmin/fitsdk@21.222.0",
  profileVersion: "21.222.0",
  commit: "76389067bafab17e2b75b98332a75c20d7699ff5",
});
export const fitProfileVersions = Object.freeze([21184, 21222]);
export const fitProtocolVersions = Object.freeze([0x10, 0x20]);

const [major, minor] = fitDecoder.profileVersion.split(".").map(Number);
export function supportsFitProfile(version, allRuns = false) {
  return allRuns ? Number.isInteger(version) && Math.floor(version / 1000) === major && version % 1000 <= minor
    : fitProfileVersions.includes(version);
}

/** Numeric FIT session codes, independent of the activity list's type key. */
export function fitNonRun(sport, subSport) {
  const fitness = sport === 4 || sport === 10;
  if (sport === 10 && subSport === 20) return "strength";
  if (fitness && subSport === 44) return "pilates";
  if (sport === 62 || (fitness && subSport === 70)) return "hiit";
  if (sport === 2 || sport === 21 || (fitness && (subSport === 5 || subSport === 6))) return "cycling";
}
