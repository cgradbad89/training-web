import type { Firestore } from "firebase-admin/firestore";
import type { Context } from "@/lib/garmin/routineContracts.server";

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
    c.policy.database === "training-garmin-private" &&
    (!origin ||
      (origin === c.trust.webOrigin && origin === new URL(origin).origin && origin.startsWith("https://")))
  );
}
