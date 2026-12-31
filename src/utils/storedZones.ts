import type { HealthWorkout } from "@/types/healthWorkout";
import { validGarminZones, zoneReasons } from "./garminHrZones";
import { settledGarminIdentity } from "./garminWorkout";
import { hasValidHrAnchors } from "./hrReserve";
import { parentRouteCachesStale } from "./routeCacheFreshness";
import { zoneBreakdownMatchesHrModel } from "./zoneBreakdown";
import type { HrZoneAnchors } from "./zones";

type Evidence = { seconds: number[]; measured: number; reason: null } |
  { seconds: null; measured: null; reason: string };
const missing = (reason: string): Evidence => ({ seconds: null, measured: null, reason });

/** Effective parents only. Never use an unstamped route cache on a direct import. */
export function storedZones(run: HealthWorkout, anchors: HrZoneAnchors): Evidence {
  if (run.publicationStatus === "withdrawn") return missing("Withdrawn recording");
  if (!hasValidHrAnchors(anchors.restingHr, anchors.maxHr)) return missing("Invalid HR settings");
  if (run.sourceProvider === "garmin") {
    const z = run.garminHrZones;
    if (z === undefined) return missing("No published Garmin zones");
    if (!settledGarminIdentity(run) || !validGarminZones(z, run)) return missing("Zones do not match this recording");
    if ("reason" in z) return missing(zoneReasons[z.reason]);
    if (z.maxHr !== anchors.maxHr || z.restingHr !== anchors.restingHr) return missing("HR settings changed");
    return { seconds: z.milliseconds.map(ms => ms / 1000), measured: z.coveredMs / 1000, reason: null };
  }
  if (run.activeGeneration !== undefined || run.publicationRevision !== undefined || run.garminHrZones !== undefined)
    return missing("Unverified publication");
  const cache = run.zoneBreakdown;
  if (!cache) return missing(run.entrySource === "manual" ? "Manual entry" : "No saved route zones");
  if (!zoneBreakdownMatchesHrModel(cache, anchors)) return missing("HR settings changed");
  if (!Array.isArray(cache.hrZones) || cache.hrZones.length !== 5) return missing("Invalid saved zones");
  const zones = [...cache.hrZones].sort((a, b) => a?.zone - b?.zone);
  if (!zones.every((z, i) => z?.zone === i + 1 && Number.isFinite(z.seconds) && z.seconds >= 0))
    return missing("Invalid saved zones");
  if (parentRouteCachesStale(run)) return missing("Stale zone evidence");
  const seconds = zones.map(z => z.seconds);
  const measured = seconds.reduce((a, b) => a + b, 0);
  return measured > 0 && Number.isFinite(measured) ? { seconds, measured, reason: null } : missing("No measured zone time");
}

/** As in Annual, never elect a publication from multiple snapshots for one ID.
 * Check before filtering by date, eligibility or withdrawal. */
export function uniquePublications(rows: HealthWorkout[]) {
  const published = new Set(rows.filter(r => r.sourceProvider === "garmin" || r.activeGeneration !== undefined)
    .map(r => r.workoutId));
  const seen = new Set<string>(), conflicts = new Set<string>();
  for (const { workoutId } of rows) {
    if (!published.has(workoutId)) continue;
    if (seen.has(workoutId)) conflicts.add(workoutId);
    seen.add(workoutId);
  }
  return rows.filter(row => row.publicationStatus !== "withdrawn" && !conflicts.has(row.workoutId));
}

export function sumStoredZones(rows: HealthWorkout[], anchors: HrZoneAnchors) {
  const seconds = [0, 0, 0, 0, 0];
  let covered = 0, total = 0;
  for (const row of rows) {
    const evidence = storedZones(row, anchors);
    if (!evidence.seconds) continue;
    covered++;
    total += evidence.measured;
    evidence.seconds.forEach((n, i) => { seconds[i] += n; });
  }
  return { covered, seconds, total };
}
