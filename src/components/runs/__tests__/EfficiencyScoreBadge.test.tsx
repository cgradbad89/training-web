import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  EfficiencyScoreBadge,
  getScoreBand,
} from "../EfficiencyScoreBadge";
import type { EfficiencyScoreResult } from "@/utils/efficiencyScore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ─── getScoreBand ──────────────────────────────────────────────────────────

describe("getScoreBand", () => {
  it("returns 'high' at and above 65", () => {
    expect(getScoreBand(65)).toBe("high");
    expect(getScoreBand(100)).toBe("high");
  });

  it("returns 'mid' between 35 (inclusive) and 65 (exclusive)", () => {
    expect(getScoreBand(35)).toBe("mid");
    expect(getScoreBand(64.9)).toBe("mid");
    expect(getScoreBand(50)).toBe("mid");
  });

  it("returns 'low' below 35", () => {
    expect(getScoreBand(34.9)).toBe("low");
    expect(getScoreBand(0)).toBe("low");
  });
});

// ─── Component rendering ───────────────────────────────────────────────────

function scored(over: Partial<EfficiencyScoreResult> = {}): EfficiencyScoreResult {
  return {
    score: 70,
    percentDeltaVsBaseline: 0.09,
    cadenceDeltaVsBaseline: null,
    hrrPct: 71,
    usedRegression: false,
    status: "scored",
    ...over,
  };
}

const building: EfficiencyScoreResult = {
  score: null,
  percentDeltaVsBaseline: null,
  cadenceDeltaVsBaseline: null,
  hrrPct: null,
  usedRegression: false,
  status: "building_baseline",
};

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Trigger the JS-state hover tooltip (React onPointerEnter ← native pointerover). */
function hover(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  });
}

describe("EfficiencyScoreBadge", () => {
  it("renders the building-baseline state with muted styling", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={building} baselineRunCount={3} />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    expect(pill.textContent).toContain("Building baseline");
    expect(pill.className).toContain("text-textSecondary");
    expect(pill.className).not.toContain("text-success");
  });

  it("shows a plain run-count building message (no 'similar-effort' wording)", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={building} baselineRunCount={3} />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    hover(pill);
    const tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip.textContent).toContain("Not enough runs yet");
    expect(tooltip.textContent).toContain("3 of 5");
    expect(tooltip.textContent).not.toContain("similar-effort");
  });

  it("renders a high-band score in success color", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={scored({ score: 80 })} baselineRunCount={6} />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    expect(pill.textContent).toContain("80");
    expect(pill.className).toContain("text-success");
  });

  it("renders a mid-band score in warning color", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={scored({ score: 50 })} baselineRunCount={6} />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    expect(pill.className).toContain("text-warning");
  });

  it("renders a low-band score in danger color", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={scored({ score: 20 })} baselineRunCount={6} />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    expect(pill.className).toContain("text-danger");
  });

  it("shows the run's HRR effort line in the tooltip", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={scored({ hrrPct: 74 })} baselineRunCount={6} />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    hover(pill);
    const tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip.textContent).toContain("74% HRR");
  });

  it("appends '(effort-adjusted)' only when usedRegression is true", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge result={scored({ usedRegression: true })} baselineRunCount={6} />
      );
    });
    let tooltip = document.querySelector('[role="tooltip"]');
    hover(container.querySelector('[aria-label="Efficiency score"]')!);
    tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip!.textContent).toContain("(effort-adjusted)");

    act(() => {
      root.render(
        <EfficiencyScoreBadge result={scored({ usedRegression: false })} baselineRunCount={6} />
      );
    });
    hover(container.querySelector('[aria-label="Efficiency score"]')!);
    tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip!.textContent).not.toContain("(effort-adjusted)");
  });

  it("shows the cadence line in the tooltip when a cadence delta is present", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge
          result={scored({ score: 70, cadenceDeltaVsBaseline: 0.03 })}
          baselineRunCount={6}
        />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    hover(pill);
    const tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip).not.toBeNull();
    expect(tooltip.textContent).toContain("Cadence");
    expect(tooltip.textContent).toContain("+3%");
  });

  it("omits the cadence line in the tooltip when the cadence delta is null", () => {
    act(() => {
      root.render(
        <EfficiencyScoreBadge
          result={scored({ score: 70, cadenceDeltaVsBaseline: null })}
          baselineRunCount={6}
        />
      );
    });
    const pill = container.querySelector('[aria-label="Efficiency score"]')!;
    hover(pill);
    const tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip.textContent).not.toContain("Cadence");
  });
});

describe("Efficiency explanation", () => {
  const help = () => document.querySelector<HTMLElement>('[role="tooltip"]');

  function renderBadge(result = building, rowClick = vi.fn()) {
    act(() => root.render(
      <div onClick={rowClick}>
        <EfficiencyScoreBadge result={result} baselineRunCount={3} />
      </div>
    ));
    return container.querySelector("button")!;
  }

  function place(x: number, y: number, width = 390, height = 600) {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
    vi.stubGlobal("visualViewport", undefined);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(Math.min(240, width - 16));
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const button = renderBadge();
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(x, y, 40, 24));
    hover(button);
    return button;
  }

  it.each([[0, 8], [350, 142]])("clamps a badge at x=%i to the viewport", (x, expected) => {
    place(x, 200);
    expect(help()?.style.left).toBe(expected + "px");
    expect(help()?.style.top).toBe("92px");
  });

  it("limits width on a narrow viewport and places the explanation below a high badge", () => {
    place(120, 10, 200);
    expect(help()?.style.maxWidth).toBe("184px");
    expect(help()?.style.left).toBe("8px");
    expect(help()?.style.top).toBe("42px");
  });

  it("reserves the desktop rail and repositions on nested scrolling and resize", () => {
    const rail = document.createElement("aside");
    rail.innerHTML = '<nav aria-label="Primary"></nav>';
    container.before(rail);
    try {
      vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 224, 600));
      const button = place(230, 360, 1280);
      expect(help()?.style.left).toBe("232px");
      vi.mocked(button.getBoundingClientRect).mockReturnValue(new DOMRect(1100, 30, 40, 24));
      act(() => { container.dispatchEvent(new Event("scroll")); });
      expect(help()?.style.top).toBe("62px");
      vi.stubGlobal("innerWidth", 1150);
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(help()?.style.left).toBe("902px");
    } finally {
      rail.remove();
    }
  });

  it("uses the offset visual viewport and leaves room for the mobile navigation", () => {
    const nav = document.createElement("nav");
    nav.setAttribute("aria-label", "Primary");
    container.before(nav);
    try {
      vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 270, 390, 90));
      place(160, 145, 390, 360);
      const viewport = Object.assign(new EventTarget(), { width: 220, height: 300, offsetTop: 50, offsetLeft: 80 });
      vi.stubGlobal("visualViewport", viewport);
      act(() => { window.dispatchEvent(new Event("resize")); });
      expect(help()?.style.left).toBe("88px");
      expect(help()?.style.maxWidth).toBe("204px");
      expect(help()?.style.maxHeight).toBe("85px");
    } finally {
      nav.remove();
    }
  });

  it("exposes one description on focus, dismisses on Escape and reopens by activation", () => {
    const button = renderBadge(scored());
    act(() => button.focus());
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(help()?.id);
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    expect(help()?.textContent).toContain("Speed per heartbeat");
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(help()).toBeNull();
    act(() => button.click());
    expect(help()).not.toBeNull();
    act(() => button.blur());
    expect(help()).toBeNull();
  });

  it("keeps touch activation and panel clicks out of the enclosing run row", () => {
    const rowClick = vi.fn();
    const button = renderBadge(building, rowClick);
    act(() => { button.dispatchEvent(Object.assign(new Event("pointerover", { bubbles: true }), { pointerType: "touch" })); });
    expect(help()).toBeNull();
    act(() => button.click());
    act(() => help()!.click());
    expect(help()?.textContent).toContain("3 of 5");
    act(() => button.click());
    expect(help()).toBeNull();
    expect(rowClick).not.toHaveBeenCalled();
  });

  it("dismisses pinned help outside, on history traversal and on unmount", () => {
    const button = renderBadge();
    for (const event of ["pointerdown", "popstate"]) {
      act(() => button.click());
      expect(help()).not.toBeNull();
      act(() => { (event === "popstate" ? window : document.body).dispatchEvent(new Event(event, { bubbles: true })); });
      expect(help()).toBeNull();
    }
    act(() => button.click());
    act(() => root.render(null));
    expect(help()).toBeNull();
  });

  it("allows the pointer to cross the gap and dismisses after leaving the explanation", () => {
    vi.useFakeTimers();
    const button = renderBadge();
    hover(button);
    const leave = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("pointerout", { bubbles: true })); });
    leave(button);
    hover(help()!);
    act(() => { vi.advanceTimersByTime(300); });
    expect(help()).not.toBeNull();
    leave(help()!);
    act(() => { vi.advanceTimersByTime(300); });
    expect(help()).toBeNull();
  });

  it("preserves a zero score and omits unavailable comparisons and effort", () => {
    const button = renderBadge(scored({ score: 0, hrrPct: null, percentDeltaVsBaseline: null }));
    hover(button);
    expect(button.textContent).toBe("0");
    expect(help()?.textContent).not.toMatch(/HRR|baseline|Cadence|NaN/);
  });

  it("keeps the final lines reachable when neither side has enough height", () => {
    const button = place(140, 65, 320, 155);
    const tip = help()!;
    Object.defineProperties(tip, { scrollHeight: { value: 180 }, clientHeight: { value: 50 } });
    const anchor = vi.mocked(button.getBoundingClientRect);
    anchor.mockClear();
    act(() => {
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      tip.dispatchEvent(new Event("scroll"));
    });
    expect(anchor).not.toHaveBeenCalled();
    expect(tip.scrollTop).toBe(40);
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(tip.scrollTop).toBe(40);
  });

  it("can place a tall explanation beside the badge on a short screen", () => {
    place(30, 65, 600, 155);
    expect(help()?.style.left).toBe("78px");
    expect(help()?.style.top).toBe("27.5px");
  });
});
