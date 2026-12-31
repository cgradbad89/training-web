import { liveJournal } from "./runningVo2Live.server";
import type { RunningLive } from "./runningVo2Authority.server";
import { runningVo2ScheduleEnabled } from "./runningVo2Gate";
import { decodeRunningWindow, runningRange } from "./runningVo2Review.server";
import { runningJournal, type RunningAccess, type RunningOutcome } from "./runningVo2Journal.server";
import { createGarminSync, syncLimits, type SyncResult, type Trigger } from "./scheduledSync.server";
import { routineEasternDay } from "./routineManualAdmission.server";

type Ports = Parameters<typeof createGarminSync>[0];
type Code = RunningOutcome["code"];
type Window = { firstAuthorizedDate: string; today: string };
const maxBytes = 64 * 1024;
const maxTime = 5000;

/** One already authenticated, account-bound session, borrowed from the same
 * successful pull. No key, token exchange, authorization header or retry API. */
export type RunningSession = {
  accountDigest: string;
  sendOnce(request: { method: "GET"; path: string; redirect: "error"; accept: "application/json";
    signal: AbortSignal; maxBytes: number }): Promise<{ status: number; chunks: AsyncIterable<Uint8Array> }>;
};
type Lane = {
  db: Parameters<typeof runningJournal>[0];
  access: RunningAccess;
  live?: RunningLive;
  session: RunningSession;
};

async function receive(session: RunningSession, window: Window, signal: AbortSignal) {
  const { path } = runningRange(window)!;
  signal.throwIfAborted();
  const response = await session.sendOnce({ path, method: "GET", redirect: "error",
    accept: "application/json", signal, maxBytes });
  if (response.status === 429) return { code: "quota" } as const;
  if (response.status === 401 || response.status === 403) return { code: "denied" } as const;
  if (response.status !== 200 && response.status !== 204) return { code: "failed" } as const;
  const body = new Uint8Array(maxBytes);
  let n = 0;
  for await (const chunk of response.chunks) {
    signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array)) return { code: "malformed" } as const;
    if (chunk.byteLength > maxBytes - n) return { code: "oversize" } as const;
    body.set(chunk, n);
    n += chunk.byteLength;
  }
  if (response.status === 204) return { code: n ? "malformed" : "empty" } as const;
  return n ? { code: "received", bytes: body.subarray(0, n) } as const : { code: "malformed" } as const;
}

/** Bound the exchange even if the injected transport never resolves. No
 * late reply can publish. Only normalized, explicitly sporting results leave. */
export async function receiveRunningWindow(session: RunningSession, window: Window,
  now: () => number, parent: AbortSignal, strict = false): Promise<RunningOutcome> {
  if (!runningVo2ScheduleEnabled()) throw Error("Running source disabled");
  const started = performance.now();
  const cancel = new AbortController();
  const signal = AbortSignal.any([parent, cancel.signal]);
  const timer = setTimeout(() => cancel.abort(), maxTime);
  let code: Code, bytes: Uint8Array | null = null;
  let rejectLate: () => void;
  const timeout = new Promise<never>((_, reject) => { rejectLate = () => reject(Error("Expired")); });
  signal.addEventListener("abort", rejectLate!, { once: true });
  try {
    const result = await Promise.race([receive(session, window, signal), timeout]);
    code = result.code;
    if ("bytes" in result) bytes = result.bytes ?? null;
  } catch {
    code = signal.aborted ? "timeout" : "failed";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", rejectLate!);
    cancel.abort();
  }
  const observedAt = now();
  if (strict && (performance.now() - started >= maxTime || parent.aborted)) {
    code = "timeout";
    bytes = null;
  }
  const results = decodeRunningWindow(window, observedAt, bytes, strict);
  if (code === "received" && results.some(r => r.result.status === "failed")) code = "malformed";
  if (code !== "received" && code !== "empty") {
    for (const row of results) row.result = { status: "failed" };
  }
  return { observedAt, code, results };
}

async function afterSuccess(lane: Lane, result: SyncResult, now: () => number, signal: AbortSignal) {
  const { session, db, access } = lane;
  const start = Date.parse(result.ranAt);
  const due = () => !signal.aborted && runningVo2ScheduleEnabled() && session.accountDigest === access.accountDigest &&
    now() + maxTime < start + syncLimits.elapsed && routineEasternDay(now()) === routineEasternDay(start);
  if (!due()) return;
  const journal = lane.live ? liveJournal(db, access, lane.live) : runningJournal(db, access);
  const booking = await journal.reserve(result, now());
  if (!booking || !due()) return;
  await journal.confirm(booking);
  if (!due()) return;
  const date = lane.live?.role === "qualification" ? lane.live.qualificationDate : undefined;
  const outcome = await receiveRunningWindow(session, {
    firstAuthorizedDate: date ?? access.firstDate, today: date ?? booking.date,
  }, now, signal, !!lane.live);
  if (signal.aborted || !runningVo2ScheduleEnabled() || session.accountDigest !== access.accountDigest) return;
  return journal.publish(booking, outcome);
}

/** The worker supplies its daily port without a live running authority.
 * The borrowed session never crosses two invocations. No optional
 * failure can change ordinary health publication or trigger scheduler retry. */
export function createRunningVo2Sync(ports: Omit<Ports, "pullHealth"> & {
  pullHealth(...args: [...Parameters<Ports["pullHealth"]>, ((lane: Lane) => void) | undefined]): Promise<string[]>;
}) {
  return async (trigger: Trigger, signal: AbortSignal): Promise<SyncResult> => {
    let borrowed: Lane | undefined;
    const run = createGarminSync({ ...ports, async pullHealth(...args) {
      let candidate: Lane | undefined;
      const dates = await ports.pullHealth(...args, trigger === "scheduled" && runningVo2ScheduleEnabled()
        ? lane => { candidate = lane; } : undefined);
      if (trigger === "scheduled" && runningVo2ScheduleEnabled()) borrowed = candidate;
      return dates;
    } });
    const result = await run(trigger, signal);
    if (borrowed && !signal.aborted && (result.status === "imported" || result.status === "nothing_new")) {
      try { await afterSuccess(borrowed, result, ports.now ?? Date.now, signal); }
      catch {
        // An ambiguous commit consumes the day. Never log owner/provider data.
        console.warn("Running VO2 settlement requires review");
      }
    }
    return result;
  };
}
