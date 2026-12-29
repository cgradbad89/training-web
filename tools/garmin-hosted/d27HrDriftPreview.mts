import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseStoredDetail, workoutSummary } from "../../src/lib/garmin/d27Detail.server";
import { deriveGarminHrDrift } from "../../src/lib/garmin/d27HrDrift.server";
import { syncLimits } from "../../src/lib/garmin/scheduledSync.server";
import { garminParentWorkout, type GarminWire } from "../../src/utils/garminWorkout";

/** Pure planning step only. A separately authorized caller must verify owner,
 * inventory, claim and receipt, then supply the exact retained generation.
 * No storage client, provider fallback, write path or CLI. */
export function previewRetainedDrift(parent: Record<string, unknown>, receipt: {
  id: string; summary: GarminWire; object: { bytes: number; sha256: string };
}, raw: string | undefined) {
  if (!raw) return { status: "missing" } as const;
  const { summary, object, id } = receipt;
  const { startMs, workoutId, publicationRevision, importedMs } = summary;
  if (object.sha256 !== summary.activeGeneration || object.bytes > syncLimits.bytesPerAcquisition ||
      Buffer.byteLength(raw) !== object.bytes ||
      createHash("sha256").update(raw).digest("hex") !== object.sha256 ||
      !isDeepStrictEqual(parent.d27Summary, summary)) return { status: "conflict" } as const;
  try {
    const stored = parseStoredDetail(raw, { id, startMs });
    if (!isDeepStrictEqual(workoutSummary(stored, workoutId, object.sha256, publicationRevision, importedMs, true), summary))
      return { status: "conflict" } as const;
    const workout = garminParentWorkout(workoutId, parent);
    const drift = deriveGarminHrDrift(workout, stored.detail);
    if (!drift || "reason" in drift) return { status: "unavailable", reason: drift?.reason } as const;
    if (parent.d27HrDrift !== undefined) {
      return { status: isDeepStrictEqual(workout.garminHrDrift, drift) ? "unchanged" : "conflict" } as const;
    }
    // Only propose a patch that the current parent reader would accept.
    const patch = { d27HrDrift: drift };
    if (!garminParentWorkout(workoutId, { ...parent, ...patch }).garminHrDrift) return { status: "conflict" } as const;
    return { status: "eligible", patch } as const;
  } catch {
    // A replaced parent, unknown codec or invalid retained recording is a hold.
    return { status: "conflict" } as const;
  }
}
