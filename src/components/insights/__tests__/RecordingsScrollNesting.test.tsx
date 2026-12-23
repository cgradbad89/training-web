import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { HealthWorkout } from "@/types/healthWorkout";
import { Recordings } from "../InsightEvidence";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// TW-03B-10: the Endurance week list scrolls, and each week's recordings sit
// inside it. A second scroller there meant only the inner list's position was
// remembered, so returning from a run restored the wrong list.
const run = (id: string, day: number): HealthWorkout => ({
  workoutId: id,
  isRunLike: true,
  displayType: "Outdoor Run",
  activityType: "running",
  startDate: new Date(2026, 11, day, 7),
  distanceMiles: 4,
  durationSeconds: 2160,
  avgPaceSecPerMile: 540,
  avgHeartRate: 142,
} as HealthWorkout);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function render(element: React.ReactElement) {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container!);
    root.render(element);
  });
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

describe("Recordings scroll nesting (TW-03B-10)", () => {
  const rows = [run("r2", 21), run("r1", 14)];

  it("is its own remembered scroll panel when it stands alone", () => {
    const view = render(<Recordings rows={rows} remember={vi.fn()} max={185} rest={60} prefix="workouts" />);
    expect(view.querySelectorAll("[data-activity-report-scroll]")).toHaveLength(1);
  });

  it("adds no scroll panel when nested, so the outer list stays the remembered one", () => {
    const remember = vi.fn();
    const view = render(
      <div data-activity-report-scroll="">
        <Recordings rows={rows} remember={remember} max={185} rest={60} prefix="endurance" nested />
      </div>,
    );
    const panels = view.querySelectorAll("[data-activity-report-scroll]");
    expect(panels).toHaveLength(1);
    const link = view.querySelector<HTMLAnchorElement>('[data-activity-return="endurance-r1"]')!;
    expect(link.closest("[data-activity-report-scroll]")).toBe(panels[0]);
    expect(link.getAttribute("href")).toBe("/runs/r1");
    expect(remember).not.toHaveBeenCalled();
  });
});
