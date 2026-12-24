import type { User } from "firebase/auth";
import type { DailySyncState, SyncIssue, SyncResult } from "@/lib/garmin/scheduledSync.server";
import type { QualifiedRun } from "@/utils/effectiveRunHistory";

export type SyncStatus = {
  paused: boolean;
  hourly: boolean;
  firstArmed: boolean;
  firstSettled: boolean;
  firstStarted: boolean;
  running: boolean;
  last: SyncResult | null;
  result?: SyncResult;
  issues: SyncIssue[];
  /** Absent from workers that do not pull daily health. */
  health?: Pick<DailySyncState, "last" | "newestStored" | "monthPulls">;
  estimatedCost: number;
  budgetMonth: string;
  budgetWarning: boolean;
  budgetStopped: boolean;
};
export type SyncAction = "status" | "manual" | "pause" | "resume" | "one_time" | "reconcile_first";

export async function garminSyncStatus(user: User, action: SyncAction, signal: AbortSignal): Promise<SyncStatus> {
  const token = await user.getIdToken();
  const res = await fetch("/api/garmin/workouts/sync", {
    signal, method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
  if (!res.ok) throw Error("Garmin Sync unavailable");
  return res.json();
}

export async function garminSettledDetail(user: User, workout: QualifiedRun, signal: AbortSignal) {
  const token = await user.getIdToken();
  const response = await fetch("/api/garmin/workouts/settled-detail?id=" + encodeURIComponent(workout.workoutId), {
    signal, credentials: "omit", cache: "no-store", redirect: "error",
    headers: { authorization: "Bearer " + token },
  });
  if (!response.ok) throw Error("Garmin workout detail unavailable");
  const detail = await response.json();
  if (detail.activeGeneration !== workout.activeGeneration || detail.publicationRevision !== workout.publicationRevision)
    throw Error("Garmin workout changed");
  return { ...workout, laps: detail.laps, projection: detail.projection } as QualifiedRun;
}
