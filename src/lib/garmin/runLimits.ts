/** Limits shared by Garmin run summaries and compact detail. */
export const runLimits: Readonly<{ elapsedSeconds: number; distanceMeters: number }> = Object.freeze({
  elapsedSeconds: 6 * 60 * 60,
  distanceMeters: 150_000,
});

/** Only schema 3 runs can precede the original scheduled sync cutoff. */
export const runBackfillFloor: number = Date.parse("2026-11-30T05:00:00Z");
