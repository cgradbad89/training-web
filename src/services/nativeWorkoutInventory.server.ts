import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Change, Membership, Scope, Snapshot } from "./nativeWorkoutAdmission.server";
import {
  identifier, parseSummaryOperation, positive, replay, requireEvidence, type Decision,
} from "./nativeWorkoutReceipt.server";

// Synthetic default-store projection. Only an explicit fixture may bootstrap it.
export const pageSize = 100;
export const maxPages = 32;
const capacity = pageSize * maxPages;
const uuid = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;
const hex = /^[0-9a-f]{64}$/;
export type Authority = NonNullable<Snapshot["session"]>;
export type Page = Readonly<{ ownerID: string; index: number; rows: readonly Membership[] }>;
type Binding = Readonly<{ key: string; workoutID: string; checksum: string }>;
type Manifest = Authority & Readonly<{
  version: number;
  generation: number;
  historyRevision: number;
  count: number;
  pages: readonly string[];
  decisions: readonly Binding[];
}>;
export type Control = Manifest & Readonly<{ digest: string }>;

function hash(fields: unknown[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

function exact(row: unknown, keys: string) {
  requireEvidence(row && typeof row === "object" && Object.getPrototypeOf(row) === Object.prototype &&
    isDeepStrictEqual(Object.keys(row).sort(), keys.split(" ").sort()));
}

export function validateOwner(ownerID: string) {
  requireEvidence(typeof ownerID === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(ownerID) &&
    !/^__.*__$/.test(ownerID));
}

export function validateScope(scope: Scope, ownerID: string) {
  exact(scope, "ownerID key workoutID");
  requireEvidence(scope.ownerID === ownerID && typeof scope.key === "string" && hex.test(scope.key) &&
    typeof scope.workoutID === "string" && uuid.test(scope.workoutID));
}

function validateRow(row: Membership, ownerID: string) {
  exact(row, "ownerID key workoutID kind generation activity startMs endMs");
  validateScope({ ownerID: row.ownerID, key: row.key, workoutID: row.workoutID }, ownerID);
  requireEvidence(positive(row.generation) && identifier(row.activity) &&
    ["native", "reservation", "publication"].includes(row.kind) &&
    Number.isSafeInteger(row.startMs) && Number.isSafeInteger(row.endMs) && row.startMs < row.endMs);
}

// Hash ordered field values so Firestore map ordering cannot change the proof.
export function pageDigest(page: Page) {
  return hash([page.ownerID, page.index, page.rows.map(row => [
    row.ownerID, row.key, row.workoutID, row.generation, row.kind, row.activity, row.startMs, row.endMs,
  ])]);
}

export function sealControl(c: Manifest): Control {
  const digest = hash(["native-inventory/v1", c.ownerID, c.epoch, c.policyRevision, c.version, c.generation,
    c.historyRevision, c.count, c.pages, c.decisions.map(d => [d.key, d.workoutID, d.checksum])]);
  return { ...c, digest };
}

export function validateControl(c: Control, ownerID: string) {
  exact(c, "ownerID epoch policyRevision version generation historyRevision count pages decisions digest");
  requireEvidence(c.ownerID === ownerID && identifier(c.epoch) && positive(c.policyRevision) &&
    positive(c.generation) && positive(c.version) && Number.isSafeInteger(c.historyRevision) &&
    c.historyRevision >= 0 && Number.isSafeInteger(c.count) && c.count >= 0 && c.count <= capacity &&
    Array.isArray(c.pages) && c.pages.length === Math.ceil(c.count / pageSize) &&
    Array.isArray(c.decisions) && c.decisions.length <= capacity);
  const keys = new Set<string>();
  for (const d of c.decisions) {
    exact(d, "key workoutID checksum");
    validateScope({ ownerID, key: d.key, workoutID: d.workoutID }, ownerID);
    requireEvidence(typeof d.checksum === "string" && hex.test(d.checksum) && !keys.has(d.key));
    keys.add(d.key);
  }
  requireEvidence(sealControl(c).digest === c.digest);
}

export function inventory(c: Control, pages: readonly Page[]): Membership[] {
  requireEvidence(pages.length === c.pages.length && pages.length <= maxPages);
  const bindings = new Map(c.decisions.map(d => [d.key, d.workoutID]));
  const keys = new Set<string>();
  const ids = new Set<string>();
  const rows: Membership[] = [];
  for (const [index, page] of pages.entries()) {
    exact(page, "ownerID index rows");
    requireEvidence(page.ownerID === c.ownerID && page.index === index && Array.isArray(page.rows) &&
      page.rows.length === Math.min(pageSize, c.count - rows.length));
    for (const row of page.rows) {
      validateRow(row, c.ownerID);
      requireEvidence(!keys.has(row.key) && !ids.has(row.workoutID));
      if (row.kind === "native") {
        requireEvidence(c.historyRevision > 0 && bindings.get(row.key) === row.workoutID);
      } else {
        requireEvidence(!bindings.has(row.key) && (row.kind !== "publication" || c.historyRevision > 0));
      }
      keys.add(row.key);
      ids.add(row.workoutID);
      rows.push(row);
    }
    requireEvidence(c.pages[index] === pageDigest(page));
  }
  requireEvidence(rows.length === c.count);
  return rows;
}

export function checkDecision(scope: Scope, record: Decision, revision: number) {
  const op = parseSummaryOperation(record.original);
  requireEvidence(op.ownerID === scope.ownerID && op.workoutID === scope.workoutID &&
    hash(["native/v1", op.ownerID, op.operationID]) === scope.key);
  const receipt = replay(op, record, revision);
  if ("accepted" in receipt.outcome) requireEvidence(receipt.historyRevision <= revision);
  return receipt;
}

export function canInsert(state: Snapshot, row: Membership, kind: "native" | "reservation") {
  const { scope } = state;
  validateRow(row, scope.ownerID);
  requireEvidence(row.kind === kind && row.generation === state.generation && row.key === scope.key &&
    row.workoutID === scope.workoutID);
  return !state.parent && !state.decisionKeys.length &&
    state.inventory.length < capacity && !state.inventory.some(other =>
      other.workoutID === row.workoutID || other.key === row.key ||
      (row.startMs < other.endMs && other.startMs < row.endMs));
}

// D17 owns decoding and business outcomes. Check all persisted relationships
// independently before allowing a server plan to reach the transaction.
export function checkChange(state: Snapshot, change: Change) {
  exact(change, "decision create");
  const { scope, historyRevision, generation } = state;
  const next = change.create === null ? Math.max(1, historyRevision) : historyRevision + 1;
  const receipt = checkDecision(scope, change.decision, next);
  requireEvidence(positive(next) && receipt.historyRevision === next &&
    receipt.policyRevision === state.session?.policyRevision && state.prior === null);
  if (change.create === null) {
    requireEvidence(!("accepted" in receipt.outcome));
    return;
  }
  exact(change.create, "parent membership historyRevision");
  requireEvidence("accepted" in receipt.outcome && receipt.outcome.accepted.generation === generation &&
    change.create.historyRevision === next && isDeepStrictEqual(change.create.parent, { ...scope, generation }));
  requireEvidence(canInsert(state, change.create.membership, "native"));
}
