import { createRoutineManualRoute } from "./routeComposition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// No registered routine runtime. The separate one-shot route is not a fallback.
export const POST = createRoutineManualRoute();
