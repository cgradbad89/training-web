import { activityReturnPosition, type ActivityReturnPosition } from "./activityWeek";

interface ReportReturn<Scope> {
  path: string;
  uid: string;
  documentTimeOrigin: number;
  scope: Scope;
  position: ActivityReturnPosition;
}

export function readActivityReportReturn<Scope>(path: string, uid: string | null): ReportReturn<Scope> | undefined {
  if (!uid || typeof window === "undefined" || window.location.pathname !== path) return;
  const saved = window.history.state?.activityReportReturn as ReportReturn<Scope> | undefined;
  if (saved?.path === path && saved.uid === uid && saved.documentTimeOrigin === window.performance.timeOrigin) return saved;
}

export function rememberActivityReportReturn<Scope>(uid: string | null, scope: Scope, focusKey: string) {
  if (!uid) return;
  const activityReportReturn: ReportReturn<Scope> = {
    path: window.location.pathname,
    uid,
    documentTimeOrigin: window.performance.timeOrigin,
    scope,
    position: { ...activityReturnPosition(), focusKey },
  };
  window.history.replaceState({ ...window.history.state, activityReportReturn }, "");
}
