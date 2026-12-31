// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveDisplayLoad, computeTrainingLoadV2, hasCurrentStoredLoad } from "@/utils/trainingLoad";
import { displaySplitHr } from "@/utils/garminSplitHr";
import { garminSplitHrEnabled } from "@/utils/garminSplitHrGate";
import { activeMileDisplay, activeMileMethod, activeMileMinimum, maximumPairMs } from "@/utils/garminActiveMile";
import { projectComplete } from "@/utils/normalizedWorkoutDetail";
import { computeMileSplitWindows } from "@/utils/mileSplits";
import { reviewActiveMiles } from "../garminActiveMileReview.server";
import { deriveGarminHrDrift } from "../d27HrDrift.server";
import { deriveGarminZones } from "../d27HrZones.server";
import { deriveMetrics } from "../d27Metrics.server";
import { splitRecording } from "./splitRecording";

const one = { seconds: 600, miles: 1 };
const three = { seconds: 1800, miles: 3 };
const state = { verified: true, edited: false, excluded: false };
type Fixture = ReturnType<typeof splitRecording>;
function proof(f: Fixture, minimum: 90 | 95 = 95) {
  return reviewActiveMiles(f.summary, f.summary, f.detail, f.projection, false, minimum);
}
function result(f: Fixture, minimum: 90 | 95 = 95) {
  const data = proof(f, minimum);
  if (data.method !== activeMileMethod) throw Error(JSON.stringify(data));
  // The old 90% simulation remains a detached arithmetic comparison only.
  const view = minimum === 90 ? activeMileDisplay(data, f.windows)! : displaySplitHr(
    f.run, f.run, { ...f.projection, splitHeartRate: data }, f.windows, { ...state, activeMinimum: minimum });
  return { data, view, averages: view.splits.map(s => s.avgBpm === undefined ? null : Math.round(s.avgBpm)) };
}
const long = { seconds: 3600, miles: 6, stepMs: 5000, read: (t: number) => t < 1800000 ? 140 : 154 };
const metrics = (f: Fixture) => ({
  zones: deriveGarminZones(f.run, f.detail), load: deriveMetrics(f.summary, { detail: f.detail })?.load,
  drift: deriveGarminHrDrift(f.run, f.detail),
});

describe("simulated active-mile policies on the same recording", () => {
  it("uses the approved gate and preserves 10.01 miles, ten pace rows and eleven independent laps", () => {
    const f = splitRecording();
    const before = JSON.stringify(f), saved = metrics(f);
    expect(garminSplitHrEnabled()).toBe(true);
    expect(activeMileMinimum).toBe(95);
    expect(maximumPairMs).toBe(30_000);
    for (const minimum of [90, 95] as const) {
      const { view, averages } = result(f, minimum);
      expect(averages).toEqual([120, 123, 126, 129, 132, 135, 138, 141, 144, 147]);
      expect(view.splits.map(({ mile, paceSecPerMile, isPartial, segmentMiles }) =>
        ({ mile, paceSecPerMile, isPartial, segmentMiles }))).toEqual(f.windows.map(w => w.split));
    }
    expect(f.detail.laps).toHaveLength(11);
    expect(f.detail.laps[0].avgHeartRate).toBe(175);
    expect(f.projection.mileHR.status).toBe("unavailable");
    expect(JSON.stringify(f)).toBe(before);
    expect(metrics(f)).toEqual(saved);
    expect(result(splitRecording({ read: () => undefined })).averages).toEqual(Array(10).fill(null));
  });

  it.each([[4, 95, 150, 150], [5, 94, 150, null], [9, 90, 150, null], [10, 89, null, null]] as const)(
    "qualifies before rounding with %i missing records", (miss, percent, at90, at95) => {
      const f = splitRecording({ ...one, read: t => t >= 60000 && t < 60000 + miss * 6000 ? undefined : 150 });
      const a = result(f, 90), b = result(f, 95);
      expect(a.data.rows[0]).toMatchObject({ activeMs: 600000, coveredMs: percent * 6000 });
      expect(b.data.rows[0].coveredMs).toBe(a.data.rows[0].coveredMs);
      expect(a.averages).toEqual([at90]);
      expect(b.averages).toEqual([at95]);
      expect(a.view.issues).toEqual([percent + "% covered"]);
    });

  it("uses preceding HR only on observed time, never lap, pause or final HR", () => {
    const f = splitRecording({ ...three, stops: [0, 720000, 780000, 1800000], paused: 60,
      read: t => t > 720000 && t < 780000 || t === 1800000 ? 210 : 137 });
    const { data, averages } = result(f);
    expect(averages).toEqual([137, 137, 137]);
    expect(data.rows[1].activeMs).toBeCloseTo(540000, -1);
    expect(data.rows[1].coveredMs).toBe(data.rows[1].activeMs);
    expect(metrics(f).zones).toMatchObject({ coveredMs: 1740000 });
    expect(metrics(f).drift).toMatchObject({ reason: "pause" });
  });

  it("does not credit active fragments on a straddling pair or corrupt adjacent miles", () => {
    const f = splitRecording({ ...three, stops: [0, 721000, 781000, 1800000], paused: 60 });
    const { data, averages } = result(f);
    expect(averages).toEqual([120, 123, 126]);
    const middle = data.rows[1];
    expect(middle.activeMs - middle.coveredMs).toBeCloseTo(6000, 2);
    expect(metrics(f).zones).toMatchObject({ coveredMs: 1734000 });
  });

  it("preserves unaffected miles on both sides of a full stopped window", () => {
    const f = splitRecording({ ...three, stops: [0, 594000, 1206000, 1800000], paused: 612 });
    expect(result(f).averages).toEqual([120, null, 126]);
    expect(result(f).view.issues?.[1]).toBe("Paused");
  });

  it("retains a real GPS hole as a local break even with otherwise complete HR", () => {
    const f = splitRecording(three);
    delete f.detail.records[150].latDeg;
    delete f.detail.records[150].lonDeg;
    f.detail.coverage.gps.validCount--;
    f.projection = projectComplete(f.detail, []);
    if (f.projection.geometry.status !== "available") throw Error();
    f.windows = computeMileSplitWindows(f.projection.geometry.values, f.run.distanceMiles);
    const r = result(f);
    const detached = activeMileDisplay(r.data, f.windows)!;
    expect(detached.splits.map(s => s.avgBpm && Math.round(s.avgBpm))).toEqual([120, undefined, 126]);
    expect(detached.issues?.[1]).toBe("GPS gap");
    // A detached proof cannot override the route's disconnected-geometry hold.
    expect(r.averages).toEqual([null, null, null]);
  });

  it("rejects an unobserved mile crossing, but allows a measured 30-second interval", () => {
    const times = Array.from({ length: 61 }, (_, i) => 30000 * i);
    const complete = splitRecording({ ...three, times });
    expect(result(complete).averages).toEqual([120, 123, 126]);
    const gap = splitRecording({ ...three, times: times.filter(t => t !== 600000) });
    const r = result(gap);
    const detached = activeMileDisplay(r.data, gap.windows)!;
    expect(detached.splits.map(s => s.avgBpm && Math.round(s.avgBpm))).toEqual([undefined, undefined, 126]);
    expect(detached.issues?.slice(0, 2)).toEqual(["GPS gap", "GPS gap"]);
    expect(r.averages).toEqual([null, null, null]);
  });

  it("drops a 30,001 ms pair without filling the interval and weights irregular time", () => {
    const times = Array.from({ length: 20 }, (_, i) => [i * 30000, i * 30000 + 1000]).flat().concat(600000);
    expect(result(splitRecording({ ...one, times, read: t => t % 30000 ? 160 : 100 })).averages).toEqual([158]);
    const irregular = Array.from({ length: 21 }, (_, i) => i * 30000 + (i === 10 ? 1 : 0));
    const f = splitRecording({ ...one, times: irregular });
    expect(metrics(f).zones).toMatchObject({ coveredMs: 600000 });
    expect(result(f, 90).data.rows[0].coveredMs).toBe(569999);
    expect(result(f, 95).averages).toEqual([null]);
    expect(result(f, 90).data.rows[0].bpm).toBe(120);
    expect(result(f, 90).averages).toEqual([120]);
  });

  it("denies edits, exclusions, poor raw coverage, uncertain timing and corrupt proofs", () => {
    const f = splitRecording(one);
    expect(reviewActiveMiles(f.summary, f.summary, f.detail, f.projection, true, 95)).toMatchObject({ reason: "corrected" });
    expect(reviewActiveMiles(f.summary, { ...f.summary, publicationRevision: 9 }, f.detail, f.projection, false, 95))
      .toMatchObject({ reason: "detail" });
    expect(proof(splitRecording({ ...one, rawScale: 0.91 }), 90)).toMatchObject({ reason: "short" });
    expect(proof(splitRecording({ ...one, stops: [0] }))).toMatchObject({ reason: "pause" });
    const { data } = result(f);
    const projection = { ...f.projection, splitHeartRate: data };
    for (const flag of [{ verified: false }, { excluded: true }, { edited: true }]) {
      expect(displaySplitHr(f.run, f.run, projection, f.windows, { ...state, activeMinimum: 95, ...flag }).splits[0].avgBpm).toBeUndefined();
    }
    for (const change of [{ coveredMs: 1 }, { startMs: 0 }, { bpm: 0 }, { starts: 1 }, { gpsBreak: true }]) {
      const corrupt = { ...data, rows: [{ ...data.rows[0], ...change }] };
      expect(displaySplitHr(f.run, f.run, { ...projection, splitHeartRate: corrupt }, f.windows, { ...state, activeMinimum: 95 }).splits[0].avgBpm)
        .toBeUndefined();
    }
  });
});

describe("strict timing parity and offline bounds", () => {
  it.each([-1001, -1000, -493, 0, 493, 1000, 1001])("distinguishes the final sample and timer at %i ms", ms => {
    const timer = splitRecording({ ...long, stopMs: ms });
    const isolated = metrics(timer);
    if (ms === 0) expect(result(timer).averages).toHaveLength(6);
    else expect(proof(timer)).toMatchObject({ reason: Math.abs(ms) > 1000 ? "pause" : "timer" });
    expect(isolated.load?.method).toBe(Math.abs(ms) <= 1000 ? "streamed" : undefined);
    if (ms > 1000) {
      expect(() => splitRecording({ ...long, lastMs: ms })).toThrow(/clock/);
      return;
    }
    const sample = splitRecording({ ...long, lastMs: ms });
    const saved = metrics(sample);
    if (ms === 0) expect(result(sample).averages).toHaveLength(6);
    else expect(proof(sample)).toMatchObject({ reason: ms > 0 ? "timing" : "short" });
    expect(saved.load?.method).toBe(ms > 0 ? undefined : "streamed");
    expect(saved.zones).toMatchObject(ms > 0 ? { reason: "timing" } : { coveredMs: 3600000 + ms });
    expect(saved.drift).toMatchObject(ms > 0 ? { reason: "timing" } : { driftPct: 10 });
    expect(sample.detail.records.at(-1)?.tMs).toBe(+sample.run.endDate + ms);
  });

  it("compares separate synthetic recordings without clipping, modifying or extrapolating the original", () => {
    const overrun = splitRecording({ ...long, lastMs: 493 });
    const before = JSON.stringify(overrun);
    const shorter = splitRecording({ ...long, times: Array.from({ length: 720 }, (_, i) => i * 5000) });
    expect(proof(shorter)).toMatchObject({ reason: "short" });
    expect(metrics(shorter)).toMatchObject({ load: { method: "streamed" }, zones: { coveredMs: 3595000 }, drift: { driftPct: 10 } });
    const negative = splitRecording({ ...long, read: t => t < 1800000 ? 150 : 135 });
    expect(metrics(negative).drift).toMatchObject({ driftPct: -10 });
    expect(metrics(overrun).load).toBeUndefined();
    expect(hasCurrentStoredLoad(overrun.run, 185, 60)).toBe(false);
    const baseline = computeTrainingLoadV2(3600, 101, 185, 60, "running");
    expect(baseline).toBeGreaterThan(0);
    expect(resolveDisplayLoad(overrun.run, 185, 60)).toEqual(baseline);
    expect(resolveDisplayLoad({ ...overrun.run, avgHeartRate: null }, 185, 60)).toBeNull();
    expect(JSON.stringify(overrun)).toBe(before);
  });
});

describe("release evidence checks", () => {
  it("retains the fractional pace window, excludes a short tail and never divides by that tail", () => {
    for (const [miles, count] of [[2.01, 2], [2.25, 3]]) {
      const f = splitRecording({ miles, seconds: Math.round(miles * 600), rawScale: 0.97, read: () => 144 });
      const r = result(f);
      expect(r.averages).toEqual(Array(count).fill(144));
      expect(r.view.splits.at(-1)?.isPartial).toBe(count === 3);
      expect(r.view.splits.map(s => s.paceSecPerMile)).toEqual(f.windows.map(w => w.split.paceSecPerMile));
    }
  });
  it("rejects plausible but inconsistent values and proof clocks", () => {
    const f = splitRecording(one);
    const { data } = result(f);
    const show = () => displaySplitHr(f.run, f.run, { ...f.projection, splitHeartRate: data },
      f.windows, { ...state, activeMinimum: 95 }).splits[0].avgBpm;
    const saved = data.rows[0];
    for (const change of [{ bpm: 175 }, { starts: 4 }, { starts: 101 }, { coveredMs: 570000 },
      { activeMs: 599999, coveredMs: 599999 }, { coveredMs: 0, bpm: null }]) {
      data.rows[0] = { ...saved, ...change };
      expect(show()).toBeUndefined();
    }
    data.rows[0] = saved;
    expect(show()).toBe(120);
    f.projection.hrStream = { status: "unavailable" };
    expect(show()).toBeUndefined();
  });
  it("rejects fabricated pause time even when the per-row minimum would be met", () => {
    const f = splitRecording({ ...three, stops: [0, 720000, 780000, 1800000], paused: 60 });
    const { data } = result(f);
    data.rows[1].activeMs--;
    data.rows[1].coveredMs--;
    expect(displaySplitHr(f.run, f.run, { ...f.projection, splitHeartRate: data }, f.windows,
      { ...state, activeMinimum: 95 }).splits.every(s => s.avgBpm == null)).toBe(true);
  });
});

it("qualifies a 25,000-record long run without changing the source, pace or other observations", () => {
  const times = Array.from({ length: 25000 }, (_, i) => Math.round(i * 14400000 / 24999));
  const f = splitRecording({ times, seconds: 14400, miles: 26.2, read: () => 143 });
  const before = metrics(f);
  const { data, view, averages } = result(f);
  expect(averages).toEqual(Array(27).fill(143));
  expect(view.splits.map(s => s.paceSecPerMile)).toEqual(f.windows.map(w => w.split.paceSecPerMile));
  expect(view.splits.at(-1)?.isPartial).toBe(true);
  expect(data.rows.reduce((n, row) => n + row.coveredMs, 0)).toBe(14400000);
  expect(f.detail.records).toHaveLength(25000);
  expect(metrics(f)).toEqual(before);
});

it("rejects the comparison threshold, malformed channels and version skew even with matching clocks", () => {
  const f = splitRecording(one);
  const projected = { ...f.projection, splitHeartRate: result(f).data };
  for (const invalid of [{ hrStream: undefined }, { hrStream: { status: "available", values: null } },
    { geometry: { status: "available", values: [null, null] } }, { distanceBreaks: null },
    { splitHeartRate: { ...projected.splitHeartRate, method: "garmin-app-mile-active/v3" } },
    { splitHeartRate: { ...projected.splitHeartRate, minimum: 90 } }]) {
    const bad = { ...projected, ...invalid } as unknown as typeof projected;
    expect(displaySplitHr(f.run, f.run, bad, f.windows, { ...state, activeMinimum: 95 }).splits[0].avgBpm).toBeUndefined();
  }
  expect(displaySplitHr(f.run, f.run, { ...projected, splitHeartRate: result(f, 90).data },
    f.windows, { ...state, activeMinimum: 90 }).splits[0].avgBpm).toBeUndefined();
});
