import { createManualActivityReview } from "@/services/manualActivityReview.server";
import { createManualActivityRoute } from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// No credential, build flag or legacy pilot setting can supply a registration.
export const GET=createManualActivityReview();
export const POST=createManualActivityRoute();
