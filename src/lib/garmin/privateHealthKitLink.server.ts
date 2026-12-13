import { createHmac } from "node:crypto";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import { garminClaimAlias } from "./canonicalClaims";
import { opaque, sameScope, type GarminScope } from "./execution";
import { activityId, type GarminActivityId } from "./providerResponses";

const CONNECT = "com.garmin.connect.mobile";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
type Owner = Readonly<{ uid: string; email?: string; emailVerified: boolean }>;
type Pair = Readonly<{ activityId: string; healthKitId: string }>;
type ExactPair = Readonly<{ activityId: GarminActivityId; healthKitId: string }>;
type Metrics = Readonly<{ startMs: number; endMs: number; distanceM: number }>;
type NativeEvidence = Metrics & Readonly<{
  uid: string;
  healthKitId: string;
  source: "healthkit";
  sourceBundle: string;
  sport: "running";
  /** Trusted revision covers source AND dependent associations/overrides (including absences and nulls). */
  revision: string;
}>;
type DirectEvidence = Metrics & Readonly<{
  scope: GarminScope;
  activityId: GarminActivityId;
  source: "direct-garmin";
  sport: "running";
  revision: string;
}>;
type Head = Readonly<{ revision: number; claim: string | null }>;
type Journal = Readonly<{
  action: "link" | "undo";
  request: string;
  account: string;
  claim: string;
  healthKitId: string;
  revision: number;
}>;

export interface PrivateHealthKitLinkTx {
  /** Active private account binding verified by a trusted server authority. */
  account(): GarminScope | undefined;
  /** Read from verified private import evidence, never a public/caller-supplied workout projection. */
  direct(scope: GarminScope, id: GarminActivityId): DirectEvidence | undefined;
  /** Read independently verified native-writer evidence, never a user-editable Firestore row alone. */
  native(id: string): NativeEvidence | undefined;
  /** Owner-wide (not account scoped), keyed by case-normalized UUID only. */
  head(normalizedHealthKitId: string): Head | undefined;
  /** Account-scoped reverse index across all canonical IDs, including aliases managed by the adapter. */
  healthKitId(claim: string): string | undefined;
  journal(operation: string): Journal | undefined;
  /** Update both indices and write the immutable journal atomically; null claim clears only link metadata. */
  write(operation: string, normalizedHealthKitId: string, before: Head, after: Head, journal: Journal): void;
}

export interface PrivateHealthKitLinkStore {
  /** Trusted private adapter: isolate by owner, compare every read (including absences) at commit,
   * retry on conflicts, and roll back on throw. Never update a workout or its associations. */
  transact<T>(ownerUid: string, run: (tx: PrivateHealthKitLinkTx) => T): Promise<T>;
}

type Review = Readonly<{
  status: "review";
  review: string;
  healthKit: Metrics;
  garmin: Metrics;
}>;
type Failure = { status: "denied" | "unavailable" | "conflict" | "stale" };
// A replay is an operation receipt, not a claim about current linkage.
type Decision = { status: "linked" | "undone" | "replayed"; revision: number } | Failure;

export function createPrivateHealthKitLink(deps: {
  store: PrivateHealthKitLinkStore;
  /** Server-verified Firebase session; do not accept a UID or claims from the request body. */
  owner: () => Promise<Owner | null>;
  /** Dedicated stable private key. Do not rotate without migrating both indices. */
  key: Uint8Array;
}) {
  const key = Buffer.from(deps.key);
  if (key.length < 32) throw new Error("Private link key unavailable");
  const hash = (parts: readonly unknown[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");

  function exact(pair: Pair): ExactPair | undefined {
    if (!pair || typeof pair.healthKitId !== "string" || !uuid.test(pair.healthKitId)) return;
    try { return { activityId: activityId(pair.activityId), healthKitId: pair.healthKitId }; } catch { return; }
  }

  async function perform<T>(run: (owner: Owner, tx: PrivateHealthKitLinkTx) => T): Promise<T | Failure> {
    try {
      const owner = await deps.owner();
      if (!owner || !opaque(owner.uid) || !isAuthorizedTrainingUser(owner.email, owner.emailVerified)) {
        return { status: "denied" };
      }
      return await deps.store.transact(owner.uid, tx => run(owner, tx));
    } catch { return { status: "unavailable" }; }
  }

  const account = (owner: Owner, tx: PrivateHealthKitLinkTx) => {
    const scope = tx.account();
    return scope?.uid === owner.uid && scope.category === "workouts" &&
      opaque(scope.accountKey) && opaque(scope.namespace) ? scope : undefined;
  };
  // Account identity, not a worker/fixture namespace, carries uniqueness across rebinding.
  const claimFor = (scope: GarminScope, id: GarminActivityId) =>
    garminClaimAlias({ ...scope, namespace: "private-healthkit-link" }, id, "v1", key);

  const empty = { revision: 0, claim: null } satisfies Head;
  const validHead = (head: Head) => Number.isSafeInteger(head.revision) && head.revision >= 0 &&
    head.revision < Number.MAX_SAFE_INTEGER && (head.claim === null || digest.test(head.claim));
  function candidate(owner: Owner, tx: PrivateHealthKitLinkTx, pair: ExactPair) {
    const scope = account(owner, tx);
    if (!scope) return;
    const claim = claimFor(scope, pair.activityId);
    const nativeKey = pair.healthKitId.toLowerCase();
    const native = tx.native(pair.healthKitId);
    const direct = tx.direct(scope, pair.activityId);
    if (!native || !direct || native.uid !== owner.uid || native.healthKitId !== pair.healthKitId ||
        native.source !== "healthkit" || native.sourceBundle !== CONNECT || native.sport !== "running" ||
        direct.source !== "direct-garmin" || direct.sport !== "running" || direct.activityId !== pair.activityId ||
        !sameScope(scope, direct.scope) || !opaque(native.revision) || !opaque(direct.revision)) return;
    const valid = (m: Metrics) => Number.isSafeInteger(m.startMs) && m.startMs > 0 &&
      Number.isSafeInteger(m.endMs) && m.endMs > m.startMs && Number.isFinite(m.distanceM) && m.distanceM > 0;
    // Conservative review eligibility, never automatic identity. Don't conflate timer and elapsed time.
    if (!valid(native) || !valid(direct) || Math.abs(native.startMs - direct.startMs) > 5_000 ||
        Math.abs(native.endMs - direct.endMs) > 30_000 ||
        Math.abs(native.distanceM - direct.distanceM) > Math.min(100, direct.distanceM * 0.02)) return;
    const head = tx.head(nativeKey) ?? empty;
    if (!validHead(head)) return;
    const reverse = tx.healthKitId(claim);
    const summary = ({ startMs, endMs, distanceM }: Metrics): Metrics => ({ startMs, endMs, distanceM });
    return { claim, nativeKey, head, healthKit: summary(native), garmin: summary(direct), conflict: head.claim !== null || reverse !== undefined,
      review: hash([owner.uid, claim, scope.namespace, pair.healthKitId, head.revision, head.claim, reverse ?? null,
        native.revision, native.startMs, native.endMs, native.distanceM,
        direct.revision, direct.startMs, direct.endMs, direct.distanceM]) };
  }

  return {
    async preview(input: Pair): Promise<Review | Failure> {
      const pair = exact(input);
      if (!pair) return { status: "denied" };
      return perform((owner, tx) => {
        const found = candidate(owner, tx, pair);
        return !found ? { status: "unavailable" } : found.conflict ? { status: "conflict" } :
          { status: "review", review: found.review, healthKit: found.healthKit, garmin: found.garmin };
      });
    },
    async link(input: Pair & { operation: string; review: string; confirmed: true }): Promise<Decision> {
      const pair = exact(input);
      if (!pair || input.confirmed !== true || !opaque(input.operation) || (typeof input.review !== "string" || !digest.test(input.review))) {
        return { status: "denied" };
      }
      const { operation, review } = input;
      return perform((owner, tx) => {
        const scope = account(owner, tx);
        if (!scope) return { status: "denied" };
        const claim = claimFor(scope, pair.activityId);
        const request = hash(["link", claim, pair.healthKitId, review]);
        const previous = tx.journal(operation);
        if (previous) return previous.request === request ? { status: "replayed", revision: previous.revision } :
          { status: "conflict" };
        const found = candidate(owner, tx, pair);
        if (!found) return { status: "stale" };
        if (found.conflict) return { status: "conflict" };
        if (found.review !== review) return { status: "stale" };
        const revision = found.head.revision + 1;
        tx.write(operation, found.nativeKey, found.head, { revision, claim },
          { action: "link", request, account: hash([scope.accountKey]), claim, healthKitId: pair.healthKitId, revision });
        return { status: "linked", revision };
      });
    },
    async undo(input: { operation: string; linkOperation: string; expectedRevision: number; confirmed: true }): Promise<Decision> {
      if (!input || input.confirmed !== true || !opaque(input.operation) || !opaque(input.linkOperation) ||
          input.operation === input.linkOperation || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
        return { status: "denied" };
      }
      const { operation, linkOperation, expectedRevision } = input;
      return perform((owner, tx) => {
        const scope = account(owner, tx);
        const original = tx.journal(linkOperation);
        if (!scope || original?.action !== "link" || original.revision !== expectedRevision ||
            original.account !== hash([scope.accountKey])) return { status: "stale" };
        const request = hash(["undo", linkOperation, expectedRevision, scope.accountKey]);
        const previous = tx.journal(operation);
        if (previous) return previous.request === request ? { status: "replayed", revision: previous.revision } :
          { status: "conflict" };
        const nativeKey = original.healthKitId.toLowerCase();
        const head = tx.head(nativeKey);
        if (!head || !validHead(head) || head.claim !== original.claim || head.revision !== expectedRevision ||
            tx.healthKitId(original.claim) !== nativeKey) return { status: "stale" };
        const revision = head.revision + 1;
        tx.write(operation, nativeKey, head, { revision, claim: null },
          { action: "undo", request, account: original.account, claim: original.claim, healthKitId: original.healthKitId, revision });
        return { status: "undone", revision };
      });
    },
  };
}
