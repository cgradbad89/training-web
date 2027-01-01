import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { runningVo2ReadEnabled } from "@/lib/garmin/runningVo2Gate";
import { runningReader } from "@/lib/garmin/runningVo2Reader.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!runningVo2ReadEnabled() || !permitsServices()) return serviceDenied();
  const reply = (status: number, body: unknown = {}) => Response.json(body, {
    status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
  try {
    const source = runningReader();
    if (!source) return serviceDenied();
    const { origin, auth, uid } = source;
    if (request.method !== "GET" || request.url !== origin + "/api/garmin/running-vo2" ||
        (request.headers.has("origin") && request.headers.get("origin") !== origin) ||
        (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin"))
      return reply(403);
    const owner = await verifyHubOwner(request, auth);
    if (!owner.ok || owner.uid !== uid) return reply(403);
    request.signal.throwIfAborted();
    const { history, revision } = await source.read(owner.uid);
    request.signal.throwIfAborted();
    if (!runningVo2ReadEnabled() || history.uid !== uid) return serviceDenied();
    return reply(200, "truncated" in history
      ? { revision, events: history.events, truncated: history.truncated }
      : { revision, events: history.events });
  } catch { return reply(503); }
}
