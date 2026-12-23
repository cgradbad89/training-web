import { standingInventoryMatches } from "./ownerWorkoutInventory.server";
import {workoutTarget} from "./workoutTarget.server";
import type {Context} from "@/lib/garmin/routineContracts.server";
/** Detached server transaction core. No public route or default-flow switch.
 * The adapter must do every read (including inventory/guard) in the same
 * transaction, and must translate removeFields into field deletes, not nulls.
 */
import { verifyHubOwner } from "@/lib/hubOwnerAuth";
import { isWorkoutPlan, type Plan } from "@/types/plan";
import {
  buildManualActivityFields, MANUAL_DERIVED_FIELDS, MANUAL_OPTIONAL_FIELDS,
  validateManualActivityInput, type ManualActivityInput,
} from "@/utils/manualActivity";

export type ManualMediationCommand = Readonly<{ workoutId: string; expectedRevision: string }> &
  ({ action: "edit"; input: ManualActivityInput } | { action: "delete" });
type Snapshot = Readonly<{
  revision?: string;
  workout?: Readonly<Record<string, unknown>>;
  /** Exact marker interpreted by the shared enrollment protocol. Unknown denies. */
  guard: "unrelated" | "protected" | "unknown";
  /** Exact current inventory; false on unsupported race/shoe/override/evidence or incomplete inventory. */
  supported: boolean;
  linked?: Readonly<{ race: boolean; performance: boolean; override?: Record<string, unknown>;
    dismissalProtected?: boolean; manualShoe: boolean; automaticKeys: readonly ("assignments" | "removedAt")[]; dismissed: readonly string[] }>;
  plans: readonly Plan[];
  protectedPlanIds: readonly string[];
}>;
type Changes = Readonly<{
  workout: { merge: Record<string, unknown>; removeFields: readonly string[] } | null;
  plans: readonly Plan[];
  cleanup?: Readonly<{ override?: "delete" | { clearAt: string }; manualShoe?: boolean;
    automaticKeys?: readonly ("assignments" | "removedAt")[]; dismissed?: readonly string[] }>;
}>;
type Tx = Readonly<{
  read(workoutId: string): Promise<Snapshot>;
  stage(workoutId: string, changes: Changes): void | false;
}>;
type Result = "updated" | "deleted" | "blocked" | "unavailable";
const denied = () => Error("Manual activity mediation unavailable");
export const exactRevision = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z$/;
export const workoutIdPattern = /^manual_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const instant = (value: unknown) => value instanceof Date ? value.getTime() : NaN;
export function localStart(input: ManualActivityInput, zone: string) {
  // The existing builder uses local wall time. Derive that wall time in the
  // server's independently pinned user zone rather than using its system zone.
  const wall = input.localDate + "T" + input.localTime;
  const nominal = Date.parse(wall + ":00Z");
  if (!Number.isFinite(nominal)) throw denied();
  const formatter = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric",
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const hits: number[] = [];
  for (let offset = -14 * 60; offset <= 14 * 60; offset += 15) {
    const value = nominal + offset * 60_000;
    if (formatter.format(value).replace(" ", "T") === wall) hits.push(value);
  }
  if (hits.length !== 1) throw denied(); // DST ambiguity/invalid wall times must be resolved explicitly.
  return new Date(hits[0]);
}

export function createManualActivityMediation(ports: {
  /** This callback must be an atomic server transaction, not batch-after-read. */
  transact<T>(uid: string, run: (tx: Tx) => Promise<T>): Promise<T>;
  /** Trusted server preference, never derived from caller geography or browser-supplied scope. */
  timeZone: string;
  verifyOwner?: typeof verifyHubOwner;
  now?: () => number;
}) {
  const { transact, timeZone, verifyOwner = verifyHubOwner, now = Date.now } = ports;
  return async (request: Request, command: ManualMediationCommand): Promise<Result> => {
    try {
      if (!exactRevision.test(command.expectedRevision) || !workoutIdPattern.test(command.workoutId) || request.signal.aborted) return "blocked";
      const auth = await verifyOwner(request);
      if (!auth.ok || !/^[A-Za-z0-9_-]{1,128}$/.test(auth.uid) || request.signal.aborted) return "blocked";
      const workoutId = command.workoutId;
      const date = new Date(now());
      if (!Number.isFinite(date.getTime())) return "blocked";
      let edit: Record<string, unknown> | undefined;
      if (command.action === "edit") {
        if (Object.keys(validateManualActivityInput(command.input, date)).length) return "blocked";
        edit = buildManualActivityFields(command.input);
        const start = localStart(command.input, timeZone);
        edit.startDate = start;
        edit.endDate = new Date(start.getTime() + command.input.durationSeconds * 1000);
        edit.updatedAt = date;
      } else if (command.action !== "delete") return "blocked";
      return await transact<Result>(auth.uid, async tx => {
        const state = await tx.read(workoutId);
        if (request.signal.aborted || state.guard !== "unrelated" || state.revision !== command.expectedRevision || !state.supported ||
            (state.workout?.entrySource !== "manual" || state.workout.publicationStatus === "withdrawn")) return "blocked";
        const previous = state.workout;
        const start = instant(previous.startDate);
        if (!Number.isFinite(start)) return "blocked";
        const day = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" });
        const release = !edit || previous.activityType !== edit.activityType ||
          day.format(start) !== day.format(instant(edit.startDate));
        const plans: Plan[] = [];
        if (release) for (const plan of state.plans) {
          if (!plan.weeks.some(w => w.entries.some(e => !!e && typeof e === "object" &&
              (e as { matchedWorkoutId?: string }).matchedWorkoutId === workoutId))) continue;
          if (!isWorkoutPlan(plan)) return "blocked";
          if (state.protectedPlanIds.includes(plan.id)) return "blocked";
          plans.push({ ...plan, updatedAt: date.toISOString(), weeks: plan.weeks.map(w => ({ ...w,
            entries: w.entries.map(e => {
              if (e.matchedWorkoutId !== workoutId) return e;
              const { matchedWorkoutId: _match, completedAt: _time, ...rest } = e;
              void _match; void _time;
              return { ...rest, completed: false };
            }),
          })) });
        }
        const changed = edit && ["durationSeconds", "distanceMiles", "activityType", "avgHeartRate"]
          .some(k => (previous[k] ?? null) !== (edit![k] ?? null));
        const linked = state.linked;
        if (linked?.race && (!edit || changed || start !== instant(edit.startDate))) return "blocked";
        if (!edit && (linked?.performance || linked?.dismissalProtected)) return "blocked";
        const override = linked?.override;
        const hasOverride = override && ["distanceMilesOverride", "durationSecondsOverride", "runTypeOverride"]
          .some(k => override[k] != null);
        const cleanup: Changes["cleanup"] = linked ? edit
          ? hasOverride ? { override: override.isExcluded === true ? { clearAt: date.toISOString() } : "delete" } : undefined
          : { ...(override ? { override: "delete" as const } : {}), manualShoe: linked.manualShoe,
            automaticKeys: linked.automaticKeys, dismissed: linked.dismissed }
          : undefined;
        if (request.signal.aborted) return "blocked";
        const staged = tx.stage(workoutId, { workout: edit ? { merge: edit, removeFields: [
          ...MANUAL_OPTIONAL_FIELDS.filter(k => !Object.hasOwn(edit!, k)), ...(changed ? MANUAL_DERIVED_FIELDS : []),
        ] } : null, plans, ...(cleanup ? { cleanup } : {}) });
        if (staged === false) return "blocked";
        return edit ? "updated" : "deleted";
      });
    } catch { return "unavailable"; }
  };
}

/** Existing dismissal writer stores the two members and their deterministic
 * compound path. Never infer membership from a substring of the path. */
export function classifyManualDismissals(rows: readonly { id: string; data(): Record<string, unknown> }[],
  target: string, selected?: string) {
  const ids: string[] = [];
  let held = false;
  const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
  for (const row of rows) {
    const { workoutId1: a, workoutId2: b, withdrawn } = row.data();
    if (withdrawn === true) continue;
    const mentions = a === target || b === target;
    if (!validId(a) || !validId(b) || a === b || [a, b].sort().join("_") !== row.id) {
      // Legacy malformed records resembling this target cannot be safely cleaned.
      if (mentions || row.id.includes(target)) held = true;
      continue;
    }
    if (!mentions) continue;
    if (selected === a || selected === b) { held = true; continue; }
    ids.push(row.id);
  }
  return { ids, held };
}

/** Exact default database binding. Do not use until a reviewed server runtime
 * supplies its effective identity and verifies the legacy fallback is closed. */
export async function createManualActivityFirestoreMediation(db: import("firebase-admin/firestore").Firestore,
  timeZone: string, receiptKey?:string, verifyOwner?:typeof verifyHubOwner,context?:Context,inventory?:import("./ownerWorkoutInventory.server").OwnerInventory) {
  if (!workoutTarget(db,context,undefined,inventory)) throw denied();
  const standing = inventory !== undefined && standingInventoryMatches(inventory);
  const allowed = (uid: string) => !inventory || uid === inventory.session.ownerID &&
    (standing ? inventory.guard() > 0 : !!context?.enabled());
  const { FieldValue, FieldPath } = await import("firebase-admin/firestore");
  return createManualActivityMediation({ timeZone,verifyOwner, now:inventory ? context?.now : undefined,
    transact: (uid, run) => {
      const started = Date.now();
      let stage = "transaction";
      return db.runTransaction(async native => {
      const user = "users/" + uid;
      if (!allowed(uid)) throw denied();
      const receipt = receiptKey && db.doc(user+"/workoutWriteReceipts/"+receiptKey);
      if (standing && receipt) {
        stage = "receipt";
        const prior = await native.get(receipt);
        if (prior.exists && prior.get("key") === receiptKey) return prior.get("result");
      }
      let mutation: Awaited<ReturnType<NonNullable<typeof inventory>["edit"]>> | undefined;
      const result=await run({
        async read(id) {
          stage = "inventory";
          mutation = await inventory?.edit(native,id,() => allowed(uid));
          stage = "workout and associations";
          const refs = ["garminEnrollmentWriteGuards/" + uid, user + "/healthWorkouts/" + id,
            user + "/workoutOverrides/" + id, user + "/performanceFeatures/" + id,
            user + "/shoeAssignments/manual", user + "/shoeAssignments/automatic"];
          const [[marker, workout, override, evidence, shoe, auto], plans, races, dismissed] = await Promise.all([
            native.getAll(...refs.map(p => db.doc(p))),
            native.get(db.collection(user + "/plans").limit(101)),
            native.get(db.collection(user + "/halfMarathonRaces").limit(101)),
            native.get(db.collection(user + "/dismissedDuplicates").limit(101)),
          ]);
          const selected = marker.data()?.workoutRef;
          const valid = !marker.exists || (typeof selected === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(selected));
          const raw = workout.data();
          const start = raw?.startDate;
          const rows = plans.docs.map(d => ({ ...d.data(), id: d.id } as Plan));
          const validPlans = rows.every(p => (p.planType === "workout" || p.planType === "running" || p.planType === undefined) &&
            Array.isArray(p.weeks) && p.weeks.every(w => w && Array.isArray(w.entries) && w.entries.every(e => e && typeof e === "object")));
          const protectedPlanIds = marker.exists && valid && typeof selected === "string" && validPlans
            ? rows.filter(p => p.weeks.some(w => w.entries.some(e => (e as { matchedWorkoutId?: string }).matchedWorkoutId === selected))).map(p => p.id) : [];
          const dismissal = classifyManualDismissals(dismissed.docs, id, typeof selected === "string" ? selected : undefined);
          const stamp = workout.updateTime;
          return {
            revision: stamp && new Date(stamp.seconds * 1000).toISOString().slice(0,19) + "." +
              String(stamp.nanoseconds).padStart(9,"0") + "Z",
            guard: !valid ? "unknown" : selected === id ? "protected" : "unrelated",
            supported: validPlans && plans.size <= 100 && races.size <= 100 && dismissed.size <= 100 &&
              (!override.exists || (!!override.data() && (override.data()?.isExcluded === undefined ||
                typeof override.data()?.isExcluded === "boolean"))) &&
              ["assignments", "removedAt"].every(k => auto.data()?.[k] === undefined ||
                (auto.data()?.[k] !== null && Object.getPrototypeOf(auto.data()![k]) === Object.prototype)),
            linked: {
              race: races.docs.some(d => JSON.stringify(d.data()).includes(id)),
              performance: evidence.exists, override: override.data(),
              dismissalProtected: dismissal.held,
              manualShoe: Object.hasOwn(shoe.data() ?? {}, id),
              automaticKeys: (["assignments", "removedAt"] as const).filter(k => Object.hasOwn(auto.data()?.[k] ?? {}, id)),
              dismissed: dismissal.ids,
            },
            workout: raw && { ...raw, startDate: typeof start?.toDate === "function" ? start.toDate() : start },
            plans: rows, protectedPlanIds,
          };
        },
        stage(id, changes) {
          stage = "workout changes";
          if (mutation && !mutation.manual(changes.workout?.merge ?? null)) return false;
          const ref = db.doc(user + "/healthWorkouts/" + id);
          if (!changes.workout) {
            if (standing) native.update(ref, { publicationStatus: "withdrawn", withdrawnAt: new Date() });
            else native.delete(ref);
          }
          else native.set(ref, { ...changes.workout.merge, ...Object.fromEntries(
            changes.workout.removeFields.map(field => [field, FieldValue.delete()])) }, { merge: true });
          const cleanup = changes.cleanup;
          if (cleanup?.override) {
            const override = db.doc(user + "/workoutOverrides/" + id);
            if (cleanup.override === "delete" && standing) native.update(override, {
              publicationStatus: "withdrawn", isExcluded: false, excludedAt: null, excludedReason: null,
              distanceMilesOverride: null, durationSecondsOverride: null, runTypeOverride: null,
            });
            else if (cleanup.override === "delete") native.delete(override);
            else native.update(override, { distanceMilesOverride: null, durationSecondsOverride: null,
              runTypeOverride: null, updatedAt: cleanup.override.clearAt });
          }
          if (cleanup?.manualShoe) native.update(db.doc(user + "/shoeAssignments/manual"), new FieldPath(id), FieldValue.delete());
          if (cleanup?.automaticKeys?.length) {
            const ref = db.doc(user + "/shoeAssignments/automatic");
            const args = cleanup.automaticKeys.flatMap(k => [new FieldPath(k, id), FieldValue.delete()]);
            native.update(ref, args[0] as InstanceType<typeof FieldPath>, args[1], ...args.slice(2));
          }
          for (const id of cleanup?.dismissed ?? []) {
            const ref = db.doc(user + "/dismissedDuplicates/" + id);
            if (standing) native.update(ref, { withdrawn: true });
            else native.delete(ref);
          }
          for (const plan of changes.plans) {
            // Modify only fresh weeks and the legacy touch timestamp. No re-normalization.
            native.update(db.doc(user + "/plans/" + plan.id), { weeks: plan.weeks, updatedAt: plan.updatedAt });
          }
        },
      });
      if (!allowed(uid)) throw denied();
      if (receipt && result !== "unavailable") native.create(receipt, { key: receiptKey, result });
      stage = "commit";
      return result;
      }, { maxAttempts: 1 }).catch((error: unknown) => {
        if (standing) {
          const code = error instanceof Error && "code" in error && Number.isInteger(error.code) ? error.code : undefined;
          console.warn(JSON.stringify({ event: "workout_edit_failed", stage, elapsedMs: Date.now() - started, code }));
        }
        throw error;
      });
    },
  });
}
