import { raceWorkoutIds, type RemovedRun } from "@/utils/appleRunReplacement";
import { stripUndefined } from "@/utils/stripUndefined";
import { deriveGarminZones } from "@/lib/garmin/d27HrZones.server";
import { deriveGarminHrDrift } from "@/lib/garmin/d27HrDrift.server";
import { deriveMetrics, type VerifiedMetricsInput } from "@/lib/garmin/d27Metrics.server";
import { qualifyGarminWorkout, type GarminWire } from "@/utils/garminWorkout";
import { matchesPublication, type StoredDetail } from "@/lib/garmin/d27Detail.server";
import { isBackfillKind } from "@/lib/garmin/activityKinds";
import { runBackfillFloor, runLimits } from "@/lib/garmin/runLimits";
import { routineEasternDay } from "@/lib/garmin/routineManualAdmission.server";
import { cutoff } from "@/lib/garmin/scheduledSync.server";
import { isDeepStrictEqual } from "node:util";
import type { Firestore, Transaction } from "@google-cloud/firestore";
import { requireOwnerAuthority, type OwnerAuthority } from "@/lib/garmin/routineOwnerAuthority.server";
import { verifySeal } from "@/lib/garmin/routineIssuer.server";
import { digest, requireR1, type Signed } from "@/lib/garmin/routineContracts.server";
import { createNativeWorkoutAdmission, type AdmissionPorts, type Membership, type Scope, type Snapshot } from "./nativeWorkoutAdmission.server";
import { checkChange, checkDecision, maxPages, pageSize, validateOwner, validateScope, type Authority } from "./nativeWorkoutInventory.server";
import { positive, type Decision } from "./nativeWorkoutReceipt.server";
import { decodeOwnerSummary, historicalRow, manualId, nativeId } from "./ownerWorkoutParent.server";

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
export function inventoryConflicts(rows: readonly Row[], allowExistingNativeOverlap = false) {
  requireR1(rows.length <= capacity);
  const sorted = [...rows].sort((a,b) => a.startMs - b.startMs);
  const ids = new Set<string>();
  let longest: Row | undefined, longestGarmin: Row | undefined;
  for (const row of sorted) {
    const prior = allowExistingNativeOverlap && row.kind === "native" ? longestGarmin : longest;
    if (prior && overlaps(prior, row)) {
      ids.add(prior.workoutID);
      ids.add(row.workoutID);
    }
    if (!longest || end(row) > end(longest)) longest = row;
    if (row.kind !== "native" && (!longestGarmin || end(row) > end(longestGarmin))) longestGarmin = row;
  }
  return [...ids];
}

// Deliberately separate from D18's synthetic adapter. No SDK initialization,
// ambient credentials, inferred completeness or automatic seeding.
export function ownerWorkoutInventory(db: Firestore, fence: OwnerFence) {
  requireR1(/^demo-[a-z0-9-]+$/.test(fence.project));
  return buildInventory(db, fence);
}

export type Initialization = {
  releaseHash: string; ownerUid: string; generation: number; expectedParents: number;
  expectedOverrides: number; inventoryHash: string; expiresMs: number;
};
const production = new WeakMap<object,OwnerAuthority>();
export function productionInventoryMatches(inventory: OwnerInventory, releaseHash: string) {
  const release = production.get(inventory);
  return release?.pins.releaseHash === releaseHash && release.context.enabled();
}

export function productionOwnerInventory(db: Firestore, authority: OwnerAuthority, approval?: Signed<Initialization>) {
  requireOwnerAuthority(authority);
  const { context, pins, exclusiveThrough } = authority;
  const result = buildInventory(db, {
    ownerID: pins.ownerUid, epoch: context.policy.epoch, policyRevision: pins.generation,
    project: "malignant-metro", now: context.now, current: context.enabled, exclusiveThrough,
  }, (rows, edits) => {
    requireOwnerAuthority(authority);
    requireR1(approval);
    const pin = verifySeal(approval,"r1-owner-initialize/v1",pins.root);
    requireR1(pin.releaseHash === pins.releaseHash && pin.ownerUid === pins.ownerUid &&
      pin.generation === pins.generation && pin.expectedParents === rows.length &&
      pin.expectedOverrides === edits && pin.inventoryHash === digest(rows) &&
      Number.isSafeInteger(pin.expiresMs) && context.now() < pin.expiresMs);
  });
  production.set(result,authority);
  return result;
}

const standing = new WeakSet<OwnerInventory>();

export function standingInventoryMatches(inventory: OwnerInventory) {
  return standing.has(inventory);
}

/** D27 uses a separate head and pages so the drained R1 inventory stays
 * available for rollback before the first standing mutation. */
export function standingOwnerInventory(db: Firestore, ownerID: string, current: () => boolean) {
  requireR1("projectId" in db && db.projectId === "malignant-metro");
  return buildStandingInventory(db, ownerID, current, "malignant-metro");
}

export function fixtureStandingOwnerInventory(db: Firestore, ownerID: string, current: () => boolean) {
  const project = process.env.D18_PROJECT;
  requireR1(process.env.D19_EMULATOR === "isolated" && project && /^demo-d18-[a-f0-9]{12}$/.test(project) &&
    /^127\.0\.0\.1:\d{5}$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? ""));
  return buildStandingInventory(db, ownerID, current, project);
}

function buildStandingInventory(db: Firestore, ownerID: string, current: () => boolean, project: string) {
  const inventory = buildInventory(db, {
    ownerID, epoch: "garmin-d27", policyRevision: 3,
    project, now: Date.now, current,
    exclusiveThrough: () => Number.MAX_SAFE_INTEGER,
  }, undefined, true);
  standing.add(inventory);
  return inventory;
}

function buildInventory(db: Firestore, fence: OwnerFence, authorizeSeed?: (rows: Row[], edits: number) => void,
  useStandingAuthority = false) {
  const { ownerID, epoch, policyRevision, project } = fence;
  // The production root approves the hash of every existing native interval,
  // including historical overlaps. All new reservations still check every row.
  const blockingConflicts = (rows: readonly Row[]) => inventoryConflicts(rows, useStandingAuthority || authorizeSeed !== undefined);
  const session = { ownerID, epoch, policyRevision };
  validateOwner(ownerID);
  requireR1(db.databaseId === "(default)" && "projectId" in db && db.projectId === project &&
    positive(policyRevision) && /^[\w-]{1,128}$/.test(epoch));
  const user = db.doc("users/" + ownerID);
  const legacyControl = user.collection("ownerWorkoutControl").doc("current");
  const control = useStandingAuthority ? user.collection("ownerWorkoutControl").doc("d27") : legacyControl;
  const pages = user.collection(useStandingAuthority ? "ownerWorkoutInventoryD27" : "ownerWorkoutInventory");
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
    for (let i = chunks.length; i < oldPages; i++) {
      if (useStandingAuthority) tx.set(page(i), { body: "[]" });
      else tx.delete(page(i));
    }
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
      if (useStandingAuthority && d.publicationStatus === "withdrawn") continue;
      requireR1(d.workoutId === doc.id && d.userId === ownerID && typeof d.isExcluded === "boolean");
      if (d.durationSecondsOverride != null) {
        requireR1(positive(d.durationSecondsOverride) && d.durationSecondsOverride <= 86400);
        durations.set(doc.id,d.durationSecondsOverride);
      }
    }
    return { head, inventory, history, decisions, durations, edits };
  }
  async function load(tx: Transaction, previous?:{epoch:string;head:string}) {
    guard();
    const { head, inventory, history, decisions, durations, edits } = await scan(tx);
    const body = head.get("body");
    requireR1(head.exists && typeof body === "string" && head.get("checksum") === digest(body));
    const m = JSON.parse(body);
    if(previous) requireR1(head.get("checksum")===previous.head);
    requireR1(m.ownerID === ownerID && m.epoch === (previous?.epoch??epoch) &&
      m.policyRevision === (previous?policyRevision-1:policyRevision) &&
      positive(m.version) && positive(m.history) && [m.lease,m.draining].every(n => Number.isSafeInteger(n) && n >= 0) &&
      m.chunks.length === Math.ceil(m.count / pageSize) &&
      (useStandingAuthority ? m.chunks.length <= inventory.size : m.chunks.length === inventory.size) &&
      m.decisions.length === decisions.size);
    const liveParents = useStandingAuthority
      ? history.docs.filter(doc => doc.get("publicationStatus") !== "withdrawn") : history.docs;
    const liveOverrides = useStandingAuthority
      ? edits.docs.filter(doc => doc.get("publicationStatus") !== "withdrawn") : edits.docs;
    const rows: Row[] = inventory.docs.flatMap((doc,i) => {
      if (useStandingAuthority && i >= m.chunks.length) {
        requireR1(doc.id === page(i).id && doc.get("body") === "[]");
        return [];
      }
      const body = doc.get("body");
      requireR1(doc.id === page(i).id && digest(body) === m.chunks[i]);
      const chunk = JSON.parse(body);
      requireR1(Array.isArray(chunk) && chunk.length === Math.min(pageSize,m.count - i * pageSize));
      return chunk;
    });
    const ids = new Map(rows.map(r => [r.workoutID, r]));
    requireR1(rows.length === m.count && new Set(rows.map(r => r.workoutID.toLowerCase())).size === rows.length &&
      new Set(rows.map(r => r.key)).size === rows.length && rows.filter(r => r.kind === "native" || (useStandingAuthority && r.kind === "publication")).length === liveParents.length);
    requireR1(liveOverrides.every(doc => ids.has(doc.id) && ids.get(doc.id)?.kind !== "reservation"));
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
    for (const doc of liveParents) {
      const row = ids.get(doc.id), data = doc.data();
      if (useStandingAuthority && data.sourceProvider === "garmin") {
        const summary: GarminWire = data.d27Summary;
        const run = qualifyGarminWorkout(summary);
        requireR1(row?.kind === "publication" && doc.id === run.workoutId && data.publicationStatus === "published" &&
          +run.startDate === row.startMs && +run.endDate === row.endMs && data.startDate.toMillis() === row.startMs &&
          data.endDate.toMillis() === row.endMs && data.durationSeconds === run.durationSeconds &&
          (run.distanceMeters === null ? data.distanceMeters === undefined && data.distanceMiles === undefined
            : data.distanceMeters === run.distanceMeters && data.distanceMiles === run.distanceMiles) &&
          data.activeGeneration === run.activeGeneration && data.publicationRevision === run.publicationRevision);
        // Outdoor parents keep average heart rate in the summary only.
        if (summary.kind) requireR1(row.activity === run.activityType && data.activityType === run.activityType &&
          data.displayType === run.displayType && data.isRunLike === run.isRunLike &&
          (data.avgHeartRate ?? null) === run.avgHeartRate);
        continue;
      }
      const facts = historicalRow(ownerID, doc.id, data, 1);
      requireR1(row?.kind === "native" && row.activity === facts.activity &&
        row.startMs === facts.startMs && row.endMs === facts.endMs);
    }
    const records = new Map<string, Decision>();
    for (const doc of decisions.docs) {
      const d = doc.data() as Decision;
      const workoutID = d.original.workoutID;
      const receipt = checkDecision({ ownerID, key: doc.id, workoutID }, d, m.history);
      requireR1(positive(receipt.policyRevision) && receipt.policyRevision <= m.policyRevision);
      if ("accepted" in receipt.outcome) {
        const row = ids.get(workoutID);
        requireR1(row?.kind === "native" && row.key === doc.id && row.generation === receipt.outcome.accepted.generation);
      }
      records.set(doc.id, d);
    }
    requireR1(isDeepStrictEqual(m.decisions, [...records].map(([key,d]) => digest([key,d.checksum])).sort()));
    const state: State = { version: m.version, history: m.history, lease: m.lease, draining: m.draining,
      rows, decisions: m.decisions };
    return { state, records, size: inventory.size, headBody: body, parentCount: history.size, overrideCount: edits.size };
  }
  async function baseline(tx: Transaction, expectedParents?: number) {
    guard();
    const { head, inventory, history, decisions, durations, edits } = await scan(tx);
    requireR1(!head.exists && inventory.empty && decisions.empty &&
      (expectedParents === undefined || history.size === expectedParents));
    const rows = history.docs.map(d => {
      const row = historicalRow(ownerID,d.id,d.data(),1);
      const duration = durations.get(d.id);
      return duration ? { ...row, protectedEndMs: row.startMs + duration * 1000 } : row;
    });
    const ids = new Set(rows.map(r => r.workoutID));
    requireR1(edits.docs.every(doc => ids.has(doc.id)));
    requireR1(new Set(rows.map(r => r.workoutID.toLowerCase())).size === rows.length);
    guard();
    return { rows, edits };
  }
  async function preview() {
    const { rows, edits } = await db.runTransaction(tx => baseline(tx),{ readOnly:true });
    guard();
    return { expectedParents:rows.length, expectedOverrides:edits.size, inventoryHash:digest(rows),
      conflicts:blockingConflicts(rows).length };
  }
  async function initialize(proof: { complete: true; expectedParents: number; authorized: () => boolean }) {
    guard();
    requireR1(!useStandingAuthority && proof.authorized() === true);
    return db.runTransaction(async tx => {
      requireR1(Number.isSafeInteger(proof.expectedParents));
      const { rows, edits } = await baseline(tx,proof.expectedParents);
      requireR1(proof.complete === true && proof.authorized() === true);
      authorizeSeed?.(rows, edits.size);
      save(tx, { version: 1, history: 1, rows, decisions: [], lease: 0, draining: 0 }, 0);
      return blockingConflicts(rows);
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
  function checkedView({ state, records }: Loaded) {
    guard();
    const conflicts = blockingConflicts(state.rows);
    const reviews = conflicts.length + [...records.values()].filter(d => "heldForReview" in d.receipt.outcome).length;
    return { ...state, reviews, conflicts };
  }
  async function view() {
    return checkedView(await db.runTransaction(load, { readOnly: true }));
  }
  /** The same half-open intervals as the overlap guard, including duration extensions. */
  async function recordedAt(startMs: number): Promise<boolean> {
    requireR1(positive(startMs));
    const { rows } = await view();
    return rows.some(row => row.kind !== "reservation" && row.startMs <= startMs && startMs < end(row));
  }
  async function lease(
    expected: number | ((view: ReturnType<typeof checkedView>) => Promise<void>),
    until: number,
    current: () => boolean,
  ) {
    let prepared = false;
    const attempt = () => db.runTransaction(async tx => {
      requireR1(current());
      const loaded = await load(tx);
      const { state, headBody } = loaded;
      // Use the transaction's complete, checked inventory as the pre-lease
      // scan. Recheck participation and currency after async verification.
      if (typeof expected === "number") requireR1(state.version === expected);
      else await expected(checkedView(loaded));
      const now = guard(until);
      requireR1(now >= state.draining && now < until && until <= now + 20000 && current());
      // Only the head changes. Its verified page digests remain identical.
      const body = JSON.stringify({ ...JSON.parse(headBody), lease: Math.max(until, state.lease) });
      guard(Math.max(until, state.lease));
      tx.set(control, { body, checksum: digest(body) });
      prepared = true;
      return state.version;
    }, single);
    try {
      return await attempt();
    } catch (error) {
      // A concurrent derived update can invalidate the native parent scan.
      // Only gRPC ABORTED (10) after the callback completed confirms no commit.
      // Revalidate from scratch once, under the original pulse and lease bounds.
      if (!prepared || !(error instanceof Error) || !("code" in error) || error.code !== 10 || !current()) throw error;
      guard(until);
      return attempt();
    }
  }
  async function reserve(slot: Omit<Row,"ownerID"|"kind"|"generation"|"reservedThrough">, current: () => boolean) {
    return db.runTransaction(async tx => {
      const { state, size } = await load(tx);
      requireR1(current() && !blockingConflicts(state.rows).length && hash.test(slot.key) && slot.binding &&
        hash.test(slot.binding) && positive(slot.startMs) && positive(slot.endMs) && slot.endMs > slot.startMs &&
        slot.endMs - slot.startMs <= runLimits.elapsedSeconds * 1000 && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(slot.workoutID));
      const row: Row = { ...slot, ownerID, kind: "reservation", generation: ++state.version, reservedThrough: slot.endMs };
      requireR1(!state.rows.some(r => sameId(r.workoutID,row.workoutID) || r.key === row.key || overlaps(r,row)));
      state.rows.push(row);
      save(tx,state,size);
      return row;
    },single);
  }
  // A lost acknowledgement can only read back the identical exclusion receipt.
  // Never remove a publication or a changed reservation.
  async function reject(key: string, proof: string, matches: (row: Row) => boolean, current: () => boolean) {
    requireR1(hash.test(key) && hash.test(proof));
    const marker=user.collection("ownerWorkoutControl").doc("rejected-"+key);
    await db.runTransaction(async tx=>{
      const prior=await tx.get(marker);
      const {state,size}=await load(tx);
      const i=state.rows.findIndex(r=>r.key===key);
      requireR1(current() && !blockingConflicts(state.rows).length);
      const expected={ownerID,key,proof,epoch,policyRevision};
      if (prior.exists) {
        requireR1(i<0 && isDeepStrictEqual(prior.data(),expected));
        return;
      }
      requireR1(i>=0 && state.rows[i].kind==="reservation" && matches(state.rows[i]));
      state.rows.splice(i,1);
      changed(tx,state,size);
      tx.create(marker,expected);
    },single);
  }
  async function promote(slot: Row, endMs: number, settlement: string, current: () => boolean) {
    return db.runTransaction(async tx => {
      const { state, size } = await load(tx);
      const i = state.rows.findIndex(r => r.key === slot.key);
      requireR1(current() && i >= 0 && hash.test(settlement) && positive(endMs) &&
        endMs > slot.startMs && endMs <= slot.endMs && !blockingConflicts(state.rows).length);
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
  function native<C>(ownerEmail: string, authenticate: AdmissionPorts<C>["authenticate"], current: () => boolean = fence.current) {
    return createNativeWorkoutAdmission<C>({ ownerID, ownerEmail, authenticate,
      decode: (bytes, op) => decodeOwnerSummary(bytes,op).facts,
      store: {
        read: scope => db.runTransaction(async tx => snapshot(await load(tx),scope), { readOnly: true }),
        commit: (expected, change) => db.runTransaction(async tx => {
          const loaded = await load(tx);
          const { state, size } = loaded;
          const { scope } = expected;
          requireR1(current());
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
              !state.rows.some(r => sameId(r.workoutID,row.workoutID) || overlaps(r,row)));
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
      if (!current() || guard() < state.lease || (previous && previous.workoutID !== id) ||
          previous?.kind === "reservation") return false;
      return !state.rows.some(other => {
        if (other === previous) return false;
        if ((useStandingAuthority || authorizeSeed) && previous?.kind === "native" && other.kind === "native" &&
            (!next || next.kind === "native")) {
          if (!next || !overlaps(next, other)) return false;
          // An edit may keep or shrink an existing native overlap, but may
          // neither create a new one nor enlarge its occupied intersection.
          return !overlaps(previous, other) ||
            Math.max(next.startMs, other.startMs) < Math.max(previous.startMs, other.startMs) ||
            Math.min(end(next), end(other)) > Math.min(end(previous), end(other));
        }
        return (!!previous && overlaps(previous, other)) || (!!next && overlaps(next, other));
      });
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
  // D29D is the sole hard-delete path. Recheck eligibility inside the same
  // single-attempt transaction as the inventory, including late GPS/race writes.
  async function replaceNative(run: RemovedRun, current: () => boolean, restore: boolean) {
    requireR1(useStandingAuthority && current() && run.linkedTo === null);
    const id = run.workoutId;
    requireR1(nativeId.test(id) && run.parent.sourceName === "Connect" && run.parent.sourceProvider !== "garmin" &&
      run.parent.sourceProvider !== "manual" &&
      run.parent.isRunLike === true && run.parent.hasRoute !== true && run.parent.publicationStatus !== "withdrawn" &&
      run.startMs >= runBackfillFloor);
    await db.runTransaction(async tx => {
      const { state, size, records, parentCount, overrideCount } = await load(tx);
      const parent = parents.doc(id), override = overrides.doc(id);
      const [[saved, edit, marker], route, races] = await Promise.all([
        tx.getAll(parent, override, db.doc("garminEnrollmentWriteGuards/" + ownerID)),
        tx.get(parent.collection("route").limit(1)), tx.get(user.collection("halfMarathonRaces")),
      ]);
      requireR1(current() && route.empty && !blockingConflicts(state.rows).length &&
        (!marker.exists || (typeof marker.get("workoutRef") === "string" && !sameId(marker.get("workoutRef"), id))) &&
        !raceWorkoutIds(races.docs.map(doc => doc.data())).has(id));

      const existing = state.rows.find(row => sameId(row.workoutID, id));
      const bound = [...records].filter(([, d]) => d.original.workoutID === id);
      requireR1(new Set(run.receipts.map(r => r.id)).size === run.receipts.length);
      if (existing) {
        requireR1(existing.kind === "native" && isDeepStrictEqual(existing, run.inventoryRow) &&
          existing.startMs === run.startMs && existing.endMs === run.endMs &&
          isDeepStrictEqual(saved.data(), run.parent) && isDeepStrictEqual(edit.data() ?? null, run.override) &&
          bound.length === run.receipts.length &&
          run.receipts.every(r => bound.some(([key, d]) => key === r.id && isDeepStrictEqual(d, r.data))));
        if (restore) return; // Unremoved or already restored.
        tx.delete(parent);
        if (edit.exists) tx.delete(override);
        const removed = new Set(bound.map(([key, d]) => digest([key, d.checksum])));
        for (const [key] of bound) tx.delete(receipts.doc(key));
        state.decisions = state.decisions.filter(item => !removed.has(item));
        state.rows.splice(state.rows.indexOf(existing), 1);
      } else {
        requireR1(restore && !saved.exists && !edit.exists && !bound.length && parentCount < capacity);
        const { generation, key } = run.inventoryRow;
        requireR1(positive(generation) && generation <= state.version && typeof key === "string" && hash.test(key));
        const row: Row = { ...historicalRow(ownerID, id, run.parent, generation), key };
        if (run.override) {
          const d = run.override;
          requireR1(overrideCount < capacity && d.workoutId === id && d.userId === ownerID && typeof d.isExcluded === "boolean");
          if (d.publicationStatus !== "withdrawn" && d.durationSecondsOverride != null) {
            requireR1(positive(d.durationSecondsOverride) && d.durationSecondsOverride <= 86400);
            row.protectedEndMs = row.startMs + d.durationSecondsOverride * 1000;
          }
        }
        requireR1(isDeepStrictEqual(row, run.inventoryRow) && row.startMs === run.startMs && row.endMs === run.endMs &&
          !state.rows.some(other => other.key === key || (other.kind !== "native" && overlaps(other, row))));
        for (const receipt of run.receipts) {
          const d = receipt.data as Decision;
          requireR1(hash.test(receipt.id) && !records.has(receipt.id));
          const checked = checkDecision({ ownerID, workoutID: id, key: receipt.id }, d, state.history);
          requireR1(positive(checked.policyRevision) && checked.policyRevision <= policyRevision &&
            (!("accepted" in checked.outcome) ||
              (receipt.id === key && checked.outcome.accepted.generation === generation)));
          state.decisions.push(digest([receipt.id, d.checksum]));
          tx.create(receipts.doc(receipt.id), stripUndefined(d));
        }
        state.decisions.sort();
        state.rows.push(row);
        tx.create(parent, stripUndefined(run.parent));
        if (run.override) tx.create(override, stripUndefined(run.override));
      }
      requireR1(current());
      changed(tx, state, size);
    }, single);
  }
  const removeNative = (run: RemovedRun, current: () => boolean) => replaceNative(run, current, false);
  const restoreNative = (run: RemovedRun, current: () => boolean) => replaceNative(run, current, true);

  async function checkHandoff(epoch:string,head:string) {
    const {state,records}=await db.runTransaction(tx=>load(tx,{epoch,head}),{readOnly:true});
    requireR1(!blockingConflicts(state.rows).length && !state.rows.some(row=>row.kind==="reservation") &&
      ![...records.values()].some(d=>"heldForReview" in d.receipt.outcome));
    guard();
  }
  /** Reuse the complete structural check without advancing inventory history. */
  async function metricBinding(tx: Transaction, workoutID: string) {
    requireR1(useStandingAuthority);
    const { state, headBody } = await load(tx);
    const row = state.rows.find(r => r.workoutID === workoutID);
    requireR1(row?.kind === "publication" && state.lease <= guard() && state.draining <= guard());
    return { row, checksum: digest(headBody) };
  }

  async function publishGarmin(
    record: { claim: string; id: string; startMs: number; object: StoredDetail; summary: GarminWire; backfillDate?: string },
    current: () => boolean,
    allRuns = false,
    verified?: VerifiedMetricsInput,
  ) {
    const { backfillDate, summary } = record;
    if (backfillDate !== undefined) requireR1(allRuns && isBackfillKind(summary.kind) &&
      backfillDate === routineEasternDay(record.startMs));
    const floor = (allRuns && (summary.kind === undefined || backfillDate !== undefined)) ||
      ("schema" in record.summary && record.summary.schema === 3) ? runBackfillFloor : cutoff;
    requireR1(useStandingAuthority && hash.test(record.claim) && record.startMs >= floor &&
      /^[1-9][0-9]{0,18}$/.test(record.id));
    const w = qualifyGarminWorkout(record.summary);
    const added = record.summary.kind !== undefined;
    requireR1(+w.startDate === record.startMs && w.activeGeneration === record.object.sha256);
    const receipt = user.collection("ownerWorkoutControl").doc("d27-pub-" + w.workoutId);
    return db.runTransaction(async tx => {
      const {state, size} = await load(tx);
      const [prior, parent] = await tx.getAll(receipt, parents.doc(w.workoutId));
      requireR1(current());
      if (prior.exists) {
        const previous = prior.data();
        requireR1(previous && matchesPublication(record, previous.fingerprint));
        return previous.outcome as "published" | "overlap";
      }
      const row: Row = {
        ownerID, workoutID: w.workoutId, generation: state.version + 1, key: record.claim,
        kind: "publication", startMs: +w.startDate, endMs: +w.endDate, activity: w.activityType,
        binding: record.object.sha256, settlement: digest(record.object), reservedThrough: +w.endDate,
      };
      const fingerprint = digest([record.claim, record.id, record.startMs, record.object]);
      requireR1(!parent.exists && !state.rows.some(old => sameId(old.workoutID, row.workoutID) || old.key === row.key));
      if (state.rows.some(old => overlaps(old, row))) {
        tx.create(receipt, { fingerprint, outcome: "overlap" });
        return "overlap";
      }
      const [prefs, override] = verified ? await tx.getAll(
        user.collection("settings").doc("prefs"), overrides.doc(w.workoutId)) : [];
      const settings = prefs?.data() as import("@/types/userSettings").UserSettings | undefined;
      const d27HrZones = verified ? deriveGarminZones(w, verified.detail, settings) : undefined;
      const d27Metrics = verified ? deriveMetrics(summary, verified, settings,
        override.data() as import("@/types/workoutOverride").WorkoutOverride | undefined) : undefined;
      const d27HrDrift = verified ? deriveGarminHrDrift(w, verified.detail) : undefined;
      requireR1(current());
      tx.create(parent.ref, stripUndefined({
        d27Metrics, d27HrDrift, d27HrZones,
        workoutId: w.workoutId, source: "garmin", sourceProvider: "garmin", sourceName: "Garmin",
        publicationStatus: "published", activeGeneration: w.activeGeneration, publicationRevision: w.publicationRevision,
        startDate: w.startDate, endDate: w.endDate, syncedAt: w.syncedAt, isRunLike: w.isRunLike,
        displayType: w.displayType, activityType: w.activityType, hasRoute: w.hasRoute, durationSeconds: w.durationSeconds,
        // Missing heart rate and distance stay absent. Never store a zero.
        ...(w.distanceMeters === null ? {} : { distanceMiles: w.distanceMiles, distanceMeters: w.distanceMeters }),
        ...(added && w.avgHeartRate !== null ? { avgHeartRate: w.avgHeartRate } : {}),
        d27Summary: record.summary,
      }));
      tx.create(receipt, stripUndefined({ ...record, fingerprint, outcome: "published" }));
      state.rows.push(row);
      changed(tx, state, size);
      return "published";
    }, single);
  }

  // This is called only by the owner migration tool after inspecting the
  // paused private ledger, signed closure, writer drain and current backup.
  // The old head is compared under the same transaction as the standing seed.
  async function migrateStanding(authorization: { epoch: string; checksum: string; version: number }) {
    requireR1(useStandingAuthority && /^[\w-]{1,128}$/.test(authorization.epoch) &&
      hash.test(authorization.checksum) && positive(authorization.version));
    const legacy = buildInventory(db, { ...fence, epoch: authorization.epoch, policyRevision: 2 }, () => {});
    return db.runTransaction(async tx => {
      const { state, size } = await legacy.readStandingSource(tx, authorization.checksum);
      const [head, targetPages] = await Promise.all([tx.get(control), tx.get(pages.limit(1))]);
      requireR1(!head.exists && targetPages.empty && size <= maxPages && state.version === authorization.version);
      save(tx, { ...state, lease: 0, draining: 0 }, 0);
      return { version: state.version, history: state.history, parents: state.rows.length, receipts: state.decisions.length };
    }, single);
  }
  async function readStandingSource(tx: Transaction, checksum: string) {
    requireR1(!useStandingAuthority && policyRevision === 2);
    const loaded = await load(tx);
    requireR1(digest(loaded.headBody) === checksum && loaded.state.lease <= guard() &&
      loaded.state.rows.every(row => row.kind === "native") &&
      ![...loaded.records.values()].some(d => "heldForReview" in d.receipt.outcome));
    return loaded;
  }
  return { db, session, guard, preview, initialize, view, recordedAt, lease, drain, reserve, reject, promote, native, edit,
    removeNative, restoreNative, checkHandoff, migrateStanding, readStandingSource, publishGarmin, metricBinding };
}
export type OwnerInventory = ReturnType<typeof ownerWorkoutInventory>;
