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
  normalizedBytes: 2 * 1024 * 1024,
  timeoutMs: 5_000,
  oldGenerationMb: 64,
  youngGenerationMb: 16,
  stackMb: 4,
});
