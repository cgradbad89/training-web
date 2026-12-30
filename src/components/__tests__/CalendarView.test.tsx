import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CalendarView } from "@/components/CalendarView";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan, WorkoutPlan, PlannedWorkoutEntry } from "@/types/plan";
import type { Race } from "@/types/race";
import { readActivityReportReturn } from "@/utils/reporting/activityReportReturn";
import type { CalendarReturn, CalendarReturnScope } from "@/utils/reporting/trainingCalendar";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ push: vi.fn(), workoutModalProps: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/components/runs/RunActivityModal", () => ({ RunActivityModal: () => null }));
vi.mock("@/components/WorkoutDetailModal", () => ({
  WorkoutDetailModal: (props: { workout: HealthWorkout; onExcludeChange: (id: string, excluded: boolean) => void }) => {
    h.workoutModalProps(props);
    return <div role="dialog" aria-label="Workout details"><button onClick={() => props.onExcludeChange(props.workout.workoutId, true)}>Exclude</button></div>;
  },
}));
let container: HTMLDivElement;
let root: Root;
const current = new Date(2026, 9, 12, 15);
function workout(id: string, isRunLike: boolean, hour = 9): HealthWorkout {
  return { workoutId: id, isRunLike, startDate: new Date(current.getFullYear(), current.getMonth(), current.getDate(), hour),
    endDate: new Date(), activityType: isRunLike ? "running" : "traditional_strength_training",
    displayType: isRunLike ? "Run" : "Workout", distanceMiles: isRunLike ? 3 : 0 } as HealthWorkout;
}
type CalendarProps = React.ComponentProps<typeof CalendarView>;
function renderCalendar(props: Partial<CalendarProps> = {}) {
  act(() => root.render(<CalendarView plans={[]} userId="u1"
    overrides={{}} maxHr={185} restingHr={60} onWorkoutExcludeChange={vi.fn()} {...props} />));
}
function mount(workouts: HealthWorkout[] = [], onExclude = vi.fn()) {
  renderCalendar({ actualWorkouts: workouts, onWorkoutExcludeChange: onExclude });
}
function chooseCategory(category: string) {
  const select = container.querySelector("select")!;
  act(() => { select.value = category; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
function clickKey(key: string) {
  const row = container.querySelector<HTMLButtonElement>(`[data-activity-return="${key}"]`);
  expect(row).not.toBeNull();
  act(() => row!.click());
}
const workoutPlan = (entries: PlannedWorkoutEntry[]): WorkoutPlan => ({
  id: "workout/plan", name: "Strength plan", status: "active", isActive: true,
  startDate: "2026-10-12", planType: "workout", createdAt: "", updatedAt: "",
  weeks: [{ weekNumber: 1, entries }],
});
function session(id: string, extra: Partial<PlannedWorkoutEntry> = {}): PlannedWorkoutEntry {
  return { id, weekIndex: 0, weekday: 1, dayOfWeek: 0, type: "workout", category: "strength", label: id, ...extra };
}
const race: Race = {
  id: "local#race", name: "River 10K", raceDate: "2026-10-12", raceDistance: "10K", createdAt: "", isActive: false,
};
// Happy DOM has no layout engine. Clamp to the scrollable extent of the
// rendered fixture so the regression fails when restoration runs too early.
function clampCalendarScroll() {
  const offsets = new WeakMap<HTMLElement, number>();
  const height = (element: HTMLElement) => element.closest('[role="dialog"]') ? 90 : 180;
  const contentHeight = (element: HTMLElement) => {
    const rows = element.querySelectorAll('[data-activity-return^="calendar-day:"]').length;
    const gridRows = element.querySelectorAll('[data-activity-return^="calendar-grid:"]').length;
    return element.closest('[role="dialog"]') ? 30 + rows * 36 : 210 + gridRows * 40;
  };
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return height(this);
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return contentHeight(this);
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(function (this: HTMLElement, offset: number) {
    offsets.set(this, Math.min(Math.max(0, offset), Math.max(0, this.scrollHeight - this.clientHeight)));
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function (this: HTMLElement) {
    return offsets.get(this) ?? 0;
  });
}
const calendarGrid = () => container.querySelector<HTMLElement>("section [data-activity-report-scroll]")!;
const dayPanel = () => container.querySelector<HTMLElement>('[role="dialog"] [data-activity-report-scroll]')!;
function clickButton(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) => candidate.textContent?.includes(text));
  expect(button).toBeTruthy();
  act(() => button!.click());
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(current);
  window.history.replaceState(null, "", "/plans");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount()); container?.remove();
  h.push.mockReset(); h.workoutModalProps.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("CalendarView", () => {
  it("keeps compact session names and readable day details across the year boundary", () => {
    const plan = { ...workoutPlan([session("Full body strength and mobility", { weekday: 5, dayOfWeek: 4 })]),
      startDate: "2026-12-28" };
    renderCalendar({ plans: [plan], initialAnchor: new Date(2026, 11, 28) });
    chooseCategory("strength");
    const date = () => calendarGrid().querySelector('[data-calendar-date="2027-01-01"]')!;
    const title = "Full body strength and mobility";
    expect(date().querySelector('[data-calendar-category] button')?.getAttribute("aria-label"))
      .toBe(`${title}, Upcoming`);
    expect(calendarGrid().querySelector('[class*="text-[10px]"]')).toBeNull();
    clickKey("calendar-date:2027-01-01");
    expect(dayPanel().textContent).toContain(title);
    expect(dayPanel().querySelector(".truncate")).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Close day details"]')!.click());
    expect(document.activeElement).toBe(date().querySelector("button"));
  });

  it("keeps Calendar controls visible with zero active plans", () => {
    mount();
    expect(container.textContent).toContain("week");
    expect(container.textContent).toContain("month");
    expect(container.textContent).not.toContain("No active plans");
  });
  it("routes an actual run to Run Detail without mutating plans", () => {
    mount([workout("r1", true)]);
    clickButton("3mi Run");
    expect(h.push).toHaveBeenCalledWith("/runs/r1");
  });
  it("opens existing workout details for an actual workout", () => {
    const onExclude = vi.fn();
    mount([workout("w1", false)], onExclude);
    clickButton("Strength Training");
    expect(h.workoutModalProps).toHaveBeenCalledWith(expect.objectContaining({
      workout: expect.objectContaining({ workoutId: "w1" }),
      userId: "u1", maxHr: 185, restingHr: 60, override: null,
    }));
    expect(onExclude).not.toHaveBeenCalled();
    clickButton("Exclude");
    expect(onExclude).toHaveBeenCalledWith("w1", true);
  });
  it("caps Month inline events at three and opens all events from +N more", () => {
    mount([workout("w1", false, 8), workout("w2", false, 9), workout("w3", false, 10), workout("w4", false, 11)]);
    clickButton("month");
    expect(container.querySelectorAll(".lucide-dumbbell")).toHaveLength(3);
    clickButton("+1 more");
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.querySelectorAll(".lucide-dumbbell")).toHaveLength(7);
  });
});

describe("Training calendar report", () => {
  it("uses the same dated plan, workout, and race rows in both views and suppresses a matched recording as an extra", () => {
    const plan = workoutPlan([
      session("Morning strength", { completed: true, matchedWorkoutId: "apple-strength" }),
      session("Evening Pilates", { category: "pilates" }),
      session("Tuesday intervals", { category: "hiit", weekday: 2 }),
    ]);
    const apple = workout("apple-strength", false);
    const manual = { ...workout("manual-ride", false, 16), activityType: "cycling", customTitle: "Manual ride" };
    renderCalendar({ plans: [plan], actualWorkouts: [apple, manual], races: [race] });
    const day = () => container.querySelector('[data-calendar-date="2026-10-12"]')!;
    expect(day().textContent).toContain("Matched workout");
    expect(day().textContent).toContain("Pending");
    expect(day().textContent).toContain("Additional activity");
    expect(container.querySelector('[data-activity-return="calendar-grid:actual-workout-apple-strength"]')).toBeNull();
    expect(container.querySelector('[data-calendar-date="2026-10-13"]')?.textContent).toContain("Upcoming");
    clickButton("month");
    const dayItems = () => container.querySelector('[role="dialog"]')!;
    clickKey("calendar-date:2026-10-12");
    expect(dayItems().textContent).toContain("Monday, October 12, 2026");
    expect(dayItems().textContent).toContain("River 10K");
    expect(dayItems().textContent).toContain("Manual ride");
    clickKey("calendar-day:planned-workout-workout/plan-Morning strength:recording");
    expect(h.workoutModalProps).toHaveBeenCalledWith(expect.objectContaining({ workout: apple }));
  });

  it("shows full and partial runs alongside missed dates without repeating matched actuals", () => {
    const plan: RunningPlan = {
      id: "run", name: "Road plan", startDate: "2026-10-05", status: "active", isActive: true,
      createdAt: "", updatedAt: "", weeks: [{ weekNumber: 1, entries: [
        { id: "full", weekIndex: 0, weekday: 1, dayOfWeek: 0, runType: "outdoor", distanceMiles: 3 },
        { id: "partial", weekIndex: 0, weekday: 4, dayOfWeek: 3, runType: "outdoor", distanceMiles: 5 },
        { id: "missed", weekIndex: 0, weekday: 7, dayOfWeek: 6, runType: "outdoor", distanceMiles: 5 },
      ] }],
    };
    renderCalendar({ plans: [plan], actualWorkouts: [
      { ...workout("full-run", true), startDate: new Date(2026, 9, 5, 21) },
      { ...workout("partial-run", true), startDate: new Date(2026, 9, 8, 8), distanceMiles: 2 },
    ] });
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Previous calendar period"]')!.click());
    expect(container.querySelector('[data-calendar-date="2026-10-05"]')?.textContent).toContain("Matched run");
    expect(container.querySelector('[data-calendar-date="2026-10-08"]')?.textContent).toContain("Partial match");
    expect(container.querySelector('[data-calendar-date="2026-10-11"]')?.textContent).toContain("Missed");
    expect(container.querySelector('[data-activity-return*="actual-run-"]')).toBeNull();
  });

  it("returns to the filtered month, overflow day and exact second-session row after delayed inputs", () => {
    clampCalendarScroll();
    const plan = workoutPlan([
      session("One"), session("Two & mobility"), session("Three"), session("Four"),
      session("Five"), session("Six"), session("Seven"), session("HIIT", { category: "hiit" }),
    ]);
    h.push.mockImplementation((href: string) => window.history.pushState(null, "", href));
    renderCalendar({ plans: [plan], races: [race] });
    clickButton("month");
    chooseCategory("strength");
    clickKey("calendar-more:2026-10-12");
    const key = "calendar-day:planned-workout-workout/plan-Two & mobility";
    calendarGrid().scrollTop = 138;
    dayPanel().scrollTop = 146;
    expect(calendarGrid().scrollTop).toBe(138);
    expect(dayPanel().scrollTop).toBe(146);
    clickKey(key);
    expect(h.push).toHaveBeenCalledWith("/workout/workout%2Fplan/0/1/1?entry=Two%20%26%20mobility");
    act(() => root.render(<div>Workout session</div>));
    window.history.back();
    const saved = readActivityReportReturn<CalendarReturnScope>("/plans", "u1");
    expect(saved?.scope).toMatchObject({ view: "month", day: "2026-10-12", category: "strength", gridScrollTop: 138 });
    renderCalendar({ initialReturn: saved, pending: true, recordings: "loading" });
    expect(container.querySelector('[aria-label="Close day details"]')).toBe(document.activeElement);
    expect(container.querySelector(`[data-activity-return="${key}"]`)).toBeNull();
    expect(calendarGrid().scrollHeight - calendarGrid().clientHeight).toBe(30);
    expect(calendarGrid().scrollTop).toBe(0);
    expect(dayPanel().scrollTop).toBe(0);
    renderCalendar({ initialReturn: saved, plans: [plan], races: [race] });
    expect(container.querySelector("select")?.value).toBe("strength");
    expect(container.querySelector('[aria-pressed="true"]')?.textContent).toBe("month");
    expect(document.activeElement).toBe(container.querySelector(`[data-activity-return="${key}"]`));
    expect(calendarGrid().scrollTop).toBe(138);
    expect(dayPanel().scrollTop).toBe(146);
    expect(dayPanel().textContent).not.toContain("HIIT");
  });

  it("links a race on its exact local date in the no-plan calendar", () => {
    renderCalendar({ races: [race, { ...race, id: "invalid", raceDate: "2026-02-30" }] });
    chooseCategory("race");
    expect(container.querySelectorAll('[data-activity-return*="grid:race:"]')).toHaveLength(1);
    clickKey("calendar-grid:race:local#race");
    expect(h.push).toHaveBeenCalledWith("/races#race-local%23race");
  });
});


describe("Training calendar returns and ambiguous workouts", () => {
  const saved: CalendarReturn = {
    scope: { view: "month", anchor: "2026-10-12", day: "2026-10-12", category: "strength", gridScrollTop: 138 },
    position: { scrollTop: 0, focusKey: "calendar-day:planned-workout-workout/plan-Removed", panelScrollTop: 146 },
  };

  it("clamps a missing-row return against the final grid and keeps the day Close control focused", () => {
    clampCalendarScroll();
    renderCalendar({ initialReturn: saved, pending: true });
    expect(calendarGrid().scrollTop).toBe(0);
    const plan = workoutPlan([session("Replacement")]);
    renderCalendar({ initialReturn: saved, plans: [plan] });
    expect(calendarGrid().scrollTop).toBe(calendarGrid().scrollHeight - calendarGrid().clientHeight);
    expect(calendarGrid().scrollTop).toBe(70);
    expect(dayPanel().scrollTop).toBe(0);
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Close day details"]'));
  });

  it("discards the deferred offset when the user dismisses the day and chooses another category", () => {
    clampCalendarScroll();
    renderCalendar({ initialReturn: saved, pending: true });
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Close day details"]')!.click());
    chooseCategory("all");
    const plan = workoutPlan([session("A"), session("B"), session("C")]);
    calendarGrid().scrollTop = 20;
    renderCalendar({ initialReturn: saved, plans: [plan] });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("select")?.value).toBe("all");
    expect(calendarGrid().scrollTop).toBe(20);
  });

  it("keeps an intentional grid scroll when data arrives during an inline return", () => {
    clampCalendarScroll();
    const inlineReturn = {
      scope: { ...saved.scope, day: undefined },
      position: { ...saved.position, focusKey: "calendar-grid:planned-workout-workout/plan-One" },
    };
    renderCalendar({ initialReturn: inlineReturn, pending: true });
    act(() => calendarGrid().dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 20 })));
    calendarGrid().scrollTop = 20;
    renderCalendar({ initialReturn: inlineReturn, plans: [workoutPlan([session("One"), session("Two"), session("Three")])] });
    expect(calendarGrid().scrollTop).toBe(20);
    expect(document.activeElement).not.toBe(container.querySelector('[data-activity-return="calendar-grid:planned-workout-workout/plan-One"]'));
  });

  it("shows the one ambiguous recording on its actual day in week, month and day detail", () => {
    const plan = workoutPlan([
      session("Monday", { completed: true, matchedWorkoutId: "shared" }),
      session("Tuesday", { weekday: 2, completed: true, matchedWorkoutId: "shared" }),
    ]);
    const recorded = { ...workout("shared", false), startDate: new Date(2026, 9, 14, 23, 15) };
    renderCalendar({ plans: [plan], actualWorkouts: [recorded] });
    const actualGridKey = '[data-activity-return="calendar-grid:actual-workout-shared"]';
    const matches = () => container.querySelectorAll(actualGridKey);
    expect(matches()).toHaveLength(1);
    expect(matches()[0].closest('[data-calendar-date]')?.getAttribute('data-calendar-date')).toBe("2026-10-14");
    clickButton("month");
    expect(matches()).toHaveLength(1);
    clickKey("calendar-date:2026-10-12");
    expect(dayPanel().textContent).toContain("Completed · recording unavailable");
    expect(dayPanel().textContent).not.toContain("View recording");
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Close day details"]')!.click());
    clickKey("calendar-date:2026-10-14");
    const actualDayKey = "calendar-day:actual-workout-shared";
    expect(dayPanel().querySelectorAll(`[data-activity-return="${actualDayKey}"]`)).toHaveLength(1);
    clickKey(actualDayKey);
    expect(h.workoutModalProps).toHaveBeenCalledWith(expect.objectContaining({ workout: recorded }));
  });
});
