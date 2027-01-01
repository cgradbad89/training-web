import { liveJournal } from "./runningVo2Live.server";
import { isAuthorizedTrainingUser } from "../trainingAuthorization";
import { requireR1 } from "./routineContracts.server";
import { runningJournal } from "./runningVo2Journal.server";
import { runningVo2ReadEnabled, runningVo2WithdrawalEnabled } from "./runningVo2Gate";
import { registeredRunningWeb, type RunningStore } from "./runningVo2Registration.server";

/** Require an approved HTTPS origin, pinned private store and current service
 * authority. The request cannot supply any part of that authority. */
export function runningReader() {
  if (!runningVo2ReadEnabled()) return null;
  const source = registeredRunningWeb();
  if (!source) return null;
  const { db, origin, auth, access } = source;
  const url = new URL(origin);
  const { uid } = access;
  const active = () => runningVo2ReadEnabled() && source.current() === true;
  requireR1(active() && url.origin === origin && url.protocol === "https:" && typeof auth === "function");
  const journal = source.live ? liveJournal(db, access, source.live) : runningJournal(db, access);
  return { origin, auth, uid, async read(owner: string) {
    requireR1(owner === uid && active());
    const snapshot = await journal.read(uid);
    requireR1(active());
    return snapshot;
  } };
}

type Withdrawal = Readonly<{
  uid: string; sourceDate: string; expectedRevision: number; generation: number;
}>;
type Approval = Withdrawal & {
  email: string; emailVerified: boolean; expiresAt: number;
};

/** Operator-only injected approval for exactly one date and revision.
 * No Web route, no request-controlled identity and no deletion. */
export async function withdrawRunning(source: RunningStore, request: Withdrawal,
  verify: () => Promise<Approval>) {
  requireR1(runningVo2WithdrawalEnabled() && source.current());
  const { uid, sourceDate, expectedRevision, generation } = request;
  const approval = await verify();
  const authorized = () => runningVo2WithdrawalEnabled() && source.current() &&
    generation === source.access.generation && uid === source.access.uid &&
    approval.uid === uid && isAuthorizedTrainingUser(approval.email, approval.emailVerified) &&
    approval.generation === generation && approval.sourceDate === sourceDate &&
    approval.expectedRevision === expectedRevision && Number.isSafeInteger(approval.expiresAt) &&
    approval.expiresAt > Date.now();
  requireR1(authorized());
  const journal = source.live ? liveJournal(source.db, source.access, source.live) : runningJournal(source.db, source.access);
  return journal.withdraw(uid, sourceDate, expectedRevision, authorized);
}
