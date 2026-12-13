/**
 * Node-only Training Web owner boundary and R9 fixture transport.
 * The published route has no worker ports. This module deliberately does not
 * implement production federation, live acquisition, or a live enable switch.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { GarminFailure } from "@/lib/garmin/execution";
import { createGarminManualWorkoutRoute } from "@/lib/garmin/manualWorkoutRoute";
import {
  garminExecutionHeader, garminWorkoutStates, isGarminManualRequestId, type GarminWorkoutStatus,
} from "@/lib/garmin/manualWorkoutStatus";
import { verifyHubOwner } from "@/lib/hubOwnerAuth";

const workerService = "training-web-garmin-private";
const workerPath = "/api/garmin/workouts";
const uidPattern = /^[A-Za-z0-9_-]{1,128}$/;
const projectPattern = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const numericProject = /^[0-9]{6,20}$/;
const regionPattern = /^us-[a-z]+[0-9]+$/;
const opaqueToken = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const proofPattern = /^[A-Za-z0-9_-]{43}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const emptyDigest = createHash("sha256").digest("hex");
const responseLimitBytes = 1024;
const allowedIssues = new Set<GarminWorkoutStatus["issue"]>([
  "interrupted", "cooldown", "budget", "review", "connection", "storage",
]);

type FixturePin = Readonly<{
  synthetic: true;
  browserOrigin: string;
  projectId: string;
  projectNumber: string;
  region: string;
  invokerPrincipal: string;
  requestId: string;
  dispatchId: string;
  ownerProofSha256: string;
}>;

type FixtureConnection = Readonly<{
  pin: FixturePin;
  fetchWorker: typeof fetch;
  issueGoogleIdToken(args: { audience: string; principal: string; signal: AbortSignal }): Promise<string>;
  readIndependentProof(): string;
  /** Local test seam only; cannot lengthen either time budget. */
  makeTimeout?: (ms: number) => AbortSignal;
}>;

type OwnerRouteConfig = Readonly<{
  verifyOwner?: typeof verifyHubOwner;
  readPinnedOwnerUid(): string | undefined;
  fixture?: FixtureConnection;
}>;

function strictHttpsOrigin(origin: string) {
  const url = new URL(origin);
  return url.protocol === "https:" && url.origin === origin && !url.port &&
    !url.username && !url.password && /^[a-z0-9.-]+$/.test(url.hostname);
}

function awaitWithin<T>(signal: AbortSignal, run: () => Promise<T>) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return run();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function permitProof(proof: string, expectedSha256: string) {
  if (typeof proof !== "string" || !proofPattern.test(proof)) return false;
  const bytes = Buffer.from(proof, "base64url");
  try {
    return bytes.length === 32 && bytes.toString("base64url") === proof &&
      timingSafeEqual(createHash("sha256").update(bytes).digest(), Buffer.from(expectedSha256, "hex"));
  } finally {
    bytes.fill(0);
  }
}

async function readStatus(reply: Response, signal: AbortSignal): Promise<GarminWorkoutStatus> {
  const length = reply.headers.get("Content-Length");
  if (reply.status !== 200 || !reply.body ||
      !/^application\/json(?:\s*;[^\r\n]*)?$/i.test(reply.headers.get("Content-Type") ?? "") ||
      (length !== null && (!/^\d{1,4}$/.test(length) || Number(length) > responseLimitBytes))) {
    void reply.body?.cancel().catch(() => undefined);
    throw new GarminFailure("unavailable");
  }
  const reader = reply.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await awaitWithin(signal, () => reader.read());
      if (part.done) break;
      size += part.value.byteLength;
      if (size > responseLimitBytes) throw new GarminFailure("unavailable");
      chunks.push(part.value);
    }
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!result || typeof result !== "object" || Object.getPrototypeOf(result) !== Object.prototype) {
      throw new GarminFailure("unavailable");
    }
    const { state, issue, lastAttemptAt, lastSuccessAt, nextAttemptAt } = result as GarminWorkoutStatus;
    if (!garminWorkoutStates.includes(state)) throw new GarminFailure("unavailable");
    const time = (value: unknown) =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
    return {
      state,
      issue: allowedIssues.has(issue) ? issue : undefined,
      lastAttemptAt: time(lastAttemptAt),
      lastSuccessAt: time(lastSuccessAt),
      nextAttemptAt: time(nextAttemptAt),
    };
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function createFixtureTransport(connection: FixtureConnection) {
  // This seam is for local synthetic tests, never live or hosted admission.
  if (typeof window !== "undefined" || process.env.NODE_ENV !== "test") throw new GarminFailure("policy");
  const pin = Object.freeze({ ...connection.pin });
  const identitySuffix = "@" + pin.projectId + ".iam.gserviceaccount.com";
  const invokerName = pin.invokerPrincipal.slice(0, -identitySuffix.length);
  if (pin.synthetic !== true || !strictHttpsOrigin(pin.browserOrigin) ||
      !projectPattern.test(pin.projectId) || pin.projectId.startsWith("training-web-gar-pilot-") ||
      !numericProject.test(pin.projectNumber) || !regionPattern.test(pin.region) ||
      !pin.invokerPrincipal.endsWith(identitySuffix) || !projectPattern.test(invokerName) ||
      invokerName.startsWith("gar-live-") || !isGarminManualRequestId(pin.requestId) ||
      !isGarminManualRequestId(pin.dispatchId) || pin.dispatchId === pin.requestId ||
      !digestPattern.test(pin.ownerProofSha256) || pin.ownerProofSha256 === "0".repeat(64) ||
      pin.ownerProofSha256 === emptyDigest) throw new GarminFailure("policy");

  const audience = `https://${workerService}-${pin.projectNumber}.${pin.region}.run.app`;
  const deadline = (ms: number) => AbortSignal.any([
    AbortSignal.timeout(ms), ...(connection.makeTimeout ? [connection.makeTimeout(ms)] : []),
  ]);

  async function invoke(method: "GET" | "POST", requestSignal: AbortSignal) {
    const signal = AbortSignal.any([requestSignal, deadline(35_000)]);
    try {
      signal.throwIfAborted();
      const proof = connection.readIndependentProof();
      if (!permitProof(proof, pin.ownerProofSha256)) throw new GarminFailure("unavailable");
      const identitySignal = AbortSignal.any([signal, deadline(5_000)]);
      const identity = await awaitWithin(identitySignal, () => connection.issueGoogleIdToken({
        audience, principal: pin.invokerPrincipal, signal: identitySignal,
      }));
      if (typeof identity !== "string" || identity.length > 8192 || !opaqueToken.test(identity)) {
        throw new GarminFailure("unavailable");
      }
      const response = await awaitWithin(signal, () => connection.fetchWorker(audience + workerPath, {
        method,
        signal,
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        headers: {
          // Cloud Run consumes the second header; R9 separately verifies the first
          // against the signed invoker and independently pinned proof digest.
          "X-Serverless-Authorization": "Bearer " + identity,
          Authorization: "Bearer " + identity + "~" + proof,
          Origin: audience,
          ...(method === "POST" ? {
            "Content-Type": "application/json",
            [garminExecutionHeader]: pin.dispatchId,
          } : {}),
        },
        // The R9 signed worker is the only authority for fixture account, scope,
        // activity and idempotent replay. The browser cannot supply these fields.
        body: method === "POST" ? JSON.stringify({ action: "sync", requestId: pin.requestId }) : undefined,
      }));
      return await readStatus(response, signal);
    } catch {
      // Abort and lost acknowledgement both mean unknown; never retry a
      // mutation automatically and never return upstream error bodies.
      throw new GarminFailure("unavailable");
    }
  }

  return { origin: pin.browserOrigin, requestId: pin.requestId, invoke };
}

export function createTrainingWebGarminRoutes(config: OwnerRouteConfig) {
  const ownerVerifier = config.verifyOwner ?? verifyHubOwner;
  const transport = config.fixture ? createFixtureTransport(config.fixture) : undefined;

  function handle(request: Request, method: "GET" | "POST") {
    let pinnedOwnerUid: string | undefined;
    const route = createGarminManualWorkoutRoute({
      async verifyOwner(req) {
        const result = await ownerVerifier(req);
        if (!result.ok) return result;
        pinnedOwnerUid = config.readPinnedOwnerUid();
        if (pinnedOwnerUid !== undefined && (!uidPattern.test(pinnedOwnerUid) || /^__.*__$/.test(pinnedOwnerUid))) {
          return { ok: false, status: 500, error: "Invalid server owner binding" };
        }
        if (pinnedOwnerUid !== undefined && result.uid !== pinnedOwnerUid) {
          return { ok: false, status: 403, error: "Forbidden" };
        }
        return result;
      },
      origin: transport?.origin,
      operations: () => transport && pinnedOwnerUid ? {
        ownerUid: pinnedOwnerUid,
        status: () => transport.invoke("GET", request.signal),
        command(action, requestId, signal) {
          if (action !== "sync" || requestId !== transport.requestId) throw new GarminFailure("input");
          return transport.invoke("POST", signal);
        },
      } : undefined,
    });
    return route[method](request);
  }
  return {
    GET: (request: Request) => handle(request, "GET"),
    POST: (request: Request) => handle(request, "POST"),
  };
}
