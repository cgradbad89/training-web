import { currentDisplay } from "@/lib/garmin/runsPilotRelease.server";
import { createPilotGET } from "@/lib/garmin/runsPilotRoute.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = (request: Request) => createPilotGET(currentDisplay()?.read)(request);
