import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { FieldValue, type DocumentSnapshot, type Firestore } from "@google-cloud/firestore";
import { classifyGarminActivity, classifyGarminRunKind } from "../../src/lib/garmin/activityKinds";
import { matchesPublication, parseStoredDetail, workoutSummary, type StoredDetail } from "../../src/lib/garmin/d27Detail.server";
import { deriveMetrics } from "../../src/lib/garmin/d27Metrics.server";
import { digest, exact, requireR1 } from "../../src/lib/garmin/routineContracts.server";
import { routineEasternDay } from "../../src/lib/garmin/routineManualAdmission.server";
import { ineligible, syncLimits, type Candidate } from "../../src/lib/garmin/scheduledSync.server";
import type { Claim } from "../../src/lib/garmin/scheduledSyncStore.server";
import { isAuthorizedTrainingUser } from "../../src/lib/trainingAuthorization";
import { standingOwnerInventory } from "../../src/services/ownerWorkoutInventory.server";
import { qualifyGarminWorkout, type GarminWire } from "../../src/utils/garminWorkout";
import { validEnergy, validMetrics, type ActivityEnergy, type GarminMetrics } from "../../src/utils/garminMetrics";
import type { UserSettings } from "../../src/types/userSettings";
import type { WorkoutOverride } from "../../src/types/workoutOverride";

export type Target = {
  workoutId: string;
  date: string;
  typeKey: string;
  energy: "retained" | "original" | "acquire";
  expectedActiveKcal?: number;
  archiveSha256?: string;
};
export type Scope = { ownerAccount: string; ownerUid: string; expiresMs: number; targets: Target[] };
export type Action = "dry" | "apply" | "verify" | "undo";
type Publication = { id: string; claim: string; object: StoredDetail; summary: GarminWire;
  fingerprint: string; outcome: string; startMs: number; backfillDate?: string };
export type EvidenceRequest = {
  operation: string; target: Target; row: Candidate; record: Publication;
  stored: ReturnType<typeof parseStoredDetail>;
};
export type Ports = {
  db: Firestore; uid: string; account: string; current(): boolean;
  imported(key: string, row: Candidate): Promise<Claim | undefined>;
  read(key: string, object: StoredDetail): Promise<string>;
  energy(request: EvidenceRequest): Promise<ActivityEnergy | undefined>;
};

const hex = /^[a-f0-9]{64}$/;
export function validateScope(scope: Scope, account: string, uid: string, now: number) {
  exact(scope, "ownerAccount ownerUid expiresMs targets");
  requireR1(account === scope.ownerAccount && isAuthorizedTrainingUser(account, true) &&
    scope.ownerUid === uid && /^[A-Za-z0-9_-]{1,128}$/.test(uid) &&
    Number.isSafeInteger(scope.expiresMs) && scope.expiresMs > now && scope.expiresMs <= now + 3600000 &&
    Array.isArray(scope.targets) && scope.targets.length > 0 && scope.targets.length <= syncLimits.acquisitionsPerSync &&
    new Set(scope.targets.map(t => t.workoutId)).size === scope.targets.length);
  for (const t of scope.targets) {
    exact(t, "workoutId date typeKey energy" + (t.energy === "retained" ? "" : " expectedActiveKcal") +
      (t.energy === "original" ? " archiveSha256" : ""));
    requireR1(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(t.workoutId) &&
      /^\d{4}-\d\d-\d\d$/.test(t.date) && t.date >= "2026-11-30" && t.date <= routineEasternDay(now) &&
      /^[a-z0-9_]{1,96}$/.test(t.typeKey) && ["retained", "original", "acquire"].includes(t.energy) &&
      (t.energy === "retained" || (Number.isInteger(t.expectedActiveKcal) && t.expectedActiveKcal! >= 0)) &&
      (t.energy !== "original" || hex.test(t.archiveSha256!)));
  }
}

// Firestore returns sorted map keys. Bind both the original object construction
// order and the prepared-claim replay order, never a different field or value.
function checkReceipt(record: Publication, settlement: string) {
  const { object, claim, id, fingerprint } = record;
  exact(object, "key generation sha256 bytes");
  const { key, generation, bytes, sha256 } = object;
  requireR1(key === "r1/owner/d27/" + claim + ".json" && /^[1-9]\d{0,29}$/.test(generation) &&
    hex.test(sha256) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= syncLimits.bytesPerAcquisition &&
    /^[1-9]\d{0,18}$/.test(id) && hex.test(claim) &&
    matchesPublication(record, fingerprint, settlement));
}

const stamp = (doc: DocumentSnapshot) => doc.updateTime ? [doc.updateTime.seconds, doc.updateTime.nanoseconds] : null;
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item);
}
type Review = { expiresMs: number; operation: string; binding: string; before: GarminMetrics | null; parentStamp: number[] | null };
type Audit = Review & { after: GarminMetrics; checksum: string };

export async function repairMetric(ports: Ports, scope: Scope, target: Target, action: Action = "dry", review?: Review) {
  const { db, uid, account } = ports;
  const current = () => ports.current() && Date.now() < scope.expiresMs;
  validateScope(scope, account, uid, Date.now());
  requireR1(current() && scope.targets.includes(target) && ["dry", "apply", "verify", "undo"].includes(action) &&
    (action === "dry" ? !review : review && hex.test(review.operation)));
  const { workoutId, date, typeKey } = target;
  const inventory = standingOwnerInventory(db, uid, current);
  const root = db.doc("users/" + uid);
  const parent = root.collection("healthWorkouts").doc(workoutId);
  const control = root.collection("ownerWorkoutControl");
  const receipt = control.doc("d27-pub-" + workoutId);
  const receiptData = await db.runTransaction(async tx => (await tx.get(receipt)).data() as Publication, { readOnly: true });
  const { claim, object, startMs, summary } = receiptData;
  const row: Candidate = { id: receiptData.id, startMs, type: typeKey, backfillDate: receiptData.backfillDate };
  const kind = summary.kind ?? "outdoor_run";
  requireR1(receiptData.outcome === "published" && summary.workoutId === workoutId &&
    workoutId === claim.slice(0, 8) + "-" + claim.slice(8, 12) + "-4" + claim.slice(13, 16) +
      "-8" + claim.slice(17, 20) + "-" + claim.slice(20, 32) && routineEasternDay(startMs) === date &&
    (classifyGarminRunKind(typeKey) ?? classifyGarminActivity(typeKey)) === kind &&
    !ineligible(row, { allRuns: "schema" in summary || !!row.backfillDate || !summary.kind, addedFromMs: startMs }));
  const imported = await ports.imported(claim, row);
  requireR1(imported?.state === "imported" && imported.id === row.id && imported.startMs === startMs &&
    (!imported.type || imported.type === typeKey) && imported.backfillDate === row.backfillDate);
  const raw = await ports.read(claim, object);
  requireR1(Buffer.byteLength(raw) === object.bytes && createHash("sha256").update(raw).digest("hex") === object.sha256);
  const stored = parseStoredDetail(raw, row);
  requireR1(isDeepStrictEqual(workoutSummary(stored, workoutId, object.sha256,
    summary.publicationRevision, summary.importedMs, true), summary));

  async function transact(write: boolean, energy?: ActivityEnergy) {
    return db.runTransaction(async tx => {
      const binding = await inventory.metricBinding(tx, workoutId);
      const [doc, pub, prefs, edit] = await tx.getAll(parent, receipt, root.collection("settings").doc("prefs"),
        root.collection("workoutOverrides").doc(workoutId));
      const data = doc.data()!;
      const { d27Metrics: existing, ...structural } = data;
      requireR1(doc.exists && data.workoutId === workoutId && data.sourceProvider === "garmin" &&
        data.publicationStatus === "published" && isDeepStrictEqual(data.d27Summary, summary) &&
        isDeepStrictEqual(pub.data(), receiptData) && binding.row.key === claim &&
        binding.row.binding === object.sha256 && binding.row.startMs === startMs &&
        binding.row.activity === qualifyGarminWorkout(summary).activityType &&
        (!edit.exists || edit.get("publicationStatus") !== "withdrawn") &&
        (existing === undefined || validMetrics(existing, qualifyGarminWorkout(summary), kind)));
      checkReceipt(receiptData, binding.row.settlement!);
      const bound = digest(canonical([account, uid, target, structural, binding, receiptData, imported,
        stamp(pub), stamp(prefs), prefs.data(), stamp(edit), edit.data()]));
      const before: GarminMetrics | null = existing ?? null;
      const parentStamp = stamp(doc);
      const expiresMs = review?.expiresMs ?? scope.expiresMs;
      const operation = digest(canonical([bound, before, parentStamp, expiresMs]));
      const plan = { expiresMs, operation, binding: bound, before, parentStamp };
      const evidence = { kind, date, publicationRevision: summary.publicationRevision,
        generation: object.generation, sha256: object.sha256, inventoryChecksum: binding.checksum,
        receiptFingerprint: receiptData.fingerprint, settingsVersion: stamp(prefs), overrideVersion: stamp(edit),
        coverage: stored.detail.coverage.hr, pauseState: stored.detail.coverage.pauseState };
      const key = review?.operation ?? operation;
      const journal = control.doc("d27-metric-" + key);
      const undo = control.doc("d27-undo-" + key);
      const [applied, undone] = await tx.getAll(journal, undo);
      const fresh = async () => {
        requireR1(isDeepStrictEqual(await ports.imported(claim, row), imported) && current() && Date.now() < scope.expiresMs);
      };
      if (review) {
        requireR1(review.binding === bound && (action !== "apply" || expiresMs === scope.expiresMs) &&
          key === digest(canonical([bound, review.before, review.parentStamp, expiresMs])));
        if (applied.exists) {
          const audit = applied.data() as Audit;
          requireR1(audit.operation === key && audit.binding === bound && isDeepStrictEqual(audit.before, review.before) &&
            audit.checksum === digest(canonical([key, audit.before, audit.after])) &&
            isDeepStrictEqual(before, undone.exists ? audit.before : audit.after) &&
            isDeepStrictEqual(parentStamp, stamp(undone.exists ? undone : applied)));
          await fresh();
          if (undone.exists) {
            requireR1(undone.get("checksum") === audit.checksum && action !== "apply");
            return { status: "undone", metrics: before };
          }
          if (action === "undo") {
            if (!write) return { status: "ready" };
            tx.update(parent, { d27Metrics: audit.before ?? FieldValue.delete() });
            tx.create(undo, { operation: key, checksum: audit.checksum });
            return { status: "undone", metrics: audit.before };
          }
          return { status: "verified", metrics: before };
        }
        requireR1(!undone.exists && key === operation && (action === "apply" || action === "verify"));
      }
      const candidate = deriveMetrics(summary, { detail: stored.detail, energy: before?.energy ?? stored.energy ?? energy },
        prefs.data() as UserSettings | undefined, edit.data() as WorkoutOverride | undefined);
      if (before?.load && candidate && !candidate.load) candidate.load = before.load;
      const next = candidate ?? before;
      const missing = !next?.energy && target.energy !== "retained";
      if (target.energy !== "retained" && next?.energy)
        requireR1(next.energy.totalKcal - next.energy.restingKcal === target.expectedActiveKcal);
      await fresh();
      if (action === "verify") return { status: !missing && isDeepStrictEqual(next, before) ? "unchanged" : "unapplied", metrics: before };
      if (!write) return { status: action === "dry" ? "dry" : "ready",
        plan, evidence, metrics: next, energy: next?.energy ? "available" : missing ? target.energy : "needs-original", missing };
      requireR1(action === "apply" && review);
      if (!next || isDeepStrictEqual(next, before)) return { status: "unchanged", metrics: before };
      tx.update(parent, { d27Metrics: next });
      tx.create(journal, { ...plan, evidence, after: next, checksum: digest(canonical([key, before, next])) });
      return { status: "applied", metrics: next };
    }, write ? { maxAttempts: 1 } : { readOnly: true });
  }
  const preview = await transact(false);
  if (preview.status !== "ready") return preview;
  let energy: ActivityEnergy | undefined;
  if (action === "apply" && preview.missing) {
    energy = await ports.energy({ target, operation: review!.operation, row, record: receiptData, stored });
    requireR1(validEnergy(energy, kind) && energy.totalKcal - energy.restingKcal === target.expectedActiveKcal);
  }
  return transact(true, energy);
}
