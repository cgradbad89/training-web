import { productionInventoryMatches, standingInventoryMatches } from "./ownerWorkoutInventory.server";
import { ownerOrigin } from "@/lib/garmin/routineOwnerAuthority.server";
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
export function workoutTarget(db: Firestore, c?: Context, origin?: string, inventory?: import("./ownerWorkoutInventory.server").OwnerInventory) {
  if (db.databaseId !== "(default)" || !("projectId" in db)) return false;
  if (inventory && standingInventoryMatches(inventory)) return !c && inventory.db === db &&
    (db.projectId === "malignant-metro" ? !origin || origin === ownerOrigin :
      process.env.D19_EMULATOR === "isolated" && db.projectId === process.env.D18_PROJECT &&
      (!origin || origin === "https://app.invalid"));
  if (inventory && c?.trust) return db.projectId === "malignant-metro" && inventory.db === db &&
    c.enabled() && Object.isFrozen(c.trust) && c.policy.database === "training-garmin-private" &&
    c.trust.releaseHash === c.policy.deploymentHash && productionInventoryMatches(inventory,c.trust.releaseHash) &&
    inventory.session.ownerID === c.policy.ownerUid && inventory.session.epoch === c.policy.epoch &&
    (!origin || origin === c.trust.webOrigin);
  if (inventory) return !c?.trust && c?.policy.database === "r1-fixture" &&
    c.enabled() && inventory.db === db && inventory.session.ownerID === c.policy.ownerUid &&
    inventory.session.epoch === c.policy.epoch && typeof db.projectId === "string" && /^demo-[a-z0-9-]+$/.test(db.projectId) &&
    (!origin || origin === "https://app.invalid");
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
