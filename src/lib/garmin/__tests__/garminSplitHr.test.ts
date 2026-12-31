// @vitest-environment node
import { describe, expect, it } from "vitest";
import { displaySplitHr, splitMethod } from "@/utils/garminSplitHr";
import { garminSplitHrEnabled } from "@/utils/garminSplitHrGate";
import { computeMileSplits, computeMileSplitWindows } from "@/utils/mileSplits";
import { projectComplete } from "@/utils/normalizedWorkoutDetail";
import { calculateObservedMileHeartRate } from "@/utils/observedWorkoutHeartRate";
import { qualifyGarminWorkout } from "@/utils/garminWorkout";
import { deriveGarminZones } from "../d27HrZones.server";
import { deriveMetrics } from "../d27Metrics.server";
import { deriveGarminHrDrift } from "../d27HrDrift.server";
import { splitHeartRateProof } from "../garminSplitHr.server";
import { splitRecording } from "./splitRecording";

const ordinary = { verified: true, edited: false, excluded: false };
const short = { miles: 1, seconds: 600 };
type Recording = ReturnType<typeof splitRecording>;
const display = (f: Recording) => displaySplitHr(f.run, f.run, f.projection, f.windows, ordinary);
const means = (f: Recording) => display(f).splits.map(s => s.avgBpm === undefined ? null : Math.round(s.avgBpm));
const proof = (f: Recording) => splitHeartRateProof(f.summary, f.summary, f.detail, f.projection, false);

describe("Garmin app-mile compatibility", () => {
  it("keeps legacy calculations separate and reproduces ten app miles independently of eleven native laps", () => {
    expect(garminSplitHrEnabled()).toBe(true);
    const f = splitRecording();
    const before = JSON.stringify(f);
    const channels = () => [deriveGarminZones(f.run, f.detail), deriveMetrics(f.summary, { detail: f.detail }),
      deriveGarminHrDrift(f.run, f.detail)];
    const saved = channels();
    expect(f.projection.mileHR.status).toBe("unavailable");
    expect(f.detail.laps).toHaveLength(11);
    expect(f.detail.laps.map(l => l.avgHeartRate)).toEqual(Array.from({ length: 11 }, (_, i) => 175 + i));
    expect(means(f)).toEqual([120, 123, 126, 129, 132, 135, 138, 141, 144, 147]);
    const splits = display(f).splits;
    expect(splits.map(s => Math.round(s.paceSecPerMile))).toEqual(Array(10).fill(600));
    expect(splits.map(({ mile, segmentMiles, paceSecPerMile, isPartial }) =>
      ({ mile, segmentMiles, paceSecPerMile, isPartial }))).toEqual(computeMileSplits(f.points, 101, 10.01));
    expect(JSON.stringify(f)).toBe(before);
    expect(channels()).toEqual(saved);
  });

  it("does not append a final reading, a tiny remainder or the workout average", () => {
    const f = splitRecording({ ...short, read: t => t === 600000 ? 200 : 120 });
    expect(means(f)).toEqual([120]);
    expect(means(splitRecording({ read: () => undefined }))).toEqual(Array(10).fill(null));
    expect(means(splitRecording({ miles: 1.049, seconds: 630 }))).toEqual([120]);
    expect(means(splitRecording({ miles: 1.06, seconds: 636 }))).toEqual([120, 123]);
  });

  it("uses time in an irregular stream while the separate P10b candidate still weights samples equally", () => {
    const times = Array.from({ length: 20 }, (_, i) => [i * 30000, i * 30000 + 1000]).flat().concat(600000);
    const f = splitRecording({ ...short, times, read: t => t % 30000 ? 160 : 100, rawScale: 0.98 });
    expect(means(f)).toEqual([158]);
    const comparison = calculateObservedMileHeartRate({
      workoutId: f.run.workoutId, startMs: +f.run.startDate, endMs: +f.run.endDate, durationSeconds: 600,
      recordedDistanceMeters: 1609.344,
    }, { complete: true, points: f.points },
    { complete: true, samples: f.points.map(p => ({ timestamp: p.timestamp, hr: p.hr! })) });
    expect(comparison).toMatchObject({ status: "available", value: [{ avgBpm: 129.3, sampleCount: 41 }] });
  });

  it("partitions the actual time of a crossing pair, preserving every fraction and using the anchored axis", () => {
    const f = splitRecording({ miles: 2, seconds: 1200, stepMs: 17000, rawScale: 0.98, read: t => t === 595000 ? 200 : 100 });
    const [a, b] = display(f).splits;
    const boundary = f.windows[0].endMs - +f.run.startDate;
    expect(boundary).toBeCloseTo(600000, -1);
    expect(f.windows[1].startMs).toEqual(f.windows[0].endMs);
    expect(a.avgBpm).toBeCloseTo(100 + 100 * (boundary - 595000) / boundary, 7);
    expect(b.avgBpm).toBeCloseTo(100 + 100 * (612000 - boundary) / (1200000 - boundary), 7);
  });

  it("holds only affected windows for missing or out-of-range endpoints", () => {
    for (const bad of [undefined, 39, 221]) {
      const f = splitRecording({ miles: 3, seconds: 1800, read: t => t === 900000 ? bad : 140 });
      expect(means(f)).toEqual([140, null, 140]);
      expect(display(f).issues).toEqual([null, "98% covered", null]);
    }
  });

  it("never bridges a missing reading exactly on an interpolated boundary", () => {
    const f = splitRecording({ miles: 2, seconds: 1200, read: t => t === 600000 ? undefined : 150 });
    expect(means(f)).toEqual([null, null]);
    expect(display(f).issues?.every(issue => issue?.includes("covered"))).toBe(true);
  });

  it("keeps valid HR at both chart limits and rejects a one-reading final fraction", () => {
    for (const value of [40, 220]) expect(means(splitRecording({ ...short, read: () => value }))).toEqual([value]);
    const f = splitRecording({ miles: 1.06, seconds: 636, stepMs: 29000 });
    expect(means(f)[1]).toBeNull();
    expect(display(f).issues?.[1]).toBe("Too few readings");
  });

  it("rejects pauses, unresolved stop sequences, duplicate clocks and disappearing GPS", () => {
    const f = splitRecording({ ...short, stops: [0, 60000, 120000, 600000], paused: 60 });
    expect(proof(f)).toMatchObject({ reason: "pause" });
    expect(means(f)).toEqual([null]);
    expect(proof(splitRecording({ ...short, stops: [0] }))).toMatchObject({ reason: "pause" });
    const d = splitRecording(short);
    d.detail.records[1].tMs = d.detail.records[0].tMs;
    expect(proof(d)).toMatchObject({ reason: "timing" });
    const g = splitRecording(short);
    g.projection.geometry = { status: "unavailable" };
    expect(proof(g)).toMatchObject({ reason: "route" });
    const b = splitRecording(short);
    b.projection.distanceBreaks.push({ ordinal: 4, reset: true, afterMissing: false });
    expect(proof(b)).toMatchObject({ reason: "route" });
    expect(means(b)).toEqual([null]);
  });

  it.each([-1001, -1000, -493, 0, 493, 1000, 1001])("keeps terminal timer offset %i ms independent of samples", stopMs => {
    const f = splitRecording({ miles: 3, seconds: 1800, stopMs });
    expect(means(f)).toEqual(stopMs >= 0 && stopMs <= 1000 ? [120, 123, 126] : [null, null, null]);
    const metrics = deriveMetrics(f.summary, { detail: f.detail });
    expect(metrics?.load?.method).toBe(Math.abs(stopMs) <= 1000 ? "streamed" : undefined);
  });

  it.each([1, 493, 1000])("keeps the exact +%i ms out-of-bounds record and holds the channel", lastMs => {
    const f = splitRecording({ miles: 3, seconds: 1800, lastMs });
    expect(f.detail.records.at(-1)!.tMs).toBe(+f.run.endDate + lastMs);
    expect(proof(f)).toMatchObject({ reason: "timing" });
    expect(deriveMetrics(f.summary, { detail: f.detail })?.load).toBeUndefined();
    expect(deriveGarminZones(f.run, f.detail)).toMatchObject({ reason: "timing" });
    expect(deriveGarminHrDrift(f.run, f.detail)).toMatchObject({ reason: "timing" });
    expect(means(f)).toEqual([null, null, null]);
  });

  it("preserves the ingestion limit, missing terminal time and continuous GPS rule", () => {
    expect(() => splitRecording({ ...short, lastMs: 1001 })).toThrow("held: clock");
    expect(proof(splitRecording({ ...short, lastMs: -493 }))).toMatchObject({ reason: "short" });
    expect(means(splitRecording({ ...short, stepMs: 30000 }))).toEqual([120]);
    for (const stepMs of [30001, 120000, 121000]) expect(means(splitRecording({ ...short, stepMs }))).toEqual([null]);
    expect(means(splitRecording({ ...short, rawScale: 0.8 }))).toEqual([null]);
  });

  it("withholds malformed, stale, edited, corrected, unverified and withdrawn runs", () => {
    const f = splitRecording(short);
    const { run, projection, windows } = f;
    const held = (d: ReturnType<typeof displaySplitHr>) => expect(d.splits[0].avgBpm).toBeUndefined();
    for (const state of [{ edited: true }, { verified: false }, { excluded: true }])
      held(displaySplitHr(run, run, projection, windows, { ...ordinary, ...state }));
    for (const change of [{ publicationRevision: 2 }, { activeGeneration: "b".repeat(64) },
      { publicationStatus: "withdrawn" }, { distanceSource: "corrected" }, { sourceProvider: "apple" },
      { distanceMiles: 2 }, { durationSeconds: 590 }, { routeEvidence: "unverified" }] as const) {
      held(displaySplitHr(run, { ...run, ...change }, projection, windows, ordinary));
      held(displaySplitHr({ ...run, ...change }, run, projection, windows, ordinary));
    }
    for (const change of [{ records: 0 }, { method: "future" }, { basis: "wrong" }, { extra: true }])
      held(displaySplitHr(run, run, { ...projection, splitHeartRate: {
        ...projection.splitHeartRate, ...change,
      } as typeof projection.splitHeartRate }, windows, ordinary));
    held(displaySplitHr(run, run, { ...projection, splitHeartRate: undefined }, windows, ordinary));
    held(displaySplitHr(run, run, { ...projection, hrStream: { status: "unavailable" } }, windows, ordinary));
    held(displaySplitHr(run, run, { ...projection, hrStream: { status: "available",
      values: [{ hr: 120, timestamp: "2030-01-01T00:00:00Z" }] } }, windows, ordinary));
    expect(splitHeartRateProof(f.summary, { ...f.summary, distanceMeters: 1900 }, f.detail, projection, false))
      .toMatchObject({ reason: "detail" });
    expect(splitHeartRateProof(f.summary, f.summary, f.detail, projection, true)).toMatchObject({ reason: "corrected" });
  });

  it("keeps compact outdoor parents eligible only with fresh proof and never borrows native buckets", () => {
    const f = splitRecording(short);
    const { workoutId, startMs, activeGeneration, publicationRevision, importedMs, distanceMeters, timerSeconds, elapsedSeconds } = f.summary;
    const legacy = { workoutId, startMs, activeGeneration, publicationRevision, importedMs, distanceMeters, timerSeconds, elapsedSeconds };
    const run = qualifyGarminWorkout(legacy);
    const p = projectComplete(f.detail, [{ mile: 1, avgBpm: 190, sampleCount: 10 }]);
    expect(displaySplitHr(run, run, p, f.windows, ordinary).splits[0].avgBpm).toBeUndefined();
    p.splitHeartRate = splitHeartRateProof(legacy, legacy, f.detail, p, false);
    expect(p.splitHeartRate).toMatchObject({ method: splitMethod, records: 101 });
    expect(Math.round(displaySplitHr(run, run, p, f.windows, ordinary).splits[0].avgBpm!)).toBe(120);
  });

  it("handles the 25,000-record maximum without resampling, mutation or an additional tail", () => {
    const f = splitRecording({ miles: 32.2, seconds: 19999.2, stepMs: 800, read: () => 151 });
    expect(f.points).toHaveLength(25000);
    expect(means(f)).toEqual(Array(33).fill(151));
    expect(f.windows.at(-1)?.split.isPartial).toBe(true);
    expect(computeMileSplitWindows(f.points, f.run.distanceMiles)).toEqual(f.windows);
  });
});
