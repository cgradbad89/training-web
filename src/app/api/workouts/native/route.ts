import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { workoutAuthority } from "@/services/workoutAuthority.server";
import { standingWorkoutWrites } from "@/services/workoutAuthorityMode";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { parseProviderJson, providerObject } from "@/lib/garmin/providerResponses";
import { exact, requireR1 } from "@/lib/garmin/routineContracts.server";
import { ownerOrigin } from "@/lib/garmin/routineOwnerAuthority.server";
import { ownerRegistration } from "@/lib/garmin/routineOwnerRegistration.server";
import { productionInventoryMatches } from "@/services/ownerWorkoutInventory.server";
import { whileGuardedClientOpen } from "@/services/guardedClientDeadline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// MEA only. No default Admin credentials, legacy writer or browser fallback.
// Every ambiguous response means lookup of the identical persisted operation.
export async function POST(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const reply = (status: number, data: unknown = { kind:"unknown" }) =>
    Response.json(data,{ status, headers: { "cache-control":"private, no-store" } });
  try {
    const signal = AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
    const resolve = ownerRegistration();
    const standing = standingWorkoutWrites() ? workoutAuthority(signal) : undefined;
    const r = !standingWorkoutWrites() && resolve
      ? await whileGuardedClientOpen(signal,() => resolve(signal)) : undefined;
    const inventory = standing?.inventory ?? r?.membership?.inventory;
    const auth = standing?.auth ?? r?.auth;
    if (!inventory || !auth || (!standing && !r?.context.trust)) return reply(404);
    const current = standing?.current ?? (() => !signal.aborted && !!r?.current() && r.context.enabled() &&
      r.flags().GARMIN_GUARDED_WORKOUT_WRITES === true &&
      productionInventoryMatches(inventory,r.context.policy.deploymentHash));
    const h = request.headers;
    if (!current() || request.method !== "POST" || request.url !== ownerOrigin + "/api/workouts/native" ||
      h.has("origin") || h.has("sec-fetch-site") || h.has("content-encoding") ||
      h.get("content-type") !== "application/json" || !/^Bearer [\w.~-]{1,8192}$/.test(h.get("authorization") ?? ""))
      return reply(403);
    const verified = await whileGuardedClientOpen(signal,() => verifyHubOwner(request,auth));
    if (!verified.ok || verified.uid !== inventory.session.ownerID) return reply(403);
    const reader = request.body?.getReader();
    requireR1(reader);
    const chunks: Uint8Array[] = [];
    let n = 0;
    try {
      for (;;) {
        const chunk = await whileGuardedClientOpen(signal,() => reader.read());
        if (chunk.done) break;
        n += chunk.value.byteLength;
        requireR1(n <= 192 * 1024);
        chunks.push(chunk.value);
      }
    } finally { void reader.cancel().catch(() => {}); }
    const body = providerObject(parseProviderJson(new TextDecoder("utf8",{fatal:true}).decode(Buffer.concat(chunks))));
    const input = { ...body };
    exact(input,"action operation");
    const action = input.action;
    requireR1((action === "lookup" || action === "submit") && current());
    const native = inventory.native(TRAINING_WEB_OWNER_EMAIL,async () => {
      requireR1(current());
      return { ...inventory.session, email:TRAINING_WEB_OWNER_EMAIL, emailVerified:true };
    },current);
    const operation = { ...providerObject(input.operation) };
    const result = await whileGuardedClientOpen(signal,() => native[action](null,operation));
    requireR1(current());
    return reply(result.kind === "unknown" ? 409 : 200,result);
  } catch { return reply(409); }
}
