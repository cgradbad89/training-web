import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { webIdentity } from "@/lib/garmin/ownerWebIdentity.server";
import { detailObjects, parseStoredDetail } from "@/lib/garmin/d27Detail.server";
import { projectComplete } from "@/utils/normalizedWorkoutDetail";
import { workoutAuthority, workoutWebIdentity } from "@/services/workoutAuthority.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const reply = (value: unknown, status: number) => Response.json(value, {
    status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const authority = workoutAuthority(signal);
    if (!authority) return reply({}, 404);
    const { origin, uid, inventory } = authority;
    const id = new URL(request.url).searchParams.get("id");
    if (!id || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
      request.url !== origin + "/api/garmin/workouts/settled-detail?id=" + id ||
      (request.headers.has("origin") && request.headers.get("origin") !== origin) ||
      (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) return reply({}, 403);
    const owner = await verifyHubOwner(request, authority.auth);
    if (!owner.ok || owner.uid !== uid) return reply({}, 403);
    const user = inventory.db.doc("users/" + uid);
    const refs = [user.collection("healthWorkouts").doc(id), user.collection("ownerWorkoutControl").doc("d27-pub-" + id)];
    const [parent, receipt] = await inventory.db.getAll(...refs);
    const record = receipt.data();
    if (record?.outcome !== "published" || parent.get("publicationStatus") !== "published" ||
      parent.get("sourceProvider") !== "garmin" || parent.get("activeGeneration") !== record.object.sha256 ||
      parent.get("publicationRevision") !== record.summary.publicationRevision) return reply({}, 404);
    const objects = detailObjects(webIdentity(workoutWebIdentity).google);
    const { detail } = parseStoredDetail(await objects.read(record.claim, record.object, signal), { id: record.id, startMs: record.startMs });
    const [fresh, exactReceipt] = await inventory.db.getAll(...refs);
    if (!fresh.updateTime?.isEqual(parent.updateTime!) || !exactReceipt.updateTime?.isEqual(receipt.updateTime!))
      return reply({}, 409);
    return reply({
      activeGeneration: record.object.sha256, publicationRevision: record.summary.publicationRevision,
      projection: projectComplete(detail, []),
      laps: detail.laps.map(({ lapIndex, distanceM, timerSeconds, elapsedSeconds, avgHeartRate }) => ({
        lapIndex, distanceM, timerSeconds, elapsedSeconds, avgHeartRate,
      })),
    }, 200);
  } catch { return reply({}, 503); }
}
