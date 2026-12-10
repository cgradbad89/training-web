import type { HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import { GarminFailure } from "./execution";
import { garminCancellationOutcomes, garminExecutionHeader, garminManualActions, garminWorkoutStates, isGarminManualRequestId, type GarminManualAction, type GarminWorkoutStatus } from "./manualWorkoutStatus";
import type { GarminOwnerOperations } from "./manualWorkoutSync";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const maxBodyBytes = 256;
const issues = new Set(["interrupted", "cooldown", "budget", "review", "connection", "storage"]);

function statusResponse(status: GarminWorkoutStatus) {
  const timestamp = (value: number | undefined) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return Response.json({
    state: garminWorkoutStates.includes(status.state) ? status.state : "failed",
    lastAttemptAt: timestamp(status.lastAttemptAt), lastSuccessAt: timestamp(status.lastSuccessAt), nextAttemptAt: timestamp(status.nextAttemptAt),
    issue: status.issue && issues.has(status.issue) ? status.issue : undefined,
  }, { headers });
}

function failure(status: number) {
  return Response.json({ error: status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" :
    status === 400 ? "Invalid request" : "Garmin synchronization is unavailable" }, { headers, status });
}

async function commandBody(request: Request) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(request.headers.get("Content-Type") ?? "") || !request.body) return;
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null && (!/^\d{1,3}$/.test(contentLength) || Number(contentLength) > maxBodyBytes)) return;
  const reader = request.body.getReader();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(2_000)]);
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", stop, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await reader.read();
      signal.throwIfAborted();
      if (item.done) break;
      if ((total += item.value.byteLength) > maxBodyBytes) return;
      chunks.push(item.value);
    }
    const object = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (object && Object.getPrototypeOf(object) === Object.prototype && Object.keys(object).length === 2 &&
        garminManualActions.includes(object.action) && isGarminManualRequestId(object.requestId)) {
      return { action: object.action as GarminManualAction, requestId: object.requestId };
    }
  } catch {
    return;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    reader.releaseLock();
  }
}

export function createGarminManualWorkoutRoute(config: {
  verifyOwner(request: Request): Promise<HubOwnerAuthResult>;
  operations(uid: string): GarminOwnerOperations | undefined;
  origin?: string;
  hostedWorker?: boolean;
}) {
  const handle = async (request: Request, method: "GET" | "POST" | "DELETE") => {
    const mutate = method !== "GET";
    try {
      const owner = await config.verifyOwner(request);
      if (!owner.ok) return failure(owner.status);
      if (new URL(request.url).search) return failure(400);
      if (method === "DELETE" && !config.hostedWorker) return failure(403);
      const operations = config.operations(owner.uid);
      if (!operations) {
        if (method === "DELETE") return Response.json({ cancellation: "unknown" }, { headers });
        if (mutate && !(await commandBody(request))) return failure(400);
        return statusResponse({ state: "disabled" });
      }
      if (operations.ownerUid !== owner.uid) return failure(403);
      const origin = request.headers.get("Origin");
      if (!config.origin || (mutate && origin !== config.origin) || (origin !== null && origin !== config.origin) ||
          request.headers.get("Sec-Fetch-Site") === "cross-site") return failure(403);
      if (!mutate) return statusResponse(await operations.status());
      const dispatchId = config.hostedWorker ? request.headers.get(garminExecutionHeader) : null;
      if (method === "DELETE") {
        if (!isGarminManualRequestId(dispatchId) || request.body) return failure(400);
        const outcome = await operations.cancel?.(dispatchId);
        return Response.json({ cancellation: outcome && garminCancellationOutcomes.includes(outcome) ? outcome : "unknown" }, { headers });
      }
      const command = await commandBody(request);
      if (!command || (config.hostedWorker &&
          (command.action === "pause" ? dispatchId !== null : !isGarminManualRequestId(dispatchId)))) return failure(400);
      const status = dispatchId === null
        ? await operations.command(command.action, command.requestId, request.signal)
        : await operations.command(command.action, command.requestId, request.signal, dispatchId);
      return statusResponse(status);
    } catch (error) {
      if (error instanceof GarminFailure && error.code === "owner") return failure(403);
      if (error instanceof GarminFailure && error.code === "input") return failure(400);
      return failure(503);
    }
  };
  return {
    GET: (request: Request) => handle(request, "GET"),
    POST: (request: Request) => handle(request, "POST"),
    DELETE: (request: Request) => handle(request, "DELETE"),
  };
}
