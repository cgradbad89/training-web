import { randomUUID } from "node:crypto";
import { dailyHealthRange, shiftCalendarDate, splitDateRange } from "./dailyHealthSync";
import { runBackfillFloor } from "./runLimits";
import { classifyGarminActivity, classifyGarminRunKind, isBackfillKind } from "./activityKinds";
import { routineEasternDay } from "./routineManualAdmission.server";

// Never log arbitrary error names, codes, messages or provider data.
export function logSyncFailure(category: "activation" | "health_checkpoint" | "publisher", error: unknown) {
  const name = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError"
    : error instanceof SyntaxError ? "SyntaxError" : "Error";
  console.error(category, name);
}

export const firstActivity = Object.freeze({
  id: "25474794651",
  startMs: Date.parse("2026-12-22T16:13:04Z"),
});
export const cutoff = Date.parse("2026-12-22T14:10:05.310Z");
const excluded = new Set(["25474549910", "25443734995"]);

export const syncLimits = Object.freeze({
  elapsed: 120_000,
  acquisitionElapsed: 30_000,
  sendsPerDiscovery: 5,
  tokenAttemptElapsed: 10_000,
  tokenRetryDelay: 2_000,
  sendsPerAcquisition: 4,
  bytesPerAcquisition: 8 * 1024 * 1024,
  dailyAcquisitions: 6,
  monthlyAcquisitions: 100,
  acquisitionsPerSync: 6,
  // Six slow imports do not fit in one run. Start one only with time to finish
  // and publish it, and leave the rest to the same-day retry.
  acquisitionStartMargin: 45_000,
  // How long a failing added activity may hold the
  // checkpoint. It must stay below scanDays, or it would block later imports.
  addedKindRetry: 3 * 86_400_000,
  // Days of activities per check. One check a day must cover more than one day
  // or it could never catch up.
  scanDays: 7,
  // The daily run and at most three retries of its unfinished part.
  scheduledAttempts: 4,
  // Daily health has its own counter and never uses the acquisition caps.
  dailyHealthPulls: 6,
  healthElapsed: 30_000,
  healthMinimumElapsed: 10_000,
  healthWindows: 4,
  healthBytes: 4 * 1024 * 1024,
  dailyManualChecks: 2,
  manualCooldown: 10 * 60_000,
  storageCeiling: 10 * 1024 * 1024 * 1024,
  // Track full-rate conservative estimates in integer microdollars.
  discoveryReserve: 4_500,
  healthReserve: 4_500,
  acquisitionReserve: 12_000,
  minimumMonthlyReserve: 500_000,
  warning: 5_000_000,
  stop: 8_000_000,
  cap: 10_000_000,
});

export interface ScanPlan {
  recent: { from: string; through: string };
  catchUp: { from: string; through: string } | null;
  nextScanDate: string;
  nextScanDateIfCatchUpFails: string;
}

export function planScan(scanDate: string, through: string): ScanPlan {
  const recent = { from: shiftCalendarDate(through, 1 - syncLimits.scanDays), through };
  const yesterday = shiftCalendarDate(through, -1);
  const next = shiftCalendarDate(scanDate, syncLimits.scanDays);
  const gap = scanDate < recent.from;
  const resume = next < recent.from ? next : recent.from;
  return {
    recent,
    catchUp: gap ? { from: scanDate, through: shiftCalendarDate(resume, -1) } : null,
    nextScanDate: gap && resume < recent.from ? resume : yesterday,
    nextScanDateIfCatchUpFails: gap ? scanDate : yesterday,
  };
}

export type Trigger = "manual" | "scheduled" | "one_time";
export type Candidate = {
  id: string;
  startMs: number;
  type: string;
  /** Only on a non-run claim admitted inside an armed Eastern date range. */
  backfillDate?: string;
};
export type SkipReason = "excluded" | "before_cutoff" | "before_activation" | "other_activity_type" | "manual_or_structured" |
  "outdoor_unverified" | "recording_unverified" | "identity_changed" | "overlaps_workout" | "already_imported" |
  "manual_entry" | "not_original" | "file_mismatch" | "file_unsupported" | "over_limit" | "already_recorded" | "attempts_exhausted";
export type DelayReason = "credential_expired" | "access_token_expired" | "provider_unavailable" | "provider_rate_limited" |
  "pending_settlement" | "acquisition_limit" | "budget_limit" | "storage_limit" | "incomplete_discovery" | "decoder_unavailable";
export type SyncIssue = { id: string; startMs: number; state: "skipped" | "deferred"; reason: SkipReason | DelayReason };
export type SyncResult = {
  status: "imported" | "nothing_new" | "paused" | "deferred" | "failed";
  importedActivityIds: string[];
  issues: SyncIssue[];
  errorCode?: DelayReason | "already_running" | "manual_limit" | "first_import_required";
  ranAt: string;
};
export type Acquisition =
  | { state: "skipped"; reason: SkipReason }
  | { state: "normalized"; bytes: Buffer; sha256: string };
export type SyncOutcome =
  | { state: "imported" }
  | { state: "skipped"; reason: SkipReason }
  | { state: "deferred"; reason: DelayReason };
export class SyncFailure extends Error {
  constructor(readonly reason: DelayReason) { super(reason); }
}

export type SyncState = {
  schema: "garmin-d27/v1";
  paused: boolean;
  hourly: boolean;
  firstArmed: boolean;
  firstStarted: boolean;
  firstSettled: boolean;
  active: { id: string; until: number } | null;
  day: string;
  month: string;
  estimatedMicros: number;
  storageBytes: number;
  monthAcquisitions: number;
  dayAcquisitions: number;
  manualChecks: number;
  lastManual: number;
  lastScheduledHour: number;
  // An inclusive local-date checkpoint. Move this only after a complete
  // scan. With the queue enabled, a durable claim suffices for each run.
  scanDate: string;
  routineFromMs: number;
  last: SyncResult | null;
  issues: SyncIssue[];
};
// Kept outside SyncState: the previous worker rejects unknown control fields,
// so a rollback has to find that document unchanged.
export type DailySyncState = {
  schema: "garmin-d27-daily/v1";
  day: string;
  month: string;
  scheduledAttempts: number;
  workoutsDone: boolean;
  healthDone: boolean;
  dayPulls: number;
  monthPulls: number;
  // The newest calendarDate with stored values. The next pull resumes here.
  newestStored: string | null;
  /** Absent on legacy state, 1 while filling, 2 after reaching the current window. */
  fieldsVersion?: 1 | 2;
  backfilledThrough?: string | null;
  last: { status: "stored" | "nothing_new" | "failed"; days: number; errorCode?: DelayReason; ranAt: string } | null;
};
export type HealthWindow = { startDate: string; endDate: string };
export type SyncStore = {
  update<T>(mutate: (state: SyncState, daily: DailySyncState) => T): Promise<T>;
};
export function initialDailyState(now: number): DailySyncState {
  const day = routineEasternDay(now);
  return { schema: "garmin-d27-daily/v1", day, month: day.slice(0, 7), scheduledAttempts: 0, workoutsDone: false,
    healthDone: false, dayPulls: 0, monthPulls: 0, newestStored: null, last: null };
}
export function rollDaily(daily: DailySyncState, now: number) {
  const day = routineEasternDay(now);
  if (day !== daily.day) Object.assign(daily, { day, scheduledAttempts: 0, workoutsDone: false, healthDone: false, dayPulls: 0 });
  if (day.slice(0, 7) !== daily.month) Object.assign(daily, { month: day.slice(0, 7), monthPulls: 0 });
}
export function initialSyncState(now: number): SyncState {
  const day = routineEasternDay(now);
  return {
    schema: "garmin-d27/v1", paused: true, hourly: false, firstArmed: false, firstStarted: false,
    firstSettled: false, active: null, day, month: day.slice(0, 7),
    estimatedMicros: syncLimits.minimumMonthlyReserve, storageBytes: 0,
    monthAcquisitions: 0, dayAcquisitions: 0, manualChecks: 0,
    lastManual: 0, lastScheduledHour: -1, scanDate: day, routineFromMs: 0, last: null, issues: [],
  };
}

export function rollCalendar(state: SyncState, now: number) {
  const day = routineEasternDay(now);
  const month = day.slice(0, 7);
  if (day !== state.day) {
    state.day = day;
    state.dayAcquisitions = 0;
    state.manualChecks = 0;
  }
  if (month !== state.month) {
    state.month = month;
    state.monthAcquisitions = 0;
    state.estimatedMicros = syncLimits.minimumMonthlyReserve;
  }
}

/** Treadmill and non-run imports. Off unless the worker says "on". */
export function addedKindsEnabled(value: string | undefined) {
  if (value !== undefined && value !== "" && value !== "off" && value !== "on")
    throw Error("GARMIN_D27_ADDED_KINDS must be on or off");
  return value === "on";
}
export const runImportPolicy = 3;
export const maxClaimAttempts = 3;
export interface EligibilityWindow { addedFromMs?: number; allRuns: boolean; backfillFromMs?: number }
export interface BackfillState {
  schema: "garmin-d27-backfill/v1";
  fromDate: string;
  throughDate: string;
  nextDate: string | null;
  armedMs: number;
}
export function allRunsEnabled(value: string | undefined): boolean {
  if (value !== undefined && value !== "off" && value !== "on") throw Error("GARMIN_D27_ALL_RUNS must be on or off");
  return value === "on";
}
function isAdded(row: Candidate) {
  const kind = classifyGarminActivity(row.type);
  return kind !== null && kind !== "outdoor_run";
}

export function isBackfillWorkout(row: Candidate) {
  const kind = classifyGarminActivity(row.type);
  return isBackfillKind(kind) && row.startMs >= runBackfillFloor &&
    row.backfillDate === routineEasternDay(row.startMs);
}

function admitBackfill(row: Candidate, range: BackfillState | null): Candidate {
  if (!range?.nextDate) return row;
  const date = routineEasternDay(row.startMs);
  if (date < range.fromDate || date > range.throughDate) return row;
  const marked = { ...row, backfillDate: date };
  return isBackfillWorkout(marked) ? marked : row;
}

/** `addedFromMs` is when the added kinds were first turned on. Absent means they are off. */
export function ineligible(row: Candidate, window?: number | EligibilityWindow): SkipReason | undefined {
  if (excluded.has(row.id)) return "excluded";
  if (typeof window === "object" && window.allRuns && classifyGarminRunKind(row.type)) {
    if (row.startMs < Math.max(runBackfillFloor, window.backfillFromMs ?? runBackfillFloor)) return "before_cutoff";
    return;
  }
  const addedFromMs = typeof window === "object" ? window.addedFromMs : window;
  if (typeof window === "object" && window.allRuns && addedFromMs !== undefined && isBackfillWorkout(row)) return;
  if (row.startMs < cutoff) return "before_cutoff";
  if (row.type === "running") return;
  if (addedFromMs === undefined || !isAdded(row)) return "other_activity_type";
  if (row.startMs < addedFromMs) return "before_activation";
}

/** What to keep on the claim after a skipped acquisition. The file types of the
 * added kinds are not proven on live data, so a later worker may try them again. */
export function claimAfterSkip(row: Candidate, reason: SkipReason) {
  return isAdded(row) ? { state: "retryable" as const } : { state: "skipped" as const, reason };
}

type Staged = { state: "new" | "queued" } | { state: "skipped"; reason: SkipReason };
export interface RunQueue {
  stage(rows: Candidate[], signal: AbortSignal, check: () => Promise<void>): Promise<Staged[]>;
  unfinishedClaims(limit: number): Promise<Candidate[]>;
  retryableSkips(policy: number, limit: number): Promise<Candidate[]>;
  readBackfill(): Promise<BackfillState | null>;
  updateBackfill(mutate: (state: BackfillState) => void): Promise<void>;
}
type Ports = {
  runQueue?: RunQueue;
  store: SyncStore;
  now?: () => number;
  discover(date: string, endDate: string, signal: AbortSignal, check: () => Promise<void>): Promise<Candidate[]>;
  settle(row: Candidate, reserve: () => Promise<DelayReason | undefined>, signal: AbortSignal, check: () => Promise<void>, queued?: boolean): Promise<SyncOutcome>;
  /** Stores every window and returns the dates it stored. */
  pullHealth(windows: HealthWindow[], signal: AbortSignal, check: () => Promise<void>,
    confirmed: (through: string) => void): Promise<string[]>;
  /** When the added kinds were first turned on. Absent or undefined means they are off. */
  addedKindsFrom?(): Promise<number | undefined>;
};

// Another attempt today cannot change these.
const settledForToday = new Set<string>(["credential_expired", "budget_limit", "storage_limit"]);
export function addBudgetReserve(state: SyncState, reserve: number) {
  const previous = state.estimatedMicros;
  state.estimatedMicros += reserve;
  if (previous < syncLimits.warning && state.estimatedMicros >= syncLimits.warning)
    console.warn(JSON.stringify({ event: "garmin_d27_monthly_cost_warning", month: state.month,
      estimatedMicros: state.estimatedMicros }));
}
const syncError = (error: unknown): DelayReason => error instanceof SyncFailure ? error.reason : "provider_unavailable";

/** Whether Cloud Scheduler should call again today. It stops on its own limit too. */
export function scheduledRetryDue(state: SyncState, daily: DailySyncState, result: SyncResult, now: number) {
  if (state.paused || !state.hourly || !state.firstSettled || result.errorCode === "budget_limit") return false;
  if (routineEasternDay(now) !== daily.day) return result.errorCode === "already_running";
  return !(daily.workoutsDone && daily.healthDone) && daily.scheduledAttempts < syncLimits.scheduledAttempts;
}

export function createGarminSync({ store, discover, settle, pullHealth, addedKindsFrom, runQueue, now = Date.now }: Ports) {
  return async function runGarminSync(trigger: Trigger, parent: AbortSignal): Promise<SyncResult> {
    const start = now();
    const id = randomUUID();
    const result: SyncResult = {
      status: "nothing_new", importedActivityIds: [], issues: [], ranAt: new Date(start).toISOString(),
    };
    parent.throwIfAborted();
    const admission = await store.update((s, daily) => {
      rollCalendar(s, start);
      rollDaily(daily, start);
      if (s.active && s.active.until > start) return { error: "already_running" } as const;
      if (trigger !== "one_time" && !s.firstSettled) return { error: "first_import_required" } as const;
      if (trigger === "one_time" ? !s.firstArmed || s.firstStarted || s.hourly || !s.paused : s.paused ||
        (trigger === "scheduled" && !s.hourly)) return { paused: true } as const;
      if (trigger === "scheduled" && ((daily.workoutsDone && daily.healthDone) ||
        daily.scheduledAttempts >= syncLimits.scheduledAttempts)) return { paused: true } as const;
      if (trigger === "manual" && (s.manualChecks >= syncLimits.dailyManualChecks ||
        start - s.lastManual < syncLimits.manualCooldown)) return { error: "manual_limit" } as const;
      // A retry repeats only the part that has not finished today.
      const workouts = trigger !== "scheduled" || !daily.workoutsDone;
      const wantsHealth = trigger !== "one_time" && daily.dayPulls < syncLimits.dailyHealthPulls &&
        (trigger === "manual" || !daily.healthDone);
      if (!workouts && !wantsHealth) return { paused: true } as const;
      const reserve = trigger === "one_time" ? 0 : workouts ? syncLimits.discoveryReserve : syncLimits.healthReserve;
      if (s.estimatedMicros >= syncLimits.stop || s.estimatedMicros + reserve > syncLimits.stop)
        return { error: "budget_limit" } as const;
      s.active = { id, until: start + syncLimits.elapsed };
      addBudgetReserve(s, reserve);
      // Workouts keep their place when only one of the two still fits.
      const health = wantsHealth && (!workouts || s.estimatedMicros + syncLimits.healthReserve <= syncLimits.stop);
      if (health) {
        if (workouts) addBudgetReserve(s, syncLimits.healthReserve);
        daily.dayPulls++;
        daily.monthPulls++;
      }
      if (trigger === "manual") {
        s.manualChecks++;
        s.lastManual = start;
      }
      if (trigger === "scheduled") {
        daily.scheduledAttempts++;
        s.lastScheduledHour = Math.floor(start / 3_600_000);
      }
      if (trigger === "one_time") s.firstStarted = true;
      return { from: s.scanDate, through: s.day, routineFromMs: s.routineFromMs,
        workouts, health, newestStored: daily.newestStored,
        backfillFields: daily.fieldsVersion === 2 ? undefined : { backfilledThrough: daily.backfilledThrough ?? null } } as const;
    });
    if ("paused" in admission) return { ...result, status: "paused" };
    if ("error" in admission) return { ...result, status: "deferred", errorCode: admission.error };

    const signal = AbortSignal.any([parent, AbortSignal.timeout(syncLimits.elapsed)]);
    function current(s: SyncState) {
      signal.throwIfAborted();
      if (s.active?.id !== id || now() >= s.active.until || (trigger !== "one_time" && s.paused))
        throw new SyncFailure("pending_settlement");
    }
    const check = () => store.update(current);
    let acquisitions = 0;
    const { from, through, routineFromMs } = admission;
    // The legacy path reads from the checkpoint. The run queue always scans the most recent seven dates.
    const dayBehind = shiftCalendarDate(through, -1);
    const scanEnd = shiftCalendarDate(from, syncLimits.scanDays - 1);
    const endDate = scanEnd < through ? scanEnd : through;
    const queue = trigger === "one_time" ? undefined : runQueue;
    const scan = queue ? planScan(from, through) : undefined;
    let nextScanDate = scan?.nextScanDateIfCatchUpFails;
    const resolvedImports = new Set<string>();
    const reserve = () => store.update(s => {
      current(s);
      rollCalendar(s, now());
      if (now() + syncLimits.acquisitionStartMargin > start + syncLimits.elapsed) return "acquisition_limit";
      if (acquisitions >= syncLimits.acquisitionsPerSync || s.dayAcquisitions >= syncLimits.dailyAcquisitions ||
        s.monthAcquisitions >= syncLimits.monthlyAcquisitions) return "acquisition_limit";
      if (s.estimatedMicros >= syncLimits.stop ||
        s.estimatedMicros + syncLimits.acquisitionReserve > syncLimits.stop) return "budget_limit";
      if (s.storageBytes + syncLimits.bytesPerAcquisition > syncLimits.storageCeiling) return "storage_limit";
      addBudgetReserve(s, syncLimits.acquisitionReserve);
      s.storageBytes += syncLimits.bytesPerAcquisition;
      s.dayAcquisitions++;
      s.monthAcquisitions++;
      return undefined;
    }).then(reason => {
      if (!reason) acquisitions++;
      return reason;
    });
    let advance = false;
    let complete = false;
    if (admission.workouts) try {
      const candidates = trigger === "one_time"
        ? [{ ...firstActivity, type: "running" }]
        : scan ? await discover(scan.recent.from, scan.recent.through, signal, check)
        : await discover(from, endDate, signal, check);
      if (candidates.length > 80) throw new SyncFailure("incomplete_discovery");
      // An unreadable start time holds the added kinds back. It never stops outdoor runs.
      let addedFromMs: number | undefined, unreadable = false;
      if (trigger !== "one_time" && addedKindsFrom) try {
        addedFromMs = await addedKindsFrom();
      } catch (error) { logSyncFailure("activation", error); addedFromMs = 0; unreadable = true; }
      if (queue && scan) {
        const { stage: stageClaims } = queue;
        const seen = new Set<string>();
        const window = { allRuns: true, addedFromMs };
        const later: Candidate[] = [];
        const backfill = await queue.readBackfill();
        const ordinary = new Map<string, Candidate>();
        const historical: Candidate[] = [];
        const reopened: Candidate[] = [];
        function ordinaryReason(row: Candidate): SkipReason | undefined {
          return ineligible(row, window) ?? (row.startMs < routineFromMs ? "before_activation" : undefined);
        }
        function note(row: Candidate, outcome: SyncOutcome) {
          if (outcome.state === "imported") result.importedActivityIds.push(row.id);
          else if (outcome.reason === "already_imported") resolvedImports.add(row.id);
          else result.issues.push({ id: row.id, startMs: row.startMs, ...outcome });
        }
        async function stage(rows: Candidate[], source: "recent" | "queue" | "catchUp" | "backfill") {
          const claims: Candidate[] = [];
          for (const candidate of rows) {
            if (seen.has(candidate.id)) continue;
            const legacy = source === "queue" && !candidate.type;
            const run = legacy || !!classifyGarminRunKind(candidate.type);
            const row = run || addedFromMs === undefined ? candidate : admitBackfill(candidate, backfill);
            const ordinaryWorkout = !run && !isBackfillWorkout(row);
            if (ordinaryWorkout && source !== "queue") {
              // A prior armed claim can still appear in the queue after this
              // range closes. Let it supersede a recent observation of the id.
              if (source === "recent") ordinary.set(row.id, row);
              continue;
            }
            seen.add(row.id);
            ordinary.delete(row.id);
            // A pending ordinary claim keeps both activation fences. Its presence
            // in the queue alone never authorizes a historical import.
            const reason = ordinaryWorkout ? ordinaryReason(row)
              : ineligible(legacy ? { ...row, type: "running" } : row, window);
            if (reason) note(row, { state: "skipped", reason });
            else claims.push(row);
          }
          const staged = claims.length ? await stageClaims(claims, signal, check) : [];
          if (staged.length !== claims.length) throw new SyncFailure("pending_settlement");
          const ready: Candidate[] = [];
          staged.forEach((item, index) => {
            const row = claims[index];
            if (item.state === "skipped") note(row, item);
            else if (isBackfillWorkout(row)) historical.push(row);
            else if (row.type && !classifyGarminRunKind(row.type)) reopened.push(row);
            else if (source === "recent" && item.state === "queued") later.push(row);
            else ready.push(row);
          });
          return ready;
        }
        async function processRows(rows: Candidate[], queued = true) {
          for (const row of rows) {
            await check();
            try {
              if (unreadable && row.type && !classifyGarminRunKind(row.type)) throw new SyncFailure("pending_settlement");
              note(row, await settle(row, reserve, signal, check, queued));
            } catch (error) {
              note(row, { state: "deferred", reason: error instanceof SyncFailure ? error.reason : "pending_settlement" });
            }
          }
        }
        // Durability and same-day retry are separate decisions. Once staged,
        // a timeout cannot strand a listed run behind the date checkpoint.
        const fresh = await stage(candidates.sort((a, b) => b.startMs - a.startMs), "recent");
        advance = true;
        await processRows(fresh);
        const pending = await queue.unfinishedClaims(80);
        const retries = await queue.retryableSkips(runImportPolicy, 80);
        await processRows([...later, ...await stage([...pending, ...retries], "queue")]);
        async function extraWindow(first: string, end: string, source: "catchUp" | "backfill") {
          await store.update(s => {
            current(s);
            if (s.estimatedMicros + syncLimits.discoveryReserve > syncLimits.stop) throw new SyncFailure("budget_limit");
            addBudgetReserve(s, syncLimits.discoveryReserve);
          });
          const rows = await discover(first, end, signal, check);
          if (rows.length > 80) throw new SyncFailure("incomplete_discovery");
          const ready = await stage(rows, source);
          await check();
          return ready;
        }

        if (scan.catchUp) {
          const ready = await extraWindow(scan.catchUp.from, scan.catchUp.through, "catchUp");
          nextScanDate = scan.nextScanDate;
          await processRows(ready);
        }
        if (backfill?.nextDate) {
          const first = backfill.nextDate;
          const last = shiftCalendarDate(first, syncLimits.scanDays - 1);
          const end = last < backfill.throughDate ? last : backfill.throughDate;
          const ready = await extraWindow(first, end, "backfill");
          await queue.updateBackfill(state => {
            if (state.armedMs !== backfill.armedMs || state.nextDate !== first) throw new SyncFailure("pending_settlement");
            state.nextDate = end === state.throughDate ? null : shiftCalendarDate(end, 1);
          });
          await processRows(ready);
        }
        // Spend any remaining slots on other workouts only after every
        // source of runs. The historical claims already survive interruption.
        const recent: Candidate[] = [];
        for (const row of ordinary.values()) {
          const reason = ordinaryReason(row);
          if (reason) note(row, { state: "skipped", reason });
          else recent.push(row);
        }
        // Use durable settlement even when recent discovery also listed the
        // row. A capped acquisition must survive the end of the seven-day scan.
        await processRows(reopened);
        await processRows(recent, false);
        await processRows(historical);
        complete = !result.issues.some(issue => issue.state === "deferred");
        result.status = result.importedActivityIds.length ? "imported" : complete ? "nothing_new" : "deferred";
      } else {
        // Outdoor runs go first, so the added kinds cannot use up their time or limits.
        const last = (row: Candidate) => Number(addedFromMs !== undefined && isAdded(row));
        let holding = false;
        for (const candidate of candidates.sort((a, b) => last(a) - last(b) || a.startMs - b.startMs || a.id.localeCompare(b.id))) {
          await check();
          const reason = ineligible(candidate, addedFromMs) ?? (trigger !== "one_time" && candidate.id !== firstActivity.id &&
            candidate.startMs < routineFromMs ? "before_activation" : undefined);
          const attempt = (): Promise<SyncOutcome> => settle(candidate, reserve, signal, check);
          const failed = { state: "deferred", reason: "pending_settlement" } as const;
          const outcome: SyncOutcome = reason ? { state: "skipped", reason } : !isAdded(candidate) ? await attempt() :
            // One bad activity is reported. The next check() still stops a lost or paused run.
            unreadable ? failed : await attempt().catch(() => failed);
          if (outcome.state === "imported") result.importedActivityIds.push(candidate.id);
          else result.issues.push({ id: candidate.id, startMs: candidate.startMs, ...outcome });
          holding ||= outcome.state === "deferred" && !(isAdded(candidate) &&
            (outcome.reason === "provider_unavailable" || outcome.reason === "pending_settlement") &&
            start - candidate.startMs > syncLimits.addedKindRetry);
        }
        complete = advance = !holding;
        result.status = result.importedActivityIds.length ? "imported" : advance ? "nothing_new" : "deferred";
      }
    } catch (error) {
      result.status = result.importedActivityIds.length ? "imported" : "failed";
      result.errorCode = syncError(error);
    }
    if (queue) result.issues = result.issues.slice(0, 80);
    // Save the workout outcome before daily health starts, so nothing below can
    // change it. The lock stays held until both are finished.
    if (admission.workouts) await store.update((s, daily) => {
      if (s.active?.id !== id) throw new SyncFailure("pending_settlement");
      if (!admission.health) s.active = null;
      if (trigger === "one_time" && result.importedActivityIds.includes(firstActivity.id)) {
        s.firstSettled = true;
        s.routineFromMs = start;
      }
      if (advance && trigger !== "one_time") s.scanDate = nextScanDate ??
        (endDate < dayBehind ? shiftCalendarDate(endDate, 1) : dayBehind);
      // A manual run finishes the scheduled work only after that was tried.
      if (trigger === "scheduled" || (trigger === "manual" && daily.scheduledAttempts > 0))
        daily.workoutsDone ||= workoutsSettled(s, result, complete);
      s.last = result;
      const resolved = new Set([...resolvedImports, ...result.importedActivityIds, ...result.issues.map(issue => issue.id)]);
      s.issues = [...result.issues, ...s.issues.filter(issue => !resolved.has(issue.id) && (!queue || issue.reason !== "already_imported"))].slice(0, 80);
    });
    if (admission.health) await runHealth(admission.newestStored, admission.backfillFields);
    return result;

    async function runHealth(newestStored: string | null, backfill?: { backfilledThrough: string | null }) {
      const ranAt = new Date(now()).toISOString();
      const range = dailyHealthRange(newestStored, through, backfill);
      const all = splitDateRange(range.startDate, range.endDate);
      const windows = all.slice(0, syncLimits.healthWindows);
      let last: NonNullable<DailySyncState["last"]>;
      let newest = newestStored;
      let confirmedThrough: string | undefined;
      const confirm = (date: string) => {
        if (date >= range.startDate && date <= windows[windows.length - 1].endDate &&
            (!confirmedThrough || date > confirmedThrough)) confirmedThrough = date;
      };
      try {
        const remaining = Math.min(syncLimits.healthElapsed, start + syncLimits.elapsed - now());
        if (remaining < syncLimits.healthMinimumElapsed) throw new SyncFailure("provider_unavailable");
        const stored = await pullHealth(windows, AbortSignal.any([signal, AbortSignal.timeout(remaining)]), check, confirm);
        // A successful return covers all reported dates, even sparse windows.
        if (stored.length) confirm(windows[windows.length - 1].endDate);
        last = { status: stored.length ? "stored" : "nothing_new", days: stored.length, ranAt };
        // A cut-short range without data must still move forward.
        const reached = [...stored, ...(windows.length < all.length ? [windows[windows.length - 1].endDate] : [])];
        newest = reached.reduce<string | null>((a, b) => a && a > b ? a : b, newestStored);
      } catch (error) {
        last = { status: "failed", days: 0, errorCode: syncError(error), ranAt };
      }
      try {
        await store.update((s, daily) => {
          if (s.active?.id !== id) return;
          s.active = null;
          daily.last = last;
          daily.newestStored = newest;
          if (backfill && confirmedThrough) {
            daily.backfilledThrough = confirmedThrough;
            daily.fieldsVersion = confirmedThrough === through ? 2 : 1;
          }
          if (trigger === "scheduled" || daily.scheduledAttempts > 0)
            daily.healthDone ||= last.status !== "failed" || settledForToday.has(last.errorCode ?? "");
        });
      } catch (error) { logSyncFailure("health_checkpoint", error); }
    }
  };
}

function workoutsSettled(state: SyncState, { errorCode, issues }: SyncResult, complete: boolean) {
  if (complete) return true;
  if (errorCode) return settledForToday.has(errorCode);
  // An import limit settles the day only when the day or month cap caused it.
  const capped = state.dayAcquisitions >= syncLimits.dailyAcquisitions || state.monthAcquisitions >= syncLimits.monthlyAcquisitions;
  return issues.every(({ state: outcome, reason }) => outcome === "skipped" || settledForToday.has(reason) ||
    (reason === "acquisition_limit" && capped));
}
