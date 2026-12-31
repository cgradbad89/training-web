import type { HealthWorkout } from "@/types/healthWorkout";

function sameBadges(a: readonly string[], b: readonly string[]) {
  return [...a].sort().join("|") === [...b].sort().join("|");
}

/** Pure comparison for one source row, including displaced and excluded holders.
 * Until the source catches up, compare against the last acknowledged write.
 * null means no write. An empty array explicitly clears obsolete badges. */
export function prBadgeChange(
  workout: Pick<HealthWorkout, "sourceProvider" | "prBadges">,
  winners: string[] | undefined,
  acknowledged: string[] | undefined,
) {
  if (workout.sourceProvider === "garmin") return { caughtUp: false, patch: null };
  const stored = workout.prBadges ?? [];
  const next = winners ?? [];
  return {
    caughtUp: acknowledged !== undefined && sameBadges(stored, acknowledged),
    patch: sameBadges(acknowledged ?? stored, next) ? null : { prBadges: next },
  };
}
