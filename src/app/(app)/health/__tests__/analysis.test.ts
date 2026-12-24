import { describe, expect, it } from "vitest";
import { eachDate, periodRingProgress, RING_METRICS, type HealthGoalDoc } from "@/lib/ringMath";
import { attainment, previousDates, reportingPeriod, sleepDifference, change, duration, meanClock, reading, series, sleepClock, stats } from "../analysis";

function version(effectiveFrom: string, minutes: number, createdAt = 1): HealthGoalDoc {
  const h = minutes / 60;
  const days = { mon: h, tue: h, wed: h, thu: h, fri: h, sat: h, sun: h };
  return { effectiveFrom, createdAt, metrics: { sleep_total_hours: days, steps: days,
    move_calories: days, exercise_mins: days, stand_hours: days } };
}

describe("Health measurement integrity", () => {
  it("steps targets on each wake date and preserves distinct attainment denominators", () => {
    const goals = [version("2026-11-30",480,3), version("2026-10-08",450), version("2026-10-01",480),
      version("2026-11-30",420,2)];
    const dates = eachDate("2026-10-07","2026-11-30");
    const rows = new Map([["2026-10-08",{ date: "2026-10-08", sleep_total_hours: 7.5 }],
      ["2026-11-30",{ date: "2026-11-30", sleep_total_hours: 0 }]]);
    const points = series(rows, dates, "sleep_total_hours", goals);
    expect(points.map(p => p.goal)).toEqual([8, ...Array(53).fill(7.5), 8]);
    expect(stats(points)).toMatchObject({ count: 2, met: 1, average: 3.75 });
    expect(periodRingProgress(points.map(p => ({date:p.date,value:p.value ?? null})),
      goals, "sleep_total_hours", dates[0], dates[54])).toBeCloseTo(7.5/(16+53*7.5));
    expect([...RING_METRICS].sort()).toEqual(["exercise_mins","move_calories","sleep_total_hours","stand_hours","steps"]);
  });

  it("preserves measured bedtime and infers only with a qualified wake and awake interval", () => {
    const night = { date: "2026-10-28", sleep_end: new Date(2026,9,28,6,38).toISOString(),
      sleep_total_hours: 472/60, sleep_awake_mins: 31, nap_minutes: 90 };
    expect(sleepClock(night)).toMatchObject({ bed:"10:15 PM", inferred:true, start:new Date(2026,9,27,22,15) });
    expect(sleepClock({ ...night, sleep_start:new Date(2026,9,27,22,45).toISOString() }))
      .toMatchObject({ bed:"10:45 PM",inferred:false });
    expect(sleepClock({ ...night, sleep_awake_mins:undefined }).bed).toBeNull();
    expect(sleepClock({ ...night, sleep_end:"06:38" }).bed).toBeNull();
    expect(duration(reading(night,"sleep_total_hours")!)).toBe("7h 52m");
    expect(meanClock([new Date(2026,1,2,23,50),new Date(2026,1,4,0,10)])).toBe("12:00 AM");
  });

  it.each(["2026-03-08","2026-11-01"])("uses elapsed sleep at %s without shifting the stored wake day", date => {
    const wake = new Date(date+"T06:38:00");
    const record = { date, sleep_end:wake.toISOString(), sleep_total_hours:8, sleep_awake_mins:30 };
    expect(+wake - Number(sleepClock(record).start)).toBe(510*60000);
    expect(series(new Map([[date,record]]),[date],"sleep_total_hours",[])[0].date).toBe(date);
  });

  it("uses only paired eligible in-period body measurements in either unit and withholds future estimates", () => {
    const rows = new Map([
      ["2026-12-10", {date:"2026-12-10",weight_lbs:164,bmi:23.2,vo2_max:46.2}],
      ["2026-12-11", {date:"2026-12-11",bmi:32}],
      ["2026-12-12", {date:"2026-12-12",weight_lbs:190,bmi:28,vo2_max:99}],
    ]);
    const dates = eachDate("2026-12-10","2026-12-11");
    expect(stats(series(rows,dates,"weight_lbs",null,"kg")).average).toBeCloseTo(74.3891);
    expect(stats(series(rows,dates,"weight_lbs",null)).average).toBe(164);
    for (const unit of ["lb","kg"] as const) {
      expect(stats(series(rows,dates,"bmi",null,unit)).latest).toMatchObject({date:dates[0],value:23.2});
      expect(stats(series(rows,[dates[1]],"weight_lbs",null,unit)).count).toBe(0);
    }
    expect(stats(series(rows,dates,"vo2_max",null)).latest).toMatchObject({date:dates[0],value:46.2});
  });

  it("does not compare partial activity or missing nights", () => {
    const dates = eachDate("2026-12-09","2026-12-12");
    const rows = new Map(dates.map((date,i) => [date,{date,steps:i,sleep_total_hours:i+5}]));
    const current = dates.slice(2);
    expect(change(rows,series(rows,current,"steps",null),"steps",dates[3])).toBeUndefined();
    expect(change(rows,series(rows,current,"sleep_total_hours",null),"sleep_total_hours",dates[3])).toBe("+120 min vs prior 2d");
    rows.delete(dates[0]);
    expect(change(rows,series(rows,current,"sleep_total_hours",null),"sleep_total_hours",dates[3])).toBeUndefined();
  });
});

describe("Inclusive Health reporting", () => {
  it.each([
    ["today", "2026-12-12", 1], ["week", "2026-12-07", 6], ["7d", "2026-12-06", 7],
    ["30d", "2026-11-13", 30], ["60d", "2026-10-14", 60], ["90d", "2026-09-14", 90],
    ["ytd", "2026-01-01", 346],
  ] as const)("resolves %s through a historical local date", (key, start, length) => {
    const end = "2026-12-12";
    expect(reportingPeriod(key, end)).toEqual({ start, end });
    expect(eachDate(start, end)).toHaveLength(length);
    const previous = previousDates(start, length);
    expect(previous).toHaveLength(length);
    expect(previous.at(-1)! < start).toBe(true);
    if (key === "30d") expect(previous).toEqual(eachDate("2026-10-14", "2026-11-12"));
  });

  it.each([["2024-03-01","2024-02-24"], ["2026-03-10","2026-03-04"],
    ["2026-11-03","2026-10-28"], ["2027-01-02","2026-12-27"]])("crosses civil boundaries at %s", (end, start) => {
    expect(reportingPeriod("7d", end)).toEqual({start, end});
    expect(previousDates(end, 6)[0]).toBe(start);
  });

  it("limits archive and custom dates to their inclusive end", () => {
    const end = "2024-02-29";
    const rows = [{date:"2024-03-01"},{date:"invalid"}];
    expect(reportingPeriod("all", end, rows)).toBeNull();
    expect(reportingPeriod("all", end, [...rows,{date:end}])).toEqual({start:end,end});
    expect(reportingPeriod("custom",end,[],{start:end,end})).toEqual({start:end,end});
    expect(reportingPeriod("custom",end,[],{start:end,end:"2024-03-01"})).toBeNull();
  });

  it("distinguishes unavailable goals, measured zero and absent records", () => {
    const empty = series(new Map(), ["2026-11-29"], "sleep_total_hours", []);
    expect(stats(empty)).toMatchObject({count:0,average:undefined,averageGoal:undefined,difference:undefined});
    const missing = [{date:"2026-12-01",value:0,goal:undefined}];
    expect(stats(missing)).toMatchObject({count:1,average:0,goalCount:0,difference:undefined});
    expect(attainment(missing)).toBeUndefined();
    expect(sleepDifference()).toBe("Unavailable");
    expect(sleepDifference(-1.25)).toBe("1h 15m below goal");
    expect(sleepDifference(.5)).toBe("0h 30m above goal");
    expect(sleepDifference(0)).toBe("At goal");
  });

  it("reconciles measured nights and dated goals independently of the five historical rings", () => {
    const dates = eachDate("2026-11-13","2026-12-12");
    const goals = [version("2026-10-08",450),version("2026-11-30",480)];
    for (const goal of goals) {
      for (const field of RING_METRICS) {
        if (field === "sleep_total_hours") continue;
        const value = {steps:8000,move_calories:500,stand_hours:10,exercise_mins:30}[field];
        goal.metrics[field] = {mon:value,tue:value,wed:value,thu:value,fri:value,sat:value,sun:value};
      }
    }
    const rows = new Map(dates.map((date,i) => {
      const offset = 29 - i;
      return [date, {date, steps: offset ? 8200 + 100 * (offset % 4) : 3280, move_calories:580,
        exercise_mins:32, stand_hours:11, sleep_total_hours:offset === 2 ? 0 : offset === 3 ? undefined : 6.75 + (offset * 7 % 11) / 6}];
    }));
    const sleep = series(rows, dates, "sleep_total_hours", goals);
    const result = stats(sleep);
    expect(result).toMatchObject({met:12,count:29,goalCount:29});
    expect(result.averageGoal).toBeCloseTo(223.5 / 29);
    expect(result.difference).toBeCloseTo(result.average! - 223.5 / 29);
    expect(attainment(sleep)).toBeCloseTo(12/29);
    expect(duration(result.average!)).toBe("7h 19m");
    for (const field of RING_METRICS) {
      const days = dates.map(date => ({date,value:rows.get(date)?.[field] ?? null}));
      const progress = periodRingProgress(days,goals,field,dates[0],dates[29]);
      expect(Math.round(100 * progress)).toBe({move_calories:116,exercise_mins:107,stand_hours:110,steps:102,sleep_total_hours:92}[field]);
    }
  });

  it.each([145,150,154.9,155,155.1,160,0,undefined,NaN,Infinity])("characterizes the existing pound filter for %s", lbs => {
    const row = {date:"2026-12-12",weight_lbs:lbs,bmi:23.2};
    const eligible = lbs !== undefined && Number.isFinite(lbs) && lbs >= 155;
    expect(reading(row,"weight_lbs")).toBe(eligible ? lbs : undefined);
    expect(reading(row,"weight_lbs","kg")).toBe(eligible ? lbs! * .45359237 : undefined);
    expect(reading(row,"bmi")).toBe(eligible ? 23.2 : undefined);
    expect(reading({...row,weight_lbs:undefined, ...{weight_kg: (lbs ?? 0) * .45359237}},"weight_lbs","kg")).toBeUndefined();
  });
});
