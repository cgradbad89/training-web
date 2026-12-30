import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { workoutAuthority } from "@/services/workoutAuthority.server";
import { standingWorkoutWrites } from "@/services/workoutAuthorityMode";
import { standingWorkoutWrite } from "@/services/workoutWriteBarrier.server";
import {
  createManualActivityFirestoreReview,
  createManualActivityReview,
} from "@/services/manualActivityReview.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { guardedWorkoutWeb } from "@/services/ownerWorkoutWeb.server";
import {
  createManualActivityFirestoreRoute,
  createManualActivityRoute,
} from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const disabledGet = createManualActivityReview();
const disabledPost = createManualActivityRoute();

// Host-selected and disabled without current guarded writer authority.
export async function GET(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  if (standingWorkoutWrites()) {
    const authority = await Promise.resolve().then(() => workoutAuthority(signal)).catch(() => undefined);
    if (!authority) return disabledGet(request);
    return createManualActivityFirestoreReview({
      authenticate: (req) => verifyHubOwner(req, authority.auth),
      origin: authority.origin,
      expectedUid: authority.uid,
      timeZone: "America/New_York",
      inventory: authority.inventory,
      firestore: authority.inventory.db,
    })(request);
  }
  const supervised = await guardedWorkoutWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledGet(request);
  }
  const inventory = supervised.registry.membership?.inventory;
  const firestore = inventory?.db ?? (await import("@/lib/firebaseAdmin")).getFirestore();
  const handler = createManualActivityFirestoreReview({
    context: supervised.registry.context,
    authenticate: supervised.registry.auth
      ? (req) => verifyHubOwner(req, supervised.registry.auth)
      : verifyHubOwner,
    origin: supervised.registry.origin,
    expectedUid: supervised.registry.context.policy.ownerUid,
    timeZone: "America/New_York",
    inventory, firestore,
  });
  return handler(request);
}

export async function POST(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  if (standingWorkoutWrites()) {
    const authority = await Promise.resolve().then(() => workoutAuthority(signal)).catch(() => undefined);
    if (!authority) return disabledPost(request);
    return (await createManualActivityFirestoreRoute({
      origin: authority.origin,
      expectedUid: authority.uid,
      timeZone: "America/New_York",
      enabled: authority.current,
      verifyOwner: (req) => verifyHubOwner(req, authority.auth),
      mediate: standingWorkoutWrite,
      inventory: authority.inventory,
      firestore: authority.inventory.db,
    }))(request);
  }
  const supervised = await guardedWorkoutWeb(signal).catch(() => undefined);
  if (!supervised || !supervised.registry.flags().GARMIN_GUARDED_WORKOUT_WRITES) {
    return disabledPost(request);
  }
  const inventory = supervised.registry.membership?.inventory;
  const firestore = inventory?.db ?? (await import("@/lib/firebaseAdmin")).getFirestore();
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
    inventory, firestore,
  });
  return handler(request);
}
