import type { User } from "firebase/auth";
import { orderedRunningVo2, type RunningVo2Feed } from "@/lib/garmin/runningVo2";
import { runningVo2ReadEnabled } from "@/lib/garmin/runningVo2Gate";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";

export async function readRunningFeed(user: User, epoch: number, signal: AbortSignal): Promise<RunningVo2Feed> {
  const uid = user.uid;
  if (!runningVo2ReadEnabled() || !uid || !isAuthorizedTrainingUser(user.email, user.emailVerified))
    return { uid, epoch, state: "unsupported" };
  signal.throwIfAborted();
  const token = await user.getIdToken();
  signal.throwIfAborted();
  if (!token || uid !== user.uid || !runningVo2ReadEnabled()) throw Error("Unavailable");
  const response = await fetch("/api/garmin/running-vo2", {
    headers: { authorization: "Bearer " + token }, signal, cache: "no-store", redirect: "error", credentials: "omit",
  });
  if (response.status === 404) return { uid, epoch, state: "unsupported" };
  if (response.status !== 200) throw Error("Running history unavailable");
  const body = await response.json();
  signal.throwIfAborted();
  const live = typeof body?.truncated === "boolean";
  const history = { uid, events: body?.events, ...(live ? { truncated: body.truncated } : {}) };
  if (uid !== user.uid || !runningVo2ReadEnabled() || !Number.isSafeInteger(body?.revision) ||
      body.revision < 0 || (!live && body.revision > 90) || Object.keys(body).length !== (live ? 3 : 2) ||
      !orderedRunningVo2(history, uid) || (body.revision === 0 && history.events.length))
    throw Error("Unverified running history");
  return { state: "ready", uid, epoch, history, staleAfterDays: null };
}
