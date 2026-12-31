import { serviceRoute } from "@/lib/deployment.server";
import { registeredRoutine, routineRoute } from "@/lib/garmin/routineRuntime.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = serviceRoute(routineRoute("discover", registeredRoutine));
