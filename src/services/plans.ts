import {
  collection,
  doc,
  getDocs,
  getDocsFromServer,
  getDoc,
  setDoc,
  deleteDoc,
  writeBatch,
  runTransaction,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  type Plan,
  type PlanStatus,
  type RunningPlan,
  isRunningPlan,
  isWorkoutPlan,
} from "@/types/plan";
import { normalizePlanDocument } from "@/utils/planDocument";

function stripUndefined<T extends object>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

const plansPath = (uid: string) => `users/${uid}/plans`;

export async function fetchPlans(uid: string, options: { serverOnly?: boolean } = {}): Promise<Plan[]> {
  const ref = collection(db, plansPath(uid));
  const snap = await (options.serverOnly ? getDocsFromServer(ref) : getDocs(ref));
  if (options.serverOnly && (snap.metadata.fromCache || snap.metadata.hasPendingWrites)) {
    throw Error("Unconfirmed plan snapshot");
  }
  return snap.docs.map((d) => normalizePlanDocument(d.id, d.data()));
}

export async function fetchPlan(uid: string, planId: string): Promise<Plan | null> {
  const snap = await getDoc(doc(db, plansPath(uid), planId));
  if (!snap.exists()) return null;
  return normalizePlanDocument(snap.id, snap.data());
}

export async function savePlan(uid: string, plan: Plan): Promise<void> {
  await setDoc(doc(db, plansPath(uid), plan.id), stripUndefined(plan));
}

export async function createPlan<T extends Plan>(
  uid: string,
  data: Omit<T, "id" | "createdAt" | "updatedAt">
): Promise<T> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const plan = { ...data, id, createdAt: now, updatedAt: now } as T;
  await setDoc(doc(db, plansPath(uid), id), stripUndefined(plan));
  return plan;
}

export type PlanWriteResult =
  | { status: "saved"; plan: Plan }
  | { status: "missing" }
  | { status: "rejected"; reason: string };

// Callbacks may run repeatedly. Returning latest acknowledges an already
// completed operation without changing the timestamp or writing again.
export async function mutatePlanInTransaction(
  uid: string, planId: string, mutate: (latest: Plan) => Plan | null
): Promise<PlanWriteResult> {
  const ref = doc(db, plansPath(uid), planId);
  const updatedAt = new Date().toISOString();
  return runTransaction<PlanWriteResult>(db, async tx => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists()) return { status: "missing" };
    const latest = normalizePlanDocument(snapshot.id, snapshot.data());
    const next = mutate(latest);
    if (!next || next.id !== planId || next.planType !== latest.planType) {
      return { status: "rejected", reason: "Plan changed. Your changes were not saved. Review the latest plan and retry." };
    }
    if (next === latest) return { status: "saved", plan: latest };
    const plan = stripUndefined({ ...next, updatedAt });
    tx.set(ref, plan);
    return { status: "saved", plan };
  });
}

// Firestore can reorder map keys. Compare the full basis including completions,
// even when an older writer did not advance updatedAt.
function planRevision(plan: Plan): string {
  return JSON.stringify(plan, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
}

export async function updatePlan(uid: string, plan: Plan, basis: Plan): Promise<Plan> {
  const expected = planRevision(basis);
  const result = await mutatePlanInTransaction(uid, plan.id, latest =>
    planRevision(latest) === expected ? plan : null);
  if (result.status !== "saved") throw Error(result.status === "missing"
    ? "Plan deleted. Changes were not saved." : result.reason);
  return result.plan;
}

export async function deletePlan(uid: string, planId: string): Promise<void> {
  await deleteDoc(doc(db, plansPath(uid), planId));
}

/**
 * Pure: the fields to merge for a completion-state change.
 *   - "complete" → { status:"completed", isActive:false, completedAt: nowIso }
 *   - "reopen"   → { status:"draft",     isActive:false, completedAt: undefined }
 * Both clear the active flag (completing clears active; reopening returns the
 * plan to draft, never straight back to active). completedAt:undefined is
 * dropped by stripUndefined on write, which removes the field on reopen.
 * `nowIso` is a parameter so the transition is deterministic in tests.
 */
export function planCompletionPatch(
  action: "complete" | "reopen",
  nowIso: string = new Date().toISOString()
): { status: PlanStatus; isActive: boolean; completedAt: string | undefined } {
  if (action === "complete") {
    return { status: "completed", isActive: false, completedAt: nowIso };
  }
  return { status: "draft", isActive: false, completedAt: undefined };
}

/**
 * Persist a completion-state change for a SINGLE plan. Self-only — unlike
 * setActivePlan it never touches sibling plans (completing merely clears its
 * own active flag; it does not promote another plan to active). status and
 * isActive are always written together (dual-write invariant). Returns the
 * merged plan for optimistic local update.
 */
export async function setPlanCompletion(
  uid: string,
  plan: Plan,
  action: "complete" | "reopen"
): Promise<Plan> {
  const patch = planCompletionPatch(action);
  const result = await mutatePlanInTransaction(uid, plan.id, latest =>
    latest.status === patch.status ? latest : { ...latest, ...patch });
  if (result.status !== "saved") throw Error("Plan change was not saved. Review the plan and retry.");
  return result.plan;
}

/**
 * Pure decision for what a same-type plan's status+isActive should become when
 * `targetId` is being activated.
 *   - The target itself          → { status: "active",  isActive: true }
 *   - A sibling that's "completed" → null (LEAVE UNCHANGED — don't un-complete it)
 *   - Any other sibling           → { status: "draft",  isActive: false }
 * Returning null means "write nothing for this plan", which preserves the
 * ≤1-active-per-type invariant without demoting a completed plan.
 */
export function nextStatusForSibling(
  plan: { id: string; status: PlanStatus },
  targetId: string
): { status: PlanStatus; isActive: boolean } | null {
  if (plan.id === targetId) return { status: "active", isActive: true };
  if (plan.status === "completed") return null;
  return { status: "draft", isActive: false };
}

/**
 * Atomically sets one plan as active, deactivating other plans of the
 * SAME TYPE. Running and Workout plans are independent — activating a
 * workout plan does not affect the active running plan and vice versa.
 *
 * Dual-writes status (in-app truth) and isActive (iOS mirror) together. A
 * same-type sibling that is already "completed" is left untouched so
 * activating another plan never silently un-completes it.
 *
 * Legacy pilates plans are always deactivated (we no longer honor an
 * active flag on them since the type is unsupported).
 */
export async function setActivePlan(
  uid: string,
  planId: string,
  allPlans: Plan[]
): Promise<void> {
  const target = allPlans.find((p) => p.id === planId);
  if (!target) return;
  const targetIsRunning = isRunningPlan(target);
  const targetIsWorkout = isWorkoutPlan(target);

  const batch = writeBatch(db);
  for (const p of allPlans) {
    // Only touch plans of the same type as the one being activated.
    // Plans of other types keep their current status/isActive value.
    const sameType =
      (targetIsRunning && isRunningPlan(p)) ||
      (targetIsWorkout && isWorkoutPlan(p));
    if (!sameType) continue;
    const next = nextStatusForSibling(p, planId);
    if (!next) continue; // completed sibling — leave unchanged
    batch.update(doc(db, plansPath(uid), p.id), stripUndefined(next));
  }
  await batch.commit();
}

/**
 * Backward-compatible helper: most existing call sites only know about
 * RunningPlan and pass it to update. Allows them to keep working unchanged.
 */
export type RunningPlanInput = Omit<RunningPlan, "id" | "createdAt" | "updatedAt">;
