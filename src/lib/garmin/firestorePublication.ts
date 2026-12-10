import { Timestamp, type DocumentReference, type Transaction } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import type { HealthWorkout } from "@/types/healthWorkout";
import type {
  GarminCanonicalState, GarminCanonicalTransaction, GarminClaim, GarminPublicationHead, GarminPublicationJob,
  GarminPublicationJournal, HistoricalAssessment,
} from "./canonicalState";
import type { GarminCandidateReceipt } from "./discovery";
import { GarminFailure, sameScope } from "./execution";
import { createGarminFirestoreAccess, ensureGarminState, garminDocumentId, garminFirestoreData, garminHashId,
  type GarminFirestoreConfig } from "./firestoreState";
import { activityId, type GarminActivityId } from "./providerResponses";
import type { GarminStagingContext, GarminStagingManifest } from "./staging";

export type PrivateWorkoutProjection = { claimKey: string; head: GarminPublicationHead; recomputeRevision: number };
type TransactionRead = <T>(ref: DocumentReference) => T | undefined;
type Config = GarminFirestoreConfig & {
  authorize(context: GarminStagingContext): Promise<boolean>;
  publicationAcknowledged?(times: { authorizedAt: number; acknowledgedAt: number }): void;
  /** The scanner must read bounded history and every owner-state dependency in the same transaction. */
  history(read: TransactionRead, id: GarminActivityId): HistoricalAssessment;
  nativeWorkout(read: TransactionRead, id: string): HealthWorkout | undefined;
};

export function reviveGarminDates<T>(data: unknown): T {
  function revive(value: unknown): unknown {
    if (value instanceof Timestamp) return value.toDate();
    if (Array.isArray(value)) return value.map(revive);
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, revive(field)]));
    }
    return value;
  }
  return revive(data) as T;
}

class PendingRead {
  constructor(readonly ref: DocumentReference) {}
}

type Mutation = (tx: Transaction, authorizedAt: number) => void;
const maxReads = 96;

/** Executes the existing synchronous canonical transaction contract. A cold
 * read replays the pure callback, buffering writes until all reads are known.
 * Domain allocation inputs must be stable for every replay of the callback. */
export function createGarminFirestorePublication(config: Config): GarminCanonicalState & {
  prepare(context: GarminStagingContext, key: string, value: GarminPublicationJob): Promise<boolean>;
} {
  const access = createGarminFirestoreAccess(config, "publication");
  const claim = (key: string) => access.doc(`activityMappings/${garminHashId(key)}`);
  const alias = (key: string) => access.doc(`activityMappings/alias-${garminHashId(key)}`);
  const projection = (id: string) => access.doc(`workouts/${garminDocumentId(id)}`);
  const workoutClaim = (id: string) => access.doc(`workoutClaims/${garminDocumentId(id)}`);
  const suppression = (id: string) => access.doc(`workoutSuppressions/${garminDocumentId(id)}`);
  const publicationJob = (key: string) => access.doc(`publicationJobs/${garminHashId(key)}`);
  const journal = (key: string) => access.doc(`publicationJournal/${garminHashId(key)}`);

  async function authorize(context: GarminStagingContext) {
    access.scoped(context.scope);
    if (await config.authorize(context) !== true) throw new GarminFailure("policy");
  }

  return {
    async prepare(context, key, value) {
      await authorize(context);
      return access.mutate(context, async tx => {
        access.scoped(value.scope);
        const { policyVersion, workerKey, fence } = context.authority;
        ensureGarminState(value.policyVersion === policyVersion && value.workerKey === workerKey && value.fence === fence &&
          Number.isSafeInteger(value.expectedRevision) && value.expectedRevision >= 0 && activityId(value.activityId));
        const ref = publicationJob(key);
        const existing = await tx.get(ref);
        const data = garminFirestoreData(value);
        if (existing.exists) return isDeepStrictEqual(existing.data(), data);
        tx.create(ref, data);
        return true;
      });
    },
    async transact(context, work) {
      await authorize(context);
      const attempt = await access.mutate(context, async (tx, { snapshot, claimKeyVersions, lease }, authorizeAttempt) => {
        const reads = new Map<string, unknown>();
        const read: TransactionRead = ref => {
          if (!reads.has(ref.path)) throw new PendingRead(ref);
          return structuredClone(reads.get(ref.path)) as never;
        };
        const canonicalClaim = (key: string) => {
          const row = read<GarminClaim>(claim(key));
          if (row && !sameScope(row.scope, context.scope)) throw new GarminFailure("account");
          return row;
        };

        for (;;) {
          authorizeAttempt();
          const writes: Mutation[] = [];
          let wroteJournal = false;
          const canonical: GarminCanonicalTransaction = {
            admission: () => snapshot,
            claimKeyVersions: () => claimKeyVersions ?? [],
            resolveAlias: key => read<{ key: string }>(alias(key))?.key,
            getClaim: canonicalClaim,
            workoutClaim: id => read<{ key: string }>(workoutClaim(id))?.key,
            getHistoricalWorkout: id => config.nativeWorkout(read, id),
            getDiscoveryReceipt: (id, receipt) => {
              if (!lease.discoveryJobKey || id !== receipt.activityId) return;
              return read<{ receipt: GarminCandidateReceipt }>(access.candidate(lease.discoveryJobKey, id))?.receipt;
            },
            assessHistory: id => config.history(read, id),
            getJob: key => read<GarminPublicationJob>(publicationJob(key)),
            getManifest: generation => read<GarminStagingManifest>(access.doc(`stagedGenerations/${garminHashId(generation)}`)),
            getHead: key => {
              const current = canonicalClaim(key);
              if (!current) return;
              const row = read<PrivateWorkoutProjection>(projection(current.workoutId));
              ensureGarminState(!row || row.claimKey === key);
              return row?.head;
            },
            getJournal: key => read<GarminPublicationJournal>(journal(key)),
            suppressedBy: id => read<{ key: string }>(suppression(id))?.key,
            createClaim: value => {
              access.scoped(value.scope);
              writes.push(inner => inner.create(claim(value.canonicalKey), garminFirestoreData(value)));
              writes.push(inner => inner.create(workoutClaim(value.workoutId), { key: value.canonicalKey }));
            },
            createAlias: (key, canonicalKey) => { writes.push(inner => inner.create(alias(key), { key: canonicalKey })); },
            putHead: (current, before, after) => {
              access.scoped(current.scope);
              const ref = projection(current.workoutId);
              const existing = read<PrivateWorkoutProjection>(ref);
              ensureGarminState((existing?.head.revision ?? 0) === before.revision && (!existing ||
                existing.claimKey === current.canonicalKey && isDeepStrictEqual(existing.head, before)) &&
                after.revision === before.revision + 1);
              const oldMembers = new Set(before.content?.suppressedIds);
              const newMembers = new Set(after.content?.suppressedIds);
              for (const id of oldMembers) {
                const ref = suppression(id);
                ensureGarminState(read<{ key: string }>(ref)?.key === current.canonicalKey);
                if (!newMembers.has(id)) writes.push(inner => inner.delete(ref));
              }
              for (const id of newMembers) {
                if (oldMembers.has(id)) continue;
                const ref = suppression(id);
                ensureGarminState(!read(ref));
                writes.push(inner => inner.create(ref, { key: current.canonicalKey }));
              }
              writes.push(inner => inner.set(ref, garminFirestoreData({ claimKey: current.canonicalKey, head: after,
                recomputeRevision: after.revision }), { mergeFields: ["claimKey", "head", "recomputeRevision"] }));
            },
            createJournal: (key, value) => {
              wroteJournal = true;
              if (lease.trackedDispatch && value.job.action === "publish") {
                const execution = access.executionReceipt(lease.executionId);
                const receipt = read<{ state: string; fence: number }>(execution);
                ensureGarminState(receipt?.state === "running" && receipt.fence === lease.fence && lease.discoveryJobKey);
                const candidate = access.candidate(lease.discoveryJobKey, value.job.activityId);
                ensureGarminState(read<{ state: string }>(candidate)?.state === "queued");
                // Resume can identify a committed publication even if the worker
                // never got its acknowledgement or never updated overall status.
                writes.push(inner => inner.update(execution, { published: true }));
                writes.push(inner => inner.update(candidate, { state: "published" }));
              }
              writes.push((inner, authorizedAt) => inner.create(journal(key), garminFirestoreData({ ...value, authorizedAt })));
            },
          };
          try {
            const result = work(canonical);
            const authorizedAt = authorizeAttempt();
            writes.forEach(apply => apply(tx, authorizedAt));
            return { result, journalAuthorizedAt: wroteJournal ? authorizedAt : undefined };
          } catch (error) {
            if (!(error instanceof PendingRead) || reads.size >= maxReads) throw error;
            reads.set(error.ref.path, reviveGarminDates((await tx.get(error.ref)).data()));
          }
        }
      });
      if (attempt.journalAuthorizedAt !== undefined) {
        config.publicationAcknowledged?.({ authorizedAt: attempt.journalAuthorizedAt, acknowledgedAt: config.now() });
      }
      return attempt.result;
    },
  };
}
