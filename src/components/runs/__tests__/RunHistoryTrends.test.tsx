import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import { RunHistoryTrends } from "../RunHistoryTrends";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

function run(month: number, miles: number, recorded?: boolean, meters: number | null = null) {
  return { startDate: new Date(2026, month, 6, 12), distanceMiles: miles, distanceMilesRecorded: recorded, distanceMeters: meters, durationSeconds: 900 } as HealthWorkout;
}

function show(runs: HealthWorkout[], interval: "monthly" | "cumulative") {
  act(() => root.render(<RunHistoryTrends runs={runs} />));
  const select = container.querySelector("select")!;
  act(() => {
    select.value = interval;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return [...container.querySelectorAll("li")].map(row => row.textContent ?? "");
}

it("leaves every cumulative point unavailable when the selected runs lack measured distance", () => {
  const rows = show([run(0, 0, false), run(1, NaN, false)], "cumulative");
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row).toContain("Distance unavailable");
    expect(row).not.toContain("0.0 mi");
  }
});

it("starts at an explicit measured zero and reports gaps through later cumulative observations", () => {
  const rows = show([run(0, 0, false), run(1, 0, true), run(2, 3, true), run(3, 0, false)], "cumulative");
  expect(rows[0]).toContain("Distance unavailable");
  expect(rows[1]).toContain("0.0 mi");
  expect(rows[1]).toContain("Incomplete distance coverage");
  expect(rows[2]).toContain("3.0 mi");
  expect(rows[2]).toContain("Incomplete distance coverage");
  expect(rows[3]).toContain("3.0 mi");
  expect(rows[3]).toContain("Incomplete distance coverage");
});

it("keeps a measured zero and a later monthly gap distinct and retains coverage on mixed months", () => {
  const rows = show([run(0, 0, false, 0), run(1, 0, false), run(2, 4, true), run(2, 0, false)], "monthly");
  expect(rows[0]).toContain("0.0 mi");
  expect(rows[0]).not.toContain("Incomplete distance coverage");
  expect(rows[1]).toContain("Distance unavailable");
  expect(rows[2]).toContain("4.0 mi");
  expect(rows[2]).toContain("Incomplete distance coverage");
});

it("keeps distance coverage complete until the first later gap", () => {
  const rows = show([run(0, 2, true), run(1, 0, false), run(2, 3, true)], "cumulative");
  expect(rows[0]).toContain("2.0 mi");
  expect(rows[0]).not.toContain("Incomplete distance coverage");
  expect(rows[1]).toContain("2.0 mi");
  expect(rows[1]).toContain("Incomplete distance coverage");
  expect(rows[2]).toContain("5.0 mi");
  expect(rows[2]).toContain("Incomplete distance coverage");
});
