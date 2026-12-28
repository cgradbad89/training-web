import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { Plan, WorkoutPlan } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import type { HRChartDatum } from "@/utils/workoutHRChart";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  fetchHRStream: vi.fn(),
  excludeWorkout: vi.fn(),
  restoreWorkout: vi.fn(),
  removeManual: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: null, authorizationStatus: "signed-out" }) }));
vi.mock("@/services/hrStream", () => ({ fetchHRStream: h.fetchHRStream }));
vi.mock("@/services/workoutOverrides", () => ({
  excludeWorkout: h.excludeWorkout,
  restoreWorkout: h.restoreWorkout,
}));
vi.mock("@/hooks/useManualActivityActions", () => ({
  guardedManualActivity: () => false,
  useManualActivityActions: () => ({ remove: h.removeManual }),
}));
vi.mock("@/components/manualActivity/ManualActivityModal", () => ({
  ManualActivityModal: () => null,
}));
vi.mock("next/dynamic", () => ({
  default: () => ({ data }: { data: HRChartDatum[] }) => (
    <output aria-label="Heart rate trace">{data.length} pts</output>
  ),
}));

import { WorkoutDetailModal } from "../WorkoutDetailModal";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { addedWires } from "@/lib/garmin/__tests__/addedKindFixtures";

function makeWorkout(overrides: Partial<HealthWorkout> = {}): HealthWorkout {
  return {
    workoutId: "w-strength",
    name: "Strength Training",
    displayType: "Strength Training",
    activityType: "traditionalStrengthTraining",
    sourceProvider: "apple",
    sourceName: "Apple Watch",
    startDate: new Date("2026-12-08T13:00:00Z"),
    endDate: new Date("2026-12-08T13:45:00Z"),
    syncedAt: new Date("2026-12-08T13:50:00Z"),
    durationSeconds: 2700,
    avgHeartRate: 114,
    calories: 285,
    distanceMiles: 0,
    distanceMeters: null,
    avgPaceSecPerMile: null,
    avgSpeedMPS: null,
    hrDriftPct: null,
    cadenceSPM: null,
    efficiencyRaw: null,
    efficiencyScore: null,
    elevationGainM: null,
    isRunLike: false,
    hasRoute: false,
    hasHRStream: false,
    trainingLoadV2: 24,
    trainingLoadMethod: "streamed",
    ...overrides,
  };
}

const STRENGTH_PLAN: WorkoutPlan = {
  id: "wp-1",
  planType: "workout",
  name: "Winter Strength",
  status: "active",
  isActive: true,
  startDate: "2026-12-07",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-08T13:00:00Z",
  weeks: [
    {
      weekNumber: 1,
      entries: [
        {
          id: "e-str",
          weekIndex: 0,
          weekday: 2,
          dayOfWeek: 1,
          type: "workout",
          category: "strength",
          label: "Lower Body Strength",
          duration_mins: 45,
          completed: true,
          completedAt: "2026-12-08T13:00:00Z",
          matchedWorkoutId: "w-strength",
        },
      ],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.fetchHRStream.mockReset().mockResolvedValue([]);
  h.excludeWorkout.mockReset();
  h.restoreWorkout.mockReset();
  h.removeManual.mockReset();
  document.body.style.overflow = "";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.style.overflow = "";
});

describe("WorkoutDetailModal redesign — TW-03B-07 category & boundary scenarios", () => {
  it("renders Strength with verified plan match, non-muscular note, HR zones, weekly contribution, and FA05 disclosure", async () => {
    const strength = makeWorkout({ hasHRStream: true });
    h.fetchHRStream.mockResolvedValueOnce([
      { timestamp: "2026-12-08T13:01:00Z", hr: 112 },
      { timestamp: "2026-12-08T13:02:00Z", hr: 124 },
      { timestamp: "2026-12-08T13:03:00Z", hr: 118 },
    ]);

    await act(async () => {
      root.render(
        <WorkoutDetailModal
          workout={strength}
          override={null}
          userId="owner"
          maxHr={185}
          restingHr={56}
          effectiveWorkouts={[strength]}
          plans={[STRENGTH_PLAN as Plan]}
          onClose={vi.fn()}
          onExcludeChange={vi.fn()}
        />
      );
    });

    expect(container.textContent).toContain("Winter Strength · Lower Body Strength");
    expect(container.textContent).toContain("Cardio load does not measure muscular effort");
    expect(container.textContent).toContain("24");
    expect(container.textContent).toContain("Streamed HR");
    expect(container.textContent).toContain("HR reserve zones");
    expect(container.textContent).toContain("Weekly contribution");
    expect(container.textContent).toContain("Performed sets");
    expect(container.textContent).toContain("verified exercise log is unavailable");
    expect(document.body.style.overflow).toBe("hidden");
  });

  it("renders Pilates with a simpler presentation omitting high-intensity Training Effect cards", async () => {
    const pil1 = makeWorkout({
      workoutId: "w-pil-1",
      activityType: "pilates",
      displayType: "Pilates",
      durationSeconds: 2400,
      avgHeartRate: 96,
      calories: 145,
      trainingLoadV2: 9,
      trainingLoadMethod: "avg-hr-fallback",
    });
    const pil2 = makeWorkout({
      workoutId: "w-pil-2",
      activityType: "pilates",
      displayType: "Pilates",
      startDate: new Date("2026-12-10T13:00:00Z"),
      durationSeconds: 1800,
    });

    await act(async () => {
      root.render(
        <WorkoutDetailModal
          workout={pil1}
          override={null}
          userId="owner"
          maxHr={185}
          restingHr={56}
          effectiveWorkouts={[pil1, pil2]}
          plans={[]}
          onClose={vi.fn()}
          onExcludeChange={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[aria-label="Training Effect"]')).toBeNull();
    expect(container.querySelector('[aria-label="Performed sets"]')).toBeNull();
    expect(container.textContent).toContain("145 kcal");
    expect(container.textContent).toContain("2 Pilates sessions in this week");
    expect(container.textContent).toContain("Weekly contribution");
  });

  it("renders HIIT with HR intensity, interval-boundaries unavailable note, and never auto-labels generic HIIT as Orangetheory", async () => {
    const hiit = makeWorkout({
      workoutId: "w-hiit",
      activityType: "highIntensityIntervalTraining",
      displayType: "HIIT",
      durationSeconds: 2880,
      avgHeartRate: 152,
      calories: 465,
      hasHRStream: true,
      trainingLoadV2: 88,
      trainingLoadMethod: "streamed",
    });
    h.fetchHRStream.mockResolvedValueOnce([
      { timestamp: "2026-12-08T13:01:00Z", hr: 165 },
      { timestamp: "2026-12-08T13:02:00Z", hr: 140 },
    ]);

    await act(async () => {
      root.render(
        <WorkoutDetailModal
          workout={hiit}
          override={null}
          userId="owner"
          maxHr={185}
          restingHr={56}
          effectiveWorkouts={[hiit]}
          onClose={vi.fn()}
          onExcludeChange={vi.fn()}
        />
      );
    });

    expect(container.querySelector("#workout-detail-title")?.textContent).toBe("HIIT");
    expect(container.textContent).toContain("Interval boundaries are unavailable");
    expect(container.textContent).not.toMatch(/orange\s*theory/i);
    expect(container.textContent).toContain("HR reserve zones");
  });

  it("shows category-appropriate distance for cycling/walking and omits running metrics for non-distance categories", async () => {
    const cycling = makeWorkout({
      workoutId: "w-cycle",
      activityType: "cycling",
      displayType: "Cycling",
      distanceMiles: 12.4,
      avgHeartRate: null,
      calories: null,
      trainingLoadV2: undefined,
      trainingLoadMethod: undefined,
    });

    await act(async () => {
      root.render(
        <WorkoutDetailModal
          workout={cycling}
          override={null}
          userId="owner"
          maxHr={185}
          restingHr={56}
          onClose={vi.fn()}
          onExcludeChange={vi.fn()}
        />
      );
    });

    expect(container.textContent).toContain("12.40");
    expect(container.querySelector('[aria-label="Workout summary"]')?.textContent).toContain("Unavailable");
    expect(container.querySelector('[aria-label="Workout summary"]')?.textContent).not.toContain("0 pts");
  });

  it("respects requiresPublishedDetail guard, authentic zero load, excluded weekly totals, Escape close, and focus restoration", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open workout";
    document.body.appendChild(trigger);
    trigger.focus();

    const onClose = vi.fn();
    const publishedGarmin = makeWorkout({
      workoutId: "garmin-w-1",
      sourceProvider: "garmin",
      activeGeneration: "c".repeat(64),
      publicationRevision: 1,
      publicationStatus: "published",
      hasHRStream: true,
      avgHeartRate: 56,
      trainingLoadV2: 0,
      trainingLoadMethod: "avg-hr-fallback",
    });
    const excludedOverride: WorkoutOverride = {
      workoutId: "garmin-w-1",
      userId: "owner",
      isExcluded: true,
      excludedAt: "2026-12-08T14:00:00Z",
      excludedReason: null,
      distanceMilesOverride: null,
      durationSecondsOverride: null,
      runTypeOverride: null,
      updatedAt: "2026-12-08T14:00:00Z",
    };

    try {
      await act(async () => {
        root.render(
          <WorkoutDetailModal
            workout={publishedGarmin}
            override={excludedOverride}
            userId="owner"
            maxHr={185}
            restingHr={56}
            effectiveWorkouts={[]}
            onClose={onClose}
            onExcludeChange={vi.fn()}
          />
        );
      });

      // Published-detail guard blocks native fetchHRStream
      expect(h.fetchHRStream).not.toHaveBeenCalled();
      // Authentic zero preserved when load method is valid
      expect(container.querySelector('[aria-label="Workout summary"]')?.textContent).toContain("0pts");
      expect(container.textContent).toContain("Excluded from weekly totals");
      expect(container.textContent).toContain("Restore Workout");

      // Focus moved into the dialog
      const dialog = container.querySelector<HTMLDivElement>('[role="dialog"]')!;
      expect(dialog.contains(document.activeElement)).toBe(true);

      // Escape triggers onClose
      await act(async () => {
        dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledOnce();

      // Unmount restores body scroll and focus to trigger button
      await act(async () => root.unmount());
      expect(document.body.style.overflow).toBe("");
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it.each([["strength", "Strength", "112"], ["pilates", "Pilates", "98"]] as const)(
    "shows an imported Garmin %s session without a route, splits or native reads", async (kind, label, hr) => {
      const workout = qualifyGarminWorkout(addedWires[kind]) as HealthWorkout;
      await act(async () => {
        root.render(<WorkoutDetailModal workout={workout} override={null} userId="owner" maxHr={190} restingHr={50}
          effectiveWorkouts={[workout]} onClose={vi.fn()} onExcludeChange={vi.fn()} />);
      });
      const text = container.textContent!;
      expect(text).toContain(label);
      expect(text).toContain(hr);
      expect(text).toContain("Garmin");
      const summary = container.querySelector('[aria-label="Workout summary"]')!.textContent!;
      expect(summary).toMatch(/\d+pts/);
      expect(text).not.toMatch(/route map|mile split|NaN|Invalid/i);
      expect(h.fetchHRStream).not.toHaveBeenCalled();
    });
});
