import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Endurance, WeeklyEvidence } from "@/components/insights/InsightEvidence";
import { InsightControls } from "@/components/insights/InsightControls";
import { horizontalTicks, temperatureTicks } from "@/components/insights/horizontalTicks";
import type { Selection } from "@/components/insights/personalReport";
import type { HealthWorkout } from "@/types/healthWorkout";
import { parseLocalDate } from "@/utils/dates";
import type { XAxisTickContentProps } from "recharts";

let host: HTMLDivElement, root: Root;
const end = "2026-12-12";
const range = { start: "2026-09-01", end };
const session = (id: string, day: string, distanceMiles: number, other: Partial<HealthWorkout> = {}) =>
  ({ workoutId: id, isRunLike: true, distanceMiles, durationSeconds: 1800, activityType: "running",
    startDate: parseLocalDate(day), ...other }) as HealthWorkout;
const rows = [
  session("missing", end, 0), session("new", "2026-12-11", 3),
  session("peak", "2026-12-10", 4.25), session("other", "2026-12-01", 4),
  session("old", "2026-10-10", 3),
];

function Report({ load }: { load?: HealthWorkout[] }) {
  const [view, change] = useState<Selection>({ mode: "year" });
  const props = { rows: load ?? rows, range, view, change, remember: vi.fn(), max: 185, rest: 59 };
  return load ? <WeeklyEvidence {...props} /> : <Endurance {...props} />;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>("[data-plot] button"));
function click(text: string) {
  act(() => Array.from(host.querySelectorAll("button")).find(b => b.textContent === text)!.click());
}

describe("Endurance periods", () => {
  it("keeps recent and full membership, unique longest ID and measured coverage", () => {
    act(() => root.render(<Report />));
    expect(host.textContent).toContain("11.25 mi · 4 runs · 3 measured");
    expect(host.textContent).toContain("14.25 mi");
    expect(buttons()).toHaveLength(12);
    expect(buttons().at(-1)?.title).toContain("2/3 measured · 7.25 mi");
    expect(buttons().at(-1)?.querySelector("i")?.style.height).toBe("90.625%");
    expect(buttons().at(-1)?.querySelector("i")?.dataset.partial).toBe("true");
    click("Longest run");
    expect(host.querySelector("[data-readout] a")?.getAttribute("href")).toBe("/runs/peak");
    expect(host.querySelector("[data-readout] a")?.textContent).toBe("4.25 mi · 2026-12-10");
    expect(host.querySelector("tbody tr")?.textContent).toContain("4.25 mi · 2026-12-10");
    click("Full selection");
    expect(buttons()).toHaveLength(15);
    click("Recent");
    expect(buttons()).toHaveLength(12);
    expect(buttons().at(-1)?.getAttribute("aria-pressed")).toBe("true");
  });

  it("draws only consecutive pace observations and preserves selected week across metrics", () => {
    act(() => root.render(<Report />));
    click("Pace");
    expect(host.querySelectorAll("[data-plot] i")).toHaveLength(3);
    expect(host.querySelectorAll("[data-plot] line")).toHaveLength(1);
    act(() => { buttons().at(-1)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    expect(host.querySelector("[data-readout]")?.textContent).toContain("Nov 30");
    click("Mileage");
    expect(buttons().at(-2)?.getAttribute("aria-pressed")).toBe("true");
    expect(buttons().at(-3)?.title).toContain("No runs");
  });

  it("retains monthly and cumulative reporting when moving between metrics", () => {
    act(() => root.render(<Report />));
    const select = host.querySelector("select")!;
    act(() => { select.value = "cumulative"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(buttons().at(-1)?.title).toContain("14.25 mi cumulative");
    click("Pace");
    expect(select.value).toBe("monthly");
    click("Longest run");
    expect(buttons()).toHaveLength(12);
  });
});

describe("weekly evidence", () => {
  const stored = { trainingLoadV2: 101, trainingLoadMethod: "avg-hr-fallback" } as const;
  it("qualifies relative load, separates methods, excludes future days and folds the list", () => {
    const load = [session("prior", "2026-12-05", 2, { ...stored, trainingLoadV2: 65 }),
      session("today", end, 2, stored), session("missing", end, 3),
      session("zero", end, 2, { trainingLoadV2: 0, trainingLoadMethod: "streamed" }),
      session("future", "2026-12-13", 2, stored)];
    act(() => root.render(<Report load={load} />));
    expect(host.textContent).toContain("101 pts · Well above typical for recorded contributions");
    expect(host.textContent).toContain("1 of 3 recordings contributed");
    expect(host.textContent).toContain("Typical 49–75 pts");
    expect(host.textContent).toContain("Limited coverage · 1 missing load · 1 other");
    expect(host.querySelector<HTMLDetailsElement>("[data-disclosure=load-sessions]")?.open).toBe(false);
    const method = host.querySelector<HTMLSelectElement>('[aria-label="Training Web method"]')!;
    act(() => { method.value = "HR stream · stored"; method.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(buttons().at(-1)?.title).toContain("0 points");
    expect(buttons().at(-2)?.title).toContain("No measurement");
    expect(host.textContent).toContain("Typical range unavailable");
    expect(host.textContent).toContain("no reference weeks");
  });

  it("recognizes a zero median separately from an unsupported method", () => {
    act(() => root.render(<Report load={[session("old", "2026-11-28", 2, { ...stored, trainingLoadV2: 0 })]} />));
    expect(host.textContent).toContain("0.0 pts across 1 week");
    act(() => root.render(<Report load={[session("other", end, 2, { trainingLoadV2: 10 })]} />));
    expect(host.textContent).toContain("No supported load method available");
    expect(host.textContent).toContain("Unknown method");
  });
});

it("keeps native date selectors and resets drill-down on a period change", () => {
  const change = vi.fn();
  act(() => root.render(<InsightControls race years={[2026]} range={range} today={end}
    view={{ mode: "year", week: end }} change={change} />));
  const select = host.querySelector<HTMLSelectElement>('[aria-label="Reporting month"]')!;
  act(() => { select.value = "0"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(change).toHaveBeenCalledWith(expect.objectContaining({ week: undefined, month: 0 }));
});

it("anchors and staggers the first and last dates in narrow, enlarged plots", () => {
  const tick = (index: number) => horizontalTicks(24)({ index, visibleTicksCount: 8,
    x: index * 16, y: 100, width: 112, payload: { value: "Nov 30" } } as XAxisTickContentProps);
  act(() => root.render(<svg>{[0, 1, 7].map(i => <g key={i}>{tick(i)}</g>)}</svg>));
  const labels = host.querySelectorAll("text");
  expect(labels).toHaveLength(2);
  expect(labels[0].getAttribute("text-anchor")).toBe("start");
  expect(labels[1].getAttribute("text-anchor")).toBe("end");
  expect(labels[0].getAttribute("dy")).not.toBe(labels[1].getAttribute("dy"));
});

it("spaces the weather endpoints without placing another tick beside the final temperature", () => {
  expect(temperatureTicks([{ x: 42 }, { x: 84 }, { x: 53 }])).toEqual([39, 63, 87]);
});

it("hides clipped dates during horizontal scrolling and keeps the selected date readable", () => {
  act(() => root.render(<Report />));
  const cells = buttons();
  const strip = cells[0].parentElement!;
  const bounds = (left: number, width: number) => new DOMRect(left, 0, width, 16);
  strip.getBoundingClientRect = () => bounds(0, 150);
  const ticks = cells.map(b => b.querySelector<HTMLElement>("[data-tick]")!);
  ticks.forEach((tick, i) => { tick.getBoundingClientRect = () => bounds((i - 7) * 28 - 6, 36); });
  act(() => { strip.dispatchEvent(new Event("scroll")); });
  expect(ticks[7].style.visibility).toBe("hidden");
  expect(ticks[10].style.visibility).toBe("hidden");
  expect(ticks[11].style.visibility).toBe("visible");
  ticks[11].getBoundingClientRect = () => bounds(120, 36);
  act(() => { strip.dispatchEvent(new Event("scroll")); });
  expect(ticks[11].style.visibility).toBe("hidden");
});
