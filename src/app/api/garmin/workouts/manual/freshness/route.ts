import { registeredRoutine, routineRoute } from "@/lib/garmin/routineRuntime.server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = routineRoute("freshness", registeredRoutine);
