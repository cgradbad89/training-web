import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PeriodControls } from "../ActivityControls";
import type { Period } from "../activityPresentation";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement, root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 11));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function label(mode: string, start: string, end: string) {
  const period: Period = { mode, start, end };
  act(() =>
    root.render(
      <PeriodControls kind="/runs" week={null} period={period} range={{ start, end }} onChange={() => {}}>
        {null}
      </PeriodControls>,
    ),
  );
  return container.querySelector("p")?.textContent;
}

it("ends the current year's label at today without changing the range", () => {
  expect(label("year", "2026-01-01", "2026-12-31")).toBe("Selected · Jan 1 – Dec 24, 2026 · Today partial");
});

it("keeps a past year's label at its calendar end", () => {
  expect(label("year", "2025-01-01", "2025-12-31")).toBe("Selected · Jan 1 – Dec 31, 2025");
});

it("keeps a custom range that ends in the future", () => {
  expect(label("custom", "2026-12-01", "2027-01-15")).toBe("Selected · Dec 1, 2026 – Jan 15, 2027 · Today partial");
});
