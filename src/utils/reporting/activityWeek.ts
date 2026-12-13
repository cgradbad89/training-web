import { parseLocalDate, toLocalIsoDate } from "@/utils/dates";

export function parseActivityWeek(value: string | null | undefined): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = parseLocalDate(value);
  return date.getDay() === 1 && toLocalIsoDate(date) === value ? date : null;
}

export function activityWeekHref(path: "/dashboard" | "/runs" | "/workouts", week: Date): string {
  return `${path}?week=${toLocalIsoDate(week)}`;
}

export type ActivityReturnPosition = { scrollTop: number; focusKey: string | null };

function scrollRegion(): Element | null {
  return document.querySelector("main.overflow-y-auto") ?? document.scrollingElement;
}

export function activityReturnPosition(): ActivityReturnPosition {
  return {
    scrollTop: scrollRegion()?.scrollTop ?? 0,
    focusKey: document.activeElement?.closest<HTMLElement>("[data-activity-return]")?.dataset.activityReturn ?? null,
  };
}

/** The matching control may no longer exist after an edit or exclusion. */
export function restoreActivityPosition(position: ActivityReturnPosition) {
  const region = scrollRegion();
  if (region && Number.isFinite(position.scrollTop) && position.scrollTop >= 0) region.scrollTop = position.scrollTop;
  if (typeof position.focusKey === "string") {
    [...document.querySelectorAll<HTMLElement>("[data-activity-return]")]
      .find((element) => element.dataset.activityReturn === position.focusKey)?.focus({ preventScroll: true });
  }
}
