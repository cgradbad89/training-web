import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MatchedRunsList } from "@/components/MatchedRunsList";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));

const RUNS = [{ runId: "run 2", date: "2026-12-01", paceSeconds: 480, distanceMiles: 5, load: null }];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  h.push.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(props: Partial<React.ComponentProps<typeof MatchedRunsList>>) {
  const onClose = vi.fn();
  act(() => root.render(<MatchedRunsList runs={RUNS} title="Matched runs" onClose={onClose} {...props} />));
  const row = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Dec 1"))!;
  act(() => row.click());
  return onClose;
}

describe("MatchedRunsList navigation", () => {
  it("navigates directly without beforeNavigate", () => {
    const onClose = render({});

    expect(onClose).toHaveBeenCalledOnce();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/runs/run%202");
  });

  it("waits for beforeNavigate to call go before closing or navigating", () => {
    const beforeNavigate = vi.fn<(go: () => void) => void>();
    const onRunNavigate = vi.fn();
    const onClose = render({ beforeNavigate, onRunNavigate });

    expect(beforeNavigate).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(onRunNavigate).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();

    act(() => beforeNavigate.mock.calls[0][0]());
    expect(onRunNavigate).toHaveBeenCalledExactlyOnceWith("run 2");
    expect(onClose).toHaveBeenCalledOnce();
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/runs/run%202");
  });
});
