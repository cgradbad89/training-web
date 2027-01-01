"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { User } from "firebase/auth";
import { runningVo2ReadEnabled } from "@/lib/garmin/runningVo2Gate";
import type { RunningVo2Feed } from "@/lib/garmin/runningVo2";
import { isAuthorizedTrainingUser } from "@/lib/trainingAuthorization";
import { readRunningFeed } from "@/services/garminRunningVo2";
import { RunningVo2Context } from "./RunningVo2Evidence";

type Props = {
  user: User; epoch: number; isSessionCurrent(epoch: number): boolean;
  pathname: string; children: ReactNode;
};

/** Share one snapshot across Health and Personal. Leaving these views or
 * retiring the session drops it. No persistence, polling or recovery writes. */
export function RunningVo2Provider(props: Props) {
  const { user, epoch, pathname, children } = props;
  if (!runningVo2ReadEnabled() || !user.uid || !isAuthorizedTrainingUser(user.email, user.emailVerified) ||
      (pathname !== "/health" && pathname !== "/personal-insights"))
    return children;
  return <ScopedFeed key={JSON.stringify([user.uid, epoch])} {...props} />;
}

// A view is a short-lived snapshot. There is no subscription, background
// refresh or browser store. On expiry the owner can explicitly read again.
export const runningViewMs = 60_000;
function ScopedFeed({ user, epoch, isSessionCurrent, children }: Props) {
  const [feed, setFeed] = useState<RunningVo2Feed>({ state: "loading", uid: user.uid, epoch });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const uid = user.uid;
    const started = Date.now();
    const active = () => !signal.aborted && runningVo2ReadEnabled() && isSessionCurrent(epoch) &&
      user.uid === uid && isAuthorizedTrainingUser(user.email, user.emailVerified);
    function retire() {
      if (signal.aborted) return;
      controller.abort();
      setFeed({ state: "retired", uid, epoch, refresh() {
        if (!runningVo2ReadEnabled() || !isSessionCurrent(epoch) || document.hidden) return;
        setFeed({ state: "loading", uid, epoch });
        setAttempt(n => n + 1);
      } });
    }
    function check() {
      const elapsed = Date.now() - started;
      if (document.hidden || !active() || elapsed < 0 || elapsed >= runningViewMs) retire();
    }
    const expiry = setTimeout(retire, runningViewMs);
    const deadline = setTimeout(() => {
      if (!signal.aborted) {
        controller.abort();
        setFeed({ state: "failed", uid, epoch });
      }
    }, 10000);
    document.addEventListener("visibilitychange", check);
    document.addEventListener("freeze", retire);
    window.addEventListener("focus", check);
    window.addEventListener("pagehide", retire);
    window.addEventListener("pageshow", check);
    void Promise.resolve().then(async () => {
      check();
      if (!active()) return;
      try {
        const next = await readRunningFeed(user, epoch, signal);
        check();
        if (active()) setFeed(next);
      } catch {
        if (active()) setFeed({ state: "failed", uid, epoch });
      } finally { clearTimeout(deadline); }
    });
    return () => {
      controller.abort();
      clearTimeout(expiry);
      clearTimeout(deadline);
      document.removeEventListener("visibilitychange", check);
      document.removeEventListener("freeze", retire);
      window.removeEventListener("focus", check);
      window.removeEventListener("pagehide", retire);
      window.removeEventListener("pageshow", check);
    };
  }, [attempt, epoch, isSessionCurrent, user]);
  return <RunningVo2Context.Provider value={isSessionCurrent(epoch) ? feed : null}>{children}</RunningVo2Context.Provider>;
}
