import { createPilotGET } from "@/lib/garmin/runsPilotRoute.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// No production binding or feature switch. Synthetic tests inject the exact reader.
export const GET = createPilotGET();
