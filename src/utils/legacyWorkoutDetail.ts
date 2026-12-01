import type { fetchRoutePoints } from "@/services/routes";
import type { fetchHRStream } from "@/services/hrStream";
import type { getMileSplits } from "./mileSplitsCache";
import type { HealthWorkout } from "@/types/healthWorkout";
import { expectedRoutePointCount, routeReadIncomplete } from "./routeCacheFreshness";
import { observations } from "./normalizedWorkoutDetail";

type LegacyParent = Pick<HealthWorkout, "workoutId" | "entrySource" | "hasHRStream" | "routeComplete" |
  "routePointCount" | "sourceProvider" | "activeGeneration" | "publicationStatus">;

interface NativeReads {
  route: typeof fetchRoutePoints;
  hr: typeof fetchHRStream;
  miles: typeof getMileSplits;
}

/** Bind only the caller's authorized native reads. Each channel remains independently lazy.
 * Native error types, document limits and between-page retirement propagate to the caller. */
export function legacyWorkoutDetail(uid: string, parent: LegacyParent, reads: NativeReads) {
  const eligible = parent.sourceProvider !== "garmin" && parent.activeGeneration === undefined &&
    parent.publicationStatus !== "withdrawn" && parent.entrySource !== "manual";
  const id = parent.workoutId;
  return {
    async route(options?: Parameters<typeof fetchRoutePoints>[2]) {
      if (!eligible) return { status: "unavailable" } as const;
      const points = await reads.route(uid, id, options);
      if (parent.routeComplete === false || routeReadIncomplete(points.length, expectedRoutePointCount(parent))) {
        return { status: "partial", displayGeometry: points } as const;
      }
      return observations(points);
    },
    async hr() {
      if (!eligible || parent.hasHRStream !== true) return { status: "unavailable" } as const;
      return observations(await reads.hr(uid, id));
    },
    async miles() {
      if (!eligible) return { status: "unavailable" } as const;
      return observations(await reads.miles(uid, id));
    },
  };
}
