import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { RouteTrendSparkline } from "@/components/routes/RouteTrendSparkline";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("RouteTrendSparkline labels", () => {
  it("names the fastest and slowest pace, the first and last date, and which way is faster", async () => {
    const run = (runId: string, date: string, paceSeconds: number) =>
      ({ runId, date, paceSeconds, distanceMiles: 4, load: null });
    const container = document.createElement("div");
    const root = createRoot(container);
    // Unsorted on purpose; the window is shown oldest to newest.
    await act(async () => root.render(<RouteTrendSparkline runs={[
      run("c", "2026-03-09", 482), run("a", "2026-01-01", 545), run("b", "2026-02-14", 451),
    ]} />));
    const text = container.textContent!;
    expect(text).toContain("Fastest 7:31 /mi");
    expect(text).toContain("Slowest 9:05 /mi");
    expect(text).toContain("Higher is faster");
    // A bare ISO date must not slip back a day west of UTC.
    expect(text.indexOf("Jan 1, 2026")).toBeGreaterThan(-1);
    expect(text.indexOf("Mar 9, 2026")).toBeGreaterThan(text.indexOf("Jan 1, 2026"));
    await act(async () => root.unmount());
  });
});
