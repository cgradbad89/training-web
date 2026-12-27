import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type HealthWorkout } from "@/types/healthWorkout";
import { type WorkoutOverride } from "@/types/workoutOverride";
import { type RunningPlan, type Plan } from "@/types/plan";
import { type Race } from "@/types/race";
import { rememberActivityReportReturn } from "@/utils/reporting/activityReportReturn";
import type { CalendarReturnScope } from "@/utils/reporting/trainingCalendar";

// React 19 requires this flag for act() to flush effects/microtasks in tests.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Regression coverage for the Plans-page ↔ Dashboard data-source desync
 * (PRD.md — /plans wired to shared AppDataContext): /plans used to fetch its
 * own copy of plans and workouts (fetchPlans + an unbounded fetchHealthWorkouts)
 * instead of the AppDataContext every other page reads, so exclusions, field
 * overrides, and post-edit freshness diverged from /dashboard. The fix routes
 * the page through useAppData()'s `plans` / `workouts` / `overrides` +
 * `refreshPlans` (the same mechanism dashboard/page.tsx and plan-insights/page.tsx
 * already use).
 *
 * `RunningPlanDetail` is stubbed so these tests assert on the PROPS the page
 * hands it (activities already override-filtered, Done wired to direct shared
 * publication) rather than re-testing its own internals.
 */

// ── Shared, hoisted handles the mocks read/write ──────────────────────────────
const h = vi.hoisted(() => ({
  // Stable object reference — a fresh literal per useAuth() call (as real
  // useAuth's destructured `user` is NOT, since it's React state that's only
  // reassigned on real auth changes) would retrigger every `[user]`-keyed
  // effect on every render, looping forever against this test's fake user.
  authUser: { uid: "u1" },
  refreshPlans: vi.fn(),
  patchPlan: vi.fn(),
  patchOverrides: vi.fn(),
  calendarViewProps: [] as unknown[],
  goalInputs: [] as HealthWorkout[][],
  useAppDataReturn: {
    plans: [] as Plan[],
    plansLoading: false,
    plansResolution: "success" as "loading" | "success" | "error",
    workouts: [] as HealthWorkout[],
    workoutsLoading: false,
    overrides: {} as Record<string, WorkoutOverride>,
    maxHr: 185,
    restingHr: 60,
    races: [] as Race[],
    racesLoading: false,
  },
  createPlan: vi.fn(),
  updatePlan: vi.fn(),
  deletePlan: vi.fn(),
  setActivePlan: vi.fn(),
  fetchRaces: vi.fn(),
  buildSeptTravelMigration: vi.fn(),
  seedSeptHMPlan: vi.fn(),
  runningPlanDetailProps: [] as unknown[],
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: h.authUser, loading: false }),
}));

vi.mock("@/contexts/AppDataContext", () => ({
  useAppData: () => ({
    plans: h.useAppDataReturn.plans,
    plansLoading: h.useAppDataReturn.plansLoading,
    plansResolution: h.useAppDataReturn.plansResolution,
    workouts: h.useAppDataReturn.workouts,
    workoutsLoading: h.useAppDataReturn.workoutsLoading,
    overrides: h.useAppDataReturn.overrides,
    maxHr: h.useAppDataReturn.maxHr,
    restingHr: h.useAppDataReturn.restingHr,
    races: h.useAppDataReturn.races,
    racesLoading: h.useAppDataReturn.racesLoading,
    refreshPlans: h.refreshPlans,
    patchPlan: h.patchPlan,
    patchOverrides: h.patchOverrides,
  }),
}));

vi.mock("@/services/plans", () => ({
  createPlan: h.createPlan,
  updatePlan: h.updatePlan,
  deletePlan: h.deletePlan,
  setActivePlan: h.setActivePlan,
}));

vi.mock("@/services/races", () => ({
  fetchRaces: h.fetchRaces,
}));

vi.mock("@/lib/seedData", () => ({
  DEFAULT_HALF_MARATHON_PLAN: {},
  seedSeptHMPlan: h.seedSeptHMPlan,
  buildSeptTravelMigration: h.buildSeptTravelMigration,
}));

vi.mock("@/hooks/useGoals", () => ({
  useGoals: () => ({ goals: [], loading: false, refresh: vi.fn() }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/components/CrossTrainingPlanDetail", () => ({
  CrossTrainingPlanDetail: () => null,
}));

vi.mock("@/components/PlanExportModal", () => ({
  PlanExportModal: () => null,
}));

vi.mock("@/components/CalendarView", () => ({
  CalendarView: (props: unknown) => {
    h.calendarViewProps.push(props);
    return null;
  },
}));

vi.mock("@/components/GoalsTab", () => ({
  GoalsTab: ({ runs }: { runs: HealthWorkout[] }) => { h.goalInputs.push(runs); return null; },
}));

vi.mock("@/components/ConfirmDialog", () => ({
  ConfirmDialog: (props: {
    isOpen: boolean;
    title: string;
    confirmLabel: string;
    onConfirm: () => void;
    onCancel: () => void;
  }) =>
    props.isOpen ? (
      <div role="dialog" aria-label={props.title}>
        <button onClick={props.onCancel}>Cancel</button>
        <button onClick={props.onConfirm}>{props.confirmLabel}</button>
      </div>
    ) : null,
}));

// Stub RunningPlanDetail and capture the props the page hands it.
vi.mock("@/components/RunningPlanDetail", () => ({
  RunningPlanDetail: (props: {
    plan: RunningPlan;
    activities: HealthWorkout[];
    onUpdate: (plan: RunningPlan) => Promise<void>;
    onEditSessionChange?: (
      planId: string,
      isEditing: boolean,
      isDirty: boolean,
      discard: () => void
    ) => void;
  }) => {
    h.runningPlanDetailProps.push(props);
    return (
      <div data-testid="running-plan-detail">
        <span data-testid="plan-name">{props.plan.name}</span>
        <span data-testid="activities-count">{props.activities.length}</span>
      </div>
    );
  },
}));

function buildWorkout(overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: "w1",
    name: "Run",
    activityType: "running",
    displayType: "Run",
    startDate: new Date("2026-08-17T09:00:00"),
    endDate: new Date("2026-08-17T10:00:00"),
    durationSeconds: 3600,
    sourceName: "Apple Watch",
    isRunLike: true,
    hasRoute: false,
    hasHRStream: false,
    syncedAt: new Date("2026-08-17T10:05:00"),
    calories: 400,
    avgHeartRate: 150,
    distanceMiles: 6,
    distanceMeters: 9656,
    avgPaceSecPerMile: 600,
    avgSpeedMPS: 2.68,
    hrDriftPct: null,
    cadenceSPM: null,
    efficiencyRaw: null,
    efficiencyScore: null,
    elevationGainM: null,
    trainingLoadV2: 80,
    trainingLoadMethod: "stream",
    ...overrides,
  } as HealthWorkout;
}

function buildOverride(workoutId: string, isExcluded: boolean): WorkoutOverride {
  return {
    workoutId,
    userId: "u1",
    isExcluded,
    excludedAt: isExcluded ? new Date().toISOString() : null,
    excludedReason: null,
    distanceMilesOverride: null,
    durationSecondsOverride: null,
    runTypeOverride: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Representative running plan used by page-mount and explicit-action tests. */
function buildSeptPlan(overrides: Partial<RunningPlan> = {}): RunningPlan {
  return {
    id: "sept1",
    name: "Sept 2026 Half Marathon Sub 9:30",
    planType: "running",
    startDate: "2026-09-07",
    status: "active",
    isActive: true,
    weeks: [{ weekNumber: 1, entries: [] }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

// Imported after the mocks are registered.
import PlansPage from "../page";
import { PlanDraftProvider } from "@/contexts/PlanDraftContext";
import { usePlanDraftEdit } from "@/hooks/usePlanDraftEdit";

let container: HTMLDivElement;
let root: Root;

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<PlansPage />);
  });
  await flush();
  await flush();
  await flush();
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text
  );
}

beforeEach(() => {
  window.history.replaceState(null, "", "/plans");
  h.goalInputs.length = 0;
  h.refreshPlans.mockClear();
  h.patchPlan.mockClear();
  h.patchOverrides.mockClear();
  h.calendarViewProps.length = 0;
  h.createPlan.mockReset().mockResolvedValue(buildSeptPlan());
  h.updatePlan.mockReset().mockImplementation(async (_uid, plan) => plan);
  h.deletePlan.mockReset().mockResolvedValue(undefined);
  h.setActivePlan.mockReset().mockResolvedValue(undefined);
  h.fetchRaces.mockReset().mockResolvedValue([]);
  h.seedSeptHMPlan.mockReset().mockResolvedValue({ plan: buildSeptPlan() });
  h.buildSeptTravelMigration.mockReset().mockReturnValue(null);
  h.runningPlanDetailProps.length = 0;
  h.useAppDataReturn.plans = [buildSeptPlan()];
  h.useAppDataReturn.plansLoading = false;
  h.useAppDataReturn.plansResolution = "success";
  h.useAppDataReturn.workouts = [];
  h.useAppDataReturn.workoutsLoading = false;
  h.useAppDataReturn.overrides = {};
  h.useAppDataReturn.maxHr = 185;
  h.useAppDataReturn.restingHr = 60;
  h.useAppDataReturn.races = [];
  h.useAppDataReturn.racesLoading = false;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

describe("PlansPage — shared AppDataContext wiring", () => {
  it("excludes a workout via the shared overrides map so it never reaches RunningPlanDetail's activities", async () => {
    const included = buildWorkout({ workoutId: "w-included" });
    const excluded = buildWorkout({ workoutId: "w-excluded" });
    h.useAppDataReturn.workouts = [included, excluded];
    h.useAppDataReturn.overrides = { "w-excluded": buildOverride("w-excluded", true) };

    await mount();

    expect(container.querySelector('[data-testid="activities-count"]')?.textContent).toBe(
      "1"
    );
    const lastProps = h.runningPlanDetailProps.at(-1) as {
      activities: HealthWorkout[];
    };
    expect(lastProps.activities.map((a) => a.workoutId)).toEqual(["w-included"]);
  });

  it("renders the plan list and detail view after the dead-code removal (Phase 3)", async () => {
    await mount();

    // Tab toggle still renders.
    expect(container.textContent).toContain("Plans");
    expect(container.textContent).toContain("Calendar");
    expect(container.textContent).toContain("Goals");

    // Sidebar shows the seeded plan, and the (stubbed) detail view mounted
    // with the right plan — proves currentWeek/weekEntries/weekStats/
    // weekDateRange/matchMap/statusForRunEntry removal didn't break render.
    expect(container.textContent).toContain("Sept 2026 Half Marathon Sub 9:30");
    expect(
      container.querySelector('[data-testid="plan-name"]')?.textContent
    ).toBe("Sept 2026 Half Marathon Sub 9:30");
  });

  it("renders plans while shared workouts and races are still loading", async () => {
    h.useAppDataReturn.workoutsLoading = true;
    h.useAppDataReturn.racesLoading = true;

    await mount();

    expect(container.textContent).toContain("Plans & Goals");
    expect(container.textContent).toContain("Sept 2026 Half Marathon Sub 9:30");
    expect(container.querySelector('[data-testid="running-plan-detail"]')).toBeTruthy();
    expect(h.fetchRaces).not.toHaveBeenCalled();
  });

  it("keeps the selected plan mounted during a background plans refresh", async () => {
    await mount();
    expect(container.querySelector('[data-testid="running-plan-detail"]')).toBeTruthy();

    h.useAppDataReturn.plansLoading = true;
    h.useAppDataReturn.plansResolution = "loading";
    await act(async () => {
      root.render(<PlansPage />);
    });
    await flush();

    expect(container.querySelector('[data-testid="running-plan-detail"]')).toBeTruthy();
    expect(container.textContent).toContain("Sept 2026 Half Marathon Sub 9:30");
  });

  it("publishes a Done save directly without refreshing or unmounting plans", async () => {
    await mount();
    const props = h.runningPlanDetailProps.at(-1) as {
      plan: RunningPlan;
      onUpdate: (plan: RunningPlan) => Promise<void>;
    };
    const changed = { ...props.plan, name: "Updated Plan" };
    const saved = { ...changed, updatedAt: "2026-09-04T12:00:00.000Z" };
    h.updatePlan.mockResolvedValueOnce(saved);

    await act(async () => {
      await props.onUpdate(changed);
    });

    expect(h.updatePlan).toHaveBeenCalledWith("u1", changed, props.plan);
    expect(h.patchPlan).toHaveBeenCalledWith(saved, props.plan);
    expect(h.refreshPlans).not.toHaveBeenCalled();
  });

  it("refuses overlapping direct transport calls on the same plan until settlement", async () => {
    await mount();
    const { plan, onUpdate } = h.runningPlanDetailProps.at(-1) as {
      plan: RunningPlan;
      onUpdate: (next: RunningPlan) => Promise<void>;
    };
    let finish!: () => void;
    h.updatePlan.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(plan); }));
    const first = onUpdate(plan);
    await expect(onUpdate(plan)).rejects.toThrow("still pending");
    expect(h.updatePlan).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await onUpdate(plan);
    expect(h.updatePlan).toHaveBeenCalledTimes(2);
  });

  it.each(["success", "rejection", "discard", "new session"])(
    "does not publish a superseded Done receipt through the page (%s)", async scenario => {
      // Exercise the actual draft hook and the page's real onUpdate together.
      let editor!: ReturnType<typeof usePlanDraftEdit<RunningPlan>>;
      function Probe({ plan }: { plan: RunningPlan }) {
        const state = usePlanDraftEdit({ plan, onSave: next => {
          const props = h.runningPlanDetailProps.at(-1) as { onUpdate: (p: RunningPlan) => Promise<void> };
          return props.onUpdate(next);
        } });
        React.useLayoutEffect(() => { editor = state; });
        return null;
      }
      const show = async (plan: RunningPlan, session: string) => {
        h.useAppDataReturn.plans = [plan];
        await act(async () => root.render(
          <PlanDraftProvider key={session} plans={h.useAppDataReturn.plans} resolved>
            <PlansPage />
            <Probe plan={plan} />
          </PlanDraftProvider>
        ));
        await flush();
      };
      const edit = (name: string) => {
        act(() => editor.beginEdit());
        act(() => editor.updateDraft(plan => ({ ...plan, name })));
      };
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      const first = buildSeptPlan();
      await show(first, "u1:1");
      let settle!: () => void;
      h.updatePlan.mockImplementationOnce((_uid, plan) => new Promise((resolve, reject) => {
        settle = () => scenario === "rejection" ? reject(new Error("Rejected")) : resolve(plan);
      }));
      edit("Old edit");
      let pending!: Promise<unknown>;
      act(() => { pending = editor.saveAndFinish(); });
      expect(h.updatePlan).toHaveBeenCalledTimes(1);
      const fresh = scenario === "new session" ? first : { ...first, updatedAt: "2026-12-12" };
      await show(fresh, scenario === "new session" ? "u1:2" : "u1:1");
      edit("Replacement edit");
      if (scenario !== "new session") {
        expect(await editor.saveAndFinish()).toBe(false);
        expect(h.updatePlan).toHaveBeenCalledTimes(1);
      }
      if (scenario === "discard") act(() => editor.discardDraft());
      await act(async () => { settle(); expect(await pending).toBe(false); });
      expect(h.patchPlan).not.toHaveBeenCalled();
      expect(h.refreshPlans).not.toHaveBeenCalled();
      if (scenario === "discard") {
        expect(editor.isEditMode).toBe(false);
        expect(editor.editablePlan).toEqual(fresh);
        return;
      }
      expect(editor.saveError).toBeNull();
      await act(async () => { expect(await editor.saveAndFinish()).toBe("saved"); });
      expect(h.updatePlan).toHaveBeenCalledTimes(2);
      expect(h.patchPlan).toHaveBeenCalledExactlyOnceWith({ ...fresh, name: "Replacement edit" }, fresh);
    }
  );

  it("does not switch tabs or discard while saving and still guards the draft after failure", async () => {
    await mount();
    const session = (h.runningPlanDetailProps.at(-1) as {
      onEditSessionChange: (id: string, editing: boolean, dirty: boolean, discard: () => void, saving: boolean) => void;
    }).onEditSessionChange;
    const discard = vi.fn();
    act(() => session("sept1", true, true, discard, true));
    expect(buttonWithText("Calendar")?.disabled).toBe(true);
    act(() => buttonWithText("Calendar")?.click());
    expect(container.querySelector("dialog")).toBeNull();
    expect(buttonWithText("Plans")?.getAttribute("aria-pressed")).toBe("true");
    act(() => session("sept1", true, true, discard, false));
    act(() => buttonWithText("Calendar")?.click());
    const modal = container.querySelector("dialog")!;
    expect(modal.getAttribute("aria-label")).toBe("Discard plan changes?");
    act(() => modal.querySelector("button")!.click());
    expect(discard).not.toHaveBeenCalled();
    expect(buttonWithText("Plans")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("requires confirmation and discards the draft before changing tabs", async () => {
    await mount();
    const props = h.runningPlanDetailProps.at(-1) as {
      onEditSessionChange: (
        planId: string,
        isEditing: boolean,
        isDirty: boolean,
        discard: () => void
      ) => void;
    };
    const discard = vi.fn();
    act(() => props.onEditSessionChange("sept1", true, true, discard));

    await act(async () => {
      buttonWithText("Calendar")?.click();
    });

    expect(container.querySelector("dialog")?.getAttribute("aria-label"))
      .toBe("Discard plan changes?");
    expect(container.querySelector('[data-testid="running-plan-detail"]')).toBeTruthy();
    expect(discard).not.toHaveBeenCalled();

    await act(async () => {
      buttonWithText("Discard & Continue")?.click();
    });
    await flush();

    expect(discard).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="running-plan-detail"]')).toBeNull();
  });

  it.each([
    "Sept 2026 Owner Plan",
    "Half Marathon Sept 2026 Sub 9:45",
    "Sub 9:45 Base Block",
  ])("mounting an existing plan named %s performs no plan write", async (name) => {
    h.useAppDataReturn.plans = [buildSeptPlan({ name })];

    await mount();

    expect(h.createPlan).not.toHaveBeenCalled();
    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(h.deletePlan).not.toHaveBeenCalled();
    expect(h.setActivePlan).not.toHaveBeenCalled();
    expect(h.seedSeptHMPlan).not.toHaveBeenCalled();
    expect(h.buildSeptTravelMigration).not.toHaveBeenCalled();
    expect(h.refreshPlans).not.toHaveBeenCalled();
  });

  it("groups both plan types by status and opens even the initial selection without writing", async () => {
    const running = buildSeptPlan({ id: "run", name: "Base", status: "active" });
    const strength = { ...running, id: "lift", planType: "workout" as const, weeks: [], name: "Strength" };
    h.useAppDataReturn.plans = [
      { ...running, id: "old", name: "Past", status: "completed" },
      running, { ...strength, id: "next", name: "Next", status: "draft" }, strength,
    ];
    await mount();
    const groups = [...container.querySelectorAll('section[aria-labelledby^="plans-"]')];
    expect(groups.map(group => group.getAttribute("aria-labelledby"))).toEqual(["plans-active", "plans-draft", "plans-completed"]);
    expect(groups.map(group => [...group.querySelectorAll("button")].map(button => button.textContent?.split("week")[0].trim()))).toEqual([
      [expect.stringContaining("Base"), expect.stringContaining("Strength")], [expect.stringContaining("Next")], [expect.stringContaining("Past")],
    ]);
    const active = groups[0].querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    await act(async () => active.click());
    expect(document.activeElement).toBe(container.querySelector("#selected-plan"));
    await act(async () => groups[1].querySelector("button")!.click());
    expect(groups[1].querySelector('button[aria-pressed="true"]')?.textContent).toContain("Next");
    expect(document.activeElement).toBe(container.querySelector("#selected-plan"));
    await act(async () => groups[2].querySelector("button")!.click());
    expect(container.querySelector('[data-testid="plan-name"]')?.textContent).toBe("Past");
    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(h.setActivePlan).not.toHaveBeenCalled();
  });

  it("mounting with zero plans leaves the account empty and performs no seed write", async () => {
    h.useAppDataReturn.plans = [];

    await mount();

    expect(container.textContent).toContain("No running plans");
    expect(container.textContent).toContain("Create a plan");
    expect(h.createPlan).not.toHaveBeenCalled();
    expect(h.seedSeptHMPlan).not.toHaveBeenCalled();
    expect(h.refreshPlans).not.toHaveBeenCalled();
  });

  it("later shared-plan refresh results do not trigger removed migration behavior", async () => {
    await mount();
    h.useAppDataReturn.plans = [
      buildSeptPlan({ id: "old-shape", name: "Sept 2026 Sub 9:45" }),
    ];

    await act(async () => {
      root.render(<PlansPage />);
    });
    await flush();

    expect(h.createPlan).not.toHaveBeenCalled();
    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(h.deletePlan).not.toHaveBeenCalled();
    expect(h.seedSeptHMPlan).not.toHaveBeenCalled();
    expect(h.buildSeptTravelMigration).not.toHaveBeenCalled();
  });

  it("does not seed, migrate, or present empty plans after a failed plans read", async () => {
    h.useAppDataReturn.plans = [];
    h.useAppDataReturn.plansResolution = "error";

    await mount();

    expect(container.textContent).toContain("Plans could not be loaded");
    expect(h.createPlan).not.toHaveBeenCalled();
    expect(h.seedSeptHMPlan).not.toHaveBeenCalled();
    expect(h.updatePlan).not.toHaveBeenCalled();
  });
});

// ─── Plan.startDate Monday normalization (both plan types) ───────────────────
//
// RunningPlan.startDate has long been Monday-normalized by contract; new
// WorkoutPlans were snapped as of the prior session. This session closes the
// gap: new RunningPlans now snap too, so BOTH plan types share the same
// creation-time contract (a non-Monday start previously desynced the
// calendar from the week tiles). Both paths snap to the Monday of the week
// containing the chosen date via the existing `snapToMonday` helper in
// planDateEdit.ts — the same one the copy/slide paths already use.
// Existing plan documents of EITHER type are deliberately NOT migrated.

/** Drive the create flow: + → plan-type → set dates → Create. */
async function createPlanViaUI(
  type: "Running Plan" | "Workout Plan",
  startDate: string,
  endDate: string,
  name = "New Plan"
) {
  const findBtn = (text: string) =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(text)
    );

  // The "+" new-plan trigger (icon-only, identified by its title) opens the
  // plan-type picker.
  const plusBtn = container.querySelector<HTMLButtonElement>(
    'button[title="New plan"]'
  );
  expect(plusBtn).toBeTruthy();
  await act(async () => {
    plusBtn!.click();
  });

  await act(async () => {
    findBtn(type)!.click();
  });

  const setInput = (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const textInputs = Array.from(
    container.querySelectorAll<HTMLInputElement>('input[type="text"]')
  );
  const dateInputs = Array.from(
    container.querySelectorAll<HTMLInputElement>('input[type="date"]')
  );
  await act(async () => {
    setInput(textInputs[0], name);
  });
  await act(async () => {
    setInput(dateInputs[0], startDate);
  });
  await act(async () => {
    setInput(dateInputs[1], endDate);
  });

  await act(async () => {
    findBtn("Create")!.click();
  });
  await flush();
}

describe("PlansPage — new plan startDate is Monday-normalized (both plan types)", () => {
  it("snaps a Wednesday start back to that week's Monday", async () => {
    await mount();
    // Wed 2026-01-21 → Mon 2026-01-19.
    await createPlanViaUI("Workout Plan", "2026-01-21", "2026-03-15");

    expect(h.createPlan).toHaveBeenCalledTimes(1);
    const [, payload] = h.createPlan.mock.calls[0];
    expect(payload.planType).toBe("workout");
    expect(payload.startDate).toBe("2026-01-19");
  });

  it("snaps a Sunday start back to the Monday ON OR BEFORE it, not forward", async () => {
    await mount();
    // Sun 2026-01-25 belongs to the week starting Mon 2026-01-19.
    await createPlanViaUI("Workout Plan", "2026-01-25", "2026-03-15");

    const [, payload] = h.createPlan.mock.calls[0];
    expect(payload.startDate).toBe("2026-01-19");
  });

  it("is a no-op when the chosen start date is already a Monday", async () => {
    await mount();
    await createPlanViaUI("Workout Plan", "2026-01-19", "2026-03-15");

    const [, payload] = h.createPlan.mock.calls[0];
    expect(payload.startDate).toBe("2026-01-19");
  });

  it("re-derives the week count from the snapped start so the chosen end stays covered", async () => {
    await mount();
    // Wed 2026-01-21 → Tue 2026-02-03 is 2 weeks from the raw input, but only
    // covers through Sun 2026-02-01 once the start snaps back to Mon 01-19.
    await createPlanViaUI("Workout Plan", "2026-01-21", "2026-02-03");

    const [, payload] = h.createPlan.mock.calls[0];
    expect(payload.startDate).toBe("2026-01-19");
    // Mon 01-19 + 3*7 - 1 = Sun 02-08, which covers the chosen Feb 3 end.
    expect(payload.weeks).toHaveLength(3);
  });

  it("snaps a new RunningPlan's Wednesday start back to that week's Monday", async () => {
    await mount();
    // Wed 2026-01-21 → Mon 2026-01-19 — RunningPlan.startDate is
    // Monday-normalized by the same contract WorkoutPlan.startDate now is.
    await createPlanViaUI("Running Plan", "2026-01-21", "2026-03-15");

    const [, payload] = h.createPlan.mock.calls[0];
    expect(payload.planType).toBe("running");
    expect(payload.startDate).toBe("2026-01-19");
  });

  it("is a no-op for a new RunningPlan when the chosen start date is already a Monday", async () => {
    await mount();
    await createPlanViaUI("Running Plan", "2026-01-19", "2026-03-15");

    const [, payload] = h.createPlan.mock.calls[0];
    expect(payload.planType).toBe("running");
    expect(payload.startDate).toBe("2026-01-19");
  });

  it("never rewrites an EXISTING workout plan document — no updatePlan on mount", async () => {
    // A pre-session workout plan with a Thursday start stays exactly as stored.
    const legacy: Plan = {
      id: "wp-legacy",
      name: "Legacy Strength Block",
      planType: "workout",
      startDate: "2026-01-22", // Thursday — deliberately not Monday
      status: "active",
      isActive: true,
      weeks: [{ weekNumber: 1, entries: [] }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Plan;
    h.useAppDataReturn.plans = [buildSeptPlan(), legacy];

    await mount();

    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(h.createPlan).not.toHaveBeenCalled();
    // The in-memory copy the page holds is still the stored Thursday date.
    expect((h.useAppDataReturn.plans[1] as Plan).startDate).toBe("2026-01-22");
  });
});

describe("Plans Calendar wiring", () => {
  it("passes effective workouts, raw overrides, HR anchors, UID, and override patch callback", async () => {
    const raw = buildWorkout({ workoutId: "effective", distanceMiles: 3 });
    h.useAppDataReturn.workouts = [raw, buildWorkout({ workoutId: "excluded" })];
    h.useAppDataReturn.overrides = {
      effective: { ...buildOverride("effective", false), distanceMilesOverride: 5 },
      excluded: buildOverride("excluded", true),
    };
    h.useAppDataReturn.maxHr = 177;
    h.useAppDataReturn.restingHr = 62;
    await mount();
    await act(async () => { buttonWithText("Calendar")?.click(); });
    const props = h.calendarViewProps.at(-1) as {
      actualWorkouts: HealthWorkout[];
      overrides: Record<string, WorkoutOverride>;
      userId: string;
      maxHr: number;
      restingHr: number;
      onWorkoutExcludeChange: (id: string, persisted: WorkoutOverride | null) => void;
    };
    expect(props.actualWorkouts.map((workout) => workout.workoutId)).toEqual(["effective"]);
    expect(props.actualWorkouts[0].distanceMiles).toBe(5);
    expect(props.overrides).toBe(h.useAppDataReturn.overrides);
    expect(props).toMatchObject({ userId: "u1", maxHr: 177, restingHr: 62 });
    props.onWorkoutExcludeChange("effective", { ...props.overrides.effective, isExcluded: true });
    expect(h.patchOverrides).toHaveBeenCalledTimes(1);
  });
});

describe("Calendar and goal entry points", () => {
  it("opens the requested Monday from Dashboard and leaves the plans unmodified", async () => {
    window.history.replaceState(null, "", "/plans?calendar=2026-11-30");
    await mount();
    expect(h.calendarViewProps.at(-1)).toMatchObject({ initialAnchor: new Date(2026, 10, 30) });
    expect(buttonWithText("Calendar")?.getAttribute("aria-pressed")).toBe("true");
    expect(h.updatePlan).not.toHaveBeenCalled();
  });

  it("ignores a malformed calendar anchor", async () => {
    window.history.replaceState(null, "", "/plans?calendar=2026-11-31");
    await mount();
    expect(buttonWithText("Plans")?.getAttribute("aria-pressed")).toBe("true");
    expect(h.calendarViewProps).toHaveLength(0);
  });

  it("restores the calendar tab and exact day context, then opens the selected plan without writes", async () => {
    const scope: CalendarReturnScope = { view: "month", anchor: "2026-09-12", category: "running", day: "2026-09-12" };
    const key = "calendar-day:planned-running-sept1-long-run";
    rememberActivityReportReturn("u1", scope, key);
    await mount();
    const props = h.calendarViewProps.at(-1) as React.ComponentProps<typeof import("@/components/CalendarView").CalendarView>;
    expect(props.initialReturn).toMatchObject({ scope, position: { focusKey: key } });
    expect(buttonWithText("Calendar")?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => props.onOpenPlan?.("sept1", 0, props.initialReturn!));
    expect(container.querySelector('[data-testid="plan-name"]')?.textContent).toContain("Half Marathon");
    await act(async () => buttonWithText("Back to Calendar")?.click());
    expect(h.calendarViewProps.at(-1)).toMatchObject({ initialReturn: { scope, position: { focusKey: key } } });
    expect(h.updatePlan).not.toHaveBeenCalled();
  });

  it("keeps running goals scoped to effective runs and passes a recorded correction through", async () => {
    h.useAppDataReturn.workouts = [
      buildWorkout({ workoutId: "run" }),
      buildWorkout({ workoutId: "excluded" }),
      buildWorkout({ workoutId: "bike", isRunLike: false, activityType: "cycling" }),
    ];
    h.useAppDataReturn.overrides = {
      run: { ...buildOverride("run", false), distanceMilesOverride: 4 },
      excluded: buildOverride("excluded", true),
    };
    await mount();
    await act(async () => buttonWithText("Goals")?.click());
    expect(h.goalInputs.at(-1)?.map(({ workoutId, distanceMiles }) => [workoutId, distanceMiles])).toEqual([["run", 4]]);
    expect(h.updatePlan).not.toHaveBeenCalled();
  });
});

describe("Plans mobile drill-down (TW-03B-08)", () => {
  it("swaps the plan cards for one plan on phones, returns with focus, and never writes", async () => {
    const running = buildSeptPlan({ id: "run", name: "Base", status: "active" });
    h.useAppDataReturn.plans = [running, { ...running, id: "later", name: "Later", status: "draft" }];
    await mount();
    const selector = () => container.querySelector('section[aria-labelledby="plans-active"]')!.parentElement!;
    const detail = () => container.querySelector<HTMLElement>("#selected-plan")!;
    // Phones start on the cards: the detail panel is hidden below md only.
    expect(detail().className).toContain("max-md:hidden");
    expect(selector().className).not.toContain("hidden md:flex");

    await act(async () => container.querySelector<HTMLButtonElement>('section[aria-labelledby="plans-draft"] button')!.click());
    expect(container.querySelector('[data-testid="plan-name"]')?.textContent).toBe("Later");
    expect(selector().className).toContain("hidden md:flex");
    expect(detail().className).not.toContain("max-md:hidden");
    expect(document.activeElement).toBe(detail());

    await act(async () => buttonWithText("All plans")?.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(selector().className).not.toContain("hidden md:flex");
    expect(document.activeElement?.textContent).toContain("Later");
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("true");
    expect(h.updatePlan).not.toHaveBeenCalled();
    expect(h.setActivePlan).not.toHaveBeenCalled();
  });
});

it.each(["rename", "week edit"])("passes the original plan basis for a %s", async kind => {
  await mount();
  const props = h.runningPlanDetailProps.at(-1) as {plan:RunningPlan;onUpdate:(plan:RunningPlan)=>Promise<void>};
  const changed = kind === "rename" ? {...props.plan, name:"Another name"} : {...props.plan,weeks:[]};
  await act(async () => props.onUpdate(changed));
  expect(h.updatePlan).toHaveBeenCalledWith("u1", changed, props.plan);
});
