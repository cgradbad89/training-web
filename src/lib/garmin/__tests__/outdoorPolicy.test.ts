// @vitest-environment node
import { describe, it, expect } from "vitest";
import { supportsFitProfile } from "../fitLimits.mjs";
import type { FitIntakeEvidence } from "../fitIntake";
import { assessRun, type RunObservation, assessProjection, distinctPosition, plausibleLeg, routeSupported } from "../outdoorPolicy";
import { digest } from "../routineContracts.server";
import { encodeRunDetail, parseStoredDetail } from "../d27Detail.server";
import { decodeOwnerOriginal } from "../../../../tools/garmin-private-worker/ordinaryFitDecode.mts";
import type { FitActivityProjection } from "../fitNormalization";

const start = Date.UTC(2026, 2, 2, 17);
const startTime = (start - Date.UTC(1989, 11, 31)) / 1000;
const observed = { start, elapsed: 300, timer: 300, meters: 900 };
const session = { sport: 1, subSport: 0, startTime, elapsedSeconds: 300, timerSeconds: 300, distanceM: 900 };
const unit = 2 ** 31 / (6371000 * Math.PI);
function point(t: number, x = 3 * t, y = 0) {
  return {
    ordinal: t,
    timestamp: startTime + t,
    positionLat: Math.round(unit * x),
    positionLong: Math.round(unit * y),
  };
}
const records = Array.from({ length: 31 }, (_, i) => point(i * 10));
type Projection = Omit<FitActivityProjection, "environment">;
function assess(part: Partial<Projection> = {}, obs = observed, structured = false) {
  const input = {
    manual: false,
    reportedSessions: 1,
    sessions: [session],
    records,
    laps: [],
    events: [],
    ...part,
  };
  return assessProjection(input, structured, obs, {
    archiveBytes: 512,
    compressedBytes: 256,
    uncompressedBytes: 512,
    archiveSha256: digest("archive"),
    fitSha256: digest("fit"),
    protocolVersion: 16,
    fitProfileVersion: 21184,
    counts: {
      definitions: 4,
      messages: 50,
      fieldValues: 300,
      records: input.records.length,
      events: 0,
      sessions: input.sessions.length,
      laps: input.laps.length,
    },
  });
}
describe("owner-outdoor-v2", () => {
  it.each([0, 2, undefined])("qualifies corroborated road evidence for subtype %s", (subSport) => {
    const result = assess({ sessions: [{ ...session, subSport }] });
    expect(result.state).toBe("eligible");
    if (result.state === "eligible") expect(result.fit.detail.sessions[0].recordedDistanceM).toBe(900);
  });
  it("accepts irregular Smart Recording without interpolation", () => {
    const times = [
      0, 1, 10, 27, 52, 60, 75, 105, 108, 121, 145, 172, 189, 198, 207, 211, 231, 254, 260, 290, 300,
    ];
    expect(assess({ records: times.map((t) => point(t)) }).state).toBe("eligible");
  });
  it("uses traveled distance on an out-and-back, including a return to the same coordinates", () => {
    expect(assess({ records: records.map((_, i) => point(i * 10, 30 * Math.min(i, 30 - i))) }).state).toBe(
      "eligible",
    );
  });
  it("keeps stationary pauses and uses the independent recorded timer", () => {
    const result = assess(
      {
        sessions: [{ ...session, timerSeconds: 270 }],
        records: records.map((_, i) =>
          point(i * 10, (Math.min(i, 10) * 100) / 3 + (Math.max(0, i - 13) * 100) / 3),
        ),
      },
      { ...observed, timer: 270 },
    );
    expect(result.state).toBe("eligible");
    if (result.state === "eligible") expect(result.fit.detail.sessions[0].timerSeconds).toBe(270);
  });
  it.each([
    ["treadmill", 1],
    ["indoor track", 45],
    ["virtual", 58],
    ["unapproved", 99],
  ] as const)("blocks %s even with a plausible route", (_, subSport) => {
    expect(assess({ sessions: [{ ...session, subSport }] }).state).toBe("ineligible");
  });
  it("rejects manual, structured and multiple sessions before normalization", () => {
    expect(assess({ manual: true }).state).toBe("ineligible");
    expect(assess({}, observed, true).state).toBe("ineligible");
    expect(assess({ reportedSessions: 2, sessions: [session, session] }).state).toBe("ineligible");
    expect(assess({ reportedSessions: 2 }).state).toBe("uncertain");
  });
  it.each([
    ["missing", records.map((r) => ({ ordinal: r.ordinal, timestamp: r.timestamp }))],
    ["stationary", records.map((r) => point(r.ordinal, 0))],
    ["two alternating points", records.map((r, i) => point(r.ordinal, i % 2 ? 41 : 0))],
    ["jump", records.map((r, i) => (i === 10 ? point(100, 2000) : r))],
    ["invalid latitude", records.map((r, i) => (i === 10 ? { ...r, positionLat: 2 ** 30 + 1 } : r))],
    ["invalid longitude", records.map((r, i) => (i === 10 ? { ...r, positionLong: 0x7fffffff } : r))],
    ["short coverage", records.slice(4)],
    ["missing finish", records.slice(0, -4)],
    ["gap", records.filter((_, i) => i < 10 || i > 12)],
    ["backwards", records.toReversed()],
    ["route distance conflict", records.map((r) => point(r.ordinal, r.ordinal))],
  ] as const)("holds %s GPS even when a caller declares outdoor", (_, rows) => {
    const claim = { records: rows, environment: "outdoor" as const };
    expect(assess(claim)).toEqual({ state: "uncertain", reason: "route" });
  });
  it("checks provider identity, UTC start, timing and meters against the session", () => {
    for (const field of [
      { sport: 2 },
      { startTime: startTime + 1 },
      { timerSeconds: 290 },
      { elapsedSeconds: 302 },
      { distanceM: 885 },
    ])
      expect(assess({ sessions: [{ ...session, ...field }] }).state).toBe("uncertain");
  });
  it("accepts inclusive DTO precision limits and holds the next millisecond or centimeter", () => {
    for (const [field, limit, over] of [
      ["elapsed", 300.001, 300.002],
      ["timer", 299.999, 299.998],
      ["meters", 900.01, 900.02],
    ] as const) {
      expect(assess({}, { ...observed, [field]: limit }).state).toBe("eligible");
      expect(assess({}, { ...observed, [field]: over }).state).toBe("uncertain");
    }
  });
  it("accepts the inclusive path floors, range and maximum jump", () => {
    expect(distinctPosition(3)).toBe(true);
    expect(distinctPosition(2.999)).toBe(false);
    expect(routeSupported(12, 8, 40, 100, 150)).toBe(true);
    expect(routeSupported(11, 8, 40, 100, 150)).toBe(false);
    expect(routeSupported(12, 7, 40, 100, 150)).toBe(false);
    expect(routeSupported(12, 8, 39.99, 100, 150)).toBe(false);
    expect(routeSupported(12, 8, 40, 99.99, 150)).toBe(false);
    for (const [value, okay] of [
      [119.99, false],
      [120, true],
      [280, true],
      [280.01, false],
    ] as const)
      expect(routeSupported(12, 8, 40, value, 200)).toBe(okay);
    expect(plausibleLeg(30, 312)).toBe(true);
    expect(plausibleLeg(30, 312.01)).toBe(false);
    expect(plausibleLeg(30.001, 1)).toBe(false);
    expect(plausibleLeg(0, 0)).toBe(false);
  });
  it("admits exactly thirty seconds of endpoint loss and integral-second rounding", () => {
    expect(assess({ records: [point(31), ...records.slice(4)] }).state).toBe("uncertain");
    expect(assess({ records: [...records.slice(0, -4), point(269)] }).state).toBe("uncertain");
    expect(assess({ records: records.slice(3, -3) }).state).toBe("eligible");
    expect(assess({ records: [...records, point(301)] }).state).toBe("eligible");
    expect(assess({ records: [...records, point(302)] }).state).toBe("uncertain");
  });
  it("caps aggregate distance at ten meters per timer second inclusively", () => {
    const timed = (timer: number) =>
      assess({ sessions: [{ ...session, timerSeconds: timer }] }, { ...observed, timer });
    expect(timed(90).state).toBe("eligible");
    expect(timed(89.999)).toEqual({ state: "uncertain", reason: "route" });
  });
  it("uses the bounded real ZIP preflight and refuses empty or damaged originals", async () => {
    for (const bytes of [Buffer.alloc(0), Buffer.alloc(512)]) {
      const outcome = await decodeOwnerOriginal(
        bytes,
        Date.now() + 5000,
        new AbortController().signal,
        observed,
      );
      expect(outcome).toEqual({ state: "uncertain", reason: "original" });
    }
  });
});

describe("all runs", () => {
  function run(part: Partial<Projection> = {}, change: Partial<RunObservation> = {}) {
    const input = { manual: false, reportedSessions: 1, sessions: [{ ...session, subSport: 99 }],
      records, events: [], laps: [], ...part };
    return assessRun(input, true, { ...observed, kind: "trail_run", ...change },
      { counts: { sessions: input.sessions.length, records: input.records.length } } as FitIntakeEvidence);
  }
  it.each([
    ["missing", []],
    ["discarded", [{ ...session, index: 4 }]],
  ] as const)("falls through legacy road staging to all-runs for %s laps", (_label, laps) => {
    const part = { sessions: [{ ...session, firstLapIndex: 0, numLaps: 1 }], laps };
    expect(assess(part)).toEqual({ state: "uncertain", reason: "original" });
    const input = { ...part, manual: false, reportedSessions: 1, records, events: [] };
    const outcome = assessRun(input, false, { ...observed, kind: "outdoor_run" },
      { counts: { sessions: 1, records: records.length, laps: laps.length } } as FitIntakeEvidence);
    expect(outcome).toMatchObject({ state: "verified", route: "verified", detail: { laps: [] } });
    if (outcome.state !== "verified") throw Error("unexpected refusal");
    const bytes = encodeRunDetail({ kind: "outdoor_run", structured: outcome.structured,
      route: outcome.route, distanceSource: outcome.distanceSource, sourceDate: "2026-03-02",
      sourceTime: "12:00:00", sourceTimeZone: "America/New_York" }, outcome.detail);
    expect(parseStoredDetail(bytes.toString(), { id: "100", startMs: start }))
      .toMatchObject({ v: 3, detail: { laps: [] } });
  });

  it("preserves structured device laps and leaves missing measurements absent", () => {
    const lap = { index: 7, startTime, elapsedSeconds: 300, timerSeconds: 300, distanceM: 900 };
    const result = run({ laps: [lap] }, { meters: 920 });
    expect(result).toMatchObject({ state: "verified", structured: true, route: "verified", distanceSource: "corrected",
      detail: { laps: [{ lapIndex: 7, startMs: start, timerSeconds: 300, elapsedSeconds: 300, distanceM: 900 }] } });
    if (result.state !== "verified") throw Error();
    expect(result.detail.records[0]).not.toHaveProperty("altitudeM");
    expect(result.detail.laps[0]).not.toHaveProperty("avgHeartRate");
    expect(result.detail.laps[0]).not.toHaveProperty("cadenceSPM");
    expect(result.detail).not.toHaveProperty("workoutSteps");
  });
  const gap = {
    sessions: [{ ...session, elapsedSeconds: 600 }],
    records: records.map((r, i) => ({ ...r, timestamp: r.timestamp + (i > 15 ? 300 : 0) })),
  };
  it("keeps a verified route across a recorded five-minute stop", () => {
    const events = [0, 150, 450, 600].map((t, i) => ({
      timestamp: startTime + t, ordinal: 1000 + i, event: 0, eventType: i % 2,
    }));
    expect(run({ ...gap, events }, { elapsed: 600 })).toMatchObject({ state: "verified", route: "verified" });
  });
  it("imports a run but hides an unexplained gap", () => {
    expect(run(gap, { elapsed: 600 })).toMatchObject({ state: "verified", route: "unverified" });
  });
  it.each(["treadmill_run", "virtual_run", "indoor_run"] as const)("drops positions for %s", kind => {
    const result = run({}, { kind });
    expect(result).toMatchObject({ state: "verified", route: "none" });
    expect(JSON.stringify(result)).not.toMatch(/latDeg|lonDeg/);
  });
  it.each([
    [{ startTime: startTime + 1 }, "identity"], [{ elapsedSeconds: 301 }, "clock"],
    [{ timerSeconds: 299 }, "clock"], [{ sport: 2 }, "not_running"], [{ distanceM: 150001 }, "limit"],
  ] as const)("refuses session change %j", (change, reason) => {
    expect(run({ sessions: [{ ...session, ...change }] })).toEqual({ state: "refused", reason });
  });
  it("refuses a second session", () => {
    expect(run({ sessions: [session, session] })).toEqual({ state: "refused", reason: "multisport" });
  });
  it("widens only the run profile allowlist up to the pinned SDK", () => {
    const versions = [20999, 21000, 21184, 21221, 21222, 21223, 22000];
    expect(versions.filter(v => supportsFitProfile(v))).toEqual([21184, 21222]);
    expect(versions.filter(v => supportsFitProfile(v, true))).toEqual([21000, 21184, 21221, 21222]);
  });
});
