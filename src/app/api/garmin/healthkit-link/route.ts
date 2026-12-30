import { serviceRoute } from "@/lib/deployment.server";
import { createPrivateHealthKitLinkRoute } from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Deliberately lacks an approved registered server runtime. No environment flag,
// browser data, credential or Cloud service can enable this build.
export const POST = serviceRoute(createPrivateHealthKitLinkRoute());
