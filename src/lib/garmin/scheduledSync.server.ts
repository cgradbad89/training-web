import { randomUUID } from "node:crypto";
import { routineEasternDay } from "./routineManualAdmission.server";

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
  acquisitionsPerSync: 2,
  dailyManualChecks: 2,
  manualCooldown: 10 * 60_000,
  storageCeiling: 10 * 1024 * 1024 * 1024,
  // Track full-rate conservative estimates in integer microdollars.
  discoveryReserve: 4_500,
  acquisitionReserve: 12_000,
  minimumMonthlyReserve: 500_000,
  warning: 5_000_000,
  stop: 8_000_000,
  cap: 10_000_000,
});

export type Trigger = "manual" | "scheduled" | "one_time";
export type Candidate = { id: string; startMs: number; type: string };
export type SkipReason = "excluded" | "before_cutoff" | "before_activation" | "other_activity_type" | "manual_or_structured" |
  "outdoor_unverified" | "identity_changed" | "overlaps_workout" | "already_imported";
export type DelayReason = "credential_expired" | "access_token_expired" | "provider_unavailable" | "provider_rate_limited" |
  "pending_settlement" | "acquisition_limit" | "budget_limit" | "storage_limit" | "incomplete_discovery";
export type SyncIssue = { id: string; startMs: number; state: "skipped" | "deferred"; reason: SkipReason | DelayReason };
export type SyncResult = {
  status: "imported" | "nothing_new" | "paused" | "deferred" | "failed";
  importedActivityIds: string[];
  issues: SyncIssue[];
  errorCode?: DelayReason | "already_running" | "manual_limit" | "first_import_required";
  ranAt: string;
};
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
  // scan and when all returned candidates have durable decisions.
  scanDate: string;
  routineFromMs: number;
  last: SyncResult | null;
  issues: SyncIssue[];
};
export type SyncStore = {
  update<T>(mutate: (state: SyncState) => T): Promise<T>;
};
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

export function ineligible(row: Candidate): SkipReason | undefined {
  if (excluded.has(row.id)) return "excluded";
  if (row.startMs < cutoff) return "before_cutoff";
  if (row.type !== "running") return "other_activity_type";
}

type Ports = {
  store: SyncStore;
  now?: () => number;
  discover(date: string, endDate: string, signal: AbortSignal, check: () => Promise<void>): Promise<Candidate[]>;
  settle(row: Candidate, reserve: () => Promise<DelayReason | undefined>, signal: AbortSignal, check: () => Promise<void>): Promise<SyncOutcome>;
};

const nextDate = (date: string) => new Date(Date.parse(date + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
const previousDate = (date: string) => new Date(Date.parse(date + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
function addBudgetReserve(state: SyncState, reserve: number) {
  const previous = state.estimatedMicros;
  state.estimatedMicros += reserve;
  if (previous < syncLimits.warning && state.estimatedMicros >= syncLimits.warning)
    console.warn(JSON.stringify({ event: "garmin_d27_monthly_cost_warning", month: state.month,
      estimatedMicros: state.estimatedMicros }));
}
const syncError = (error: unknown): DelayReason => error instanceof SyncFailure ? error.reason : "provider_unavailable";

export function createGarminSync({ store, discover, settle, now = Date.now }: Ports) {
  return async function runGarminSync(trigger: Trigger, parent: AbortSignal): Promise<SyncResult> {
    const start = now();
    const id = randomUUID();
    const result: SyncResult = {
      status: "nothing_new", importedActivityIds: [], issues: [], ranAt: new Date(start).toISOString(),
    };
    parent.throwIfAborted();
    const admission = await store.update(s => {
      rollCalendar(s, start);
      if (s.active && s.active.until > start) return { error: "already_running" } as const;
      if (trigger !== "one_time" && !s.firstSettled) return { error: "first_import_required" } as const;
      if (trigger === "one_time" ? !s.firstArmed || s.firstStarted || s.hourly || !s.paused : s.paused ||
        (trigger === "scheduled" && !s.hourly)) return { paused: true } as const;
      const hour = Math.floor(start / 3_600_000);
      if (trigger === "scheduled" && hour <= s.lastScheduledHour) return { paused: true } as const;
      if (trigger === "manual" && (s.manualChecks >= syncLimits.dailyManualChecks ||
        start - s.lastManual < syncLimits.manualCooldown)) return { error: "manual_limit" } as const;
      const reserve = trigger === "one_time" ? 0 : syncLimits.discoveryReserve;
      if (s.estimatedMicros >= syncLimits.stop || s.estimatedMicros + reserve > syncLimits.stop)
        return { error: "budget_limit" } as const;
      s.active = { id, until: start + syncLimits.elapsed };
      addBudgetReserve(s, reserve);
      if (trigger === "manual") {
        s.manualChecks++;
        s.lastManual = start;
      }
      if (trigger === "scheduled") s.lastScheduledHour = hour;
      if (trigger === "one_time") s.firstStarted = true;
      return { from: s.scanDate, through: s.day, routineFromMs: s.routineFromMs } as const;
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
    // Once caught up, recheck yesterday for delayed device uploads. While
    // catching up, work through the backlog one day per completed check.
    const dayBehind = previousDate(through);
    const endDate = from < dayBehind ? from : through;
    let advance = false;
    try {
      const candidates = trigger === "one_time"
        ? [{ ...firstActivity, type: "running" }]
        : await discover(from, endDate, signal, check);
      if (candidates.length > 80) throw new SyncFailure("incomplete_discovery");
      for (const candidate of candidates.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))) {
        await check();
        const reason = ineligible(candidate) ?? (trigger !== "one_time" && candidate.id !== firstActivity.id &&
          candidate.startMs < routineFromMs ? "before_activation" : undefined);
        const outcome: SyncOutcome = reason ? { state: "skipped", reason } :
          await settle(candidate, () => store.update(s => {
            current(s);
            rollCalendar(s, now());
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
          }), signal, check);
        if (outcome.state === "imported") result.importedActivityIds.push(candidate.id);
        else result.issues.push({ id: candidate.id, startMs: candidate.startMs, ...outcome });
      }
      advance = result.issues.every(issue => issue.state !== "deferred");
      result.status = result.importedActivityIds.length ? "imported" : advance ? "nothing_new" : "deferred";
    } catch (error) {
      result.status = result.importedActivityIds.length ? "imported" : "failed";
      result.errorCode = syncError(error);
    }
    return store.update(s => {
      if (s.active?.id !== id) throw new SyncFailure("pending_settlement");
      s.active = null;
      if (trigger === "one_time" && result.importedActivityIds.includes(firstActivity.id)) {
        s.firstSettled = true;
        s.routineFromMs = start;
      }
      if (advance && trigger !== "one_time") s.scanDate = endDate < dayBehind ? nextDate(endDate) : dayBehind;
      s.last = result;
      const resolved = new Set([...result.importedActivityIds, ...result.issues.map(issue => issue.id)]);
      s.issues = [...result.issues, ...s.issues.filter(issue => !resolved.has(issue.id))].slice(0, 80);
      return result;
    });
  };
}
