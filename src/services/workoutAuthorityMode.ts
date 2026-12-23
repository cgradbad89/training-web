// This build-time switch selects D27's standing server routes. It is
// never an authorization credential.
export const standingWorkoutWrites = () =>
  process.env.NEXT_PUBLIC_GARMIN_D27 === "true" &&
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === "malignant-metro";
