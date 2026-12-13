import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeCompactWorkout, decodeCompactWorkout } from "./compactWorkoutEnvelope.mts";

const pin = Object.freeze({ workoutId: "2736481920", startMs: Date.parse("2026-12-12T14:00:01.123Z") });
const source = Object.freeze({ workoutId: pin.workoutId, environment: "outdoor", manual: false, structured: false });
const invalid = /Invalid private workout envelope/;

function normalized() {
  return {
    status: "normalized",
    detail: {
      schemaVersion: 1,
      records: [{ ordinal: 10, tMs: pin.startMs, latDeg: 44, lonDeg: -81, hrBpm: 170 }],
      sessions: [{ sessionIndex: 0, sport: "running", subtype: "street", startMs: pin.startMs,
        elapsedSeconds: 612.25, timerSeconds: 598.123, recordedDistanceM: 2011.32, avgHeartRate: 170 }],
      laps: [{ lapIndex: 0, timestampMs: pin.startMs }], events: [], pauseIntervals: [],
      coverage: { gps: { availability: "measured" }, hr: { availability: "measured" }, pauseState: "resolved" },
    },
    evidence: { counts: { sessions: 1, records: 1 }, normalizerVersion: "garmin-fit-detail-v1",
      classificationVersion: "garmin-outdoor-run-v1", clockPolicyVersion: "garmin-session-elapsed-v1",
      archiveSha256: "not-output", normalizedSha256: "not-output" },
  };
}

test("exact canonical summary never includes private samples, headers, evidence, provider ID, or input extras", () => {
  const fit = normalized();
  fit.privateKey = "do not persist";
  const bytes = encodeCompactWorkout(pin, source, fit);
  const ref = createHash("sha256").update("training-web-private-workout-v1\0" + pin.workoutId).digest("hex");
  const summary = { version: 1, type: "outdoor-running", workoutRef: ref, startUtc: "2026-12-12T14:00:01.123Z",
    elapsedSeconds: 612.25, timerSeconds: 598.123, recordedDistanceM: 2011.32 };
  assert.equal(bytes.toString(), JSON.stringify(summary));
  assert.deepEqual(decodeCompactWorkout(pin, bytes), summary);
  assert.deepEqual(encodeCompactWorkout(pin, source, fit), bytes);
  assert.ok(Object.isFrozen(decodeCompactWorkout(pin, bytes)));
});

test("exact trusted source ID, UTC millisecond start, and independent ordinary outdoor status are required", () => {
  for (const mismatch of [
    { workoutId: "2736481921" }, { environment: "indoor" }, { environment: "unknown" },
    { manual: true }, { structured: true }, { structured: undefined },
  ]) assert.throws(() => encodeCompactWorkout(pin, { ...source, ...mismatch }, normalized()), invalid);
  const fit = normalized();
  fit.detail.sessions[0].startMs++;
  assert.throws(() => encodeCompactWorkout(pin, source, fit), invalid);
  assert.throws(() => encodeCompactWorkout({ ...pin, workoutId: "02736481920" }, { ...source, workoutId: "02736481920" }, normalized()), invalid);
  assert.throws(() => encodeCompactWorkout({ ...pin, startMs: NaN }, source, normalized()), invalid);
});

test("single normalized supported running session only; fixture held/rejection never becomes an envelope", () => {
  const cases = [f => { f.status = "held"; }, f => { f.status = "rejected"; },
    f => { f.detail.sessions.push(f.detail.sessions[0]); }, f => { f.evidence.counts.sessions = 2; },
    f => { f.evidence.counts.records = 2; }, f => { f.evidence.classificationVersion = "new"; },
    f => { f.detail.sessions[0].subtype = "treadmill"; }, f => { f.detail.sessions[0].sport = "cycling"; }];
  for (const change of cases) {
    const f = normalized(); change(f);
    assert.throws(() => encodeCompactWorkout(pin, source, f), invalid);
  }
  const generic = normalized(); delete generic.detail.sessions[0].subtype;
  assert.doesNotThrow(() => encodeCompactWorkout(pin, source, generic));
});

test("bounded, recorded measurements preserve clock precision and do not infer distance", () => {
  for (const change of [
    { recordedDistanceM: undefined }, { recordedDistanceM: NaN }, { recordedDistanceM: 0 },
    { recordedDistanceM: 150000.001 }, { elapsedSeconds: 21600.001 }, { timerSeconds: 612.251 },
    { timerSeconds: 598.1234 }, { timerSeconds: -0 }, { elapsedSeconds: Infinity },
  ]) {
    const fit = normalized(); Object.assign(fit.detail.sessions[0], change);
    assert.throws(() => encodeCompactWorkout(pin, source, fit), invalid);
  }
});

test("decode rejects extra, duplicate and reordered keys, aliases, malformed/oversized bytes, and noncanonical numeric or UTF8 forms", () => {
  const good = encodeCompactWorkout(pin, source, normalized());
  const body = good.toString();
  const { version, ...remaining } = JSON.parse(body);
  for (const value of [
    body.replace('"version":1', '"version":1,"version":1'), body.replace('"version":1', '"version":1.0'),
    body.replace('"version":1', '"route":[[-81,44]],"version":1'), JSON.stringify({ ...remaining, version }),
    body.replace('"type":', '"__proto__":'), body.replace('612.25', '0'),
    body.replace('"outdoor-running"', '"structured-running"'), body + " ", "", "[1]", "null",
  ]) assert.throws(() => decodeCompactWorkout(pin, Buffer.from(value)), invalid);
  for (const value of [Buffer.from([0xff]), Buffer.alloc(513, 65), Buffer.concat([Buffer.from([0xef,0xbb,0xbf]), good])]) {
    assert.throws(() => decodeCompactWorkout(pin, value), invalid);
  }
  assert.throws(() => decodeCompactWorkout({ ...pin, workoutId: "2736481921" }, good), invalid);
  assert.throws(() => decodeCompactWorkout({ ...pin, startMs: pin.startMs + 1 }, good), invalid);
});
