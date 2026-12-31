import { TRAINING_WEB_OWNER_EMAIL } from "@/lib/trainingAuthorization";
import { stripUndefined } from "@/utils/stripUndefined";
import { initialDailyState, initialSyncState, type SyncStore } from "../scheduledSync.server";
import { ownerRoot } from "../routineStore.server";
import { createRunningVo2Sync, type RunningSession } from "../runningVo2Schedule.server";
import { runningScope } from "../runningVo2Proof.server";
import { bindingOf, runningHeadDigest, runningJournal, type RunningAccess } from "../runningVo2Journal.server";

export function fixtureAccess(firstDate: string): RunningAccess {
  return { uid: "fixture", email: TRAINING_WEB_OWNER_EMAIL, emailVerified: true,
    accountDigest: "d".repeat(64), firstDate, revision: 1, minimumRevision: 0, generation: 1,
    projectId: "demo-d18-000000000000", databaseId: "(default)", accountLineage: "fixture", bindingRevision: "one" };
}

export function fixtureProof(db: object, access: RunningAccess) {
  const binding = bindingOf(access);
  return { schema: "running-proof/v1", scope: runningScope(db, access, binding), generation: access.generation,
    schedule: true, read: true, withdraw: true, revision: 0,
    digest: runningHeadDigest({ binding, revision: 0, slots: [], withdrawn: [] }) };
}

export function fixtureResponse(rows: unknown, status = 200) {
  return { status, chunks: (async function* () {
    if (rows !== undefined) yield new TextEncoder().encode(JSON.stringify(rows));
  })() };
}

export function fixtureScheduler(db: Parameters<typeof runningJournal>[0], access: RunningAccess,
  now: () => number, session: RunningSession, options: { healthFails?: boolean; noSession?: boolean } = {}) {
  const base = ownerRoot(access.uid) + "/d27/";
  const control = db.doc(base + "control"), daily = db.doc(base + "daily");
  // Same checkpoint shapes as scheduledSyncStore. No production database
  // selector, secret, discovery, claim, upload or general sync transport.
  const store: SyncStore = {
    update: apply => db.runTransaction(async tx => {
      const [state, previous] = await tx.getAll(control, daily);
      const s = state.data() ?? { ...initialSyncState(now()), firstArmed: true, firstStarted: true,
        firstSettled: true, paused: false, hourly: true, routineFromMs: now() };
      const d = previous.data() ?? { ...initialDailyState(now()), fieldsVersion: 2, backfilledThrough: s.day };
      const result = apply(s as ReturnType<typeof initialSyncState>, d as ReturnType<typeof initialDailyState>);
      tx.set(control, stripUndefined(s));
      tx.set(daily, stripUndefined(d));
      return result;
    }),
  };
  const run = createRunningVo2Sync({ store, now, discover: async () => [],
    settle: async () => { throw Error("Unexpected acquisition"); },
    pullHealth: async (windows, _signal, check, confirmed, attach) => {
      await check();
      if (!options.noSession) attach?.({ access, db, session });
      if (options.healthFails) throw Error("Synthetic health failure");
      const end = windows.at(-1)!.endDate;
      confirmed(end);
      return [end];
    } });
  return { run, store, base };
}
