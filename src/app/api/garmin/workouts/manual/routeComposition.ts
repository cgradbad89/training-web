import { verify, type KeyObject } from "node:crypto";
import { verifyHubOwner, type HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import { activityId } from "@/lib/garmin/providerResponses";

const path = "/api/garmin/workouts/manual";
const domain = "training-web/routine-manual-selection/v1";
const refPattern = /^[A-Za-z0-9_-]{32,96}$/;
const label = /^[A-Za-z0-9_-]{1,128}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[a-f0-9]{12}$/;
const maxBody = 144;
const maxRequestMs = 5000;
const maxSelectionMs = 30_000;

export type RoutineRouteCommand = Readonly<{
  ownerUid: string;
  accountLineage: string;
  epoch: string;
  activityId: string;
  workoutStartMs: number;
  requestId: string;
  dispatchId: string;
  executionTarget: string;
  deadline: number;
}>;
export type RoutineRouteResult = Readonly<{ status: "completed" | "pending" | "review" | "denied" }>;
type Runtime = Readonly<{
  origin: string;
  ownerUid: string;
  accountLineage: string;
  epoch: string;
  epochOpensAt: number;
  epochEndsAt: number;
  executionTarget: string;
  authorityKey: KeyObject;
  /** Read-only exact selected reference. No listing, selection inference or fallback. */
  resolveSelection: (reference: string, signal: AbortSignal) => Promise<unknown>;
  /** Reviewed routine worker only: recheck absolute deadline on each side effect,
   * return completed only with durable acceptance. No generic HTTP retry. */
  dispatch: (command: RoutineRouteCommand, signal: AbortSignal) => Promise<RoutineRouteResult>;
  owner?: (request: Request, signal: AbortSignal) => Promise<HubOwnerAuthResult>;
  now?: () => number;
}>;

function reply(status: number, outcome: string) {
  return Response.json({ status: outcome }, { status,
    headers: { "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff" } });
}
const disabled = () => reply(404, "disabled");
export function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(Error("Manual request ended"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
const safeTime = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export async function readReference(request: Request, signal: AbortSignal) {
  if (request.headers.get("content-type") !== "application/json" || request.headers.has("content-encoding")) return;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d{1,3}$/.test(length) || Number(length) > maxBody)) return;
  const reader = request.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const read = await bounded(reader.read(), signal);
      if (read.done) break;
      bytes += read.value.length;
      if (bytes > maxBody) return;
      text += decoder.decode(read.value, { stream: true });
    }
    text += decoder.decode();
    if (length !== null && Number(length) !== bytes) return;
    // Exact one-field JSON, no duplicate keys, tags, provider IDs or hidden options.
    return /^\{"selectionRef":"([A-Za-z0-9_-]{32,96})"\}$/.exec(text)?.[1];
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function select(envelope: unknown, reference: string, pinned: Omit<Runtime,"resolveSelection"|"dispatch">, at: number): RoutineRouteCommand | undefined {
  if (typeof envelope !== "string" || envelope.length > 1200 || !refPattern.test(reference)) return;
  const parts = /^([A-Za-z0-9_-]{1,1100})\.([A-Za-z0-9_-]{86})$/.exec(envelope);
  if (!parts) return;
  try {
    const bytes = Buffer.from(parts[1], "base64url");
    const signature = Buffer.from(parts[2], "base64url");
    if (bytes.toString("base64url") !== parts[1] || signature.toString("base64url") !== parts[2] ||
        !verify(null, bytes, pinned.authorityKey, signature)) return;
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || data.length !== 13 || !Buffer.from(JSON.stringify(data), "utf8").equals(bytes)) return;
    const [tag, selectionRef, ownerUid, accountLineage, epoch, selectedId, start, requestId, dispatchId,
      executionTarget, opensAt, deadline, issuedAt] = data as unknown[];
    if (tag !== domain || selectionRef !== reference || ownerUid !== pinned.ownerUid || accountLineage !== pinned.accountLineage ||
        epoch !== pinned.epoch || opensAt !== pinned.epochOpensAt || executionTarget !== pinned.executionTarget ||
        typeof requestId !== "string" || !uuid.test(requestId) || typeof dispatchId !== "string" ||
        !uuid.test(dispatchId) || requestId === dispatchId || !safeTime(start) || start < Date.UTC(2000, 0, 1) ||
        !safeTime(issuedAt) || issuedAt < pinned.epochOpensAt || start > issuedAt || issuedAt > at || !safeTime(deadline) ||
        deadline > pinned.epochEndsAt || deadline <= at || deadline - issuedAt > maxSelectionMs) return;
    return Object.freeze({ ownerUid: pinned.ownerUid, accountLineage: pinned.accountLineage, epoch: pinned.epoch,
      activityId: activityId(selectedId), workoutStartMs: start, requestId, dispatchId,
      executionTarget: pinned.executionTarget, deadline });
  } catch { return; }
}

export function createRoutineManualRoute(config?: Runtime): (request: Request) => Promise<Response> {
  if (!config) return async () => disabled();
  const pinned = Object.freeze({ ...config });
  const { origin, owner = (request: Request) => verifyHubOwner(request), now = Date.now, resolveSelection, dispatch } = pinned;
  const exactOrigin = new URL(origin);
  if (exactOrigin.origin !== origin || exactOrigin.protocol !== "https:" || !label.test(pinned.ownerUid) ||
      !label.test(pinned.accountLineage) || !label.test(pinned.epoch) || !label.test(pinned.executionTarget) ||
      !safeTime(pinned.epochOpensAt) || !safeTime(pinned.epochEndsAt) || pinned.epochEndsAt <= pinned.epochOpensAt ||
      pinned.epochEndsAt - pinned.epochOpensAt > 7 * 86_400_000 ||
      pinned.authorityKey.type !== "public" || pinned.authorityKey.asymmetricKeyType !== "ed25519") {
    throw Error("Routine manual runtime unavailable");
  }
  return async request => {
    let dispatched = false;
    try {
      const target = new URL(request.url);
      if (request.method !== "POST" || target.origin !== origin || target.pathname !== path || target.search ||
          request.headers.get("origin") !== origin ||
          (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) return reply(403, "denied");
      const start = now();
      if (!safeTime(start) || start < pinned.epochOpensAt || start >= pinned.epochEndsAt || request.signal.aborted) return disabled();
      const requestBefore = Math.min(start + maxRequestMs, pinned.epochEndsAt);
      const parsing = AbortSignal.any([request.signal, AbortSignal.timeout(requestBefore - start)]);
      if (!/^Bearer [A-Za-z0-9_.~-]{1,8192}$/.test(request.headers.get("authorization") ?? "")) return reply(401, "denied");
      const auth = await bounded(owner(request, parsing), parsing);
      parsing.throwIfAborted();
      if (!auth.ok) return reply(auth.status, auth.status === 500 ? "unavailable" : "denied");
      if (auth.uid !== pinned.ownerUid) return reply(403, "denied");
      const reference = await readReference(request, parsing);
      parsing.throwIfAborted();
      if (!reference) return reply(400, "selection-required");
      const envelope = await bounded(resolveSelection(reference, parsing), parsing);
      const at = now();
      if (!safeTime(at) || at < start || at >= requestBefore || parsing.aborted) return reply(409, "review");
      const selected = select(envelope, reference, pinned, at);
      if (!selected) return reply(409, "review");
      const beforeDispatch = now();
      if (!safeTime(beforeDispatch) || beforeDispatch < at || beforeDispatch >= Math.min(requestBefore, selected.deadline) || parsing.aborted) {
        return reply(409, "review");
      }
      const operationSignal = AbortSignal.any([request.signal, AbortSignal.timeout(selected.deadline - beforeDispatch)]);
      operationSignal.throwIfAborted();
      dispatched = true;
      const result = await bounded(dispatch(selected, operationSignal), operationSignal);
      const observed = now();
      if (operationSignal.aborted || !safeTime(observed) || observed < beforeDispatch || observed >= selected.deadline) {
        return reply(202, "pending");
      }
      switch (result?.status) {
        case "completed": return reply(200, "completed");
        case "denied": return reply(409, "review");
        case "review": return reply(409, "review");
        default: return reply(202, "pending");
      }
    } catch { return dispatched ? reply(202, "pending") : reply(503, "unavailable"); }
  };
}
