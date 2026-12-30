import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import { intervalLabel, reviewScope, runDistances, workoutTitle, annual, activityPeriods, category, distribution, inRange, reportingRange } from "../activityPresentation";
import Runs from "@/app/(app)/runs/page";
import Workouts from "@/app/(app)/workouts/page";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({
  rows: [] as HealthWorkout[],
  save: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  loading: false,
  failed: false,
  readFailed: false,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
  useSearchParams: () => new URLSearchParams(location.search),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { uid: "owner" } }) }));
vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    workouts: h.rows,
    plans: [],
    overrides: {},
    workoutsLoading: h.loading,
    workoutsResolution: h.readFailed ? "error" : "success",
    refreshOverrides: vi.fn(),
    overridesResolution: h.failed ? "error" : "success",
    maxHr: 185,
    restingHr: 59,
    refreshWorkouts: h.refresh,
  }),
}));
vi.mock("@/contexts/ShoeDataContext", () => ({
  useShoeData: () => ({
    shoes: [
      { id: "a", name: "Road" },
      { id: "b", name: "Retired", isRetired: true },
    ],
    assignments: { short: "a" },
  }),
}));
vi.mock("@/hooks/useEnrichTrainingLoads", () => ({ useEnrichTrainingLoads: vi.fn() }));
vi.mock("@/services/shoes", () => ({ saveManualAssignments: h.save }));
vi.mock("@/services/workoutOverrides", () => ({ excludeWorkout: vi.fn() }));
vi.mock("@/services/dismissedDuplicates", () => ({
  fetchDismissedDuplicates: async () => new Set(),
  dismissedPairKey: vi.fn(),
}));
vi.mock("@/services/routineRuns", () => ({ routineEnabled: () => false }));
vi.mock("@/components/runs/PilotRun", () => ({ usePilotRun: () => null }));
vi.mock("@/components/manualActivity/AddActivityButton", () => ({ AddActivityButton: () => null }));
vi.mock("@/components/ExcludedItemsModal", () => ({ ExcludedItemsModal: () => null }));
vi.mock("@/components/WorkoutDetailModal", () => ({
  WorkoutDetailModal: ({ workout, onClose }: { workout: HealthWorkout; onClose: () => void }) => (
    <button id="reader" onClick={onClose}>
      {workout.workoutId}
    </button>
  ),
}));
vi.mock("@/components/ExportModal", () => ({
  ExportModal: ({ data }: { data: HealthWorkout[] }) => (
    <output id="export">{data.map((w) => w.workoutId).join(",")}</output>
  ),
}));

function row(workoutId: string, fields: Partial<HealthWorkout> = {}): HealthWorkout {
  const startDate = new Date(2026, 2, 8, 9);
  return {
    workoutId,
    startDate,
    endDate: new Date(+startDate + 1800000),
    syncedAt: startDate,
    displayType: "Outdoor Run",
    activityType: "running",
    isRunLike: true,
    durationSeconds: 1800,
    distanceMiles: 3,
    sourceName: "Watch",
    ...fields,
  } as HealthWorkout;
}
function other(id: string, type = "traditionalStrengthTraining", minutes = 40) {
  return row(id, {
    isRunLike: false,
    displayType: "Workout",
    activityType: type,
    durationSeconds: minutes * 60,
    distanceMiles: 0,
  });
}
let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
const q = (selector: string) => container.querySelector<HTMLElement>(selector)!;
const ids = () =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-activity-return]"), (n) => n.dataset.activityReturn);
const points = () =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label^="Intervals."] button'));
function click(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text)!;
  act(() => button.click());
}
function change(selector: string, value: string) {
  const target = q(selector) as HTMLSelectElement;
  act(() => {
    target.value = value;
    target.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function show(kind = "runs") {
  history.replaceState(null, "", "/" + kind);
  await act(async () => root.render(kind === "runs" ? <Runs /> : <Workouts />));
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 12, 11));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  h.loading = h.failed = h.readFailed = false;
  h.rows = [
    row("long", { distanceMiles: 7, durationSeconds: 3360, prBadges: ["5K"], sourceName: "Second" }),
    row("short"),
    other("lift"),
  ];
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

it("keeps paired mileage and time, order and CSV membership while paging a sparse year", async () => {
  await show();
  expect(q('[data-part="summary"]').textContent).toContain("8:36 /mi");
  expect(q("#export").textContent).toBe("long,short");
  expect(points()).toHaveLength(12);
  expect(points().at(-1)?.getAttribute("aria-label")).toContain("2026-12-07");
  click("Full selection");
  expect(points().length).toBeGreaterThan(45);
  expect(points()[0].getAttribute("aria-label")).toContain("2025-12-29");
  click("Recent");
  act(() => q('[aria-label="Previous intervals"]').click());
  expect(points().at(-1)?.getAttribute("aria-label")).toContain("2026-09-14");
  expect(q("#export").textContent).toBe("long,short");
  expect(ids()).toEqual(["run:long", "run:short"]);
  expect(q('[data-part="summary"]').textContent).toContain("10.00 mi");
});
it("explores pace with keys and leaves empty weeks blank", async () => {
  await show();
  click("Pace");
  const last = points().at(-1)!;
  act(() => {
    last.focus();
    last.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  });
  expect(document.activeElement).toBe(points().at(-2));
  expect(points().at(-2)?.getAttribute("aria-label")).toContain("No activities");
  expect(h.push).not.toHaveBeenCalled();
});
it("combines source, distance and PR, then clears the active filters without a refresh", async () => {
  await show();
  change("label select", "Second");
  change('[aria-label="Distance"]', "7-9");
  click("PRs only");
  expect(ids()).toEqual(["run:long"]);
  click("Clear filters");
  expect(ids()).toHaveLength(2);
  expect(h.refresh).not.toHaveBeenCalled();
});
it("routes only an unassigned run to the existing assignment handler", async () => {
  await show();
  change('[aria-label="Shoe usage"]', "none");
  expect(ids()).toEqual(["run:long"]);
  act(() => q("div[data-shoe-dropdown] > button").click());
  expect(q("div[data-shoe-dropdown] > div").textContent).not.toContain("Retired");
  click("Road");
  expect(h.save).toHaveBeenCalledWith("owner", { long: "a" });
  expect(h.push).not.toHaveBeenCalled();
});
it("restores the selected month, chart, disclosures and canonical focus after navigation", async () => {
  await show();
  change('[aria-label="Month"]', "2");
  change('[aria-label="Secondary measurement"]', "Avg HR");
  act(() => q('input[value="Cadence"]').click());
  change('[aria-label="Mileage view"]', "monthly");
  click("Pace");
  act(() => {
    q('details[data-save="filters"] summary').click();
    q("[data-row]").click();
  });
  expect(h.push).toHaveBeenCalledWith("/runs/long");
  act(() => root.render(null));
  await act(async () => root.render(<Runs />));
  expect((q('[aria-label="Month"]') as HTMLSelectElement).value).toBe("2");
  expect((q('[aria-label="Pace view"]') as HTMLSelectElement).value).toBe("monthly");
  expect(q('details[data-save="filters"]').hasAttribute("open")).toBe(true);
  expect(document.activeElement?.getAttribute("data-activity-return")).toBe("run:long");
  expect((q('[aria-label="Secondary measurement"]') as HTMLSelectElement).value).toBe("Avg HR");
  expect((q('input[value="Cadence"]') as HTMLInputElement).checked).toBe(true);
});
it("uses local calendar days across DST, including today and a cross-year Monday", () => {
  const now = new Date(2026, 2, 9, 14);
  expect(reportingRange({ ...annual, mode: "30" }, 2026, null, null, [], now)).toEqual({
    start: "2026-02-08",
    end: "2026-03-09",
  });
  expect(reportingRange(annual, 2025, null, new Date(2025, 11, 29), []).end).toBe("2026-01-04");
  const period = { mode: "custom", start: "2026-03-08", end: "2026-03-08" };
  expect(inRange(row("night", { startDate: new Date(2026, 2, 8, 23, 59) }), period)).toBe(true);
  expect(inRange(row("next", { startDate: new Date(2026, 2, 9) }), period)).toBe(false);
});
it("anchors an older year to its December and carries the cumulative starting balance through a missing month", () => {
  const rows = [
    row("jan", { startDate: new Date(2024, 0, 1) }),
    row("feb", { startDate: new Date(2024, 1, 1), distanceMiles: 0, distanceMilesRecorded: false }),
    row("dec", { startDate: new Date(2024, 11, 2) }),
  ];
  const range = reportingRange(annual, 2024, null, null, rows);
  expect(activityPeriods(rows, "monthly", true, range)[1].miles).toBeNull();
  const points = activityPeriods(rows, "cumulative", true, range);
  expect(points.at(-1)).toMatchObject({ day: "2024-12-01", miles: 6, incomplete: true });
  expect(activityPeriods(rows, "weekly", true, range).at(-1)?.day).toBe("2024-12-30");
});
it("keeps four equal strength identities independently addressable in list, calendar and modal", async () => {
  h.rows = [...Array.from({ length: 4 }, (_, i) => other("weights-" + i)), row("run"), other("other", "other")];
  await show("workouts");
  change('[aria-label="Category"]', "type:Strength Training");
  expect(ids()).toHaveLength(4);
  change('[aria-label="Month"]', "3");
  click("Calendar");
  expect(q('button[aria-label^="2026-03-08"]').getAttribute("aria-label")).toContain("4 workouts");
  click("List");
  for (let i = 0; i < 4; i++) {
    act(() => q(`[data-activity-return="workout:weights-${i}"]`).click());
    expect(q("#reader").textContent).toBe("weights-" + i);
    act(() => q("#reader").click());
  }
  expect(q("#export").textContent).toBe("weights-0,weights-1,weights-2,weights-3");
});
it("reconciles category time and workout frequency without including a run", async () => {
  h.rows = [other("lift"), other("pilates", "pilates", 30), other("ride", "cycling", 50), row("run")];
  await show("workouts");
  const summary = q('[data-part="summary"]').textContent;
  expect(summary).toContain("2:00:00");
  expect(summary).toContain("40:00");
  expect(distribution(h.rows.slice(0, 3)).map((x) => x.seconds)).toEqual([3000, 2400, 1800]);
  click("Frequency");
  click("Full selection");
  expect(points().some((p) => p.getAttribute("aria-label")?.includes("3 workouts"))).toBe(true);
  expect(category(other("unknown", "other"))).toBe("Workout");
});
it("distinguishes absent load and measured Training Web zero, with no numerical provider control", async () => {
  h.rows = [row("zero", { trainingLoadV2: 0, trainingLoadMethod: "avg-hr-fallback" }), row("absent")];
  await show();
  change('[aria-label="Secondary measurement"]', "TW load");
  expect(container.textContent).toContain("TW 0");
  expect(container.textContent).toContain("TW load —");
  expect(container.textContent).not.toContain("Exercise Load");
});
it("keeps an unavailable overrides state distinct from an empty selection", async () => {
  h.failed = true;
  await show();
  expect(ids()).toEqual([]);
  expect(q('[data-part="summary"]')).toBeNull();
  h.failed = false;
  h.rows = [];
  await show();
  expect(container.textContent).toContain("No runs synced");
});

it("keeps a run with unknown mileage reachable without turning it into a measured zero", async () => {
  h.rows = [row("missing", { distanceMiles: 0, distanceMilesRecorded: false })];
  await show();
  change('[aria-label="Month"]', "2");
  click("Calendar");
  expect(q('button[aria-label="2026-03-08 · Distance unavailable"]').hasAttribute("disabled")).toBe(false);
  expect(q('[data-part="summary"]').textContent).not.toContain("0.00 mi");
});
it("does not surface stale calculated or optional fields from a revisioned record", async () => {
  h.rows = [
    row("revision", {
      publicationRevision: 1,
      trainingLoadV2: 50,
      trainingLoadMethod: "streamed",
      cadenceSPM: 175,
    }),
  ];
  await show();
  change('[aria-label="Secondary measurement"]', "TW load");
  expect(q("[data-row]").textContent).toContain("TW load —");
  change('[aria-label="Secondary measurement"]', "Cadence");
  expect(q("[data-row]").textContent).toContain("Cadence —");
});
it("shows a loading state before an empty history", async () => {
  h.loading = true;
  await show();
  expect(q('[data-part="summary"]')).toBeNull();
  h.loading = false;
  await show();
  expect(ids()).toHaveLength(2);
});

it.each(["runs", "workouts"])("shows elapsed dates in %s, including clipped weeks and the period list", async (kind) => {
  await show(kind);
  expect(q("[data-window]").textContent).toBe("Sep 21 – Dec 12, 2026");
  expect(q("[data-readout]").textContent).toContain("Dec 7 – Dec 12, 2026 · Partial week and day");
  click("Full selection");
  expect(points()).toHaveLength(50);
  expect(q("[data-window]").textContent).toBe("Jan 1 – Dec 12, 2026");
  expect(points()[0].getAttribute("aria-label")).toContain("Jan 1 – Jan 4, 2026");
  expect(q('[aria-label="Recorded periods"] li').textContent).toContain("Jan 1 – Jan 4, 2026");
  act(() => {
    points()[0].focus();
    points()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  });
  expect(document.activeElement).toBe(points().at(-1));
  expect(q("[data-readout]").textContent).toContain("Dec 7 – Dec 12, 2026");
});

it.each([
  ["2025-12-29", "2026-01-04", "Dec 29, 2025 – Jan 4, 2026"],
  ["2024-02-29", "2024-02-29", "Feb 29, 2024"],
  ["2026-03-02", "2026-03-08", "Mar 2 – Mar 8, 2026"],
  ["2026-10-26", "2026-11-01", "Oct 26 – Nov 1, 2026"],
  ["2026-12-09", "2026-12-11", "Dec 9 – Dec 11, 2026"],
])("clips the custom interval starting %s to local days", (start, end, label) => {
  const range = reportingRange({ mode: "custom", start, end }, 2026, null, null, []);
  const points = activityPeriods([row("one", { startDate: new Date(end + "T23:59:00") })], "weekly", true, range);
  expect(points).toHaveLength(1);
  expect(points[0]).toMatchObject({ label, count: 1, current: false, future: false });
  expect(intervalLabel(start, end)).toBe(label);
});

it("keeps future records without adding future days to elapsed time", async () => {
  const range = { start: "2026-12-13", end: "2026-12-20" };
  const tomorrow = row("tomorrow", { startDate: new Date(2026, 11, 13) });
  expect(activityPeriods([], "weekly", true, range)).toEqual([]);
  expect(activityPeriods([tomorrow], "weekly", true, range)[0]).toMatchObject({
    future: true, current: false, count: 1, start: "2026-12-13",
  });
  h.rows = [tomorrow, row("later", { startDate: new Date(2026, 11, 18) })];
  await show();
  expect(q("[data-window]").textContent).toContain("Dec 12, 2026 · Includes future records");
  expect(q("[data-readout]").textContent).toContain("Future");
  expect(q("#export").textContent).toContain("later");
  change('[aria-label="Mileage view"]', "cumulative");
  expect(q("[data-readout]").textContent).toContain("Cumulative · 6.0 mi");
  expect(q("[data-readout]").textContent).toContain("Monthly pace");
});

it("divides by recorded distance observations while preserving weighted pace and all time", async () => {
  const missing = row("unknown", { distanceMiles: 0, distanceMeters: null, distanceMilesRecorded: false, durationSeconds: 1500 });
  expect(runDistances(h.rows.slice(0, 2)).average).toBe(5);
  h.rows.push(missing);
  await show();
  const summary = q('[data-part="summary"]').textContent;
  for (const fact of ["5.00 mi", "10.00 mi", "8:36 /mi", "1:51:00", "Distance available for 2 of 3 runs",
    "Pace available for 2 of 3 runs", "Heart rate recorded for 0 of 3 runs"]) expect(summary).toContain(fact);
  expect(ids()).toHaveLength(3);
  expect(runDistances([missing])).toEqual({ measured: 0, totalMiles: 0, average: null });
  const zero = { ...missing, distanceMilesRecorded: true };
  expect(runDistances([missing, zero, row("3")])).toEqual({ measured: 2, totalMiles: 3, average: 1.5 });
  h.rows = [missing];
  await show();
  const empty = q('[data-part="summary"]').textContent;
  expect(empty).toContain("25:00");
  expect(empty).toContain("Avg distance · —");
  expect(empty).not.toContain("0.00 mi");
});

it("separates provisional totals, one visible recording, unrelated and unresolved pairs", async () => {
  h.rows = [row("one", { sourceName: "OTF" }), row("two")];
  await show();
  const summary = () => q('[data-part="review"] summary').textContent;
  expect(summary()).toContain("Provisional totals");
  change("label select", "Watch");
  expect(summary()).toContain("One recording shown");
  expect(summary()).not.toContain("Provisional");
  click("PRs only");
  expect(ids()).toEqual([]);
  expect(summary()).toContain("elsewhere in your history");
  expect(summary()).not.toContain("Provisional");
  expect(reviewScope([["one", "excluded"], ["one", "one"], ["", "two"]], h.rows, h.rows).uncertain).toBe(3);
  expect(reviewScope([["one", "two", "third"]], [...h.rows, row("third")], h.rows).here).toBe(1);
});

it("keeps distinct workout titles, positive calories, category expansion and columns after closing details", async () => {
  h.rows = [other("a"), other("b", "cycling"), other("c", "pilates"), other("d", "yoga"),
    other("e", "other"), { ...other("f", "walking"), displayType: "Walking" }, other("g", "high_intensity_interval_training")];
  h.rows[0].calories = 183;
  h.rows[1].calories = 0;
  await show("workouts");
  expect(q('[data-part="summary"]').textContent).toContain("Calories recorded for 1 of 7 workouts");
  expect(q('[data-part="summary"]').textContent).toContain("183 kcal");
  const more = q('[data-save="types-2"]');
  expect(more.textContent).toContain("5 more activity types");
  act(() => q('[data-save="types-2"] summary').click());
  expect(more.hasAttribute("open")).toBe(true);
  expect(more.textContent).toContain("Yoga");
  expect(q('[data-activity-return="workout:a"]').textContent).toContain("Strength Training");
  expect(q('[data-activity-return="workout:e"]').textContent).toBe("Workout");
  change('[aria-label="Secondary measurement"]', "Avg HR");
  act(() => q('input[value="Recorded type"]').click());
  expect(q("[data-row]").textContent).toContain("traditionalStrengthTraining");
  act(() => q("[data-activity-return]").click());
  act(() => q("#reader").click());
  expect(q('[data-save="columns"] summary').textContent).toContain("Calories · Avg HR · TW load · Recorded type");
  expect((q('[aria-label="Secondary measurement"]') as HTMLSelectElement).value).toBe("Avg HR");
  click("Reset columns");
  expect(q('[data-save="columns"] summary').textContent).not.toContain("Recorded type");
  expect(workoutTitle({ ...other("corrected"), displayType: "Cycling", activityType: "Cycling" })).toBe("Cycling");
});

it.each(["runs", "workouts"])("does not describe a failed initial %s read as zero activities", async (kind) => {
  h.rows = [];
  h.readFailed = true;
  await show(kind);
  expect(q('[role="alert"]').textContent).toContain("Activity history could not be loaded");
  expect(q('[data-part="summary"]')).toBeNull();
  await act(async () => q('[role="alert"] button').click());
  expect(h.refresh).toHaveBeenCalledTimes(1);
  h.readFailed = false;
  await show(kind);
  expect(q('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain(kind === "runs" ? "No runs synced" : "No workouts recorded yet");
});

it("plots faster paired observations higher and leaves non-paired weeks without a pace mark", async () => {
  h.rows = [
    row("fast", { startDate: new Date(2026, 11, 9), durationSeconds: 1440 }),
    row("slow", { startDate: new Date(2026, 10, 30), durationSeconds: 1800 }),
    row("gap", { startDate: new Date(2026, 10, 23), distanceMiles: 0, distanceMeters: null }),
  ];
  await show();
  click("Pace");
  const [gap, slow, fast] = points().slice(-3);
  expect(gap.querySelector("i")).toBeNull();
  expect(gap.getAttribute("aria-label")).toContain("Pace unavailable");
  const height = (p: HTMLElement) => parseFloat(p.querySelector("i")!.style.bottom);
  expect(height(fast)).toBeGreaterThan(height(slow));
  expect(fast.getAttribute("aria-label")).toContain("8:00 /mi");
});
