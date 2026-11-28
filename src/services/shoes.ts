import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  deleteDoc,
  updateDoc,
  onSnapshot,
  query,
  where,
  documentId,
  getDocsFromServer,
  runTransaction,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { COLLECTIONS } from "@/lib/firestore";
import type { RunningShoe, RuleShoeAssignments, ShoeAssignment, ShoeAutoAssignRule } from "@/types/shoe";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { fetchHealthWorkouts } from "./healthWorkouts";
import { fetchAllOverrides } from "./workoutOverrides";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { belongsToShoeRule, planShoeAssignments, validateShoeRule, type ShoeRuleKey } from "@/utils/shoeAutoAssign";
import { toDate, toLocalIsoDate } from "@/utils/dates";

function stripUndefined<T extends object>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

/**
 * `purchaseDate` is a date-only "YYYY-MM-DD" string when written by the shoe
 * form; keep it verbatim (re-deriving it through a Date would shift it a day
 * west of UTC). Timestamp/Date values are converted to their LOCAL calendar
 * date, never the UTC date.
 */
export function normalizePurchaseDate(value: unknown): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return toLocalIsoDate(toDate(value));
}

// ─── Shoes ────────────────────────────────────────────────────────────────────

export async function fetchShoes(uid: string): Promise<RunningShoe[]> {
  const snap = await getDocs(collection(db, `users/${uid}/shoes`));
  return snap.docs.map((d) => readShoe(d.id, d.data()));
}

function readShoe(id: string, data: Record<string, unknown>): RunningShoe {
  return {
    ...data, id,
    purchaseDate: data.purchaseDate ? normalizePurchaseDate(data.purchaseDate) : undefined,
    addedAt: toDate(data.addedAt).toISOString(),
  } as RunningShoe;
}

export async function createShoe(
  uid: string,
  data: Omit<RunningShoe, "id" | "addedAt">
): Promise<string> {
  const id = crypto.randomUUID();
  const shoe: RunningShoe = {
    ...data,
    id,
    addedAt: new Date().toISOString(),
  };
  await setDoc(doc(db, `users/${uid}/shoes`, id), stripUndefined(shoe));
  return id;
}

export async function updateShoe(
  uid: string,
  shoeId: string,
  data: Partial<RunningShoe>
): Promise<void> {
  await updateDoc(doc(db, `users/${uid}/shoes`, shoeId), stripUndefined(data) as Record<string, unknown>);
}

export async function saveShoe(uid: string, shoe: RunningShoe): Promise<void> {
  await setDoc(doc(db, `users/${uid}/shoes`, shoe.id), shoe);
}

export async function deleteShoe(uid: string, shoeId: string): Promise<void> {
  const manualRef = assignmentRef(uid, "manual");
  const automaticRef = assignmentRef(uid, "automatic");
  await runTransaction(db, async (tx) => {
    const [manualSnap, autoSnap] = await Promise.all([tx.get(manualRef), tx.get(automaticRef)]);
    const manual = (manualSnap.data() ?? {}) as ShoeAssignmentData["manual"];
    const data = (autoSnap.data() ?? {}) as AutomaticShoeAssignmentData;
    const automatic = data.assignments ?? {};
    const cleared: Record<string, null> = {};
    for (const [id, assignment] of Object.entries(automatic)) {
      if (assignment.shoeId !== shoeId) continue;
      delete automatic[id];
      if (!Object.hasOwn(manual, id)) cleared[id] = null;
    }
    for (const [id, assignedShoeId] of Object.entries(manual)) {
      if (assignedShoeId === shoeId) cleared[id] = null;
    }
    if (Object.keys(cleared).length) tx.set(manualRef, cleared, { merge: true });
    if (autoSnap.exists()) tx.set(automaticRef, { ...data, assignments: automatic });
    tx.delete(doc(db, `users/${uid}/shoes`, shoeId));
  });
}

// ─── Manual assignments doc ───────────────────────────────────────────────────
// The "manual" document stores a flat map: { [activityId: string]: shoeId | null }
// This mirrors the iOS RunningShoeAssignmentStore pattern.

export async function fetchManualShoeAssignmentsMap(
  uid: string
): Promise<Record<string, string | null>> {
  const ref = doc(db, COLLECTIONS.shoeAssignments(uid), "manual");
  const snap = await getDoc(ref);
  if (!snap.exists()) return {};
  return snap.data() as Record<string, string | null>;
}

/**
 * Merge-writes partial assignments into the manual doc.
 * Does NOT overwrite unrelated entries — uses { merge: true }.
 */
export async function saveManualAssignments(
  uid: string,
  assignments: Record<string, string | null>
): Promise<void> {
  const ref = doc(db, COLLECTIONS.shoeAssignments(uid), "manual");
  await setDoc(ref, stripUndefined(assignments), { merge: true });
}

// ─── Assignments ──────────────────────────────────────────────────────────────

export async function fetchShoeAssignments(uid: string): Promise<ShoeAssignment[]> {
  const snap = await getDocs(collection(db, COLLECTIONS.shoeAssignments(uid)));
  return snap.docs.filter((d) => !["manual", "automatic"].includes(d.id) && !d.id.startsWith("rule-backup-"))
    .map((d) => d.data() as ShoeAssignment);
}

export async function saveShoeAssignment(
  uid: string,
  assignment: ShoeAssignment
): Promise<void> {
  await setDoc(
    doc(db, COLLECTIONS.shoeAssignments(uid), String(assignment.activityId)),
    assignment
  );
}

// ─── Auto-assignment rules (legacy subcollection — use inline rules on shoe doc instead) ──

export async function fetchAutoAssignmentRules(
  uid: string
): Promise<ShoeAutoAssignRule[]> {
  const snap = await getDocs(collection(db, COLLECTIONS.shoeAutoAssignmentRules(uid)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() } as ShoeAutoAssignRule));
}

export async function saveAutoAssignmentRule(
  uid: string,
  rule: ShoeAutoAssignRule
): Promise<void> {
  await setDoc(doc(db, COLLECTIONS.shoeAutoAssignmentRules(uid), rule.id), rule);
}

export async function deleteAutoAssignmentRule(
  uid: string,
  ruleId: string
): Promise<void> {
  await deleteDoc(doc(db, COLLECTIONS.shoeAutoAssignmentRules(uid), ruleId));
}

export interface AutomaticShoeAssignmentData {
  assignments?: RuleShoeAssignments;
  /** Removal is durable until the workout is reprocessed or explicitly reapplied. */
  removedAt?: Record<string, string>;
}

export interface ShoeAssignmentData {
  manual: Record<string, string | null>;
  automatic: AutomaticShoeAssignmentData;
}

function assignmentRef(uid: string, id: string) {
  return doc(db, COLLECTIONS.shoeAssignments(uid), id);
}

export function subscribeShoes(
  uid: string,
  onShoes: (shoes: RunningShoe[]) => void,
  onAssignments: (data: ShoeAssignmentData) => void,
  onError: (error: Error) => void,
) {
  const options = { includeMetadataChanges: true };
  const stopShoes = onSnapshot(collection(db, `users/${uid}/shoes`), options, (snap) => {
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
    onShoes(snap.docs.map((d) => readShoe(d.id, d.data())));
  }, onError);
  const assignments = query(
    collection(db, COLLECTIONS.shoeAssignments(uid)),
    where(documentId(), "in", ["manual", "automatic"]),
  );
  const stopAssignments = onSnapshot(assignments, options, (snap) => {
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
    onAssignments({
      manual: (snap.docs.find((d) => d.id === "manual")?.data() ?? {}) as ShoeAssignmentData["manual"],
      automatic: (snap.docs.find((d) => d.id === "automatic")?.data() ?? {}) as AutomaticShoeAssignmentData,
    });
  }, onError);
  return () => { stopShoes(); stopAssignments(); };
}

export async function saveShoeRule(uid: string, rule: ShoeAutoAssignRule, edit: boolean) {
  validateShoeRule(rule);
  const ref = doc(db, `users/${uid}/shoes`, rule.shoeId);
  const assignFrom = new Date().toISOString();
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("This shoe was deleted.");
    const rules = readShoe(snap.id, snap.data()).autoAssignRules ?? [];
    const previous = rules.find((item) => item.id === rule.id);
    if (edit && !previous) throw new Error("This rule was deleted.");
    if (!edit && previous) return;
    const saved = { ...rule, isEnabled: previous?.isEnabled ?? rule.isEnabled, assignFrom };
    tx.update(ref, { autoAssignRules: stripUndefined(
      previous ? rules.map((item) => item.id === rule.id ? saved : item) : [...rules, saved],
    ) });
  });
}

export type ShoeRuleAction = "keep" | "remove" | "future" | "retroactive" | "apply" | "delete";

interface ShoeProcessingInput {
  workouts: HealthWorkout[];
  overrides: Record<string, WorkoutOverride>;
}

export async function persistNewShoeAssignments(
  uid: string,
  shoeIds: string[],
  input: ShoeProcessingInput,
  isCurrent?: () => boolean,
) {
  return commitShoeAssignments(uid, shoeIds, input, undefined, isCurrent);
}

export async function changeShoeRule(uid: string, key: ShoeRuleKey, action: ShoeRuleAction) {
  let input: ShoeProcessingInput = { workouts: [], overrides: {} };
  let shoeIds = [key.shoeId];
  if (action === "retroactive" || action === "apply") {
    const [workouts, overrides, shoes] = await Promise.all([
      fetchHealthWorkouts(uid, { serverOnly: true }),
      fetchAllOverrides(uid, { serverOnly: true }),
      getDocsFromServer(collection(db, `users/${uid}/shoes`)),
    ]);
    input = { workouts, overrides };
    shoeIds = shoes.docs.map((shoe) => shoe.id);
    if (!shoeIds.includes(key.shoeId)) throw new Error("This shoe was deleted.");
  }
  return commitShoeAssignments(uid, shoeIds, input, { key, action });
}

async function commitShoeAssignments(
  uid: string,
  shoeIds: string[],
  input: ShoeProcessingInput,
  change?: { key: ShoeRuleKey; action: ShoeRuleAction },
  isCurrent = () => true,
) {
  const now = new Date().toISOString();
  const automaticRef = assignmentRef(uid, "automatic");
  const backupRef = change?.action === "remove" ? assignmentRef(uid, `rule-backup-${crypto.randomUUID()}`) : null;
  const refs = shoeIds.map((id) => doc(db, `users/${uid}/shoes`, id));
  const workouts = selectEffectiveWorkouts(input.workouts, input.overrides);
  return runTransaction(db, async (tx) => {
    if (!isCurrent()) return { count: 0, conflicts: [] };
    const [manualSnap, automaticSnap, ...shoeSnaps] = await Promise.all([
      tx.get(assignmentRef(uid, "manual")), tx.get(automaticRef), ...refs.map((ref) => tx.get(ref)),
    ]);
    if (!isCurrent()) return { count: 0, conflicts: [] };
    const manual = (manualSnap.data() ?? {}) as ShoeAssignmentData["manual"];
    const data = (automaticSnap.data() ?? {}) as AutomaticShoeAssignmentData;
    const automatic = data.assignments ?? {};
    const removedAt = data.removedAt ?? {};
    const shoes = shoeSnaps.flatMap((snap) => snap.exists() ? [readShoe(snap.id, snap.data())] : []);
    let retroactive: ShoeRuleKey | undefined;
    if (change) {
      const { key, action } = change;
      const shoe = shoes.find((item) => item.id === key.shoeId);
      const rule = shoe?.autoAssignRules?.find((item) => item.id === key.ruleId);
      if (!shoe || !rule) throw new Error("This rule was deleted.");
      const enable = action === "future" || action === "retroactive";
      const disable = action === "keep" || action === "remove";
      if ((enable && rule.isEnabled) || ((disable || action === "apply") && !rule.isEnabled)) {
        throw new Error("This rule changed. Reopen it to continue.");
      }
      if (enable || action === "apply") validateShoeRule(rule);
      if (action !== "apply") {
        const rules = shoe.autoAssignRules ?? [];
        shoe.autoAssignRules = action === "delete"
          ? rules.filter((item) => item.id !== rule.id)
          : rules.map((item) => item.id === rule.id ? { ...item, isEnabled: enable, ...(enable && { assignFrom: now }) } : item);
        tx.update(doc(db, `users/${uid}/shoes`, shoe.id), { autoAssignRules: shoe.autoAssignRules });
      }
      if (action === "retroactive" || action === "apply") retroactive = key;
      if (backupRef) {
        const removed = Object.fromEntries(Object.entries(automatic).filter(([, entry]) => belongsToShoeRule(entry, key)));
        if (Object.keys(removed).length) {
          tx.set(backupRef, { rule, capturedAt: now, assignments: removed });
          for (const id of Object.keys(removed)) {
            delete automatic[id];
            removedAt[id] = now;
          }
          tx.set(automaticRef, { assignments: automatic, removedAt });
        }
      }
    }

    const { additions, conflicts } = planShoeAssignments(workouts, shoes, manual, automatic, {
      retroactive, overrides: input.overrides, removedAt,
    });
    const ids = Object.keys(additions);
    if (ids.length) {
      for (const id of ids) delete removedAt[id];
      tx.set(automaticRef, { assignments: { ...automatic, ...additions }, removedAt });
    }
    return { count: ids.length, conflicts };
  });
}
