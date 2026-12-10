import { createGarminManualWorkoutRoute } from "@/lib/garmin/manualWorkoutRoute";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";

// This application has no approved hosted Garmin runtime composition.
export const { GET, POST } = createGarminManualWorkoutRoute({ verifyOwner: verifyHubOwner, operations: () => undefined });
