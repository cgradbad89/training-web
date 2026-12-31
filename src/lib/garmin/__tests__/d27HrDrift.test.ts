// @vitest-environment node
import * as firestore from "@google-cloud/firestore";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { HealthWorkout } from "@/types/healthWorkout";
import { memoryStore } from "@/services/__tests__/memoryStore";
import { garminParentWorkout, qualifyGarminWorkout, type GarminWire } from "@/utils/garminWorkout";
import { projectMetrics, validMetrics } from "@/utils/garminMetrics";
import { validGarminHrDrift } from "@/utils/garminHrDrift";
import { calculateObservedHeartRateDrift } from "@/utils/observedWorkoutHeartRate";
import { buildQualityObservations } from "@/utils/trainingQualityObservations";
import { previewRetainedDrift } from "../../../../tools/garmin-hosted/d27HrDriftPreview.mts";
import { encodeRunDetail, parseStoredDetail, workoutSummary } from "../d27Detail.server";
import { deriveGarminHrDrift } from "../d27HrDrift.server";
import { resolveDetailTrainingLoad } from "@/components/detail/detailHelpers";
import { deriveMetrics } from "../d27Metrics.server";
import { normalizeRunKind } from "../fitNormalization";
import { outdoorWire, storedParent } from "./addedKindFixtures";

const startMs = Date.parse("2026-12-27T15:00:00Z"), startTime = (startMs - Date.UTC(1989, 11, 31)) / 1000;
const workoutId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", claim = "c".repeat(64), id = "9001";
const mile = 1609.344;
const summary = { ...outdoorWire, workoutId, startMs, importedMs: startMs + 7200000, avgHeartRate: 147,
  timerSeconds: 3600, elapsedSeconds: 3600, distanceMeters: 6 * mile };
const meta = { kind: "outdoor_run", route: "none", structured: false, distanceSource: "file",
  sourceDate: "2026-12-27", sourceTime: "10:00:00" } as const;
const v3 = { ...summary, ...meta, schema: 3 } as const;
const run = qualifyGarminWorkout(summary);
const step = (t: number) => t < 1800 ? 140 : 154;
function recording(hr: (t: number) => number | undefined = step, times = [0, 3600], wire = summary, interval = 5) {
  const { timerSeconds, elapsedSeconds, avgHeartRate, distanceMeters } = wire;
  const result = normalizeRunKind({
    sessions: [{ sport: 1, startTime, timerSeconds, elapsedSeconds, avgHeartRate, distanceM: distanceMeters }],
    reportedSessions: 1, manual: false, laps: [],
    events: times.map((t, i) => ({ ordinal: 10000 + i, timestamp: startTime + t, event: 0, eventType: i % 2 })),
    records: Array.from({ length: Math.floor(elapsedSeconds / interval) + 1 }, (_, i) => ({
      ordinal: i, timestamp: startTime + i * interval, heartRate: hr(i * interval),
    })),
  }, "outdoor_run");
  if (result.status !== "mapped") throw Error("bad fixture");
  return result.detail;
}
function measured(detail = recording(), w: HealthWorkout = run) {
  const d = deriveGarminHrDrift(w, detail);
  if (!d || "reason" in d) throw Error("expected measurement");
  expect(validGarminHrDrift(d, w)).toBe(true);
  return d;
}
function observe(workout: HealthWorkout, corrected = false) {
  return buildQualityObservations({ workouts: [workout], anchors: { maxHr: 185, restingHr: 60 },
    correctedIds: new Set(corrected ? [workoutId] : []), complete: false, now: new Date(startMs + 7200000) })[0];
}

describe("session clock tolerance versus strict analytical bounds", () => {
  const offsets = [-1001, -1000, -493, 0, 493, 1000, 1001];
  function clock(ms: number) {
    const seconds = Math.floor(ms / 1000);
    return { timestamp: startTime + seconds, timestampMs: ms - seconds * 1000 };
  }

  function withOffset(edge: "start" | "end" | "terminal", ms: number) {
    return normalizeRunKind({
      sessions: [{ sport: 1, startTime, timerSeconds: 3600, elapsedSeconds: 3600, avgHeartRate: 147, distanceM: 6 * mile }],
      reportedSessions: 1, manual: false, laps: [],
      events: [0, 3600000 + (edge === "terminal" ? ms : 0)].map((t, i) =>
        ({ ordinal: 10000 + i, ...clock(t), event: 0, eventType: i })),
      records: Array.from({ length: 721 }, (_, i) => ({
        ordinal: i, heartRate: step(i * 5),
        ...clock(i * 5000 + ((edge === "start" && !i) || (edge === "end" && i === 720) ? ms : 0)),
      })),
    }, "outdoor_run");
  }

  for (const edge of ["start", "end"] as const) {
    it.each(offsets)(edge + " record offset %i ms preserves the observed timestamp or holds the recording", ms => {
      const result = withOffset(edge, ms);
      if (edge === "start" ? ms < -1000 : ms > 1000) {
        expect(result).toMatchObject({ status: "held", code: "clock" });
        return;
      }
      if (result.status !== "mapped") throw Error("Expected a retained recording");
      const { detail } = result;
      const record = detail.records[edge === "start" ? 0 : 720];
      const before = JSON.stringify(detail);
      expect(record.tMs).toBe((edge === "start" ? startMs : +run.endDate) + ms);
      const metrics = deriveMetrics(summary, { detail });
      const parent = garminParentWorkout(workoutId, { ...storedParent(summary), d27Metrics: metrics });
      const load = resolveDetailTrainingLoad(parent, metrics?.load?.maxHr ?? 185, metrics?.load?.restingHr ?? 60);
      if (edge === "start" ? ms < 0 : ms > 0) {
        expect(metrics?.load).toBeUndefined();
        expect(load?.methodLabel).toBe("Avg HR estimate");
        expect(deriveGarminHrDrift(run, detail)).toMatchObject({ reason: "timing" });
      } else {
        expect(metrics?.load?.method).toBe("streamed");
        expect(load?.methodLabel).toBe("Streamed HR");
        expect(measured(detail).driftPct).toBe(10);
      }
      expect(JSON.stringify(detail)).toBe(before);
    });
  }

  it.each(offsets)("checks the terminal event independently of the last HR record at %i ms", ms => {
    const result = withOffset("terminal", ms);
    if (result.status !== "mapped") throw Error("Expected a retained recording");
    const { detail } = result;
    if (Math.abs(ms) <= 1000) {
      expect(measured(detail).driftPct).toBe(10);
      expect(deriveMetrics(summary, { detail })?.load?.method).toBe("streamed");
    } else {
      expect(deriveGarminHrDrift(run, detail)).toMatchObject({ reason: "pause" });
      expect(deriveMetrics(summary, { detail })?.load).toBeUndefined();
    }
  });

  it.each([120, 121])("distinguishes a %i second missing tail from record coverage", gap => {
    const detail = recording(t => t <= 3600 - gap ? step(t) : undefined, [0, 3600], summary, 1);
    expect(deriveMetrics(summary, { detail })?.load?.method).toBe("streamed");
    expect(deriveGarminHrDrift(run, detail)).toMatchObject(gap === 120 ? { maxGapMs: 120000 } : { reason: "gap" });
  });

  it("keeps paused time out of load and withholds drift", () => {
    const wire = { ...summary, timerSeconds: 3540 };
    const detail = recording(step, [0, 900, 960, 3600], wire);
    expect(deriveMetrics(wire, { detail })?.load).toMatchObject({ method: "streamed", coveredMs: 3540000 });
    expect(deriveGarminHrDrift(qualifyGarminWorkout(wire), detail)).toMatchObject({ reason: "pause" });
  });

  it("withholds a stream and drift on duplicate timestamps", () => {
    const detail = recording();
    detail.records[1].tMs = startMs;
    expect(deriveMetrics(summary, { detail })?.load).toBeUndefined();
    expect(deriveGarminHrDrift(run, detail)).toMatchObject({ reason: "timing" });
  });
});

describe("measured sample halves", () => {
  it.each([[-10, 126], [0, 140], [10, 154]])("keeps signed %i%% on an unpaused run without GPS, laps or zone data", (pct, bpm) => {
    const d = measured(recording(t => t < 1800 ? 140 : bpm, []));
    expect(d).toMatchObject({ driftPct: pct, maxGapMs: 5000,
      first: { avgBpm: 140, samples: 360, coveredMs: 1800000 },
      second: { avgBpm: bpm, samples: 361, coveredMs: 1800000 } });
    const row = garminParentWorkout(workoutId, { ...storedParent(summary), d27HrDrift: d });
    expect(observe(row)).toMatchObject({ measured: null, efficiency: { valuePct: null },
      durability: { candidate: true, valuePct: pct, reason: null } });
    expect(row.hrDriftPct).toBeNull();
  });

  it("matches the Apple reference candidate for uneven spacing, warm-up, exact midpoint and final instant", () => {
    const detail = recording(t => t === 0 ? 80 : t === 1800 ? 190 : t === 3600 ? 180 : step(t));
    detail.records[1].tMs += 3500;
    const ref = calculateObservedHeartRateDrift({ workoutId, startMs, endMs: +run.endDate,
      durationSeconds: 3600, recordedDistanceMeters: summary.distanceMeters }, {
      complete: true, samples: detail.records.map(r => ({ timestamp: new Date(r.tMs).toISOString(), hr: r.hrBpm! })),
    });
    const d = measured(detail);
    expect(ref).toMatchObject({ status: "available", value: { firstAvgBpm: d.first.avgBpm,
      secondAvgBpm: d.second.avgBpm, driftPct: d.driftPct } });
  });

  it("keeps the native duration OR distance minimum separate from the six-mile card", () => {
    for (const [timerSeconds, miles, available] of [[1200, 1, true], [1000, 2, true], [1000, 1.999, false]] as const) {
      const wire = { ...summary, elapsedSeconds: timerSeconds, timerSeconds, distanceMeters: miles * mile };
      const d = deriveGarminHrDrift(qualifyGarminWorkout(wire), recording(step, [], wire));
      expect(!!d && "driftPct" in d).toBe(available);
    }
    const w = qualifyGarminWorkout({ ...summary, distanceMeters: 5.999 * mile });
    expect(observe(w).durability.candidate).toBe(false);
  });

  it("requires 80% of records and time independently in each half, without filling implausible readings", () => {
    const sparse = (t: number) => t < 1800 && t % 25 === 0 ? 255 : step(t);
    expect(measured(recording(sparse))).toMatchObject({ driftPct: 10, first: { coveredMs: 1440000, samples: 288 } });
    expect(deriveGarminHrDrift(run, recording(t => t === 5 ? undefined : sparse(t)))).toMatchObject({ reason: "coverage" });
    expect(deriveGarminHrDrift(run, recording(t => t >= 1800 && t % 20 === 0 ? 30 : step(t)))).toMatchObject({ reason: "coverage" });
    expect(deriveGarminHrDrift(run, recording(step, [], summary, 15))).toMatchObject({ reason: "coverage" });
    expect(deriveGarminHrDrift(run, recording(() => undefined))).toMatchObject({ reason: "missing" });
  });

  it.each([0, 1000, 1740, 3475])("checks 120 s inclusively even at edges and through the midpoint (%i s)", from => {
    const gap = (length: number) => recording(t => t >= from && t < from + length ? undefined : step(t));
    expect(measured(gap(115)).driftPct).toBe(10);
    expect(deriveGarminHrDrift(run, gap(130))).toMatchObject({ reason: "gap" });
  });

  it("does not require a session average or give a dense fragment credit for the rest of the run", () => {
    const d = recording();
    delete d.sessions[0].avgHeartRate;
    const noAverage = { ...run, avgHeartRate: null };
    expect(measured(d, noAverage).driftPct).toBe(10);
    d.records.forEach((r, i) => { r.tMs = startMs + i * 1000; });
    expect(deriveGarminHrDrift(noAverage, d)).toMatchObject({ reason: "gap" });
  });

  it("rejects a physical recording hole even when every remaining record has a reading", () => {
    const d = recording();
    d.records.splice(349, 25);
    for (const channel of Object.values(d.coverage)) {
      if (typeof channel === "object") channel.eligibleRecordCount = d.records.length;
    }
    d.coverage.hr.validCount = d.records.length;
    expect(deriveGarminHrDrift(run, d)).toMatchObject({ reason: "gap" });
  });

  it("withholds both resolved stops and ambiguous pauses, even with continuous HR", () => {
    const paused = { ...summary, timerSeconds: 3540 };
    for (const times of [[0, 600, 660, 3600], []])
      expect(deriveGarminHrDrift(qualifyGarminWorkout(paused), recording(step, times, paused))).toMatchObject({ reason: "pause" });
    for (const times of [[0], [0, 1800], [0, 600, 3600]])
      expect(deriveGarminHrDrift(run, recording(step, times))).toMatchObject({ reason: "pause" });
  });

  it.each(["order", "count", "eligible", "clock", "sport", "distance", "schema", "nonfinite"])("rejects invalid %s evidence", issue => {
    const d = recording();
    if (issue === "order") d.records.reverse();
    if (issue === "count") d.coverage.hr.validCount--;
    if (issue === "eligible") d.coverage.hr.eligibleRecordCount--;
    if (issue === "clock") d.sessions[0].startMs++;
    if (issue === "sport") d.sessions[0].sport = "cycling";
    if (issue === "distance") d.sessions[0].recordedDistanceM = 40;
    if (issue === "schema") Object.assign(d, { schemaVersion: 2 });
    if (issue === "nonfinite") d.records[0].hrBpm = NaN;
    expect(deriveGarminHrDrift(run, d)).toBeUndefined();
  });

  it("withholds duplicate and out-of-session timestamps", () => {
    const d = recording();
    for (const time of [startMs - 1, startMs + 5000]) {
      d.records[0].tMs = time;
      expect(deriveGarminHrDrift(run, d)).toMatchObject({ reason: "timing" });
    }
  });
});

describe("D27 reader compatibility", () => {
  it.each(["outdoor_run", "trail_run", "track_run", "ultra_run"] as const)("qualifies the explicit %s kind", kind => {
    const wire = { ...v3, kind, structured: true };
    const d = measured(recording(), qualifyGarminWorkout(wire));
    const parent = garminParentWorkout(workoutId, { ...storedParent(wire), d27HrDrift: d });
    expect(observe(parent).durability.valuePct).toBe(10);
    expect(observe(parent, true).durability).toMatchObject({ valuePct: null, reason: "Corrected run" });
  });

  it.each(["treadmill_run", "indoor_run", "virtual_run", "other_run"] as const)("withholds %s", kind => {
    expect(deriveGarminHrDrift(qualifyGarminWorkout({ ...v3, kind }), recording())).toBeUndefined();
  });

  it("revalidates exact source, kind, clocks, distance and publication on the effective row", () => {
    const d = measured();
    const w = garminParentWorkout(workoutId, { ...storedParent(summary), d27HrDrift: d });
    for (const change of [{ durationSeconds: 3599 }, { elapsedSeconds: 3601 }, { startDate: new Date(startMs - 1) },
      { distanceMiles: 7 }, { distanceSource: "corrected" }, { activeGeneration: "b".repeat(64) },
      { publicationRevision: 2 }, { entrySource: "manual" }, { sourceName: "Watch" },
      { garminRunKind: "trail_run", distanceSource: "file" }, { displayType: "Outdoor Run" }] as const)
      expect(observe({ ...w, ...change, hrDriftPct: 20 }).durability.valuePct).toBeNull();
    expect(observe({ ...w, publicationStatus: "withdrawn" })).toBeUndefined();
    expect(deriveGarminHrDrift(qualifyGarminWorkout({ ...v3, distanceSource: "corrected" } as const), recording())).toBeUndefined();
  });

  it("rejects impossible coverage even when both halves meet the percentage thresholds", () => {
    const d = measured(recording(step, [], summary, 10));
    // Without a following record, the last observation can add no time.
    const second = { ...d.second, records: 180, samples: 180 };
    expect(validGarminHrDrift({ ...d, second }, run)).toBe(false);
    expect(validGarminHrDrift({ ...d, second: { ...second, coveredMs: 1790000 } }, run)).toBe(true);

    // A dense second half cannot compensate for an impossible first-half gap bound.
    const dense = measured();
    const first = { ...d.first };
    expect(validGarminHrDrift({ ...dense, first, maxGapMs: 7000 }, run)).toBe(false);
  });

  it("ignores malformed, stale or newer drift and never falls back to an unverified scalar", () => {
    const d = measured();
    const d27Metrics = deriveMetrics(summary, { detail: recording() });
    expect(d27Metrics?.load).toBeDefined();
    for (const d27HrDrift of [null, 0, { ...d, driftPct: NaN }, { ...d, driftPct: 0 }, { ...d, method: "v2" },
      { ...d, basis: "old" }, { ...d, maxGapMs: 120001 }, { ...d, extra: 1 }, { ...d, first: null },
      { ...d, second: { ...d.second, coveredMs: 0 } }, { ...d, first: { ...d.first, samples: 0 } },
      { ...d, reason: "gap" }, { method: d.method, basis: d.basis, reason: "other" }]) {
      const w = garminParentWorkout(workoutId, { ...storedParent(summary), d27HrDrift, d27Metrics, hrDriftPct: 99 });
      expect(w.trainingLoadV2).toBe(d27Metrics!.load!.score);
      expect(observe(w).durability).toMatchObject({ valuePct: null, reason: "No published drift" });
    }
    for (const change of [{ sourceName: "Apple" }, { entrySource: "manual" }, { endDate: new Date(0) }, { durationSeconds: 10 }])
      expect(garminParentWorkout(workoutId, { ...storedParent(summary), d27HrDrift: d, ...change }).garminHrDrift).toBeUndefined();
  });
});

function retained() {
  const energy = { fitProfileVersion: 21222, fitSha256: "a".repeat(64), api: "matched",
    kind: "outdoor_run", policy: "fit-original-session-kcal/v1", totalKcal: 600, restingKcal: 60 };
  const raw = JSON.stringify({ v: 4, base: JSON.parse(encodeRunDetail(meta, recording()).toString()), energy });
  const sha256 = createHash("sha256").update(raw).digest("hex");
  const object = { key: "r1/owner/d27/" + claim + ".json", generation: "1", bytes: Buffer.byteLength(raw), sha256 };
  const verified = parseStoredDetail(raw, { id, startMs });
  const wire = workoutSummary(verified, workoutId, sha256, 1, summary.importedMs, true);
  return { raw, verified, record: { object, id, claim, startMs, summary: wire } };
}

it("settles once with unchanged energy and streamed load, including old readers and field-only rollback", async () => {
  const { verified, record } = retained();
  const { docs, inventory } = memoryStore(firestore, "owner", [{ id: "manual_f4137838-6438-49da-84ba-90c7de96838a",
    data: { source: "manual", sourceName: "Manual Entry", entrySource: "manual",
      workoutId: "manual_f4137838-6438-49da-84ba-90c7de96838a", activityType: "pilates", displayType: "Pilates",
      isRunLike: false, durationSeconds: 60, startDate: new Date(startMs - 180000), endDate: new Date(startMs - 120000) } }]);
  await inventory.publishGarmin(record, () => true, true, verified);
  const parent = docs.get("users/owner/healthWorkouts/" + workoutId)!;
  const { d27HrDrift, d27HrZones, ...withoutDrift } = parent;
  expect(d27HrZones).toMatchObject({ coveredMs: 3600000 });
  expect(d27HrDrift).toMatchObject({ driftPct: 10 });
  expect(parent.d27Metrics).toEqual(deriveMetrics(record.summary, verified));
  // The pre-GAR-DRIFT reader's unchanged closed validator and projection.
  const original = qualifyGarminWorkout(parent.d27Summary as GarminWire);
  const legacy = projectMetrics(original, "outdoor_run", parent.d27Metrics);
  expect(legacy).toMatchObject({ calories: 540, trainingLoadMethod: "streamed", hrDriftPct: null });
  expect(validMetrics({ ...parent.d27Metrics as object, drift: d27HrDrift }, original, "outdoor_run")).toBe(false);
  const w = garminParentWorkout(workoutId, parent);
  expect(w).toEqual({ ...legacy, garminHrDrift: d27HrDrift, garminHrZones: d27HrZones });
  expect(garminParentWorkout(workoutId, withoutDrift)).toEqual(legacy);
  expect(observe(garminParentWorkout(workoutId, withoutDrift)).durability.reason).toBe("No published drift");
  expect(observe(garminParentWorkout(workoutId, { ...parent, d27Metrics: {} })).durability.valuePct).toBe(10);
  const before = JSON.stringify([...docs]);
  await inventory.publishGarmin(record, () => true, true);
  expect(JSON.stringify([...docs])).toBe(before);
});

it("previews retained bytes only, leaves the input untouched and never proposes overwriting a previous value", () => {
  const { raw, verified, record } = retained();
  const parent = { ...storedParent(record.summary), d27Metrics: deriveMetrics(record.summary, verified) };
  const before = JSON.stringify(parent);
  const result = previewRetainedDrift(parent, record, raw);
  expect(result).toMatchObject({ status: "eligible", patch: { d27HrDrift: { driftPct: 10 } } });
  expect(Object.keys(result.patch!)).toEqual(["d27HrDrift"]);
  expect(JSON.stringify(parent)).toEqual(before);
  expect(previewRetainedDrift({ ...parent, ...result.patch }, record, raw).status).toBe("unchanged");
  expect(previewRetainedDrift({ ...parent, d27HrDrift: {} }, record, raw).status).toBe("conflict");
  expect(previewRetainedDrift(parent, record, undefined).status).toBe("missing");
  expect(previewRetainedDrift(parent, record, raw.replace("154", "155")).status).toBe("conflict");
  expect(previewRetainedDrift({ ...parent, d27Summary: v3 }, record, raw).status).toBe("conflict");
  expect(previewRetainedDrift({ ...parent, publicationStatus: "withdrawn" }, record, raw).status).toBe("conflict");
  expect(previewRetainedDrift({ ...parent, activeGeneration: "e".repeat(64) }, record, raw).status).toBe("conflict");
});
