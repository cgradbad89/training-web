import type { KeyObject } from "node:crypto";
import { verifyHubOwner, type HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { createPrivateHealthKitEvidenceVerifier, type NativeEvidenceBinding } from "@/lib/garmin/privateHealthKitEvidence.server";
import { createPrivateHealthKitLink, type PrivateHealthKitLinkStore } from "@/lib/garmin/privateHealthKitLink.server";
import { createPrivateHealthKitLinkSession } from "@/lib/garmin/privateHealthKitLinkSession.server";
import type { PrivateLinkEvidence } from "@/lib/garmin/privateHealthKitLinkPersistence.server";

const path = "/api/garmin/healthkit-link";
const maxBodyBytes = 384;
const command = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const reviewHash = /^[a-f0-9]{64}$/;
type OwnerVerifier = (request: Request) => Promise<HubOwnerAuthResult>;
type StoreFactory = (input: Readonly<{
  uid: string;
  verifyNative: PrivateLinkEvidence["verifyNative"];
  deadline: number;
  signal: AbortSignal;
}>) => PrivateHealthKitLinkStore;
type Runtime = Readonly<{
  origin: string;
  binding: NativeEvidenceBinding;
  signedNativeEvidence: string;
  authorityKey: KeyObject;
  rollbackCommand: string;
  deadline: number;
  key: Uint8Array;
  store: StoreFactory;
  owner?: OwnerVerifier;
  now?: () => number;
}>;

function reply(status: number, body: object) {
  return Response.json(body, { status, headers: {
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
  } });
}
const closed = () => reply(404, { status: "disabled" });

function openUntil(signal: AbortSignal, now: () => number, deadline: number) {
  const at = now();
  return !signal.aborted && Number.isSafeInteger(at) && at > 0 && at < deadline;
}
function bounded<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(Error("Request ended"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function readInput(request: Request, signal: AbortSignal) {
  if (request.headers.get("content-type") !== "application/json" ||
      request.headers.has("content-encoding")) return;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^[0-9]{1,3}$/.test(length) || Number(length) > maxBodyBytes)) return;
  const reader = request.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0;
  let json = "";
  try {
    for (;;) {
      const chunk = await bounded(reader.read(), signal);
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBodyBytes) return;
      json += decoder.decode(chunk.value, { stream: true });
    }
    json += decoder.decode();
    if (length !== null && Number(length) !== size) return;
    let data: Record<string, unknown>;
    try { data = JSON.parse(json) as Record<string, unknown>; } catch { return; }
    // Canonical JSON eliminates duplicate-field smuggling; the caller uses JSON.stringify.
    if (!data || typeof data !== "object" || Array.isArray(data) || JSON.stringify(data) !== json) return;
    const keys = Object.keys(data).sort().join(",");
    if (data.action === "preview" && keys === "action") return { action: "preview" } as const;
    if (data.confirmed !== true) return;
    if (data.action === "link" && keys === "action,confirmed,review" &&
        typeof data.review === "string" && reviewHash.test(data.review)) return { action: "link", review: data.review } as const;
    if (data.action === "undo" && keys === "action,confirmed,expectedRevision" && typeof data.expectedRevision === "number" &&
        Number.isSafeInteger(data.expectedRevision) && data.expectedRevision > 0) {
      return { action: "undo", expectedRevision: data.expectedRevision } as const;
    }
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function createPrivateHealthKitLinkRoute(config?: Runtime): (request: Request) => Promise<Response> {
  if (!config) return async () => closed();
  const { origin, deadline, rollbackCommand, signedNativeEvidence, store, owner = verifyHubOwner, now = Date.now } = config;
  const binding = Object.freeze({ ...config.binding });
  const key = Buffer.from(config.key);
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== "https:" || !command.test(binding.command) ||
      !command.test(rollbackCommand) || rollbackCommand === binding.command ||
      !Number.isSafeInteger(deadline) || deadline <= 0 || key.byteLength < 32) throw Error("Link runtime unavailable");
  const verify = createPrivateHealthKitEvidenceVerifier({ authorityKey: config.authorityKey, now });

  return async request => {
    try {
      const requestUrl = new URL(request.url);
      if (request.method !== "POST" || requestUrl.origin !== origin || requestUrl.pathname !== path ||
          requestUrl.search || request.headers.get("origin") !== origin ||
          (request.headers.has("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
        return reply(403, { status: "denied" });
      }
      const at = now();
      if (!openUntil(request.signal, () => at, deadline)) return closed();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.min(5000, deadline - at))]);
      if (!/^Bearer [A-Za-z0-9_.~-]{1,8192}$/.test(request.headers.get("authorization") ?? "")) {
        return reply(401, { status: "denied" });
      }
      const auth = await bounded(owner(request), signal);
      if (!auth.ok) return reply(auth.status, { status: auth.status === 500 ? "unavailable" : "denied" });
      if (auth.uid !== binding.uid) return reply(403, { status: "denied" });
      const input = await readInput(request, signal);
      if (!input) return reply(400, { status: "invalid" });
      if (!openUntil(signal, now, deadline)) return closed();
      let effectiveDeadline = deadline;
      if (input.action !== "undo") {
        if (!verify(signedNativeEvidence, binding)) return closed();
        // Trusted canonical bytes have already been authenticated and validated.
        const expires = JSON.parse(Buffer.from(signedNativeEvidence.split(".")[0], "base64url").toString("utf8"))[11] as number;
        effectiveDeadline = Math.min(expires, deadline);
      }

      const persistence = store({ uid: auth.uid, deadline: effectiveDeadline, signal,
        verifyNative: (value, uid, id) => uid === binding.uid && id === binding.healthKitId &&
          value === signedNativeEvidence ? verify(value, binding) : undefined });
      const linker = createPrivateHealthKitLink({ key, owner: async () => ({ uid: auth.uid,
        email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true }), store: {
        transact: (uid, run) => persistence.transact(uid, tx => {
          if (!openUntil(signal, now, effectiveDeadline)) throw Error("Link runtime unavailable");
          return run({
            direct: (...args) => tx.direct(...args),
            native: id => tx.native(id),
            head: id => tx.head(id),
            healthKitId: claim => tx.healthKitId(claim),
            journal: operation => tx.journal(operation),
            write: (...args) => {
              if (!openUntil(signal, now, effectiveDeadline)) throw Error("Link runtime unavailable");
              tx.write(...args);
            },
            account: () => {
            const scope = tx.account();
            return scope?.uid === binding.uid && scope.accountKey === binding.accountKey &&
              scope.namespace === binding.namespace && scope.category === "workouts" ? scope : undefined;
          } });
        }),
      } });
      const session = createPrivateHealthKitLinkSession(binding, linker);

      if (input.action === "preview") {
        const result = await bounded(session.preview(), signal);
        if (!openUntil(signal, now, effectiveDeadline)) return closed();
        if (result.status !== "review") return reply(result.status === "conflict" ? 409 : 404, { status: result.status });
        const summary = ({ startMs, endMs, distanceM }: typeof result.healthKit) => ({ startMs, endMs, distanceM });
        return reply(200, { status: "review", review: result.review, healthKit: summary(result.healthKit), garmin: summary(result.garmin) });
      }

      // Undo deliberately uses the exact original journal command, not browser
      // selection or fresh native evidence; it can repair an already-linked result.
      const result = await bounded(input.action === "undo" ? linker.undo({ operation: rollbackCommand,
        linkOperation: binding.command, expectedRevision: input.expectedRevision, confirmed: true }) :
        session.link({ operation: binding.command, review: input.review, confirmed: true }), signal);
      if (!openUntil(signal, now, effectiveDeadline)) return reply(503, { status: "unavailable" });
      if (result.status === "linked" || result.status === "undone" || result.status === "replayed") {
        return reply(200, { status: result.status, revision: result.revision });
      }
      return reply(result.status === "conflict" || result.status === "stale" ? 409 :
        result.status === "denied" ? 403 : 503, { status: result.status });
    } catch { return reply(503, { status: "unavailable" }); }
  };
}
