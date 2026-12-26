import type { Firestore } from "@google-cloud/firestore";
import { readHubWorkout } from "@/lib/hubTrainingWeek";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { APP_DATA_WORKOUTS_LIMIT } from "@/utils/workoutHistoryLimit";
import type { Training265Reader } from "./summary";

export const TW265_PLAN_LIMIT = 32;
export const TW265_RACE_LIMIT = 64;
const overrideBatchSize = 200;

import {registeredMileage,includeMileage,type MileageScope} from "@/lib/garmin/routineMileage.server";
export function firestoreTraining265Reader(db: Firestore,mileage:MileageScope|undefined=registeredMileage): Training265Reader {
  return {
    async readPlans(uid, signal) {
      signal.throwIfAborted();
      // Preserve the browser's document order and legacy isActive resolution.
      const snapshot = await db.collection("users").doc(uid).collection("plans")
        .select("name", "planType", "startDate", "createdAt", "status", "isActive", "weeks")
        .limit(TW265_PLAN_LIMIT + 1).get();
      signal.throwIfAborted();
      if (snapshot.size > TW265_PLAN_LIMIT) throw new RangeError("Training 265 plan capacity");
      return snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() }));
    },
    async readMatchingInputs(uid, signal) {
      signal.throwIfAborted();
      const user = db.collection("users").doc(uid);
      const direct=await mileage?.(uid,0,Number.MAX_SAFE_INTEGER,signal);
      const result=await db.runTransaction(async (tx) => {
        const snapshot = await tx.get(user.collection("healthWorkouts")
          .orderBy("startDate", "desc").limit(direct?3201:APP_DATA_WORKOUTS_LIMIT)
          .select("workoutId", "startDate", ...(direct ? ["endDate"] : []), "isRunLike", "distanceMiles", "distanceMeters",
            "durationSeconds", "displayType", "activityType", "avgPaceSecPerMile",
            "sourceProvider", "activeGeneration", "publicationRevision", "publicationStatus", "d27Summary"));
        signal.throwIfAborted();
        // Limit before filtering, just as AppData does. Use the existing provider
        // guard even for non-running records, but only fetch overrides for runs.
        if(direct&&snapshot.docs.length>3200)throw Error("Incomplete history");
        const native = snapshot.docs.flatMap((doc) => {
          const data = doc.data();
          if (data.publicationStatus === "withdrawn") return [];
          const workout = readHubWorkout(doc.id, data);
          return workout.isRunLike ? [workout] : [];
        });
        const workouts=direct?includeMileage(native,direct.rows,6400):native;
        const ids = [...new Set(workouts.map((row) => row.workoutId))];
        if (ids.some((id) => !id || id.includes("/"))) throw new TypeError("Invalid matcher workout ID");
        const overrides: Record<string, WorkoutOverride> = Object.create(null);
        const collection = user.collection("workoutOverrides");
        for (let start = 0; start < ids.length; start += overrideBatchSize) {
          signal.throwIfAborted();
          const refs = ids.slice(start, start + overrideBatchSize).map((id) => collection.doc(id));
          const rows = await tx.getAll(...refs, {
            fieldMask: ["isExcluded", "distanceMilesOverride", "durationSecondsOverride", "runTypeOverride"],
          });
          for (const row of rows) {
            if (row.exists) overrides[row.id] = row.data() as WorkoutOverride;
          }
        }
        signal.throwIfAborted();
        return { workouts, overrides };
      }, { readOnly: true });
      await direct?.verify();
      return result;
    },
    async readRaces(uid, signal) {
      signal.throwIfAborted();
      const snapshot = await db.collection("users").doc(uid).collection("halfMarathonRaces")
        .where("isActive", "==", true).select("name", "raceDate", "raceDistance", "customDistanceMiles", "isActive")
        .limit(TW265_RACE_LIMIT + 1).get();
      signal.throwIfAborted();
      if (snapshot.size > TW265_RACE_LIMIT) throw new RangeError("Training 265 race capacity");
      return snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() }));
    },
  };
}
