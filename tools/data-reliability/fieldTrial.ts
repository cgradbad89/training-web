import { isDeepStrictEqual } from "node:util";
import { digest } from "@/lib/garmin/routineContracts.server";
import { garminParentWorkout } from "@/utils/garminWorkout";
import { validGarminZones, type GarminHrZones } from "@/utils/garminHrZones";
import { forkTrial, type Recording } from "./pointFixtures.ts";

export type Snapshot = Pick<Recording, "parent" | "context" | "receipt">;
type Action = "apply" | "verify" | "reverse";
type Journal = {
  operation: string;
  preimage: { field: "d27HrZones"; present: false };
  postimage: GarminHrZones;
  appliedVersion: number;
  reversedVersion?: number;
};
type Cell = { snapshot: Snapshot; journal?: Journal };
export type TrialResult = "denied" | "conflict" | "expired" | "interrupted" | "ready" | "applied" |
  "already-applied" | "verified" | "reversed" | "already-reversed" | "verified-reversal";

export function displays(snapshot: Snapshot, zones: GarminHrZones) {
  const data = snapshot.parent.data;
  const workout = garminParentWorkout(data.workoutId, { ...data,
    startDate: new Date(data.startDate), endDate: new Date(data.endDate), d27HrZones: zones });
  return validGarminZones(zones, workout) && isDeepStrictEqual(workout.garminHrZones, zones);
}

/** A single missing field on a private copy of exactly one reviewed snapshot.
 * The reference preimage and the expected journal are independent of the cell.
 * Never refresh a conflicting precondition from the attempted operation. */
export function fieldTrial(preview: Snapshot, value: GarminHrZones, issued: number, expires: number,
  completed: number, grant: AbortSignal, stillSelected: () => boolean) {
  if (Object.hasOwn(preview.parent.data, "d27HrZones") || preview.context.edited ||
      preview.context.withdrawn || preview.parent.data.publicationStatus !== "published" ||
      "reason" in value || value.coveredMs !== preview.parent.data.durationSeconds * 1000 ||
      !displays(preview, value)) throw Error("Ineligible trial");
  const before = structuredClone(preview);
  const field = "d27HrZones";
  const operation = digest([issued, expires, before, field, value]);
  const applied = structuredClone(before);
  applied.parent.data.d27HrZones = structuredClone(value);
  applied.parent.version++;
  const journal: Journal = { operation, preimage: { field, present: false },
    postimage: structuredClone(value), appliedVersion: applied.parent.version };
  const reversed = structuredClone(before);
  reversed.parent.version += 2;
  const after: Cell = { snapshot: applied, journal };
  const undone: Cell = { snapshot: reversed, journal: { ...journal, reversedVersion: reversed.parent.version } };
  const cell = forkTrial<Cell>({ snapshot: before });
  let previous = completed;
  let expired = false;
  function inWindow() {
    const now = Date.now();
    expired ||= !Number.isSafeInteger(now) || now < previous || now >= expires;
    previous = now;
    return !expired;
  }

  let revoked = false;
  function revokedSelection() {
    try { revoked ||= !stillSelected(); } catch { revoked = true; }
    return revoked;
  }

  function run(mode: "synthetic-only", action: Action, signal: AbortSignal): TrialResult {
    if (mode !== "synthetic-only" || !["apply", "verify", "reverse"].includes(action)) return "denied";
    if (!inWindow()) return "expired";
    if (!(signal instanceof AbortSignal) || signal.aborted || grant.aborted) return "interrupted";
    if (revokedSelection()) return "conflict";

    const current = cell.current;
    const original = isDeepStrictEqual(current, { snapshot: before });
    const changed = isDeepStrictEqual(current, after);
    const restored = isDeepStrictEqual(current, undone);
    if (!original && !changed && !restored) return "conflict";
    if (action === "verify") {
      if (changed) return displays(current.snapshot, journal.postimage) ? "verified" : "conflict";
      return restored ? "verified-reversal" : "ready";
    }
    if (action === "apply" && changed) return "already-applied";
    if (action === "reverse" && restored) return "already-reversed";
    if (action === "apply" ? !original : !changed) return "conflict";

    // No await between the last comparison and atomic replacement of this
    // isolated snapshot + journal. Only the target field and model version move.
    const next = structuredClone(action === "apply" ? after : undone);
    if (!inWindow()) return "expired";
    if (signal.aborted || grant.aborted) return "interrupted";
    if (revokedSelection()) return "conflict";
    if (!isDeepStrictEqual(cell.current, action === "apply" ? { snapshot: before } : after)) return "conflict";
    cell.current = next;
    return action === "apply" ? "applied" : "reversed";
  }

  return Object.freeze({ field, run });
}
