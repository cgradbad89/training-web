import { firebaseOwner, webIdentity } from "@/lib/garmin/ownerWebIdentity.server";
import { database } from "@/lib/garmin/ownerDatabase.server";
import { digest } from "@/lib/garmin/routineContracts.server";
import { ownerOrigin } from "@/lib/garmin/routineOwnerAuthority.server";
import { standingOwnerInventory } from "./ownerWorkoutInventory.server";
import { standingWorkoutWrites } from "./workoutAuthorityMode";

export const workoutWebIdentity = {
  provider: "//iam.googleapis.com/projects/969397424975/locations/global/workloadIdentityPools/vercel-training-web/providers/vercel",
  web: "r1-owner-web-data@malignant-metro.iam.gserviceaccount.com",
};

export function workoutAuthority(signal: AbortSignal) {
  if (!standingWorkoutWrites()) return;
  const uid = process.env.GARMIN_D27_OWNER_UID;
  if (!uid || !/^[\w-]{1,128}$/.test(uid)) throw Error("Workout authority unavailable");
  // Check the Vercel production identity before constructing any database adapter.
  // Google STS and IAM validate the production assertion at token exchange.
  const google = () => webIdentity(workoutWebIdentity).google;
  google();
  const db = database("(default)", digest(workoutWebIdentity), google);
  const current = () => !signal.aborted;
  return {
    uid,
    origin: ownerOrigin,
    current,
    auth: () => firebaseOwner(workoutWebIdentity),
    inventory: standingOwnerInventory(db, uid, current),
  };
}
