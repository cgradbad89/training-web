import { request } from "node:https";

import {
  GarminExecution, GarminFailure, GARMIN_FIXTURE_LIMITS, sameBinding, sameScope,
  type GarminAuthority, type GarminBinding, type GarminScope,
} from "./execution";
import {
  activityId, day, readActivityDetail, readActivityPage, readActivityTypes, readAssociatedWorkouts, readToken,
  type GarminActivityId,
} from "./providerResponses";

import { dailyHealthWindowDays, garminDailyEndpointPath, garminDailyPath, readGarminDailyResponse, type GarminDailyQuery } from "./dailyHealthEndpoints";

const origin = "https://personal.connectapi.garmin.com";
const paths = {
  token: "/personalapitoken-service/personal-api/personal-api-key/token",
  page: "/activitylist-service/activities/search/activities",
  types: "/activity-service/activity/activityTypes/simple",
};
const tokenBytes = 8 * 1024;
const jsonBytes = 512 * 1024;
const renewalSkewMs = 60_000;
const transient = new Set([408, 429, 500, 502, 503, 504]);
const json = "application/json";
const zip = "application/x-zip-compressed";

export type GarminPageQuery = Readonly<{ startDate: string; endDate: string; start: number; limit: number }>;
export type GarminActivityRef = Readonly<GarminScope & { activityId: GarminActivityId }>;
export type GarminCredentialSource = {
  read(scope: GarminScope, version: string): Promise<{ version: string; apiKey: string }>;
};

export type GarminTransportRequest = Readonly<{
  url: string;
  method: "GET" | "POST";
  authorization: string;
  accept: string;
  redirect: "error";
  signal: AbortSignal;
  // Diagnostic only: which part of the connection the request is waiting for.
  reached?: (waitingFor: "connection" | "tls" | "reply") => void;
}>;
export type GarminTransportResponse = {
  status: number;
  headers: Pick<Headers, "get">;
  body: AsyncIterable<Uint8Array>;
  close(): void;
};
export type GarminTransport = (request: GarminTransportRequest) => Promise<GarminTransportResponse>;

export type GarminRetrySnapshot = Readonly<{
  revision: number;
  failures: number;
  nextAttemptAt: number;
  blockedCredentialVersion?: string;
}>;

type RetryUpdate =
  | { kind: "defer"; nextAttemptAt: number }
  | { kind: "block" }
  | { kind: "success"; expectedRevision: number };

export interface GarminRetryStore {
  // Account-wide within the owner and namespace, including across request epochs.
  read(scope: GarminScope): Promise<GarminRetrySnapshot>;
  // Admit atomically under the current binding, policy, deadline and fence.
  // Defer increments the failure streak (saturated at 5) and keeps the later of
  // both times. Block records the credential version. Success clears an expired
  // cooldown/streak only if its observed revision still matches.
  update(
    authority: GarminAuthority,
    binding: GarminBinding,
    deadline: number,
    effect: RetryUpdate,
  ): Promise<GarminRetrySnapshot | null>;
}

export type GarminOriginal = Readonly<{ activityId: GarminActivityId; contentType: typeof zip; bytes: Uint8Array }>;

function pagePath(query: GarminPageQuery): string {
  if (!day(query.startDate) || !day(query.endDate) || query.endDate < query.startDate ||
      Date.parse(query.endDate) - Date.parse(query.startDate) >= GARMIN_FIXTURE_LIMITS.windowDays * 86_400_000 ||
      !Number.isSafeInteger(query.start) || query.start < 0 || query.start > 2_147_483_647 ||
      !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > GARMIN_FIXTURE_LIMITS.pageSize) {
    throw new GarminFailure("input");
  }
  const params = new URLSearchParams({
    startDate: query.startDate, endDate: query.endDate, start: String(query.start), limit: String(query.limit),
    sortBy: "startLocal", sortOrder: "desc", excludeChildren: "true",
  });
  return `${paths.page}?${params}`;
}

// The production-capable transport has no ambient credential source or caller.
// Node HTTPS performs certificate validation and never follows Location headers.
export const garminHttpsTransport: GarminTransport = async input => {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new GarminFailure("input");
  }
  if (input.redirect !== "error" || url.origin !== origin || url.username || url.password || url.hash ||
      input.url !== url.href || !allowedTarget(url, input.method)) throw new GarminFailure("input");

  return new Promise<GarminTransportResponse>((resolve, reject) => {
    const outgoing = request(url, {
      method: input.method,
      agent: false,
      rejectUnauthorized: true,
      maxHeaderSize: 16 * 1024,
      signal: input.signal,
      headers: {
        Authorization: input.authorization,
        Accept: input.accept,
        "Accept-Encoding": "identity",
        "Cache-Control": "no-store",
      },
    }, incoming => {
      // An unread error response can reset before the body iterator is attached.
      // The iterator still handles stream failures on responses it consumes.
      incoming.on("error", () => undefined);
      resolve({
        status: incoming.statusCode ?? 0,
        headers: {
          get(name) {
            const value = incoming.headers[name.toLowerCase()];
            return Array.isArray(value) ? value.join(", ") : value ?? null;
          },
        },
        body: incoming,
        close: () => incoming.destroy(),
      });
    });
    outgoing.on("socket", socket => {
      socket.once("lookup", error => { if (!error) input.reached?.("connection"); });
      socket.once("connect", () => input.reached?.("tls"));
      socket.once("secureConnect", () => input.reached?.("reply"));
    });
    outgoing.on("error", () => reject(new GarminFailure("http")));
    outgoing.end();
  });
};

function closeResponse(response: GarminTransportResponse): void {
  try { response.close(); } catch { /* No provider diagnostics leave this boundary. */ }
}

function allowedTarget(url: URL, method: string): boolean {
  if (method === "POST") return url.pathname === paths.token && !url.search;
  if (method !== "GET") return false;
  if (url.pathname === paths.page) {
    const p = url.searchParams;
    return url.pathname + url.search === pagePath({
      startDate: p.get("startDate") ?? "", endDate: p.get("endDate") ?? "",
      start: Number(p.get("start")), limit: Number(p.get("limit")),
    });
  }
  const daily = (["wellnessV2", "sleepRange"] as const).find(endpoint => url.pathname === garminDailyEndpointPath(endpoint));
  if (daily) {
    const p = url.searchParams;
    return url.pathname + url.search === garminDailyPath({
      endpoint: daily, startDate: p.get("startDate") ?? "", endDate: p.get("endDate") ?? "",
    }, dailyHealthWindowDays);
  }
  if (url.search) return false;
  if (url.pathname === paths.types) return true;
  const match = /^(?:\/activity-service\/activity\/([1-9]\d*)(?:\/workouts)?|\/download-service\/files\/activity\/([1-9]\d*))$/.exec(url.pathname);
  if (!match) return false;
  activityId(match[1] ?? match[2]);
  return true;
}

function retryAfter(value: string | null, now: number): number {
  const text = value?.trim() ?? "";
  if (/^\d+$/.test(text)) return Math.min(Number.MAX_SAFE_INTEGER, now + Number(text) * 1000);
  const httpDate = /^(?:[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/;
  if (!httpDate.test(text)) return 0;
  const date = Date.parse(text.endsWith("GMT") ? text : text + " GMT");
  return Number.isFinite(date) ? date : 0;
}

type Token = ReturnType<typeof readToken> & { binding: GarminBinding };
type Renewal = { binding: GarminBinding; promise: Promise<Token> };
type Result = { status: number; bytes: Uint8Array; retry: GarminRetrySnapshot };

export class GarminClient {
  #scope: GarminScope;
  #token?: Token;
  #renewal?: Renewal;
  #blocked?: string;

  constructor(
    scope: GarminScope,
    private readonly credentials: GarminCredentialSource,
    private readonly transport: GarminTransport,
    private readonly retryStore: GarminRetryStore,
  ) {
    const { uid, accountKey, namespace, category } = scope;
    this.#scope = Object.freeze({ uid, accountKey, namespace, category });
  }

  /** The existing live transport deliberately has no daily-health allowlist. */
  async dailyHealth(execution: GarminExecution, query: GarminDailyQuery) {
    if (this.#scope.category !== "dailyHealth" || this.transport === garminHttpsTransport) {
      throw new GarminFailure("policy");
    }
    const pinned = Object.freeze({ ...query });
    const path = garminDailyPath(pinned, execution.limits.windowDays);
    const result = await this.requestResource(execution, path, json, pinned.endpoint === "hrvDay");
    return readGarminDailyResponse(pinned, result.status === 204 ? null : result.bytes);
  }

  async activityPage(execution: GarminExecution, query: GarminPageQuery) {
    const frozen = { ...query };
    if (frozen.limit > execution.limits.pageSize || Date.parse(frozen.endDate) - Date.parse(frozen.startDate) >=
        execution.limits.windowDays * 86_400_000) throw new GarminFailure("input");
    const bytes = await this.resource(execution, pagePath(frozen), json);
    return readActivityPage(bytes, frozen.startDate, frozen.endDate, frozen.limit);
  }

  async activityTypes(execution: GarminExecution) {
    return readActivityTypes(await this.resource(execution, paths.types, json));
  }

  async activityDetail(execution: GarminExecution, activity: GarminActivityRef) {
    const id = this.scopedId(activity);
    return readActivityDetail(await this.resource(execution, `/activity-service/activity/${id}`, json), id);
  }

  async associatedWorkouts(execution: GarminExecution, activity: GarminActivityRef) {
    const id = this.scopedId(activity);
    return readAssociatedWorkouts(await this.resource(execution, `/activity-service/activity/${id}/workouts`, json));
  }

  async originalActivity(execution: GarminExecution, activity: GarminActivityRef): Promise<GarminOriginal> {
    const id = this.scopedId(activity);
    const bytes = await this.resource(execution, `/download-service/files/activity/${id}`, zip);
    if (!bytes.byteLength) throw new GarminFailure("response");
    return { activityId: id, contentType: zip, bytes };
  }

  private scopedId(activity: GarminActivityRef): GarminActivityId {
    if (!sameScope(this.#scope, activity)) throw new GarminFailure("account");
    return activityId(activity.activityId);
  }

  async verifyExecution(execution: GarminExecution): Promise<GarminBinding> {
    if (!sameScope(this.#scope, execution.authority)) throw new GarminFailure("account");
    try {
      const binding = await execution.check();
      if (this.#token && !sameBinding(this.#token.binding, binding)) this.#token = undefined;
      return binding;
    } catch (error) {
      if (error instanceof GarminFailure && error.code === "continuity") this.#token = undefined;
      throw error;
    }
  }

  private async retry(execution: GarminExecution, binding: GarminBinding): Promise<GarminRetrySnapshot> {
    if (this.#blocked === binding.credentialVersion) throw new GarminFailure("unauthorized");
    const state = await execution.state(() => this.retryStore.read(this.#scope));
    if (state.blockedCredentialVersion === binding.credentialVersion) throw new GarminFailure("unauthorized");
    if (state.nextAttemptAt > execution.clock.now()) throw new GarminFailure("deferred", state.nextAttemptAt);
    return state;
  }

  private async writeRetry(execution: GarminExecution, binding: GarminBinding, effect: RetryUpdate) {
    const acknowledged = await execution.state(() =>
      this.retryStore.update(execution.authority, binding, execution.deadline, effect),
    );
    if (!acknowledged) throw new GarminFailure("state");
    return acknowledged;
  }

  private async defer(
    execution: GarminExecution, binding: GarminBinding, state: GarminRetrySnapshot, header: string | null,
  ): Promise<never> {
    const now = execution.clock.now();
    const ceiling = Math.min(8_000, 500 * 2 ** Math.min(state.failures, 4));
    const random = execution.clock.random();
    const fraction = Number.isFinite(random) ? Math.max(0, Math.min(random, 1)) : 0.5;
    const proposedAt = Math.max(now + Math.ceil(ceiling * (0.5 + 0.5 * fraction)), retryAfter(header, now));
    const { nextAttemptAt } = await this.writeRetry(execution, binding, { kind: "defer", nextAttemptAt: proposedAt });
    try {
      await execution.debit(binding, { retries: 1 });
    } catch (error) {
      if (error instanceof GarminFailure && error.code === "budget") throw new GarminFailure("budget", nextAttemptAt);
      throw error;
    }
    throw new GarminFailure("deferred", nextAttemptAt);
  }

  private async block(execution: GarminExecution, binding: GarminBinding, code: "forbidden" | "unauthorized"): Promise<never> {
    this.#blocked = binding.credentialVersion;
    this.#token = undefined;
    await this.writeRetry(execution, binding, { kind: "block" });
    throw new GarminFailure(code);
  }

  private async resource(execution: GarminExecution, path: string, accept: string): Promise<Uint8Array> {
    if (this.#scope.category !== "workouts") throw new GarminFailure("policy");
    return (await this.requestResource(execution, path, accept)).bytes;
  }

  private async requestResource(execution: GarminExecution, path: string, accept: string, allowNoContent = false) {
    const binding = await this.verifyExecution(execution);
    let token = await this.getToken(execution, binding);
    let result = await this.dispatch(execution, binding, path, "GET", `Bearer ${token.text}`, accept, token.expiresAt, allowNoContent);
    if (result.status === 401) {
      if (this.#token === token) this.#token = undefined;
      await execution.debit(binding, { retries: 1 });
      token = await this.getToken(execution, binding);
      result = await this.dispatch(execution, binding, path, "GET", `Bearer ${token.text}`, accept, token.expiresAt, allowNoContent);
      if (result.status === 401) return this.block(execution, binding, "unauthorized");
    }
    if (result.retry.failures > 0) {
      await this.writeRetry(execution, binding, { kind: "success", expectedRevision: result.retry.revision });
    }
    return result;
  }

  private async getToken(execution: GarminExecution, binding: GarminBinding): Promise<Token> {
    if (this.#token && sameBinding(this.#token.binding, binding) &&
        this.#token.expiresAt > execution.clock.now() + renewalSkewMs) return this.#token;
    if (this.#renewal) {
      if (!sameBinding(this.#renewal.binding, binding)) throw new GarminFailure("busy");
      return execution.wait(() => this.#renewal!.promise);
    }
    const promise = this.exchange(execution, binding);
    this.#renewal = { binding, promise };
    try {
      return await promise;
    } finally {
      this.#renewal = undefined;
    }
  }

  private async exchange(execution: GarminExecution, binding: GarminBinding): Promise<Token> {
    await this.retry(execution, binding);
    const credential = await execution.state(() => this.credentials.read(this.#scope, binding.credentialVersion));
    if (credential.version !== binding.credentialVersion || typeof credential.apiKey !== "string" ||
        !/^[!-~]{1,4096}$/.test(credential.apiKey)) throw new GarminFailure("token");
    const response = await this.dispatch(execution, binding, paths.token, "POST", `ApiKey ${credential.apiKey}`, "text/plain");
    if (response.status === 401) return this.block(execution, binding, "unauthorized");
    const token = { ...readToken(response.bytes, execution.clock.now()), binding };
    await this.verifyExecution(execution);
    this.#token = token;
    return token;
  }

  private async dispatch(
    execution: GarminExecution, binding: GarminBinding, path: string, method: "GET" | "POST",
    authorization: string, accept: string, expiresAt = Infinity, allowNoContent = false,
  ): Promise<Result> {
    const retry = await this.retry(execution, binding);
    if (!sameBinding(await this.verifyExecution(execution), binding)) throw new GarminFailure("continuity");
    await execution.debit(binding, { attempts: 1 });
    if (this.#blocked === binding.credentialVersion) throw new GarminFailure("unauthorized");
    if (expiresAt <= execution.clock.now()) throw new GarminFailure("token");
    // No asynchronous work between the final admission and dispatch.
    let response: GarminTransportResponse;
    try {
      response = await execution.wait(async () => {
        const received = await this.transport({
          url: origin + path, method, authorization, accept, redirect: "error", signal: execution.signal,
        });
        try {
          execution.guard();
          return received;
        } catch (error) {
          closeResponse(received);
          throw error;
        }
      });
    } catch (error) {
      execution.guard();
      if (error instanceof GarminFailure && (error.code === "continuity" || error.code === "policy")) throw error;
      return this.defer(execution, binding, retry, null);
    }
    try {
      if (transient.has(response.status)) return await this.defer(execution, binding, retry, response.headers.get("retry-after"));
      if (response.status === 403) return await this.block(execution, binding, "forbidden");
      if (response.status === 401) return { status: 401, bytes: new Uint8Array(), retry };
      if (response.status >= 300 && response.status < 400) throw new GarminFailure("redirect");
      if (response.status === 404) throw new GarminFailure("unavailable");
      if (response.status === 204 && allowNoContent) {
        await this.verifyExecution(execution);
        return { status: 204, bytes: new Uint8Array(), retry };
      }
      if (response.status !== 200) throw new GarminFailure("http");
      const bytes = await this.readResponse(execution, binding, response, accept, retry);
      await this.verifyExecution(execution);
      return { status: response.status, bytes, retry };
    } catch (error) {
      if (error instanceof GarminFailure) throw new GarminFailure(error.code, error.nextAttemptAt);
      throw new GarminFailure("response");
    } finally {
      closeResponse(response);
    }
  }

  private async readResponse(
    execution: GarminExecution, binding: GarminBinding, response: GarminTransportResponse, accept: string,
    retry: GarminRetrySnapshot,
  ): Promise<Uint8Array> {
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const encoding = response.headers.get("content-encoding");
    if (type !== accept || (encoding && encoding.toLowerCase() !== "identity")) throw new GarminFailure("response");
    const max = Math.min(execution.limits.responseBytes, accept === "text/plain" ? tokenBytes : accept === json ? jsonBytes : Infinity);
    const length = response.headers.get("content-length");
    if (length !== null) {
      if (!/^\d+$/.test(length)) throw new GarminFailure("response");
      if (Number(length) > max) throw new GarminFailure("budget");
    }
    const iter = response.body[Symbol.asyncIterator]();
    let bytes = new Uint8Array(length === null ? Math.min(16 * 1024, max) : Number(length));
    let total = 0;
    while (true) {
      let next: IteratorResult<Uint8Array>;
      try {
        next = await execution.wait(() => iter.next());
      } catch {
        execution.guard();
        return this.defer(execution, binding, retry, null);
      }
      if (next.done) break;
      if (!(next.value instanceof Uint8Array) || !next.value.byteLength) throw new GarminFailure("response");
      const end = total + next.value.byteLength;
      await execution.debit(binding, { bytes: next.value.byteLength });
      if (end > max) throw new GarminFailure("budget");
      if (length !== null && end > Number(length)) throw new GarminFailure("response");
      if (end > bytes.byteLength) {
        const grown = new Uint8Array(Math.min(max, Math.max(end, bytes.byteLength * 2)));
        grown.set(bytes);
        bytes = grown;
      }
      bytes.set(next.value, total);
      total = end;
    }
    if (length !== null && total !== Number(length)) throw new GarminFailure("response");
    return bytes.subarray(0, total);
  }
}
