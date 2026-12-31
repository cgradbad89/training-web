import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { RunningPlan } from "@/types/plan";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { buildPlanAdherence, weekHitsMileageTarget } from "@/utils/planAdherence";
import { selectEffectiveWorkouts } from "@/utils/selectActiveWorkouts";
import { parseLocalDate, toLocalIsoDate, weekStart } from "@/utils/dates";
import { buildActualVsPlannedWeeks } from "@/utils/planActualTable";
import { reviewPlanSessions } from "@/utils/reporting/planInsightSessions";
import { extraRuns, mileageSeries, pairValues, reportSchedule, purposeMap } from "../planPresentation";
import { ActualTable, PlanProgress } from "../Execution";
import { Endurance } from "../Endurance";
import { JumpToSection } from "../JumpToSection";
import { Trends, distanceBands, storedWeek } from "../Training";
import { WeeklyPlanAdherenceChart } from "../WeeklyPlanAdherenceChart";
import { Overview } from "../Overview";
import { SessionsToReview } from "../SessionsToReview";
import { HR_ZONE_MODEL_VERSION } from "@/utils/zones";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const today = parseLocalDate("2026-11-04");
const plan: RunningPlan = {
  id: "p",
  startDate: "2026-10-26",
  name: "Autumn",
  status: "active",
  isActive: true,
  createdAt: "",
  updatedAt: "",
  weeks: [0, 1, 2].map((i) => ({
    weekNumber: i + 1,
    entries: [1, 3, 5, 7].map((d) => ({
      id: i + "-" + d,
      weekday: d,
      weekIndex: i,
      dayOfWeek: d - 1,
      runType: d === 7 ? "longRun" : "outdoor",
      workoutType: d === 7 ? "long" : "easy",
      distanceMiles: 5,
      notes: d === 3 ? "Exact  two spaces.\nLine two." : undefined,
      targetPaceSecondsPerMile: 500,
    })),
  })),
};
function run(day: number, distanceMiles: number, minutes = 40) {
  return {
    workoutId: "run-" + day,
    isRunLike: true,
    startDate: new Date(2026, 9, 26 + day, 10),
    distanceMiles,
    durationSeconds: minutes * 60,
    avgHeartRate: 140,
  } as HealthWorkout;
}
function calculate(actual: HealthWorkout[] = [], asOf = today, raceEnd: Date | null = null) {
  const adherence = buildPlanAdherence(plan, actual, { maxHr: 185, restingHr: 59, throughDate: weekStart(asOf) });
  const weeks = buildActualVsPlannedWeeks(plan, actual, asOf, raceEnd);
  return {
    adherence,
    weeks,
    series: mileageSeries(weeks, adherence, asOf, raceEnd, true),
    review: reviewPlanSessions(weeks, asOf, raceEnd, true),
    schedule: reportSchedule(weeks, asOf, raceEnd),
  };
}
describe("Plan execution", () => {
  it.each([
    [16.999, false],
    [17, true],
    [17.01, true],
    [20, true],
  ] as const)("applies the canonical threshold to %s of 20", (distance, met) =>
    expect(weekHitsMileageTarget(distance, 20)).toBe(met),
  );
  it("does not fail a zero-volume target", () => {
    const { adherence, weeks } = calculate();
    adherence.weeks[0].plannedMiles = 0;
    expect(mileageSeries(weeks, adherence, today, null, true)[0].state).toBe("No target");
  });
  it.each([
    [[6, 6, 6], "Target met", 3],
    [[4, 4, 4, 3], "Below target", 4],
  ] as const)("keeps session matches independent for %j", (distances, state, count) => {
    const { series, adherence, schedule } = calculate(distances.map((d, i) => run(i * 2, d)));
    expect(series[0].state).toBe(state);
    expect(adherence.weeks[0].completedRuns).toBe(count);
    expect(schedule.matched.length).toBe(count);
  });
  it("extends the schedule only, retaining a measured zero this week", () => {
    const { series, adherence, schedule } = calculate();
    expect(adherence.weeks).toHaveLength(2);
    expect(series.map((p) => [p.actual, p.state])).toEqual([
      [0, "Below target"],
      [0, "Partial"],
      [null, "Scheduled"],
    ]);
    expect(schedule.remaining).toHaveLength(7);
    expect(schedule.distance(schedule.remaining)).toBe(35);
    expect(schedule.missed.every((r) => r.date < today)).toBe(true);
  });
  it("keeps DST calendar dates local at the Sunday boundary", () => {
    const { weeks } = calculate();
    expect(weeks.map((w) => toLocalIsoDate(w.start))).toEqual(["2026-10-26", "2026-11-02", "2026-11-09"]);
  });
  it("preserves a historical race cutoff even with a later scheduled week", () => {
    const { series, schedule, review } = calculate([], today, parseLocalDate("2026-11-01"));
    expect(series.map((p) => p.actual)).toEqual([0, null, null]);
    expect(schedule.scheduled).toHaveLength(4);
    expect(review.pending).toHaveLength(0);
  });
  it("shows an upcoming plan without inventing completed weeks", () => {
    const { series, schedule } = calculate([], parseLocalDate("2026-10-01"));
    expect(series.every((w) => w.actual === null)).toBe(true);
    expect(schedule.elapsed).toHaveLength(0);
    expect(schedule.remaining).toHaveLength(12);
  });
  it("does not count a completed plan twice", () => {
    const { schedule } = calculate([run(2, 5)], parseLocalDate("2026-12-01"));
    expect(schedule.elapsed).toHaveLength(12);
    expect(schedule.matched).toHaveLength(1);
    expect(schedule.remaining).toHaveLength(0);
  });
  it("keeps bonus mileage out of matched distance and weighted pace", () => {
    const all = [run(0, 5, 40), run(2, 3, 30), run(4, 5, 40), run(6, 5, 40), run(1, 2, 30)];
    const { series, weeks } = calculate(all);
    expect(series[0].actual).toBe(20);
    expect(weeks[0].actualDistanceTotal).toBe(18);
    expect(weeks[0].actualPaceAvgSecPerMile).toBe(500);
    const purpose = purposeMap(plan, weeks);
    expect(extraRuns(series[0], all, new Set(purpose.keys()))).toEqual([all[4]]);
    expect(purpose.has("run-1")).toBe(false);
  });
  it("retains adjacent-day and distinct same-day matches", () => {
    const custom = {
      ...plan,
      weeks: [
        { weekNumber: 1, entries: [plan.weeks[0].entries[0], { ...plan.weeks[0].entries[0], id: "second" }] },
      ],
    };
    const rows = buildActualVsPlannedWeeks(custom, [run(0, 5), run(1, 3)], today)[0].rows;
    expect(new Set(rows.map((r) => r.workoutId))).toEqual(new Set(["run-0", "run-1"]));
    expect(rows.map((r) => r.status).sort()).toEqual(["met", "partial"]);
  });
  it("honors exclusions, correction and identity suppression", () => {
    const actual = selectEffectiveWorkouts(
      [run(0, 4), run(2, 4), run(3, 4)],
      { "run-0": { distanceMilesOverride: 5 }, "run-2": { isExcluded: true } } as Record<string, WorkoutOverride>,
      new Set(["run-3"]),
    );
    expect(calculate(actual).series[0].actual).toBe(5);
  });
  it("separates earlier, current, pending and long-run evidence", () => {
    const { review, weeks } = calculate([run(7, 2)]);
    const html = renderToStaticMarkup(
      <SessionsToReview
        review={review}
        completeHistory
        activityReady
        earlierOpen={false}
        onToggleEarlier={() => {}}
        onSelect={() => {}}
        plan={plan}
        today={today}
        cutoff={null}
        current={weeks[1]}
      />,
    );
    expect(html.indexOf("Partial match")).toBeLessThan(html.indexOf("Earlier exceptions"));
    expect(html).toContain("Pending today");
    expect(html).toContain("Upcoming long runs (1)");
    expect(html).toContain("Exact  two spaces.\nLine two.");
    expect(html).not.toContain("<details open");
  });
  it("moves focus by arrow and invokes the requested week only on activation", async () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const root = createRoot(mount),
      select = vi.fn();
    try {
      await act(async () => root.render(<WeeklyPlanAdherenceChart data={calculate().series} onWeek={select} />));
      const buttons = mount.querySelectorAll("button");
      await act(async () => {
        buttons[1].focus();
        buttons[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      });
      expect(document.activeElement).toBe(buttons[2]);
      expect(select).not.toHaveBeenCalled();
      buttons[2].click();
      expect(select).toHaveBeenCalledWith(2);
    } finally {
      await act(async () => root.unmount());
      mount.remove();
    }
  });
});
describe("Measurement display", () => {
  it.each([
    [500, 493, "faster"],
    [500, 510, "slower"],
    [500, 500.5, null],
    [500, null, null],
  ] as const)("keeps signed pace direction for %s vs %s", (p, a, direction) =>
    expect(pairValues(p, a, true, true).direction).toBe(direction),
  );
  it("adds precision when a significant difference would appear contradictory", () => {
    expect(pairValues(5.01, 4.951, false, true).pair).toBe("5.01 / 4.95");
    expect(pairValues(500.4, 499.6, true, true).pair).toBe("8:20.4 / 8:19.6");
  });
  it("retains sub-mile exclusions and exact band boundaries", () => {
    expect(
      distanceBands([0.999, 1, 2.99, 3, 5.99, 6].map((d, i) => run(i, d))).map((b) =>
        b.map((r) => r.distanceMiles),
      ),
    ).toEqual([[1, 2.99], [3, 5.99], [6]]);
  });
  it("does not mix stored load methods, measured zero or stale zones", () => {
    const anchors = { maxHr: 185, restingHr: 59 };
    const summary = storedWeek(
      [
        {
          ...run(0, 4),
          trainingLoadV2: 0,
          trainingLoadMethod: "streamed",
          zoneBreakdown: { ...anchors, hrZoneModelVersion: HR_ZONE_MODEL_VERSION - 1, hrZones: [] },
        },
        { ...run(1, 3), trainingLoadV2: 24, trainingLoadMethod: "avg-hr-fallback" },
        run(2, 3),
      ] as HealthWorkout[],
      anchors,
    );
    expect(summary.loads.map((l) => [l.count, l.value])).toEqual([
      [1, 0],
      [1, 24],
    ]);
    expect(summary.covered).toBe(0);
    expect(storedWeek([], anchors).loads[0].value).toBeNull();
  });
  it("keeps results distinct from current estimates on a past race", () => {
    const html = renderToStaticMarkup(
      <Overview
        race={{
          id: "r",
          name: "Test race",
          raceDate: "2000-11-01",
          raceDistance: "halfMarathon",
          createdAt: "",
          isActive: false,
          result: "1:45:00",
        }}
        label="Half"
        distance={13.109}
        goal={6000}
        remember={() => {}}
      />,
    );
    expect(html).toContain("1:45:00");
    expect(html).toContain("No historical forecast supplied");
    expect(html).not.toContain("Current half");
  });
});

describe("Race overview and qualification", () => {
  type Props = React.ComponentProps<typeof Overview>;
  const race: Props["race"] = {
    id: "r",
    name: "Autumn Half",
    raceDate: "2099-11-01",
    raceDistance: "halfMarathon",
    createdAt: "",
    isActive: true,
    targetPaceSecondsPerMile: 444,
  };
  const models = {
    calculated: "Dec 12, 2026",
    goal: 5821,
    current: { finishMinutes: 98, paceSecondsPerMile: 449 },
    hybrid: { version: "experimental-hybrid-hm-v1.1", status: "provisional", confidence: "low", minutes: 97 },
    forecast: { version: "experimental-raceday-forecast-v2", status: "provisional", minutes: 99 },
  } as Props["models"];
  function view(props: Partial<Props>) {
    return renderToStaticMarkup(
      <Overview
        race={race}
        label="Half"
        distance={13.109}
        goal={5821}
        models={models}
        remember={() => {}}
        {...props}
      />,
    );
  }

  it("keeps metric notes and recording links in the descriptions of their terms", () => {
    const runs = [run(0, 5)];
    const { weeks, series } = calculate(runs);
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <>
        <PlanProgress
          {...{ plan, weeks, series, today, runs }}
          cutoff={null}
          canReportMileage
          completeHistory
          activityReady
          remember={() => {}}
          onWeek={() => {}}
        >
          {null}
        </PlanProgress>
        <Trends runs={runs} range="This plan" longRuns={[]} remember={() => {}} />
      </>,
    ) + [
      view({}),
      view({ race: { ...race, raceDistance: "10K" } }),
      view({ models: undefined }),
      view({ models: undefined, legacy: { seconds: 6000, confidence: "High", count: 8, r2: 0.95 } }),
      view({ race: { ...race, raceDate: "2000-10-01", actualRunId: "run" }, recording: "run" }),
    ].join("");

    expect(host.querySelectorAll("dl")).toHaveLength(7);
    for (const group of host.querySelectorAll("dl > div")) {
      expect(Array.from(group.children, (child) => child.tagName).join(" ")).toMatch(/^DT( DD)+$/);
    }
    expect(host.querySelector('dd a[href="/runs/run"]')?.textContent).toBe("View run");
    expect(host.querySelector("#plan-progress dd small")?.textContent).toContain("Closed weeks");
    expect(host.querySelector("#trends dd small")?.textContent).toContain("Oct 26");
  });

  it("keeps official, secondary and future values separate and compares only the forecast to goal", () => {
    const html = view({ race: { ...race, linkedPlanId: "p" } });
    expect(html).toMatch(/Current estimate.*~1:38.*Official v2 · Experimental.*forecast.*v2.*~1:39/);
    expect(html).toMatch(
      /<details[^>]*>.*Other estimates.*Hybrid v1.1.*~1:37.*provisional.*low confidence.*experimental/,
    );
    expect(html).toContain("~2 min over goal");
    expect(html).toContain("Goal race");
  });

  it.each([99, 108])("distinguishes a %i minute current estimate from the 99 minute forecast", (minutes) => {
    const html = view({ models: { ...models!, current: { ...models!.current!, finishMinutes: minutes } } });
    expect(html).toContain(minutes === 99 ? "~1:39" : "~1:48");
    expect(html).toMatch(/Current estimate.*Race-day forecast.*~1:39.*Provisional/);
    expect(html.match(/~1:39/g)).toHaveLength(minutes === 99 ? 2 : 1);
  });
  it("shows a provisional forecast without a goal difference when the goal is absent", () => {
    const html = view({ goal: null, models: { ...models!, goal: null } });
    expect(html).toMatch(/Not set.*~1:39.*Provisional/);
    expect(html).not.toMatch(/over goal|under goal/);
  });
  it("keeps a missing primary explicit instead of substituting Hybrid", () => {
    expect(view({ models: { ...models!, current: null } })).toMatch(
      /Current estimate.*Evidence unavailable.*Other estimates.*Hybrid/,
    );
  });
  it("keeps a race without a linked plan navigable when the forecast is withheld", () => {
    const html = view({ models: { ...models!, forecast: null } });
    expect(html).toContain("/races#race-r");
    expect(html).toContain("Withheld");
    expect(html).not.toContain("over goal");
  });

  it("does not compare a current half estimate to a 10K target", () => {
    const html = view({
      race: { ...race, raceDistance: "10K" },
      distance: 6.214,
      label: "10K",
      models: { ...models!, forecast: null, goal: 2759 },
    });
    expect(html).toMatch(/Current estimate · 10K.*Unavailable.*<details.*Half marathon only.*Official v2/);
    expect(html.split("<details")[0]).not.toContain("~1:38");
    expect(html).not.toMatch(/over goal|under goal/);
  });

  it("withholds result differences when a linked recording has a different distance", () => {
    const html = view({
      race: {
        ...race,
        raceDate: "2000-10-01",
        actualRunId: "run",
        actualRunDistanceMiles: 5,
        actualRunDurationSeconds: 2250,
      },
      recording: "run",
    });
    expect(html).toContain("/runs/run");
    expect(html).not.toContain("Result vs goal");
  });

  it("labels a legacy fit separately with the numerical display off", () => {
    const html = view({ models: undefined, legacy: { seconds: 6000, confidence: "High", count: 8, r2: 0.95 } });
    expect(html).toContain("Legacy Riegel");
    expect(html).toContain("7:38 /mi");
    expect(html).toContain("8 efforts");
    expect(html).not.toMatch(/Official v2|Hybrid|Race-day forecast/);
  });
});

describe("Compact comparison", () => {
  const actual = [run(0, 4, 40), run(2, 5, 40)];
  const weeks = calculate(actual).weeks;
  function table(expanded: number[]) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <ActualTable
        plan={plan}
        today={today}
        weeks={weeks}
        expanded={new Set(expanded)}
        toggle={() => {}}
        cutoff={null}
        completeHistory
        activityReady
        canReportMileage
        remember={() => {}}
        byId={new Map(actual.map((r) => [r.workoutId, r]))}
      />,
    );
    return host;
  }
  it("keeps the weekly summary controls and the planned / actual labels available", () => {
    const host = table([1]);
    expect(host.querySelectorAll("[data-week] button")).toHaveLength(3);
    expect(host.querySelector("tr[aria-current=date] button")?.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("table")?.getAttribute("aria-label")).toMatch(/Planned \/ actual/);
    expect(host.querySelector('[data-week="0"]')?.textContent).toContain("2/4 matched");
  });
  it("exposes partial distance, signed pace, HR, and recording separately from the prescription", () => {
    const r = table([0, 1]).querySelector('tr[data-activity-return="plan-session:0:0-1"]')!;
    expect(r.textContent).toMatch(/Partial match.*5.0 \/ 4.0.*−1.0.*8:20 \/ 10:00.*\+1:40 slower.*140 bpm/);
    expect(r.querySelector("a")?.getAttribute("href")).toBe("/runs/run-0");
    expect(r.querySelector("details a")?.getAttribute("href")).toBe("/plans?calendar=2026-10-26");
    expect(r.querySelector("summary a")).toBeNull();
  });
  it("retains exact notes, missed evidence and multiple open weeks", () => {
    const host = table([0, 1, 2]);
    expect(host.querySelectorAll("[aria-expanded=true]")).toHaveLength(3);
    expect(host.querySelector('tr[data-activity-return="plan-session:0:0-3"] details')?.textContent).toContain(
      "Exact  two spaces.\nLine two.",
    );
    expect(host.textContent).toContain("No recorded run matched this prescription.");
  });
  it("shows no recording or invented actual in a future week", () => {
    const r = table([2]).querySelector("tr[data-activity-return]")!;
    expect(r.textContent).toMatch(/Upcoming.*5.0 \/ —.*8:20 \/ —/);
    expect(r.querySelector('a[href^="/runs/"]')).toBeNull();
  });
});

describe("Endurance evidence", () => {
  const raceEnd = parseLocalDate("2026-11-08");
  function endurance(
    actual: HealthWorkout[],
    date = today,
    cutoff: Date | null = null,
    linked = true,
    safe = true,
  ) {
    const weeks = buildActualVsPlannedWeeks(plan, actual, date, cutoff);
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <Endurance
        schedule={
          linked ? { plan, weeks, today: date, cutoff, canReportMileage: safe, onSelect: () => {} } : undefined
        }
        recorded={distanceBands(actual)[2]}
        remember={() => {}}
      />,
    );
    return host;
  }
  it("keeps an empty endurance destination without inventing a prescription or recording", () => {
    const host = endurance([run(0, 3)], today, null, false);
    expect(host.querySelector("h3")?.textContent).toBe("Endurance");
    expect(host.textContent).toContain("No recorded runs of 6+ miles");
    expect(host.querySelector("a,button")).toBeNull();
  });
  it("links an explicitly matched long run below the six-mile band", () => {
    const host = endurance([run(6, 5)]);
    expect(host.querySelector("li a")?.getAttribute("href")).toBe("/runs/run-6");
    expect(host.textContent).toContain("Matched");
    expect(host.textContent).not.toContain("Latest run of 6+ mi");
  });
  it("keeps a partial match even if a different recording is longer", () => {
    const host = endurance([run(6, 3), run(0, 9)]);
    expect(host.querySelector("li")?.textContent).toContain("Partial");
    expect(host.querySelector("li")?.textContent).toContain("3 mi");
    expect(host.textContent).toContain("Other session");
  });
  it("does not fill a missed Sunday with an additional long recording", () => {
    const host = endurance([run(0, 5), run(1, 8), run(2, 5)]);
    expect(host.querySelector("li")?.textContent).toContain("Missed");
    expect(host.querySelector("li")?.querySelector("a")).toBeNull();
    expect(host.textContent).toContain("Additional");
    expect(host.querySelector('a[data-activity-return="long-run-1"]')).toBeTruthy();
  });
  it("keeps today pending and later sessions upcoming", () => {
    const host = endurance([], raceEnd);
    expect(host.textContent).toMatch(/Missed.*Pending.*Upcoming/);
  });
  it("caps a completed schedule at the historical race", () => {
    const host = endurance([], parseLocalDate("2026-12-01"), raceEnd);
    expect(host.querySelectorAll("li")).toHaveLength(2);
    expect(Array.from(host.querySelectorAll("li button"), (button) => button.textContent)).toEqual([
      "Nov 1",
      "Nov 8",
    ]);
    expect(host.textContent).not.toMatch(/Next long run|Longest remaining/);
  });
  it("shows future prescriptions without any actuals", () => {
    const host = endurance([], parseLocalDate("2026-10-01"));
    expect(host.textContent).toMatch(/Next long run.*Nov 1.*Longest remaining/);
    expect(host.textContent).not.toMatch(/Missed|Matched/);
    expect(host.querySelectorAll("a")).toHaveLength(0);
  });
  it("selects the longest remaining prescription independently of next", () => {
    const { weeks } = calculate();
    weeks[2].rows[3].plannedDistanceMiles = 12;
    const html = renderToStaticMarkup(
      <Endurance
        schedule={{ plan, weeks, today, cutoff: null, canReportMileage: true, onSelect: () => {} }}
        recorded={[]}
        remember={() => {}}
      />,
    );
    expect(html).toMatch(/Next long run.*Nov 8 · 5 mi.*Longest remaining.*Nov 15 · 12 mi/);
  });
  it("shows only dated recordings without a linked plan", () => {
    const host = endurance([run(6, 7), run(0, 9)], today, null, false);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/runs/run-6");
    expect(host.textContent).not.toMatch(/Next long run|Additional|Matched/);
  });
  it("separates evidence when membership is unsafe", () => {
    const host = endurance([run(6, 7)], today, null, true, false);
    expect(host.textContent).toContain("Assignments need review");
    expect(host.querySelector('[data-activity-return="paired-run-6"]')).toBeNull();
    expect(host.querySelector('[data-activity-return="long-run-6"]')).toBeTruthy();
  });
  it("withholds unknown distances without substituting zero", () => {
    const html = renderToStaticMarkup(
      <Trends runs={[run(6, NaN)]} range="This plan" longRuns={[]} remember={() => {}} />,
    );
    expect(html).toContain("Recorded distances unavailable");
    expect(html).not.toMatch(/NaN|0 mi/);
  });
});

describe("Jump to section", () => {
  it("offers only supplied sections, respects Escape and reveals evidence without history mutation", async () => {
    const mount = document.createElement("div");
    document.body.append(mount);
    const root = createRoot(mount);
    const before = history.length;
    try {
      await act(async () =>
        root.render(
          <>
            <JumpToSection sections={["overview", "prediction-evidence"]} />
            <section id="prediction-evidence">
              <h2>Evidence</h2>
              <details data-disclosure="models">
                <summary>Models</summary>
              </details>
            </section>
          </>,
        ),
      );
      const menu = mount.querySelector("details")!;
      expect(menu.querySelectorAll("button")).toHaveLength(2);
      expect(menu.textContent).not.toContain("Plan progress");
      menu.open = true;
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(menu.open).toBe(false);
      expect(document.activeElement).toBe(menu.querySelector("summary"));
      menu.open = true;
      mount.querySelectorAll("button")[1].click();
      expect(document.activeElement).toBe(mount.querySelector("h2"));
      expect(mount.querySelector("section details")?.hasAttribute("open")).toBe(true);
      expect(history.length).toBe(before);
    } finally {
      await act(async () => root.unmount());
      mount.remove();
    }
  });
});
