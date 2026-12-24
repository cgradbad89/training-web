/**
 * TW-03B-08 regression tests: plan status labels, keyboard alternatives to
 * drag, the additional-activity list, workout-plan disclosure, goal cards and
 * goal management, and the calendar's coverage disclosure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RunningPlanDetail } from "@/components/RunningPlanDetail";
import { CrossTrainingPlanDetail } from "@/components/CrossTrainingPlanDetail";
import { GoalsTab } from "@/components/GoalsTab";
import { CalendarView } from "@/components/CalendarView";
import {
  PLAN_STATUS_LABEL,
  planSpanLabel,
  runDisplayStatus,
  workoutDisplayStatus,
} from "@/components/plans/PlanEntryStatus";
import type { PlannedRunEntry, PlannedWorkoutEntry, RunningPlan, WorkoutPlan } from "@/types/plan";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningGoal } from "@/types/goal";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  softDeleteGoal: vi.fn(), createGoal: vi.fn(), updateGoal: vi.fn(), push: vi.fn(),
}));
vi.mock("@/components/PlanCompletionSummary", () => ({ PlanCompletionSummary: () => null }));
vi.mock("@/services/goals", () => ({
  softDeleteGoal: h.softDeleteGoal, createGoal: h.createGoal, updateGoal: h.updateGoal,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/components/runs/RunActivityModal", () => ({ RunActivityModal: () => null }));
vi.mock("@/components/WorkoutDetailModal", () => ({ WorkoutDetailModal: () => null }));

// Plan week 1 = Mon 2026-09-07 … Sun 2026-09-13; "today" is Fri 2026-09-11.
const START = "2026-09-07";
const TODAY = new Date(2026, 8, 11, 10);

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function mount(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => { root = createRoot(container); root.render(node); });
  await flush();
}
async function click(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  await act(async () => { (element as HTMLElement).click(); });
  await flush();
}
function button(text: string, scope: ParentNode = container): HTMLButtonElement {
  const match = Array.from(scope.querySelectorAll("button")).find((candidate) => candidate.textContent?.trim() === text);
  expect(match, `button "${text}"`).toBeTruthy();
  return match as HTMLButtonElement;
}
const dialog = (label: string) => container.querySelector<HTMLDialogElement>(`dialog[aria-label="${label}"]`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TODAY);
  // Happy DOM has no modal dialog implementation.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); };
  if (!window.requestAnimationFrame) window.requestAnimationFrame = (callback) => window.setTimeout(callback, 0);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  h.softDeleteGoal.mockReset(); h.createGoal.mockReset(); h.updateGoal.mockReset(); h.push.mockReset();
});

// ─── Pure status mapping ────────────────────────────────────────────────────

describe("plan entry display status", () => {
  const yesterday = new Date(2026, 8, 10);
  const tomorrow = new Date(2026, 8, 12);

  it("labels canonical run statuses without ever calling pending or future work missed", () => {
    expect(runDisplayStatus("met", yesterday, TODAY)).toBe("full");
    expect(runDisplayStatus("partial", yesterday, TODAY)).toBe("partial");
    expect(runDisplayStatus("missed", yesterday, TODAY)).toBe("missed");
    expect(runDisplayStatus("upcoming", TODAY, TODAY)).toBe("pending");
    expect(runDisplayStatus("missed", TODAY, TODAY)).toBe("pending");
    expect(runDisplayStatus("upcoming", tomorrow, TODAY)).toBe("upcoming");
    expect(runDisplayStatus("missed", tomorrow, TODAY)).toBe("upcoming");
    expect(runDisplayStatus("missed", yesterday, TODAY, false)).toBe("unavailable");
    expect(PLAN_STATUS_LABEL.full).toBe("Full match");
    expect(PLAN_STATUS_LABEL.additional).toBe("Additional activity");
  });

  it("keeps owner-entered completion apart from wearable matches for workout sessions", () => {
    expect(workoutDisplayStatus({ completed: true, matchedWorkoutId: "apple-1" }, true, yesterday, TODAY)).toBe("matched-workout");
    expect(workoutDisplayStatus({ completed: true }, false, yesterday, TODAY)).toBe("owner-complete");
    expect(workoutDisplayStatus({ completed: true, matchedWorkoutId: "gone" }, false, yesterday, TODAY)).toBe("owner-complete");
    expect(workoutDisplayStatus({}, false, yesterday, TODAY)).toBe("missed");
    expect(workoutDisplayStatus({}, false, TODAY, TODAY)).toBe("pending");
    expect(workoutDisplayStatus({}, false, tomorrow, TODAY)).toBe("upcoming");
  });

  it("summarises the plan span from canonical date helpers", () => {
    const plan = { startDate: "2026-10-19", status: "active", weeks: Array.from({ length: 14 }, (_, i) => ({ weekNumber: i + 1, entries: [] })) } as unknown as RunningPlan;
    expect(planSpanLabel(plan, new Date(2026, 11, 16))).toBe("Oct 19, 2026 – Jan 24, 2027 · 14 weeks · Week 9 of 14");
    expect(planSpanLabel({ ...plan, status: "draft" }, new Date(2026, 11, 16))).toBe("Oct 19, 2026 – Jan 24, 2027 · 14 weeks");
  });
});

// ─── Running plan detail ────────────────────────────────────────────────────

function runEntry(weekday: number, distanceMiles = 5): PlannedRunEntry {
  return { id: `e${weekday}`, weekIndex: 0, weekday, dayOfWeek: weekday - 1, distanceMiles, runType: "outdoor", workoutType: "easy" };
}
const runningPlan: RunningPlan = {
  id: "rp", name: "Fall plan", planType: "running", startDate: START, status: "active", isActive: true,
  weeks: [{ weekNumber: 1, entries: [runEntry(1), runEntry(2), runEntry(3), runEntry(5), runEntry(6)] }],
  createdAt: "", updatedAt: "",
};
function run(id: string, day: number, hour: number, distanceMiles: number): HealthWorkout {
  return { workoutId: id, isRunLike: true, startDate: new Date(2026, 8, day, hour), distanceMiles,
    avgHeartRate: 140, avgPaceSecPerMile: 540 } as unknown as HealthWorkout;
}
// Mon 7: full + an extra run; Tue 8: partial; Wed 9: nothing; Fri 11 today; Sat 12 future.
const weekRuns = [run("mon", 7, 7, 5), run("mon-extra", 7, 18, 2.5), run("tue", 8, 7, 3)];

function renderRunning(onUpdate = vi.fn(async () => {}), plan = runningPlan) {
  return mount(<RunningPlanDetail plan={plan} activities={weekRuns} onUpdate={onUpdate}
    onDelete={vi.fn()} onSetActive={vi.fn()} onCopyPlan={vi.fn(async () => {})} onExport={vi.fn()} />);
}
const statuses = () => Array.from(container.querySelectorAll("[data-plan-status]")).map((node) => node.textContent);

describe("running plan detail redesign", () => {
  it("shows text status labels alongside the status icons and separate actual lines", async () => {
    await renderRunning();
    const entryStatuses = Array.from(container.querySelectorAll("li [data-plan-status], .group [data-plan-status]"))
      .map((node) => node.textContent);
    expect(entryStatuses).toEqual(expect.arrayContaining(["Full match", "Partial match", "Missed", "Pending", "Upcoming"]));
    expect(statuses()).not.toContain(undefined);
    expect(container.querySelectorAll("svg.lucide-circle-minus").length).toBeGreaterThan(0);
    const actuals = Array.from(container.querySelectorAll("[data-plan-actual]")).map((node) => node.textContent ?? "");
    expect(actuals).toHaveLength(2);
    expect(actuals[0]).toContain("Actual · 5.0 mi");
    expect(actuals[1]).toContain("Actual · 3.0 mi");
  });

  it("lists unmatched runs as additional activity without counting them as entry completion", async () => {
    await renderRunning();
    const section = container.querySelector('section[aria-label="Additional activity"]');
    expect(section).not.toBeNull();
    const links = Array.from(section!.querySelectorAll("a"));
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/runs/mon-extra");
    expect(links[0].textContent).toContain("2.5 mi");
    // The matched Monday run is not duplicated in the list.
    expect(section!.textContent).not.toContain("5.0 mi");
    expect(container.querySelector('[aria-label="Selected week"]')?.textContent).toContain("Matched2");
  });

  it("labels week navigation and keeps edit controls visible for keyboard and touch", async () => {
    await renderRunning();
    expect(container.querySelector('button[aria-label="Previous week"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Next week"]')).not.toBeNull();
    await click(button("Edit"));
    const edit = container.querySelector<HTMLButtonElement>('button[title="Edit entry"]')!;
    expect(edit.getAttribute("aria-label")).toBe("Edit entry");
    expect(edit.parentElement!.classList.contains("opacity-0")).toBe(false);
    const addRun = button("Add Run");
    expect(addRun.classList.contains("opacity-0")).toBe(false);
    // Status badges are hidden while editing so no match state reads as stale.
    expect(container.querySelectorAll(".group [data-plan-status]")).toHaveLength(0);
  });

  it("moves a day with the keyboard Move dialog and still saves exactly once on Done", async () => {
    const onUpdate = vi.fn(async () => {});
    await renderRunning(onUpdate);
    await click(button("Edit"));
    await click(container.querySelector('button[aria-label^="Move Mon"]'));
    const move = dialog("Move Mon to another day");
    expect(move).not.toBeNull();
    const thursday = Array.from(move!.querySelectorAll("button")).find((candidate) => candidate.textContent?.includes("Thu"));
    expect(thursday?.textContent).toContain("Move here");
    await click(thursday);
    expect(dialog("Move Mon to another day")).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
    await click(button("Done"));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    const saved = (onUpdate.mock.calls[0] as unknown as [RunningPlan])[0];
    const weekdays = saved.weeks[0].entries.map((entry) => entry.weekday).sort();
    expect(weekdays).toEqual([2, 3, 4, 5, 6]);
  });

  it("asks before a keyboard move swaps two occupied days", async () => {
    const onUpdate = vi.fn(async () => {});
    await renderRunning(onUpdate);
    await click(button("Edit"));
    await click(container.querySelector('button[aria-label^="Move Mon"]'));
    const tuesday = Array.from(dialog("Move Mon to another day")!.querySelectorAll("button"))
      .find((candidate) => candidate.textContent?.includes("Tue"));
    expect(tuesday?.textContent).toContain("Swap with runs");
    await click(tuesday);
    expect(container.textContent).toContain("Swap these two days?");
    await click(button("Swap"));
    await click(button("Done"));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    const saved = (onUpdate.mock.calls[0] as unknown as [RunningPlan])[0];
    expect(saved.weeks[0].entries.find((entry) => entry.id === "e1")?.weekday).toBe(2);
    expect(saved.weeks[0].entries.find((entry) => entry.id === "e2")?.weekday).toBe(1);
  });
});

// ─── Workout plan detail ────────────────────────────────────────────────────

function session(id: string, weekday: number, extra: Partial<PlannedWorkoutEntry> = {}): PlannedWorkoutEntry {
  return { id, weekIndex: 0, weekday, dayOfWeek: weekday - 1, type: "workout", category: "strength", label: id,
    exercises: [{ id: `${id}-x`, kind: "exercise", name: "Goblet squat", sets: 3, reps: 10, weight_lbs: 35 }], ...extra };
}
const workoutPlan: WorkoutPlan = {
  id: "wp", name: "Strength", planType: "workout", startDate: START, status: "active", isActive: true,
  weeks: [{ weekNumber: 1, entries: [
    session("Linked", 1, { completed: true, completedAt: "2026-09-07T18:00:00Z", matchedWorkoutId: "apple-1" }),
    session("Owner", 2, { completed: true, completedAt: "2026-09-08T18:00:00Z" }),
    session("Skipped", 3), session("Today", 5), session("Later", 6),
  ] }],
  createdAt: "", updatedAt: "",
};

describe("workout plan detail redesign", () => {
  it("separates matched recordings, owner-entered completion and pending sessions", async () => {
    await mount(<CrossTrainingPlanDetail plan={workoutPlan} matchedEntryIds={new Set(["Linked"])}
      onUpdate={vi.fn()} onDelete={vi.fn()} onSetActive={vi.fn()} onCopyPlan={vi.fn(async () => {})}
      saving={false} onExport={vi.fn()} />);
    expect(statuses()).toEqual(["Matched workout", "Marked complete", "Missed", "Pending", "Upcoming"]);
    expect(container.textContent).toContain("never inferred from Garmin or Apple recordings");
    expect(container.textContent).toContain("Start session");
  });

  it("discloses planned exercises progressively", async () => {
    await mount(<CrossTrainingPlanDetail plan={workoutPlan} onUpdate={vi.fn()} onDelete={vi.fn()}
      onSetActive={vi.fn()} onCopyPlan={vi.fn(async () => {})} saving={false} onExport={vi.fn()} />);
    expect(container.querySelector('ul[aria-label="Planned exercises"]')).toBeNull();
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    await click(toggle);
    expect(toggle!.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('ul[aria-label="Planned exercises"]')?.textContent).toContain("Goblet squat — 3 × 10 @ 35 lbs");
  });
});

// ─── Goals ──────────────────────────────────────────────────────────────────

function goal(id: string, extra: Partial<RunningGoal>): RunningGoal {
  return { id, label: id, metric: "distance", target: 10, startDate: "2026-09-01", endDate: "2026-09-30",
    isActive: true, createdAt: null as never, updatedAt: null as never, ...extra };
}
const septemberRuns = [run("a", 2, 7, 12), run("b", 9, 7, 8)]; // 20 mi in September
const goals = [
  goal("Ahead goal", { target: 10 }),
  goal("Behind goal", { target: 1000 }),
  goal("Future goal", { startDate: "2026-10-01", endDate: "2026-10-31" }),
  goal("Met goal", { startDate: "2026-09-01", endDate: "2026-09-10", target: 5 }),
  goal("Missed goal", { startDate: "2026-09-01", endDate: "2026-09-10", target: 50 }),
  goal("Archived goal", { isActive: false }),
];
function renderGoals(props: Partial<React.ComponentProps<typeof GoalsTab>> = {}) {
  return mount(<GoalsTab uid="u1" goals={goals} loading={false} runs={septemberRuns} onChanged={vi.fn()} {...props} />);
}
const card = (label: string) => container.querySelector<HTMLElement>(`article[aria-label="${label}"]`)!;

describe("goals redesign", () => {
  it("shows one status chip per goal and the real uncapped percentage", async () => {
    await renderGoals();
    expect(card("Ahead goal").dataset.goalStatus).toBe("ahead");
    expect(card("Behind goal").dataset.goalStatus).toBe("behind");
    expect(card("Future goal").dataset.goalStatus).toBe("upcoming");
    expect(card("Met goal").dataset.goalStatus).toBe("met");
    expect(card("Missed goal").dataset.goalStatus).toBe("missed");
    expect(card("Archived goal")).toBeNull();
    const bar = card("Ahead goal").querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("100");
    expect(card("Ahead goal").textContent).toContain("200%");
    expect(card("Ahead goal").textContent).toContain("20.00 / 10.00 mi");
    expect(card("Future goal").querySelector('[role="progressbar"]')).toBeNull();
  });

  it("treats the exact target as met, and one unit short as missed", async () => {
    await mount(<GoalsTab uid="u1" loading={false} runs={septemberRuns} onChanged={vi.fn()} goals={[
      goal("Exact", { startDate: "2026-09-01", endDate: "2026-09-05", target: 12 }),
      goal("Short", { startDate: "2026-09-01", endDate: "2026-09-05", target: 12.1 }),
    ]} />);
    expect(card("Exact").dataset.goalStatus).toBe("met");
    expect(card("Short").dataset.goalStatus).toBe("missed");
  });

  it("confirms before deleting, writes once, and keeps the dialog with an error when the write fails", async () => {
    const onChanged = vi.fn();
    h.softDeleteGoal.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await renderGoals({ onChanged });
    await click(container.querySelector('button[aria-label="Delete goal Ahead goal"]'));
    expect(dialog("Delete goal?")).not.toBeNull();
    expect(h.softDeleteGoal).not.toHaveBeenCalled();
    await click(button("Keep goal"));
    expect(dialog("Delete goal?")).toBeNull();

    await click(container.querySelector('button[aria-label="Delete goal Ahead goal"]'));
    await click(button("Delete goal"));
    expect(h.softDeleteGoal).toHaveBeenCalledTimes(1);
    expect(dialog("Delete goal?")?.querySelector('[role="alert"]')?.textContent).toContain("Deleting this goal wasn't confirmed. Check your goals before trying again.");
    expect(onChanged).not.toHaveBeenCalled();

    await click(button("Delete goal"));
    expect(h.softDeleteGoal).toHaveBeenCalledTimes(2);
    expect(h.softDeleteGoal).toHaveBeenLastCalledWith("u1", "Ahead goal");
    expect(dialog("Delete goal?")).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("validates the goal form in a labelled dialog and surfaces save failures", async () => {
    h.createGoal.mockRejectedValueOnce(new Error("Permission denied"));
    await renderGoals();
    await click(button("New goal"));
    const form = dialog("New Goal")!;
    expect(form).not.toBeNull();
    expect(form.querySelector("label[for='goal-label']")).not.toBeNull();
    // Required fields block an empty submit before any write.
    expect(form.querySelector<HTMLInputElement>("#goal-label")!.required).toBe(true);
    await act(async () => { form.querySelector("form")!.requestSubmit(); });
    await flush();
    expect(h.createGoal).not.toHaveBeenCalled();
    const setValue = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setValue(form.querySelector<HTMLInputElement>("#goal-label")!, "Fall base");
      setValue(form.querySelector<HTMLInputElement>("#goal-target")!, "0");
    });
    await act(async () => { form.querySelector("form")!.requestSubmit(); });
    await flush();
    expect(form.querySelector('[role="alert"]')?.textContent).toBe("Target must be greater than 0.");
    expect(h.createGoal).not.toHaveBeenCalled();
    await act(async () => { setValue(form.querySelector<HTMLInputElement>("#goal-target")!, "40"); });
    await act(async () => { form.querySelector("form")!.requestSubmit(); });
    await flush();
    expect(h.createGoal).toHaveBeenCalledTimes(1);
    expect(dialog("New Goal")?.querySelector('[role="alert"]')?.textContent).toBe("Permission denied");
  });

  it("shows a load error with retry instead of an empty goal list", async () => {
    const onChanged = vi.fn();
    await renderGoals({ goals: [], loadError: new Error("unavailable"), onChanged });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Goals could not be loaded.");
    expect(container.textContent).not.toContain("No goals yet");
    await click(button("Try again"));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("does not show progress before recordings are ready", async () => {
    await renderGoals({ ready: false });
    expect(container.textContent).toContain("goal progress is not shown");
    expect(card("Ahead goal").textContent).toContain("Progress unavailable");
  });
});

// ─── Calendar ───────────────────────────────────────────────────────────────

describe("calendar redesign", () => {
  function renderCalendar(props: Partial<React.ComponentProps<typeof CalendarView>>) {
    return mount(<CalendarView plans={[]} userId="u1" overrides={{}} maxHr={185} restingHr={60}
      onWorkoutExcludeChange={vi.fn()} {...props} />);
  }

  it("discloses historical recording coverage and keeps unmatched recordings visible without a plan", async () => {
    await renderCalendar({ actualWorkouts: [run("early", 8, 7, 4), run("later", 10, 7, 3)] });
    expect(container.textContent).toContain("Recordings shown from Sep 8, 2026");
    const statusesShown = Array.from(container.querySelectorAll("[data-calendar-status]")).map((node) => node.getAttribute("data-calendar-status"));
    expect(statusesShown).toEqual(["Additional activity", "Additional activity"]);
    expect(container.querySelector('[aria-label="Calendar key"]')?.textContent).toContain("Pending · today");
  });

  it("omits the coverage note while recordings are unavailable", async () => {
    await renderCalendar({ actualWorkouts: [run("early", 8, 7, 4)], recordings: "error" });
    expect(container.textContent).not.toContain("Recordings shown from");
    expect(container.textContent).toContain("could not be loaded");
  });

  it("labels each calendar day with its item count for screen readers", async () => {
    await renderCalendar({ actualWorkouts: [run("one", 10, 7, 4), run("two", 10, 18, 3)] });
    expect(container.querySelector('button[aria-label="View Thursday, September 10, 2026, 2 items"]')).not.toBeNull();
    expect(container.querySelector('[aria-current="date"]')?.textContent).toContain("11");
  });
});
