import { serviceRoute } from "@/lib/deployment.server";
import { createQualifiedWorkoutSummaryGET } from "@/lib/garmin/qualifiedWorkoutSummaryRoute.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A build without independently approved owner-display composition remains closed.
export const GET = serviceRoute(createQualifiedWorkoutSummaryGET());
