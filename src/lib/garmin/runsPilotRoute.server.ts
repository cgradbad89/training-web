import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { pilotPath, pilotRow } from "./runsPilot";
import type { createRunsPilot } from "../../../tools/garmin-private-worker/runsPilot.mts";

const headers = { "cache-control": "private, no-store, max-age=0", vary: "Authorization", "x-content-type-options": "nosniff" };
const closed = () => Response.json(null, { status: 404, headers });

/** Only the read capability belongs in app composition. No worker credentials. */
export function createPilotGET(read?: ReturnType<typeof createRunsPilot>["read"], authenticate = verifyHubOwner) {
  return async (request: Request) => {
    try {
      if (!read || request.method !== "GET" || request.body || request.url !== new URL(request.url).origin + pilotPath) return closed();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
      const owner = await authenticate(request);
      if (!owner.ok || signal.aborted) return closed();
      const row = pilotRow(await read(owner.uid, signal));
      return row && !signal.aborted ? Response.json(row, { headers }) : closed();
    } catch { return closed(); }
  };
}
