import { isDeepStrictEqual } from "node:util";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import { validHealthInstant } from "@/lib/dailyHealthQualification";
import { day } from "./providerResponses";
import { garminDigest } from "./firestoreState";
import { routineEasternDay } from "./routineManualAdmission.server";
import { shiftCalendarDate } from "./dailyHealthSync";
import { reviewRunningVo2, runningVo2Plan, runningVo2Policy } from "./runningVo2Review.server";
import { orderedRunningVo2, runningVo2Source, type RunningVo2History, type RunningVo2Revision } from "./runningVo2";

/** Synthetic-only state transitions. No client, fetch, adapter, registration,
 * credentials, flag or job. The trusted caller must atomically compare the
 * previous head before appending each immutable page (see fixture store). */
export type RunningPilot = Readonly<{
  mode: "synthetic"; owner: { uid: string; email: string; emailVerified: boolean };
  accountKey: string; namespace: string; firstDate: string; cadenceDays: 1 | 3 | 7;
}>;
export type RunningSlot = Readonly<{
  trigger: "scheduled"; ordinarySucceeded: boolean; sameSession: boolean; reservedBudget: boolean;
  at: number;
}>;
export type RunningHead = Readonly<{ binding: string; length: number; digest: string; lastDay: string | null }>;
type Booking = { binding: string; date: string; reservedAt: number; previous: string; sequence: number };
type Results = ReturnType<typeof reviewRunningVo2>;
export type RunningPage = Booking & {
  observedAt: number; knownAt: number; results: Results; receipt: string;
};
type Reply = { status: 200; bytes: Uint8Array } | { status: 204 | "failure" };

const time = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});
const label = (v: string) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
const digest = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

export function initialRunningHead(pilot?: RunningPilot): RunningHead | null {
  if (pilot?.mode !== "synthetic" || !pilot.owner || ![1, 3, 7].includes(pilot.cadenceDays) ||
      !day(pilot.firstDate) || ![pilot.owner.uid, pilot.accountKey, pilot.namespace].every(label) ||
      !isAuthorizedTrainingUser(pilot.owner.email, pilot.owner.emailVerified)) return null;
  const binding = garminDigest([runningVo2Policy, runningVo2Source.schema, pilot.owner.uid,
    pilot.accountKey, pilot.namespace, pilot.firstDate, pilot.cadenceDays]);
  return { binding, length: 0, digest: binding, lastDay: null };
}

/** The 30-date pilot has no historical cursor or second attempt in a day.
 * Even an interrupted reservation consumes its slot. No manual entry point. */
export function reserveRunningSlot(pilot: RunningPilot, head: RunningHead, slot: RunningSlot) {
  const zero = initialRunningHead(pilot);
  if (!zero || !head || head.binding !== zero.binding || !digest(head.digest) ||
      !Number.isSafeInteger(head.length) || head.length < 0 || head.length >= 30 ||
      (head.length === 0 ? !isDeepStrictEqual(head, zero) : !day(head.lastDay)) ||
      slot?.trigger !== "scheduled" || slot.ordinarySucceeded !== true || slot.sameSession !== true ||
      slot.reservedBudget !== true || !validHealthInstant(slot.at) || time.format(slot.at) < "09:07") return null;
  const date = routineEasternDay(slot.at);
  const index = (Date.parse(date) - Date.parse(pilot.firstDate)) / 86_400_000;
  if (index < 0 || index >= 30 || index % pilot.cadenceDays !== 0 || (head.lastDay && date <= head.lastDay)) return null;
  const booking: Booking = { binding: zero.binding, date, reservedAt: slot.at, previous: head.digest, sequence: head.length + 1 };
  return { booking, request: runningVo2Plan(scope(pilot, date))! };
}

const scope = (pilot: RunningPilot, today: string) =>
  ({ mode: "synthetic", firstAuthorizedDate: pilot.firstDate, today } as const);

function checkPage(pilot: RunningPilot, head: RunningHead, page: RunningPage) {
  const reservation = reserveRunningSlot(pilot, head, { trigger: "scheduled", ordinarySucceeded: true,
    sameSession: true, reservedBudget: true, at: page.reservedAt });
  if (!reservation || !validHealthInstant(page.observedAt) || !validHealthInstant(page.knownAt) ||
      page.reservedAt > page.observedAt || page.observedAt > page.knownAt ||
      routineEasternDay(page.knownAt) !== page.date || !digest(page.receipt) || !Array.isArray(page.results))
    throw Error("Invalid running page");
  const { booking, request } = reservation;
  const { observedAt, knownAt, results, receipt } = page;
  if (!isDeepStrictEqual(page, { ...booking, observedAt, knownAt, results, receipt }) ||
      results.length !== (Date.parse(page.date) - Date.parse(request.query.startDate)) / 86_400_000 + 1)
    throw Error("Unexpected running window");
  const tuples = results.map(({ sourceDate, result }, i) => {
    if (sourceDate !== shiftCalendarDate(request.query.startDate, i) || result.status === "withdrawn" ||
        !isDeepStrictEqual(results[i], { sourceDate, result }) ||
        !isDeepStrictEqual(result, result.status === "measured"
          ? { status: result.status, value: result.value, precision: result.precision } : { status: result.status }))
      throw Error("Invalid running outcome");
    return result.status === "measured" ? [sourceDate, result.status, result.value, result.precision] : [sourceDate, result.status];
  });
  return { binding: head.binding, length: booking.sequence, lastDay: page.date,
    digest: garminDigest([head.binding, head.digest, booking.sequence, page.date, page.reservedAt, observedAt, knownAt, receipt, tuples]) };
}

/** Fixture bytes represent the single response. A recorded failure is a
 * settled attempt, never an invitation to pull the same range again. */
export function settleRunningSlot(pilot: RunningPilot, head: RunningHead, booking: Booking,
  reply: Reply, observedAt: number, knownAt: number) {
  const window = scope(pilot, booking.date);
  const bytes = reply.status === 200 ? reply.bytes : null;
  if (reply.status === 200 && (!(bytes instanceof Uint8Array) || bytes.length > 65536))
    throw Error("Invalid running payload");
  const results = reviewRunningVo2(window, observedAt, bytes);
  if (reply.status !== 200 && reply.status !== 204) {
    for (const row of results) row.result = { status: "failed" };
  }
  const receipt = garminDigest([booking.binding, booking.date, booking.sequence, reply.status,
    bytes ? Buffer.from(bytes).toString("base64") : null]);
  const page = { ...booking, observedAt, knownAt, receipt, results };
  return { page, head: checkPage(pilot, head, page) };
}

/** Up to three ten-document reads against one pinned head. Missing, corrupt,
 * stale or foreign pages fail the entire read. Return only the public model.
 * Changes without authoritative source order remain disputed until reviewed. */
export function runningHistoryFromPages(pilot: RunningPilot, uid: string, expected: RunningHead,
  pages: readonly RunningPage[], now: number): RunningVo2History | null {
  try {
    let head = initialRunningHead(pilot);
    if (!head || uid !== pilot.owner.uid || !validHealthInstant(now) || !Array.isArray(pages) ||
        pages.length > 30 || pages.length !== expected.length) return null;
    for (const page of pages) {
      if (page.knownAt > now) return null;
      head = checkPage(pilot, head, page);
    }
    const events = runningEvents(pages);
    const history = { uid, events };
    return isDeepStrictEqual(head, expected) && orderedRunningVo2(history, uid) ? history : null;
  } catch { return null; }
}

/** Shared sparse projection, after storage-specific integrity checks. A repeat
 * never redates an observation. A conflict cannot silently resolve itself. */
export function runningEvents(pages: readonly Pick<RunningPage, "results" | "observedAt" | "knownAt">[]) {
  const events: RunningVo2Revision[] = [];
  const last = new Map<string, RunningVo2Revision>();
  const measured = new Map<string, RunningVo2Revision>();
  for (const page of pages) {
    for (const { sourceDate, result } of page.results) {
      const previous = last.get(sourceDate);
      const point = measured.get(sourceDate);
      const base = { ...runningVo2Source, sourceDate, observedAt: page.observedAt, checkedAt: page.observedAt,
        availableAt: page.knownAt, revision: (previous?.revision ?? 0) + 1,
        observationRevision: point ? 1 : null, sourceStale: false };
      let event: RunningVo2Revision;
      if (previous?.status === "conflict") continue;
      if (result.status === "measured" && point?.status === "measured") {
        if (point.value === result.value && point.precision === result.precision) continue;
        event = { ...base, status: "conflict" };
      } else if (result.status === "measured") {
        event = { ...base, ...result, observationRevision: 1 };
        measured.set(sourceDate, event);
      } else {
        if (previous?.status === result.status) continue;
        event = { ...base, ...result };
      }
      last.set(sourceDate, event);
      events.push(event);
    }
  }
  return events;
}
