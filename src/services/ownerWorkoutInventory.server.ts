import { isDeepStrictEqual } from "node:util";
import type { Firestore, Transaction } from "@google-cloud/firestore";
import { digest, requireR1 } from "@/lib/garmin/routineContracts.server";
import { createNativeWorkoutAdmission, type AdmissionPorts, type Membership, type Scope, type Snapshot } from "./nativeWorkoutAdmission.server";
import { checkChange, checkDecision, maxPages, pageSize, validateOwner, validateScope, type Authority } from "./nativeWorkoutInventory.server";
import { positive, type Decision } from "./nativeWorkoutReceipt.server";
import { decodeOwnerSummary, historicalRow, manualId, parentFacts } from "./ownerWorkoutParent.server";

type Row = Membership & { protectedEndMs?: number; binding?: string; settlement?: string; reservedThrough?: number };
type State = { version: number; history: number; lease: number; draining: number; rows: Row[]; decisions: string[] };
export type OwnerFence = Authority & {
  project: string;
  now(): number;
  current(): boolean;
  // An independent assertion about *all* clients, admin and privileged writers.
  exclusiveThrough(): number;
};
const capacity = pageSize * maxPages;
const end = (row: Row) => Math.max(row.endMs, row.protectedEndMs ?? 0);
const overlaps = (a: Row, b: Row) => a.startMs < end(b) && b.startMs < end(a);
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const hash = /^[a-f0-9]{64}$/;
export function inventoryConflicts(rows: readonly Row[]) {
  requireR1(rows.length <= capacity);
  const sorted = [...rows].sort((a,b) => a.startMs - b.startMs);
  const ids = new Set<string>();
  let longest: Row | undefined;
  for (const row of sorted) {
    if (longest && overlaps(longest, row)) {
      ids.add(longest.workoutID);
      ids.add(row.workoutID);
    }
    if (!longest || end(row) > end(longest)) longest = row;
  }
  return [...ids];
}

// Deliberately separate from D18's synthetic adapter. No SDK initialization,
// ambient credentials, inferred completeness or automatic seeding.
export function ownerWorkoutInventory(db: Firestore, fence: OwnerFence) {
  const { ownerID, epoch, policyRevision, project } = fence;
  const session = { ownerID, epoch, policyRevision };
  validateOwner(ownerID);
  requireR1(db.databaseId === "(default)" && "projectId" in db && db.projectId === project &&
    /^demo-[a-z0-9-]+$/.test(project) && positive(policyRevision) && /^[\w-]{1,128}$/.test(epoch));
  const user = db.doc("users/" + ownerID);
  const control = user.collection("ownerWorkoutControl").doc("current");
  const pages = user.collection("ownerWorkoutInventory");
  const parents = user.collection("healthWorkouts");
  const receipts = user.collection("ownerWorkoutReceipts");
  const overrides = user.collection("workoutOverrides");
  const single = { maxAttempts: 1 };
  function guard(through = 0) {
    const now = fence.now(), exclusive = fence.exclusiveThrough();
    requireR1(fence.current() === true && positive(now) && positive(exclusive) && exclusive > now && exclusive >= through);
    return now;
  }
  const page = (i: number) => pages.doc(String(i).padStart(2, "0"));
  function save(tx: Transaction, state: State, oldPages: number) {
    guard(state.lease);
    const { rows, ...rest } = state;
    requireR1(rows.length <= capacity && rest.decisions.length <= capacity && positive(rest.history) && positive(rest.version));
    const chunks: string[] = [];
    for (let i = 0; i < rows.length; i += pageSize) {
      const body = JSON.stringify(rows.slice(i, i + pageSize));
      tx.set(page(chunks.length), { body });
      chunks.push(digest(body));
    }
    for (let i = chunks.length; i < oldPages; i++) tx.delete(page(i));
    const body = JSON.stringify({ ...session, ...rest, count: rows.length, chunks });
    guard(state.lease);
    tx.set(control, { body, checksum: digest(body) });
  }
  async function scan(tx: Transaction) {
    const [head, inventory, history, decisions, edits] = await Promise.all([
      tx.get(control), tx.get(pages.limit(maxPages + 1)), tx.get(parents.limit(capacity + 1)),
      tx.get(receipts.limit(capacity + 1)), tx.get(overrides.limit(capacity + 1)),
    ]);
    requireR1(history.size <= capacity && inventory.size <= maxPages && decisions.size <= capacity && edits.size <= capacity);
    const durations = new Map<string,number>();
    for (const doc of edits.docs) {
      const d = doc.data();
      requireR1(d.workoutId === doc.id && d.userId === ownerID && typeof d.isExcluded === "boolean");
      if (d.durationSecondsOverride != null) {
        requireR1(positive(d.durationSecondsOverride) && d.durationSecondsOverride <= 86400);
        durations.set(doc.id,d.durationSecondsOverride);
      }
    }
    return { head, inventory, history, decisions, durations, edits };
  }
  async function load(tx: Transaction) {
    guard();
    const { head, inventory, history, decisions, durations, edits } = await scan(tx);
    const body = head.get("body");
    requireR1(head.exists && typeof body === "string" && head.get("checksum") === digest(body));
    const m = JSON.parse(body);
    requireR1(m.ownerID === ownerID && m.epoch === epoch && m.policyRevision === policyRevision &&
      positive(m.version) && positive(m.history) && [m.lease,m.draining].every(n => Number.isSafeInteger(n) && n >= 0) &&
      m.chunks.length === inventory.size && inventory.size === Math.ceil(m.count / pageSize) &&
      m.decisions.length === decisions.size);
    const rows: Row[] = inventory.docs.flatMap((doc,i) => {
      const body = doc.get("body");
      requireR1(doc.id === page(i).id && digest(body) === m.chunks[i]);
      const chunk = JSON.parse(body);
      requireR1(Array.isArray(chunk) && chunk.length === Math.min(pageSize,m.count - i * pageSize));
      return chunk;
    });
    const ids = new Map(rows.map(r => [r.workoutID, r]));
    requireR1(rows.length === m.count && new Set(rows.map(r => r.workoutID.toLowerCase())).size === rows.length &&
      new Set(rows.map(r => r.key)).size === rows.length && rows.filter(r => r.kind === "native").length === history.size);
    requireR1(edits.docs.every(doc => ids.has(doc.id) && ids.get(doc.id)?.kind !== "reservation"));
    for (const row of rows) {
      const duration = durations.get(row.workoutID);
      requireR1(row.protectedEndMs === (duration ? row.startMs + duration * 1000 : undefined));
      requireR1(row.ownerID === ownerID && positive(row.generation) && row.generation <= m.version &&
        hash.test(row.key) && positive(row.startMs) && positive(row.endMs) && row.startMs < row.endMs);
      if (row.protectedEndMs !== undefined) requireR1(positive(row.protectedEndMs) && row.protectedEndMs > row.startMs);
      if (row.kind !== "native") requireR1((row.kind === "reservation" || row.kind === "publication") &&
        row.binding && hash.test(row.binding) && positive(row.reservedThrough) && row.reservedThrough >= row.endMs &&
        (row.kind === "reservation" ? !row.settlement : row.settlement && hash.test(row.settlement)));
    }
    for (const doc of history.docs) {
      const row = ids.get(doc.id), data = doc.data();
      const facts = parentFacts(doc.id, data);
      requireR1(row?.kind === "native" && row.activity === facts.activity &&
        row.startMs === facts.startMs && row.endMs === facts.endMs);
    }
    const records = new Map<string, Decision>();
    for (const doc of decisions.docs) {
      const d = doc.data() as Decision;
      const workoutID = d.original.workoutID;
      const receipt = checkDecision({ ownerID, key: doc.id, workoutID }, d, m.history);
      requireR1(receipt.policyRevision === policyRevision);
      if ("accepted" in receipt.outcome) {
        const row = ids.get(workoutID);
        requireR1(row?.kind === "native" && row.key === doc.id && row.generation === receipt.outcome.accepted.generation);
      }
      records.set(doc.id, d);
    }
    requireR1(isDeepStrictEqual(m.decisions, [...records].map(([key,d]) => digest([key,d.checksum])).sort()));
    const state: State = { version: m.version, history: m.history, lease: m.lease, draining: m.draining,
      rows, decisions: m.decisions };
    return { state, records, size: inventory.size };
  }
  async function initialize(proof: { complete: true; expectedParents: number; authorized: () => boolean }) {
    return db.runTransaction(async tx => {
      guard();
      const { head, inventory, history, decisions, durations, edits } = await scan(tx);
      requireR1(!head.exists && inventory.empty && decisions.empty && proof.authorized() === true &&
        proof.complete === true && history.size === proof.expectedParents);
      const rows = history.docs.map(d => {
        const row = historicalRow(ownerID,d.id,d.data(),1);
        const duration = durations.get(d.id);
        return duration ? { ...row, protectedEndMs: row.startMs + duration * 1000 } : row;
      });
      const ids = new Set(rows.map(r => r.workoutID));
      requireR1(edits.docs.every(doc => ids.has(doc.id)));
      requireR1(new Set(rows.map(r => r.workoutID.toLowerCase())).size === rows.length);
      save(tx, { version: 1, history: 1, rows, decisions: [], lease: 0, draining: 0 }, 0);
      return inventoryConflicts(rows);
    }, single);
  }
  function changed(tx: Transaction, state: State, size: number) {
    requireR1(guard() >= state.lease);
    state.history++;
    state.version++;
    state.draining = 0;
    save(tx, state, size);
  }
  // A revoked stream may still have a buffered frame. Never shorten a granted
  // lease. Close renewal and require explicit resumption after safe expiry.
  async function drain() {
    return db.runTransaction(async tx => {
      const { state, size } = await load(tx);
      if (guard() >= state.lease) return true;
      state.draining = state.lease + 30000;
      save(tx,state,size);
      return false;
    },single);
  }
  async function view() {
    const { state, records } = await db.runTransaction(load, { readOnly: true });
    guard();
    const conflicts = inventoryConflicts(state.rows);
    const reviews = conflicts.length + [...records.values()].filter(d => "heldForReview" in d.receipt.outcome).length;
    return { ...state, reviews, conflicts };
  }
  async function lease(version: number, until: number, current: () => boolean) {
    await db.runTransaction(async tx => {
      const { state, size } = await load(tx);
      const now = guard(until);
      requireR1(state.version === version && now >= state.draining && now < until && until <= now + 20000 && current());
      state.lease = Math.max(until,state.lease);
      save(tx,state,size);
    },single);
  }
  async function reserve(slot: Omit<Row,"ownerID"|"kind"|"generation"|"reservedThrough">, current: () => boolean) {
    return db.runTransaction(async tx => {
      const { state, size } = await load(tx);
      requireR1(current() && !inventoryConflicts(state.rows).length && hash.test(slot.key) && slot.binding &&
        hash.test(slot.binding) && positive(slot.startMs) && positive(slot.endMs) && slot.endMs > slot.startMs &&
        slot.endMs - slot.startMs <= 21600000 && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(slot.workoutID));
      const row: Row = { ...slot, ownerID, kind: "reservation", generation: ++state.version, reservedThrough: slot.endMs };
      requireR1(!state.rows.some(r => sameId(r.workoutID,row.workoutID) || r.key === row.key || overlaps(r,row)));
      state.rows.push(row);
      save(tx,state,size);
      return row;
    },single);
  }
  async function promote(slot: Row, endMs: number, settlement: string, current: () => boolean) {
    return db.runTransaction(async tx => {
      const { state, size } = await load(tx);
      const i = state.rows.findIndex(r => r.key === slot.key);
      requireR1(current() && i >= 0 && hash.test(settlement) && positive(endMs) &&
        endMs > slot.startMs && endMs <= slot.endMs && !inventoryConflicts(state.rows).length);
      const next: Row = { ...slot, endMs, kind: "publication", settlement };
      if (isDeepStrictEqual(state.rows[i],next)) return;
      requireR1(slot.kind === "reservation" && isDeepStrictEqual(state.rows[i],slot));
      state.rows[i] = next;
      changed(tx,state,size);
    },single);
  }
  type Loaded = Awaited<ReturnType<typeof load>>;
  function snapshot({ state, records }: Loaded, scope: Scope): Snapshot {
    validateScope(scope,ownerID);
    const row = state.rows.find(r => r.workoutID === scope.workoutID && r.kind === "native");
    return { scope, session, authoritative: true, complete: true, version: state.version, historyRevision: state.history,
      generation: row?.generation ?? state.version + 1,
      parent: row ? { ...scope, generation: row.generation, key: row.key } : null,
      prior: records.get(scope.key) ?? null, inventory: state.rows.map(r => ({...r,endMs:end(r)})),
      decisionKeys: [...records].filter(([,d]) => d.original.workoutID === scope.workoutID).map(([k]) => k) };
  }
  function native<C>(ownerEmail: string, authenticate: AdmissionPorts<C>["authenticate"]) {
    return createNativeWorkoutAdmission<C>({ ownerID, ownerEmail, authenticate,
      decode: (bytes, op) => decodeOwnerSummary(bytes,op).facts,
      store: {
        read: scope => db.runTransaction(async tx => snapshot(await load(tx),scope), { readOnly: true }),
        commit: (expected, change) => db.runTransaction(async tx => {
          const loaded = await load(tx);
          const { state, size } = loaded;
          const { scope } = expected;
          if (!isDeepStrictEqual(snapshot(loaded,scope), expected)) return "conflict";
          checkChange(expected,change);
          const { original, checksum } = change.decision;
          const { parent, facts } = decodeOwnerSummary(Buffer.from(original.payload,"base64"),original);
          tx.create(receipts.doc(scope.key), change.decision);
          state.decisions.push(digest([scope.key,checksum]));
          state.decisions.sort();
          if (change.create) {
            const row = change.create.membership;
            requireR1(isDeepStrictEqual(row,{ ...change.create.parent, kind: "native", ...facts }) &&
              !state.rows.some(r => sameId(r.workoutID,row.workoutID)));
            tx.create(parents.doc(scope.workoutID), { ...parent, syncedAt: new Date(guard()) });
            state.rows.push(row);
            changed(tx,state,size);
          } else {
            state.version++;
            save(tx,state,size);
          }
          return "committed";
        },single),
      },
    });
  }
  // Called inside the same SDK transaction as parent, association and receipt
  // writes. The old interval stays protected until commit.
  async function edit(tx: Transaction, id: string, current: () => boolean) {
    const { state, size } = await load(tx);
    const previous = state.rows.find(r => sameId(r.workoutID,id));
    function allowed(next?: Row) {
      return current() && guard() >= state.lease && (!previous || previous.workoutID === id) &&
        previous?.kind !== "reservation" && !state.rows.some(r => r !== previous &&
          ((previous && overlaps(previous,r)) || (next && overlaps(next,r))));
    }
    return {
      previous, revision: state.version,
      manual(data: Record<string,unknown> | null) {
        const next = data && historicalRow(ownerID,id,{ ...data, workoutId: id },state.version + 1);
        if (!manualId.test(id) || (!previous && !next) || !allowed(next ?? undefined)) return false;
        state.rows = state.rows.filter(r => r !== previous);
        if (next) state.rows.push(next);
        changed(tx,state,size);
        return true;
      },
      override(seconds: number | null) {
        requireR1(previous && allowed());
        const next = { ...previous };
        if (seconds === null) delete next.protectedEndMs;
        else {
          requireR1(positive(seconds) && seconds <= 86400);
          next.protectedEndMs = previous.startMs + seconds * 1000;
        }
        requireR1(allowed(next));
        state.rows[state.rows.indexOf(previous)] = next;
        changed(tx,state,size);
      },
    };
  }
  return { db, session, guard, initialize, view, lease, drain, reserve, promote, native, edit };
}
export type OwnerInventory = ReturnType<typeof ownerWorkoutInventory>;
