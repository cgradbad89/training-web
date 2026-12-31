import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { readBounded } from "@/lib/garmin/ownerCloud.server";
import { webIdentity } from "@/lib/garmin/ownerWebIdentity.server";
import { exact, requireR1 } from "@/lib/garmin/routineContracts.server";
import { workoutAuthority, workoutWebIdentity } from "@/services/workoutAuthority.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 130;

export async function POST(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const reply = (value: unknown, status: number) => Response.json(value, {
    status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(125_000)]);
    const authority = workoutAuthority(signal);
    if (!authority) return reply({}, 404);
    const { origin } = authority;
    const headers = request.headers;
    if (request.url !== origin + "/api/garmin/workouts/sync" || headers.get("origin") !== origin ||
      headers.get("content-type") !== "application/json" || headers.has("content-encoding") ||
      (headers.has("sec-fetch-site") && headers.get("sec-fetch-site") !== "same-origin"))
      return reply({}, 403);
    const owner = await verifyHubOwner(request, authority.auth);
    if (!owner.ok || owner.uid !== authority.uid) return reply({}, 403);
    const input = JSON.parse(await readBounded(request.body, signal, 128));
    exact(input, "action");
    if (!["status", "manual", "pause", "resume", "one_time", "reconcile_first"].includes(input.action))
      return reply({}, 400);
    const audience = process.env.GARMIN_D27_WORKER_URL;
    const subject = process.env.GARMIN_D27_WEB_SUBJECT;
    requireR1(audience && subject && /^\d{10,30}$/.test(subject));
    const google = webIdentity({ ...workoutWebIdentity, callers: {
      web: { subject, email: "r1-owner-web-invoker@malignant-metro.iam.gserviceaccount.com" },
    } }).google;
    const credential = await google.id(audience, signal);
    const response = await fetch(audience + "/d27/owner", {
      method: "POST", signal, redirect: "error", credentials: "omit", cache: "no-store",
      headers: { "content-type": "application/json", authorization: "Bearer " + credential },
      body: JSON.stringify(input),
    });
    if (!response.ok) return reply({}, 503);
    return reply(JSON.parse(await readBounded(response.body, signal, 65_536)), 200);
  } catch { return reply({}, 503); }
}
