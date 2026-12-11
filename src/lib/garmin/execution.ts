import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";

export type GarminScope = Readonly<{
  uid: string;
  accountKey: string;
  namespace: string;
  category: "workouts" | "dailyHealth";
}>;

export type GarminAuthority = Readonly<GarminScope & {
  policyVersion: string;
  workerKey: string;
  fence: number;
  executionId: string;
}>;

export type GarminBinding = Readonly<GarminScope & {
  credentialVersion: string;
  claimKeyVersion: string;
}>;

export type GarminAdmissionSnapshot = Readonly<{
  owner: { uid: string; email?: string; emailVerified: boolean };
  binding: GarminBinding;
  // Supplied by the binding authority after independent continuity verification.
  continuity: GarminBinding | null;
  policyVersion: string;
  enabled: boolean;
  workerKey: string;
  fence: number;
  leaseUntil: number;
}>;

export type GarminClock = { now(): number; random(): number };

export const GARMIN_FIXTURE_LIMITS = Object.freeze({
  attempts: 24,
  retries: 3,
  pages: 8,
  pageSize: 20,
  responseBytes: 8 * 1024 * 1024,
  transferredBytes: 16 * 1024 * 1024,
  durationMs: 30_000,
  windowDays: 31,
});
export type GarminLimits = Readonly<Record<keyof typeof GARMIN_FIXTURE_LIMITS, number>>;

export type GarminUsage = Readonly<{ attempts: number; retries: number; bytes: number }>;
export interface GarminAdmission {
  inspect(authority: GarminAuthority): Promise<GarminAdmissionSnapshot>;
  // Atomically charge against the immutable limits for this execution ID. Compare
  // current owner, binding, policy, lease, fence and deadlines in the same operation.
  // Attempt debits also check account-wide cooldowns, blocks and remaining bytes.
  // Count received bytes even on overflow. Return null if the debit is refused.
  debit(
    authority: GarminAuthority,
    binding: GarminBinding,
    deadline: number,
    limits: GarminLimits,
    debit: Partial<GarminUsage>,
  ): Promise<GarminUsage | null>;
}

export type GarminFailureCode =
  | "input" | "owner" | "account" | "continuity" | "policy" | "lease" | "cancelled" | "deadline"
  | "budget" | "state" | "busy" | "token" | "unauthorized" | "forbidden" | "redirect"
  | "unavailable" | "http" | "response" | "incomplete" | "deferred";

export class GarminFailure extends Error {
  constructor(readonly code: GarminFailureCode, readonly nextAttemptAt?: number) {
    super(`Garmin acquisition: ${code}`);
    this.name = "GarminFailure";
  }
}

export function opaque(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}

export function sameScope(left: GarminScope, right: GarminScope): boolean {
  return left.uid === right.uid && left.accountKey === right.accountKey &&
    left.namespace === right.namespace && left.category === right.category;
}

export function sameBinding(left: GarminBinding, right: GarminBinding): boolean {
  return sameScope(left, right) && left.credentialVersion === right.credentialVersion &&
    left.claimKeyVersion === right.claimKeyVersion;
}

/** The private publication adapter also checks its current transactional snapshot. */
export function assertGarminAdmission(
  scope: GarminAuthority, snapshot: GarminAdmissionSnapshot, now: number, expectedBinding?: GarminBinding,
): GarminBinding {
  if (snapshot.owner.uid !== scope.uid ||
      !isAuthorizedTrainingUser(snapshot.owner.email, snapshot.owner.emailVerified)) throw new GarminFailure("owner");
  const { binding, continuity } = snapshot;
  if (!sameScope(scope, binding)) throw new GarminFailure("account");
  if (!opaque(binding.credentialVersion) || !opaque(binding.claimKeyVersion) ||
      !continuity || !sameBinding(binding, continuity) ||
      (expectedBinding && !sameBinding(expectedBinding, binding))) throw new GarminFailure("continuity");
  if (!snapshot.enabled || snapshot.policyVersion !== scope.policyVersion) throw new GarminFailure("policy");
  if (snapshot.workerKey !== scope.workerKey || snapshot.fence !== scope.fence ||
      !Number.isSafeInteger(snapshot.leaseUntil) || snapshot.leaseUntil <= now) throw new GarminFailure("lease");
  return binding;
}

export class GarminExecution {
  readonly authority: GarminAuthority;
  readonly limits: GarminLimits;
  readonly deadline: number;
  readonly signal: AbortSignal;
  #binding?: GarminBinding;
  #callerSignal?: AbortSignal;

  constructor(
    authority: GarminAuthority,
    private readonly admission: GarminAdmission,
    readonly clock: GarminClock,
    limits: GarminLimits = GARMIN_FIXTURE_LIMITS,
    signal?: AbortSignal,
    admittedDeadline?: number,
  ) {
    if ((authority.category !== "workouts" && authority.category !== "dailyHealth") || !Number.isSafeInteger(authority.fence) || authority.fence < 1 ||
        ![authority.uid, authority.accountKey, authority.namespace, authority.policyVersion,
          authority.workerKey, authority.executionId].every(opaque)) throw new GarminFailure("input");
    for (const key of Object.keys(GARMIN_FIXTURE_LIMITS) as (keyof GarminLimits)[]) {
      if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > GARMIN_FIXTURE_LIMITS[key]) {
        throw new GarminFailure("input");
      }
    }
    this.authority = Object.freeze({ ...authority });
    this.limits = Object.freeze({ ...limits });
    const startedAt = clock.now();
    this.deadline = Math.min(startedAt + limits.durationMs, admittedDeadline ?? Infinity);
    if (!Number.isSafeInteger(this.deadline)) throw new GarminFailure("input");
    if (this.deadline <= startedAt) throw new GarminFailure("deadline");
    this.#callerSignal = signal;
    const expiry = AbortSignal.timeout(this.deadline - startedAt);
    this.signal = signal ? AbortSignal.any([expiry, signal]) : expiry;
  }

  guard(): void {
    if (this.#callerSignal?.aborted) throw new GarminFailure("cancelled");
    if (this.signal.aborted || !Number.isFinite(this.clock.now()) || this.clock.now() >= this.deadline) {
      throw new GarminFailure("deadline");
    }
  }

  // The operation's signal is also passed to the transport. The race bounds
  // waiting on adapters that have yet to acknowledge cancellation.
  async wait<T>(work: () => Promise<T>): Promise<T> {
    this.guard();
    let stop: () => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
      stop = () => {
        try {
          this.guard();
        } catch (error) {
          reject(error);
        }
      };
      this.signal.addEventListener("abort", stop, { once: true });
    });
    try {
      const result = await Promise.race([work(), aborted]);
      this.guard();
      return result;
    } finally {
      this.signal.removeEventListener("abort", stop);
    }
  }

  async state<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await this.wait(work);
    } catch (error) {
      this.guard();
      if (error instanceof GarminFailure) throw new GarminFailure(error.code, error.nextAttemptAt);
      throw new GarminFailure("state");
    }
  }

  async check(): Promise<GarminBinding> {
    const scope = this.authority;
    const snapshot = await this.state(() => this.admission.inspect(scope));
    const binding = assertGarminAdmission(scope, snapshot, this.clock.now(), this.#binding);
    this.#binding ??= Object.freeze({
      uid: scope.uid, accountKey: scope.accountKey, namespace: scope.namespace, category: scope.category,
      credentialVersion: binding.credentialVersion, claimKeyVersion: binding.claimKeyVersion,
    });
    return this.#binding;
  }

  async debit(binding: GarminBinding, amount: Partial<GarminUsage>): Promise<GarminUsage> {
    const used = await this.state(() => this.admission.debit(this.authority, binding, this.deadline, this.limits, amount));
    if (!used) {
      await this.check();
      throw new GarminFailure("budget");
    }
    return used;
  }
}
