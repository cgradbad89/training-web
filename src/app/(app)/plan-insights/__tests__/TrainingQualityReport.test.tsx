import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { outdoorWire, storedParent } from "@/lib/garmin/__tests__/addedKindFixtures";
import { garminParentWorkout, qualifyGarminWorkout } from "@/utils/garminWorkout";
import { driftMethod, garminDriftBasis } from "@/utils/garminHrDrift";
import { researchRun } from "@/utils/__tests__/fixtures/workoutRaceResearchFixture";
import { HR_ZONE_MODEL_VERSION } from "@/utils/zones";
import * as model from "@/utils/efficiencyScore";
import { TrainingQualityReport, type QualityReturn } from "../TrainingQualityReport";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch, onNavigate, "data-activity-return": key }: React.ComponentProps<"a"> & {
    prefetch: boolean; onNavigate: () => void; "data-activity-return": string;
  }) => <a href={href} data-activity-return={key} data-prefetch={String(prefetch)}
    onClick={e => { e.preventDefault(); onNavigate(); }}>{children}</a>,
}));

const anchors = { maxHr: 185, restingHr: 60 };
const zones = {
  ...anchors, computedAt: 1, hrZoneModelVersion: HR_ZONE_MODEL_VERSION, thresholdPaceSecPerMile: null,
  hrZones: [0, 2430, 270, 0, 0].map((seconds, i) => ({ zone: i + 1, seconds, label: "", pct: 0 })), paceZones: [],
};
const history = [1,2,3,4,5].map(i => researchRun("prior" + i, "2026-11-0" + i, 600, { avgHeartRate: 120 + 6 * i }));
const run = (id: string, day: string, drift: number | null) => researchRun(id, "2026-12-" + day, 600, {
  zoneBreakdown: zones, hrDriftPct: drift, distanceMiles: 6, sourceName: "Watch",
});
const workouts = [run("earlier/a", "28", 0), run("second", "28", -1.2), run("latest", "29", 2.8), ...history];
let root: Root;
let el: HTMLElement;
const remember = vi.fn();
function render(props: Partial<React.ComponentProps<typeof TrainingQualityReport>> = {}) {
  act(() => root.render(<TrainingQualityReport {...anchors} complete workouts={workouts} remember={remember} {...props} />));
}
const card = (kind = "durability") => el.querySelector<HTMLElement>('[data-kind="' + kind + '"]')!;
const points = (kind?: string) => [...card(kind).querySelectorAll<HTMLButtonElement>('[role="group"] button')];
const open = () => act(() => el.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 29, 17));
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  remember.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  el.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps both denominators, method labels, missing runs and exact clocks in the coverage sheet", () => {
  const direct = { ...run("direct", "26", null), sourceName: "Garmin", sourceProvider: "garmin", zoneBreakdown: undefined };
  render({ workouts: [direct, { ...workouts[0], durationSeconds: 1200, trainingLoadV2: 42, trainingLoadMethod: "streamed" }] });
  expect(el.textContent).toContain("Nov 9 – Dec 29, 2026");
  expect(el.textContent).toContain("Runs with zones1 of 2");
  expect(el.textContent).toContain("45m / 1h 10m");
  expect(el.textContent).toContain("Zone time exceeds run time");
  expect(el.textContent).toContain("Zone time / run time");
  expect(el.textContent).not.toContain("recorded time");
  open();
  const dialog = el.querySelector("dialog")!;
  expect(dialog.querySelectorAll("li")).toHaveLength(2);
  expect(dialog.textContent).toContain("V2 · streamed HR");
  const select = dialog.querySelector("select")!;
  act(() => { select.value = "missing"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(dialog.querySelectorAll("li")).toHaveLength(1);
  expect(dialog.querySelector("li")!.textContent).toContain("Garmin");
  expect(dialog.querySelector("li")!.textContent).toContain("No published Garmin zones");
  expect(dialog.textContent).toContain("Easy-run efficiency has separate");
  expect(dialog.querySelector("li")!.textContent).toContain("— / 50m");
  expect(dialog.querySelector("li")!.textContent).toContain("V2 · average HR");
  expect(remember).not.toHaveBeenCalled();
});

it("keeps multiple points in one week, dated alternatives and the latest selection without recalculating baselines", () => {
  const spy = vi.spyOn(model, "buildEfficiencyBaseline");
  render();
  expect(spy).toHaveBeenCalledTimes(3);
  expect(points("efficiency")).toHaveLength(3);
  expect(card("efficiency").textContent).toContain("90%+ coverage");
  expect(card("efficiency").textContent).toContain("90%+ of measured time in Z1–2");
  expect(points()).toHaveLength(3);
  expect(card().querySelector("[aria-live]")!.textContent).toContain("+2.8%");
  expect(points()[2].getAttribute("aria-pressed")).toBe("true");
  act(() => points()[0].click());
  expect(card().querySelector("[aria-live]")!.textContent).toContain("−1.2%");
  act(() => card().querySelector("summary")!.click());
  act(() => [...card().querySelectorAll<HTMLButtonElement>("details button")].find(b => b.textContent?.includes("0.0%"))!.click());
  expect(card().querySelector("[aria-live]")!.textContent).toContain("0.0%");
  const link = card().querySelector("a")!;
  expect(link.getAttribute("href")).toBe("/runs/earlier%2Fa");
  expect([...el.querySelectorAll("a")].every(a => a.dataset.prefetch === "false")).toBe(true);
  act(() => points("efficiency")[1].click());
  open();
  expect(spy).toHaveBeenCalledTimes(3);
  expect(remember).not.toHaveBeenCalled();
});

it("holds the baseline on partial history, labels empty weeks as unloaded and still displays individual drift", () => {
  render({ complete: false });
  expect(points("efficiency")).toHaveLength(0);
  expect(card("efficiency").textContent).toContain("History incomplete");
  expect(el.textContent).toContain("No loaded runs");
  expect(el.textContent).not.toContain("No runs recorded");
  expect(points()).toHaveLength(3);
});

it("distinguishes no data, zero measured bands, invalid duration and missing drift", () => {
  render({ workouts: [] });
  expect(el.textContent).toContain("No runs recorded");
  expect(el.textContent).not.toContain("0 of 0");
  render({ workouts: [{ ...run("missing", "25", null), durationSeconds: 0 }] });
  expect(el.textContent).toContain("45m / —");
  expect(el.textContent).toContain("without a usable duration");
  expect(el.querySelector('[role="img"]')?.getAttribute("aria-label")).toContain("Hard 0s");
  expect(card().textContent).toContain("HR drift unavailable");
  expect(card().querySelector("a")?.getAttribute("href")).toBe("/runs/missing");
  expect(card().textContent).not.toContain("0.0%");
});

it("shows flat and ambiguous results separately without displaying an efficiency percentage", () => {
  render({ workouts: workouts.map(w => ({ ...w, avgHeartRate: 140 })) });
  expect(card("efficiency").textContent).toContain("Flat baseline");
  expect(card("efficiency").querySelector("[aria-live]")).toBeNull();
  render({ workouts: workouts.map(w => ({ ...w, displayType: "Run" })) });
  expect(card("efficiency").textContent).toContain("Latest scored run outside comparison");
  expect(card("efficiency").textContent).toContain("Outdoor setting unknown");
  expect(card("efficiency").querySelector("a")?.getAttribute("href")).toBe("/runs/latest");
  expect(card().textContent).toContain("HR drift −1.2%");
  expect(points()).toHaveLength(0);
});

it("retires selections on changed anchors, corrections or a different generation under the same ID", () => {
  render();
  act(() => points()[0].click());
  act(() => card().querySelector("a")!.click());
  const saved: QualityReturn = remember.mock.calls[0][1];
  expect(saved.selection.durability).toContain("second");
  render({ saved, maxHr: 190 });
  expect(points("efficiency")).toHaveLength(0);
  expect(points()[2].getAttribute("aria-pressed")).toBe("true");
  render({ saved, correctedIds: new Set(["latest"]) });
  expect(points()).toHaveLength(2);
  expect(card().textContent).toContain("Corrected run");
  render({ saved, workouts: workouts.map(w => w.workoutId === "second" ? { ...w, activeGeneration: "new" } : w) });
  expect(points()).toHaveLength(2);
  expect(card().querySelector("a")!.getAttribute("href")).toBe("/runs/latest");
  expect(card().textContent).toContain("Unverified publication");
});

it("plots only verified Garmin readings alongside Apple and explains missing measurements without fetching detail", () => {
  const startMs = Date.parse("2026-12-29T13:00:00Z");
  const wire = { ...outdoorWire, startMs, importedMs: startMs + 7200000,
    distanceMeters: 6 * 1609.344, timerSeconds: 3600, elapsedSeconds: 3600 };
  const parent = storedParent(wire);
  const basis = garminDriftBasis(qualifyGarminWorkout(wire));
  const first = { records: 360, samples: 360, coveredMs: 1800000, avgBpm: 140 };
  const common = { method: driftMethod, basis };
  const read = (d27HrDrift: unknown) => garminParentWorkout(wire.workoutId, { ...parent, d27HrDrift });
  const fetch = vi.spyOn(globalThis, "fetch");
  for (const [driftPct, avgBpm, label] of [[0, 140, "0.0%"], [-10, 126, "−10.0%"], [10, 154, "+10.0%"]] as const) {
    const direct = read({ ...common, driftPct, first, second: { ...first, records: 361, samples: 361, avgBpm }, maxGapMs: 5000 });
    render({ workouts: [workouts[0], direct] });
    expect(card().textContent).toContain("2 of 2 runs of 6+ mi with drift");
    expect(card().querySelector("[aria-live]")!.textContent).toContain(label);
    expect(points()[1].getAttribute("aria-label")).toContain("Garmin");
    expect(card().querySelector("a")?.getAttribute("href")).toBe("/runs/" + wire.workoutId);
    expect(card("efficiency").querySelector("[aria-live]")).toBeNull();
  }
  for (const [reason, text] of [["pause", "Paused run"], ["gap", "Gap in HR readings"], ["missing", "No usable HR readings"],
    ["coverage", "Insufficient HR coverage"], ["timing", "Check recording times"]]) {
    render({ workouts: [read({ ...common, reason })] });
    expect(card().textContent).toContain(text);
    expect(card().textContent).toContain("0 of 1 run of 6+ mi with drift");
    expect(card().textContent).not.toContain("0.0%");
  }
  expect(fetch).not.toHaveBeenCalled();
});
