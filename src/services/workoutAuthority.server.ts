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

let standingIdentity: ReturnType<typeof webIdentity> | undefined;

function standingGoogle() {
  // A Firestore transaction uses several authenticated RPCs. Pool the Google
  // credential exchange just as we pool gRPC channels. Start a fresh exchange
  // when the verified Vercel assertion can no longer authorize it.
  if (!standingIdentity?.assertionIsCurrent()) standingIdentity = webIdentity(workoutWebIdentity);
  return standingIdentity.google;
}

export function workoutAuthority(signal: AbortSignal) {
  if (!standingWorkoutWrites()) return;
  const uid = process.env.GARMIN_D27_OWNER_UID;
  if (!uid || !/^[\w-]{1,128}$/.test(uid)) throw Error("Workout authority unavailable");
  // Check the Vercel production identity before constructing any database adapter.
  // Google STS and IAM validate the production assertion at token exchange.
  standingGoogle();
  const db = database("(default)", digest(workoutWebIdentity), standingGoogle);
  const current = () => !signal.aborted;
  return {
    uid,
    origin: ownerOrigin,
    current,
    auth: () => firebaseOwner(workoutWebIdentity, standingGoogle),
    inventory: standingOwnerInventory(db, uid, current),
  };
}
