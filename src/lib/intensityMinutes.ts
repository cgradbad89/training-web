// Shared by browser rings and daily health qualification. Keep provider I/O out of the UI.
export function weightedIntensity(moderate: number, vigorous: number) {
  return moderate + 2 * vigorous;
}

/** Garmin counts a vigorous minute twice. Undefined when either part is missing. */
export function intensityRingMinutes(moderate?: number, vigorous?: number): number | undefined {
  return moderate == null || vigorous == null ? undefined : weightedIntensity(moderate, vigorous);
}
