// Offline only. Pass already-authorized, exact Firestore batch rows in memory; no reads,
// fetches, logs, or secret handling here. A proof never authorizes an object operation.
import { createHash } from "node:crypto";
import { PRIVATE_IMPORT_TARGET, privateImportObjectKey, privateImportPriorDigest, validPrivateRetryPredecessor,
  type ImportPin, type Receipt, type Witness } from "./durableImport.mts";
import { decodePrivateImportFirestoreDoc } from "./durableImportFirestore.mts";
import type { AcquisitionBudgetRow } from "./durableImportBudget.mts";

type RemoteDoc = Parameters<typeof decodePrivateImportFirestoreDoc>[0];
type Row = Readonly<{ found?: RemoteDoc; missing?: string }>;
const failure = () => Error("Private retry predecessor proof is unavailable");

export function preparePrivateImportRetryProof(next: ImportPin, rows: unknown, priorObjectKey: string, now: number) {
  try {
    if (!next || !/^[A-Za-z0-9_-]{1,128}$/.test(next.owner) || !Array.isArray(rows) || rows.length !== 4) throw failure();
    const b = "projects/" + PRIVATE_IMPORT_TARGET.project + "/databases/" + PRIVATE_IMPORT_TARGET.database + "/documents";
    const root = b + "/garminPrivateImportOwners/" + createHash("sha256").update(next.owner).digest("hex") + "/oneTime/";
    const expected = ["receipt", "dispatch", "publication", "acquisitionBudget"].map(n => root + n);
    const docs = new Map<string, RemoteDoc | undefined>();
    for (const r of rows as Row[]) {
      const name = r.found?.name ?? r.missing;
      if (typeof name !== "string" || !expected.includes(name) || docs.has(name) ||
          Boolean(r.found) === Boolean(r.missing)) throw failure();
      docs.set(name, r.found);
    }
    const read = <T,>(i: number) => {
      const doc = docs.get(expected[i]);
      return doc ? decodePrivateImportFirestoreDoc<T>(doc) : undefined;
    };
    const prior = [read<Receipt>(0), read<ImportPin>(1), read<Witness>(2), read<AcquisitionBudgetRow>(3)] as const;
    if (!prior[0] || privateImportObjectKey(prior[0].data.pin) !== priorObjectKey) throw failure();
    const proof = { priorSnapshotDigest: privateImportPriorDigest(prior), priorObjectKey };
    if (!validPrivateRetryPredecessor(next, proof, prior, now)) throw failure();
    return Object.freeze(proof);
  } catch { throw failure(); }
}
