import { guardedWorkoutWeb } from "@/services/ownerWorkoutWeb.server";
import { derivedRoute, guardedDerivedRoute } from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const disabledPost = derivedRoute();

// Host-selected and disabled without current guarded writer authority.
export async function POST(request: Request) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  const supervised = await guardedWorkoutWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledPost(request);
  }
  const inventory = supervised.registry.membership?.inventory;
  const firestore = inventory?.db ?? (await import("@/lib/firebaseAdmin")).getFirestore();
  const handler = await guardedDerivedRoute(supervised.registry, firestore);
  return handler(request);
}
