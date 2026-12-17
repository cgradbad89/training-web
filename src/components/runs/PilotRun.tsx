"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, createContext, useContext, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { fetchPilot, type PilotRow } from "@/lib/garmin/runsPilot";
import type { HealthWorkout } from "@/types/healthWorkout";
import { formatDuration, formatMiles } from "@/utils/pace";

// New scope identities invalidate in-flight responses.
export const PilotRunSource = createContext<Readonly<{
  owner: string; until: number; request: typeof fetch;
}> | null>(null);

export function PilotRunBoundary({ until, children }: { until: number; children: ReactNode }) {
  const { user } = useAuth();
  const owner = user?.uid;
  const path = usePathname();
  const source = useMemo(() => owner && path === "/runs" ? { owner, until, request: fetch } : null,
    [owner, until, path]);
  return <PilotRunSource.Provider value={source}>{children}</PilotRunSource.Provider>;
}

export function usePilotRun(ready: boolean, workouts: readonly HealthWorkout[], overrides: object) {
  const source = useContext(PilotRunSource);
  const { user, sessionEpoch, isSessionCurrent } = useAuth();
  const uid = user?.uid;
  const [refresh, setRefresh] = useState(0);
  const [hidden, setHidden] = useState(false);
  const key = useMemo(() => ({ uid, sessionEpoch, source, workouts, overrides, ready, refresh, hidden }),
    [uid, sessionEpoch, source, workouts, overrides, ready, refresh, hidden]);
  const [value, setValue] = useState<{ key: typeof key; row: PilotRow } | null>(null);
  const eligible = !!source && ready && !!uid && uid === source.owner && !hidden &&
    Number.isSafeInteger(source.until) && isSessionCurrent(sessionEpoch);
  useEffect(() => {
    if (!source) return;
    const hide = () => { setValue(null); setHidden(true); };
    const renew = () => { setHidden(false); setRefresh(n => n + 1); };
    const change = () => document.hidden ? hide() : renew();
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", renew);
    window.addEventListener("focus", renew);
    document.addEventListener("visibilitychange", change);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", renew);
      window.removeEventListener("focus", renew);
      document.removeEventListener("visibilitychange", change);
    };
  }, [source]);
  useEffect(() => {
    if (!eligible || !source || !user || document.hidden || source.until <= Date.now()) return;
    const controller = new AbortController();
    const deadline = setTimeout(() => { controller.abort(); setValue(null); }, source.until - Date.now());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    void user.getIdToken().then(token => fetchPilot(token, signal, source.request)).then(row => {
      if (row && !signal.aborted && isSessionCurrent(sessionEpoch) && Date.now() < source.until) setValue({ key, row });
    }).catch(() => {});
    return () => { controller.abort(); clearTimeout(deadline); };
  }, [key, eligible, source, sessionEpoch, isSessionCurrent, user]);
  if (!eligible || value?.key !== key) return null;
  const { row } = value;
  const start = Date.parse(row.summary.startUtc);
  const end = start + Math.round(row.summary.elapsedSeconds * 1000);
  // Negative check only. Never discard the native row, even when excluded.
  if (Object.hasOwn(overrides, row.workoutId) || workouts.some(w => {
    const a = w.startDate?.getTime(), b = w.endDate?.getTime();
    return !w.workoutId || w.workoutId === row.workoutId || !Number.isFinite(a) || !Number.isFinite(b) ||
      b <= a || (a < end && start < b);
  })) return null;
  return row;
}

export function PilotRun({ row }: { row: PilotRow }) {
  const s = row.summary;
  return <article aria-label="Garmin run" data-workout-id={row.workoutId}
    className="my-3 rounded-xl border border-border bg-card p-4 text-sm text-textPrimary">
    <div className="flex flex-wrap justify-between gap-2">
      <strong>Garmin run</strong>
      <time dateTime={s.startUtc}>{new Date(s.startUtc).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</time>
    </div>
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
      <span>{formatMiles(s.recordedDistanceM / 1609.344)} mi</span>
      <span>Timer {formatDuration(s.timerSeconds)}</span>
      <span>Elapsed {formatDuration(s.elapsedSeconds)}</span>
    </div>
    <p className="mt-1 text-xs text-textSecondary">Pilot run excluded from totals and training load</p>
  </article>;
}
