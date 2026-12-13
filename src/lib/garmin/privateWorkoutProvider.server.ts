// Dormant: no default endpoint adapter, key source, ledger, route or cloud composition.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import type { GarminCredentialSource, GarminTransport, GarminTransportResponse } from "./client";
import { GarminFailure, opaque, sameScope, type GarminAuthority } from "./execution";
import { activityId, day, parseProviderJson, readToken, utf8 } from "./providerResponses";

const origin = "https://personal.connectapi.garmin.com";
const tokenPath = "/personalapitoken-service/personal-api/personal-api-key/token";
const pagePath = "/activitylist-service/activities/search/activities";
const limits = { attempts: 10, bytes: 8 * 1024 * 1024, leaseMs: 30_000 } as const;
const accept = { token: "text/plain", page: "application/json", detail: "application/json",
  associated: "application/json", fit: "application/x-zip-compressed" } as const;
const maxBytes = { token: 8 * 1024, page: 512 * 1024, detail: 512 * 1024,
  associated: 512 * 1024, fit: limits.bytes } as const;

type Step = keyof typeof accept;
type Admission = Readonly<{
  authority: GarminAuthority;
  credentialVersion: string;
  activityId: string;
  garminAccountDigest: string;
  cutoff: number;
  maxAttempts: number;
  maxBytes: number;
}>;

/**
 * A future adapter MUST check exact current durable admission/fence and charge each step once,
 * atomically. No async/retried wire dispatch after a denial or uncertain result. Use one
 * accounting authority with GarminExecution; do not double-debit. The mock isn't proof of it.
 */
export interface PrivateWorkoutProviderLedger {
  current(admission: Admission, signal: AbortSignal): Promise<boolean>;
  reserve(admission: Admission, step: Step, signal: AbortSignal): Promise<boolean>;
  debitBytes(admission: Admission, step: Step, bytes: number, signal: AbortSignal): Promise<boolean>;
  complete?(admission: Admission, step: Step, bytes: number, signal: AbortSignal): Promise<boolean>;
}

export type PrivateWorkoutProviderPin = Admission & Readonly<{
  keyExpiresAt: number;
  continuityKey: Uint8Array;
  credentialDigest: string;
  discovery?: Readonly<{ startDate: string; endDate: string; limit: number }>;
}>;

const digest = /^[a-f0-9]{64}$/;
const hash = (text: string) => createHash("sha256").update(text).digest();
function closeQuietly(response: GarminTransportResponse) {
  try { response.close(); } catch { /* Do not disclose provider payloads or diagnostics. */ }
}

export function createPrivateWorkoutProvider(pin: PrivateWorkoutProviderPin, deps: Readonly<{
  now(): number;
  readSecret(signal: AbortSignal): Promise<string>;
  send: GarminTransport;
  ledger: PrivateWorkoutProviderLedger;
}>): Readonly<{ credentials: GarminCredentialSource; transport: GarminTransport }> {
  const { authority, credentialVersion, garminAccountDigest, credentialDigest, keyExpiresAt, cutoff,
    maxAttempts, maxBytes: aggregateCap, discovery } = pin;
  const key = Buffer.from(pin.continuityKey);
  const id = activityId(pin.activityId);
  const opened = deps.now();
  if (typeof window !== "undefined" || authority.category !== "workouts" || !opaque(credentialVersion) ||
      ![authority.uid, authority.accountKey, authority.namespace, authority.policyVersion, authority.workerKey,
        authority.executionId].every(opaque) || !Number.isSafeInteger(authority.fence) || authority.fence < 1 ||
      key.byteLength < 32 || key.byteLength > 128 || !digest.test(credentialDigest) || !digest.test(garminAccountDigest) ||
      !Number.isSafeInteger(opened) || !Number.isSafeInteger(cutoff) || cutoff <= opened ||
      cutoff - opened > limits.leaseMs || !Number.isSafeInteger(keyExpiresAt) || cutoff > keyExpiresAt ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > limits.attempts ||
      !Number.isSafeInteger(aggregateCap) || aggregateCap < 1 || aggregateCap > limits.bytes ||
      typeof deps.ledger?.current !== "function" || typeof deps.ledger.reserve !== "function" ||
      typeof deps.ledger.debitBytes !== "function" || typeof deps.send !== "function") throw new GarminFailure("policy");

  const admission: Admission = Object.freeze({
    authority: Object.freeze({ ...authority }), credentialVersion, activityId: id,
    garminAccountDigest, cutoff, maxAttempts, maxBytes: aggregateCap,
  });
  const allowed = new Map<string, Step>([
    [`POST ${origin}${tokenPath}`, "token"],
    [`GET ${origin}/activity-service/activity/${id}`, "detail"],
    [`GET ${origin}/activity-service/activity/${id}/workouts`, "associated"],
    [`GET ${origin}/download-service/files/activity/${id}`, "fit"],
  ]);
  if (discovery) {
    const { startDate, endDate, limit } = discovery;
    if (!day(startDate) || !day(endDate) || endDate < startDate ||
        Date.parse(endDate) - Date.parse(startDate) > 86_400_000 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new GarminFailure("policy");
    allowed.set(`GET ${origin}${pagePath}?` + new URLSearchParams({
      startDate, endDate, start: "0", limit: String(limit), sortBy: "startLocal", sortOrder: "desc", excludeChildren: "true",
    }), "page");
  }
  const leaseSignal = AbortSignal.timeout(cutoff - opened);
  const started = new Set<Step>();
  const matches = (value: string, expected: string) => timingSafeEqual(Buffer.from(expected, "hex"),
    createHmac("sha256", key).update(JSON.stringify(value)).digest());
  let latest = opened;
  let held = false;
  let busy = false;
  let attempts = 0;
  let received = 0;
  let issue: { digest: Buffer; expiresAt: number } | undefined;

  function gate(signal: AbortSignal) {
    const now = deps.now();
    if (held) throw new GarminFailure("policy");
    if (!Number.isSafeInteger(now) || now < latest || now >= cutoff || leaseSignal.aborted) throw new GarminFailure("deadline");
    if (signal.aborted) throw new GarminFailure("cancelled");
    latest = now;
    return now;
  }

  async function wait<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    gate(signal);
    let listener: () => void = () => undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      listener = () => reject(new GarminFailure(leaseSignal.aborted ? "deadline" : "cancelled"));
      signal.addEventListener("abort", listener, { once: true });
    });
    try {
      const result = await Promise.race([work(), aborted]);
      gate(signal);
      return result;
    } finally { signal.removeEventListener("abort", listener); }
  }

  const credentials: GarminCredentialSource = {
    async read(scope, version) {
      try {
        if (version !== credentialVersion || !sameScope(admission.authority, scope)) throw new GarminFailure("continuity");
        if (await wait(leaseSignal, () => deps.ledger.current(admission, leaseSignal)) !== true) throw new GarminFailure("policy");
        const apiKey = await wait(leaseSignal, () => deps.readSecret(leaseSignal));
        if (typeof apiKey !== "string" || !/^[!-~]{1,4096}$/.test(apiKey) || !matches(apiKey, credentialDigest)) {
          throw new GarminFailure("continuity");
        }
        return { version, apiKey };
      } catch {
        held = true;
        throw new GarminFailure("continuity");
      }
    },
  };

  const transport: GarminTransport = async request => {
    let response: GarminTransportResponse | undefined;
    let finished = false;
    let activated = false;
    let closeCurrent: () => void = () => undefined;
    const controller = new AbortController();
    const signal = AbortSignal.any([leaseSignal, request.signal, controller.signal]);
    function close(abandon: boolean) {
      if (finished) return;
      finished = true;
      if (abandon) held = true;
      signal.removeEventListener("abort", closeCurrent);
      if (response) closeQuietly(response);
      controller.abort();
      if (activated) busy = false;
    }
    closeCurrent = () => close(true);
    signal.addEventListener("abort", closeCurrent, { once: true });
    try {
      const now = gate(signal);
      const step = allowed.get(`${request.method} ${request.url}`);
      if (!step || request.redirect !== "error" || request.accept !== accept[step] || busy ||
          started.has(step) || attempts >= maxAttempts || received >= aggregateCap) throw new GarminFailure("policy");
      if (step === "token") {
        const apiKey = /^ApiKey ([!-~]{1,4096})$/.exec(request.authorization)?.[1];
        if (!apiKey || !matches(apiKey, credentialDigest)) throw new GarminFailure("continuity");
      } else {
        const token = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(request.authorization)?.[1];
        if (!issue || issue.expiresAt <= now || !token || !timingSafeEqual(hash(token), issue.digest)) {
          throw new GarminFailure("continuity");
        }
      }
      activated = true;
      busy = true;
      started.add(step);
      attempts++;
      const pinnedRequest = Object.freeze({ url: request.url, method: request.method, authorization: request.authorization,
        accept: accept[step], redirect: "error" as const, signal });
      if (await wait(signal, () => deps.ledger.reserve(admission, step, signal)) !== true) throw new GarminFailure("policy");

      // For the real integration the injected sender must use this signal, not redirect/retry and
      // start synchronously when invoked. This proof cannot certify lower-level socket behavior.
      const wireResponse: GarminTransportResponse = await wait(signal, () => deps.send(pinnedRequest).then(value => {
        if (signal.aborted || held) { closeQuietly(value); throw new GarminFailure("policy"); }
        response = value; // Let close() retire it even if gate() throws after the await.
        return value;
      }));
      if (wireResponse.status !== 200) {
        throw new GarminFailure(wireResponse.status === 401 ? "unauthorized" : wireResponse.status === 429 ? "deferred" : "http");
      }
      const type = wireResponse.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const encoding = wireResponse.headers.get("content-encoding");
      if (type !== accept[step] || (encoding && encoding.toLowerCase() !== "identity")) throw new GarminFailure("response");
      const remaining = Math.min(aggregateCap - received, maxBytes[step]);
      const rawLength = wireResponse.headers.get("content-length");
      const declared = rawLength === null ? null : Number(rawLength);
      if (declared !== null && (!/^[0-9]{1,10}$/.test(rawLength!) || declared < 1 || declared > remaining)) {
        throw new GarminFailure("budget");
      }

      const iterator = wireResponse.body[Symbol.asyncIterator]();
      let total = 0;
      let iterated = false;
      let complete = false;
      async function* chunks(): AsyncGenerator<Uint8Array> {
        if (iterated || finished) throw new GarminFailure("policy");
        iterated = true;
        try {
          while (true) {
            const entry = await wait(signal, () => Promise.resolve(iterator.next()));
            if (entry.done) break;
            const value = entry.value;
            if (!(value instanceof Uint8Array) || !value.byteLength) throw new GarminFailure("response");
            const bytesSeen = value.byteLength;
            const exceeds = bytesSeen > remaining - total || (declared !== null && bytesSeen > declared - total);
            const retained = exceeds ? undefined : Uint8Array.from(value);
            if (await wait(signal, () => deps.ledger.debitBytes(admission, step!, bytesSeen, signal)) !== true || !retained) {
              throw new GarminFailure("budget");
            }
            total += bytesSeen;
            received += bytesSeen;
            gate(signal);
            yield retained;
          }
          if (!total || (declared !== null && total !== declared)) throw new GarminFailure("response");
          if (deps.ledger.complete &&
              await wait(signal, () => deps.ledger.complete!(admission, step!, total, signal)) !== true) {
            throw new GarminFailure("policy");
          }
          gate(signal);
          complete = true;
        } catch {
          held = true;
          throw new GarminFailure("policy");
        } finally {
          close(!complete);
        }
      }
      const headers = { get: (name: string) => name.toLowerCase() === "content-type" ? accept[step] :
        name.toLowerCase() === "content-length" && declared !== null ? String(declared) : null };
      if (step !== "token") return { status: 200, headers, body: chunks(), close: () => close(true) };

      // Authenticate the account against the exact token obtained from the trusted sender,
      // before handing any token bytes to the caller. This parser is not a JWT signature verifier.
      const parts: Uint8Array[] = [];
      for await (const entry of chunks()) parts.push(entry);
      const body = Buffer.concat(parts);
      const token = readToken(body, gate(leaseSignal));
      const [, payload] = token.text.split(".");
      const parsed = parseProviderJson(utf8(Buffer.from(payload, "base64url"))) as Record<string, unknown>;
      if (typeof parsed?.garmin_guid !== "string" || !matches(parsed.garmin_guid, garminAccountDigest) ||
          token.expiresAt < cutoff) throw new GarminFailure("continuity");
      issue = { digest: hash(token.text), expiresAt: token.expiresAt };
      return { status: 200, headers, body: (async function* () {
        gate(AbortSignal.any([leaseSignal, request.signal]));
        yield body;
      })(), close() { /* Already closed at the source. */ } };
    } catch {
      close(true);
      held = true;
      throw new GarminFailure("policy"); // Keep legacy GarminClient out of refresh/defer paths.
    }
  };

  return Object.freeze({ credentials, transport });
}
