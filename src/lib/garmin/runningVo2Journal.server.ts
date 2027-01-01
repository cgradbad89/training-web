import { runningScope, runningStoreTime, verifyRunningProof, type RunningPins } from "./runningVo2Proof.server";
import { FieldValue, Timestamp, type Firestore, type DocumentSnapshot } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import { validHealthInstant } from "../dailyHealthQualification";
import { isAuthorizedTrainingUser } from "../trainingAuthorization";
import { shiftCalendarDate } from "./dailyHealthSync";
import { garminDigest } from "./firestoreState";
import { day } from "./providerResponses";
import { routineEasternDay } from "./routineManualAdmission.server";
import { ownerRoot } from "./routineStore.server";
import { addBudgetReserve, syncLimits, type DailySyncState, type SyncResult, type SyncState } from "./scheduledSync.server";
import { orderedRunningVo2, runningVo2Source, type RunningVo2Result } from "./runningVo2";
import { runningEvents } from "./runningVo2Pilot.server";
import { runningRange, runningVo2Policy } from "./runningVo2Review.server";
import { runningVo2ReadEnabled, runningVo2ScheduleEnabled, runningVo2WithdrawalEnabled } from "./runningVo2Gate";

export type RunningAccess = RunningPins & Readonly<{
  uid: string; email: string; emailVerified: boolean; accountDigest: string;
  firstDate: string; revision: number;
}>;
type Database = Pick<Firestore, "doc" | "runTransaction">;
type Booking = { generation: number; date: string; at: number; ranAt: string; binding: string };
export type RunningOutcome = {
  code: "received" | "empty" | "timeout" | "oversize" | "malformed" | "quota" | "denied" | "failed";
  observedAt: number;
  results: { sourceDate: string; result: RunningVo2Result }[];
};
type Slot = Booking & { receipt: string | null; halt: boolean };
type Manifest = { binding: string; revision: number; slots: Slot[]; withdrawn: string[] };
type Page = { booking: Booking; outcome: RunningOutcome };
const hex = /^[a-f0-9]{64}$/;
const time = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Running evidence unavailable");
}
export function bindingOf(a: RunningAccess) {
  check(a && typeof a.uid === "string" && /^[\w-]{1,128}$/.test(a.uid) &&
    isAuthorizedTrainingUser(a.email, a.emailVerified) && day(a.firstDate) &&
    typeof a.accountDigest === "string" && hex.test(a.accountDigest) &&
    Number.isSafeInteger(a.revision) && a.revision > 0);
  return garminDigest(["running-journal/v1", runningVo2Policy, runningVo2Source.schema,
    a.uid, a.accountDigest, a.firstDate, a.revision]);
}
export function eligibleRunningCheckpoint(s: SyncState, d: DailySyncState, result: SyncResult, date: string, at: number) {
  const start = Date.parse(result.ranAt), reserve = syncLimits.healthReserve;
  return !(s?.schema !== "garmin-d27/v1" || d?.schema !== "garmin-d27-daily/v1" ||
    s.paused !== false || s.hourly !== true || s.active !== null || s.firstSettled !== true ||
    s.day !== date || s.month !== date.slice(0, 7) || d.day !== date || d.month !== s.month ||
    !isDeepStrictEqual(s.last, result) || s.lastScheduledHour !== Math.floor(start / 3600000) || time.format(start) < "09:07" ||
    d.healthDone !== true || d.workoutsDone !== true || !d.last ||
    !["stored", "nothing_new"].includes(d.last.status) || d.last.errorCode ||
    !(Date.parse(d.last.ranAt) >= start && Date.parse(d.last.ranAt) <= at) ||
    !Number.isInteger(d.scheduledAttempts) || d.scheduledAttempts < 1 || d.scheduledAttempts > syncLimits.scheduledAttempts ||
    !Number.isInteger(d.dayPulls) || d.dayPulls < 1 || d.dayPulls > syncLimits.dailyHealthPulls ||
    !Number.isSafeInteger(s.estimatedMicros) || s.estimatedMicros < syncLimits.minimumMonthlyReserve ||
    s.estimatedMicros + reserve > syncLimits.stop || !Number.isSafeInteger(s.storageBytes) ||
    s.storageBytes < 0 || s.storageBytes + 65536 > syncLimits.storageCeiling);
}

function inPilot(first: string, date: string) {
  return day(date) && date >= first && date <= shiftCalendarDate(first, 29);
}
// The trusted control document separately commits even to an empty head.
export function runningHeadDigest(head: Manifest) {
  return garminDigest([head.binding, head.revision, head.withdrawn, head.slots.map(
    s => [s.date, s.at, s.ranAt, s.binding, s.generation, s.receipt, s.halt])]);
}

function halted(code: RunningOutcome["code"]) {
  return code === "quota" || code === "denied";
}

function validateHead(head: Manifest, binding: string, first: string) {
  const { slots, withdrawn, revision } = head;
  check(Array.isArray(slots) && slots.length <= 30 && Array.isArray(withdrawn) &&
    withdrawn.length <= 30 && new Set(withdrawn).size === withdrawn.length &&
    withdrawn.every(date => inPilot(first, date)) &&
    isDeepStrictEqual(head, { binding, slots, withdrawn, revision }));
  let changes = withdrawn.length;
  for (const [i, s] of slots.entries()) {
    const { date, at, ranAt, halt, receipt, generation } = s;
    check(Number.isSafeInteger(generation) && generation > 0 && (!i || generation >= slots[i-1].generation));
    check(inPilot(first, date) && (!i || (date > slots[i-1].date && !slots[i-1].halt && slots[i-1].receipt)) &&
      validHealthInstant(at) && routineEasternDay(at) === date && time.format(at) >= "09:07" &&
      typeof ranAt === "string" && new Date(ranAt).toISOString() === ranAt &&
      routineEasternDay(Date.parse(ranAt)) === date && Date.parse(ranAt) <= at &&
      at - Date.parse(ranAt) < syncLimits.elapsed && typeof halt === "boolean" &&
      ((receipt === null && !halt) || (typeof receipt === "string" && hex.test(receipt))) &&
      isDeepStrictEqual(s, { binding, date, at, ranAt, halt, receipt, generation }));
    changes += receipt ? 2 : 1;
  }
  check(revision === changes);
  return head;
}

// The digest covers an ordered tuple, independent of Firestore's map ordering.
// A page can contain only closed normalized results. No provider body or token.
export function receiptFor(page: Page, booking: Booking, first: string, allowWithdrawal = false) {
  const { code, observedAt, results } = page.outcome;
  const { date, at, ranAt, binding } = booking;
  check(isDeepStrictEqual(page, { booking, outcome: { code, observedAt, results } }) &&
    ["received","empty","timeout","oversize","malformed","quota","denied","failed"].includes(code) &&
    validHealthInstant(observedAt) && observedAt >= at && routineEasternDay(observedAt) === date);
  const start = runningRange({ firstAuthorizedDate: first, today: date })!.query.startDate;
  check(Array.isArray(results) && results.length === 1 + (Date.parse(date) - Date.parse(start)) / 86400000);
  const rows = results.map((entry, i) => {
    const { sourceDate, result } = entry;
    check(sourceDate === shiftCalendarDate(start, i) && isDeepStrictEqual(entry, { sourceDate, result }));
    const { status } = result;
    if (code !== "received") check(status === (code === "empty" ? "missing" : "failed"));
    if (status === "measured") {
      const { value, precision } = result;
      check(isDeepStrictEqual(result, { status, value, precision }) && Number.isFinite(value) &&
        value >= 1 && value <= 150 && (precision === "precise" || (precision === "rounded" && Number.isInteger(value))));
      return [sourceDate, status, value, precision];
    }
    check(isDeepStrictEqual(result, { status }) &&
      (["missing","unsupported","invalid","failed","conflict"].includes(status) || (allowWithdrawal && status === "withdrawn")));
    return [sourceDate, status];
  });
  return garminDigest([binding, booking.generation, date, at, ranAt, code, observedAt, rows]);
}

// Import can replace every document's metadata with the same creation
// time. Persist a server transform in the publication itself. Never infer
// availability from the measurement day, client clock or import time.
export function immutablePage(s: DocumentSnapshot) {
  const created = s.createTime;
  check(created && s.updateTime?.isEqual(created));
  const { publishedAt, ...page } = s.data()!;
  check(publishedAt instanceof Timestamp && publishedAt.toMillis() <= s.readTime.toMillis());
  const knownAt = publishedAt.seconds * 1000 + Math.ceil(publishedAt.nanoseconds / 1e6);
  return { page: page as Page, knownAt };
}

/** Injected private Firestore only. One permanent owner slot across policy
 * changes. No account, date or revision change resets quota. */
export function runningJournal(db: Database, access: RunningAccess) {
  const { uid, firstDate } = access;
  const binding = bindingOf(access);
  const base = ownerRoot(uid) + "/d27/";
  const root = db.doc(base + "running-vo2");
  const pageRef = (date: string) => db.doc(root.path + "/days/" + date);
  const control = db.doc(base + "control"), daily = db.doc(base + "daily");
  const permission = db.doc(base + "running-vo2-proof");
  const scope = runningScope(db, access, binding);
  const { generation, minimumRevision } = access;
  const current = () => bindingOf(access) === binding && runningScope(db, access, binding) === scope &&
    access.generation === generation && access.minimumRevision === minimumRevision;
  const authorize = (snap: DocumentSnapshot, role: "schedule" | "read" | "withdraw", head: Manifest) => {
    check(current() && head.slots.every(s => s.generation <= generation));
    const proof = verifyRunningProof(snap, role, scope, access, head.revision, runningHeadDigest(head));
    return { advance: () => ({ ...proof, revision: head.revision, digest: runningHeadDigest(head) }) };
  };
  const trusted = (snap: DocumentSnapshot, at: number) => {
    const instant = runningStoreTime(snap);
    return Math.abs(at - instant) < syncLimits.elapsed && routineEasternDay(instant) === routineEasternDay(at) &&
      time.format(instant) >= "09:07";
  };
  const manifest = (snap: DocumentSnapshot) => validateHead(snap.data() as Manifest, binding, firstDate);

  async function reserve(result: SyncResult, at: number) {
    if (!runningVo2ScheduleEnabled() || !current() || !validHealthInstant(at)) return null;
    const date = routineEasternDay(at);
    if (!inPilot(firstDate, date) || time.format(at) < "09:07" ||
        (result.status !== "nothing_new" && result.status !== "imported") || result.errorCode ||
        result.issues.some(i => i.state === "deferred")) return null;
    return db.runTransaction(async tx => {
      const [snap, state, health, existing, grant] = await tx.getAll(root, control, daily, pageRef(date), permission);
      const head: Manifest = snap.exists ? manifest(snap) : { binding, revision: 0, slots: [], withdrawn: [] };
      const proof = authorize(grant, "schedule", head);
      if (!trusted(grant, at)) return null;
      const previous = head.slots.at(-1);
      if (existing.exists || (previous && (previous.date >= date || previous.halt || !previous.receipt)) || head.slots.length >= 30) return null;
      const s = state.data() as SyncState, d = health.data() as DailySyncState;
      const reserve = syncLimits.healthReserve;
      if (!eligibleRunningCheckpoint(s, d, result, date, at) || !runningVo2ScheduleEnabled() || !current()) return null;
      const booking = { date, at, ranAt: result.ranAt, binding, generation };
      head.slots.push({ ...booking, receipt: null, halt: false });
      head.revision++;
      validateHead(head, binding, firstDate);
      addBudgetReserve(s, reserve);
      tx.update(control, { estimatedMicros: s.estimatedMicros });
      tx.set(permission, proof.advance());
      if (snap.exists) tx.set(root, head);
      else tx.create(root, head);
      return booking;
    });
  }

  // Recheck the most recent reservation after commit and before releasing
  // the one-use sender. A lost or stale booking is never attempted again.
  async function confirm(booking: Booking) {
    check(runningVo2ScheduleEnabled() && current());
    return db.runTransaction(async tx => {
      const [snap, grant, state] = await tx.getAll(root, permission, control);
      const head = manifest(snap);
      authorize(grant, "schedule", head);
      const s = state.data() as SyncState;
      check(booking.generation === generation && s?.paused === false && s.hourly === true && s.active === null && s.last?.ranAt === booking.ranAt &&
        trusted(grant, booking.at) && runningStoreTime(grant) + 5000 < Date.parse(booking.ranAt) + syncLimits.elapsed &&
        isDeepStrictEqual(head.slots.at(-1), { ...booking, receipt: null, halt: false }) &&
        runningVo2ScheduleEnabled() && current());
    });
  }

  async function publish(booking: Booking, outcome: RunningOutcome) {
    check(runningVo2ScheduleEnabled() && current() && booking.binding === binding && inPilot(firstDate, booking.date));
    const page = structuredClone({ booking, outcome });
    const receipt = receiptFor(page, booking, firstDate);
    const ref = pageRef(booking.date);
    return db.runTransaction(async tx => {
      const [snap, existing, grant, state] = await tx.getAll(root, ref, permission, control);
      const head = manifest(snap);
      const proof = authorize(grant, "schedule", head);
      const slot = head.slots.find(s => s.date === booking.date);
      check(slot && isDeepStrictEqual(slot, { ...booking, receipt: slot.receipt, halt: slot.halt }) &&
        runningVo2ScheduleEnabled() && current());
      if (existing.exists) {
        const prior = immutablePage(existing);
        check(slot.receipt === receipt && isDeepStrictEqual(prior.page, page));
        return "replay" as const;
      }
      const s = state.data() as SyncState;
      check(booking.generation === generation && slot === head.slots.at(-1) && !slot.receipt && s?.paused === false && s.hourly === true &&
        s.active === null && s.last?.ranAt === booking.ranAt && trusted(grant, booking.at) &&
        runningStoreTime(grant) < Date.parse(booking.ranAt) + syncLimits.elapsed &&
        outcome.observedAt < Date.parse(booking.ranAt) + syncLimits.elapsed);
      slot.receipt = receipt;
      slot.halt = halted(outcome.code);
      head.revision++;
      tx.create(ref, { ...page, publishedAt: FieldValue.serverTimestamp() });
      tx.set(permission, proof.advance());
      tx.set(root, head);
      return "published" as const;
    });
  }

  async function read(owner: string) {
    check(runningVo2ReadEnabled() && current() && owner === uid);
    return db.runTransaction(async tx => {
      const [snap, grant] = await tx.getAll(root, permission);
      check(runningVo2ReadEnabled() && current());
      const head = snap.exists ? manifest(snap) : { binding, revision: 0, slots: [], withdrawn: [] };
      authorize(grant, "read", head);
      const pages = [];
      for (let i = 0; i < head.slots.length; i += 10) {
        const batch = head.slots.slice(i, i + 10);
        const docs = await tx.getAll(...batch.map(s => pageRef(s.date)));
        for (const [index, slot] of batch.entries()) {
          const { receipt, halt, ...booking } = slot;
          const doc = docs[index];
          check(doc.ref.path === pageRef(slot.date).path);
          if (receipt === null) {
            check(!doc.exists);
            continue; // A lost reservation remains charged, never a measurement.
          }
          const { page, knownAt } = immutablePage(doc);
          check(receiptFor(page, booking, firstDate) === receipt && halted(page.outcome.code) === halt);
          check(knownAt >= page.outcome.observedAt && knownAt <= Math.ceil(snap.readTime.toMillis()));
          pages.push({ knownAt, observedAt: page.outcome.observedAt, results: page.outcome.results });
        }
      }
      // Withdrawing a date removes its values even from historical client responses.
      const events = runningEvents(pages).filter(e => !head.withdrawn.includes(e.sourceDate));
      const history = { uid, events };
      check(orderedRunningVo2(history, uid) && current() && runningVo2ReadEnabled());
      return { revision: head.revision, history };
    });
  }

  async function withdraw(owner: string, sourceDate: string, expectedRevision: number, authorized: () => boolean) {
    check(runningVo2WithdrawalEnabled() && authorized() && current() && owner === uid && inPilot(firstDate, sourceDate));
    return db.runTransaction(async tx => {
      const [snap, grant] = await tx.getAll(root, permission);
      const head = manifest(snap);
      const proof = authorize(grant, "withdraw", head);
      check(runningVo2WithdrawalEnabled() && authorized() && Number.isSafeInteger(expectedRevision) && expectedRevision > 0);
      if (head.withdrawn.includes(sourceDate)) return "replay" as const;
      check(head.revision === expectedRevision && current() && runningVo2WithdrawalEnabled() &&
        head.slots.some(s => s.receipt && s.date >= sourceDate && s.date <= shiftCalendarDate(sourceDate, 2)));
      head.withdrawn.push(sourceDate);
      head.revision++;
      tx.set(permission, proof.advance());
      tx.set(root, head);
      return "withdrawn" as const;
    });
  }

  return { reserve, confirm, publish, read, withdraw };
}
