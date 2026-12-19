import { privateWorkerReleaseAnchorSpki } from "@/lib/garmin/privateWorkerReleaseAnchor.mjs";
import { createPinnedProductionGarminRoutes } from "./productionBridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// An immutable reviewed anchor and signed server-side one-command record are
// both required. The pinned build anchor cannot be replaced by runtime settings.
export const { GET, POST } = createPinnedProductionGarminRoutes(privateWorkerReleaseAnchorSpki);
