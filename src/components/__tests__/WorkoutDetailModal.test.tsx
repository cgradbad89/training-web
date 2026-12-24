import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { excludeWorkout, restoreWorkout } from "@/services/workoutOverrides";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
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

it.each([
  ["traditionalStrengthTraining", "Workout", "Strength Training"],
  ["pilates", "Workout", "Pilates"],
  ["high_intensity_interval_training", "Workout", "HIIT"],
  ["walking", "Walking", "Walking"],
  ["cycling", "Workout", "Cycling"],
  ["other", "Workout", "Workout"],
  ["workout", "Workout", "Workout"],
  ["unknown", "Workout", "Workout"],
  ["", "", "Workout"],
])("uses qualified evidence for %s across the dialog and recorded activity", async (activityType, displayType, title) => {
  await show({ ...appleWorkout, displayType, activityType });
  expect(host.querySelector("[role=dialog]")?.getAttribute("aria-labelledby")).toBe("workout-detail-title");
  expect(host.querySelector("#workout-detail-title")?.textContent).toBe(title);
  expect(region("Plan & Actual")?.textContent).toContain("Recorded activity: " + title);
});

it("preserves the manual name and qualified title if optional evidence fails", async () => {
  await show({ ...appleWorkout, entrySource: "manual", customTitle: "My circuit" });
  expect(host.querySelector("#workout-detail-title")?.textContent).toBe("My circuit");
  expect(region("Plan & Actual")?.textContent).toContain("Recorded activity: My circuit");
  const error = new Error("Synthetic reader failure");
  fetchSamples.mockRejectedValueOnce(error);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await show({ ...appleWorkout, displayType: "Workout", hasHRStream: true });
    expect(log).toHaveBeenCalledWith("Failed to load HR stream", error);
    expect(host.querySelector("#workout-detail-title")?.textContent).toBe("Strength Training");
    expect(region("Recorded samples")?.textContent).toContain("Recorded heart-rate samples could not be loaded.");
  } finally {
    log.mockRestore();
  }
});

describe("save feedback", () => {
  const UNCONFIRMED = "This change wasn't confirmed. Check your connection and try again.";
  const onClose = vi.fn();
  const onExcludeChange = vi.fn();
  const override = (isExcluded: boolean) => ({ workoutId: "apple-strength", isExcluded }) as WorkoutOverride;
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    onClose.mockReset();
    onExcludeChange.mockReset();
    vi.mocked(excludeWorkout).mockReset();
    vi.mocked(restoreWorkout).mockReset();
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => logged.mockRestore());

  const showWith = (value: WorkoutOverride | null) => act(async () => root.render(
    <WorkoutDetailModal workout={appleWorkout} override={value} userId="owner" maxHr={185} restingHr={60}
      onClose={onClose} onExcludeChange={onExcludeChange} />));
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const press = (label: string) => act(async () => button(label).click());
  const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((item) => item.textContent);

  it("keeps the confirmation open after a failed exclusion and excludes on retry", async () => {
    vi.mocked(excludeWorkout).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(override(true));
    await showWith(null);
    await press("Exclude Workout");
    await press("Exclude");
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(host.textContent).toContain("Exclude this workout?");
    expect(onExcludeChange).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await press("Exclude");
    expect(excludeWorkout).toHaveBeenCalledTimes(2);
    expect(onExcludeChange).toHaveBeenCalledExactlyOnceWith("apple-strength", override(true));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a failed restore and keeps the workout open", async () => {
    vi.mocked(restoreWorkout).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
    await showWith(override(true));
    await press("Restore Workout");
    expect(alerts()).toEqual([UNCONFIRMED]);
    expect(onClose).not.toHaveBeenCalled();

    await press("Restore Workout");
    expect(onExcludeChange).toHaveBeenCalledExactlyOnceWith("apple-strength", null);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cannot be closed or cancelled while a save is running", async () => {
    let finish!: (value: WorkoutOverride) => void;
    vi.mocked(excludeWorkout).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await showWith(null);
    await press("Exclude Workout");
    await press("Exclude");
    const dialog = host.querySelector<HTMLElement>("[role=dialog]")!;
    await press("Cancel");
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="Close workout details"]')!.click();
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      dialog.parentElement!.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Exclude this workout?");

    await act(async () => finish(override(true)));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
