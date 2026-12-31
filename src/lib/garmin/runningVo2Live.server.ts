import { FieldValue, type Transaction, type DocumentSnapshot } from "@google-cloud/firestore";
import { isDeepStrictEqual } from "node:util";
import { requireR1 as check, exact } from "./routineContracts.server";
import { ownerRoot } from "./routineStore.server";
import { routineEasternDay } from "./routineManualAdmission.server";
import { shiftCalendarDate } from "./dailyHealthSync";
import { day } from "./providerResponses";
import { garminDigest } from "./firestoreState";
import { runningStoreTime } from "./runningVo2Proof.server";
import { liveScope, livePermit, type RunningDb, type RunningLive, type Seal } from "./runningVo2Authority.server";
import { eligibleRunningCheckpoint, immutablePage, receiptFor, type RunningAccess, type RunningOutcome } from "./runningVo2Journal.server";
import { runningVo2ReadEnabled, runningVo2ScheduleEnabled, runningVo2WithdrawalEnabled } from "./runningVo2Gate";
import { addBudgetReserve, syncLimits, type SyncResult, type SyncState, type DailySyncState } from "./scheduledSync.server";
import { orderedRunningVo2 } from "./runningVo2";
import { runningEvents } from "./runningVo2Pilot.server";

type Charge = { date: string; through: number };
type Hold = { date: string; ranAt: string; at: number; binding: string; generation: number };
type Track = { date: string; measured: boolean; pages: { date: string; receipt: string }[] };
type Head = {
  scope: string; revision: number; charges: Charge[]; pending: Hold | null;
  qualification: string | null; stopped: boolean; tracks: Track[];
  suppressed: string[]; truncated: boolean;
};
const hex = /^[a-f0-9]{64}$/;
const duration = 30 * 86400000;
const time = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

// Count actual elapsed time as well as local days. In particular a spring
// transition may leave thirty previous sends inside 720 hours.
export function canBookRunning(charges: Charge[], date: string, at: number) {
  return day(date) && Number.isSafeInteger(at) && routineEasternDay(at) === date &&
    time.format(at) >= "09:07" && charges.length <= 30 &&
    charges.every((c, i) => day(c.date) && c.date < date && Number.isSafeInteger(c.through) &&
      routineEasternDay(c.through) === c.date && c.through < at && (!i || charges[i - 1].date < c.date)) &&
    (charges.length < 30 || at - charges[0].through >= duration);
}

function seal(h: Head, generation: number): Seal {
  exact(h, "scope revision charges pending qualification stopped tracks suppressed truncated");
  check(Number.isSafeInteger(h.revision) && h.revision >= 0 && h.charges.length <= 30 &&
    h.tracks.length <= 27 && h.suppressed.length <= 3 &&
    (h.qualification === null || hex.test(h.qualification)) &&
    typeof h.stopped === "boolean" && typeof h.truncated === "boolean");
  const pending = h.pending;
  if (pending) exact(pending, "date ranAt at binding generation");
  const digest = garminDigest([h.scope, h.revision, h.qualification, h.stopped, h.truncated,
    pending && [pending.date, pending.ranAt, pending.at, pending.binding, pending.generation],
    h.charges.map(c => { exact(c, "date through"); return [c.date, c.through]; }),
    h.suppressed, h.tracks.map(t => {
      exact(t, "date measured pages");
      check(day(t.date) && t.pages.length > 0 && t.pages.length <= 3);
      return [t.date, t.measured, t.pages.map(p => {
        exact(p, "date receipt");
        check(day(p.date) && p.date >= t.date && p.date <= shiftCalendarDate(t.date, 2) && hex.test(p.receipt));
        return [p.date, p.receipt];
      })];
    })]);
  return { scope: h.scope, revision: h.revision, generation, digest };
}

export function initialRunningSeal(scope: string, generation: number) {
  return seal(empty(scope), generation);
}
function empty(scope: string): Head {
  return { scope, revision: 0, charges: [], pending: null, qualification: null, stopped: false,
    tracks: [], suppressed: [], truncated: false };
}

// Keep the complete revision chain for every visible source date, including
// conflicts. An immutable receipt remains private after it leaves this index.
function indexDay(h: Head, date: string, receipt: string, outcome: RunningOutcome) {
  const start = shiftCalendarDate(date, -2);
  h.suppressed = h.suppressed.filter(d => d >= start);
  for (const { sourceDate, result } of outcome.results) {
    if (h.suppressed.includes(sourceDate)) continue;
    let track = h.tracks.find(t => t.date === sourceDate);
    if (!track) {
      track = { date: sourceDate, measured: false, pages: [] };
      h.tracks.push(track);
    }
    track.pages.push({ date, receipt });
    track.measured ||= result.status === "measured";
  }
  h.tracks.sort((a, b) => b.date.localeCompare(a.date));
  let older = 0;
  h.tracks = h.tracks.filter(t => {
    if (t.date >= start) return true;
    if (!t.measured) return false;
    if (++older <= 24) return true;
    h.truncated = true;
    return false;
  });
}

/** Same owner slot as v1, incompatible state is never reset or upgraded.
 * A conditional commit first changes the private pair. Only a matching
 * independent CAS makes the result usable. Any ambiguity holds the lane. */
export function liveJournal(db: RunningDb, access: RunningAccess, live: RunningLive) {
  const { uid, generation, firstDate, minimumRevision } = access;
  const { role, witness } = live;
  const qualify = role === "qualification";
  const scope = liveScope(db, access, live);
  const base = ownerRoot(uid) + "/d27/";
  const headRef = db.doc(base + "running-vo2");
  const proofRef = db.doc(headRef.path + "-proof");
  const control = db.doc(base + "control"), daily = db.doc(base + "daily");
  const page = (date: string) => db.doc(headRef.path + "/days/" + date);
  const enabled = () => role === "withdraw" ? runningVo2WithdrawalEnabled() :
    role === "read" ? runningVo2ReadEnabled() : runningVo2ScheduleEnabled();
  function current(h?: Head) {
    check(enabled() && role === live.role && witness === live.witness && generation === access.generation &&
      minimumRevision === access.minimumRevision && liveScope(db, access, live) === scope);
    const p = livePermit(live, scope, generation, h?.qualification ?? undefined);
    if (h) check(qualify ? !h.qualification : h.qualification === p.acceptedReceipt);
    return p;
  }
  function verify(root: DocumentSnapshot, grant: DocumentSnapshot) {
    const h = root.exists ? root.data() as Head : empty(scope);
    const stamp = seal(h, generation);
    const rights = grant.data();
    check(h.scope === scope && h.revision >= minimumRevision && rights &&
      rights.schema === "running-proof/v2" && isDeepStrictEqual(rights.seal, stamp) &&
      rights[role] === true);
    exact(rights, "schema seal qualification daily read withdraw");
    check(["qualification","daily","read","withdraw"].every(key => typeof rights[key] === "boolean") &&
      !(rights.qualification && rights.daily));
    current(h);
    return { h, stamp, rights };
  }
  type State = ReturnType<typeof verify>;
  async function change<T>(operation: (tx: Transaction, state: State, grant: DocumentSnapshot) => Promise<T | null>,
    valid = () => true) {
    current();
    check(valid());
    const before = await witness.prior(scope);
    current();
    const update = await db.runTransaction(async tx => {
      const [root, grant] = await tx.getAll(headRef, proofRef);
      const state = verify(root, grant);
      const { h, stamp, rights } = state;
      check(isDeepStrictEqual(stamp, before));
      const value = await operation(tx, state, grant);
      if (value === null) return null;
      current();
      check(valid());
      h.revision++;
      const after = seal(h, generation);
      tx.set(headRef, h);
      tx.set(proofRef, { ...rights, seal: after });
      return { value, before: stamp, after };
    }, { maxAttempts: 1 });
    if (!update) return null;
    current();
    check(valid());
    await witness.advance(update.before, update.after);
    return update.value;
  }

  const trusted = (grant: DocumentSnapshot, at: number) => {
    const clock = runningStoreTime(grant);
    return Math.abs(at - clock) <= 5000 && routineEasternDay(clock) === routineEasternDay(at) &&
      time.format(clock) >= "09:07";
  };
  function scheduled() {
    check(qualify || role === "daily");
  }
  async function reserve(result: SyncResult, at: number) {
    scheduled();
    const date = routineEasternDay(at), start = Date.parse(result.ranAt);
    if (date < firstDate || (qualify && date !== firstDate) ||
        !Number.isSafeInteger(start) || routineEasternDay(start) !== date || start > at ||
        start + syncLimits.elapsed <= at + 5000 || result.errorCode ||
        !["nothing_new", "imported"].includes(result.status) || result.issues.some(i => i.state === "deferred")) return null;
    return change(async (tx, { h }, grant) => {
      if (h.pending || h.stopped || (qualify && h.revision !== 0) || !trusted(grant, at) ||
          !canBookRunning(h.charges, date, Math.min(at, runningStoreTime(grant)))) return null;
      const [state, health, existing] = await tx.getAll(control, daily, page(date));
      const s = state.data() as SyncState;
      if (existing.exists || !eligibleRunningCheckpoint(s, health.data() as DailySyncState, result, date, at)) return null;
      const hold = { date, at, ranAt: result.ranAt, binding: scope, generation };
      h.charges = [...h.charges.slice(-29), { date, through: at }];
      h.pending = hold;
      addBudgetReserve(s, syncLimits.healthReserve);
      tx.update(control, { estimatedMicros: s.estimatedMicros });
      return hold;
    });
  }

  function active(h: Head, grant: DocumentSnapshot, state: DocumentSnapshot, hold: Hold, remaining: number) {
    const s = state.data() as SyncState;
    check(!h.stopped && isDeepStrictEqual(h.pending, hold) && hold.generation === generation &&
      hold.binding === scope && s?.paused === false && s.hourly === true && s.active === null &&
      s.last?.ranAt === hold.ranAt && s.estimatedMicros <= syncLimits.stop &&
      trusted(grant, live.now()) && routineEasternDay(live.now()) === hold.date &&
      runningStoreTime(grant) + remaining < Date.parse(hold.ranAt) + syncLimits.elapsed);
  }

  async function confirm(hold: Hold) {
    scheduled();
    current();
    const state = await db.runTransaction(async tx => {
      const [root, grant, state] = await tx.getAll(headRef, proofRef, control);
      const { h, stamp } = verify(root, grant);
      active(h, grant, state, hold, 5000);
      return { h, stamp };
    }, { readOnly: true });
    await witness.verify(state.stamp);
    const permit = current(state.h);
    check(permit.expiresAt > live.now() + 5000 && routineEasternDay(live.now() + 5000) === hold.date);
  }

  async function publish(hold: Hold, outcome: RunningOutcome) {
    scheduled();
    const copy = structuredClone(outcome);
    const measurement = copy.results[0];
    const success = qualify && copy.code === "received" && copy.results.length === 1 &&
      measurement.sourceDate === live.qualificationDate && measurement.result.status === "measured" &&
      Number.isFinite(measurement.result.value) && measurement.result.value >= 1 && measurement.result.value <= 150 &&
      (measurement.result.precision === "precise" ||
        (measurement.result.precision === "rounded" && Number.isInteger(measurement.result.value)));
    const first = qualify ? live.qualificationDate : firstDate;
    // Qualification may refer to an approved prior date. It has no public page.
    const qualificationReceipt = qualify
      ? garminDigest([scope, hold.at, first, copy.code, copy.observedAt, copy.results]) : null;
    const disposition = await change(async (tx, { h }, grant) => {
      const [state, existing] = await tx.getAll(control, page(hold.date));
      active(h, grant, state, hold, 0);
      check(!existing.exists && Number.isSafeInteger(copy.observedAt) && copy.observedAt >= hold.at &&
        routineEasternDay(copy.observedAt) === hold.date && copy.observedAt <= live.now() &&
        copy.observedAt < Date.parse(hold.ranAt) + syncLimits.elapsed);
      h.pending = null;
      h.charges.at(-1)!.through = Math.max(copy.observedAt, runningStoreTime(grant));
      if (qualify) {
        h.qualification = success ? qualificationReceipt : null;
        h.stopped = !success;
        return success ? "qualified" : "inconclusive";
      }
      h.stopped = !(copy.code === "empty" || (copy.code === "received" &&
        copy.results.every(r => r.result.status === "measured" || r.result.status === "missing")));
      if (!h.stopped) {
        // The rolling window can return a withdrawn source date again.
        // Keep a suppression marker, never a fresh copy of its value.
        for (const row of copy.results) {
          if (h.suppressed.includes(row.sourceDate) && copy.code === "received") row.result = { status: "withdrawn" };
        }
        const receipt = receiptFor({ booking: hold, outcome: copy }, hold, firstDate, true);
        indexDay(h, hold.date, receipt, copy);
        tx.create(page(hold.date), { booking: hold, outcome: copy, publishedAt: FieldValue.serverTimestamp() });
      }
      return h.stopped ? "held" : "published";
    });
    if (disposition === "qualified") {
      current();
      live.review!({ receipt: qualificationReceipt!, date: first, observedAt: copy.observedAt, result: measurement.result, unit: "mL/kg/min" });
    }
    return disposition;
  }

  async function read(owner: string) {
    check(role === "read" && owner === uid);
    current();
    const result = await db.runTransaction(async tx => {
      const [root, grant] = await tx.getAll(headRef, proofRef);
      const { h, stamp } = verify(root, grant);
      // No fallback reads, listing, provider call or object access.
      const expected = new Map<string, string>();
      for (const track of h.tracks) for (const ref of track.pages) {
        check(!expected.has(ref.date) || expected.get(ref.date) === ref.receipt);
        expected.set(ref.date, ref.receipt);
      }
      const dates = [...expected.keys()].sort();
      const pages = [];
      for (let i = 0; i < dates.length; i += 10) {
        current(h);
        const batch = dates.slice(i, i + 10);
        const docs = await tx.getAll(...batch.map(page));
        for (const [index, date] of batch.entries()) {
          const doc = docs[index];
          check(doc.ref.path === page(date).path);
          const { page: stored, knownAt } = immutablePage(doc);
          const { booking, outcome } = stored;
          check(booking.binding === scope && booking.generation <= generation && booking.date === date &&
            receiptFor(stored, booking, firstDate, true) === expected.get(date) &&
            knownAt >= outcome.observedAt && knownAt <= Math.ceil(grant.readTime.toMillis()));
          const results = outcome.results.filter(r => h.tracks.some(t =>
            t.date === r.sourceDate && t.pages.some(p => p.date === date)));
          pages.push({ knownAt, observedAt: outcome.observedAt, results });
        }
      }
      const history = { uid, events: runningEvents(pages), truncated: h.truncated };
      check(orderedRunningVo2(history, uid));
      return { stamp, h, history };
    }, { readOnly: true });
    current(result.h);
    await witness.verify(result.stamp);
    current(result.h);
    return { revision: result.h.revision, history: result.history };
  }

  async function withdraw(owner: string, sourceDate: string, revision: number, authorized: () => boolean) {
    check(role === "withdraw" && owner === uid && day(sourceDate) && Number.isSafeInteger(revision));
    const applied = await change(async (tx, { h }) => {
      const receipt = db.doc(headRef.path + "/withdrawals/" + sourceDate);
      const prior = await tx.get(receipt);
      if (prior.exists) {
        check(isDeepStrictEqual(prior.data(), { scope, sourceDate, revision, generation }) && h.revision > revision &&
          !h.tracks.some(t => t.date === sourceDate));
        return null;
      }
      check(!h.pending && h.revision === revision && h.tracks.some(t => t.date === sourceDate && t.measured));
      h.tracks = h.tracks.filter(t => t.date !== sourceDate);
      if (sourceDate >= shiftCalendarDate(h.charges.at(-1)!.date, -2)) h.suppressed.push(sourceDate);
      tx.create(receipt, { scope, sourceDate, revision, generation });
      return true;
    }, authorized);
    return applied ? "withdrawn" as const : "replay" as const;
  }
  return { reserve, confirm, publish, read, withdraw };
}
