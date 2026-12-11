import { describe, it, expect, vi } from "vitest";
import type {
  ChannelCoverage, DetailIdentity, DetailParent, DetailRecord,
} from "@/types/workoutDetail";
import {
  createFixtureDetailReader, type ObjectDetailFixture, type ChunkDetailFixture, type DetailFixture,
} from "../workoutDetailFixtures";

const id: DetailIdentity = { workoutId: "invented-run", activeGeneration: "gen-one", publicationRevision: 1 };
const published: DetailParent = { ...id, publicationStatus: "published" };
const t = Date.UTC(2041, 2, 4, 10);
const records: DetailRecord[] = [
  { ordinal: 0, tMs: t, latDeg: 0, lonDeg: -15, altitudeM: 0, distanceM: 0, speedMps: 0, hrBpm: 101,
    cadenceSpm: 0, powerW: 0, stepLengthM: 0.84, groundContactMs: 215, verticalOscillationCm: 7, verticalRatioPct: 8 },
  { ordinal: 1, tMs: t, latDeg: 1, lonDeg: 0, altitudeM: -1, hrBpm: 104 },
  { ordinal: 2, tMs: t + 6700, distanceM: 21.4 },
  { ordinal: 3, tMs: t + 74000, hrBpm: 121 },
];

function coverage(validCount: number, eligibleRecordCount: number): ChannelCoverage {
  return { validCount, eligibleRecordCount, availability: validCount ? "measured" : "missing" };
}
function object(rows = records): ObjectDetailFixture {
  const fieldCount = (key: keyof DetailRecord) => coverage(rows.filter(r => r[key] !== undefined).length, rows.length);
  return {
    layout: "object", identity: { ...id }, complete: true, expectedRecords: rows.length, activityScope: "single-session-outdoor-run",
    envelope: {
      schemaVersion: 1, records: structuredClone(rows),
      sessions: [{ sessionIndex: 0, sport: "running", startMs: t, summaryTimestampMs: t,
        elapsedSeconds: 75, timerSeconds: 70.25, recordedDistanceM: 22,
        zones: { mode: "hr", thresholds: [110, 140], secondsByBin: [2, 4, 0] } }],
      laps: [{ lapIndex: 7, sessionIndex: 0, startMs: t, summaryTimestampMs: t, elapsedSeconds: 75,
        timerSeconds: 70.25, distanceM: 22, avgHeartRate: 106, maxHeartRate: 122 }],
      events: [{ ordinal: 1, tMs: t + 1000, type: "timer", eventType: "stop", sessionIndex: 0 },
        { ordinal: 2, tMs: t + 5750, type: "timer", eventType: "start", sessionIndex: 0 }],
      pauseIntervals: [{ fromMs: t + 1000, toMs: t + 5750, fromEventOrdinal: 1, toEventOrdinal: 2 }],
      coverage: {
        gps: fieldCount("latDeg"), hr: fieldCount("hrBpm"), altitude: fieldCount("altitudeM"),
        speed: fieldCount("speedMps"), distance: fieldCount("distanceM"), power: fieldCount("powerW"),
        cadence: fieldCount("cadenceSpm"), groundContact: fieldCount("groundContactMs"), stepLength: fieldCount("stepLengthM"),
        verticalOscillation: fieldCount("verticalOscillationCm"), verticalRatio: fieldCount("verticalRatioPct"), pauseState: "unresolved",
      },
    },
  };
}
function chunks(source = object()): ChunkDetailFixture {
  const { records: rows, ...sections } = source.envelope;
  const parts = [rows.slice(0, 2), rows.slice(2)].filter(part => part.length);
  return { ...source, layout: "chunks", envelope: sections, expectedParts: parts.length,
    parts: parts.map((records, partIndex) => ({ identity: { ...source.identity }, partIndex, records, firstRecordOffset: partIndex * 2 })) };
}
function read(fixture: DetailFixture, maxRecords?: number) {
  return createFixtureDetailReader(() => published, async () => fixture).read(id, { maxRecords });
}
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("T01/T05 normalized records and independent projections", () => {
  it("preserves irregular instants, equal-time ordinals, true zeros and structural evidence across both layouts", async () => {
    const fixture = object();
    const result = await read(fixture);
    expect(await read(chunks(fixture))).toEqual(result);
    expect(result.status).toBe("complete");
    if (result.status !== "complete") throw new Error("missing detail");
    expect(result.detail).toEqual(fixture.envelope);
    const timestamp = new Date(t).toISOString();
    const points = [
      { index: 0, lat: 0, lng: -15, altitude: 0, speed: 0, timestamp, hr: 101 },
      { index: 1, lat: 1, lng: 0, altitude: -1, speed: null, timestamp, hr: 104 },
    ];
    expect(result.projection).toEqual({
      geometry: { status: "available", values: points }, altitudeRoute: { status: "available", values: points },
      hrStream: { status: "available", values: [{ timestamp, hr: 101 }, { timestamp, hr: 104 },
        { timestamp: new Date(t + 74000).toISOString(), hr: 121 }] },
      mileHR: { status: "unavailable" },
      distanceBreaks: [{ ordinal: 2, reset: false, afterMissing: true }],
    });
  });

  it.each([
    ["GPS", [{ ordinal: 0, tMs: t, latDeg: 0, lonDeg: 0 }], "available", "unavailable"],
    ["HR", [{ ordinal: 0, tMs: t, hrBpm: 93 }], "unavailable", "available"],
    ["neither", [{ ordinal: 0, tMs: t, powerW: 0 }], "unavailable", "unavailable"],
    ["empty", [], "unavailable", "unavailable"],
  ] as const)("complete transfer with %s retains independent channel availability", async (_, samples, geometry, hrStream) => {
    const result = await read(object([...samples]));
    expect(result).toMatchObject({ status: "complete", projection: { geometry: { status: geometry }, hrStream: { status: hrStream } } });
  });

  it("flags a cumulative distance reset after a gap while retaining both source values", async () => {
    const rows = [{ ordinal: 0, tMs: t, distanceM: 23 }, { ordinal: 1, tMs: t + 4000 },
      { ordinal: 2, tMs: t + 60000, distanceM: 0 }];
    expect(await read(chunks(object(rows)))).toMatchObject({ detail: { records: rows },
      projection: { distanceBreaks: [{ ordinal: 2, reset: true, afterMissing: true }] } });
  });

  it("withholds altitude input if any GPS observation lacks altitude", async () => {
    const rows = structuredClone(records);
    delete rows[1].altitudeM;
    const result = await read(object(rows));
    expect(result).toMatchObject({ status: "complete", projection: { altitudeRoute: { status: "unavailable" } } });
    if (result.status !== "complete" || result.projection.geometry.status !== "available") throw new Error("missing geometry");
    expect(result.projection.geometry.values[0].altitude).toBe(0);
    expect(result.projection.geometry.values[1]).not.toHaveProperty("altitude");
  });

  it("requires separately supplied mile HR and the two-sample gate regardless of lap indices", async () => {
    const fixture = object();
    fixture.mileHR = [{ mile: 1, avgBpm: 116, sampleCount: 1 }, { mile: 2, avgBpm: 123, sampleCount: 2 }];
    const result = await read(fixture);
    expect(result).toMatchObject({ projection: { mileHR: { status: "available", values: [fixture.mileHR[1]] } } });
    fixture.mileHR.pop();
    expect(await read(chunks(fixture))).toMatchObject({ projection: { mileHR: { status: "unavailable" } } });
  });

  it.each([
    ["half coordinate", { lonDeg: undefined }], ["latitude", { latDeg: -91 }], ["longitude", { lonDeg: 181 }],
    ["fractional timestamp", { tMs: t + 0.5 }], ["invalid Date", { tMs: 9e15 }], ["nonfinite speed", { speedMps: Infinity }],
    ["nonfinite altitude", { altitudeM: NaN }], ["nonpositive HR", { hrBpm: 0 }], ["negative power", { powerW: -1 }],
    ["fractional ordinal", { ordinal: 0.1 }], ["unexpected field", { objectPath: "invented/private" }],
  ])("flags %s without salvaging a series", async (_, patch) => {
    const f = object();
    Object.assign(f.envelope.records[0], patch);
    expect(await read(f)).toMatchObject({ status: "invalid" });
  });

  it.each(["timestamp", "ordinal"])("rejects reversed %s order across a part boundary", async key => {
    const f = chunks();
    if (key === "timestamp") f.parts[1].records[0].tMs = t - 1;
    else f.parts[1].records[0].ordinal = 1;
    expect(await read(f)).toMatchObject({ status: "invalid" });
  });

  it.each(["count", "eligible", "availability", "missing coverage", "pause reference", "session reference", "clock", "zones", "lap index"])(
    "rejects contradictory %s evidence", async kind => {
      const f = object();
      const d = f.envelope;
      switch (kind) {
        case "count": d.coverage.hr.validCount--; break;
        case "eligible": d.coverage.hr.eligibleRecordCount = 2; break;
        case "availability": d.coverage.hr.availability = "missing"; break;
        case "missing coverage": delete d.coverage.power; break;
        case "pause reference": d.pauseIntervals[0].fromEventOrdinal = 8; break;
        case "session reference": d.events[0].sessionIndex = 5; break;
        case "clock": d.sessions[0].timerSeconds = 81; break;
        case "zones": d.sessions[0].zones!.secondsByBin = []; break;
        case "lap index": d.laps.push({ ...d.laps[0] }); break;
      }
      expect(await read(f)).toMatchObject({ status: "invalid" });
    });

  it("preserves unresolved events without assigning samples to pauses, sessions or device laps", async () => {
    const f = object();
    f.envelope.events.pop();
    f.envelope.pauseIntervals = [];
    const result = await read(f);
    expect(result).toMatchObject({ status: "complete", detail: f.envelope, projection: { mileHR: { status: "unavailable" } } });
    if (result.status === "complete") expect(result.detail.records).toEqual(records);
  });

  it.each([
    ["zero duration", 1_000, 1_000],
    ["before session start", -1, 4_749],
    ["after session end", 71_000, 75_750],
  ] as const)("rejects a pause interval outside the contract (%s) in both layouts", async (_, from, to) => {
    const fixture = object();
    const { events, pauseIntervals } = fixture.envelope;
    pauseIntervals[0].fromMs = events[0].tMs = t + from;
    pauseIntervals[0].toMs = events[1].tMs = t + to;
    expect(await read(fixture)).toMatchObject({ status: "invalid", reason: "pause interval" });
    expect(await read(chunks(fixture))).toMatchObject({ status: "invalid", reason: "pause interval" });
  });

  it.each([
    ["negative duration", "pause interval"],
    ["unknown reference", "pause interval"],
    ["mismatched timestamp", "pause interval"],
    ["overlapping claim", "pause interval"],
    ["intervening timer event", "ambiguous pause interval"],
    ["duration with no clock gap", "pause clock"],
    ["duration over clock tolerance", "pause clock"],
    ["resolved without the reported pause", "pause clock"],
  ])("rejects %s in both layouts", async (kind, reason) => {
    const fixture = object();
    const { events, pauseIntervals, sessions, coverage } = fixture.envelope;
    const [stop, resume] = events;
    const [pause] = pauseIntervals;
    switch (kind) {
      case "negative duration":
        Object.assign(pause, { fromMs: resume.tMs, toMs: stop.tMs, fromEventOrdinal: 2, toEventOrdinal: 1 });
        break;
      case "unknown reference": pause.toEventOrdinal = 99; break;
      case "mismatched timestamp": pause.toMs++; break;
      case "overlapping claim": pauseIntervals.push({ ...pause }); break;
      case "intervening timer event":
        pause.toEventOrdinal = resume.ordinal = 3;
        events.splice(1, 0, { ...stop, ordinal: 2, tMs: t + 2_000 });
        break;
      case "duration with no clock gap": sessions[0].timerSeconds = 75; break;
      case "duration over clock tolerance": sessions[0].timerSeconds = 71.251; break;
      case "resolved without the reported pause":
        events.length = pauseIntervals.length = 0;
        coverage.pauseState = "resolved";
        break;
    }
    expect(await read(fixture)).toMatchObject({ status: "invalid", reason });
    expect(await read(chunks(fixture))).toMatchObject({ status: "invalid", reason });
  });

  it("preserves an otherwise valid resolved pause at the existing clock tolerance in both layouts", async () => {
    const fixture = object();
    fixture.envelope.coverage.pauseState = "resolved";
    fixture.envelope.sessions[0].timerSeconds = 71.25;
    for (const layout of [fixture, chunks(fixture)]) {
      expect(await read(layout)).toMatchObject({ status: "complete", detail: { pauseIntervals: fixture.envelope.pauseIntervals } });
    }
  });

  it.each(["schema", "class", "multiple sessions"])("withholds unsupported %s", async kind => {
    const f = object();
    if (kind === "schema") Object.assign(f.envelope, { schemaVersion: 2 });
    if (kind === "class") f.activityScope = "unsupported";
    if (kind === "multiple sessions") f.envelope.sessions.push({ ...f.envelope.sessions[0], sessionIndex: 1 });
    expect(await read(f)).toMatchObject({ status: "unsupported", reason: kind === "schema" ? "schema" : "activity" });
  });
});

describe("T04 bounded generation reads", () => {
  it.each(["missing", "duplicate", "order", "range", "foreign revision", "foreign workout", "foreign generation", "wrong count"])(
    "rejects %s chunk evidence", async kind => {
      const f = chunks();
      switch (kind) {
        case "missing": f.parts.pop(); break;
        case "duplicate": f.parts[1] = f.parts[0]; break;
        case "order": f.parts.reverse(); break;
        case "range": f.parts[1].firstRecordOffset--; break;
        case "foreign revision": f.parts[1].identity.publicationRevision++; break;
        case "foreign workout": f.parts[1].identity.workoutId = "another"; break;
        case "foreign generation": f.parts[1].identity.activeGeneration = "old"; break;
        case "wrong count": f.expectedRecords++; break;
      }
      expect(await read(f)).toMatchObject({ status: "invalid" });
    });

  it.each(["capped", "incomplete"])("returns display geometry only for a %s retrieval", async kind => {
    const f = object();
    if (kind === "incomplete") { f.complete = false; f.expectedRecords++; }
    const limit = kind === "capped" ? 1 : records.length;
    const result = await read(f, limit);
    expect(result).toEqual(await read(chunks(f), limit));
    expect(result.status).toBe("partial");
    if (result.status === "partial") expect(result.displayGeometry).toHaveLength(kind === "capped" ? 1 : 2);
    expect(result).not.toHaveProperty("detail");
    expect(result).not.toHaveProperty("projection");
  });

  it("rejects contradictory coverage even on the returned display prefix", async () => {
    const f = chunks();
    f.envelope.coverage.gps = coverage(0, records.length);
    expect(await read(f, 1)).toMatchObject({ status: "invalid", reason: "coverage: gps" });
  });

  it("withholds a resolved pause claim when an interior timer transition is unmatched", async () => {
    const f = object();
    f.envelope.coverage.pauseState = "resolved";
    f.envelope.pauseIntervals = [];
    expect(await read(f)).toMatchObject({ status: "invalid", reason: "unresolved timer events" });
    f.envelope.coverage.pauseState = "unresolved";
    expect(await read(f)).toMatchObject({ status: "complete" });
  });

  it("accepts exact exhaustion and rejects an invalid budget before loading", async () => {
    expect(await read(chunks(), records.length)).toMatchObject({ status: "complete" });
    const load = vi.fn(async () => object());
    const reader = createFixtureDetailReader(() => published, load);
    for (const maxRecords of [0, 0.5, 100001]) expect((await reader.read(id, { maxRecords })).status).toBe("invalid");
    expect(load).not.toHaveBeenCalled();
  });

  it("isolates equal-count HR/GPS corrections and a shorter replacement from earlier results", async () => {
    let source = object();
    const reader = createFixtureDetailReader(() => ({ ...published, ...source.identity }), async () => source);
    const first = await reader.read(id);
    const rows = structuredClone(records);
    rows[0].hrBpm = 127;
    rows[1].lonDeg = 3;
    source = object(rows);
    source.identity = { ...id, activeGeneration: "replacement", publicationRevision: 2 };
    const second = await reader.read(source.identity);
    source = object(rows.slice(0, 1));
    source.identity = { ...id, activeGeneration: "short", publicationRevision: 3 };
    const third = await reader.read(source.identity);
    if (first.status !== "complete" || second.status !== "complete" || third.status !== "complete") throw new Error("missing generation");
    expect(first.detail.records).toEqual(records);
    expect(second.detail.records).toEqual(rows);
    expect(second.projection.hrStream).not.toEqual(first.projection.hrStream);
    expect(second.projection.geometry).not.toEqual(first.projection.geometry);
    expect(third.detail.records).toEqual(rows.slice(0, 1));
    expect(third.projection.altitudeRoute.status).toBe("unavailable");
    expect(await reader.read(id)).toMatchObject({ status: "stale" });
  });

  it.each(["generation", "revision", "withdrawal", "late failure"])("rechecks the current parent on late %s", async kind => {
    let parent = { ...published };
    const deferred = pending<DetailFixture>();
    const reader = createFixtureDetailReader(() => parent, () => deferred.promise);
    const result = reader.read(id);
    if (kind === "withdrawal") parent = { ...parent, publicationStatus: "withdrawn" };
    else if (kind === "generation") parent = { ...parent, activeGeneration: "next" };
    else parent = { ...parent, publicationRevision: 2 };
    if (kind === "late failure") deferred.reject(new Error("fixture failure"));
    else deferred.resolve(object());
    expect(await result).toMatchObject({ status: kind === "withdrawal" ? "unavailable" : "stale", identity: id });
  });

  it("refuses a withdrawn parent without calling the loader", async () => {
    const load = vi.fn(async () => object());
    expect(await createFixtureDetailReader(() => ({ ...published, publicationStatus: "withdrawn" }), load).read(id))
      .toMatchObject({ status: "unavailable", reason: "withdrawn" });
    expect(load).not.toHaveBeenCalled();
  });

  it("cancels a pending load immediately and rejects an already-aborted read", async () => {
    const deferred = pending<DetailFixture>();
    const load = vi.fn(() => deferred.promise);
    const reader = createFixtureDetailReader(() => published, load);
    const controller = new AbortController();
    const result = reader.read(id, { signal: controller.signal });
    controller.abort();
    expect(await result).toEqual({ identity: id, status: "cancelled" });
    expect(await reader.read(id, { signal: controller.signal })).toEqual(await result);
    expect(load).toHaveBeenCalledTimes(1);
    deferred.resolve(object());
  });

  it("distinguishes missing, failed and contradictory reads", async () => {
    expect(await createFixtureDetailReader(() => published, async () => undefined).read(id)).toMatchObject({ status: "unavailable" });
    expect(await createFixtureDetailReader(() => published, async () => { throw new Error("invented"); }).read(id)).toMatchObject({ status: "failed" });
    const f = object();
    f.identity = { ...id, activeGeneration: "wrong" };
    expect(await read(f)).toMatchObject({ status: "invalid" });
  });
});
