import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { reviewActiveMiles } from "@/lib/garmin/garminActiveMileReview.server";
import { garminSplitHrEnabled } from "@/utils/garminSplitHrGate";
import { activeMileMinimum } from "@/utils/garminActiveMile";
import type { NormalizedDetail } from "@/types/workoutDetail";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { webIdentity } from "@/lib/garmin/ownerWebIdentity.server";
import { detailObjects, parseStoredDetail } from "@/lib/garmin/d27Detail.server";
import { coverageIssue, DETAIL_CLOCK_TOLERANCE_MS, projectComplete } from "@/utils/normalizedWorkoutDetail";
import { workoutAuthority, workoutWebIdentity } from "@/services/workoutAuthority.server";

// Consumers draw one continuous line. Never join disconnected measurements
// across a missing fix, duplicate time or a pause longer than the D27 leg limit.
function continuousPositions({ records }: NormalizedDetail) {
  let last: number | undefined;
  let missing = false;
  for (const { latDeg, tMs } of records) {
    if (latDeg === undefined) {
      missing = last !== undefined;
      continue;
    }
    if (missing || (last !== undefined && (tMs <= last || tMs - last > 30_000))) return false;
    last = tMs;
  }
  return true;
}

// Retained generations can contain individually well-formed laps whose
// clocks disagree as a group. Suppress just that list, without rewriting bytes.
function sessionLaps({ laps, sessions }: NormalizedDetail) {
  const session = sessions[0];
  const end = session.startMs + Math.round(session.elapsedSeconds * 1000);
  let previousEnd = session.startMs;
  for (const lap of laps) {
    const lapEnd = lap.startMs + Math.round(lap.elapsedSeconds * 1000);
    if (lap.startMs < previousEnd - DETAIL_CLOCK_TOLERANCE_MS || lapEnd > end + DETAIL_CLOCK_TOLERANCE_MS ||
        (lap.derivedEndMs !== undefined && lap.derivedEndMs !== lapEnd)) return [];
    previousEnd = Math.max(previousEnd, lapEnd);
  }
  return laps;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const reply = (value: unknown, status: number) => Response.json(value, {
    status, headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    const authority = workoutAuthority(signal);
    if (!authority) return reply({}, 404);
    const { origin, uid, inventory } = authority;
    const id = new URL(request.url).searchParams.get("id");
    const startOnly = request.url.endsWith("&start=1");
    if (!id || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
      request.url !== origin + "/api/garmin/workouts/settled-detail?id=" + id + (startOnly ? "&start=1" : "") ||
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
    const stored = parseStoredDetail(await objects.read(record.claim, record.object, signal), { id: record.id, startMs: record.startMs });
    const { detail } = stored;
    const [fresh, exactReceipt] = await inventory.db.getAll(...refs);
    if (!fresh.updateTime?.isEqual(parent.updateTime!) || !exactReceipt.updateTime?.isEqual(receipt.updateTime!))
      return reply({}, 409);
    const summary = parent.get("d27Summary");
    // Bind every channel (including start-only reads) to the same owner
    // document, receipt and recording. A v2 treadmill and v3 run can share a kind.
    if (![record.summary, summary].every(row => row?.workoutId === id &&
        row.startMs === record.startMs && row.activeGeneration === record.object.sha256 &&
        row.timerSeconds === detail.sessions[0].timerSeconds && row.elapsedSeconds === detail.sessions[0].elapsedSeconds &&
        row.publicationRevision === record.summary.publicationRevision &&
        row.schema === ("v" in stored ? 3 : undefined) &&
        row.kind === ("compact" in stored ? undefined : stored.kind))) return reply({}, 409);
    if (!("compact" in stored) && !("v" in stored) && stored.kind !== "treadmill_run" &&
        coverageIssue(detail.records, detail.coverage, detail.records.length, true)) return reply({}, 409);
    const projection = projectComplete(detail, []);
    // v1 compact files already prove an outdoor route. For v3, both coordinate channels
    // require matching evidence on the immutable detail, receipt and current parent.
    const verified = "compact" in stored || ("route" in stored && stored.route === "verified" &&
      [record.summary, summary].every(row => row?.schema === 3 && row.kind === stored.kind && row.route === "verified"));
    if (!verified || projection.distanceBreaks.length || !continuousPositions(detail)) {
      projection.geometry = { status: "unavailable" };
      projection.altitudeRoute = { status: "unavailable" };
    }
    // Clustering needs one coordinate, never the full route or HR stream.
    if (startOnly) {
      const first = projection.geometry.status === "available" ? projection.geometry.values[0] : undefined;
      return reply({
        activeGeneration: record.object.sha256, publicationRevision: record.summary.publicationRevision,
        projection: { geometry: first ? { status: "available", values: [{ lat: first.lat, lng: first.lng }] }
          : { status: "unavailable" } },
      }, 200);
    }
    // Only the full, identity-checked read can expose original session values.
    // Keep the coordinate-only response and immutable publication unchanged.
    const session = detail.sessions[0];
    if (session.sport === "running") {
      if (session.maxHeartRate !== undefined) projection.maxHeartRate = session.maxHeartRate;
      if (garminSplitHrEnabled()) {
        // Only the approved v2 policy. Never retry a held mile with a
        // different method, recover withheld geometry or read another object.
        const corrected = "distanceSource" in stored && stored.distanceSource === "corrected";
        projection.splitHeartRate = reviewActiveMiles(summary, record.summary, detail, projection, corrected, activeMileMinimum);
      }
      const { avgPowerW, maxPowerW, stepLengthM, groundContactMs, verticalOscillationCm, verticalRatioPct } = session;
      projection.runningDynamics = { avgPowerW, maxPowerW, stepLengthM, groundContactMs, verticalOscillationCm, verticalRatioPct };
    }
    return reply({
      activeGeneration: record.object.sha256, publicationRevision: record.summary.publicationRevision,
      projection,
      laps: sessionLaps(detail).map(({ lapIndex, distanceM, timerSeconds, elapsedSeconds, avgHeartRate }) => ({
        lapIndex, distanceM, timerSeconds, elapsedSeconds, avgHeartRate,
      })),
    }, 200);
  } catch { return reply({}, 503); }
}
