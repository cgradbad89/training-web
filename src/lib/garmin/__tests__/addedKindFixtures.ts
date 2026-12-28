import type { AddedWire, GarminWire, RunKindWire } from "@/utils/garminWorkout";
import type { RunWire } from "@/utils/effectiveRunHistory";
import type { GarminAddedKind } from "../activityKinds";

// Invented values only. No live treadmill, strength or Pilates file exists yet.
export const addedKinds = ["treadmill_run", "strength", "pilates"] as const satisfies readonly GarminAddedKind[];
export const typeKeys = { treadmill_run: "treadmill_running", strength: "strength_training", pilates: "pilates" } as const;
export const kindStart = Date.parse("2027-01-04T17:00:00Z");
const hour = 3_600_000;

const id = (n: number) => `230b44e4-1fbc-4785-9603-85ae0df3b50${n}`;
const base = (n: number) => ({
  workoutId: id(n), activeGeneration: String(n).repeat(64), publicationRevision: 1,
  startMs: kindStart + n * 2 * hour, importedMs: kindStart + n * 2 * hour + hour, timerSeconds: 1800, elapsedSeconds: 1860,
});
export const outdoorWire: RunWire = { ...base(1), distanceMeters: 4828.032, avgHeartRate: 141 };
export const addedWires = {
  treadmill_run: { ...base(2), kind: "treadmill_run", distanceMeters: 4828.032, avgHeartRate: 138, cadenceSPM: 170 },
  strength: { ...base(3), kind: "strength", avgHeartRate: 112 },
  hiit: { ...base(6), kind: "hiit", avgHeartRate: 155 },
  cycling: { ...base(7), kind: "cycling", avgHeartRate: 130 },
  pilates: { ...base(4), kind: "pilates", avgHeartRate: 98 },
} satisfies Record<GarminAddedKind, AddedWire>;

export const virtualWire: RunKindWire = {
  ...base(5), schema: 3, kind: "virtual_run", route: "none", structured: true,
  sourceDate: "2027-01-05", sourceTime: "12:00:00", sourceTimeZone: "Asia/Tokyo",
  distanceMeters: 4828.032, distanceSource: "corrected",
};

/** The parent document `publishGarmin` stores for a summary. */
export function storedParent(wire: GarminWire) {
  const kind = "kind" in wire ? wire.kind : undefined;
  const labels = kind === "treadmill_run" || kind === "virtual_run" || kind === "indoor_run" ? ["treadmill_running", "Treadmill Run", true]
    : kind === "strength" ? ["traditional_strength_training", "Workout", false]
    : kind === "hiit" ? ["high_intensity_interval_training", "HIIT", false]
    : kind === "cycling" ? ["cycling", "Cycling", false]
    : kind === "pilates" ? ["pilates", "Pilates", false] : ["running", "Run", true];
  return {
    workoutId: wire.workoutId, source: "garmin", sourceProvider: "garmin", sourceName: "Garmin",
    publicationStatus: "published", activeGeneration: wire.activeGeneration, publicationRevision: 1,
    startDate: new Date(wire.startMs), endDate: new Date(wire.startMs + wire.elapsedSeconds * 1000),
    syncedAt: new Date(wire.importedMs), activityType: labels[0], displayType: labels[1], isRunLike: labels[2],
    hasRoute: "schema" in wire && wire.route === "verified", durationSeconds: wire.timerSeconds,
    ...(wire.distanceMeters === undefined ? {}
      : { distanceMeters: wire.distanceMeters, distanceMiles: wire.distanceMeters / 1609.344 }),
    ...(kind && wire.avgHeartRate !== undefined ? { avgHeartRate: wire.avgHeartRate } : {}),
    d27Summary: wire,
  } as Record<string, unknown>;
}
