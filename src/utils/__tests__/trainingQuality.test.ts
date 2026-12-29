import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import type { WorkoutOverride } from "@/types/workoutOverride";
import { HR_ZONE_MODEL_VERSION } from "../zones";
import { buildTrainingQuality } from "../trainingQuality";
import { selectEffectiveWorkouts } from "../selectActiveWorkouts";
import { resolveDisplayLoad } from "../trainingLoad";

const today = new Date(2026, 10, 4, 12);
const anchors = {maxHr:185,restingHr:55};
const cache = (seconds = [120,180,60,30,10]) => ({
  ...anchors, hrZoneModelVersion:HR_ZONE_MODEL_VERSION, thresholdPaceSecPerMile:null,
  computedAt:1, paceZones:[], hrZones:seconds.map((seconds,i)=>({zone:i+1,label:"",seconds,pct:0})),
});
const run = (changes: Partial<HealthWorkout> = {}) => ({
  workoutId:"a", startDate:new Date(2026,10,2,8), activityType:"running", isRunLike:true,
  durationSeconds:500, trainingLoadV2:42, avgHeartRate:null, zoneBreakdown:cache(), ...changes,
} as HealthWorkout);
const build = (...rows:HealthWorkout[]) => buildTrainingQuality(rows,anchors,today);

describe("eight local Monday weeks",()=>{
  it("returns eight empty rows and unknown summary metrics",()=>{
    const result = build();
    expect(result.weeks).toHaveLength(8);
    expect(result.weeks.every(w=>w.load===null)).toBe(true);
    expect(result).toMatchObject({totalLoad:null, easyShare:null, eligibleRuns:0, measuredRuns:0});
  });
  it("uses the local Monday on either side of the clock change",()=>{
    const report = build(run({startDate:new Date(2026,10,1,23,59)}),run());
    expect(report.weeks.slice(-2).map(w=>[w.weekStart,w.runs])).toEqual([["2026-10-26",1],["2026-11-02",1]]);
  });
  it("includes the first minute of the window but nothing earlier or future",()=>{
    expect(build(...[new Date(2026,8,13,23,59), new Date(2026,8,14), new Date(2026,10,4,13),
      new Date(2026,10,6)].map(startDate=>run({startDate}))).eligibleRuns).toBe(1);
  });
  it.each(["HIIT","Orangetheory","cycling"])("keeps %s out even with distance",activityType=>{
    expect(build(run({activityType,isRunLike:false,distanceMiles:5})).eligibleRuns).toBe(0);
  });
  it("keeps missing load separate from a measured zero",()=>{
    const missing = run({trainingLoadV2:null});
    expect(build(missing).totalLoad).toBeNull();
    expect(build(missing,run({trainingLoadV2:0})).weeks.at(-1)).toMatchObject({load:0,runsWithLoad:1,runs:2});
  });
  it("uses effective duration and the canonical fallback for load",()=>{
    const rows = selectEffectiveWorkouts([run({trainingLoadV2:null,avgHeartRate:150}),run({workoutId:"b"})],{
      a:{durationSecondsOverride:1200} as WorkoutOverride,b:{isExcluded:true} as WorkoutOverride});
    expect(build(...rows)).toMatchObject({eligibleRuns:1,eligibleSeconds:1200,totalLoad:resolveDisplayLoad(rows[0],185,55)});
  });
  it("maps by zone number independent of storage order",()=>{
    const zoneBreakdown = cache();
    zoneBreakdown.hrZones.reverse();
    expect(build(run({zoneBreakdown})).weeks.at(-1)).toMatchObject({easySeconds:300,moderateSeconds:60,hardSeconds:40});
  });
  it("weights easy share by measured seconds and exposes partial time",()=>{
    const result = build(run(),run({zoneBreakdown:cache([0,0,0,0,100])}),run({zoneBreakdown:undefined}));
    expect(result).toMatchObject({easyShare:0.6,measuredRuns:2,eligibleRuns:3,measuredSeconds:500,eligibleSeconds:1500});
  });
  it.each([{maxHr:184},{restingHr:56},{hrZoneModelVersion:1}])("rejects a stale zone basis %j",change=>{
    expect(build(run({zoneBreakdown:{...cache(),...change}}))).toMatchObject({easyShare:null,measuredRuns:0,eligibleRuns:1});
  });
  it.each([[1,2,3,4],[1,2,3,4,-1],[1,2,3,4,NaN],[0,0,0,0,0]])("withholds malformed or empty measured time %s",(...seconds)=>{
    expect(build(run({zoneBreakdown:cache(seconds)})).easyShare).toBeNull();
  });
  it("rejects a duplicated zone",()=>{
    const zoneBreakdown = cache();
    zoneBreakdown.hrZones[0].zone = 2;
    expect(build(run({zoneBreakdown})).measuredRuns).toBe(0);
  });
  it("counts published Garmin runs without zones as unmeasured",()=>{
    const published = run({sourceProvider:"garmin",publicationStatus:"published",zoneBreakdown:undefined,avgHeartRate:144});
    expect(build(published)).toMatchObject({eligibleRuns:1,measuredRuns:0,eligibleSeconds:500,totalLoad:resolveDisplayLoad(published,185,55)});
  });
  it("does not disqualify publication when valid zones are supplied",()=>{
    expect(build(run({publicationStatus:"published"})).measuredRuns).toBe(1);
  });
  it("omits withdrawn records",()=>{
    expect(build(run({publicationStatus:"withdrawn"})).eligibleRuns).toBe(0);
  });
});

describe("Training quality coverage parity", () => {
  it("preserves both clocks for excessive zone time and missing recorded duration", () => {
    const result = build(run({ durationSeconds: 200 }), run({ durationSeconds: NaN }), run({ durationSeconds: 0 }));
    expect(result).toMatchObject({ measuredSeconds: 1200, eligibleSeconds: 200, measuredRuns: 3, eligibleRuns: 3, easyShare: 0.75 });
  });

  it("keeps the approved 22-run example, including the load-only Dec 7 week", () => {
    // Offset from Nov 9, recorded minutes, V2 load, then measured band minutes.
    const examples = [
      [1,40,60,40,0,0], [3,50,126,19,16,12], [6,77,137,58,13,4],
      [8,41,60,41,0,0], [10,39,93], [13,85,156,63,15,3],
      [15,45,74,36,6,1], [18,33,47,33,0,0], [20,92,173,67,18,5],
      [22,45,68,45,0,0], [24,49,126,18,17,11], [27,81,137,73,7,1],
      [29,35,54], [32,40,62], [34,95,174],
      [36,44,61,44,0,0], [38,52,118,22,19,10], [41,88,166,61,18,5],
      [43,40,59,40,0,0], [45,45], [48,100,183,77,16,5], [50,42,63,42,0,0],
    ];
    const workouts = examples.map(([offset, minutes, load, easy, moderate, hard]) => run({
      workoutId: String(offset), startDate: new Date(2026, 10, 9 + offset, 8), durationSeconds: minutes * 60,
      trainingLoadV2: load ?? null, zoneBreakdown: easy === undefined ? undefined : cache([0, easy*60, moderate*60, hard*60, 0]),
    }));
    const report = buildTrainingQuality(workouts, anchors, new Date(2026, 11, 29, 12));
    expect(report).toMatchObject({ eligibleRuns: 22, measuredRuns: 17, totalLoad: 2197, eligibleSeconds: 75480, measuredSeconds: 58860 });
    expect(report.weeks[4]).toMatchObject({ weekStart: "2026-12-07", load: 290, measuredRuns: 0 });
    const totals = (["runsWithLoad", "easySeconds", "moderateSeconds", "hardSeconds"] as const)
      .map(key => report.weeks.reduce((sum, week) => sum + week[key], 0));
    expect(totals).toEqual([21, 46740, 8700, 3420]);
    expect(Math.round(report.easyShare! * 100)).toBe(79);
  });
});
