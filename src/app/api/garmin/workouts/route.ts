import { serviceRoute } from "@/lib/deployment.server";
import { privateWorkerReleaseAnchorSpki } from "@/lib/garmin/privateWorkerReleaseAnchor.mjs";
import { createPinnedProductionGarminRoutes } from "./productionBridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// An immutable reviewed anchor and signed server-side one-command record are
// both required. The pinned build anchor cannot be replaced by runtime settings.
const pinned = createPinnedProductionGarminRoutes(privateWorkerReleaseAnchorSpki);
export const GET = serviceRoute(pinned.GET);
export const POST = serviceRoute(pinned.POST);
