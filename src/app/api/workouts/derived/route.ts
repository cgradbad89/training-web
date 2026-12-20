import { resolveSupervisedWeb } from "@/lib/garmin/routineSupervisedRegistration.server";
import { derivedRoute, guardedDerivedRoute } from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const disabledPost = derivedRoute();

// Fail-closed: activates ONLY when the signed supervised registration and open
// admission switch in training-garmin-r1-supervised-b verify in production.
export async function POST(request: Request) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  const supervised = await resolveSupervisedWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledPost(request);
  }
  const { getFirestore } = await import("@/lib/firebaseAdmin");
  const handler = await guardedDerivedRoute(supervised.registry, getFirestore());
  return handler(request);
}
