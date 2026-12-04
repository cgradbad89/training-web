import { Buffer } from "node:buffer";

import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import {
  GarminClient, type GarminRetrySnapshot, type GarminRetryStore, type GarminTransport, type GarminTransportRequest,
  type GarminTransportResponse,
} from "../client";
import { type GarminCandidateReceipt, type GarminCandidateReceipts, type GarminDiscoveryJob, type GarminDiscoveryRequest,
  type GarminDiscoveryState, type GarminDisposition, type GarminPageReceipt } from "../discovery";
import {
  GarminExecution, GarminFailure, GARMIN_FIXTURE_LIMITS, sameBinding,
  type GarminAdmission, type GarminAdmissionSnapshot, type GarminAuthority, type GarminBinding, type GarminLimits,
  type GarminUsage,
} from "../execution";

export const initialTime = Date.UTC(2040, 0, 2, 12);
export const fixtureKey = "invented-api-key";
export const scope = { uid: "owner-fixture", accountKey: "account-fixture", namespace: "garmin-fixture", category: "workouts" } as const;
export const window = { startDate: "2040-01-02", endDate: "2040-01-03", overlapStart: "2040-01-01" };
export const discoveryRequest: GarminDiscoveryRequest = { requestEpoch: "epoch-a", window, initialCursor: 0 };

export function jwt(expiresAt = initialTime + 3_600_000, tag = "a"): string {
  const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encoded({ alg: "RS256" })}.${encoded({ exp: expiresAt / 1000, sub: "ignored-subject" })}.${Buffer.from(tag).toString("base64url")}`;
}

export function response(
  body: string | Uint8Array, status = 200, type = "application/json", headers: Record<string, string> = {},
): GarminTransportResponse {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return {
    status,
    headers: new Headers({ "content-type": type, ...headers }),
    body: (async function* () { if (bytes.byteLength) yield bytes; })(),
    close() {},
  };
}

export const tokenResponse = (text = jwt()) => response(text, 200, "text/plain; charset=UTF-8");
export const pageResponse = (...rows: string[]) => response(`[${rows.join(",")}]`);

export function activity(id: string, local = "2040-01-03 08:30:00", utc = "2040-01-03 13:30:00", type = "running"): string {
  return `{"activityId":${id},"startTimeLocal":"${local}","startTimeGMT":"${utc}","activityType":{"typeKey":"${type}"}}`;
}

export type Mutation = "open" | "pin" | "candidate" | "page" | "advance";

export class Fixture {
  now = initialTime;
  callLog: GarminTransportRequest[] = [];
  credentialReads: string[] = [];
  usage = new Map<string, GarminUsage>();
  jobs = new Map<string, GarminDiscoveryJob>();
  pages = new Map<string, GarminPageReceipt>();
  receipts = new Map<string, GarminCandidateReceipt>();
  candidateWrites: string[] = [];
  failures = new Map<Mutation, "before" | "after">();
  onMutation?: (name: Mutation) => void;
  disposition: GarminDisposition = "pending";
  cooldown: GarminRetrySnapshot = { revision: 0, failures: 0, nextAttemptAt: 0 };
  owner = { uid: scope.uid as string, email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true };
  binding: GarminBinding = { ...scope, credentialVersion: "credential-a", claimKeyVersion: "claim-a" };
  continuity: GarminBinding | null = this.binding;
  leaseUntil = initialTime + 90_000;
  fence = 1;
  enabled = true;
  policyVersion = "policy-a";
  lastCompleteAt?: number;
  beforeDebit?: (amount: Partial<GarminUsage>) => void;
  credentialError?: Error;
  transport: GarminTransport = async req => req.method === "POST" ? tokenResponse() : response("[]");
  private executionCount = 0;
  private currentJob?: string;

  snapshot(): GarminAdmissionSnapshot {
    return {
      owner: { ...this.owner }, binding: this.binding, continuity: this.continuity,
      policyVersion: this.policyVersion, enabled: this.enabled, workerKey: this.workerKey,
      fence: this.fence, leaseUntil: this.leaseUntil,
    };
  }

  get workerKey() { return `worker-${this.fence}`; }

  private admitted(authority: GarminAuthority, binding: GarminBinding, deadline: number) {
    return this.now < deadline && this.now < this.leaseUntil && this.enabled &&
      authority.uid === this.owner.uid && this.owner.emailVerified && this.owner.email === TRAINING_WEB_OWNER_EMAIL &&
      authority.policyVersion === this.policyVersion && authority.fence === this.fence && authority.workerKey === this.workerKey &&
      sameBinding(this.binding, binding) && this.continuity && sameBinding(this.continuity, binding);
  }

  readonly admission: GarminAdmission = {
    inspect: async () => this.snapshot(),
    debit: async (authority, binding, deadline, limits, debit) => {
      this.beforeDebit?.(debit);
      if (!this.admitted(authority, binding, deadline)) return null;
      const initial = this.usage.get(authority.executionId) ?? { attempts: 0, bytes: 0, retries: 0 };
      if (debit.attempts && (initial.bytes >= limits.transferredBytes || this.cooldown.nextAttemptAt > this.now ||
          this.cooldown.blockedCredentialVersion === binding.credentialVersion)) return null;
      const next = {
        attempts: initial.attempts + (debit.attempts ?? 0),
        bytes: initial.bytes + (debit.bytes ?? 0),
        retries: initial.retries + (debit.retries ?? 0),
      };
      if (next.attempts > limits.attempts || next.retries > limits.retries) return null;
      this.usage.set(authority.executionId, next);
      return next.bytes <= limits.transferredBytes ? next : null;
    },
  };

  readonly retryStore: GarminRetryStore = {
    read: async () => ({ ...this.cooldown }),
    update: async (authority, binding, deadline, effect) => {
      if (!this.admitted(authority, binding, deadline)) return null;
      const previous = this.cooldown;
      const revision = previous.revision + 1;
      if (effect.kind === "defer") {
        this.cooldown = {
          ...previous, revision,
          failures: Math.min(5, previous.failures + 1),
          nextAttemptAt: Math.max(previous.nextAttemptAt, effect.nextAttemptAt),
        };
      } else if (effect.kind === "block") {
        this.cooldown = { ...previous, revision, blockedCredentialVersion: binding.credentialVersion };
      } else if (effect.expectedRevision === previous.revision && previous.nextAttemptAt <= this.now) {
        this.cooldown = { ...previous, revision, failures: 0, nextAttemptAt: 0 };
      }
      return { ...this.cooldown };
    },
  };

  newClient(): GarminClient {
    return new GarminClient(scope, {
      read: async (_scope, version) => {
        this.credentialReads.push(version);
        if (this.credentialError) throw this.credentialError;
        return { version, apiKey: fixtureKey };
      },
    }, async req => {
      this.callLog.push(req);
      return this.transport(req);
    }, this.retryStore);
  }

  readonly client = this.newClient();

  execution(limits: Partial<GarminLimits> = {}, authority: Partial<GarminAuthority> = {}, signal?: AbortSignal) {
    return new GarminExecution({
      ...scope, policyVersion: this.policyVersion, workerKey: this.workerKey, fence: this.fence,
      executionId: `execution-${++this.executionCount}`, ...authority,
    }, this.admission, { now: () => this.now, random: () => 0.5 }, { ...GARMIN_FIXTURE_LIMITS, ...limits }, signal);
  }

  private mutate<T>(
    kind: Mutation, writer: Parameters<GarminDiscoveryState["open"]>[0], apply: () => T, expected?: GarminDiscoveryJob,
  ): T {
    this.onMutation?.(kind);
    if (!this.admitted(writer.authority, writer.binding, writer.deadline)) throw new GarminFailure("lease");
    if (expected && (this.currentJob !== expected.jobKey || this.jobs.get(expected.jobKey)?.revision !== expected.revision)) {
      throw new GarminFailure("state");
    }
    const failure = this.failures.get(kind);
    this.failures.delete(kind);
    if (failure === "before") throw new Error("private fixture write failure");
    const result = apply();
    if (failure === "after") throw new Error("private fixture ambiguous acknowledgment");
    return structuredClone(result);
  }

  readonly state: GarminDiscoveryState = {
    open: async (writer, initial) => this.mutate("open", writer, () => {
      const job = this.jobs.get(initial.jobKey);
      if (job && initial.requestBasis !== job.requestBasis) throw new GarminFailure("state");
      const current = this.currentJob && this.jobs.get(this.currentJob);
      if (current && current.jobKey !== initial.jobKey && current.lastCompleteAt === undefined) throw new GarminFailure("busy");
      if (!job) this.jobs.set(initial.jobKey, structuredClone(initial));
      this.currentJob = initial.jobKey;
      return job ?? initial;
    }),
    readPage: async (jobKey, pageKey) => structuredClone(this.pages.get(`${jobKey}/${pageKey}`) ?? null),
    pinPage: async (writer, expected, pageDigest) => this.mutate("pin", writer, () => {
      const next = { ...expected, revision: expected.revision + 1, inFlightDigest: pageDigest };
      this.jobs.set(expected.jobKey, next);
      return next;
    }, expected),
    acknowledgePage: async (writer, expected, receipt, candidates) => this.mutate("page", writer, () => {
      if (receipt.pageDigest !== expected.inFlightDigest || candidates.length !== receipt.uniqueClaimCount) {
        throw new GarminFailure("state");
      }
      for (const candidate of candidates) {
        const durable = this.receipts.get(`${expected.jobKey}/${candidate.activityId}`);
        if (!durable || durable.cursor !== expected.cursor || JSON.stringify(durable) !== JSON.stringify(candidate)) {
          throw new GarminFailure("state");
        }
      }
      const key = `${expected.jobKey}/${receipt.pageKey}`;
      if (this.pages.has(key)) throw new GarminFailure("state");
      this.pages.set(key, structuredClone(receipt));
    }, expected),
    advance: async (writer, expected, receipt) => this.mutate("advance", writer, () => {
      if (JSON.stringify(this.pages.get(`${expected.jobKey}/${receipt.pageKey}`)) !== JSON.stringify(receipt)) {
        throw new GarminFailure("state");
      }
      const dispositions = {
        processed: expected.dispositions.processed + receipt.dispositions.processed,
        pending: expected.dispositions.pending + receipt.dispositions.pending,
        held: expected.dispositions.held + receipt.dispositions.held,
        retryable: expected.dispositions.retryable + receipt.dispositions.retryable,
      };
      const job = {
        ...expected, dispositions,
        revision: expected.revision + 1, pageOrdinal: expected.pageOrdinal + 1,
        cursor: receipt.nextCursor, lastStartLocal: receipt.lastStartLocal, inFlightDigest: undefined,
        lastCompleteAt: receipt.terminal ? receipt.completeAt : undefined,
      };
      if (job.lastCompleteAt !== undefined) this.lastCompleteAt = job.lastCompleteAt;
      this.jobs.set(expected.jobKey, job);
      return job;
    }, expected),
  };

  readonly candidates: GarminCandidateReceipts = {
    read: async (jobKey, id) => structuredClone(this.receipts.get(`${jobKey}/${id}`) ?? null),
    record: async (writer, job, candidate, identityDigest) => this.mutate("candidate", writer, () => {
      if (!job.inFlightDigest) throw new GarminFailure("state");
      const key = `${job.jobKey}/${candidate.activityId}`;
      const prior = this.receipts.get(key);
      if (prior) return prior;
      const receipt = { activityId: candidate.activityId, cursor: job.cursor, identityDigest, disposition: this.disposition };
      this.receipts.set(key, receipt);
      this.candidateWrites.push(candidate.activityId);
      return receipt;
    }, job),
  };

  withPages(pages: Record<number, string[]>) {
    this.transport = async req => {
      if (req.method === "POST") return tokenResponse();
      const offset = Number(new URL(req.url).searchParams.get("start"));
      if (!(offset in pages)) throw new Error("unexpected fixture offset");
      return pageResponse(...pages[offset]);
    };
  }

  get offsets() {
    return this.callLog.filter(req => req.method === "GET").map(req => new URL(req.url).searchParams.get("start"));
  }
}
