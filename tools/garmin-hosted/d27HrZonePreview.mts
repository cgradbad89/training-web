import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { d27Prefix, matchesPublication, parseStoredDetail, workoutSummary, type StoredDetail } from "../../src/lib/garmin/d27Detail.server";
import { deriveGarminZones } from "../../src/lib/garmin/d27HrZones.server";
import { syncLimits } from "../../src/lib/garmin/scheduledSync.server";
import { garminParentWorkout, type GarminWire } from "../../src/utils/garminWorkout";
import type { UserSettings } from "../../src/types/userSettings";
import type { WorkoutOverride } from "../../src/types/workoutOverride";
import type { Basis } from "../../src/services/workoutDerived.server";
import { calculateCache } from "../../src/services/workoutDerivedCalculations.server";
import { zoneBreakdownMatchesHrModel, type ZoneBreakdownCache } from "../../src/utils/zoneBreakdown";
import { resolveMaxHr, resolveRestingHr } from "../../src/utils/trainingLoad";
import { validZoneAnchors } from "../../src/utils/garminHrZones";

type Receipt = {
  id: string; claim: string; startMs: number; fingerprint: string;
  summary: GarminWire; object: StoredDetail; outcome: string;
};

function edited(o: WorkoutOverride | null) {
  return o?.isExcluded || o?.distanceMilesOverride != null || o?.durationSecondsOverride != null || o?.runTypeOverride != null;
}

/** One preselected, unique, owner-verified publication. No IO or apply mode.
 * Caller must independently bind the inventory, claim, generation, settings
 * and override snapshots. Absence of settings must be confirmed explicitly. */
export function previewGarminZones(parent: Record<string, unknown>, receipt: Receipt, raw: string | undefined,
  settings: UserSettings | null, override: WorkoutOverride | null) {
  const conflict = { status: "conflict" } as const;
  if (settings === undefined || override === undefined) return conflict;
  if (edited(override)) return { status: "excluded" } as const;
  try {
    const { summary, object, id, claim, startMs } = receipt;
    const { workoutId, activeGeneration, publicationRevision, importedMs } = summary;
    if (receipt.outcome !== "published" || !/^[1-9]\d{0,18}$/.test(id) || !/^[a-f0-9]{64}$/.test(claim) ||
        object.key !== d27Prefix + claim + ".json" || !/^[1-9]\d{0,29}$/.test(object.generation) ||
        !matchesPublication(receipt, receipt.fingerprint) || !isDeepStrictEqual(parent.d27Summary, summary) ||
        startMs !== summary.startMs || object.sha256 !== activeGeneration || !Number.isSafeInteger(object.bytes) ||
        object.bytes <= 0 || object.bytes > syncLimits.bytesPerAcquisition) return conflict;
    const workout = garminParentWorkout(workoutId, parent);
    if (!workout.isRunLike || ("distanceSource" in summary && summary.distanceSource === "corrected")) return { status: "excluded" } as const;
    if (raw === undefined) return { status: "missing" } as const;
    if (Buffer.byteLength(raw) !== object.bytes || createHash("sha256").update(raw).digest("hex") !== activeGeneration)
      return conflict;
    const stored = parseStoredDetail(raw, { id, startMs });
    if (!isDeepStrictEqual(workoutSummary(stored, workoutId, activeGeneration, publicationRevision, importedMs, true), summary))
      return conflict;
    const zones = deriveGarminZones(workout, stored.detail, settings ?? undefined);
    if (!zones) return conflict;
    if (Object.hasOwn(parent, "d27HrZones"))
      return isDeepStrictEqual(workout.garminHrZones, zones) ? { status: "unchanged" } as const : conflict;
    if ("reason" in zones) return { status: "unavailable", reason: zones.reason } as const;
    const patch = { d27HrZones: zones };
    if (!garminParentWorkout(workoutId, { ...parent, ...patch }).garminHrZones) return conflict;
    return { status: "eligible", patch, bytes: Buffer.byteLength(JSON.stringify(patch)) } as const;
  } catch {
    return conflict;
  }
}

/** Native route review only. No HR-stream substitution, point-count stamping,
 * replacement of stale settings or cross-source repair. Reuse the server gate. */
export function previewNativeZones(basis: Basis, override: WorkoutOverride | null) {
  const { row, settings, points } = basis;
  if (override === undefined || settings === undefined || !basis.revision || !basis.settingsRevision || !basis.routeRevision)
    return "conflict";
  if (edited(override) || basis.basisOverride || row.entrySource || row.sourceProvider || row.publicationStatus ||
      row.publicationRevision || row.activeGeneration || row.sourceName === "Garmin" || !row.isRunLike ||
      typeof row.workoutId !== "string" || row.routeComplete !== true || row.routePointCount !== points.length ||
      !row.hasRoute || points.length < 2) return "excluded";
  const anchors = { maxHr: resolveMaxHr(settings), restingHr: resolveRestingHr(settings) };
  if (!validZoneAnchors(anchors)) return "conflict";
  if (Object.hasOwn(row, "zoneBreakdown")) {
    const cached = row.zoneBreakdown as ZoneBreakdownCache;
    if (!zoneBreakdownMatchesHrModel(cached, anchors)) return "review-settings";
  }
  try {
    const cache = calculateCache(basis, row.workoutId, "detail").zoneBreakdown as ZoneBreakdownCache;
    if (!cache.hrZones.length) return "unavailable";
    if (row.zoneBreakdown) {
      const saved = row.zoneBreakdown as ZoneBreakdownCache;
      return isDeepStrictEqual(saved.hrZones, cache.hrZones) ? "unchanged" : "conflict";
    }
    return "review-route";
  } catch {
    return "unavailable";
  }
}
