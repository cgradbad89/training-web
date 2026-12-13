// Server-only transport credential. This does not authorize a workout or verify the owner.
import { Buffer } from "node:buffer";

export const privateWorkerAudience = "https://training-web-garmin-private-969397424975.us-east1.run.app";
export const privateWorkerInvoker = "garmin-private-invoker@malignant-metro.iam.gserviceaccount.com";
const issuer = "https://oidc.vercel.com/folstromjohn-1883s-projects";
const tokenAudience = "https://vercel.com/folstromjohn-1883s-projects";
const provider = "//iam.googleapis.com/projects/969397424975/locations/global/workloadIdentityPools/vercel-training-web/providers/vercel";
const stsEndpoint = "https://sts.googleapis.com/v1/token";
const iamEndpoint = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${privateWorkerInvoker}:generateIdToken`;
const scope = "https://www.googleapis.com/auth/cloud-platform";
const denied = () => new Error("Private worker transport identity unavailable");
const maxTokenBytes = 8192;

export type VerifiedVercelWorkerBinding = Readonly<{
  projectId: string;
  ownerId: string;
  issuer: typeof issuer;
  vercelTokenAudience: typeof tokenAudience;
  stsProviderAudience: typeof provider;
  runAudience: typeof privateWorkerAudience;
  serviceAccount: typeof privateWorkerInvoker;
}>;

function isToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= maxTokenBytes &&
    /^[A-Za-z0-9._~-]+$/.test(value);
}

// This is only an early pin check. Google STS, not this parser, verifies the Vercel signature.
function claims(token: unknown): Record<string, unknown> {
  if (!isToken(token)) throw denied();
  const [head, payload, sig, extra] = token.split(".");
  if (extra !== undefined || !head || !payload || !sig || !/^[A-Za-z0-9_-]+$/.test(payload)) throw denied();
  const raw = Buffer.from(payload, "base64url");
  if (raw.toString("base64url") !== payload) throw denied();
  const result: unknown = JSON.parse(raw.toString("utf8"));
  if (!result || typeof result !== "object" || Array.isArray(result)) throw denied();
  return result as Record<string, unknown>;
}

async function readBoundedJson(response: Response): Promise<Record<string, unknown>> {
  if (response.status !== 200 || response.redirected || !response.body) throw denied();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let done = false;
  try {
    while (!done) {
      const result = await reader.read();
      done = result.done;
      if (!done && result.value) {
        size += result.value.byteLength;
        if (size > 16 * 1024) throw denied();
        chunks.push(result.value);
      }
    }
  } finally {
    if (!done) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const json: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!json || typeof json !== "object" || Array.isArray(json)) throw denied();
  return json as Record<string, unknown>;
}

export function createPrivateWorkerTransportIdentity(
  config: VerifiedVercelWorkerBinding,
  transport: typeof fetch = fetch,
): (assertion: string, deadlineMs: number, signal?: AbortSignal) => Promise<string> {
  if (typeof window !== "undefined" || config.issuer !== issuer || config.vercelTokenAudience !== tokenAudience ||
      config.stsProviderAudience !== provider || config.runAudience !== privateWorkerAudience ||
      config.serviceAccount !== privateWorkerInvoker || !/^prj_[A-Za-z0-9]{6,100}$/.test(config.projectId) ||
      !/^team_[A-Za-z0-9]{6,100}$/.test(config.ownerId)) throw denied();
  const { projectId, ownerId } = Object.freeze({ projectId: config.projectId, ownerId: config.ownerId });
  return async (assertion, deadlineMs, externalSignal) => {
    const remaining = deadlineMs - Date.now();
    if (!Number.isSafeInteger(deadlineMs) || remaining <= 0) throw denied();
    const deadline = Math.min(deadlineMs, Date.now() + 5000);
    const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    const signal = externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout;
    function check() {
      if (signal.aborted || Date.now() >= deadline) throw denied();
    }
    try {
      check();
      const source = claims(assertion);
      const now = Date.now() / 1000;
      if (source.iss !== issuer || source.aud !== tokenAudience || source.project_id !== projectId ||
          source.owner_id !== ownerId || source.environment !== "production" ||
          typeof source.exp !== "number" || source.exp <= now ||
          (source.nbf !== undefined && (typeof source.nbf !== "number" || source.nbf > now))) throw denied();
      const doPost = async (url: string, headers: HeadersInit, body: BodyInit) => {
        check();
        const response = await transport(url, { method: "POST", body, headers, redirect: "error", cache: "no-store", signal });
        check();
        if (response.url && response.url !== url) throw denied();
        const json = await readBoundedJson(response);
        check();
        return json;
      };
      const exchange = await doPost(stsEndpoint, { "content-type": "application/x-www-form-urlencoded" },
        new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", audience: provider, scope,
          requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
          subject_token_type: "urn:ietf:params:oauth:token-type:jwt", subject_token: assertion }));
      if (exchange.token_type !== "Bearer" || !isToken(exchange.access_token)) throw denied();
      const id = await doPost(iamEndpoint, { authorization: `Bearer ${exchange.access_token}`, "content-type": "application/json" },
        JSON.stringify({ audience: privateWorkerAudience, includeEmail: true }));
      const result = claims(id.token);
      if (result.aud !== privateWorkerAudience || result.email !== privateWorkerInvoker || result.email_verified !== true ||
          (result.iss !== "https://accounts.google.com" && result.iss !== "accounts.google.com") ||
          typeof result.exp !== "number" || result.exp <= Date.now() / 1000 || !isToken(id.token)) throw denied();
      // Only the invocation credential is returned; the dispatcher must not put it in a response or log.
      return id.token;
    } catch {
      throw denied();
    }
  };
}
