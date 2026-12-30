import { describe, it, expect, afterEach, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RunAnalysisSection } from "../RunAnalysisSection";
import type { RunAnalysisWorkout } from "@/lib/runAnalysisTrend";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REST = 55;
const MAX = 190;

// Recharts' ResponsiveContainer relies on ResizeObserver, which happy-dom does
// not implement — stub it (established repo pattern for chart smoke tests).
beforeEach(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const daysAgo = (n: number): Date => new Date(Date.now() - n * 86400000);

// One 4-mile run per week going back `count` weeks (default range [3,5] keeps
// them all in-range). Pace 540 s/mi is inside the [180,1200] guard.
function weeklyRuns(count = 12, over: Partial<RunAnalysisWorkout> = {}): RunAnalysisWorkout[] {
  return Array.from({ length: count }, (_, i) => ({
    workoutId: `w${i}`,
    date: daysAgo(i * 7 + 1).toISOString(),
    distanceMiles: 4,
    durationSeconds: 2160, // 540 s/mi
    avgPaceSecPerMile: 540,
    avgHeartRate: 150,
    cadenceSPM: 170,
    activityType: "running",
    ...over,
  }));
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(workouts: RunAnalysisWorkout[]) {
  act(() => {
    root.render(
      <RunAnalysisSection workouts={workouts} restingHr={REST} maxHr={MAX} />
    );
  });
}

/** Click the first <button> whose visible text starts with `prefix`. */
function clickButton(prefix: string) {
  const btn = Array.from(container.querySelectorAll("button")).find((b) =>
    (b.textContent ?? "").startsWith(prefix)
  );
  if (!btn) throw new Error(`button starting with "${prefix}" not found`);
  act(() => {
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/** The distance-preset button with this exact range. */
function presetButton(label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent === label
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`preset button "${label}" not found`);
  return btn;
}

describe("RunAnalysisSection", () => {
  it("keeps both endpoints in each shortcut and counts missing measurements separately", () => {
    const miles = [0, 4.99, 5, 5.01, 9.99, 10, 10.01, 15, 15.01];
    render(weeklyRuns(miles.length).map((run, i) => ({
      ...run, distanceMiles: miles[i], durationSeconds: miles[i] * 540,
      avgHeartRate: miles[i] === 5 ? null : 140, cadenceSPM: null,
    })));
    const status = () => container.querySelector('[role="status"]')!.textContent;
    expect(container.textContent).toContain("Both endpoints are included");
    clickButton("0–5 mi");
    expect(status()).toBe("3 runs · Pace 2/3 · HR 2/3 · Cadence 0/3");
    clickButton("5–10 mi");
    expect(status()).toBe("4 runs · Pace 4/4 · HR 3/4 · Cadence 0/4");
    clickButton("10–15 mi");
    expect(status()).toBe("3 runs · Pace 3/3 · HR 3/3 · Cadence 0/3");
  });

  it("uses the singular for one match and the plural for none", () => {
    render(weeklyRuns(1, { distanceMiles: 5 }));
    clickButton("5–10 mi");
    expect(container.textContent).toContain("1 run · Pace 1/1");
    clickButton("10–15 mi");
    expect(container.textContent).toContain("0 runs · Pace 0/0");
    expect(container.textContent).toContain("Not enough runs");
  });

  it("renders the empty state when fewer than 3 buckets have data, but keeps the controls", () => {
    render(weeklyRuns(1)); // one run → one non-null point → empty
    expect(container.textContent).toContain(
      "Not enough runs in this range yet to show a trend."
    );
    // Controls still render so the person can adjust filters.
    expect(container.textContent).toContain("Run Analysis");
    expect(container.textContent).toContain("Pace");
    expect(container.textContent).toContain("Distance range");
  });

  it("adding a second metric pill ADDS its headline rather than replacing", () => {
    render(weeklyRuns(12));
    // Default selection is pace alone.
    expect(container.textContent).toContain("Avg pace");
    expect(container.textContent).not.toContain("Avg cadence");

    // Multi-select: Cadence joins pace, it does not swap it out.
    clickButton("Cadence");
    expect(container.textContent).toContain("Avg cadence");
    expect(container.textContent).toContain("spm");
    expect(container.textContent).toContain("Avg pace");
  });

  it("deselecting the first metric leaves the second as the only headline", () => {
    render(weeklyRuns(12));
    clickButton("Cadence"); // → [pace, cadence]
    clickButton("Pace"); // → [cadence]
    expect(container.textContent).toContain("Avg cadence");
    expect(container.textContent).not.toContain("Avg pace");
  });

  it("marks a distance quick-filter active only on an exact range match", () => {
    render(weeklyRuns(12));
    // Default [3,5] matches no preset → none active.
    expect(presetButton("0–5 mi").getAttribute("aria-pressed")).toBe("false");
    expect(presetButton("5–10 mi").getAttribute("aria-pressed")).toBe("false");
    expect(presetButton("10–15 mi").getAttribute("aria-pressed")).toBe("false");

    // Only the selected range becomes active.
    clickButton("0–5 mi");
    expect(presetButton("0–5 mi").getAttribute("aria-pressed")).toBe("true");
    expect(presetButton("5–10 mi").getAttribute("aria-pressed")).toBe("false");
    expect(presetButton("10–15 mi").getAttribute("aria-pressed")).toBe("false");
  });

  it("renders the pace-only 'higher = faster' caption, distinct from other metrics", () => {
    render(weeklyRuns(12));
    // The inverted pace scale puts less time per mile higher.
    expect(container.textContent).toContain("Faster pace appears higher");

    // Pace is still selected alongside HR, so
    // the caption must STAY — it's keyed on pace being on either axis.
    clickButton("Heart rate");
    expect(container.textContent).toContain("Avg HR");
    expect(container.textContent).toContain("Faster pace appears higher");

    // Only once pace leaves the selection entirely does the caption drop.
    clickButton("Pace");
    expect(container.textContent).not.toContain("Faster pace appears higher");
  });
});
