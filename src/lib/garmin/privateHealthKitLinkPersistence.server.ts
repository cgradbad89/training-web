import { createHash } from "node:crypto";
import { opaque } from "./execution";
import type { PrivateHealthKitLinkStore, PrivateHealthKitLinkTx } from "./privateHealthKitLink.server";

const root = "projects/malignant-metro/databases/training-garmin-private/documents";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = /^[a-f0-9]{64}$/;
type Head = Parameters<PrivateHealthKitLinkTx["write"]>[3];
type Journal = Parameters<PrivateHealthKitLinkTx["write"]>[4];
type Snapshot = Readonly<{ name: string; version: string; fields: unknown }>;
type Change = Readonly<{ name: string; expectedVersion: string | null; fields: object | null }>;

export interface PrivateLinkDocumentTransaction {
  get(name: string): Promise<Snapshot | null>;
  /** Must atomically commit all changes or none, comparing ALL prior get reads
   * (including absences); null version means create-only, null fields mean delete. */
  finish(changes: readonly Change[]): Promise<void>;
}

export interface PrivateLinkDocuments {
  /** Begin one read-write transaction, including automatic conflict retry with
   * fresh reads. Abort on throw; never retry an uncertain commit generically. */
  transact<T>(run: (tx: PrivateLinkDocumentTransaction) => Promise<T>): Promise<T>;
}

export interface PrivateLinkEvidence {
  /** These synchronous decoders must independently authenticate and bind the private
   * evidence to the expected IDs. Merely parsing a user-written document is unsafe. */
  verifyAccount(fields: unknown, uid: string): ReturnType<PrivateHealthKitLinkTx["account"]>;
  verifyNative(fields: unknown, uid: string, id: string): ReturnType<PrivateHealthKitLinkTx["native"]>;
  verifyDirect(fields: unknown, ...identity: Parameters<PrivateHealthKitLinkTx["direct"]>): ReturnType<PrivateHealthKitLinkTx["direct"]>;
}

const hash = (...values: string[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const fail = () => new Error("Private workout-link transaction invalid");
const object = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw fail();
  return value as Record<string, unknown>;
};
const revision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
function readHead(snapshot: Snapshot | null): Head | undefined {
  if (!snapshot) return;
  const { revision: rev, claim } = object(snapshot.fields);
  if (!revision(rev) || (claim !== null && (typeof claim !== "string" || !digest.test(claim)))) throw fail();
  return { revision: rev, claim };
}
function readJournal(snapshot: Snapshot | null): Journal | undefined {
  if (!snapshot) return;
  const { action, request, account, claim, healthKitId, revision: rev } = object(snapshot.fields);
  if ((action !== "link" && action !== "undo") || typeof request !== "string" || !digest.test(request) ||
      typeof account !== "string" || !digest.test(account) || typeof claim !== "string" || !digest.test(claim) ||
      typeof healthKitId !== "string" || !uuid.test(healthKitId) || !revision(rev)) throw fail();
  return { action, request, account, claim, healthKitId, revision: rev };
}

class NeedRead {
  constructor(readonly name: string) {}
}

export function createPrivateHealthKitLinkPersistence(docs: PrivateLinkDocuments, evidence: PrivateLinkEvidence): PrivateHealthKitLinkStore {
  return {
    transact<T>(uid: string, run: (tx: PrivateHealthKitLinkTx) => T) {
      if (!opaque(uid)) throw fail();
      const owner = root + "/garminPrivateLinkOwners/" + hash("owner-v1", uid);
      return docs.transact(async physical => {
        const cache = new Map<string, Snapshot | null>();
        const read = (name: string): Snapshot | null => {
          if (!cache.has(name)) throw new NeedRead(name);
          return cache.get(name) ?? null;
        };
        const headName = (id: string) => {
          if (!uuid.test(id) || id !== id.toLowerCase()) throw fail();
          return owner + "/nativeHeads/" + id;
        };
        const reverseName = (claim: string) => {
          if (!digest.test(claim)) throw fail();
          return owner + "/reverseClaims/" + claim;
        };
        const journalName = (op: string) => {
          if (!opaque(op)) throw fail();
          return owner + "/journal/" + hash("operation-v1", op);
        };
        const reverseId = (snapshot: Snapshot | null) => {
          if (!snapshot) return;
          const id = object(snapshot.fields).healthKitId;
          if (typeof id !== "string" || !uuid.test(id) || id !== id.toLowerCase()) throw fail();
          return id;
        };

        // The core callback is synchronous and pure except for staging a single
        // write. Resume it on the same Firestore snapshot when it needs a new read.
        for (let i = 0; i < 12; i++) {
          let changes: readonly Change[] = [];
          let result: T;
          try {
            result = run({
              account() {
                const snapshot = read(owner + "/authority/account");
                return snapshot ? evidence.verifyAccount(snapshot.fields, uid) : undefined;
              },
              direct(scope, activityId) {
                if (scope.uid !== uid || !opaque(scope.accountKey) || !opaque(scope.namespace) || scope.category !== "workouts") throw fail();
                const snapshot = read(owner + "/verifiedDirect/" + hash("direct-v1", scope.accountKey, scope.namespace, activityId));
                return snapshot ? evidence.verifyDirect(snapshot.fields, scope, activityId) : undefined;
              },
              native(healthKitId) {
                if (!uuid.test(healthKitId)) throw fail();
                const snapshot = read(owner + "/verifiedNative/" + healthKitId.toLowerCase());
                return snapshot ? evidence.verifyNative(snapshot.fields, uid, healthKitId) : undefined;
              },
              head: id => readHead(read(headName(id))),
              healthKitId: claim => reverseId(read(reverseName(claim))),
              journal: op => readJournal(read(journalName(op))),
              write(op, id, before, after, journal) {
                if (changes.length || !revision(after.revision) || after.revision !== before.revision + 1 ||
                    journal.revision !== after.revision || journal.healthKitId.toLowerCase() !== id) throw fail();
                const name = headName(id);
                const reverse = reverseName(journal.claim);
                const log = journalName(op);
                const current = read(name);
                const currentHead = readHead(current);
                const currentReverse = read(reverse);
                if (read(log) || (currentHead?.revision ?? 0) !== before.revision ||
                    (currentHead?.claim ?? null) !== before.claim) throw fail();
                const linking = journal.action === "link" && before.claim === null && after.claim === journal.claim && !currentReverse;
                const undoing = journal.action === "undo" && before.claim === journal.claim && after.claim === null &&
                  reverseId(currentReverse) === id;
                if (!linking && !undoing) throw fail();
                changes = [
                  { name, expectedVersion: current?.version ?? null, fields: after },
                  { name: reverse, expectedVersion: currentReverse?.version ?? null, fields: linking ? { healthKitId: id } : null },
                  { name: log, expectedVersion: null, fields: journal },
                ];
              },
            });
          } catch (error) {
            if (!(error instanceof NeedRead) || cache.has(error.name)) throw error;
            const snapshot = await physical.get(error.name);
            if (snapshot && (snapshot.name !== error.name || typeof snapshot.version !== "string" || !snapshot.version)) throw fail();
            cache.set(error.name, snapshot);
            continue;
          }
          await physical.finish(changes);
          return result;
        }
        throw fail();
      });
    },
  };
}
