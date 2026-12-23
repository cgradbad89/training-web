import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  decision, identifier, parseSummaryOperation, positive, replay, requireEvidence,
  type Decision, type SummaryLookup, type SummaryOperation, type SummaryOutcome,
} from "./nativeWorkoutReceipt.server.ts";

// Detached default-store contract only. No registration, transport or provider access.
type Session = Readonly<{ ownerID: string; epoch: string; policyRevision: number }>;
type Principal = Session & Readonly<{ email: string; emailVerified: boolean }>;
export type Scope = Readonly<{ ownerID: string; key: string; workoutID: string }>;
export type SummaryFacts = Readonly<{ startMs: number; endMs: number; activity: string }>;
type Decoded = SummaryFacts | { readonly reason: string };
type Parent = Readonly<{ ownerID: string; workoutID: string; generation: number; key: string }>;
export type Membership = Parent & SummaryFacts & Readonly<{ kind: "native" | "reservation" | "publication" }>;

export type Snapshot = Readonly<{
  scope: Scope;
  authoritative: boolean;
  complete: boolean;
  // Non-reusable owner fence covers all rows, absent keys and empty ranges.
  version: number;
  session: Session | null;
  historyRevision: number;
  // Issued by the server for a new parent, or the current generation for an existing one.
  generation: number;
  parent: Parent | null;
  prior: Decision | null;
  // Complete decision index for this owner and UUID, including non-contributing originals.
  decisionKeys: readonly string[];
  inventory: readonly Membership[];
}>;

export type Change = Readonly<{
  decision: Decision;
  create: Readonly<{ parent: Parent; membership: Membership; historyRevision: number }> | null;
}>;

export type AdmissionPorts<Context> = Readonly<{
  ownerID: string;
  ownerEmail: string;
  // Authenticate the server context and return verified token claims and session evidence.
  authenticate: (context: Context) => Promise<Principal | null>;
  // Only an explicit business exclusion can issue a rejection. Throw on uncertainty.
  decode: (bytes: Uint8Array, operation: SummaryOperation) => Decoded;
  store: {
    // One current, consistent owner snapshot. Null means proven absence only.
    readonly read: (scope: Scope) => Promise<Snapshot>;
    // Single-attempt atomic CAS. Revalidate the entire snapshot, including authority,
    // parent, generation, history and inventory fence. All inserts are create-only.
    readonly commit: (expected: Snapshot, change: Change) => Promise<"committed" | "conflict">;
  };
}>;

function validateInterval(row: SummaryFacts) {
  requireEvidence(identifier(row.activity) && Number.isSafeInteger(row.startMs) &&
    Number.isSafeInteger(row.endMs) && row.startMs < row.endMs);
}

function validateSnapshot(state: Snapshot, scope: Scope, principal: Principal) {
  requireEvidence(state.authoritative === true && state.complete === true &&
    isDeepStrictEqual(state.scope, scope) && positive(state.version) &&
    state.session?.ownerID === principal.ownerID && state.session.epoch === principal.epoch &&
    state.session.policyRevision === principal.policyRevision &&
    Number.isSafeInteger(state.historyRevision) && state.historyRevision >= 0 && positive(state.generation) &&
    Array.isArray(state.inventory));

  requireEvidence(Array.isArray(state.decisionKeys) &&
    state.decisionKeys.includes(scope.key) === (state.prior !== null));
  for (const key of state.decisionKeys) requireEvidence(typeof key === "string" && /^[a-f0-9]{64}$/.test(key));
  const parent = state.parent;
  if (parent !== null) {
    requireEvidence(parent.ownerID === scope.ownerID && parent.workoutID === scope.workoutID &&
      parent.generation === state.generation && identifier(parent.key));
  }
  const seen = new Set<string>();
  for (const row of state.inventory) {
    validateInterval(row);
    requireEvidence(row.ownerID === scope.ownerID && identifier(row.workoutID) && identifier(row.key) &&
      positive(row.generation) && ["native", "reservation", "publication"].includes(row.kind));
    if (row.kind !== "native") continue;
    requireEvidence(!seen.has(row.workoutID) && state.historyRevision > 0);
    seen.add(row.workoutID);
    if (row.workoutID === scope.workoutID) {
      requireEvidence(parent && parent.generation === row.generation && parent.key === row.key);
    }
    if (row.key === scope.key) requireEvidence(row.workoutID === scope.workoutID);
  }
  // An orphaned parent or lost receipt must never authorize a resubmission.
  requireEvidence(seen.has(scope.workoutID) === (parent !== null));
  if (parent?.key === scope.key) requireEvidence(state.prior !== null);
}

function plan(state: Snapshot, op: SummaryOperation, facts: Decoded): Change {
  // Empty history starts at zero. Non-contributing decisions observe a positive
  // floor of one without advancing history. The first effective write is revision one.
  const observe = (outcome: SummaryOutcome) => ({
    decision: decision(op, outcome, Math.max(1, state.historyRevision)), create: null,
  });
  if ("reason" in facts) return observe({ rejected: { reason: facts.reason } });
  const { startMs, endMs, activity } = facts;
  // Every class uses elapsed UTC [startMs, endMs). Preserve ambiguous native
  // replacements and protected Garmin slots even when the operation ID changes.
  if (state.parent || state.decisionKeys.length || state.inventory.some(row =>
    row.workoutID === op.workoutID || (startMs < row.endMs && row.startMs < endMs))) {
    return observe({ heldForReview: {} });
  }
  const { generation } = state;
  const historyRevision = state.historyRevision + 1;
  const parent = { ownerID: op.ownerID, workoutID: op.workoutID, key: state.scope.key, generation };
  return {
    decision: decision(op, { accepted: { generation } }, historyRevision),
    create: { parent, membership: { ...parent, kind: "native", startMs, endMs, activity }, historyRevision },
  };
}

export function createNativeWorkoutAdmission<Context>(ports: AdmissionPorts<Context>) {
  const { ownerID, ownerEmail, authenticate, decode, store } = ports;

  async function resolve(context: Context, input: unknown, submit: boolean): Promise<SummaryLookup> {
    try {
      const op = parseSummaryOperation(input);
      const principal = await authenticate(context);
      requireEvidence(principal && principal.emailVerified === true && identifier(ownerEmail) &&
        identifier(principal.email) && principal.email.trim().toLowerCase() === ownerEmail &&
        identifier(principal.epoch) && principal.ownerID === ownerID && ownerID === op.ownerID &&
        principal.policyRevision === op.policyRevision);
      const key = createHash("sha256").update(JSON.stringify(["native/v1", ownerID, op.operationID])).digest("hex");
      const scope = Object.freeze({ ownerID, key, workoutID: op.workoutID });
      const state = await store.read(scope);
      validateSnapshot(state, scope, principal);
      if (state.prior !== null) {
        // A historical receipt conveys no current detail repair authority.
        const receipt = replay(op, state.prior, state.historyRevision);
        if ("accepted" in receipt.outcome) {
          requireEvidence(receipt.historyRevision <= state.historyRevision);
          if (receipt.historyRevision === state.historyRevision) {
            requireEvidence(state.parent?.key === key && state.generation === receipt.outcome.accepted.generation);
          }
        } else {
          requireEvidence(state.parent?.key !== key);
        }
        return { kind: "found", receipt };
      }

      const facts = decode(Buffer.from(op.payload, "base64"), op);
      if (!("reason" in facts)) validateInterval(facts);
      const change = plan(state, op, facts);
      if (!submit) return { kind: "authoritativelyAbsent" };
      try {
        if (await store.commit(state, change) === "committed") {
          return { kind: "found", receipt: change.decision.receipt };
        }
      } catch {
        // A lost acknowledgement and an aborted commit are indistinguishable here.
      }
      // Resolve a concurrent winner or lost acknowledgement once, without retrying.
      const confirmed = await resolve(context, op, false);
      if (confirmed.kind === "found") return confirmed;
    } catch {
      // Authentication, decoding and storage failures are never business rejections.
    }
    return { kind: "unknown" };
  }

  return {
    submit: (context: Context, input: unknown) => resolve(context, input, true),
    lookup: (context: Context, input: unknown) => resolve(context, input, false),
  };
}
