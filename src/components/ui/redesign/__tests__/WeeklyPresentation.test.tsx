import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MeasurementValue } from "../ReportingPrimitives";
import { ExpandablePrescription } from "../ExpandablePrescription";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps measured zero and explicitly partial or stale values visible", () => {
  act(() => root.render(<>
    <MeasurementValue measurement={{ status: "measured", value: 0 }} coverage={{ measured: 1, expected: 4 }} />
    <MeasurementValue measurement={{ status: "stale", value: "55 bpm" }} />
  </>));
  expect(host.textContent).toBe("0Partial · 1/4 days55 bpm · Stale");
});

it.each([
  ["missing", "No observation"], ["pending", "Loading…"], ["failed", "Unable to load"],
  ["unqualified", "Unqualified"], ["unsupported", "Unsupported"], ["withdrawn", "Withdrawn"],
] as const)("presents %s without fabricating a value", (status, text) => {
  act(() => root.render(<MeasurementValue measurement={{ status }} />));
  expect(host.textContent).toBe(text);
});

function prescription(text: string, lines: number) {
  // happy-dom has no layout engine. Supply the paragraph's measured geometry.
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(20 * lines);
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ lineHeight: "20px" } as CSSStyleDeclaration);
  act(() => root.render(<ExpandablePrescription text={text} label="Long run" />));
}

it("leaves a short note in place without disclosure chrome", () => {
  prescription("Bring water.", 1);
  expect(host.textContent).toBe("Bring water.");
  expect(host.querySelector("button")).toBeNull();
});

it("keeps every character through expansion and collapse with a focusable native button", () => {
  const text = "  3 × 1 mi @ 8:05/mi  · ≤ 150 bpm\n\nRecover 90 s.\n".repeat(5);
  prescription(text, 20);
  const button = host.querySelector("button")!;
  const paragraph = host.querySelector("p")!;
  expect(button.getAttribute("aria-controls")).toBe(paragraph.id);
  expect(button.textContent).toContain("Show full prescription for Long run");
  button.focus();
  for (const expanded of [false, true, false]) {
    expect(button.getAttribute("aria-expanded")).toBe(String(expanded));
    expect(paragraph.textContent).toBe(text);
    expect(document.activeElement).toBe(button);
    if (expanded) expect(button.textContent).toContain("Collapse prescription");
    act(() => button.click());
  }
});
