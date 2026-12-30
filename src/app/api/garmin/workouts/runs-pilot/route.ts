import { serviceRoute } from "@/lib/deployment.server";
import { currentDisplay } from "@/lib/garmin/runsPilotRelease.server";
import { createPilotGET } from "@/lib/garmin/runsPilotRoute.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = serviceRoute((request: Request) => createPilotGET(currentDisplay()?.read)(request));
