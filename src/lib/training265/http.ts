import { parseBearerToken, type HubOwnerAuthResult } from "@/lib/hubOwnerAuth";
import {
  PairingError, claimSecretPattern, installationIdPattern, pairingCodePattern, type Training265Pairing,
} from "./pairing";
import { MAX_SUMMARY_BYTES, readTraining265Summary, unavailableSummary, type Training265Reader } from "./summary";

import type { RATE_BUCKETS } from "./privateSchema";
type RateBucket = typeof RATE_BUCKETS[number];

export type Training265Endpoint = "summary" | "pairing" | "claim" | "installations";
export type { RateBucket };
export const rateLimits: Record<RateBucket, [count: number, intervalMs: number]> = {
  summary: [120, 60_000],
  pairing: [12, 60_000],
  claim: [90, 60_000],
  installations: [60, 60_000],
  approval: [6, 15 * 60_000],
  device: [12, 5 * 60_000],
  "summary-work": [120, 60_000],
  "owner-work": [60, 60_000],
  "pairing-work": [12, 60_000],
  "claim-work": [90, 60_000],
};
export type RateLimiter = (bucket: RateBucket, key?: string) => number | undefined | Promise<number | undefined>;

export function syntheticRateLimiter(clock: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { count: number; until: number }>();
  return (bucket, key = "") => {
    const now = clock();
    for (const [name, window] of windows) {
      if (window.until <= now) windows.delete(name);
    }
    const name = `${bucket}:${key}`;
    const [limit, duration] = rateLimits[bucket];
    const window = windows.get(name) ?? { count: 0, until: now + duration };
    if (window.count >= limit) return Math.ceil((window.until - now) / 1000);
    if (!windows.has(name) && windows.size >= 128) return 60;
    window.count += 1;
    windows.set(name, window);
  };
}

export interface Training265Dependencies {
  pairing: Training265Pairing;
  reader: Training265Reader;
  verifyOwner(request: Request): Promise<HubOwnerAuthResult>;
  ownerOrigin: string;
  crossOriginOwner?: boolean;
  rateLimit: RateLimiter;
  clock?: () => number;
  summaryTimeoutMs?: number;
  requestSource?: (request: Request) => string | undefined;
  isAvailable?: () => Promise<boolean>;
  observe?: (event: { endpoint: Training265Endpoint; status: number; durationMs: number; deadline: boolean; bytes: number | null }) => void;
}

const allowedMethods: Record<Training265Endpoint, string[]> = {
  summary: ["GET"], pairing: ["POST"], claim: ["POST"], installations: ["GET", "POST"],
};

function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return Response.json(body, {
    status, headers: { "Cache-Control": "private, no-store", Vary: "Authorization", ...headers },
  });
}

const pairingStatuses: Record<PairingError["code"], number> = {
  invalid_code: 404, expired_code: 410, already_approved: 409,
  invalid_claim: 401, expired_attempt: 410, pending_approval: 202,
  replacement_conflict: 409, installation_not_found: 404, capacity: 429,
};

function limited(seconds: number): Response {
  return json({ error: "rate_limited" }, 429, { "Retry-After": String(Math.max(1, Math.min(900, seconds))) });
}

async function checkRate(deps: Training265Dependencies, bucket: RateBucket, key?: string): Promise<Response | undefined> {
  const retry = await deps.rateLimit(bucket, key);
  return retry === undefined ? undefined : limited(retry);
}

const maxBodyBytes = 2048;
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      !request.body) return null;
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength !== null && (!/^\d{1,4}$/.test(declaredLength) || Number(declaredLength) > maxBodyBytes)) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(2_000)]);
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

function hasOnlyKeys(body: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(body).every((key) => allowed.includes(key));
}

function allowedOwnerOrigin(request: Request, ownerOrigin: string, crossOriginOwner = false): boolean {
  const source = request.headers.get("Sec-Fetch-Site");
  return request.headers.get("Origin") === ownerOrigin &&
    (crossOriginOwner || source === null || source === "same-origin");
}

async function handleOwner(request: Request, deps: Training265Dependencies, signal: AbortSignal): Promise<Response> {
  const mutation = request.method === "POST";
  if ((mutation || deps.crossOriginOwner) && !allowedOwnerOrigin(request, deps.ownerOrigin, deps.crossOriginOwner)) {
    return json({ error: "forbidden" }, 403);
  }

  const token = parseBearerToken(request.headers.get("Authorization"));
  if (!token || token.startsWith("tw265_") || token.length > 8192) return json({ error: "unauthorized" }, 401);
  const owner = await deps.verifyOwner(request);
  signal.throwIfAborted();
  if (!owner.ok) {
    if (owner.status === 500) return json({ error: "unavailable" }, 503);
    return json({ error: owner.status === 403 ? "forbidden" : "unauthorized" }, owner.status);
  }
  const ownerLimit = deps.requestSource ? await checkRate(deps, "owner-work") : undefined;
  signal.throwIfAborted();
  if (ownerLimit) return ownerLimit;
  if (!mutation) return json(await deps.pairing.list(owner.uid));

  const body = await readJson(request);
  signal.throwIfAborted();
  if (body?.action === "approve") {
    const limitedResponse = await checkRate(deps, "approval", owner.uid);
    signal.throwIfAborted();
    if (limitedResponse) return limitedResponse;
    const { code, replaceInstallationId } = body;
    if (!hasOnlyKeys(body, ["action", "code", "replaceInstallationId"]) ||
        typeof code !== "string" || !pairingCodePattern.test(code) ||
        (replaceInstallationId !== undefined &&
          (typeof replaceInstallationId !== "string" || !installationIdPattern.test(replaceInstallationId)))) {
      return json({ error: "invalid_code" }, 400);
    }
    return json(await deps.pairing.approve(owner.uid, code, replaceInstallationId));
  }
  if (body?.action === "revoke" && hasOnlyKeys(body, ["action", "installationId"]) &&
      typeof body.installationId === "string" && installationIdPattern.test(body.installationId)) {
    return json(await deps.pairing.revoke(owner.uid, body.installationId));
  }
  return json({ error: "invalid_request" }, 400);
}

async function handleSummary(
  request: Request, deps: Training265Dependencies, now: Date, signal: AbortSignal,
): Promise<Response> {
  const bearer = parseBearerToken(request.headers.get("Authorization"));
  const authorized = await deps.pairing.authorize(bearer);
  signal.throwIfAborted();
  if (!authorized) return json({ error: "unauthorized" }, 401);
  if (new URL(request.url).search) return json({ error: "invalid_request" }, 400);
  const limitedResponse = await checkRate(deps, "device", authorized.installationId);
  signal.throwIfAborted();
  if (limitedResponse) return limitedResponse;
  const workLimit = deps.requestSource ? await checkRate(deps, "summary-work") : undefined;
  signal.throwIfAborted();
  if (workLimit) return workLimit;
  const summary = await readTraining265Summary(deps.reader, authorized.uid, now, signal);
  signal.throwIfAborted();

  // A credential revoked or rotated during a read cannot receive its result.
  if (!await deps.pairing.authorize(bearer)) return json({ error: "unauthorized" }, 401);
  signal.throwIfAborted();
  if (Date.parse(summary.expiresAt) <= (deps.clock ?? Date.now)()) return unavailable("summary", now);
  const serialized = JSON.stringify(summary);
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_SUMMARY_BYTES) return unavailable("summary", now);
  return new Response(serialized, {
    headers: {
      "Content-Type": "application/json", "Content-Length": String(bytes),
      "Cache-Control": "private, no-store", Vary: "Authorization",
    },
  });
}

function unavailable(endpoint: Training265Endpoint, now: Date): Response {
  return endpoint === "summary" ? json(unavailableSummary(now), 503) : json({ error: "unavailable" }, 503);
}

async function dispatch(
  endpoint: Training265Endpoint, request: Request, deps: Training265Dependencies, now: Date, signal: AbortSignal,
): Promise<Response> {
  const source = deps.requestSource?.(request);
  if (deps.requestSource && !source) return unavailable(endpoint, now);
  if (deps.isAvailable && !await deps.isAvailable()) return unavailable(endpoint, now);
  signal.throwIfAborted();

  const limitedResponse = await checkRate(deps, endpoint, source);
  signal.throwIfAborted();
  if (limitedResponse) return limitedResponse;
  if (endpoint === "summary") return handleSummary(request, deps, now, signal);
  if (new URL(request.url).search) return json({ error: "invalid_request" }, 400);
  if (endpoint === "installations") return handleOwner(request, deps, signal);

  const body = await readJson(request);
  signal.throwIfAborted();
  if (endpoint === "pairing" && body && Object.keys(body).length === 0) {
    const workLimit = deps.requestSource ? await checkRate(deps, "pairing-work") : undefined;
    signal.throwIfAborted();
    return workLimit ?? json(await deps.pairing.createAttempt(), 201);
  }
  if (endpoint === "claim" && body && hasOnlyKeys(body, ["attemptId", "claimSecret"]) &&
      typeof body.attemptId === "string" && installationIdPattern.test(body.attemptId) &&
      typeof body.claimSecret === "string" && claimSecretPattern.test(body.claimSecret)) {
    const workLimit = deps.requestSource ? await checkRate(deps, "claim-work") : undefined;
    signal.throwIfAborted();
    return workLimit ?? json(await deps.pairing.claim(body.attemptId, body.claimSecret));
  }
  return json({ error: "invalid_request" }, 400);
}

export async function handleTraining265(
  endpoint: Training265Endpoint, request: Request, deps?: Training265Dependencies, hostedUnavailable = false,
): Promise<Response> {
  const methods = allowedMethods[endpoint];
  if (!methods.includes(request.method)) {
    return json({ error: "method_not_allowed" }, 405, { Allow: methods.join(", ") });
  }
  const now = new Date((deps?.clock ?? Date.now)());
  if (!deps) return endpoint === "summary" || hostedUnavailable
    ? unavailable(endpoint, now)
    : json({ error: "not_found" }, 404);

  const started = performance.now();
  const deadline = AbortSignal.timeout(endpoint === "summary" ? (deps.summaryTimeoutMs ?? 11_000) : 8_000);
  const signal = AbortSignal.any([deadline, request.signal]);
  let onAbort: (() => void) | undefined;
  let response: Response;
  try {
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    signal.throwIfAborted();
    response = await Promise.race([dispatch(endpoint, request, deps, now, signal), aborted]);
  } catch (error) {
    if (error instanceof PairingError) {
      response = error.code === "capacity" ? limited(60) : json({ error: error.code }, pairingStatuses[error.code]);
    } else {
      response = unavailable(endpoint, now);
    }
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }

  deps.observe?.({
    endpoint, status: response.status, durationMs: Math.round(performance.now() - started),
    deadline: deadline.aborted, bytes: endpoint === "summary" && response.ok
      ? Number(response.headers.get("Content-Length")) : null,
  });
  return response;
}
