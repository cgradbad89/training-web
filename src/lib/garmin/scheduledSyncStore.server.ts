import { stripUndefined } from "@/utils/stripUndefined";
import type { Firestore } from "@google-cloud/firestore";
import { ownerRoot } from "./routineStore.server";
import { exact, requireR1 } from "./routineContracts.server";
import { ownerDatabase, ownerProject } from "./routineOwnerAuthority.server";
import type { StoredDetail } from "./d27Detail.server";
import { day } from "./providerResponses";
import { classifyGarminActivity, classifyGarminRunKind, isBackfillKind } from "./activityKinds";
import { routineEasternDay } from "./routineManualAdmission.server";
import { runBackfillFloor } from "./runLimits";
import { addBudgetReserve, rollCalendar, syncLimits, initialDailyState, isBackfillWorkout, maxClaimAttempts, runImportPolicy, type BackfillState, type Candidate, type DailySyncState, type SkipReason, type SyncState } from "./scheduledSync.server";

export type Claim = {
  type?: string;
  backfillDate?: string;
  policy?: number;
  attempts?: number;
  id: string;
  startMs: number;
  state: "acquiring" | "awaiting_object" | "prepared" | "imported" | "skipped" | "retryable";
  sha256?: string;
  object?: StoredDetail;
  reason?: SkipReason;
};

// A reason is reopened only by the policy that changed its admission rule.
// Use the same keys for the single-field query and the transactional recheck.
const retryPolicy = new Map<SkipReason, number>([
  ["identity_changed", 2], ["manual_or_structured", 2], ["outdoor_unverified", 2],
  ["recording_unverified", 3], ["file_unsupported", 3], ["file_mismatch", 3],
]);

export function retryableSkip(claim: Claim, policy: number): boolean {
  if (claim.state !== "skipped" || !claim.reason) return false;
  const threshold = retryPolicy.get(claim.reason);
  return threshold !== undefined && policy >= threshold && (claim.policy ?? 1) < threshold;
}

function parseBackfill(raw: unknown): BackfillState {
  exact(raw, "schema fromDate throughDate nextDate armedMs");
  const data = raw as BackfillState;
  requireR1(data.schema === "garmin-d27-backfill/v1" && day(data.fromDate) && day(data.throughDate) &&
    Number.isSafeInteger(data.armedMs) && data.armedMs > 0 && data.fromDate >= routineEasternDay(runBackfillFloor) &&
    data.fromDate <= data.throughDate && data.throughDate <= routineEasternDay(data.armedMs) &&
    (data.nextDate === null || (day(data.nextDate) && data.nextDate >= data.fromDate && data.nextDate <= data.throughDate)));
  return data;
}

/** One exact imported activity, one check. No discovery or claim mutation. */
export function reserveMetricAttempt(s: SyncState, now: number, attempts: number, lease: string) {
  rollCalendar(s, now);
  requireR1(s.firstSettled && !s.paused && !s.active &&
    Number.isInteger(attempts) && attempts >= 0 && attempts < maxClaimAttempts &&
    s.manualChecks < syncLimits.dailyManualChecks && now - s.lastManual >= syncLimits.manualCooldown &&
    s.dayAcquisitions < syncLimits.dailyAcquisitions && s.monthAcquisitions < syncLimits.monthlyAcquisitions &&
    s.estimatedMicros + syncLimits.acquisitionReserve <= syncLimits.stop &&
    s.storageBytes + syncLimits.bytesPerAcquisition <= syncLimits.storageCeiling);
  s.manualChecks++;
  s.lastManual = now;
  s.dayAcquisitions++;
  s.monthAcquisitions++;
  s.storageBytes += syncLimits.bytesPerAcquisition;
  addBudgetReserve(s, syncLimits.acquisitionReserve);
  s.active = { id: lease, until: now + syncLimits.elapsed };
}

export function scheduledSyncStore(db: Firestore, ownerUid: string) {
  requireR1(db.databaseId === ownerDatabase && "projectId" in db && db.projectId === ownerProject);
  const owner = db.doc(ownerRoot(ownerUid));
  const control = owner.collection("d27").doc("control");
  const backfill = owner.collection("d27").doc("backfill");
  const claims = owner.collection("d27Claims");
  const dailyRef = owner.collection("d27").doc("daily");
  // Its own document: the previous worker rejects unknown fields in the others.
  const addedKindsRef = owner.collection("d27").doc("added-kinds");
  // Absent until the first run of a worker that knows it.
  function parseDaily(raw: unknown): DailySyncState {
    if (raw === undefined) return initialDailyState(Date.now());
    const data = raw as DailySyncState;
    const original = "schema day month scheduledAttempts workoutsDone healthDone dayPulls monthPulls newestStored last";
    const extended = data?.fieldsVersion !== undefined;
    exact(raw, extended ? original + " fieldsVersion backfilledThrough" : original);
    if (extended) requireR1((data.fieldsVersion === 1 || data.fieldsVersion === 2) &&
      day(data.backfilledThrough) && data.backfilledThrough >= "2026-11-30" && data.backfilledThrough <= data.day);
    requireR1(data.schema === "garmin-d27-daily/v1" && /^\d{4}-\d\d-\d\d$/.test(data.day) && /^\d{4}-\d\d$/.test(data.month) &&
      typeof data.workoutsDone === "boolean" && typeof data.healthDone === "boolean" &&
      [data.scheduledAttempts, data.dayPulls, data.monthPulls].every(v => Number.isSafeInteger(v) && v >= 0) &&
      (data.newestStored === null || /^\d{4}-\d\d-\d\d$/.test(data.newestStored)));
    return data;
  }
  function parseState(raw: unknown): SyncState {
    exact(raw, "schema paused hourly firstArmed firstStarted firstSettled active day month estimatedMicros storageBytes monthAcquisitions dayAcquisitions manualChecks lastManual lastScheduledHour scanDate routineFromMs last issues");
    const data = raw as SyncState;
    requireR1(data.schema === "garmin-d27/v1" &&
      [data.paused, data.hourly, data.firstArmed, data.firstStarted, data.firstSettled].every(v => typeof v === "boolean") &&
      [data.estimatedMicros, data.storageBytes, data.monthAcquisitions, data.dayAcquisitions,
        data.manualChecks, data.lastManual, data.routineFromMs].every(v => Number.isSafeInteger(v) && v >= 0) &&
      Number.isSafeInteger(data.lastScheduledHour) && /^\d{4}-\d\d-\d\d$/.test(data.day) &&
      /^\d{4}-\d\d$/.test(data.month) && /^\d{4}-\d\d-\d\d$/.test(data.scanDate) &&
      Array.isArray(data.issues) && data.issues.length <= 80 &&
      (data.active === null || (/^[\da-f-]{36}$/.test(data.active?.id) && Number.isSafeInteger(data.active?.until))));
    return data as SyncState;
  }
  function claimRef(key: string) {
    requireR1(/^[a-f0-9]{64}$/.test(key));
    return claims.doc(key);
  }
  function checkClaim(data: Claim | undefined, row: Candidate) {
    requireR1(!data || (data.id === row.id && data.startMs === row.startMs &&
      /^[1-9][0-9]{0,18}$/.test(data.id) && Number.isSafeInteger(data.startMs) &&
      (data.type === undefined || /^[A-Za-z0-9_]{1,96}$/.test(data.type)) &&
      (data.backfillDate === undefined || isBackfillWorkout({ ...data, type: data.type ?? "" })) &&
      (data.policy === undefined || (Number.isSafeInteger(data.policy) && data.policy >= 1)) &&
      (data.attempts === undefined || (Number.isSafeInteger(data.attempts) && data.attempts >= 0 && data.attempts <= maxClaimAttempts)) &&
      ["acquiring", "awaiting_object", "prepared", "imported", "skipped", "retryable"].includes(data.state)));
    return data;
  }
  const unfinished = () => claims.where("state", "in", ["retryable", "acquiring", "awaiting_object", "prepared"]);
  // Old claims have neither type nor policy. Query a single indexed field and
  // page past already-upgraded skips instead of excluding missing fields.
  async function pending(limit: number, policy?: number): Promise<Candidate[]> {
    requireR1(Number.isSafeInteger(limit) && limit > 0 && limit <= 80);
    const query = policy === undefined
      ? unfinished()
      : claims.where("reason", "in", [...retryPolicy.keys()]);
    const rows: Candidate[] = [], workouts: Candidate[] = [];
    // Page past non-runs even when they fill a whole page. A waiting
    // workout must never displace a run from this check's bounded queue.
    let page = await query.limit(80).get();
    for (;;) {
      for (const doc of page.docs) {
        const data = doc.data() as Claim;
        if (policy !== undefined && !retryableSkip(data, policy)) continue;
        // Empty type is internal only. Resolve it from authenticated detail.
        const row = { id: data.id, startMs: data.startMs, type: data.type ?? "" };
        const nonRun = row.type && !classifyGarminRunKind(row.type);
        if (nonRun && !isBackfillKind(classifyGarminActivity(row.type))) continue;
        checkClaim(data, row);
        if (nonRun) {
          if (workouts.length < limit) workouts.push(data.backfillDate ? { ...row, backfillDate: data.backfillDate } : row);
          continue;
        }
        rows.push(row);
        if (rows.length === limit) return rows;
      }
      if (page.size < 80) return rows.concat(workouts.slice(0, limit - rows.length));
      page = await query.startAfter(page.docs[page.size - 1]).limit(80).get();
    }
  }
  return {
    waitingCount: async () => (await unfinished().limit(80).get()).size,
    unfinishedClaims: (limit: number) => pending(limit),
    retryableSkips: (policy: number, limit: number) => pending(limit, policy),
    async readBackfill() {
      const raw = (await backfill.get()).data();
      return raw === undefined ? null : parseBackfill(raw);
    },
    updateBackfill(mutate: (state: BackfillState) => void) {
      return db.runTransaction(async tx => {
        const state = parseBackfill((await tx.get(backfill)).data());
        mutate(state);
        tx.set(backfill, stripUndefined(parseBackfill(state)));
      }, { maxAttempts: 1 });
    },
    armBackfill(state: BackfillState) {
      return db.runTransaction(async tx => {
        const previous = (await tx.get(backfill)).data();
        requireR1((previous === undefined || parseBackfill(previous).nextDate === null) && state.nextDate === state.fromDate);
        tx.set(backfill, stripUndefined(parseBackfill(state)));
      });
    },
    retryRecorded(id: string) {
      return db.runTransaction(async tx => {
        const matches = await tx.get(claims.where("id", "==", id).limit(2));
        requireR1(matches.size === 1);
        const doc = matches.docs[0];
        const data = doc.data() as Claim;
        checkClaim(data, { id, startMs: data.startMs, type: data.type ?? "" });
        requireR1(data.state === "skipped" && data.reason === "already_recorded" && !data.object && !data.sha256);
        tx.set(doc.ref, stripUndefined({ id, startMs: data.startMs, type: data.type,
          backfillDate: data.backfillDate, policy: runImportPolicy, attempts: data.attempts ?? 0, state: "retryable" }));
      });
    },
    async read() {
      const row = await control.get();
      return parseState(row.data());
    },
    async readDaily() {
      return parseDaily((await dailyRef.get()).data());
    },
    update<T>(mutate: (state: SyncState, daily: DailySyncState) => T) {
      return db.runTransaction(async tx => {
        const [row, dailyRow] = await tx.getAll(control, dailyRef);
        const state = parseState(row.data());
        const daily = parseDaily(dailyRow.data());
        const before = JSON.stringify(state);
        const dailyBefore = JSON.stringify(daily);
        const result = mutate(state, daily);
        if (JSON.stringify(state) !== before) tx.set(control, stripUndefined(state));
        if (JSON.stringify(daily) !== dailyBefore) tx.set(dailyRef, stripUndefined(daily));
        return result;
      }, { maxAttempts: 1 });
    },
    // A spent attempt survives interruption. The imported claim remains terminal.
    // A lost response never permits a resend under the same reviewed operation.
    reserveMetric(key: string, row: Candidate, operation: string, lease: string, current: () => boolean) {
      const attempts = owner.collection("d27").doc("metrics-" + key);
      return db.runTransaction(async tx => {
        const [head, source, journal] = await tx.getAll(control, claimRef(key), attempts);
        const claim = checkClaim(source.data() as Claim, row);
        const history = journal.data();
        if (history) exact(history, "operations");
        const previous: string[] = history ? history.operations : [];
        requireR1(current() && claim?.state === "imported" && (!claim.type || claim.type === row.type) &&
          Array.isArray(previous) && previous.every(value => /^[a-f0-9]{64}$/.test(value)) && !previous.includes(operation) && /^[a-f0-9]{64}$/.test(operation));
        const state = parseState(head.data());
        reserveMetricAttempt(state, Date.now(), Math.max(claim.attempts ?? 1, 1) + previous.length, lease);
        tx.set(control, state);
        tx.set(attempts, { operations: [...previous, operation] });
      }, { maxAttempts: 1 });
    },
    async existingClaim(key: string, row: Candidate) {
      const data = (await claimRef(key).get()).data() as Claim | undefined;
      return checkClaim(data, { ...row, startMs: data?.startMs ?? row.startMs });
    },
    async claim(key: string, row: Candidate) {
      return checkClaim((await claimRef(key).get()).data() as Claim | undefined, row);
    },
    changeClaim(key: string, row: Candidate, expected: Claim["state"] | undefined,
      next: Omit<Claim, "id" | "startMs">) {
      return db.runTransaction(async tx => {
        const ref = claimRef(key);
        const current = checkClaim((await tx.get(ref)).data() as Claim | undefined, row);
        requireR1(current?.state === expected);
        tx.set(ref, stripUndefined({ id: row.id, startMs: row.startMs,
          backfillDate: current?.backfillDate,
          type: current?.type, policy: current?.policy, attempts: current?.attempts, ...next }));
      }, { maxAttempts: 1 });
    },
    /** When the added kinds were first turned on. The first call stores it and nothing changes it later. */
    async metricActivation() {
      const data = (await addedKindsRef.get()).data();
      exact(data, "schema fromMs");
      requireR1(data?.schema === "garmin-d27-added-kinds/v1" && Number.isSafeInteger(data.fromMs) && data.fromMs > 0);
      return data.fromMs as number;
    },
    addedKindsFrom(now: number) {
      return db.runTransaction(async tx => {
        const data = (await tx.get(addedKindsRef)).data() as { schema: string; fromMs: number } | undefined;
        if (!data) {
          requireR1(Number.isSafeInteger(now) && now > 0);
          tx.create(addedKindsRef, { schema: "garmin-d27-added-kinds/v1", fromMs: now });
          return now;
        }
        exact(data, "schema fromMs");
        requireR1(data.schema === "garmin-d27-added-kinds/v1" && Number.isSafeInteger(data.fromMs) && data.fromMs > 0);
        return data.fromMs;
      });
    },
    initialize(state: SyncState) { return control.create(stripUndefined(parseState(state))); },
  };
}
