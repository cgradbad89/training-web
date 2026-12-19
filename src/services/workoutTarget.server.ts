import type { Firestore } from "firebase-admin/firestore";
import { supervisedTarget, type Context } from "@/lib/garmin/routineContracts.server";

export const ALLOWED_WORKOUT_TARGET_DATABASES = Object.freeze([
  "training-garmin-private",
  supervisedTarget.database,
] as const);

export function isAllowedWorkoutTargetDatabase(database: string): boolean {
  return (
    database === "training-garmin-private" ||
    database === supervisedTarget.database
  );
}

// Only an explicitly pinned, current R1 release may address the default project.
// Emulator fixtures never grant access to a production project.
export function workoutTarget(db: Firestore, c?: Context, origin?: string) {
  if (db.databaseId !== "(default)" || !("projectId" in db)) return false;
  if (!c?.trust)
    return (
      db.projectId === "demo-garmin-retirement" && (!origin || /^https:\/\/[a-z0-9.-]+\.invalid$/.test(origin))
    );
  return (
    db.projectId === "malignant-metro" &&
    c.enabled() &&
    Object.isFrozen(c.trust) &&
    c.policy.deploymentHash === c.trust.releaseHash &&
    isAllowedWorkoutTargetDatabase(c.policy.database) &&
    (!origin ||
      (origin === c.trust.webOrigin && origin === new URL(origin).origin && origin.startsWith("https://")))
  );
}
