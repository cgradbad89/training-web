import {
  createManualActivityFirestoreReview,
  createManualActivityReview,
} from "@/services/manualActivityReview.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { resolveSupervisedWeb } from "@/lib/garmin/routineSupervisedRegistration.server";
import {
  createManualActivityFirestoreRoute,
  createManualActivityRoute,
} from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const disabledGet = createManualActivityReview();
const disabledPost = createManualActivityRoute();

// Fail-closed: activates ONLY when the signed supervised registration and open
// admission switch in training-garmin-r1-supervised-b verify in production.
export async function GET(request: Request) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  const supervised = await resolveSupervisedWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledGet(request);
  }
  const { getFirestore } = await import("@/lib/firebaseAdmin");
  const handler = createManualActivityFirestoreReview({
    context: supervised.registry.context,
    authenticate: supervised.registry.auth
      ? (req) => verifyHubOwner(req, supervised.registry.auth)
      : verifyHubOwner,
    origin: supervised.registry.origin,
    expectedUid: supervised.registry.context.policy.ownerUid,
    timeZone: "America/New_York",
    firestore: getFirestore(),
  });
  return handler(request);
}

export async function POST(request: Request) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  const supervised = await resolveSupervisedWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledPost(request);
  }
  const { getFirestore } = await import("@/lib/firebaseAdmin");
  const enabled = () =>
    supervised.registry.context.enabled() &&
    supervised.registry.current() &&
    supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES;
  const handler = await createManualActivityFirestoreRoute({
    origin: supervised.registry.origin,
    expectedUid: supervised.registry.context.policy.ownerUid,
    timeZone: "America/New_York",
    enabled,
    context: supervised.registry.context,
    verifyOwner: supervised.registry.auth
      ? (req) => verifyHubOwner(req, supervised.registry.auth)
      : verifyHubOwner,
    mediate: supervised.mediate,
    firestore: getFirestore(),
  });
  return handler(request);
}
