// @vitest-environment node

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixtureDetailReader } from "@/utils/workoutDetailFixtures";
import { projectDeviceLaps } from "../fitSdkDecoder.mjs";
import { fitLimits } from "../fitLimits.mjs";
import { normalizeFitProjection, serializeNormalizedFitDetail, type FitActivityProjection } from "../fitNormalization";

const start = 1_100_000_000;
const utcStart = Date.UTC(1989, 11, 31) + start * 1_000;
const record = { ordinal: 4, timestamp: start, positionLat: 0, positionLong: -(2 ** 30),
  distanceM: 0, speedMps: 9, enhancedSpeedMps: 0, altitudeM: 20, enhancedAltitudeM: -4,
  heartRate: 0, cadenceRpm: 82, fractionalCadenceRpm: 0.5, powerW: 0, stepLengthMm: 1_135,
  stanceTimeMs: 233, verticalOscillationMm: 86, verticalRatioPct: 7.4 };

function activity(overrides: Partial<FitActivityProjection> = {}): FitActivityProjection {
  return {
    environment: "outdoor", manual: false, reportedSessions: 1,
    sessions: [{ sport: 1, subSport: 0, index: 7, startTime: start, timestamp: start,
      timerSeconds: 10.25, elapsedSeconds: 10.25, distanceM: 22.21,
      firstLapIndex: 0, numLaps: 1, avgCadenceRpm: 80, avgFractionalCadenceRpm: 0.25,
      avgSpeedMps: 2.09, enhancedAvgSpeedMps: 2.167, totalAscentM: 3, totalDescentM: 4 }],
    laps: [{ index: 0, startTime: start, timestamp: start, timerSeconds: 10.25,
      elapsedSeconds: 10.25, distanceM: 22.21 }],
    events: [
      { ordinal: 3, timestamp: start, event: 0, eventType: 0, group: 0 },
      { ordinal: 11, timestamp: start + 10, event: 0, eventType: 4, group: 0 },
    ],
    records: [
      record,
      { ordinal: 5, timestamp: start, timestampMs: 125, distanceM: 4, heartRate: 140 },
      { ordinal: 6, timestamp: start, timestampMs: 125, heartRate: 141, positionLat: 25 },
      { ordinal: 7, timestamp: start + 4, distanceM: 2, cadenceRpm: 0 },
      { ordinal: 8, timestamp: start + 10, distanceM: 22.21 },
    ],
    ...overrides,
  };
}

function normalized(input = activity()) {
  const result = normalizeFitProjection(input);
  expect(result.status).toBe("normalized");
  if (result.status !== "normalized") throw new Error(result.code);
  return result;
}

describe("Garmin FIT projection to normalized detail v1", () => {
  it("preserves canonical measurements, offsets, equal instants, sparse channels and reported timing", () => {
    const { detail } = normalized();
    expect(detail.records).toEqual([
      { ordinal: 4, tMs: utcStart, latDeg: 0, lonDeg: -90,
        distanceM: 0, speedMps: 0, altitudeM: -4, cadenceSpm: 165, powerW: 0,
        stepLengthM: 1.135, groundContactMs: 233, verticalOscillationCm: 8.6, verticalRatioPct: 7.4 },
      { ordinal: 5, tMs: utcStart + 125, distanceM: 4, hrBpm: 140 },
      { ordinal: 6, tMs: utcStart + 125, hrBpm: 141 },
      { ordinal: 7, tMs: utcStart + 4_000, distanceM: 2, cadenceSpm: 0 },
      { ordinal: 8, tMs: utcStart + 10_000, distanceM: 22.21 },
    ]);
    expect(detail.records[0]).not.toHaveProperty("hrBpm");
    expect(detail.sessions[0]).toMatchObject({
      sessionIndex: 7, startMs: utcStart, summaryTimestampMs: utcStart, recordedDistanceM: 22.21,
      timerSeconds: 10.25, elapsedSeconds: 10.25, cadenceSPM: 160.5, reportedSpeedMps: 2.167,
      elevationGainM: 3, elevationLossM: 4,
    });
    expect(detail.laps[0]).toMatchObject({ sessionIndex: 7, lapIndex: 0, derivedEndMs: utcStart + 10_250 });
    expect(detail.coverage).toMatchObject({
      pauseState: "resolved", gps: { validCount: 1 }, hr: { validCount: 2 },
      speed: { validCount: 1 }, distance: { validCount: 4, eligibleRecordCount: 5 },
    });
  });

  it("keeps HR independent when all GPS is missing and does not add a lap link without a reported range", () => {
    const base = activity();
    const { detail } = normalized(activity({
      sessions: [{ ...base.sessions[0], firstLapIndex: undefined, numLaps: undefined }],
      records: [{ ordinal: 5, timestamp: start, heartRate: 125, altitudeM: -10, speedMps: 2.8 }],
    }));
    expect(detail.records).toEqual([{ ordinal: 5, tMs: utcStart, altitudeM: -10, speedMps: 2.8, hrBpm: 125 }]);
    expect(detail.laps[0]).not.toHaveProperty("sessionIndex");
    expect(detail.coverage.gps).toEqual({ validCount: 0, eligibleRecordCount: 1, availability: "missing" });
    expect(detail.coverage.hr.availability).toBe("measured");
    expect(detail.coverage.power?.availability).toBe("missing");
  });

  it("pairs corroborated timer events and retains unresolved clock evidence without inventing boundaries", () => {
    const base = activity();
    const sessions = [{ ...base.sessions[0], timerSeconds: 8.25 }];
    const events = [
      base.events[0],
      { ordinal: 9, timestamp: start + 5, event: 0, eventType: 1 },
      { ordinal: 10, timestamp: start + 7, event: 0, eventType: 0 },
      base.events[1],
    ];
    expect(normalized({ ...base, sessions, events }).detail.pauseIntervals).toEqual([
      { fromMs: utcStart + 5_000, toMs: utcStart + 7_000, fromEventOrdinal: 9, toEventOrdinal: 10 },
    ]);
    const ambiguous = [...events];
    ambiguous[2] = { ...ambiguous[2], group: 2 };
    const unresolved = normalized({ ...base, sessions, events: ambiguous }).detail;
    expect(unresolved.pauseIntervals).toEqual([]);
    expect(unresolved.coverage.pauseState).toBe("unresolved");
    expect(unresolved.events[2]).toEqual({ ordinal: 10, tMs: utcStart + 7_000, type: "timer", eventType: "start" });
    const unmatched = normalized({ ...base, sessions, events: [events[0], events[1], events[3]] }).detail;
    expect(unmatched.coverage.pauseState).toBe("unresolved");
    expect(unmatched.events).toHaveLength(3);
  });

  it("retains non-timer event enum evidence without interpreting its purpose", () => {
    const base = activity();
    const marker = { ordinal: 9, timestamp: start + 7, event: 39, eventType: 3 };
    const { detail } = normalized({ ...base, events: [base.events[0], marker, base.events[1]] });
    expect(detail.events[1]).toEqual({ ordinal: 9, tMs: utcStart + 7_000, type: "fit-event-39", eventType: "fit-type-3" });
    expect(detail.coverage.pauseState).toBe("resolved");
  });

  it.each([
    activity({ environment: "indoor", records: [{ ordinal: 4, timestamp: start, heartRate: 130 }] }),
    activity({ environment: "unknown" }),
    activity({ manual: true }),
    activity({ sessions: [{ ...activity().sessions[0], sport: 2 }] }),
    activity({ sessions: [{ ...activity().sessions[0], subSport: 1 }] }),
    activity({ sessions: [...activity().sessions, ...activity().sessions] }),
    activity({ reportedSessions: 2 }),
  ])("holds classes outside the single-session outdoor running candidate (%#)", input => {
    expect(normalizeFitProjection(input)).toEqual({ status: "held", code: "activity" });
  });

  it("holds absent, relative, conflicting or unsupported clock values", () => {
    const base = activity();
    for (const records of [
      [{ ordinal: 4 }],
      [{ ordinal: 4, timestamp: 1 }],
      [{ ordinal: 4, timestamp: start, timestampMs: 1000 }],
      [{ ordinal: 4, timestamp: start + 12 }],
    ]) {
      expect(normalizeFitProjection({ ...base, records })).toEqual({ status: "held", code: "clock" });
    }
    for (const timerSeconds of [undefined, 11, 1.2345]) {
      expect(normalizeFitProjection({ ...base, sessions: [{ ...base.sessions[0], timerSeconds }] })).toEqual({
        status: "held", code: "clock",
      });
    }
  });

  it("rejects ordering, ordinal and record contradictions even with unusable laps", () => {
    const base = activity();
    for (const input of [
      activity({ records: [{ ordinal: 4, timestamp: start + 1 }, { ordinal: 5, timestamp: start }] }),
      activity({ records: [{ ordinal: 5, timestamp: start }, { ordinal: 4, timestamp: start }] }),
      activity({ records: [{ ordinal: 3, timestamp: start }] }),
      activity({ records: [{ ...record, positionLat: 2 ** 30 + 1 }] }),
      activity({ laps: [{ ...base.laps[0], index: 1 }], records: [{ ordinal: 3, timestamp: start }] }),
      activity({ events: [...base.events].reverse() }),
    ]) {
      expect(normalizeFitProjection(input)).toEqual({ status: "held", code: "measurements" });
    }
  });

  it.each([
    ["too few", 2, [{ index: 0 }]],
    ["too many", 1, [{ index: 0 }, { index: 1 }]],
    ["wrong index", 2, [{ index: 0 }, { index: 9 }]],
    ["missing index", 2, [{ index: 0 }, { index: undefined }]],
    ["bad clock", 2, [{ index: 0 }, { index: 1, timerSeconds: 11 }]],
    ["invalid measurement", 2, [{ index: 0 }, { index: 1, avgHeartRate: 180, maxHeartRate: 140 }]],
    ["negative distance", 1, [{ index: 0, distanceM: -1 }]],
  ] as const)("discards the whole lap list for %s and preserves the rest byte-for-byte", (_name, numLaps, rows) => {
    const base = activity();
    const result = normalized(activity({ sessions: [{ ...base.sessions[0], numLaps }],
      laps: rows.map(row => ({ ...base.laps[0], ...row })) }));
    expect(result.detail).toEqual({ ...normalized().detail, laps: [] });
    expect(result.evidence.normalizedSha256).toBe(normalized(activity({ laps: [] })).evidence.normalizedSha256);
  });

  it("drops non-scalar SDK laps as a unit and still enforces the hard lap limit", () => {
    expect(projectDeviceLaps([{ messageIndex: 0 }, { messageIndex: 1, totalDistance: [5] }])).toEqual([]);
    expect(projectDeviceLaps([{ messageIndex: 0, totalDistance: 5 }])).toEqual([{ index: 0, distanceM: 5 }]);
    const laps = Array.from({ length: fitLimits.laps + 1 }, () => ({}));
    expect(normalizeFitProjection(activity({ laps }))).toEqual({ status: "held", code: "limit" });
  });

  it("enforces record and encoded output ceilings before returning success", () => {
    const tooMany = Array.from({ length: fitLimits.records + 1 }, (_, i) => ({ ...record, ordinal: 20 + i }));
    expect(normalizeFitProjection(activity({ records: tooMany }))).toEqual({ status: "held", code: "limit" });
    const long = 1.2345678901234568e-120;
    const records = tooMany.slice(0, fitLimits.records).map(row => ({ ...row,
      positionLat: 431_212_345, positionLong: -916_543_211, distanceM: long, enhancedSpeedMps: long,
      enhancedAltitudeM: -long, heartRate: long, fractionalCadenceRpm: 0.12345678901234568, cadenceRpm: 1,
      powerW: long, stepLengthMm: long, stanceTimeMs: long, verticalOscillationMm: long, verticalRatioPct: long,
    }));
    expect(normalizeFitProjection(activity({ records }))).toEqual({ status: "held", code: "limit" });
  });

  it("accepts 21,600 elapsed seconds and holds a session one millisecond longer", () => {
    const start = activity();
    const recording = (elapsedSeconds: number) => activity({ sessions: [{ ...start.sessions[0], elapsedSeconds }], events: [] });
    expect(normalizeFitProjection(recording(21_600))).toMatchObject({ status: "normalized", detail: { sessions: [
      expect.objectContaining({ elapsedSeconds: 21_600, timerSeconds: 10.25 }),
    ] } });
    expect(normalizeFitProjection(recording(21_600.001))).toEqual({ status: "held", code: "limit" });
  });

  it("binds exact UTF-8 JSON to a repeatable, measurement-sensitive digest", () => {
    const first = normalized();
    expect(normalized()).toEqual(first);
    const json = serializeNormalizedFitDetail(first.detail);
    expect(Object.keys(JSON.parse(json))).toEqual(Object.keys(first.detail).sort());
    expect(first.evidence.normalizedBytes).toBe(Buffer.byteLength(json));
    expect(first.evidence.normalizedSha256).toBe(createHash("sha256").update(json).digest("hex"));
    const changed = normalized(activity({ records: [{ ...record, distanceM: 1 }, ...activity().records.slice(1)] }));
    expect(changed.evidence.normalizedSha256).not.toBe(first.evidence.normalizedSha256);
  });

  it("feeds both existing P06b fixture layouts and preserves distance breaks without mile derivation", async () => {
    const { detail } = normalized();
    const identity = { workoutId: "synthetic-run", activeGeneration: "synthetic-generation", publicationRevision: 1 };
    const snapshot = () => ({ ...identity, publicationStatus: "published" as const });
    const header = { identity, activityScope: "single-session-outdoor-run" as const,
      complete: true, expectedRecords: detail.records.length };
    const object = createFixtureDetailReader(snapshot, async () => ({ ...header, layout: "object", envelope: detail }));
    const { records, ...envelope } = detail;
    const parts = [{ identity, partIndex: 0, firstRecordOffset: 0, records }];
    const chunks = createFixtureDetailReader(snapshot, async () =>
      ({ ...header, layout: "chunks", envelope, expectedParts: 1, parts }));
    const outcome = await object.read(identity);
    expect(outcome).toMatchObject({
      status: "complete",
      projection: {
        distanceBreaks: [{ ordinal: 7, reset: true, afterMissing: true }],
        mileHR: { status: "unavailable" },
        hrStream: { status: "available", values: [{ hr: 140 }, { hr: 141 }] },
      },
    });
    expect(await chunks.read(identity)).toEqual(outcome);
  });
});
