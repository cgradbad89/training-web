import { routeOwnerRegistration } from "@/lib/garmin/routineOwnerRegistration.server";
import { resolveSupervisedWeb } from "@/lib/garmin/routineSupervisedRegistration.server";
import { workoutWriteBarrier } from "./workoutWriteBarrier.server";

export async function guardedWorkoutWeb(signal: AbortSignal) {
  const selected = routeOwnerRegistration();
  if (!selected) return resolveSupervisedWeb(signal);
  const registry = await selected(signal);
  if (!registry?.membership || !registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) return;
  return {
    registry,
    mediate: workoutWriteBarrier(registry.context,registry.membership.inventory),
  };
}
