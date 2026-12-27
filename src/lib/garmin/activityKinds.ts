/** The Garmin activity types the direct import understands. */
export type GarminImportKind = "outdoor_run" | "treadmill_run" | "strength" | "pilates" | "hiit" | "cycling";
/** Kinds added by GAR-D29C. Outdoor runs keep their original stored shape. */
export type GarminAddedKind = Exclude<GarminImportKind, "outdoor_run">;

/** Garmin's list and detail type key. Unknown types stay skipped. */
export function classifyGarminActivity(typeKey: string): GarminImportKind | null {
  switch (typeKey) {
    case "running": return "outdoor_run";
    case "treadmill_running": return "treadmill_run";
    case "strength_training": return "strength";
    case "pilates": return "pilates";
    case "hiit": return "hiit";
    case "cycling":
    case "road_biking":
    case "mountain_biking":
    case "gravel_cycling":
    case "cyclocross":
    case "downhill_biking":
    case "track_cycling":
    case "recumbent_cycling":
    case "bmx":
    case "indoor_cycling":
    case "virtual_ride":
    case "e_bike_fitness":
    case "e_bike_mountain": return "cycling";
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
  hiit: Object.freeze({
    activityType: "high_intensity_interval_training", displayType: "HIIT", isRunLike: false, sport: "hiit",
  }),
  cycling: Object.freeze({
    activityType: "cycling", displayType: "Cycling", isRunLike: false, sport: "cycling",
  }),
} as const satisfies Record<GarminAddedKind, {
  activityType: string; displayType: string; isRunLike: boolean; sport: "running" | Exclude<GarminAddedKind, "treadmill_run">;
}>);

export function isAddedKind(value: unknown): value is GarminAddedKind {
  return typeof value === "string" && Object.hasOwn(garminAddedKinds, value);
}

/** Worker and publisher must accept exactly the same historical non-runs. */
export function isBackfillKind(kind: unknown) {
  return isAddedKind(kind) && !garminAddedKinds[kind].isRunLike;
}

/** Schema 3 reader vocabulary. This does not extend worker eligibility. */
export type GarminRunKind = "outdoor_run" | "trail_run" | "track_run" | "ultra_run"
  | "virtual_run" | "treadmill_run" | "indoor_run" | "other_run";

export interface GarminRunLabel {
  activityType: "running" | "treadmill_running";
  displayType: "Run" | "Treadmill Run";
  route: "expected" | "never";
}

const outdoor = Object.freeze({ activityType: "running", displayType: "Run", route: "expected" } as const);
const indoor = Object.freeze({ activityType: "treadmill_running", displayType: "Treadmill Run", route: "never" } as const);
export const garminRunKinds: Readonly<Record<GarminRunKind, GarminRunLabel>> = Object.freeze({
  outdoor_run: outdoor, trail_run: outdoor, track_run: outdoor, ultra_run: outdoor, other_run: outdoor,
  virtual_run: indoor, treadmill_run: indoor, indoor_run: indoor,
});

export function isRunKind(value: unknown): value is GarminRunKind {
  return typeof value === "string" && Object.hasOwn(garminRunKinds, value);
}

export function classifyGarminRunKind(typeKey: string): GarminRunKind | null {
  switch (typeKey) {
    case "running":
    case "street_running": return "outdoor_run";
    case "trail_running": return "trail_run";
    case "track_running": return "track_run";
    case "ultra_run": return "ultra_run";
    case "virtual_run": return "virtual_run";
    case "treadmill_running": return "treadmill_run";
    case "indoor_running": return "indoor_run";
    default: return typeKey.endsWith("_run") || typeKey.endsWith("_running") ? "other_run" : null;
  }
}
