import { stripUndefined } from "@/utils/stripUndefined";
import type { Firestore } from "@google-cloud/firestore";
import { ownerRoot } from "./routineStore.server";
import { exact, requireR1 } from "./routineContracts.server";
import { ownerDatabase, ownerProject } from "./routineOwnerAuthority.server";
import type { StoredDetail } from "./d27Detail.server";
import { initialDailyState, type Candidate, type DailySyncState, type SkipReason, type SyncState } from "./scheduledSync.server";

type Claim = {
  id: string;
  startMs: number;
  state: "acquiring" | "awaiting_object" | "prepared" | "imported" | "skipped" | "retryable";
  sha256?: string;
  object?: StoredDetail;
  reason?: SkipReason;
};

export function scheduledSyncStore(db: Firestore, ownerUid: string) {
  requireR1(db.databaseId === ownerDatabase && "projectId" in db && db.projectId === ownerProject);
  const owner = db.doc(ownerRoot(ownerUid));
  const control = owner.collection("d27").doc("control");
  const dailyRef = owner.collection("d27").doc("daily");
  // Its own document: the previous worker rejects unknown fields in the others.
  const addedKindsRef = owner.collection("d27").doc("added-kinds");
  // Absent until the first run of a worker that knows it.
  function parseDaily(raw: unknown): DailySyncState {
    if (raw === undefined) return initialDailyState(Date.now());
    exact(raw, "schema day month scheduledAttempts workoutsDone healthDone dayPulls monthPulls newestStored last");
    const data = raw as DailySyncState;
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
    return owner.collection("d27Claims").doc(key);
  }
  function checkClaim(data: Claim | undefined, row: Candidate) {
    requireR1(!data || (data.id === row.id && data.startMs === row.startMs &&
      ["acquiring", "awaiting_object", "prepared", "imported", "skipped", "retryable"].includes(data.state)));
    return data;
  }
  return {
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
    async claim(key: string, row: Candidate) {
      return checkClaim((await claimRef(key).get()).data() as Claim | undefined, row);
    },
    changeClaim(key: string, row: Candidate, expected: Claim["state"] | undefined,
      next: Omit<Claim, "id" | "startMs">) {
      return db.runTransaction(async tx => {
        const ref = claimRef(key);
        const current = checkClaim((await tx.get(ref)).data() as Claim | undefined, row);
        requireR1(current?.state === expected);
        tx.set(ref, stripUndefined({ id: row.id, startMs: row.startMs, ...next }));
      }, { maxAttempts: 1 });
    },
    /** When the added kinds were first turned on. The first call stores it and nothing changes it later. */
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
