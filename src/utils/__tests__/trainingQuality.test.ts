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
