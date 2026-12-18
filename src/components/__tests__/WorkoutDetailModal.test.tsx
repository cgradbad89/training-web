import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { HRChartDatum } from "@/utils/workoutHRChart";

const { fetchSamples } = vi.hoisted(() => ({ fetchSamples: vi.fn() }));
vi.mock("@/services/hrStream", () => ({ fetchHRStream: fetchSamples }));
vi.mock("@/services/workoutOverrides", () => ({ excludeWorkout: vi.fn(), restoreWorkout: vi.fn() }));
vi.mock("@/hooks/useManualActivityActions", () => ({ useManualActivityActions: () => ({ remove: vi.fn() }) }));
vi.mock("@/components/manualActivity/ManualActivityModal", () => ({ ManualActivityModal: () => null }));
vi.mock("next/dynamic", () => ({
  default: () => ({ data }: { data: HRChartDatum[] }) => <output aria-label="Heart rate trace">{data.map(({ hr }) => hr).join(", ")}</output>,
}));

import { WorkoutDetailModal } from "../WorkoutDetailModal";
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const appleWorkout = {
  workoutId: "apple-strength", displayType: "Strength Training", activityType: "traditionalStrengthTraining",
  sourceProvider: "apple", sourceName: "Apple Watch",
  startDate: new Date("2026-11-30T13:00:00Z"), endDate: new Date("2026-11-30T13:45:00Z"),
  durationSeconds: 2700, avgHeartRate: 111, calories: 205,
} as HealthWorkout;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  fetchSamples.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

async function show(workout = appleWorkout) {
  await act(async () => root.render(<WorkoutDetailModal workout={workout} override={null} userId="owner" maxHr={185} restingHr={60}
    onClose={() => {}} onExcludeChange={() => {}} />));
}

const region = (label: string) => host.querySelector('[aria-label="' + label + '"]');

it("renders actual Apple facts and separate unavailable states without a sample read", async () => {
  await show();
  expect(host.textContent).toContain("45:00");
  expect(host.textContent).toContain("111 bpm");
  expect(region("Plan & Actual")?.textContent).toContain("Recorded activity: Strength Training");
  expect(region("Plan & Actual")?.textContent).toContain("No verified plan association");
  expect(region("Training Effect")?.textContent).toContain("AerobicUnavailableAnaerobicUnavailable");
  expect(region("Training Effect")?.textContent).toContain("Activity calories205 kcal");
  expect(region("Recorded samples")?.textContent).toContain("Heart-rate trace unavailable");
  expect(host.textContent).not.toContain("Max HR");
  expect(fetchSamples).not.toHaveBeenCalled();
});

it("shows a trace only from enough valid existing samples and clears it for a different record", async () => {
  fetchSamples.mockResolvedValueOnce([
    { timestamp: "2026-11-30T13:01:00Z", hr: 101 },
    { timestamp: "invalid", hr: 180 },
    { timestamp: "2026-11-30T13:02:00Z", hr: 115 },
  ]);
  await show({ ...appleWorkout, hasHRStream: true });
  expect(fetchSamples).toHaveBeenCalledExactlyOnceWith("owner", "apple-strength");
  expect(region("Heart rate trace")?.textContent).toBe("101, 115");
  expect(region("Training Effect")?.textContent).toContain("AerobicUnavailableAnaerobicUnavailable");

  fetchSamples.mockResolvedValueOnce([{ timestamp: "2026-11-30T13:01:00Z", hr: 105 }]);
  await show({ ...appleWorkout, workoutId: "second-apple", hasHRStream: true });
  expect(fetchSamples).toHaveBeenLastCalledWith("owner", "second-apple");
  expect(region("Recorded samples")?.textContent).toContain("Heart-rate trace unavailable");
  expect(region("Heart rate trace")).toBeNull();
});
