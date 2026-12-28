import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { eachDate } from "@/lib/ringMath";
import type { HealthMetric } from "@/services/healthMetrics";
import { GarminRecoveryDayPanels, GarminRecoverySnapshot, GarminRecoveryTrends } from "../GarminRecoveryPanels";
import type { GarminRecoveryEvidence } from "../garminRecovery";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const date = "2026-12-27";
const today = "2026-12-28";
const row = { date, sleep_total_hours: 7.7, sleep_score: 86, stress_avg: 31, stress_max: 82,
  stress_rest_mins: 546, stress_low_mins: 286, stress_medium_mins: 145, stress_high_mins: 34,
  body_battery_latest: 43, body_battery_charged: 60, body_battery_drained: 64 };
function source(rows: HealthMetric[] = [row]): GarminRecoveryEvidence {
  return { records: new Map(rows.map(r => [r.date, r])), today, garminEnabled: true, dayStatus: () => "loaded" };
}

describe("Garmin recovery presentation", () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const text = (selector: string) => host.querySelector(selector)?.textContent;
  const render = (node: React.ReactNode) => act(() => root.render(node));

  it("reports the measured duration when score is absent and omits redundant daily coverage", () => {
    render(<GarminRecoverySnapshot {...source([{ ...row, sleep_score: undefined }])} dates={[date]} />);
    expect(text('[data-recovery="sleep"]')).toContain("Main sleep · 7h 42m");
    expect(text('[data-recovery="sleep"]')).toContain("Unavailable");
    expect(host.textContent).not.toContain("of 1");
    expect(host.textContent).toContain("Latest recorded · Dec 27");
  });

  it("averages fields separately and drills into each latest observation or the empty endpoint", () => {
    const onOpen = vi.fn();
    const data = source([{ ...row, stress_avg: undefined }, { date: today, sleep_total_hours: 6, body_battery_latest: 0 }]);
    render(<GarminRecoverySnapshot {...data} dates={[date, today]} onOpen={onOpen} />);
    expect(host.textContent).toContain("6h 51m · 2 of 2 nights");
    expect(host.textContent).toContain("1 of 2 scores");
    expect(host.textContent).toContain("86 / 100");
    expect(host.textContent).toContain("Today is partial");
    expect(text('[data-recovery="battery"]')).toContain("0 / 100");
    for (const button of host.querySelectorAll("button")) button.click();
    expect(onOpen.mock.calls).toEqual([[date, "sleep"], [today, "stress"], [today, "battery"]]);
  });

  it("keeps measured zeros and uncapped points with partial durations and no reconstructed level", () => {
    render(<GarminRecoveryDayPanels {...source([{ ...row, stress_avg: 0, stress_low_mins: undefined,
      stress_rest_mins: 0, body_battery_latest: 0, body_battery_charged: 123, body_battery_drained: 117 }])} date={date} />);
    expect(text("#recovery-stress")).toContain("Average score0 / 100");
    expect(text("#recovery-stress")).toContain("Recorded durations · PartialRest0 minLowUnavailable");
    expect(text("#recovery-battery")).toContain("Latest recorded0 / 100Charged123 ptsDrained117 pts");
    expect(host.textContent).toContain("Exact recording time is unavailable");
    expect(host.textContent).not.toContain("%");
  });

  it("distinguishes successful empty measurements from read gaps, disabled source and Apple dates", () => {
    for (const rows of [[], [{ date, weight_lbs: 168 }]]) {
      render(<GarminRecoverySnapshot {...source(rows)} dates={[date]} />);
      expect(host.textContent).toContain("No Garmin readings");
    }
    for (const state of ["pending", "failed", "unloaded"] as const) {
      render(<GarminRecoverySnapshot {...source()} dates={[date]} dayStatus={() => state} />);
      expect(host.textContent).not.toMatch(/No Garmin readings|86 \/ 100/);
      expect(host.textContent).toMatch(/Loading|Couldn’t load|haven’t been loaded/);
    }
    render(<GarminRecoverySnapshot {...source()} dates={[date]} garminEnabled={false} />);
    expect(host.textContent).toContain("disabled");
    render(<GarminRecoverySnapshot {...source()} dates={["2026-11-29"]} />);
    expect(host.textContent).toContain("Unavailable before Garmin");
  });

  it("charts only adjacent observations, including zero, with a dated keyboard alternative for each gap", () => {
    const dates = eachDate("2026-12-21", date);
    const rows = dates.flatMap((date, i) => [2, 5].includes(i) ? [] : [{ ...row, date, stress_avg: i ? 100 : 0 }]);
    const onInspect = vi.fn();
    render(<GarminRecoveryTrends {...source(rows)} dates={dates} onInspect={onInspect} />);
    const chart = host.querySelector('[aria-label="Daily stress"]')!;
    expect(chart.querySelectorAll("i")).toHaveLength(5);
    expect(chart.querySelector("i")?.style.top).toBe("96%");
    expect(chart.querySelectorAll("i")[1].style.top).toBe("4%");
    expect(chart.querySelector("path:last-child")?.getAttribute("d")?.match(/L/g)).toHaveLength(2);
    expect(chart.textContent).toContain("5 of 7 days");
    expect(host.querySelector("summary")?.textContent).toContain("4 earlier dates");
    const gap = host.querySelector<HTMLButtonElement>('[aria-label="2026-12-26 · Daily stress · Unavailable"]')!;
    gap.focus();
    expect(document.activeElement).toBe(gap);
    gap.click();
    expect(onInspect).toHaveBeenCalledWith("2026-12-26", "stress");
    chart.querySelector("button")!.click();
    expect(onInspect).toHaveBeenLastCalledWith(date, "stress");
  });

  it("labels retained values and never compares them or any battery levels", () => {
    const days = eachDate("2026-12-14", date);
    const data = source(days.map(date => ({ ...row, date })));
    const dates = days.slice(7);
    render(<GarminRecoveryTrends {...data} dates={dates} onInspect={vi.fn()} />);
    expect(host.textContent?.match(/Prior 7 days/g)).toHaveLength(2);
    expect(text('[aria-label="Body Battery"]')).not.toContain("Prior");
    render(<GarminRecoveryTrends {...data} dates={dates} dayStatus={() => "retained"} onInspect={vi.fn()} />);
    expect(host.textContent).toContain("Retained readings may be stale");
    expect(host.textContent).toContain("86 / 100");
    expect(host.textContent).not.toContain("Prior 7 days");
  });
});
