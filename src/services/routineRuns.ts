import { standingWorkoutWrites } from "./workoutAuthorityMode";
import { observeRevisions } from "./routineFreshness";
import type { User } from "firebase/auth";

import { joinRuns, qualifyRun, type QualifiedRun, type RunWire } from "@/utils/effectiveRunHistory";
import type { HealthWorkout } from "@/types/healthWorkout";

// A fixture UI hint can select a route but can never authorize it.
export const routineEnabled = () =>
  (process.env.NEXT_PUBLIC_GARMIN_R1_FIXTURE === "true" &&
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === "demo-training") ||
  (!standingWorkoutWrites() && process.env.NEXT_PUBLIC_GARMIN_R1_WEB === "true" &&
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === "malignant-metro");
let generation = 0,
  version = -1,
  owner: User | null = null;
const retired = new Set<string>();
const known = new Map<string, string>();
const starts = new Map<string, number>();
let incomplete = true;
let lease: { user: User; version: number; shared?: number; until: number } | undefined;
const live = (user: User | null) => !!lease && lease.user === user && lease.until > Date.now();
export const incompleteRuns = () => routineEnabled() && (incomplete || !live(owner));
export const routineGeneration = () => generation;
export function watchRuns(uid: string, refresh: (live: boolean) => void) {
  let stopped = false,
    session: AbortController | undefined,
    timer: ReturnType<typeof setTimeout> | undefined;
  function drop() {
    clearTimeout(timer);
    lease = undefined;
    invalidateRoutineRuns();
    refresh(false);
  }
  function close() {
    session?.abort();
    session = undefined;
    drop();
  }
  async function start() {
    close();
    if (stopped || document.visibilityState === "hidden" || !uid) return;
    const active = new AbortController();
    session = active;
    const current = () => !stopped && !active.signal.aborted && session === active;
    try {
      const { auth } = await import("@/lib/firebase");
      const user = auth.currentUser;
      if (!current() || user?.uid !== uid) return;
      const renew = await observeRevisions(user, active.signal, (revision, until, shared) => {
        if (!current()) return;
        if (revision < 0) {
          drop();
          return;
        }
        const changed = !live(user) || lease?.version !== revision || lease?.shared !== shared;
        clearTimeout(timer);
        lease = { user, version: revision, shared, until };
        timer = setTimeout(
          () => {
            if (current()) close();
          },
          Math.max(0, until - Date.now()),
        );
        if (changed) {
          invalidateRoutineRuns();
          refresh(true);
        }
      });
      if (renew && current()) void start();
    } catch {
      /* No fallback to stale data or a native-only history. */
    } finally {
      if (current()) close();
    }
  }
  const resume = () => {
    void start();
  };
  window.addEventListener("pagehide", close);
  window.addEventListener("pageshow", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", close);
  document.addEventListener("visibilitychange", resume);
  resume();
  return () => {
    stopped = true;
    session?.abort();
    clearTimeout(timer);
    lease = undefined;
    invalidateRoutineRuns();
    window.removeEventListener("pagehide", close);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("online", resume);
    window.removeEventListener("offline", close);
    document.removeEventListener("visibilitychange", resume);
  };
}
// The provider owns invalidation after it has verified request ownership.
// Changing generation inside the read would hide the failure from that guard.
export function markRoutineHistoryIncomplete() {
  incomplete = true;
}
export function invalidateRoutineRuns() {
  generation++;
  incomplete = true;
}
export async function routinePost(user: User, action: string, body: object, signal: AbortSignal) {
  const { auth } = await import("@/lib/firebase");
  const token = await user.getIdToken();
  if (signal.aborted || user !== auth.currentUser) throw Error("Session changed");
  const response = await fetch("/api/garmin/workouts/manual" + (action ? "/" + action : ""), {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    credentials: "omit",
    mode: "same-origin",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
  });
  if (response.status === 404 && action === "status" && !signal.aborted && user === auth.currentUser)
    return { state: "disabled" };
  if (!response.ok && response.status !== 409) throw Error("Sync unavailable");
  const data = await response.json();
  if (signal.aborted || user !== auth.currentUser) throw Error("Session changed");
  return data;
}
async function snapshot(uid: string, from: number, through: number, id?: string) {
  const { auth } = await import("@/lib/firebase");
  const user = auth.currentUser;
  if (!user || uid !== user.uid || !live(user)) throw Error("Sign in again");
  if (owner !== user) {
    version = -1;
    owner = user;
    known.clear();
    starts.clear();
    retired.clear();
  }
  const epoch = generation,
    signal = AbortSignal.timeout(30000);
  let current: number | null = null,
    offset = 0;
  const items = new Map<string, QualifiedRun>();
  do {
    const page: { version: number; shared?: number; rows: RunWire[]; removed?: boolean; next: number | null } = await routinePost(
      user,
      id ? "detail" : "history",
      id ? { workoutId: id } : { from, through, version: current, offset },
      signal,
    );
    if (
      epoch !== generation ||
      !live(user) ||
      lease?.version !== page.version ||
      lease?.shared !== page.shared ||
      user !== auth.currentUser ||
      !Number.isSafeInteger(page.version) ||
      page.version < 0 ||
      page.version < version ||
      (current !== null && page.version !== current) ||
      !Array.isArray(page.rows) ||
      page.rows.length > 20 || offset + page.rows.length > 3200 ||
      (page.next !== null && (page.next !== offset + 20 || page.rows.length !== 20 || page.next > 3200))
    )
      throw Error("Stale run history");
    if (id && page.removed === true) {
      retired.add(id);
      incomplete = true;
      throw Error("Run unavailable");
    }
    current = page.version;
    for (const wire of page.rows) {
      const run = qualifyRun(wire);
      if (
        items.has(run.workoutId) ||
        retired.has(run.workoutId) ||
        (id ? run.workoutId !== id : wire.startMs < from || wire.startMs >= through) ||
        (known.has(run.workoutId) && known.get(run.workoutId) !== run.activeGeneration)
      )
        throw Error("Run identity changed");
      items.set(run.workoutId, run);
    }
    if (page.next === null) break;
    offset = page.next;
  } while (true);
  if (current > version && version >= 0) incomplete = true;
  version = current;
  for (const [prior, start] of starts)
    if ((id ? id === prior : start >= from && start < through) && !items.has(prior)) retired.add(prior);
  for (const run of items.values()) {
    known.set(run.workoutId, run.activeGeneration);
    starts.set(run.workoutId, +run.startDate);
  }
  return [...items.values()];
}
export async function combinedRuns(
  uid: string,
  native: HealthWorkout[],
  from = 0,
  through = Number.MAX_SAFE_INTEGER,
): Promise<HealthWorkout[]> {
  if (!routineEnabled()) return native;
  const revision = generation;
  try {
    const runs = await snapshot(uid, from, through);
    if (revision !== generation) throw Error("Stale run history");
    const rows = joinRuns(native, runs);
    if (from === 0 && through === Number.MAX_SAFE_INTEGER) incomplete = false;
    return rows;
  } catch (error) {
    if (revision === generation) incomplete = true;
    throw error;
  }
}
export async function routineById(uid: string, id: string) {
  if (!routineEnabled() || !/^[a-f0-9-]{36}$/.test(id)) return undefined;
  const rows = await snapshot(uid, 0, Number.MAX_SAFE_INTEGER, id);
  if (!rows.length && (known.has(id) || retired.has(id))) {
    incomplete = true;
    throw Error("Run unavailable");
  }
  return rows[0];
}
