/**
 * The Garmin activity types the direct import understands.
 *
 * Keep this file free of imports. The FIT decoder thread loads it without the
 * bundler or the path aliases.
 */
export type GarminImportKind = "outdoor_run" | "treadmill_run" | "strength" | "pilates";
/** Kinds added by GAR-D29C. Outdoor runs keep their original stored shape. */
export type GarminAddedKind = Exclude<GarminImportKind, "outdoor_run">;

/** Garmin's list and detail type key. Unknown types stay skipped. */
export function classifyGarminActivity(typeKey: string): GarminImportKind | null {
  switch (typeKey) {
    case "running": return "outdoor_run";
    case "treadmill_running": return "treadmill_run";
    case "strength_training": return "strength";
    case "pilates": return "pilates";
    default: return null;
  }
}

/** Stored labels. They match the Apple records and manual entries the app already reads. */
export const garminAddedKinds = Object.freeze({
  treadmill_run: Object.freeze({
    activityType: "treadmill_running", displayType: "Treadmill Run", isRunLike: true, sport: "running",
  }),
  strength: Object.freeze({
    activityType: "traditional_strength_training", displayType: "Workout", isRunLike: false, sport: "strength",
  }),
  pilates: Object.freeze({
    activityType: "pilates", displayType: "Pilates", isRunLike: false, sport: "pilates",
  }),
} as const satisfies Record<GarminAddedKind, {
  activityType: string; displayType: string; isRunLike: boolean; sport: "running" | "strength" | "pilates";
}>);

export function isAddedKind(value: unknown): value is GarminAddedKind {
  return typeof value === "string" && Object.hasOwn(garminAddedKinds, value);
}
