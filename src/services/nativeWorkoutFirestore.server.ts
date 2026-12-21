import type { DocumentSnapshot, Firestore, Transaction } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import type { AdmissionPorts, Change, Membership, Scope, Snapshot } from "./nativeWorkoutAdmission.server";
import { positive, requireEvidence, type Decision } from "./nativeWorkoutReceipt.server";
import {
  canInsert, checkChange, checkDecision, inventory, maxPages, pageDigest, pageSize, sealControl,
  validateControl, validateOwner, validateScope, type Authority, type Control, type Page,
} from "./nativeWorkoutInventory.server";

type Store = AdmissionPorts<unknown>["store"] & {
  readonly insertReservation: (expected: Snapshot, authority: Authority, row: Membership) =>
    Promise<"committed" | "conflict">;
};

function stamp(doc: DocumentSnapshot) {
  if (!doc.exists) return null;
  const time = doc.updateTime;
  requireEvidence(time);
  return time.seconds + "." + time.nanoseconds;
}

// Disabled. The synthetic parent is deliberately unusable as a HealthKit projection.
// No client construction, bootstrap, default credentials or cross-database work here.
export function createNativeWorkoutFirestoreStore(db: Firestore, ownerID: string): Store {
  validateOwner(ownerID);
  requireEvidence(db.databaseId === "(default)" && "projectId" in db &&
    typeof db.projectId === "string" && /^demo-[a-z0-9-]+$/.test(db.projectId));
  const user = db.collection("users").doc(ownerID);
  const control = user.collection("nativeWorkoutControl").doc("current");
  const pages = user.collection("nativeWorkoutInventory");
  const receipts = user.collection("nativeWorkoutReceipts");
  const parents = user.collection("healthWorkouts");

  async function load(tx: Transaction, scope: Scope) {
    validateScope(scope, ownerID);
    const [head, parentDoc] = await tx.getAll(control, parents.doc(scope.workoutID));
    const c = head.data() as Control;
    validateControl(c, ownerID);
    const pageDocs = (await tx.get(pages.limit(maxPages + 1))).docs;
    const rows = inventory(c, pageDocs.map((doc, index) => {
      requireEvidence(doc.id === String(index).padStart(2, "0"));
      return doc.data() as Page;
    }));

    requireEvidence(!c.decisions.some(d => d.key === scope.key && d.workoutID !== scope.workoutID));
    const indexed = c.decisions.filter(d => d.workoutID === scope.workoutID);
    const decisionKeys = indexed.map(d => d.key);
    const keys = [...new Set([scope.key, ...decisionKeys])];
    const docs: DocumentSnapshot[] = [];
    // Read the requested key even on an index miss. Torn pairs are never absence.
    for (let i = 0; i < keys.length; i += pageSize) {
      docs.push(...await tx.getAll(...keys.slice(i, i + pageSize).map(key => receipts.doc(key))));
    }
    const bindings = new Map(indexed.map(d => [d.key, d.checksum]));
    const native = rows.find(row => row.kind === "native" && row.workoutID === scope.workoutID);
    const parent = native ? { ownerID, workoutID: native.workoutID, key: native.key, generation: native.generation } : null;
    requireEvidence(isDeepStrictEqual(parentDoc.data(), parent ? { ...parent, synthetic: true } : undefined));

    let prior: Decision | null = null;
    let accepted = false;
    requireEvidence(docs.length === keys.length);
    for (const [index, doc] of docs.entries()) {
      requireEvidence(doc.id === keys[index] && doc.exists === bindings.has(doc.id));
      if (!doc.exists) continue;
      const record = doc.data() as Decision;
      const receipt = checkDecision({ ...scope, key: doc.id }, record, c.historyRevision);
      requireEvidence(record.checksum === bindings.get(doc.id));
      if ("accepted" in receipt.outcome) {
        requireEvidence(!accepted && parent?.key === doc.id && parent.generation >= receipt.outcome.accepted.generation &&
          (receipt.historyRevision < c.historyRevision || receipt.outcome.accepted.generation === parent.generation));
        accepted = true;
      }
      if (doc.id === scope.key) prior = record;
    }
    requireEvidence(accepted === Boolean(parent));
    const session = { ownerID, epoch: c.epoch, policyRevision: c.policyRevision };
    const state: Snapshot = {
      scope, authoritative: true, complete: true, session, version: c.version,
      historyRevision: c.historyRevision, generation: parent?.generation ?? c.generation,
      parent, prior, decisionKeys, inventory: rows,
    };
    return { state, head, c, pageDocs, stamps: [head, parentDoc, ...pageDocs, ...docs].map(stamp) };
  }

  // Bind each read to its actual document versions, including same-value
  // recreations. The database transaction and shared control fence provide CAS.
  const reads = new WeakMap<Snapshot, (string | null)[]>();
  async function read(scope: Scope) {
    const target = structuredClone(scope);
    validateScope(target, ownerID);
    const { state, stamps } = await db.runTransaction(tx => load(tx, target), { readOnly: true });
    reads.set(state, stamps);
    return state;
  }

  type Request = { change: Change } | { authority: Authority; reservation: Membership };

  async function write(expected: Snapshot, request: Request): Promise<"committed" | "conflict"> {
    const stamps = reads.get(expected);
    if (!stamps) return "conflict";
    reads.delete(expected);
    const basis = structuredClone(expected);
    const plan = structuredClone(request);
    return db.runTransaction(async tx => {
      const current = await load(tx, basis.scope);
      const { state, head, c, pageDocs } = current;
      if (!isDeepStrictEqual(basis, state) || !isDeepStrictEqual(stamps, current.stamps)) return "conflict";
      requireEvidence(positive(c.version + 1) && head.updateTime);
      const decisions = [...c.decisions];
      const hashes = [...c.pages];
      let historyRevision = c.historyRevision;
      let addition: Membership | undefined;
      if ("change" in plan) {
        const { decision, create } = plan.change;
        checkChange(state, plan.change);
        decisions.push({ key: state.scope.key, workoutID: state.scope.workoutID, checksum: decision.checksum });
        addition = create?.membership;
        if (create) historyRevision = create.historyRevision;
      } else {
        if (!isDeepStrictEqual(state.session, plan.authority)) return "conflict";
        if (!canInsert(state, plan.reservation, "reservation")) return "conflict";
        addition = plan.reservation;
      }

      // Append to only the last page, or create the next page at a boundary.
      const index = Math.floor(c.count / pageSize);
      const page = addition && { ownerID, index, rows: [...state.inventory.slice(index * pageSize), addition] };
      if (page) hashes[index] = pageDigest(page);
      const next = sealControl({ ...c, version: c.version + 1, historyRevision, decisions,
        pages: hashes, count: c.count + (page ? 1 : 0) });
      validateControl(next, ownerID);

      if ("change" in plan) {
        const { decision, create } = plan.change;
        tx.create(receipts.doc(state.scope.key), decision);
        if (create) tx.create(parents.doc(state.scope.workoutID), { ...create.parent, synthetic: true });
      }
      if (page) {
        const previous = pageDocs[index];
        if (previous) tx.update(previous.ref, { ...page }, { lastUpdateTime: previous.updateTime });
        else tx.create(pages.doc(String(index).padStart(2, "0")), page);
      }
      tx.update(control, { ...next }, { lastUpdateTime: head.updateTime });
      return "committed";
    }, { maxAttempts: 1 });
  }

  return {
    read,
    commit: (expected, change) => write(expected, { change }),
    insertReservation: (expected, authority, reservation) => write(expected, { authority, reservation }),
  };
}
