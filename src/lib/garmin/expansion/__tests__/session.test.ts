// @vitest-environment node
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveMetrics } from "../../d27Metrics.server";
import { parseStoredDetail } from "../../d27Detail.server";
import { readDeviceSets } from "../sets";
import { reviewPerformance, reviewWattsPerKg, type MeasuredMass } from "../performance";
import { readSession } from "../session.server";
import { date, fitStart, sessionFixture, startMs } from "./fixtures";

describe("separate original FIT review", () => {
  it.each(["strength", "pilates"] as const)("distinguishes performed %s work from gaps, rest and missing history", kind => {
    const { selection, original } = sessionFixture(kind);
    const before = JSON.stringify({ selection, original });
    const legacy = readSession(selection);
    expect(legacy).toMatchObject({ kind, timerSeconds: 600, elapsedSeconds: 600 });
    expect(legacy?.sets).toBeUndefined();
    expect(legacy?.calories).toBeUndefined();
    const result = readSession(selection, original);
    expect(result).toMatchObject({ kind, sets: { status: "available", workMs: 93500, restMs: 60000,
      uncoveredMs: 446500, rows: [
        { type: "active", exercise: "Chest press", durationMs: 45500, repetitions: 8, weightKg: 12.5 },
        { type: "rest", durationMs: 60000 },
        { type: "active", offsetMs: 106000, repetitions: 0, weightKg: 0 },
      ] }, calories: { basis: "fixture", total: 112, resting: 18, active: 94 } });
    expect(readSession(selection, original)).toEqual(result);
    expect(JSON.stringify({ selection, original })).toBe(before);
    expect(result).not.toHaveProperty("completion");
    expect(result?.run).toBeUndefined();
  });

  it("preserves owner corrections, exclusions and withdrawals without changing the effective workout", () => {
    const { selection, original } = sessionFixture();
    const override = { workoutId: selection.selected.workoutId, userId: selection.owner,
      isExcluded: false, excludedAt: null, excludedReason: null, updatedAt: date,
      distanceMilesOverride: null, durationSecondsOverride: null, runTypeOverride: null };
    expect(readSession({ ...selection, override }, original)).toBeDefined();
    for (const edit of [{ userId: "other" }, { workoutId: "other" }, { isExcluded: true },
      { durationSecondsOverride: 601 }, { distanceMilesOverride: 1 }, { runTypeOverride: "Indoor" }]) {
      const changed = { ...selection, override: { ...override, ...edit } };
      const before = JSON.stringify(changed);
      expect(readSession(changed, original)).toBeUndefined();
      expect(JSON.stringify(changed)).toBe(before);
    }
    for (const change of [{ publicationStatus: "withdrawn" }, { publicationRevision: 2 }, { activeGeneration: "b".repeat(64) },
      { sourceProvider: "apple" }, { durationSeconds: 120 }, { distanceSource: "corrected" }, { entrySource: "manual" },
      { activityType: "pilates" }]) {
      expect(readSession({ ...selection, current: Object.assign({}, selection.current, change) }, original)).toBeUndefined();
    }
  });

  it("fails closed on mismatched owner, parent, receipt, generation, malformed detail or stale selection", () => {
    const { selection, original } = sessionFixture();
    const { snapshot } = selection;
    for (const change of [{ owner: "other" }, { fresh: false }, { published: false }, { objectText: snapshot.objectText + " " },
      { receipt: { ...snapshot.receipt, publicationRevision: 2 } }, { parent: { ...snapshot.parent, timerSeconds: 602 } }]) {
      expect(readSession({ ...selection, snapshot: { ...snapshot, ...change } }, original)).toBeUndefined();
    }
    expect(readSession({ ...selection, selected: { ...selection.selected, activeGeneration: "b".repeat(64) } })).toBeUndefined();
  });

  it("keeps the retained view when the proposed source cannot be verified", () => {
    const { selection, original, row } = sessionFixture();
    for (const change of [{ owner: "other" }, { providerId: "400" }, { fitSha256: "a".repeat(64) }, { original: false },
      { manual: true }, { fitProfileVersion: 99999 }, { parserVersion: "other" },
      { identity: { ...original.identity, publicationRevision: 2 } },
      ...[[row, row], [{ ...row, sport: 1 }], [{ ...row, startTime: fitStart - 1 }], [{ ...row, totalTimerTime: 555 }]]
        .map(sessionMesgs => ({ messages: { ...original.messages, sessionMesgs } }))]) {
      expect(readSession(selection, { ...original, ...change })).toEqual(readSession(selection));
    }
    delete selection.snapshot.originalSha256;
    expect(readSession(selection, original)?.sets).toBeUndefined();
  });

  it("requires independent same-session components and keeps measured active zero", () => {
    const { selection, original, row } = sessionFixture("pilates");
    for (const change of [{ energyVerified: false }, { apiTotal: 112 }, { apiResting: 18 }, { apiTotal: 110, apiResting: 18 }])
      expect(readSession(selection, { ...original, ...change })?.calories).toBeUndefined();
    expect(readSession(selection, { ...original, apiTotal: 112, apiResting: 18 })?.calories?.active).toBe(94);
    for (const totalCalories of [17, 65535, NaN, 18.1]) {
      row.totalCalories = totalCalories;
      expect(readSession(selection, original)?.calories).toBeUndefined();
    }
    row.totalCalories = row.metabolicCalories;
    expect(readSession(selection, original)?.calories?.active).toBe(0);
  });

  it("never substitutes fat calories or a workout step for a missing observation", () => {
    const { selection, original, row } = sessionFixture();
    original.messages.sessionMesgs = [{ ...row, metabolicCalories: undefined, totalFatCalories: 18 }];
    original.messages.setMesgs = undefined;
    original.messages.workoutStepMesgs = [{ repetitions: 12, weight: 50 }];
    expect(readSession(selection, original)).toMatchObject({ calories: undefined, sets: { status: "absent" } });
  });

  it("requires published v4 energy to agree with both immutable and effective values", () => {
    const { selection, original } = sessionFixture("outdoor_run");
    const { snapshot, selected, current } = selection;
    const energy = { fitSha256: original.fitSha256, fitProfileVersion: 21222, kind: "outdoor_run" as const,
      totalKcal: 144, restingKcal: 24, policy: "fit-original-session-kcal/v1" as const, api: "matched" as const };
    snapshot.objectText = JSON.stringify({ v: 4, base: JSON.parse(snapshot.objectText), energy });
    selected.activeGeneration = current.activeGeneration = snapshot.parent.activeGeneration =
      snapshot.receipt.activeGeneration = createHash("sha256").update(snapshot.objectText).digest("hex");
    const stored = parseStoredDetail(snapshot.objectText, { id: snapshot.providerId, startMs });
    expect(readSession(selection)?.calories).toBeUndefined();
    const metrics = deriveMetrics(snapshot.parent, stored);
    snapshot.metrics = metrics;
    expect(readSession(selection)?.calories).toEqual({ basis: "published", active: 120, total: 144, resting: 24 });
    current.calories = 119;
    expect(readSession(selection)?.calories).toBeUndefined();
    current.calories = 120;
    snapshot.metrics = { ...metrics, energy: { ...energy, totalKcal: 145 } };
    expect(readSession(selection)?.calories).toBeUndefined();
  });
});

const active = { setType: 1, startTime: fitStart, duration: 10.125, messageIndex: 0 };
const sets = (value: unknown, names?: unknown) => readDeviceSets(value, names, startMs, 20000);

it.each([null, {}, [null], [active, active], [active, { ...active, messageIndex: 1, startTime: fitStart + 10 }],
  [{ ...active, duration: 20.001 }], [{ ...active, duration: 0 }], [{ ...active, duration: 0.0001 }],
  [{ ...active, timestamp: fitStart + 9 }], [{ ...active, setType: 2 }], [{ ...active, setType: 0, repetitions: 4 }],
  [{ ...active, startTime: fitStart - 1 }], [{ ...active, messageIndex: 65535 }], Array(513).fill(active)]
  .map((raw, i) => ({ raw, i })))("rejects conflicting set sequence $i", ({ raw }) => {
  expect(sets(raw)).toEqual({ status: "conflict" });
});

it("retains sparse active sets without substituting decoy titles, creating weight, or inventing rest", () => {
  const row = { ...active, weight: 3.123, repetitions: 65535, category: 2, categorySubtype: 3 };
  const title = { exerciseCategory: 2, exerciseName: 3, wktStepName: "A" };
  for (const names of [[], [title, { ...title, wktStepName: "B" }], [{ ...title, wktStepName: "x\u202ez" }],
    [{ ...title, exerciseName: 7 }]]) {
    const result = sets([row], names);
    expect(result).toMatchObject({ status: "available", restMs: undefined, rows: [
      { type: "active", repetitions: undefined, weightKg: undefined, exercise: undefined },
    ] });
  }
  expect(sets([{ ...row, category: [2, 4] }], [title])).toMatchObject({ rows: [{ exercise: undefined }] });
  expect(sets([])).toEqual({ status: "absent" });
  expect(sets([{ ...active, weight: 0.0625, weightDisplayUnit: 1 }])).toMatchObject({ rows: [{ weightKg: 0.0625 }] });
});

const mass: MeasuredMass = { owner: "demo-owner", unit: "kg", value: 70, date, measuredAt: startMs - 60000, knownAt: startMs, source: "measured-scale" };
it("uses recorded cadence once, counts only observed records and keeps Garmin scores distinct", () => {
  const { selection, original } = sessionFixture("outdoor_run");
  const retained = readSession(selection)?.run;
  expect(retained).toMatchObject({ meanWatts: 210, peakWatts: 301, cadenceSpm: 163, records: 3, powerObservations: 2,
    cadenceObservations: 2, perKg: undefined, performance: undefined });
  const run = readSession(selection, original, mass)?.run;
  expect(run).toMatchObject({ perKg: { value: 3, date, unit: "kg" }, performance: {
    exerciseLoad: 42.25, aerobic: 2.4, anaerobic: 0, maxSpm: 183,
    zones: { uncoveredMs: 5500, durations: [23500, 50000, 120000, 302000, 99000, 0] },
  } });
  expect(selection.current.trainingLoadV2).toBeUndefined();
});

it("rejects undated, unknown, late and cross-day mass and converts verified pounds exactly once", () => {
  const compare = (m: MeasuredMass) => reviewWattsPerKg(210, startMs, "America/New_York", "demo-owner", m);
  expect(compare({ ...mass, unit: "lb", value: 70 / 0.45359237 })?.value).toBeCloseTo(3, 10);
  for (const invalid of [{ owner: "other" }, { value: 0 }, { value: NaN }, { date: "2026-12-09" }, { measuredAt: startMs + 1 },
    { knownAt: startMs + 1 }, { measuredAt: startMs - 86400000 }, { source: "USER_SETTING" }, { unit: "stones" }])
    expect(compare({ ...mass, ...invalid } as MeasuredMass)).toBeUndefined();
  expect(reviewWattsPerKg(0, startMs, "America/New_York", "demo-owner", mass)?.value).toBe(0);
  expect(reviewWattsPerKg(210, startMs, undefined, "demo-owner", mass)).toBeUndefined();
  expect(reviewWattsPerKg(210, startMs, "invalid zone", "demo-owner", mass)).toBeUndefined();
});

it("keeps each performance channel independent, rejecting lap scope, duplicate bins, invalid scores or overruns", () => {
  const session = { messageIndex: 0, totalTrainingEffect: 5.1, totalAnaerobicTrainingEffect: 0.15,
    maxCadence: 81, maxFractionalCadence: 1, trainingLoadPeak: -1 };
  const zone = { referenceMesg: 18, referenceIndex: 0, pwrCalcType: 1, functionalThresholdPower: 200,
    powerZoneHighBoundary: [99, 111, 135, 165, 199], timeInPowerZone: [1, 1, 1, 1, 1, 1] };
  for (const zones of [[zone, zone], [{ ...zone, referenceMesg: 19 }], [{ ...zone, referenceIndex: 2 }],
    [{ ...zone, pwrCalcType: 0 }], [{ ...zone, functionalThresholdPower: 0 }],
    [{ ...zone, timeInPowerZone: [1, 1, 1, 1, 1, 1.001] }],
    [{ ...zone, powerZoneHighBoundary: [1, 2, 2, 3, 4] }], [{ ...zone, timeInPowerZone: [0, 0, 0, 0, 0, 0] }]]) {
    const data = reviewPerformance(session, zones, 6000);
    expect(Object.values(data).every(value => value === undefined)).toBe(true);
  }
  expect(reviewPerformance({ ...session, trainingLoadPeak: 0 }, [{ ...zone, referenceMesg: 19 }, zone], 6000))
    .toMatchObject({ exerciseLoad: 0, zones: { uncoveredMs: 0 } });
});
