import { standingWorkoutWrites } from "./workoutAuthorityMode";
import { routineGeneration, incompleteRuns, routineEnabled } from "./routineRuns";
import type { DerivedIntent } from "./workoutDerived.server";

// Routing hint only. Server authorization is a separate, absent registration.
export const guardedWrites = () => standingWorkoutWrites() || routineEnabled() || process.env.NEXT_PUBLIC_GARMIN_GUARDED_MANUAL === "true";
export async function guardedDerived(uid: string, workoutId: string, action: DerivedIntent | "override", data: object = {}) {
  const { auth } = await import("@/lib/firebase");
  const user = auth.currentUser;
  if (incompleteRuns() || !guardedWrites() || user?.uid !== uid) throw Error("Workout update unavailable");
  const generation = routineGeneration();
  const requestId = crypto.randomUUID(),
    signal = AbortSignal.timeout(10000);
  const token = await user.getIdToken();
  async function send(expected: string | null) {
    if (generation !== routineGeneration() || incompleteRuns() || !guardedWrites() || user !== auth.currentUser)
      throw Error("Owner changed");
    const res = await fetch("/api/workouts/derived", {
      method: "POST",
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ workoutId, action, requestId, expected, data }),
    });
    if (generation !== routineGeneration() || !res.ok || user !== auth.currentUser)
      throw Error("Workout update unconfirmed");
    return res.json();
  }
  const { revision } = await send(null);
  if (!/^[a-f0-9]{64}$/.test(revision)) throw Error("Missing revision");
  const { patch } = await send(revision);
  if (
    generation !== routineGeneration() ||
    !patch ||
    Object.getPrototypeOf(patch) !== Object.prototype ||
    incompleteRuns() ||
    user !== auth.currentUser
  )
    throw Error("Missing readback");
  return patch;
}
