import type { User } from "firebase/auth";
import type { BackfillState, DailySyncState, SyncIssue, SyncResult } from "@/lib/garmin/scheduledSync.server";
import type { DetailIdentity, DetailProjection } from "@/types/workoutDetail";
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
  backfill?: Pick<BackfillState, "throughDate" | "nextDate"> & {
    waiting?: number;
    catchUpFrom?: string | null;
  };
  /** A daily gap can exist without any owner-armed backfill. */
  catchUpFrom?: string;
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

type SettledDetail = { laps: QualifiedRun["laps"]; projection: DetailProjection };
type SettledStart = { projection: { geometry: { status: "available"; values: { lat: number; lng: number }[] }
  | { status: "unavailable" } } };

export function garminSettledProjection(user: User, workout: DetailIdentity, signal: AbortSignal): Promise<SettledDetail>;
export function garminSettledProjection(user: User, workout: DetailIdentity, signal: AbortSignal, startOnly: true): Promise<SettledStart>;
export async function garminSettledProjection(user: User, workout: DetailIdentity, signal: AbortSignal,
  startOnly = false): Promise<SettledDetail | SettledStart> {
  const token = await user.getIdToken();
  signal.throwIfAborted();
  const response = await fetch("/api/garmin/workouts/settled-detail?id=" + encodeURIComponent(workout.workoutId) + (startOnly ? "&start=1" : ""), {
    signal, credentials: "omit", cache: "no-store", redirect: "error",
    headers: { authorization: "Bearer " + token },
  });
  if (!response.ok || response.status !== 200) throw Error("Garmin workout detail unavailable");
  const detail = await response.json();
  signal.throwIfAborted();
  if (detail.status !== undefined || detail.projection?.status !== undefined)
    throw Error("Unexpected Garmin workout detail");
  if (detail.activeGeneration !== workout.activeGeneration || detail.publicationRevision !== workout.publicationRevision)
    throw Error("Garmin workout changed");
  return detail;
}

export async function garminSettledDetail(user: User, workout: QualifiedRun, signal: AbortSignal) {
  const { laps, projection } = await garminSettledProjection(user, workout, signal);
  return { ...workout, laps, projection };
}
