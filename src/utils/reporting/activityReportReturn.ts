import { activityReturnPosition, restoreActivityPosition, type ActivityReturnPosition } from "./activityWeek";

export type ActivityReportPosition = ActivityReturnPosition & { panelScrollTop?: number };

interface ReportReturn<Scope> {
  path: string;
  uid: string;
  documentTimeOrigin: number;
  scope: Scope;
  position: ActivityReportPosition;
}

export function readActivityReportReturn<Scope>(path: string, uid: string | null): ReportReturn<Scope> | undefined {
  if (!uid || typeof window === "undefined" || window.location.pathname !== path) return;
  const saved = window.history.state?.activityReportReturn as ReportReturn<Scope> | undefined;
  if (saved?.path === path && saved.uid === uid && saved.documentTimeOrigin === window.performance.timeOrigin) return saved;
}

export function rememberActivityReportReturn<Scope>(
  uid: string | null,
  scope: Scope,
  focusKey: string,
  panel?: HTMLElement | null,
) {
  if (!uid) return;
  const activityReportReturn: ReportReturn<Scope> = {
    path: window.location.pathname,
    uid,
    documentTimeOrigin: window.performance.timeOrigin,
    scope,
    position: { ...activityReturnPosition(), focusKey, panelScrollTop: panel?.scrollTop },
  };
  window.history.replaceState({ ...window.history.state, activityReportReturn }, "");
}

/** Restore both scroll positions, then reveal the focused row if its layout shifted. */
export function restoreActivityReportPosition(position: ActivityReportPosition, fallback?: HTMLElement | null) {
  const target = [...document.querySelectorAll<HTMLElement>("[data-activity-return]")]
    .find((element) => element.dataset.activityReturn === position.focusKey);
  const panel = target?.closest<HTMLElement>("[data-activity-report-scroll]");
  if (panel && typeof position.panelScrollTop === "number" && Number.isFinite(position.panelScrollTop)) {
    panel.scrollTop = position.panelScrollTop;
  }
  restoreActivityPosition(position, { fallback });
  (target ?? fallback)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
