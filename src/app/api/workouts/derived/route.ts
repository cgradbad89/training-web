import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { workoutAuthority } from "@/services/workoutAuthority.server";
import { standingWorkoutWrites } from "@/services/workoutAuthorityMode";
import { guardedWorkoutWeb } from "@/services/ownerWorkoutWeb.server";
import { derivedRoute, guardedDerivedRoute, standingDerivedRoute } from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const disabledPost = derivedRoute();

// Host-selected and disabled without current guarded writer authority.
export async function POST(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  if (standingWorkoutWrites()) {
    try {
      const authority = workoutAuthority(signal);
      return authority ? (await standingDerivedRoute(authority))(request) : disabledPost(request);
    } catch { return disabledPost(request); }
  }
  const supervised = await guardedWorkoutWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledPost(request);
  }
  const inventory = supervised.registry.membership?.inventory;
  const firestore = inventory?.db ?? (await import("@/lib/firebaseAdmin")).getFirestore();
  const handler = await guardedDerivedRoute(supervised.registry, firestore);
  return handler(request);
}
